/**
 * Prison Sim Harness — isolated simulation runner.
 *
 * Runs the prison gameplay loop for N inmates over N game days.
 * Shares sim-clock with the main game but writes ONLY to prison_* tables.
 *
 * Usage:
 *   npx tsx src/prison-sim/harness.ts --days=30 --inmates=4 --city=new_york
 *   npx tsx src/prison-sim/harness.ts --days=7 --inmates=2 --city=miami --log=verbose
 *   npx tsx src/prison-sim/harness.ts --days=90 --inmates=6 --all-cities
 */

import {
  patchClock, advanceTicks, getVirtualNow, formatVirtualTime,
  TICKS_PER_DAY, GAME_START_MS,
} from '../sim/sim-clock.js';
import { closePool } from '../db/sqlite.js';
import { v4 as uuid } from 'uuid';
import {
  FACILITY_PROFILES, CITY_FACILITIES, TIME_BLOCKS, PRISON_ECONOMY, PRISON_SIM,
  type FacilityType, type TimeBlock,
} from './config.js';
import type { PrisonInmate, PrisonAgent, PrisonFacility } from './models.js';
import * as PQ from './queries.js';
import { flushWrites } from './queries.js';
import { processTimeBlock, generateDailyEvents, calculateReleasePayoff } from './engines.js';
import {
  chooseLocation, rollPersonality, updateAIState, makeEconomyDecisions,
  type PrisonAIState,
} from './prison-ai.js';
import { processPrisonAgentBatch, setLLMClient, getLLMStats } from './agent-scheduler.js';
import type { AgentDecision } from './agent-scheduler.js';
import { writePayoffToPlayer } from './release.js';
import * as Q from '../db/queries.js';
import { initializeNewPlayer } from '../game/player-init.js';
import { STARTING } from '../config/world.js';
import { PRISON } from '../config/law.js';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'node:url';

// ── Street Player Profiles ──────────────────────────────────
// Realistic dealers who were on the street before getting arrested.
// Each has a backstory, wealth level, and drug focus that determines
// their starting state, lawyer tier, and what they bring into prison.

interface StreetProfile {
  name: string;
  city: string;
  drugFocus: 'ecstasy' | 'cocaine' | 'marijuana';
  cashDirty: number;
  cashClean: number;
  heat: number;
  streetRep: number;
  charges: 'possession' | 'distribution' | 'conspiracy';
  courtType: 'municipal' | 'federal';
  priors: number;
}

const STREET_PROFILES: StreetProfile[] = [
  { name: 'Rico Blaze', city: 'new_york', drugFocus: 'cocaine', cashDirty: 85000, cashClean: 12000, heat: 72, streetRep: 45, charges: 'distribution', courtType: 'municipal', priors: 1 },
  { name: 'Luna Vex', city: 'miami', drugFocus: 'ecstasy', cashDirty: 42000, cashClean: 8000, heat: 55, streetRep: 30, charges: 'distribution', courtType: 'municipal', priors: 0 },
  { name: 'Slim Pickens', city: 'chicago', drugFocus: 'cocaine', cashDirty: 120000, cashClean: 25000, heat: 83, streetRep: 55, charges: 'conspiracy', courtType: 'federal', priors: 2 },
  { name: 'Ghost Protocol', city: 'los_angeles', drugFocus: 'marijuana', cashDirty: 35000, cashClean: 5000, heat: 40, streetRep: 20, charges: 'possession', courtType: 'municipal', priors: 0 },
  { name: 'Doc Holiday', city: 'houston', drugFocus: 'cocaine', cashDirty: 95000, cashClean: 18000, heat: 68, streetRep: 50, charges: 'distribution', courtType: 'municipal', priors: 1 },
  { name: 'Kat Molina', city: 'amsterdam', drugFocus: 'ecstasy', cashDirty: 60000, cashClean: 15000, heat: 48, streetRep: 35, charges: 'distribution', courtType: 'municipal', priors: 0 },
  { name: 'Dre Santana', city: 'detroit', drugFocus: 'cocaine', cashDirty: 55000, cashClean: 6000, heat: 65, streetRep: 40, charges: 'distribution', courtType: 'municipal', priors: 1 },
  { name: 'Fuego Ramos', city: 'medellin', drugFocus: 'cocaine', cashDirty: 200000, cashClean: 50000, heat: 90, streetRep: 70, charges: 'conspiracy', courtType: 'federal', priors: 3 },
  { name: 'Zen Master', city: 'tijuana', drugFocus: 'marijuana', cashDirty: 75000, cashClean: 10000, heat: 58, streetRep: 38, charges: 'distribution', courtType: 'municipal', priors: 0 },
  { name: 'Cipher Jones', city: 'new_york', drugFocus: 'ecstasy', cashDirty: 30000, cashClean: 3000, heat: 35, streetRep: 15, charges: 'possession', courtType: 'municipal', priors: 0 },
  { name: 'Havoc Brown', city: 'chicago', drugFocus: 'cocaine', cashDirty: 150000, cashClean: 30000, heat: 78, streetRep: 60, charges: 'conspiracy', courtType: 'federal', priors: 2 },
  { name: 'Nova Cruz', city: 'miami', drugFocus: 'cocaine', cashDirty: 68000, cashClean: 12000, heat: 62, streetRep: 42, charges: 'distribution', courtType: 'municipal', priors: 1 },
];

// ── Configuration ────────────────────────────────────────────

export interface PrisonSimConfig {
  days: number;
  inmateCount: number;
  cities: string[];
  facilityType: FacilityType | 'auto';  // 'auto' picks based on charge
  logLevel: 'quiet' | 'events' | 'verbose';
  outputDir: string;
  sentenceDays: number;                 // sentence length for test inmates
  enableLLM: boolean;                   // use LLM for agent decisions
  llmEndpoint: string;                  // vLLM endpoint URL
  agentsPerBlock: number;               // agents processed per time block
}

// ── Sim Player State ────────────────────────────────────────

interface SimInmate {
  playerId: string;
  inmateId: string;
  facilityId: string;
  city: string;
  aiState: PrisonAIState;
  sentence: number;
}

// ── Main Runner ─────────────────────────────────────────────

export async function runPrisonSimulation(config: PrisonSimConfig): Promise<PrisonSimReport> {
  const startReal = performance.now();

  // Setup output — resolve to absolute path, clear old logs
  const outputDir = path.resolve(config.outputDir);
  fs.mkdirSync(outputDir, { recursive: true });
  const logFile = path.join(outputDir, 'prison-sim.log');
  const eventFile = path.join(outputDir, 'prison-events.jsonl');
  // Clear previous run data
  fs.writeFileSync(logFile, '');
  fs.writeFileSync(eventFile, '');
  const log = (msg: string) => {
    if (config.logLevel !== 'quiet') console.log(msg);
    fs.appendFileSync(logFile, msg + '\n');
  };
  const logEvent = (ev: any) => {
    fs.appendFileSync(eventFile, JSON.stringify(ev) + '\n');
  };

  // Setup LLM client if enabled
  if (config.enableLLM) {
    try {
      const endpoint = config.llmEndpoint;
      log(`Connecting to LLM at ${endpoint}...`);
      setLLMClient({
        async chat(messages, options) {
          const body: any = {
            model: 'default',
            messages,
            temperature: options?.temperature ?? 0.8,
            max_tokens: options?.max_tokens ?? 256,
          };
          if (options?.tools && options.tools.length > 0) {
            body.tools = options.tools;
            body.tool_choice = 'auto';
          }
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 30000); // 30s timeout
          try {
            var resp = await fetch(`${endpoint}/v1/chat/completions`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
              signal: controller.signal,
            });
          } finally {
            clearTimeout(timeout);
          }
          if (!resp.ok) throw new Error(`LLM HTTP ${resp.status}: ${await resp.text()}`);
          const data: any = await resp.json();
          const choice = data.choices?.[0];
          return {
            content: choice?.message?.content ?? '',
            tool_calls: choice?.message?.tool_calls,
          };
        },
      });
      log(`LLM connected.`);
    } catch (err: any) {
      log(`LLM setup failed: ${err.message}. Using rule-based fallback.`);
    }
  }

  // Patch clock
  patchClock(GAME_START_MS);
  log(`Prison Sim starting — ${config.days} days, ${config.inmateCount} inmates, cities: ${config.cities.join(', ')}`);
  log(`Virtual time: ${formatVirtualTime()}`);
  log(`LLM: ${config.enableLLM ? 'enabled' : 'rule-based only'}`);

  // Get facilities
  const facilities: PrisonFacility[] = [];
  for (const city of config.cities) {
    const facs = await PQ.getAllFacilities();
    const cityFacs = facs.filter(f => f.city === city);
    if (cityFacs.length === 0) {
      log(`WARNING: No facilities found for ${city}. Run seed first.`);
      continue;
    }
    // Pick facility based on config
    let fac: PrisonFacility;
    if (config.facilityType === 'auto') {
      // Default to county jail for short sentences, state prison for long
      fac = config.sentenceDays <= 14
        ? cityFacs.find(f => f.facility_type === 'county_jail') || cityFacs[0]
        : cityFacs.find(f => ['state_prison', 'federal_pen', 'dutch_prison', 'colombian_prison', 'mexican_prison'].includes(f.facility_type)) || cityFacs[0];
    } else {
      fac = cityFacs.find(f => f.facility_type === config.facilityType) || cityFacs[0];
    }
    facilities.push(fac);
  }

  if (facilities.length === 0) {
    throw new Error('No facilities available. Run: npx tsx src/prison-sim/seed.ts');
  }

  // ── Create Real Street Players → Arrest → Admit to Prison ──
  const simInmates: SimInmate[] = [];
  const runId = Date.now().toString(36).slice(-4);

  for (let i = 0; i < config.inmateCount; i++) {
    const facility = facilities[i % facilities.length];
    const profile = STREET_PROFILES[i % STREET_PROFILES.length];
    // Use the facility's city for this inmate
    const city = facility.city;

    log(`  Creating street player: ${profile.name} (${city})...`);

    // 1. Create real player record — a dealer coming off the street
    const playerId = await Q.createPlayer({
      username: `prison_sim_${profile.name.toLowerCase().replace(/\s+/g, '_')}_${runId}`,
      street_name: profile.name,
      city,
      drug_focus: profile.drugFocus,
      cash_dirty: profile.cashDirty,
      lifestyle_tier: profile.cashDirty > 100000 ? 'apartment' : profile.cashDirty > 50000 ? 'studio' : 'crash_pad',
    });

    // 2. Initialize their world — connections, spots, beeper, faction standing
    const initResult = await initializeNewPlayer(playerId, city, profile.drugFocus);

    // 3. Set their street state — heat, rep, clean cash, priors
    await Q.updatePlayer(playerId, {
      cash_clean: profile.cashClean,
      heat: profile.heat,
      street_reputation: profile.streetRep,
      total_convictions: profile.priors,
    } as any);

    // 4. Give them inventory (they had product when arrested)
    const invQuantity = profile.charges === 'conspiracy' ? 100 : profile.charges === 'distribution' ? 40 : 10;
    try {
      await Q.addInventory({
        player_id: playerId,
        drug_type: profile.drugFocus,
        quantity: invQuantity,
        unit: 'gram',
        buy_price_per_unit: profile.drugFocus === 'cocaine' ? 40 : profile.drugFocus === 'ecstasy' ? 15 : 8,
        connection_tier: 1,
        stash_location: city,
      });
    } catch { /* inventory table may not exist in test mode */ }

    // 5. Arrest them — create a prison case
    const cops = await Q.getAgentsByType('cop');
    const cityCop = cops.find(c => c.city === city) || cops[0];
    const caseStrength = 50 + Math.floor(Math.random() * 30); // 50-80
    const bailBase = profile.charges === 'conspiracy' ? 50000 : profile.charges === 'distribution' ? 15000 : 5000;
    const bail = profile.courtType === 'federal' ? bailBase * 2 : bailBase;
    const lawyerTier = profile.cashDirty > 100000 ? 3 : profile.cashDirty > 50000 ? 2 : 1;

    const caseId = await Q.createPrisonCase({
      player_id: playerId,
      arresting_agent_id: cityCop?.id || null,
      charges: profile.charges,
      drug_type: profile.drugFocus,
      charge_severity: profile.courtType === 'federal' ? 'federal' : 'felony',
      case_strength: caseStrength,
      base_sentence_days: config.sentenceDays,
      bail_amount: bail,
      prior_convictions: profile.priors,
      court_type: profile.courtType,
      bail_type: 'cash',
      arrest_visibility: profile.heat > 70 ? 'public' : 'quiet',
      lawyer_tier: lawyerTier,
    });

    // 6. Sentence them — update player status to in_prison
    const sentenceEnd = new Date(getVirtualNow() + config.sentenceDays * 24 * 60 * 60 * 1000);
    await Q.updatePlayer(playerId, {
      status: 'in_prison' as any,
      prison_type: config.sentenceDays > 30 ? 'prison' : 'jail' as any,
      prison_sentence_ends: sentenceEnd as any,
      active_case_id: caseId,
    });

    // 7. Admit to prison facility — bridge to prison_inmates table
    // Commissary balance based on outside cash (cash_to_commissary_rate)
    const outsideCash = profile.cashDirty + profile.cashClean;
    const startingCommissary = PRISON_ECONOMY.starting_commissary +
      Math.floor(outsideCash * PRISON_ECONOMY.cash_to_commissary_rate);

    const inmateId = await PQ.admitInmate({
      player_id: playerId,
      facility_id: facility.id,
      case_id: caseId,
      admitted_at: new Date(getVirtualNow()),
      release_at: sentenceEnd,
      commissary_balance: startingCommissary,
    });

    const personality = rollPersonality();
    simInmates.push({
      playerId,
      inmateId,
      facilityId: facility.id,
      city,
      aiState: {
        personality,
        priorities: ['safety', 'connections', 'skills', 'money'],
        seekingPhone: false,
        seekingProtection: false,
        daysSinceIncident: 0,
      },
      sentence: config.sentenceDays,
    });

    log(`    ${profile.name}: ${profile.charges} (${profile.courtType}), lawyer T${lawyerTier}, $${outsideCash} total cash → ${startingCommissary} cigs`);
    log(`    Connections: ${initResult.connectionId ? '1 supplier' : 'none'}, Spots: ${initResult.spotsDiscovered}, Companion: ${initResult.companionId ? 'yes' : 'no'}`);
    log(`    Case: strength=${caseStrength}, bail=$${bail}, sentence=${config.sentenceDays}d`);
    log(`    Admitted to ${facility.name} as ${personality}`);
  }

  // Stats tracking
  const stats = {
    totalTimeBlocks: 0,
    totalEvents: 0,
    totalRelationshipAdvances: 0,
    totalSkillLevelUps: 0,
    totalFights: 0,
    totalShakedowns: 0,
    phonesConfiscated: 0,
    agentDecisions: 0,
    agentLLMDecisions: 0,
    agentRuleDecisions: 0,
  };

  // ── Day Loop ──────────────────────────────────────────────

  for (let day = 1; day <= config.days; day++) {
    log(`\n═══ DAY ${day} — ${formatVirtualTime()} ═══`);

    for (const sim of simInmates) {
      const inmate = await PQ.getInmate(sim.inmateId);
      if (!inmate || inmate.status !== 'active') continue;

      // Check release
      if (inmate.release_at && new Date(getVirtualNow()) >= new Date(inmate.release_at)) {
        log(`  ${sim.aiState.personality} [${sim.city}] RELEASED on day ${day}`);
        const payoff = await calculateReleasePayoff(inmate);
        logEvent({ type: 'release', day, city: sim.city, personality: sim.aiState.personality, payoff });
        log(`    Connections unlocked: ${payoff.connections.length}`);
        log(`    Crew recruits: ${payoff.crewRecruits.length}`);
        log(`    Skills earned: ${payoff.skills.map(s => `${s.skill} L${s.level}`).join(', ') || 'none'}`);
        log(`    Rep boost: +${payoff.reputation.streetRepBoost}`);
        log(`    Obligations: ${payoff.obligations.length}`);
        // Write payoff back to real player record
        try {
          await writePayoffToPlayer(sim.playerId, sim.city, payoff, log);
        } catch (err: any) {
          log(`  [PAYOFF:ERROR] ${sim.aiState.personality}: ${err.message}`);
        }
        await PQ.releaseInmate(sim.inmateId);
        continue;
      }

      const facility = await PQ.getFacility(sim.facilityId);
      if (!facility) continue;

      const agents = await PQ.getAgentsByFacility(sim.facilityId);
      const relationships = await PQ.getRelationships(sim.inmateId);

      // Update AI state for the day
      sim.aiState = await updateAIState(inmate, sim.aiState, relationships, agents);

      // Generate daily events (lockdowns, arrivals, etc.)
      const dailyEvents = await generateDailyEvents(inmate, facility, day, agents);
      stats.totalEvents += dailyEvents.length;

      const isLockdown = dailyEvents.some(e => e.event_type === 'lockdown');

      for (const ev of dailyEvents) {
        if (config.logLevel === 'verbose') {
          log(`  [${sim.aiState.personality}] Daily: ${ev.event_type} — ${ev.description || ''}`);
        }
        logEvent({ type: 'daily_event', day, city: sim.city, ...ev });
      }

      // Economy decisions
      const econActions = await makeEconomyDecisions(inmate, facility, sim.aiState);
      for (const action of econActions) {
        log(`  [${sim.aiState.personality}] Economy: ${action}`);
      }

      // Process time blocks
      const choiceBlocks = TIME_BLOCKS.filter(b => b.isChoiceBlock);
      const blocksToProcess = isLockdown ? [] : choiceBlocks.slice(0, FACILITY_PROFILES[facility.facility_type].choice_blocks_per_day);

      for (const block of blocksToProcess) {
        // Refresh inmate state
        const freshInmate = await PQ.getInmate(sim.inmateId);
        if (!freshInmate || freshInmate.status !== 'active') break;

        const location = chooseLocation(freshInmate, sim.aiState, block.name, facility, relationships, agents);
        const result = await processTimeBlock(freshInmate, facility, day, block.name, location, agents);

        stats.totalTimeBlocks++;
        if (result.relationshipDelta?.newStage) stats.totalRelationshipAdvances++;
        if (result.eventTriggered) {
          stats.totalEvents++;
          if (result.eventTriggered.event_type === 'fight') stats.totalFights++;
          if (result.eventTriggered.event_type === 'shakedown') stats.totalShakedowns++;
          if (result.eventTriggered.event_type === 'phone_confiscated') stats.phonesConfiscated++;
        }

        // Check for skill level-ups (count from narrative which tracks actual level-ups)
        const levelUpMatches = result.narrative.match(/Leveled up/g);
        if (levelUpMatches) {
          stats.totalSkillLevelUps += levelUpMatches.length;
        }

        if (config.logLevel === 'verbose') {
          const agentNote = result.agentMet ? ` — met ${result.agentMet.name}` : '';
          const eventNote = result.eventTriggered ? ` [EVENT: ${result.eventTriggered.event_type}]` : '';
          const xpNote = Object.keys(result.xpGained).length > 0
            ? ` XP: ${Object.entries(result.xpGained).map(([k, v]) => `${k}+${v}`).join(', ')}`
            : '';
          log(`  [${sim.aiState.personality}] ${block.label}: ${location}${agentNote}${eventNote}${xpNote}`);
        }

        logEvent({
          type: 'time_block', day, city: sim.city,
          personality: sim.aiState.personality,
          block: block.name, location,
          agent: result.agentMet?.name || null,
          event: result.eventTriggered?.event_type || null,
          xp: result.xpGained,
          relAdvance: result.relationshipDelta?.newStage || null,
        });
      }

      if (isLockdown) {
        log(`  [${sim.aiState.personality}] LOCKDOWN — all blocks restricted`);
      }
    }

    // ── Process Prison AI Agents ──────────────────────────
    // Each facility's agents take their turns — LLM-powered or rule-based
    const processedFacilities = new Set<string>();
    for (const sim of simInmates) {
      if (processedFacilities.has(sim.facilityId)) continue;
      processedFacilities.add(sim.facilityId);

      const facility = await PQ.getFacility(sim.facilityId);
      if (!facility) continue;

      const agents = await PQ.getAgentsByFacility(sim.facilityId);
      const choiceBlocks = TIME_BLOCKS.filter(b => b.isChoiceBlock);
      const currentBlock = choiceBlocks[day % choiceBlocks.length]?.name || 'afternoon';

      let decisions: AgentDecision[] = [];
      try {
        decisions = await processPrisonAgentBatch(facility, agents, currentBlock, config.agentsPerBlock);
      } catch (err: any) {
        log(`  [AI:ERROR] Agent batch failed day ${day}: ${err.message}. Skipping agents this day.`);
      }

      for (const d of decisions) {
        stats.agentDecisions++;
        if (d.usedLLM) stats.agentLLMDecisions++;
        else stats.agentRuleDecisions++;

        if (config.logLevel === 'verbose') {
          log(`  [AI:${d.role}] ${d.agentName}: ${d.toolCalled} → ${d.result.substring(0, 80)}`);
        }
        logEvent({
          type: 'agent_decision', day, city: sim.city,
          agentName: d.agentName, role: d.role,
          tool: d.toolCalled, args: d.toolArgs,
          result: d.result, usedLLM: d.usedLLM,
        });
      }
    }

    // Flush buffered writes at end of each day (events, choices, economy in one transaction)
    const flushed = await flushWrites();
    if (config.logLevel === 'verbose' && flushed > 0) {
      log(`  [DB] Flushed ${flushed} buffered writes`);
    }

    // Clear read cache at day boundary (inmates may have changed)
    const { clearTickCache } = await import('../db/db-layer.js');
    clearTickCache();

    // Advance clock by one day
    advanceTicks(TICKS_PER_DAY);
  }

  // ── Final Report ──────────────────────────────────────────

  const report: PrisonSimReport = {
    daysSimulated: config.days,
    inmateCount: config.inmateCount,
    cities: config.cities,
    stats,
    releases: [],
    durationMs: Math.round(performance.now() - startReal),
  };

  // Calculate final payoffs and write back to real player records
  for (const sim of simInmates) {
    const inmate = await PQ.getInmate(sim.inmateId);
    if (!inmate) continue;
    const payoff = await calculateReleasePayoff(inmate);

    // Write prison results back to the real player record
    try {
      await writePayoffToPlayer(sim.playerId, sim.city, payoff, log);
    } catch (err: any) {
      log(`  [PAYOFF:ERROR] Failed writing payoff for ${sim.aiState.personality}: ${err.message}`);
    }

    report.releases.push({
      city: sim.city,
      personality: sim.aiState.personality,
      daysServed: inmate.total_days_served,
      payoff,
    });
  }

  // Write report
  const reportPath = path.join(outputDir, 'prison-sim-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  log(`\n═══ SIMULATION COMPLETE ═══`);
  log(`Duration: ${(report.durationMs / 1000).toFixed(1)}s`);
  log(`Time blocks processed: ${stats.totalTimeBlocks}`);
  log(`Events fired: ${stats.totalEvents}`);
  log(`Relationship advances: ${stats.totalRelationshipAdvances}`);
  log(`Skill level-ups: ${stats.totalSkillLevelUps}`);
  log(`Fights: ${stats.totalFights}, Shakedowns: ${stats.totalShakedowns}`);
  log(`Phones confiscated: ${stats.phonesConfiscated}`);
  log(`Agent decisions: ${stats.agentDecisions} (LLM: ${stats.agentLLMDecisions}, Rule: ${stats.agentRuleDecisions})`);
  const llmStats = getLLMStats();
  log(`LLM stats: ${llmStats.successes} successes, ${llmStats.failures} failures`);
  log(`Report: ${reportPath}`);

  return report;
}

// ── Report Type ─────────────────────────────────────────────

export interface PrisonSimReport {
  daysSimulated: number;
  inmateCount: number;
  cities: string[];
  stats: {
    totalTimeBlocks: number;
    totalEvents: number;
    totalRelationshipAdvances: number;
    totalSkillLevelUps: number;
    totalFights: number;
    totalShakedowns: number;
    phonesConfiscated: number;
    agentDecisions: number;
    agentLLMDecisions: number;
    agentRuleDecisions: number;
  };
  releases: Array<{
    city: string;
    personality: string;
    daysServed: number;
    payoff: any;
  }>;
  durationMs: number;
}

// ── CLI Args Parser ─────────────────────────────────────────

export function parseArgs(args: string[]): PrisonSimConfig {
  const getArg = (name: string, def: string): string => {
    const match = args.find(a => a.startsWith(`--${name}=`));
    return match ? match.split('=')[1] : def;
  };

  const days = parseInt(getArg('days', '30'));
  const inmates = parseInt(getArg('inmates', '4'));
  const sentence = parseInt(getArg('sentence', '30'));
  const logLevel = getArg('log', 'events') as 'quiet' | 'events' | 'verbose';
  const city = getArg('city', '');
  const allCities = args.includes('--all-cities');
  const facilityType = getArg('facility', 'auto') as FacilityType | 'auto';
  const enableLLM = !args.includes('--no-llm');
  const llmEndpoint = getArg('llm-endpoint', 'http://localhost:8000');
  const agentsPerBlock = parseInt(getArg('agents-per-block', '10'));

  let cities: string[];
  if (allCities) {
    cities = Object.keys(CITY_FACILITIES);
  } else if (city) {
    cities = [city];
  } else {
    cities = ['new_york']; // default
  }

  return {
    days,
    inmateCount: inmates,
    cities,
    facilityType,
    logLevel,
    outputDir: getArg('output', './prison-sim-output'),
    sentenceDays: sentence,
    enableLLM,
    llmEndpoint,
    agentsPerBlock,
  };
}

// ── CLI Entry Point ─────────────────────────────────────────

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const config = parseArgs(args);

  console.log(`\nPrison Sim — ${config.days} days, ${config.inmateCount} inmates`);
  console.log(`Cities: ${config.cities.join(', ')}`);
  console.log(`Sentence: ${config.sentenceDays} days`);
  console.log(`LLM: ${config.enableLLM ? config.llmEndpoint : 'disabled (rule-based)'}`);
  console.log(`Log level: ${config.logLevel}\n`);

  runPrisonSimulation(config)
    .then(report => {
      console.log(`\nDone in ${(report.durationMs / 1000).toFixed(1)}s`);
      process.exit(0);
    })
    .catch(err => {
      console.error('Prison sim failed:', err.message);
      console.error(err.stack);
      process.exit(1);
    })
    .finally(() => closePool().catch(() => {}));
}

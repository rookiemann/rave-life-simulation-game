/**
 * Prison Gameplay Tick — processes daily prison life for all incarcerated players.
 *
 * Runs every tick as part of the lifecycle. For each active prison_inmates record:
 *   - Generates daily events (lockdowns, shakedowns, arrivals)
 *   - Processes time blocks (location, XP, relationships, events)
 *   - Runs economy decisions (phone, protection purchases)
 *   - Runs prison agent AI batch (parallel, LLM or rule-based)
 *   - Increments total_days_served
 *   - Flushes buffered writes
 *
 * One game day = TICKS_PER_PRISON_DAY ticks (configurable). The tick handler
 * accumulates partial progress and triggers a full prison day when the threshold
 * is reached.
 */

import * as PQ from '../prison-sim/queries.js';
import { flushWrites } from '../prison-sim/queries.js';
import {
  processTimeBlock, generateDailyEvents, calculateReleasePayoff,
} from '../prison-sim/engines.js';
import {
  chooseLocation, rollPersonality, updateAIState, makeEconomyDecisions,
  type PrisonAIState,
} from '../prison-sim/prison-ai.js';
import { processPrisonAgentBatch, setLLMClient } from '../prison-sim/agent-scheduler.js';
import {
  FACILITY_PROFILES, TIME_BLOCKS, PRISON_ECONOMY,
  CITY_FACILITIES,
  type FacilityType,
} from '../prison-sim/config.js';
import type { PrisonInmate, PrisonFacility } from '../prison-sim/models.js';
import { writePayoffToPlayer } from '../prison-sim/release.js';
import { processPrisonReleases as processBasicReleases } from './prison-tick.js';
import * as Q from '../db/queries.js';
import { PRISON, GOOD_TIME, PAROLE_OFFICER_CONFIG } from '../config/law.js';
import { query as rawQuery } from '../db/sqlite.js';
import * as CQ from '../db/connection-queries.js';
import { getJailLawyerMessage } from '../config/hangouts.js';
import { TRUST_THRESHOLDS } from '../config/connections.js';
import { spawnParoleOfficer } from './po-tick.js';
import { simLogger } from '../sim/sim-logger.js';
import { getVirtualNow } from '../sim/sim-clock.js';

// AI state is ephemeral per session — stored in memory keyed by inmate ID
const inmateAIStates = new Map<string, PrisonAIState>();

// Track which game day each inmate was last processed for (survives within session).
// On restart, we use the DB column prison_inmates.last_processed_day as fallback.
const inmateLastDayProcessed = new Map<string, number>();

// Ticks between prison day processing (every 6 ticks = ~3 min real, represents 1 prison day)
const TICKS_PER_PRISON_DAY = 6;
let prisonTickCounter = 0;

/**
 * Assign the correct facility for a player based on their case.
 * Called from prison-tick.ts on conviction.
 */
export async function assignFacility(
  playerId: string,
  caseId: string,
  city: string,
  charges: string,
  courtType: string,
  sentenceDays: number,
): Promise<string | null> {
  const cityConfig = CITY_FACILITIES[city];
  if (!cityConfig) return null;

  // Pick facility type based on charges and sentence
  let targetType: FacilityType;
  if (courtType === 'federal') {
    if (sentenceDays > 90) {
      targetType = 'federal_pen';
    } else {
      targetType = cityConfig.federal_detention?.type ?? cityConfig.state_or_federal.type;
    }
  } else if (sentenceDays <= 14) {
    targetType = cityConfig.county.type;
  } else {
    targetType = cityConfig.state_or_federal.type;
  }

  // Find the facility in DB
  let facility = await PQ.getFacilityByCity(city, targetType);
  if (!facility) {
    // Fallback: any facility in this city
    facility = await PQ.getFacilityByCity(city);
  }
  if (!facility) return null;

  // Calculate starting commissary from outside cash
  const player = await Q.getPlayer(playerId);
  const outsideCash = player ? (player.cash_dirty + player.cash_clean) : 0;
  const startingCommissary = PRISON_ECONOMY.starting_commissary +
    Math.floor(outsideCash * PRISON_ECONOMY.cash_to_commissary_rate);

  // Admit inmate
  const sentenceEnd = new Date(getVirtualNow() + sentenceDays * 24 * 60 * 60 * 1000);
  const inmateId = await PQ.admitInmate({
    player_id: playerId,
    facility_id: facility.id,
    case_id: caseId,
    admitted_at: new Date(getVirtualNow()),
    release_at: sentenceEnd,
    commissary_balance: startingCommissary,
  });

  // Initialize AI state
  inmateAIStates.set(inmateId, {
    personality: rollPersonality(),
    priorities: ['safety', 'connections', 'skills', 'money'],
    seekingPhone: false,
    seekingProtection: false,
    daysSinceIncident: 0,
  });

  return inmateId;
}

/**
 * Main prison gameplay tick — called from lifecycle-tick.
 * Processes one prison "day" every TICKS_PER_PRISON_DAY ticks.
 */
export async function processPrisonGameplay(): Promise<void> {
  prisonTickCounter++;
  if (prisonTickCounter % TICKS_PER_PRISON_DAY !== 0) return;

  // Use virtual clock for game day — survives process restarts (same time = same day)
  const SIM_EPOCH = new Date('1996-03-25T00:00:00Z').getTime(); // game start date
  const virtualNow = getVirtualNow();
  const gameDay = Math.floor((virtualNow - SIM_EPOCH) / (24 * 60 * 60 * 1000));

  // Get all active inmates
  const activeInmates = await PQ.getActiveInmates();
  if (activeInmates.length === 0) return;

  // Group by facility for agent processing
  const facilityInmates = new Map<string, PrisonInmate[]>();

  for (const inmate of activeInmates) {
    // Check in-memory cache first, then fall back to DB column
    let lastDay = inmateLastDayProcessed.get(inmate.id);
    if (lastDay === undefined) {
      // On restart, read from DB to avoid reprocessing
      lastDay = (inmate as any).last_processed_day ?? -1;
    }
    if (lastDay! >= gameDay) continue;

    const group = facilityInmates.get(inmate.facility_id) ?? [];
    group.push(inmate);
    facilityInmates.set(inmate.facility_id, group);
  }

  // Process each facility's inmates concurrently
  const facilityPromises = Array.from(facilityInmates.entries()).map(
    ([facilityId, inmates]) => processOneFacility(facilityId, inmates, gameDay),
  );

  await Promise.allSettled(facilityPromises);

  // Flush all buffered writes
  await flushWrites();

  const totalInmates = Array.from(facilityInmates.values()).reduce((s, arr) => s + arr.length, 0);
  console.log(`[prison] Game day ${gameDay}: ${totalInmates} inmates across ${facilityInmates.size} facilities processed.`);

  // Jail lawyer approach — lawyers proactively reach out to jailed players
  await processJailLawyerApproach();
}

/**
 * Process one facility's inmates for a game day.
 */
async function processOneFacility(
  facilityId: string,
  inmates: PrisonInmate[],
  gameDay: number,
): Promise<void> {
  const facility = await PQ.getFacility(facilityId);
  if (!facility) return;

  const agents = await PQ.getAgentsByFacility(facilityId);
  const profile = FACILITY_PROFILES[facility.facility_type];

  // Process each inmate's day
  for (const inmate of inmates) {
    try {
      await processInmateDay(inmate, facility, agents, profile, gameDay);
      inmateLastDayProcessed.set(inmate.id, gameDay);
      // Persist to DB so restarts don't reprocess the same day
      try {
        await rawQuery('UPDATE prison_inmates SET last_processed_day = ? WHERE id = ?', [gameDay, inmate.id]);
      } catch { /* column may not exist yet — non-critical */ }
    } catch (err: any) {
      console.error(`[prison-gameplay] Inmate ${inmate.id} day error: ${err.message}`);
    }
  }

  // Process prison agent AI for this facility (parallel batch)
  try {
    const choiceBlocks = TIME_BLOCKS.filter(b => b.isChoiceBlock);
    const currentBlock = choiceBlocks[gameDay % choiceBlocks.length]?.name || 'afternoon';
    await processPrisonAgentBatch(facility, agents, currentBlock, 10);
  } catch (err: any) {
    console.error(`[prison-gameplay] Agent batch error facility ${facilityId}: ${err.message}`);
  }
}

/**
 * Process a single inmate's day — events, time blocks, economy.
 */
async function processInmateDay(
  inmate: PrisonInmate,
  facility: PrisonFacility,
  agents: any[],
  profile: any,
  gameDay: number,
): Promise<void> {
  // Get or create AI state
  let aiState = inmateAIStates.get(inmate.id);
  if (!aiState) {
    aiState = {
      personality: rollPersonality(),
      priorities: ['safety', 'connections', 'skills', 'money'],
      seekingPhone: false,
      seekingProtection: false,
      daysSinceIncident: 0,
    };
    inmateAIStates.set(inmate.id, aiState);
  }

  const relationships = await PQ.getRelationships(inmate.id);

  // Update AI state for the day
  aiState = await updateAIState(inmate, aiState, relationships, agents);
  inmateAIStates.set(inmate.id, aiState);

  // Generate daily events (lockdowns, arrivals, shakedowns)
  const dailyEvents = await generateDailyEvents(inmate, facility, gameDay, agents);
  const isLockdown = dailyEvents.some(e => e.event_type === 'lockdown');

  // Economy decisions (phone upgrades, protection purchases)
  await makeEconomyDecisions(inmate, facility, aiState);

  // Process time blocks (location choices, XP, relationships)
  if (!isLockdown) {
    const choiceBlocks = TIME_BLOCKS.filter(b => b.isChoiceBlock);
    const blocksToProcess = choiceBlocks.slice(0, profile.choice_blocks_per_day);

    for (const block of blocksToProcess) {
      // Re-fetch inmate for fresh state (commissary may have changed)
      const freshInmate = await PQ.getInmate(inmate.id);
      if (!freshInmate || freshInmate.status !== 'active') break;

      const location = chooseLocation(freshInmate, aiState, block.name, facility, relationships, agents);
      await processTimeBlock(freshInmate, facility, gameDay, block.name, location, agents);
    }
  }

  // Increment days served + calculate good time credits
  const hadIncidentToday = dailyEvents.some(e =>
    ['fight_involved', 'stabbing', 'riot', 'contraband_found', 'drug_test'].includes(e.event_type)
  );
  const isCleanDay = !hadIncidentToday;
  const newGoodBehaviorDays = isCleanDay
    ? inmate.good_behavior_days + 1
    : inmate.good_behavior_days;

  // Good time credit: exact federal math (54 days/year per clean day, scaled by facility)
  let goodTimeEarned = (inmate as any).good_time_earned ?? 0;
  if (isCleanDay) {
    const goodTimeCredit = GOOD_TIME.base_rate_per_day * profile.good_behavior_multiplier;
    goodTimeEarned += goodTimeCredit;
  }

  // Good time loss from incidents
  for (const event of dailyEvents) {
    const loss = GOOD_TIME.loss_per_incident[event.event_type] ?? 0;
    if (loss > 0) {
      goodTimeEarned = Math.max(0, goodTimeEarned - loss);
    }
  }

  // Recalculate release date based on good time
  if (!inmate.release_at || !inmate.admitted_at) return; // safety: can't calc without dates
  const originalSentenceMs = new Date(inmate.release_at).getTime() - new Date(inmate.admitted_at).getTime();
  const originalSentenceDays = originalSentenceMs / (24 * 60 * 60 * 1000);

  // Determine minimum served percentage
  const isFederal = profile.type === 'federal_pen' || profile.type === 'federal_detention';
  const minServedPct = isFederal
    ? GOOD_TIME.federal_minimum_served_pct   // 85% federal minimum
    : profile.sentence_reduction_possible
      ? GOOD_TIME.state_minimum_served_pct   // 50% state minimum
      : 1.0;                                  // no reduction possible

  // Effective days to serve = original - good time, clamped to minimum
  const minDays = originalSentenceDays * minServedPct;
  const effectiveDays = Math.max(minDays, originalSentenceDays - goodTimeEarned);
  const newReleaseAt = new Date(new Date(inmate.admitted_at).getTime() + effectiveDays * 24 * 60 * 60 * 1000);

  await PQ.updateInmate(inmate.id, {
    total_days_served: inmate.total_days_served + 1,
    good_behavior_days: newGoodBehaviorDays,
    good_time_earned: goodTimeEarned,
    release_at: newReleaseAt,
  } as any);

  // Dispatch prison day event to main game (for WebSocket push)
  await Q.dispatchEvent('prison.day_complete', {
    player_id: inmate.player_id,
    game_day: gameDay,
    facility: facility.name,
    events: dailyEvents.length,
    lockdown: isLockdown,
    days_served: inmate.total_days_served + 1,
    good_time_earned: Math.floor(goodTimeEarned),
    effective_release: newReleaseAt.toISOString(),
  }, { targetPlayerId: inmate.player_id, priority: 'normal' });
}

/**
 * Enhanced prison release — calculates payoff from prison_inmates, then releases.
 * Replaces the basic release in prison-tick.ts.
 */
export async function processPrisonReleasesWithPayoff(): Promise<void> {
  const players = await Q.getAlivePlayers();
  const now = new Date(getVirtualNow()); // Must use virtual time — sentence_end was stored using getVirtualNow()
  let releasedCount = 0;
  let legacyReleaseCount = 0;

  for (const p of players) {
    if ((p.status !== 'in_jail' && p.status !== 'in_prison') || !p.prison_sentence_ends) continue;

    const sentenceEnd = new Date(p.prison_sentence_ends);
    if (sentenceEnd > now) continue;

    // Check for prison_inmates record (new system)
    const inmate = await PQ.getInmateByPlayer(p.id);

    if (inmate) {
      // Full payoff from prison game
      try {
        const payoff = await calculateReleasePayoff(inmate);
        await writePayoffToPlayer(p.id, p.city ?? 'new_york', payoff, (msg) => {
          console.log(`[prison-release] ${p.street_name}: ${msg}`);
        });
        await PQ.releaseInmate(inmate.id);

        // Clean up AI state
        inmateAIStates.delete(inmate.id);
        inmateLastDayProcessed.delete(inmate.id);

        // Spawn PO for federal supervised release
        const facility = await PQ.getFacility(inmate.facility_id);
        const isFederal = facility && (facility.facility_type === 'federal_pen' || facility.facility_type === 'federal_detention');
        if (isFederal && PAROLE_OFFICER_CONFIG.federal_supervised_release) {
          try {
            await spawnParoleOfficer(
              p.id,
              p.city ?? 'new_york',
              'supervised_release',
              PAROLE_OFFICER_CONFIG.supervised_release_days,
            );
            console.log(`[prison-release] ${p.street_name} assigned supervised release PO`);
          } catch (err: any) {
            console.error(`[prison-release] PO spawn error: ${err.message}`);
          }
        }

        releasedCount++;
        console.log(`[prison] RELEASED: ${p.street_name} with payoff — ${payoff.connections.length} connections, ${payoff.crewRecruits.length} crew, ${payoff.skills.length} skills.`);
      } catch (err: any) {
        console.error(`[prison-release] Payoff error for ${p.id}: ${err.message}`);
        // Fallback: basic release
        await Q.updatePlayer(p.id, {
          status: 'active' as any,
          prison_sentence_ends: null,
          prison_type: null,
        });
        if (inmate) await PQ.releaseInmate(inmate.id);
      }
    } else {
      // Legacy release (no prison_inmates record — pre-integration arrests)
      const sentenceStart = p.last_action_at ? new Date(p.last_action_at) : now;
      const daysServed = Math.max(1, Math.round((now.getTime() - sentenceStart.getTime()) / (1000 * 60 * 60 * 24)));
      const heatReduction = PRISON.release_heat_reduction_per_day * daysServed;

      await Q.updatePlayer(p.id, {
        status: 'active' as any,
        prison_sentence_ends: null,
        prison_type: null,
      });
      await Q.adjustHeat(p.id, -heatReduction, p.city ?? undefined);

      legacyReleaseCount++;
      console.log(`[prison] RELEASED (legacy): ${p.street_name} after ${daysServed} days. Heat -${heatReduction}.`);

      await Q.dispatchEvent('prison.release', {
        player_id: p.id,
        days_served: daysServed,
        heat_reduction: heatReduction,
      }, { priority: 'normal', targetPlayerId: p.id });
    }
  }

  if (releasedCount > 0 || legacyReleaseCount > 0) {
    console.log(`[prison] Releases: ${releasedCount} with payoff, ${legacyReleaseCount} legacy.`);
  }
}

/**
 * Jail Lawyer Approach — lawyers proactively reach out to newly arrested players.
 *
 * When a player gets arrested, lawyers in the city send SMS:
 * - Tier 1 (public defender) approaches within 1 prison day
 * - Tier 2 approaches within 5 prison days
 * - Tier 3+ approaches within 10 prison days
 * Max 2 lawyer approaches per case (1 public defender + 1 private)
 */
async function processJailLawyerApproach(): Promise<void> {
  // Find cases that haven't been lawyer-approached yet
  const unapproachedCases = await rawQuery<any>(
    `SELECT pc.*, p.city, p.street_name, p.username
     FROM prison_cases pc
     JOIN players p ON p.id = pc.player_id
     WHERE (p.status = 'in_jail' OR p.status = 'in_prison')
       AND pc.lawyer_approached = 0
       AND pc.stage != 'resolved'`,
    []
  );

  for (const pcase of unapproachedCases) {
    if (!pcase.city) continue;

    const lawyers = await Q.getAgentsByTypeAndCity('lawyer', pcase.city);
    if (lawyers.length === 0) continue;

    // Sort by tier (public defenders first)
    const tiered = lawyers
      .filter(l => l.status === 'active')
      .map(l => {
        const ls = l.agent_state ? JSON.parse(l.agent_state) : {};
        return { agent: l, tier: ls.lawyer_tier ?? 1 };
      })
      .sort((a, b) => a.tier - b.tier);

    if (tiered.length === 0) continue;

    let approached = 0;

    for (const { agent, tier } of tiered) {
      if (approached >= 2) break; // max 2 lawyers per case

      // Check existing connection
      const existing = await CQ.getConnectionBetween(pcase.player_id, agent.id);
      if (existing && existing.status === 'active') continue;

      // Calculate retainer cost
      const retainerCost = tier * 5000;

      // Format approach message
      const message = getJailLawyerMessage(tier, agent.name, retainerCost);

      // Send SMS
      try {
        await Q.sendMessage(agent.id, 'agent', pcase.player_id, 'player', message);
      } catch { /* SMS is best-effort */ }

      // Create connection
      const thresholds = TRUST_THRESHOLDS['lawyer'];
      const connId = await CQ.createUnifiedConnection({
        entity_a_id: pcase.player_id,
        entity_a_type: 'player',
        entity_b_id: agent.id,
        entity_b_type: 'agent',
        connection_type: 'lawyer',
        city: pcase.city,
        trust_score: thresholds.initial,
        formation_type: 'cold_approach' as any,
      });

      await CQ.createConnectionMemory({
        connection_id: connId,
        event_type: 'first_contact',
        content: `Lawyer ${agent.name} reached out in jail — tier ${tier}`,
        importance: 6,
        city: pcase.city,
      });

      approached++;
      try { simLogger.tickCounters.lawyerJailApproaches++; } catch {}
      console.log(`[prison-lawyer] Tier ${tier} lawyer "${agent.name}" approached ${pcase.street_name ?? pcase.username} in ${pcase.city}`);
    }

    // Mark case as approached
    await rawQuery(
      `UPDATE prison_cases SET lawyer_approached = 1, lawyer_approached_at = datetime('now') WHERE id = ?`,
      [pcase.id]
    );
  }
}

/**
 * Wire the LLM client for prison agents. Called once at server/sim startup.
 */
export async function wirePrisonLLM(_endpoint?: string): Promise<void> {
  const { chatCompletion } = await import('../services/llm-client.js');
  setLLMClient({
    async chat(messages: any[], options?: any) {
      const result = await chatCompletion({
        messages,
        temperature: options?.temperature ?? 0.8,
        max_tokens: options?.max_tokens ?? 256,
      }, 30_000);
      if (result.error) throw new Error(result.error);
      return {
        content: result.content ?? '',
        tool_calls: undefined,
      };
    },
  });
}

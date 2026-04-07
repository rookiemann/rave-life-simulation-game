/**
 * Agent Tick Scheduler — makes AI characters think and act.
 *
 * Each slow tick, a batch of agents are selected to take their turn.
 * The scheduler:
 *   1. Picks agents to process (priority-sorted, capped per tick)
 *   2. Tries LLM-powered decisions via engine.runner.runDecision()
 *   3. Falls back to rule-based decision trees if LLM is unavailable
 *   4. Tool execution produces side effects on the game world
 *
 * Processing caps:
 *   - Max 20 agents per tick (to avoid performance issues)
 *   - Each agent acts once per ~30 ticks (15 minutes)
 *   - Priority agents (cops with active cases, rivals in conflict) act more often
 */

import type { Engine, AgentDecisionRequest, AgentDecisionResult } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';
import type { Agent } from '../db/models.js';
import { COPS, CREW, HIT, FACTION, PITFALLS, ATTITUDE_MODIFIERS, IA_CONFIG } from '../config/game.js';
import { AGENT_TYPES } from '../config/agents.js';
import type { CopState, CopRank } from '../db/agent-state.js';
import type { AgentType } from '../config/agents.js';
import { recordGameMemory } from './memory-bridge.js';
import { evaluateAgentInteractions } from '../engine/interaction-engine.js';
import { buildInnerVoice } from '../brain/inner-voice.js';
import type { PersonaTraits, Ambition } from '../brain/types.js';
import { getCurrentTimePeriod, isWeekend as isWeekendNow } from '../engine/time-of-day.js';
import {
  getStrategicNotebook, setStrategicNotebook, addObservation,
  formatStrategicNotebook, generateObservations, generateIntelObservation,
  expireStaleEntries, decayImportance,
} from '../brain/planning-engine.js';
import type { StrategicNotebook } from '../brain/types.js';
import { getProprioceptionLimits } from '../config/providers.js';
import * as fs from 'fs';
import * as path from 'path';
import { query as rawQuery } from '../db/sqlite.js';
import { COP_USE_LLM, NARRATIVE_LLM_TYPES } from '../config/ear.js';
import { narrativeLLMDecision } from '../sim/narrative-prompt.js';
import { buildMemoryBlock, createMemory } from '../services/memory-service.js';
import { analyzePlayerPatterns } from '../engine/pattern-recognition.js';
import { bridgeConnectionToDrugConnection } from '../engine/connection-bridge.js';
import { applyGirlfriendEffects } from '../sim/girlfriend-ai.js';
import type { GirlfriendActionResult, GirlfriendEffect } from '../sim/girlfriend-ai.js';
import { DRUGS as DRUG_CONFIG } from '../config/game.js';
import { createUnifiedConnection, getConnectionBetween } from '../db/connection-queries.js';

const AGENTS_PER_TICK = 100; // bumped from 60 — non-cop agents were starving (30 slots for ~1000 agents)
const COP_SLOTS_PER_TICK = 30; // Cops still get 30 guaranteed slots (now 30% of 100 instead of 50% of 60)
const STANDARD_COP_MIN_SLOTS = 15; // Of cop slots, guarantee at least 15 for case-building cops
const MIN_TICKS_BETWEEN_ACTIONS = 10; // ~5 minutes minimum between agent actions
let engineRef: Engine | null = null;
let agentLLMFailures = 0;
let agentLLMSuccesses = 0;
let lastFailureResetTick = 0;
const FAILURE_RESET_INTERVAL = 100; // Reset failure counters every 100 ticks (~50 min)

/** Collects significant events during a tick for summary logging */
const agentSignificantEvents: string[] = [];

export function setEngine(engine: Engine): void {
  engineRef = engine;
}

export function getEngine(): Engine | null {
  return engineRef;
}

/** Get agent LLM failure stats for monitoring */
export function getAgentLLMStats(): { failures: number; successes: number } {
  return { failures: agentLLMFailures, successes: agentLLMSuccesses };
}

/** Get narrative LLM stats (imported from narrative-prompt module) */
export async function getNarrativeAgentStats() {
  try {
    const { getNarrativeStats } = await import('../sim/narrative-prompt.js');
    return getNarrativeStats();
  } catch { return null; }
}

/**
 * Main entry point — called from handler orchestrator.
 * Selects and processes a batch of agents.
 */
export async function processAgentTick(): Promise<number> {
  const logPath = path.join(process.cwd(), 'sim-output', 'agent-debug.log');
  const debugLog = (msg: string) => { try { fs.appendFileSync(logPath, `[${new Date(Date.now()).toISOString()}] ${msg}\n`); } catch {} };
  try {
  debugLog(`processAgentTick START`);

  // Periodically reset LLM failure counters so transient outages don't permanently suppress warnings
  lastFailureResetTick++;
  if (lastFailureResetTick >= FAILURE_RESET_INTERVAL) {
    if (agentLLMFailures > 0) {
      debugLog(`Resetting LLM failure counters (was: ${agentLLMFailures} failures, ${agentLLMSuccesses} successes)`);
    }
    agentLLMFailures = 0;
    agentLLMSuccesses = 0;
    lastFailureResetTick = 0;
  }

  const allAgents = await Q.getAllActiveAgents();
  debugLog(`getAllActiveAgents returned ${allAgents.length}`);
  if (allAgents.length === 0) return 0;

  const now = Date.now();
  let processed = 0;

  // Filter out passive agent types — they have their own tick systems
  // girlfriend: girlfriend-ai.ts + girlfriend-mission-tick.ts
  // family: event-reactive only (confront/worry triggered by events)
  const PASSIVE_TYPES = new Set(['family']); // girlfriend now uses narrative LLM via NARRATIVE_LLM_TYPES

  // Filter to agents that haven't acted recently and aren't passive
  const eligible = allAgents.filter(a => {
    if (PASSIVE_TYPES.has(a.agent_type)) return false;
    if (!a.last_action_at) return true;
    const elapsed = (now - new Date(a.last_action_at).getTime()) / 1000;
    return elapsed >= MIN_TICKS_BETWEEN_ACTIONS * 30;
  });

  // Context filter — skip LLM for agents with nothing meaningful to decide.
  // They keep memories/personality and are still chattable, but don't burn GPU
  // time saying "nothing happened" every tick. Rule-based fallback handles idle agents.
  const hasActiveContext = (a: Agent): boolean => {
    const st = a.agent_state ? JSON.parse(a.agent_state) : {};
    switch (a.agent_type) {
      case 'cop':
        // Cops with active cases or targets need LLM; idle patrol cops don't
        return !!(st.active_case_target || st.case_strength > 10 || st.warrant_active);
      case 'girlfriend':
        // Only LLM if assigned to a player (has a relationship)
        return !!(st.player_id || st.assigned_player_id || a.primary_player_id);
      case 'crime_boss':
        // Bosses with attention on players or active orders need LLM
        return !!(st.current_target || st.active_order || st.attention_targets?.length > 0);
      case 'supplier':
        // Suppliers with recent customer activity need LLM
        return !!(st.last_sale_tick || st.active_customers?.length > 0 || a.primary_player_id);
      case 'snitch':
        return true; // only 1, always active
      case 'lawyer':
        return !!(a.primary_player_id); // only if assigned to a player
      default:
        return true; // crew, companion, etc — let them through
    }
  };

  const contextEligible = eligible.filter(hasActiveContext);
  const skippedForContext = eligible.length - contextEligible.length;
  if (skippedForContext > 0) {
    debugLog(`Context filter: ${contextEligible.length} active, ${skippedForContext} skipped (no active context)`);
  }

  // Split into cops and non-cops, then guarantee cops get slots
  const eligibleCops = contextEligible.filter(a => a.agent_type === 'cop');
  const eligibleOthers = contextEligible.filter(a => a.agent_type !== 'cop');

  // Further split cops: standard (beat/detective/lead) vs specialized (undercover/DEA/IA/chief)
  // Standard cops build cases and make arrests — they MUST get slots
  const STANDARD_RANKS = new Set(['beat_cop', 'detective', 'lead_detective']);
  const eligibleStandardCops = eligibleCops.filter(a => {
    const state = a.agent_state ? JSON.parse(a.agent_state) : {};
    return STANDARD_RANKS.has(state.rank ?? 'beat_cop');
  });
  const eligibleSpecialCops = eligibleCops.filter(a => {
    const state = a.agent_state ? JSON.parse(a.agent_state) : {};
    return !STANDARD_RANKS.has(state.rank ?? 'beat_cop');
  });

  // Sort each group by priority, with randomization for equal-priority agents
  // This ensures different cops get picked each cycle (not always the same 15)
  const shuffledSort = (arr: typeof eligible) => {
    // Fisher-Yates shuffle first, then stable sort by priority
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    arr.sort((a, b) => getAgentPriority(b) - getAgentPriority(a));
  };
  shuffledSort(eligibleStandardCops);
  shuffledSort(eligibleSpecialCops);
  shuffledSort(eligibleOthers);

  // Standard cops get guaranteed minimum, special cops fill remaining cop slots
  const standardBatch = eligibleStandardCops.slice(0, STANDARD_COP_MIN_SLOTS);
  const specialBatch = eligibleSpecialCops.slice(0, COP_SLOTS_PER_TICK - standardBatch.length);
  const copBatch = [...standardBatch, ...specialBatch];
  const otherBatch = eligibleOthers.slice(0, AGENTS_PER_TICK - copBatch.length);
  const batch = [...copBatch, ...otherBatch];
  // Process agents in PARALLEL — vLLM handles batching on the GPU side.
  // This turns 20 × 2s sequential = 40s into ~2-4s parallel.

  // Track actions by type for summary logging
  const actionTracker: Record<string, { count: number; significant: string[] }> = {};
  const batchByType = new Map<string, number>();
  for (const a of batch) {
    const t = a.agent_type ?? 'unknown';
    batchByType.set(t, (batchByType.get(t) ?? 0) + 1);
  }

  const results = await Promise.allSettled(
    batch.map(agent => processAgentAction(agent))
  );
  let failures = 0;
  for (const r of results) {
    if (r.status === 'fulfilled') processed++;
    else if (r.status === 'rejected') {
      failures++;
      const msg = `Agent action rejected: ${r.reason?.message ?? r.reason}`;
      console.error(msg);
      debugLog(msg);
    }
  }

  // Build summary log line
  const typeParts: string[] = [];
  for (const [type, count] of batchByType.entries()) {
    typeParts.push(`${count} ${type}s`);
  }
  const sigEvents = agentSignificantEvents.splice(0);
  const sigPart = sigEvents.length > 0 ? ` | ${sigEvents.join(', ')}` : '';
  const failPart = failures > 0 ? `, ${failures} failed` : '';
  console.log(`[agents] Processed ${processed}/${batch.length} agents: ${typeParts.join(', ')}${failPart}${sigPart}`);

  debugLog(`processAgentTick END — processed ${processed}/${batch.length} (${eligibleCops.length} eligible cops, ${eligibleOthers.length} eligible others)`);
  return processed;
  } catch (err: any) {
    fs.appendFileSync('./sim-output/agent-debug.log', `[${new Date(Date.now()).toISOString()}] processAgentTick CRASH: ${err.message}\n${err.stack}\n`);
    throw err;
  }
}

/**
 * Get priority score for an agent (higher = acts sooner).
 */
function getAgentPriority(agent: Agent): number {
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  let priority = 0;

  switch (agent.agent_type) {
    case 'cop': {
      if (state.active_case_target) priority += 5;
      if ((state.case_strength ?? 0) >= 60) priority += 3;
      // Phase 3: rank-based priority boosts
      const rank = state.rank as CopRank | undefined;
      if (rank === 'undercover' || rank === 'dea_undercover' || rank === 'interpol_undercover') {
        if (state.cover_intact) priority += 4; // active undercover op
      }
      if (rank === 'ia_investigator') priority += 2;
      if (rank?.startsWith('dea_')) priority += 2;
      break;
    }
    case 'crime_boss':
      if ((state.territory_strength ?? 0) > 30) priority += 2;
      if ((state.hostility ?? 0) > 50) priority += 3;
      break;
    case 'hitman':
      if (state.active_contract) priority += 5;
      break;
    case 'snitch':
      if (state.cover_intact !== false) priority += 1;
      break;
    case 'supplier': {
      // Crime network agents get priority boost based on org rank
      const orgRank = state.org_rank;
      if (orgRank === 'boss' || orgRank === 'underboss') priority += 4;
      else if (orgRank === 'lieutenant' || orgRank === 'captain') priority += 3;
      else if (orgRank === 'soldier') priority += 1;
      break;
    }
    default:
      break;
  }

  return priority;
}

/**
 * Process a single agent's action.
 * All agents try LLM first, fall back to rule-based.
 * Cops get mechanical guardrails post-LLM (case thresholds, newbie protection).
 */
async function processAgentAction(agent: Agent): Promise<void> {
  // Check COP_USE_LLM toggle — if false, cops still use pure rule-based
  if (agent.agent_type === 'cop') {
    let useLLM = false;
    try {
      useLLM = COP_USE_LLM;
    } catch { /* default to false */ }

    if (!useLLM) {
      await processRuleBasedAction(agent);
      await Q.updateAgent(agent.id, { last_action_at: new Date(Date.now()) as any });
      try { await evaluateAgentInteractions(agent); } catch (err: any) { console.warn('[agent-scheduler] cop interaction eval failed:', err.message); }
      return;
    }
  }

  // ── Narrative LLM path — roleplaying prompts for supported agent types ──
  if (NARRATIVE_LLM_TYPES.has(agent.agent_type)) {
    try {
      const narrativeResult = await narrativeLLMDecision(agent);
      if (narrativeResult) {
        agentLLMSuccesses++;
        // _action subcommands — route to appropriate effect system
        if (narrativeResult.toolName === 'do_nothing' && narrativeResult.toolArgs?._action) {
          const subAction = narrativeResult.toolArgs._action;

          // WU money send — any agent type can do this
          if (subAction === 'wu_send_help') {
            try {
              await executeWUSendHelp(agent, narrativeResult.toolArgs);
            } catch (wuErr: any) {
              console.warn(`[narrative] WU send failed for ${agent.name}: ${wuErr.message}`);
            }
            await Q.updateAgent(agent.id, { last_action_at: new Date(Date.now()) as any });
            try { await evaluateAgentInteractions(agent); } catch { /* non-critical */ }
            return;
          }

          // Girlfriend-specific subcommands
          if (agent.agent_type === 'girlfriend') {
            try {
              await executeGirlfriendLLMAction(agent, subAction, narrativeResult.toolArgs, narrativeResult.intent);
            } catch (gfErr: any) {
              console.warn(`[narrative] Girlfriend action failed for ${agent.name}: ${gfErr.message}`);
            }
            await Q.updateAgent(agent.id, { last_action_at: new Date(Date.now()) as any });
            try { await evaluateAgentInteractions(agent); } catch { /* non-critical */ }
            return;
          }
        }

        // Execute via existing tool system — re-validate target freshness first
        if (engineRef && narrativeResult.toolName !== 'do_nothing') {
          const targetId = narrativeResult.toolArgs?.target_player_id;
          let targetStale = false;
          if (targetId) {
            const freshTarget = await Q.getPlayer(targetId);
            if (!freshTarget || !freshTarget.is_alive || freshTarget.status !== 'active') {
              targetStale = true;
              console.warn(`[narrative] Stale target for ${agent.name}: ${narrativeResult.toolName} → target ${targetId} no longer active`);
            }
          }
          if (!targetStale) {
            try {
              await engineRef.tools.execute(
                narrativeResult.toolName,
                narrativeResult.toolArgs ?? {},
                { agentId: agent.id, status: 'active' },
              );
            } catch (toolErr: any) {
              console.warn(`[narrative] Tool exec failed for ${agent.name}: ${toolErr.message}`);
            }
          }
        }
        await Q.updateAgent(agent.id, { last_action_at: new Date(Date.now()) as any });
        try { await evaluateAgentInteractions(agent); } catch { /* non-critical */ }
        return;
      }
      // narrativeResult null = LLM returned nothing parseable, fall through to rule-based
    } catch (err: any) {
      // Non-critical — fall through to existing paths
      if (!err.message?.includes('Character not found')) {
        agentLLMFailures++;
        if (agentLLMFailures <= 5) {
          console.warn(`[narrative] LLM failed for ${agent.name} (${agent.agent_type}): ${err.message}`);
        }
      }
    }
  }

  // ── Engine runner LLM path — for AI dealer players, companions, etc. ──
  if (engineRef) {
    try {
      const result = await runLLMDecision(agent);
      if (result) {
        agentLLMSuccesses++;
        await handleDecisionResult(agent, result);
        await Q.updateAgent(agent.id, { last_action_at: new Date(Date.now()) as any });
        return;
      }
      agentLLMFailures++; // null result = LLM returned nothing
    } catch (err: any) {
      // Character not found = startup race condition, agent not yet synced to engine
      // Skip silently — they'll be available on the next tick
      if (err.message && err.message.includes('Character not found')) {
        // debug-level only; not a real failure
        return;
      }
      agentLLMFailures++;
      // Only log first few failures to avoid spam
      if (agentLLMFailures <= 3) {
        console.warn(`Agent LLM failed (${agentLLMFailures}): ${err.message}`);
      } else if (agentLLMFailures === 4) {
        console.warn(`Agent LLM failures continuing (suppressing further warnings)...`);
      }
    }
  }

  // Fallback: rule-based decision trees
  await processRuleBasedAction(agent);
  await Q.updateAgent(agent.id, { last_action_at: new Date(Date.now()) as any });

  // After the agent's own action, evaluate if they should interact with other agents
  try {
    await evaluateAgentInteractions(agent);
  } catch (err: any) {
    // Non-critical — don't let interaction failures block agent processing
  }
}

// ── LLM Decision Making ─────────────────────────────────

async function runLLMDecision(agent: Agent): Promise<AgentDecisionResult | null> {
  if (!engineRef) return null;

  const agentType = agent.agent_type as AgentType;
  const config = AGENT_TYPES[agentType];
  if (!config) return null;

  // GAP 4: Build memory context for this agent's decision (scaled by provider)
  const limits = getProprioceptionLimits();
  let memoryContext = '';
  try {
    const situation = `${agentType} in ${agent.city ?? 'unknown'} deciding next action`;
    memoryContext = await buildMemoryBlock(agent.id, 'agent', situation, limits.maxMemories);
  } catch { /* memory is non-critical */ }

  // Parse agent state once — used by multiple layers below
  const agentState = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const agentTraits: PersonaTraits | undefined = agentState?.persona?.traits ?? agentState?.traits;
  const agentAmbitions: Ambition[] = agentState?.persona?.rankedAmbitions ?? agentState?.ambitions ?? [];

  // Fetch real city heat for this agent (was hardcoded to 0)
  let realCityHeat = 0;
  try {
    if (agent.city) {
      const heatRow = await Q.getCityMarketStates(agent.city);
      // City heat from agent's own heat or aggregate cop activity
      realCityHeat = agent.heat ?? 0;
    }
  } catch { /* non-critical */ }

  // ── World awareness — market, cops, rivals, city events ──
  // (Fetched BEFORE inner voice so env params can use real data)
  let marketConditions: Array<{ drug_type: string; saturation: number; daily_supply: number; daily_demand: number }> = [];
  let copCountInCity = 0;
  let rivalCountInCity = 0;
  let activeCityEvents: Array<{ title: string; event_type: string; affected_drugs?: string }> = [];
  let primaryDrugSaturation: number | undefined;

  try {
    if (agent.city) {
      const marketStates = await Q.getCityMarketStates(agent.city);
      marketConditions = marketStates.map(ms => ({
        drug_type: ms.drug_type,
        saturation: (ms as any).saturation ?? (ms.daily_supply && ms.daily_demand ? ms.daily_supply / Math.max(1, ms.daily_demand) : 0.5),
        daily_supply: ms.daily_supply ?? 0,
        daily_demand: ms.daily_demand ?? 0,
      }));
      const drugFocus = agentState?.drug_focus;
      if (drugFocus) {
        primaryDrugSaturation = marketConditions.find(m => m.drug_type === drugFocus)?.saturation;
      }
    }
  } catch { /* non-critical */ }

  try {
    if (agent.city) {
      const cops = await Q.getAgentsByArchetypeInCity('cop', agent.city);
      copCountInCity = cops.length;
    }
  } catch { /* non-critical */ }

  try {
    if (agent.city) {
      const rivals = await Q.getAgentsByArchetypeInCity('crime_boss', agent.city);
      rivalCountInCity = rivals.length;
    }
  } catch { /* non-critical */ }

  try {
    if (agent.city) {
      
      const rows = await rawQuery<any>(
        `SELECT title, event_type, affected_drugs FROM city_events WHERE city = ? AND ends_at > datetime('now') LIMIT 5`,
        [agent.city]
      );
      activeCityEvents = rows ?? [];
    }
  } catch { /* city_events table may not exist */ }

  // Message history with primary player
  let recentMessages: string[] = [];
  try {
    if (agent.primary_player_id) {
      const messages = await Q.getMessages(agent.primary_player_id, agent.id, Math.min(15, limits.maxSocialRecs));
      recentMessages = messages.map(m =>
        `${m.from_type === 'player' ? 'Player' : 'You'}: ${m.content}`
      );
    }
  } catch { /* non-critical */ }

  // Target player basic info
  let targetPlayerInfo: Record<string, any> = {};
  try {
    if (agent.primary_player_id) {
      const player = await Q.getPlayer(agent.primary_player_id);
      if (player) {
        targetPlayerInfo = {
          targetName: (player as any).display_name ?? player.username,
          targetCity: player.city,
          targetHeat: player.heat ?? 0,
          targetStatus: player.status,
          targetRep: player.street_reputation ?? 0,
        };
      }
    }
  } catch { /* non-critical */ }

  // Build inner voice from agent traits — now with REAL environment data
  let innerVoice: string[] = [];
  try {
    if (agentTraits) {
      innerVoice = buildInnerVoice(agentTraits, agentType, agentAmbitions, {
        timePeriod: getCurrentTimePeriod(agent.city ?? undefined),
        locationType: agent.venue_id ? 'venue' : 'street',
        locationName: agentState?.venue_name ?? agentState?.spot_name,
        isWeekend: isWeekendNow(agent.city ?? undefined),
        cityHeat: realCityHeat,
        copPresence: copCountInCity > 0 ? Math.min(100, copCountInCity * 5) : undefined,
        drugSaturation: primaryDrugSaturation,
        cashOnPerson: agent.cash ?? 0,
        hasInventory: (agentState?.inventory_count ?? 0) > 0,
        addiction: agentState?.addiction_level ?? 0,
        // Type-specific state flags from agent_state
        hasActiveCase: !!agentState?.active_case_target,
        hasIAInvestigation: !!agentState?.ia_investigation,
        hasHandler: !!agentState?.handler_id,
        authorityTier: agentState?.authority_tier,
        hasTier4Connection: agentState?.tier === 4,
        heatWarningActive: agentState?.heat_warning_sent,
        orgSizeLarge: (agentState?.org_size ?? 0) >= 10,
        hasTributeIncome: (agentState?.tribute_income ?? 0) > 0,
        hasActiveClientCase: !!agentState?.active_client_case,
        feeRateHigh: (agentState?.fee_rate ?? 0) >= 3500,
        playerInPrison: agentState?.player_status === 'in_prison',
        holdingStashCash: (agentState?.stash_cash ?? 0) > 1000,
        hasAssignedDelegation: !!agentState?.delegation_task,
        hasActiveContract: !!agentState?.active_contract,
        recentlyUsedSkill: !!agentState?.recently_used_skill,
      });
    }
  } catch { /* inner voice is non-critical */ }

  // The Ear — fetch active intel for this agent's proprioception (increased from 5)
  let earIntel: string[] = [];
  try {
    const intel = await Q.getActiveAgentIntelByCity(agent.id, agent.city ?? '');
    earIntel = intel.slice(0, limits.maxIntel).map(i => {
      const rawAcc = i.accuracy ?? 0;
      const accPct = rawAcc > 1 ? rawAcc : rawAcc * 100;
      const acc = accPct > 0 ? ` (${Math.min(accPct, 100).toFixed(0)}%)` : '';
      return `[${i.intel_category}] ${i.title}${acc}`;
    });
  } catch { /* intel is non-critical */ }

  // Cop-specific context for LLM decisions
  let copContext: Record<string, any> | undefined;
  if (agent.agent_type === 'cop') {
    try {
      copContext = {
        rank: agentState.rank ?? 'beat_cop',
        attitude: agentState.attitude ?? 'by_the_book',
        department: agentState.department,
        iaHeat: agentState.ia_heat ?? 0,
        corruptionLevel: agentState.corruption_level ?? 0,
        coverIntact: agentState.cover_intact,
        activeCase: agentState.active_case_target ? {
          targetId: agentState.active_case_target,
          caseStrength: (agentState.case_strength ?? 0).toFixed(1),
        } : null,
      };
    } catch { /* non-critical */ }
  }

  // ── Agent Strategic Notebook — persistent observations & intents ──
  let notebookBlock = '';
  let agentNotebook: StrategicNotebook = { observations: [], intents: [] };
  try {
    agentNotebook = getStrategicNotebook(agentState);
    // Expire stale entries and decay importance
    const now = Date.now();
    agentNotebook = expireStaleEntries(agentNotebook, now);
    agentNotebook = decayImportance(agentNotebook, now);
    notebookBlock = formatStrategicNotebook(agentNotebook, now);
  } catch { /* notebook is non-critical */ }

  // Build enriched proprioception custom data — per-type context
  const customData: Record<string, any> = {
    agentType: agent.agent_type,
    agentName: agent.name ?? agentState?.persona?.name ?? 'unknown',
    agentCity: agent.city ?? 'unknown',
    memories: memoryContext || undefined,
    innerVoice: innerVoice.length > 0 ? innerVoice : undefined,
    earIntel: earIntel.length > 0 ? earIntel : undefined,
    copContext,
    // Economic state — previously missing
    ownHeat: agent.heat ?? 0,
    ownCash: agent.cash ?? 0,
    sourceLevel: agentState?.source_level ?? agentState?.tier ?? null,
    drugFocus: agentState?.drug_focus ?? null,
    // Relationship context
    loyalty: agent.loyalty_to_player ?? 50,
    // Supplier/connection context
    connectionTier: agentState?.tier ?? null,
    reliability: agentState?.reliability ?? null,
    // Crime boss context
    territoryStrength: agentState?.territory_strength ?? 0,
    tributeCompliance: agentState?.tribute_compliance ?? null,
    venueCount: agentState?.venue_count ?? 0,
    knownThreats: agentState?.known_threats ?? null,
    // Companion context
    archetypeType: agentState?.archetype ?? null,
    specialty: agentState?.specialty ?? null,
    synergyStatus: agentState?.synergy ?? null,
    skillLevel: agentState?.skill_level ?? 0,
    crewCount: agentState?.crew_count ?? 0,
    // Crew context
    crewRole: agentState?.pool_role ?? agentState?.role ?? null,
    weeklyWage: agentState?.pool_wage ?? agentState?.wage ?? 0,
    // Hitman context
    contractStatus: agentState?.active_contract ? 'active' : 'no contract',
    targetName: agentState?.target_name ?? null,
    hitPayment: agentState?.contract_payment ?? 0,
    successProb: agentState?.success_probability ?? 0,
    // Production supplier context
    precursorStock: agentState?.precursor_stock ?? 0,
    vialStock: agentState?.vial_stock ?? 0,
    weeklyRemaining: agentState?.weekly_remaining ?? null,
    currentlyBusted: agentState?.busted ? 'yes' : 'no',
    underInvestigation: agentState?.under_investigation ? 'yes' : 'no',
    scriptsWritten: agentState?.scripts_written ?? 0,
    scriptLimit: agentState?.script_limit ?? null,
    fearLevel: agentState?.fear_level ?? 'low',
    deaFlagged: agentState?.dea_flagged ? 'yes' : 'no',
    feeRate: agentState?.fee_rate ?? 0,
    // Cop prompt vars
    copRank: agentState?.rank ?? null,
    copAttitude: agentState?.attitude ?? null,
    // World awareness — market, cops, rivals, events
    marketConditions: marketConditions.length > 0 ? marketConditions : undefined,
    copCountInCity,
    rivalCountInCity,
    rivalActivityLevel: rivalCountInCity > 8 ? 'aggressive' : rivalCountInCity > 4 ? 'active' : 'calm',
    activeCityEvents: activeCityEvents.length > 0 ? activeCityEvents : undefined,
    // Target player context
    ...targetPlayerInfo,
    // Communication history
    recentMessages: recentMessages.length > 0 ? recentMessages : undefined,
    // Strategic notebook
    notebookBlock: notebookBlock || undefined,
    // Personality traits for nudge threshold modifiers
    agentTraits: agentTraits ?? undefined,
  };

  // Build the request — the engine's runner handles the rest
  const request: AgentDecisionRequest = {
    characterId: agent.id,
    playerId: agent.primary_player_id ?? 'system',
    gameState: { worldTime: Date.now() },
    proprioception: {
      currentAction: 'deciding',
      location: agent.city ?? 'unknown',
      inventory: [],
      status: [agent.status],
      energy: agentState?.energy ?? 0.5,
      custom: customData,
    },
    availableTools: getToolDefinitionsForType(agentType),
    energyLevel: agentState?.energy ?? 0.5,
  };

  const result = await engineRef.runner.runDecision(request);
  return result;
}

/**
 * Get tool definitions for an agent archetype.
 * Pulls full definitions (with parameter schemas) from the engine's registry
 * so the LLM prompt includes parameter names, types, and descriptions.
 */
function getToolDefinitionsForType(agentType: AgentType): any[] {
  const config = AGENT_TYPES[agentType];
  if (!config) return [];

  // Pull full definitions from the engine's tool registry
  if (engineRef) {
    const allDefs = engineRef.tools.getAllDefinitions();
    const allowedNames = new Set(config.tools);
    const matched = allDefs.filter(d => allowedNames.has(d.name));
    if (matched.length > 0) return matched;
  }

  // Fallback: stub definitions (should not happen if engine is wired)
  return config.tools.map(name => ({
    name,
    description: `Agent tool: ${name}`,
    parameters: [],
  }));
}

/**
 * Handle the result of an LLM decision.
 */
async function handleDecisionResult(agent: Agent, result: AgentDecisionResult): Promise<void> {
  const action = result.action;

  if ('toolName' in action) {
    const toolCall = action as any;

    // Normalize LLM tool hallucinations
    if (toolCall.toolName === 'introduce') toolCall.toolName = 'introduce_higher';
    if (toolCall.toolName === 'warn' && !toolCall.arguments?.threat) {
      toolCall.arguments = { ...toolCall.arguments, threat: 'general danger' };
    }
    if (!toolCall.arguments?.target_player_id && ['adjust_terms', 'introduce_higher', 'reduce_heat', 'interfere_case', 'negotiate'].includes(toolCall.toolName)) {
      // Skip tool calls missing target — can't guess the player
      return;
    }

    // Cop mechanical guardrails — validate before execution
    if (agent.agent_type === 'cop') {
      const valid = await validateCopToolCall(agent, toolCall);
      if (!valid) {
        // LLM chose an illegal action — fall back to rule-based for this tick
        await processRuleBasedAction(agent);
        return;
      }
    }

    // Tool call — execute via existing tool system
    if (engineRef) {
      try {
        await engineRef.tools.execute(
          toolCall.toolName ?? toolCall,
          toolCall.arguments ?? toolCall,
          { agentId: agent.id, status: 'active' },
        );
      } catch (err: any) {
        console.warn(`Tool execution failed for ${agent.id}:`, err.message);
      }
    }
  } else if (action.type === 'dialogue' && 'content' in action) {
    // Send message to target player
    const targetId = (action as any).target ?? agent.primary_player_id;
    if (targetId && action.content) {
      await Q.sendMessage(agent.id, 'agent', targetId, 'player', action.content);
    }
  }
  // type === 'idle' → do nothing (the agent chose to wait)

  // Record the decision as a memory — include action context, not bare numbers
  const actionName = 'toolName' in action ? (action as any).toolName : action.type;
  const rawReasoning = result.reasoning ?? '';
  const isBareName = /^\d+$/.test(rawReasoning.trim());
  const reasoning = isBareName
    ? `Chose action: ${actionName ?? 'idle'}`
    : rawReasoning;
  await recordGameMemory(
    agent.id,
    agent.primary_player_id ?? 'system',
    'agent_decision',
    reasoning,
    ['decision', agent.agent_type],
  );

  // ── Persist strategic observations from this action ──
  try {
    const agentState = agent.agent_state ? JSON.parse(agent.agent_state) : {};
    let notebook = getStrategicNotebook(agentState);
    const now = Date.now();

    // Determine action name and build context for observation generator
    const actionName = 'toolName' in action ? (action as any).toolName : action.type;
    const obsCtx = {
      action: actionName,
      result: {
        success: true, // if we got here the tool didn't throw
        details: (action as any).arguments ?? {},
      },
      player: {
        city: agent.city ?? undefined,
        heat: agent.heat ?? 0,
        cash_dirty: agent.cash ?? 0,
        status: agent.status,
      },
      drug: agentState?.drug_focus,
      now,
    };

    const newObs = generateObservations(obsCtx);
    for (const obs of newObs) {
      notebook = addObservation(notebook, obs);
    }

    // Also generate an observation from the LLM's reasoning (if insightful)
    if (reasoning && reasoning.length > 20 && reasoning !== 'Made a decision') {
      notebook = addObservation(notebook, {
        createdAt: now,
        category: 'market',
        text: reasoning.slice(0, 150),
        relevantCity: agent.city ?? undefined,
        relevantDrug: agentState?.drug_focus,
        importance: 4,
        sourceEvent: 'reflection',
        expiresAt: now + 24 * 3_600_000,
      });
    }

    // Persist updated notebook back to agent_state
    const updatedState = setStrategicNotebook(agentState, notebook);
    await Q.updateAgent(agent.id, { agent_state: JSON.stringify(updatedState) });
  } catch { /* notebook persistence is non-critical */ }
}

// ── Cop Mechanical Guardrails ─────────────────────────────
// LLM decides intent, code validates legality.

async function validateCopToolCall(agent: Agent, toolCall: any): Promise<boolean> {
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const toolName = toolCall.toolName;
  const targetId = toolCall.arguments?.target_player_id;

  switch (toolName) {
    case 'arrest': {
      // Must have sufficient case strength
      const caseStrength = state.case_strength ?? 0;
      if (caseStrength < COPS.warrant_threshold) return false; // Need 80+
      // Must be targeting someone
      if (!state.active_case_target && !targetId) return false;
      // Newbie protection
      const target = await Q.getPlayer(state.active_case_target ?? targetId);
      if (!target || !target.is_alive) return false;
      const accountAge = Date.now() - new Date(target.created_at ?? Date.now()).getTime();
      if (accountAge < COPS.newbie_protection_days * 24 * 3600_000) return false;
      return true;
    }
    case 'request_warrant': {
      const caseStrength = state.case_strength ?? 0;
      if (caseStrength < 50) return false; // Need minimum case before warrant
      if (!state.active_case_target) return false;
      return true;
    }
    case 'build_case': {
      if (!state.active_case_target) return false;
      const target = await Q.getPlayer(state.active_case_target);
      if (!target || !target.is_alive || target.status !== 'active') return false;
      return true;
    }
    case 'surveil_target': {
      if (!targetId && !state.active_case_target) return false;
      const surveilTarget = targetId ?? state.active_case_target;
      const target = await Q.getPlayer(surveilTarget);
      if (!target || !target.is_alive) return false;
      // Must be in same city
      if (target.city !== agent.city) return false;
      return true;
    }
    case 'coordinate_raid': {
      const caseStrength = state.case_strength ?? 0;
      if (caseStrength < 60) return false; // Need strong case for raid
      return true;
    }
    case 'share_intel':
    case 'send_message':
    case 'do_nothing':
    case 'flee':
      return true; // Always allowed
    default:
      return true; // Unknown tools pass through
  }
}

// ── Rule-Based Fallback ──────────────────────────────────

async function processRuleBasedAction(agent: Agent): Promise<void> {
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  switch (agent.agent_type) {
    case 'cop':
      await processCopAction(agent, state);
      break;
    case 'crime_boss':
      await processRivalDealerAction(agent, state);
      break;
    case 'snitch':
      await processSnitchAction(agent, state);
      break;
    case 'supplier':
      // Route to crime network behavior if agent has org_rank
      if (state.org_rank) {
        await processCrimeNetworkAction(agent, state);
      } else {
        await processSupplierAction(agent, state);
      }
      break;
    case 'hitman':
      await processHitmanAction(agent, state);
      break;
    case 'chemical_supplier':
      await processChemicalSupplierAction(agent, state);
      break;
    case 'corrupt_vet':
      await processCorruptVetAction(agent, state);
      break;
    case 'corrupt_doctor':
      await processCorruptDoctorAction(agent, state);
      break;
    case 'lawyer':
      await processLawyerAction(agent, state);
      break;
    case 'crew_member':
      await processCrewMemberAction(agent, state);
      break;
    case 'companion':
      // Companions handled by companion-ai system (companion-travel-nudge, deployed companion)
      break;
    default:
      // Passive agents (girlfriend, family) — handled by their own tick systems
      break;
  }
}

// ── Western Union Send Help Bridge ────────────────────────
// When any agent's LLM picks "send money via WU", execute the transfer.

async function executeWUSendHelp(agent: Agent, toolArgs: Record<string, any>): Promise<void> {
  const targetId = toolArgs.target_player_id;
  const amount = toolArgs.amount ?? 100;
  if (!targetId || amount < 5) return;

  // Agent must have enough cash
  if ((agent.cash ?? 0) < amount) return;

  const { WU_CONFIG } = await import('../config/western-union.js');
  const { randomUUID } = await import('crypto');

  const fee = Math.round(amount * WU_CONFIG.fee_rate * 100) / 100;
  const received = Math.round((amount - fee) * 100) / 100;
  const transferId = randomUUID();
  const expiresAt = new Date(Date.now() + WU_CONFIG.pickup_window_hours * 3600_000);

  // Deduct from agent
  await Q.updateAgent(agent.id, { cash: Math.max(0, (agent.cash ?? 0) - amount) } as any);

  // Determine receiver type
  const receiverPlayer = await Q.getPlayer(targetId);
  const receiverType: 'player' | 'agent' = receiverPlayer ? 'player' : 'agent';

  // Create transfer
  await Q.createWUTransfer({
    id: transferId,
    sender_id: agent.id,
    sender_type: 'agent',
    receiver_id: targetId,
    receiver_type: receiverType,
    amount_sent: amount,
    amount_received: received,
    fee,
    city_sent: agent.city ?? 'unknown',
    expires_at: expiresAt,
  });

  // SMS the receiver
  await Q.sendMessage(agent.id, 'agent', targetId, receiverType,
    `I sent you $${received} via Western Union. Go pick it up.`);

  agentSignificantEvents.push(`${agent.name} sent $${received} via WU to ${receiverPlayer?.street_name ?? targetId}`);
}

// ── Girlfriend LLM Bridge ─────────────────────────────────
// Converts narrative LLM _action subcommands into GirlfriendActionResult
// and applies them via the existing girlfriend effect system.

async function executeGirlfriendLLMAction(
  agent: Agent,
  action: string,
  toolArgs: Record<string, any>,
  intent: string,
): Promise<void> {
  const playerId = agent.primary_player_id;
  if (!playerId) return;

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return;

  // Find the active girlfriend relationship
  const gfs = await Q.getPlayerGirlfriends(playerId);
  const gf = gfs.find(g => g.agent_id === agent.id && g.status === 'active');
  if (!gf) return;

  const agentState = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const archetype = agentState.archetype ?? agentState.girlfriend_archetype ?? 'survivor';
  const effects: GirlfriendEffect[] = [];
  let actionType = action;

  switch (action) {
    case 'heat_warning': {
      effects.push({ type: 'heat_change', value: -0.5, detail: 'girlfriend warning helped you lay low' });
      effects.push({ type: 'loyalty_change', value: 0.3, detail: 'looking out for you' });
      // Send SMS
      try {
        await Q.sendMessage(agent.id, 'agent', playerId, 'player',
          intent || `Baby, be careful out there. I'm hearing things.`);
      } catch { /* message send non-critical */ }
      break;
    }
    case 'gather_intel': {
      effects.push({ type: 'intel_discovered', value: 1, detail: `${agent.name} worked her connections for intel` });
      effects.push({ type: 'loyalty_change', value: 0.2, detail: 'working for you' });
      break;
    }
    case 'scout_spot': {
      effects.push({ type: 'spot_discovered', value: 1 });
      effects.push({ type: 'loyalty_change', value: 0.2, detail: 'scouting' });
      break;
    }
    case 'make_connection': {
      effects.push({ type: 'connection_made', value: 1 });
      effects.push({ type: 'loyalty_change', value: 0.5, detail: 'opened doors for you' });
      break;
    }
    case 'jealousy_event': {
      effects.push({ type: 'loyalty_change', value: -1.0, detail: 'jealousy confrontation' });
      try {
        await Q.sendMessage(agent.id, 'agent', playerId, 'player',
          intent || `Who was she? Don't lie to me.`);
      } catch { /* non-critical */ }
      break;
    }
    case 'supportive_message': {
      effects.push({ type: 'loyalty_change', value: 0.5, detail: 'feeling close' });
      try {
        await Q.sendMessage(agent.id, 'agent', playerId, 'player',
          intent || `Just thinking about you. Be safe out there.`);
      } catch { /* non-critical */ }
      break;
    }
    case 'leave': {
      // Trigger breakup via low loyalty signal — the breakup system handles the rest
      effects.push({ type: 'loyalty_change', value: -20, detail: 'she wants out' });
      try {
        await Q.sendMessage(agent.id, 'agent', playerId, 'player',
          intent || `I can't do this anymore. I'm done.`);
      } catch { /* non-critical */ }
      break;
    }
    default:
      // Idle or unknown — no effects
      actionType = 'idle';
      break;
  }

  const result: GirlfriendActionResult = {
    type: actionType as any,
    description: intent || action,
    effects,
  };

  await applyGirlfriendEffects(playerId, agent.id, gf.id, result);

  if (actionType !== 'idle') {
    agentSignificantEvents.push(`girlfriend ${agent.name} → ${action} for ${player.street_name ?? playerId}`);
  }
}

// ── Agent Type Decision Trees ─────────────────────────────

async function processCopAction(agent: Agent, state: Record<string, any>): Promise<void> {
  const rank = (state.rank as CopRank) ?? 'beat_cop';

  // Dispatch to rank-specific handler
  switch (rank) {
    case 'chief':
      return processChiefAction(agent, state);
    case 'undercover':
    case 'dea_undercover':
    case 'interpol_undercover':
      return processUndercoverAction(agent, state);
    case 'ia_investigator':
      return processIAAction(agent, state);
    case 'dea_agent':
    case 'dea_case_agent':
    case 'dea_field_agent':
    case 'dea_director':
      return processDEAAction(agent, state);
    case 'interpol_coordinator':
    case 'interpol_liaison':
      return processInterpolAction(agent, state);
    default:
      return processStandardCopAction(agent, state);
  }
}

/** Chief — strategic, targets biggest fish, directs resources */
async function processChiefAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!agent.city) return;

  const players = await Q.getAlivePlayers();
  const localPlayers = players.filter(p =>
    p.city === agent.city && p.status === 'active' && p.heat >= 40 // chiefs only care about significant targets
  );

  if (localPlayers.length === 0) return;

  // Find the highest-heat player
  const target = localPlayers.sort((a, b) => b.heat - a.heat)[0];

  // Direct detectives to focus on this target
  const cops = await Q.getAgentsByArchetypeInCity('cop', agent.city);
  const availableDetective = cops.find(c => {
    const cs = c.agent_state ? JSON.parse(c.agent_state) : {};
    return (cs.rank === 'detective' || cs.rank === 'lead_detective') && !cs.active_case_target;
  });

  if (availableDetective) {
    const detState = availableDetective.agent_state ? JSON.parse(availableDetective.agent_state) : {};
    detState.active_case_target = target.id;
    detState.case_strength = 1;
    await Q.updateAgentState(availableDetective.id, detState);
    agentSignificantEvents.push(`chief directed detective to target heat=${target.heat} in ${agent.city}`);

    await Q.dispatchEvent('agent.action.directive', {
      chief_id: agent.id,
      detective_id: availableDetective.id,
      target_id: target.id,
      city: agent.city,
    }, { energy: 0.3 });
  }
}

/** Undercover — builds case silently from inside, no heat generated */
async function processUndercoverAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!state.cover_intact) return; // Cover blown, can't do undercover work

  // Corrupt undercover with high corruption may tip off targets
  // But IA awareness causes self-preservation — high ia_heat = act clean
  if (state.attitude === 'corrupt' && (state.corruption_level ?? 0) > 50) {
    const iaHeat = state.ia_heat ?? 0;
    const corruptChance = Math.max(0, 0.3 * (1 - iaHeat / IA_CONFIG.ia_heat_threshold));
    if (state.active_case_target && Math.random() < corruptChance) {
      // Sabotage: reduce case strength
      state.case_strength = Math.max(0, (state.case_strength ?? 0) - 5);
      state.ia_heat = (state.ia_heat ?? 0) + 3; // suspicious behavior
      await Q.updateAgentState(agent.id, state);
      return;
    }
  }

  // Build case from inside — higher gain than standard, but no heat on target
  const city = agent.city;
  if (!city) return;

  if (state.active_case_target) {
    const target = await Q.getPlayer(state.active_case_target);
    if (!target || !target.is_alive || target.status !== 'active') {
      state.active_case_target = null;
      state.case_strength = 0;
      await Q.updateAgentState(agent.id, state);
      return;
    }

    // Retarget if another cop already arrested this player
    const ucExistingCase = await Q.getActiveCase(state.active_case_target);
    if (ucExistingCase) {
      state.active_case_target = null;
      state.case_strength = 0;
      await Q.updateAgentState(agent.id, state);
      return;
    }

    // Undercover evidence gain — higher than standard but still bounded
    const ucHeatFactor = Math.max(0.2, Math.min(2.0, target.heat / 50));
    let gain = (0.20 + Math.random() * 0.40) * ucHeatFactor; // 0.20-0.60 (was 1.5-4.0)
    // Newbie protection
    const ucAccountAge = Date.now() - new Date(target.created_at ?? Date.now()).getTime();
    if (ucAccountAge < 7 * 24 * 3600_000) {
      gain *= 0.25;
    } else if ((state.case_strength ?? 0) > 20) {
      // Pattern recognition multiplier — only for non-newbies
      try {
        
        const patterns = await analyzePlayerPatterns(target.id);
        gain *= patterns.case_multiplier;
      } catch (e) { console.warn('[pattern-recognition] undercover error:', e); }
    }
    state.case_strength = Math.min(100, (state.case_strength ?? 0) + gain);
    await Q.updateAgentState(agent.id, state);

    // Note: NO event dispatch to avoid alerting the target
    return;
  }

  // Look for targets — undercovers target whoever they're near
  const players = await Q.getAlivePlayers();
  const localPlayers = players.filter(p =>
    p.city === city && p.status === 'active' && p.heat >= 30
  );

  if (localPlayers.length > 0) {
    const target = localPlayers.sort((a, b) => b.heat - a.heat)[0];
    state.active_case_target = target.id;
    state.case_strength = 3; // undercover starts stronger
    await Q.updateAgentState(agent.id, state);
  }
}

/** IA Investigator — finds dirty cops */
async function processIAAction(agent: Agent, state: Record<string, any>): Promise<void> {
  // Scan all cops for high ia_heat
  const allAgents = await Q.getAllActiveAgents();
  const cops = allAgents.filter(a => a.agent_type === 'cop' && a.id !== agent.id);

  let highestHeat = 0;
  let dirtyCop: Agent | null = null;

  for (const cop of cops) {
    const cs = cop.agent_state ? JSON.parse(cop.agent_state) : {};
    const iaHeat = cs.ia_heat ?? 0;
    if (iaHeat > highestHeat && iaHeat >= IA_CONFIG.ia_heat_threshold) {
      highestHeat = iaHeat;
      dirtyCop = cop;
    }
  }

  if (dirtyCop) {
    const dirtyState = dirtyCop.agent_state ? JSON.parse(dirtyCop.agent_state) : {};

    // Reduce corruption on investigation
    dirtyState.corruption_level = Math.max(0, (dirtyState.corruption_level ?? 0) - IA_CONFIG.corruption_reduction_on_bust);
    dirtyState.ia_heat = Math.max(0, (dirtyState.ia_heat ?? 0) - 20); // investigation reduces heat
    await Q.updateAgentState(dirtyCop.id, dirtyState);

    agentSignificantEvents.push(`IA investigated dirty cop in ${dirtyCop.city} (corruption=${dirtyState.corruption_level})`);
    await Q.dispatchEvent('ia.investigation', {
      investigator_id: agent.id,
      target_cop_id: dirtyCop.id,
      corruption_found: dirtyState.corruption_level,
      city: dirtyCop.city,
    }, { energy: 0.6 });
  }
}

/** DEA — targets cross-city networks, high-ring players */
async function processDEAAction(agent: Agent, state: Record<string, any>): Promise<void> {
  // DEA looks across all cities for high-heat targets
  const players = await Q.getAlivePlayers();
  const highValueTargets = players.filter(p =>
    p.status === 'active' && p.heat >= 60 // DEA threshold is higher
  );

  if (state.active_case_target) {
    const target = await Q.getPlayer(state.active_case_target);
    if (!target || !target.is_alive || target.status !== 'active') {
      state.active_case_target = null;
      state.case_strength = 0;
      await Q.updateAgentState(agent.id, state);
      return;
    }

    // Retarget if another cop already arrested this player
    const deaExistingCase = await Q.getActiveCase(state.active_case_target);
    if (deaExistingCase) {
      state.active_case_target = null;
      state.case_strength = 0;
      await Q.updateAgentState(agent.id, state);
      return;
    }

    // DEA builds cases — aligned with cop-tick tuning (was 1.5-4.0, now 0.25-0.65)
    const heatFactor = Math.max(0.2, Math.min(2.0, target.heat / 50));
    let gain = (0.25 + Math.random() * 0.40) * heatFactor;
    // Newbie protection — first 7 days
    const deaAccountAge = Date.now() - new Date(target.created_at ?? Date.now()).getTime();
    if (deaAccountAge < 7 * 24 * 3600_000) {
      gain *= 0.25;
    } else if ((state.case_strength ?? 0) > 20) {
      // Pattern recognition multiplier — only for non-newbies
      try {
        
        const patterns = await analyzePlayerPatterns(target.id);
        gain *= patterns.case_multiplier;
      } catch (e) { console.warn('[pattern-recognition] DEA error:', e); }
    }
    state.case_strength = Math.min(100, (state.case_strength ?? 0) + gain);
    await Q.updateAgentState(agent.id, state);

    // D15: DEA cop personality SMS at case milestones
    try {
      await maybeSendCopSMS(agent, state, state.active_case_target);
    } catch { /* non-critical */ }

    if (state.case_strength >= 70 && state.case_strength < 75) {
      agentSignificantEvents.push(`DEA case ready (strength=${state.case_strength.toFixed(0)}%)`);
      await Q.dispatchEvent('agent.action.case_built', {
        cop_id: agent.id,
        target_id: state.active_case_target,
        case_strength: state.case_strength,
        department: 'dea',
      }, { energy: 0.5 });
    }
    return;
  }

  if (highValueTargets.length > 0) {
    const target = highValueTargets.sort((a, b) => b.heat - a.heat)[0];
    state.active_case_target = target.id;
    state.case_strength = 5; // federal resources = stronger start
    await Q.updateAgentState(agent.id, state);

    await Q.dispatchEvent('agent.action.surveil', {
      cop_id: agent.id,
      target_id: target.id,
      department: 'dea',
    }, { energy: 0.5 });
  }
}

/** Interpol — flags cross-border activity, coordinates */
async function processInterpolAction(agent: Agent, state: Record<string, any>): Promise<void> {
  // Interpol looks for players active in multiple cities (travel patterns)
  const players = await Q.getAlivePlayers();
  const crossBorderTargets = players.filter(p =>
    p.status === 'active' && p.heat >= 40
  );

  if (crossBorderTargets.length === 0) return;

  // Flag the highest-heat cross-border target to DEA
  const target = crossBorderTargets.sort((a, b) => b.heat - a.heat)[0];

  // Find a DEA agent to share intel with
  const allAgents = await Q.getAllActiveAgents();
  const deaAgent = allAgents.find(a => {
    if (a.agent_type !== 'cop') return false;
    const cs = a.agent_state ? JSON.parse(a.agent_state) : {};
    return cs.department === 'dea' && !cs.active_case_target;
  });

  if (deaAgent) {
    const deaState = deaAgent.agent_state ? JSON.parse(deaAgent.agent_state) : {};
    deaState.active_case_target = target.id;
    deaState.case_strength = 10; // interpol tip = good starting intel
    await Q.updateAgentState(deaAgent.id, deaState);

    agentSignificantEvents.push(`interpol shared intel with DEA on target heat=${target.heat}`);
    await Q.dispatchEvent('agent.action.intel_shared', {
      source_id: agent.id,
      target_cop_id: deaAgent.id,
      target_player_id: target.id,
      department: 'interpol',
    }, { energy: 0.4 });
  }
}

/** Standard cop (beat_cop, detective, lead_detective) — existing logic + attitude modifiers */
async function processStandardCopAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!agent.city) return;

  const attitude = state.attitude ?? 'by_the_book';
  const modifiers = ATTITUDE_MODIFIERS[attitude as keyof typeof ATTITUDE_MODIFIERS] ?? ATTITUDE_MODIFIERS.by_the_book;

  // Sympathetic cops ignore low-heat targets
  const targetThreshold = attitude === 'sympathetic'
    ? COPS.heat_threshold_targeting + 15
    : COPS.heat_threshold_targeting;

  // If has active case, continue building it
  if (state.active_case_target) {
    const target = await Q.getPlayer(state.active_case_target);
    if (!target || !target.is_alive || target.status !== 'active') {
      state.active_case_target = null;
      state.case_strength = 0;
      await Q.updateAgentState(agent.id, state);
      return;
    }

    // If target already has an active prison case, retarget — another cop got them
    const existingCase = await Q.getActiveCase(state.active_case_target);
    if (existingCase) {
      state.active_case_target = null;
      state.case_strength = 0;
      await Q.updateAgentState(agent.id, state);
      return; // Will pick new target next tick
    }

    // Corrupt cops may deliberately slow-walk or ignore
    // But IA awareness makes them self-preserve: high ia_heat = act clean
    if (attitude === 'corrupt' && (state.corruption_level ?? 0) > 40) {
      const iaHeat = state.ia_heat ?? 0;
      // Self-preservation: suppress corruption chance as IA heat rises
      // At ia_heat 0 → 30% corrupt chance (original), at 40 → 15%, at 60+ → 0%
      const corruptChance = Math.max(0, 0.3 * (1 - iaHeat / IA_CONFIG.ia_heat_threshold));
      if (Math.random() < corruptChance) {
        // "Lose" evidence
        state.case_strength = Math.max(0, (state.case_strength ?? 0) - 1);
        state.ia_heat = (state.ia_heat ?? 0) + IA_CONFIG.ia_heat_per_corrupt_act;
        await Q.updateAgentState(agent.id, state);
        return;
      }
    }

    // Build case — municipal cops use city-specific heat
    // Aligned with cop-tick rates: use divisor 50, apply newbie protection
    const cityHeat = await Q.getCityHeat(target.id, agent.city!);
    const heatFactor = Math.max(0.2, Math.min(2.0, cityHeat / 50));
    const baseGain = 0.15 + Math.random() * 0.35; // 0.15-0.50 (was 1.0-3.0)
    let gain = baseGain * heatFactor * modifiers.case_build_speed;
    // Newbie protection — first 7 days case building is 25% speed
    const accountAge = Date.now() - new Date(target.created_at ?? Date.now()).getTime();
    if (accountAge < 7 * 24 * 3600_000) {
      gain *= 0.25;
    } else if ((state.case_strength ?? 0) > 20) {
      // Pattern recognition multiplier — only for non-newbies
      try {
        
        const patterns = await analyzePlayerPatterns(target.id);
        gain *= patterns.case_multiplier;
      } catch (e) { console.warn('[pattern-recognition] municipal error:', e); }
    }
    state.case_strength = Math.min(100, (state.case_strength ?? 0) + gain);
    await Q.updateAgentState(agent.id, state);

    // GAP 5: Cop episodic memory of surveillance
    try {
      
      await createMemory({
        entityId: agent.id,
        entityType: 'agent',
        targetId: state.active_case_target,
        eventType: 'cop_surveillance',
        content: `Surveillance on target in ${agent.city}. Case evidence at ${state.case_strength.toFixed(0)}%. Building.`,
        emotionalWeight: 'neutral',
        importance: 3,
        city: agent.city,
      });
    } catch { /* non-critical */ }

    // D15: Cop personality SMS at case milestones
    try {
      await maybeSendCopSMS(agent, state, state.active_case_target);
    } catch { /* non-critical */ }

    if (state.case_strength >= 70 && state.case_strength < 75) {
      agentSignificantEvents.push(`cop case ready (strength=${state.case_strength.toFixed(0)}%) in ${agent.city}`);
      await Q.dispatchEvent('agent.action.case_built', {
        cop_id: agent.id,
        target_id: state.active_case_target,
        case_strength: state.case_strength,
        city: agent.city,
      }, { energy: 0.4, targetPlayerId: state.active_case_target });
    }
    return;
  }

  // No active case — look for high city-heat players in this city
  const players = await Q.getAlivePlayers();
  const localCandidates: Array<{ player: typeof players[0]; cityHeat: number }> = [];
  for (const p of players) {
    if (p.city !== agent.city || p.status !== 'active') continue;
    const ch = await Q.getCityHeat(p.id, agent.city!);
    if (ch >= targetThreshold) localCandidates.push({ player: p, cityHeat: ch });
  }

  if (localCandidates.length > 0) {
    // Fetch consecutive_deal_ticks for each candidate from player_city_heat
    
    for (const c of localCandidates) {
      try {
        const row = await rawQuery<any>('SELECT consecutive_deal_ticks FROM player_city_heat WHERE player_id = ? AND city = ?', [c.player.id, agent.city]);
        (c as any)._consecutiveTicks = row?.[0]?.consecutive_deal_ticks ?? 0;
      } catch { (c as any)._consecutiveTicks = 0; }
    }
    // Sort by city heat + consecutive dealing activity bonus (max +5)
    const best = localCandidates.sort((a, b) => {
      const aBonus = Math.min(5, ((a as any)._consecutiveTicks ?? 0) / 10);
      const bBonus = Math.min(5, ((b as any)._consecutiveTicks ?? 0) / 10);
      return (b.cityHeat + bBonus) - (a.cityHeat + aBonus);
    })[0];
    const target = best.player;
    state.active_case_target = target.id;
    state.case_strength = 1;
    await Q.updateAgentState(agent.id, state);

    await Q.dispatchEvent('agent.action.surveil', {
      cop_id: agent.id,
      target_id: target.id,
      city: agent.city,
    }, { energy: 0.4 });
  }
}

async function processRivalDealerAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!agent.city) return;

  const ambition = state.territory_ambition ?? 50;
  const hostility = state.hostility ?? 30;

  // Chance to expand territory
  if (ambition > 40 && Math.random() < 0.3) {
    state.territory_strength = (state.territory_strength ?? 0) + Math.round(2 + Math.random() * 5);
    state.territory_ambition = Math.max(20, ambition - 5);
    await Q.updateAgentState(agent.id, state);

    await Q.dispatchEvent('agent.action.territory', {
      agent_id: agent.id,
      city: agent.city,
      territory_strength: state.territory_strength,
    }, { energy: 0.5 });

    // Rival remembers expanding territory
    try {
      
      await createMemory({
        entityId: agent.id,
        entityType: 'agent',
        targetId: null,
        eventType: 'territory_expanded',
        content: `Expanded territory in ${agent.city}. Strength now at ${state.territory_strength}. Feeling dominant.`,
        emotionalWeight: 'positive',
        importance: 4,
        city: agent.city,
      });
    } catch (err: any) { console.warn('[agent-scheduler] rival territory memory failed:', err.message); }
  }

  // If hostile, chance to compete with players
  if (hostility > 50 && Math.random() < 0.2) {
    const players = await Q.getAlivePlayers();
    const localPlayers = players.filter(p => p.city === agent.city && p.status === 'active');
    if (localPlayers.length > 0) {
      const target = localPlayers[Math.floor(Math.random() * localPlayers.length)];
      await Q.adjustHeat(target.id, 1 + Math.random() * 3);
      agentSignificantEvents.push(`rival intimidated player in ${agent.city}`);

      await Q.dispatchEvent('rival.territorial', {
        agent_id: agent.id,
        target_id: target.id,
        city: agent.city,
        action: 'intimidate',
      }, { energy: 0.5, targetPlayerId: target.id });

      // Rival remembers intimidating a player
      try {
        
        await createMemory({
          entityId: agent.id,
          entityType: 'agent',
          targetId: target.id,
          eventType: 'rival_intimidation',
          content: `Intimidated a dealer in ${agent.city}. Letting them know this is my turf.`,
          emotionalWeight: 'positive',
          importance: 5,
          city: agent.city,
        });
      } catch (err: any) { console.warn('[agent-scheduler] rival intimidation memory failed:', err.message); }
    }
  }
}

async function processSnitchAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!agent.city) return;
  if (state.cover_intact === false) return; // Cover blown, can't snitch

  // Chance to sell info to cops
  if (Math.random() < 0.15) {
    const cops = await Q.getAgentsByArchetypeInCity('cop', agent.city);
    if (cops.length === 0) return;

    // Find players with heat in this city
    const players = await Q.getAlivePlayers();
    const targets = players.filter(p =>
      p.city === agent.city && p.status === 'active' && p.heat >= COPS.snitch_heat_threshold
    );
    if (targets.length === 0) return;

    const target = targets[Math.floor(Math.random() * targets.length)];
    const cop = cops[Math.floor(Math.random() * cops.length)];

    // Boost cop's case
    const copState = cop.agent_state ? JSON.parse(cop.agent_state) : {};
    const infoValue = 5 + Math.round(Math.random() * 10);
    copState.active_case_target = copState.active_case_target ?? target.id;
    copState.case_strength = Math.min(100, (copState.case_strength ?? 0) + infoValue);
    await Q.updateAgent(cop.id, { agent_state: JSON.stringify(copState) });

    // Pay snitch
    const payment = 200 + Math.round(Math.random() * 800);
    await Q.updateAgent(agent.id, { cash: agent.cash + payment });

    // GAP 5: Snitch remembers selling info, cop remembers receiving
    try {
      
      await createMemory({
        entityId: agent.id,
        entityType: 'agent',
        targetId: target.id,
        eventType: 'info_sold',
        content: `Sold info on a dealer to a cop. Got paid $${payment}. Info value: ${infoValue}/15.`,
        emotionalWeight: 'neutral',
        importance: 4,
        city: agent.city,
      });
      await createMemory({
        entityId: cop.id,
        entityType: 'agent',
        targetId: target.id,
        eventType: 'info_received_from_snitch',
        content: `Received intel from an informant about a target. Info value: ${infoValue}/15. Case strength now ${copState.case_strength}.`,
        emotionalWeight: 'neutral',
        importance: 4,
        city: agent.city,
      });
    } catch { /* non-critical */ }

    // Risk: 10% chance cover blown
    if (Math.random() < 0.10) {
      state.cover_intact = false;
      await Q.updateAgentState(agent.id, state);
      agentSignificantEvents.push(`snitch cover blown in ${agent.city}`);

      await Q.dispatchEvent('snitch.flip', {
        snitch_id: agent.id,
        target_player_id: target.id,
        city: agent.city,
      }, { priority: 'high', energy: 1.0 });
    } else {
      await Q.dispatchEvent('agent.action.info_sold', {
        snitch_id: agent.id,
        cop_id: cop.id,
        target_id: target.id,
        info_value: infoValue,
        city: agent.city,
      }, { energy: 0.3 });
    }
  }
}

async function processSupplierAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!agent.city) return;

  const connections = await Q.getConnectionsByAgent(agent.id);
  if (connections.length === 0) return;

  for (const conn of connections) {
    const player = await Q.getPlayer(conn.player_id);
    if (!player || !player.is_alive || player.status !== 'active') continue;

    // Existing: cut off high-heat players
    const sourceLevel = state.source_level ?? 1;
    let cutoffHeat = 60;
    if (sourceLevel >= 3) cutoffHeat = 25;
    else if (sourceLevel >= 2) cutoffHeat = 40;

    if (player.heat >= cutoffHeat) {
      agentSignificantEvents.push(`supplier cut off player (heat too high) in ${conn.city}`);
      await Q.burnConnection(conn.id);
      await Q.dispatchEvent('connection.cutoff', {
        supplier_id: agent.id,
        player_id: conn.player_id,
        drug_type: conn.drug_type,
        city: conn.city,
        reason: 'heat_too_high',
      }, { priority: 'high', energy: 0.7, targetPlayerId: conn.player_id });
      continue;
    }

    // TIER 2+: Warn about rising heat (15% chance per tick)
    if (conn.tier >= 2 && player.heat >= 35 && Math.random() < 0.15) {
      try {
        await Q.sendMessage(agent.id, 'agent', player.id, 'player',
          `Watch yourself. Word is the heat's coming down. Lay low for a minute.`);
      } catch (err: any) { console.warn('[agent-scheduler] supplier heat warning SMS failed:', err.message); }
    }

    // TIER 3+: Share cop activity intel (10% chance per tick)
    if (conn.tier >= 3 && Math.random() < 0.10) {
      try {
        const cops = await Q.getAgentsByArchetypeInCity('cop', agent.city);
        const activeCop = cops.find(c => {
          const cs = c.agent_state ? JSON.parse(c.agent_state) : {};
          return cs.active_case_target === player.id;
        });
        if (activeCop) {
          await Q.sendMessage(agent.id, 'agent', player.id, 'player',
            `Careful — someone's been asking around about you. Stay off the main streets.`);
          await Q.createIntel({
            player_id: player.id,
            intel_category: 'cop_activity' as any,
            intel_type: 'investigation_warning',
            city: agent.city,
            title: 'Supplier tip: someone asking about you',
            detail: `Your tier ${conn.tier} supplier warned you — active investigation suspected.`,
            data: JSON.stringify({ source: 'supplier_tier3', cop_hint: true }),
            source_ring: 'network',
            accuracy: 75,
            modifier_value: null,
            expires_at: new Date(Date.now() + 60 * 60 * 1000),
          });
        }
      } catch (err: any) { console.warn('[agent-scheduler] supplier tier3 intel failed:', err.message); }
    }

    // TIER 4+: Auto-introduce to connections (5% chance per tick)
    if (conn.tier >= 4 && Math.random() < 0.05) {
      try {
        // Find a supplier agent in same city the player doesn't already know
        const otherSuppliers = await Q.getAgentsByArchetypeInCity('supplier', agent.city);
        const playerConns = await Q.getConnections(player.id);
        const knownAgentIds = new Set(playerConns.map((c: any) => c.agent_id));

        const unknownSupplier = otherSuppliers.find(s =>
          s.id !== agent.id && !knownAgentIds.has(s.id)
        );
        if (unknownSupplier) {
          
          const result = await bridgeConnectionToDrugConnection(player.id, unknownSupplier.id, agent.city);
          if (result.bridged) {
            await Q.sendMessage(agent.id, 'agent', player.id, 'player',
              `I got a connect who can help you out. Told them you're solid.`);
          }
        }
      } catch (err: any) { console.warn('[agent-scheduler] supplier tier4 auto-introduce failed:', err.message); }
    }

    // TIER 5: Strategic partner — market intel, rival warnings, protection referrals
    if (conn.tier >= 5 && Math.random() < 0.08) {
      try {
        // Share market intel
        
        const drugInfo = DRUG_CONFIG[conn.drug_type as keyof typeof DRUG_CONFIG];
        if (drugInfo) {
          await Q.createIntel({
            player_id: player.id,
            intel_category: 'drug_market' as any,
            intel_type: 'supplier_market_intel',
            city: agent.city,
            title: `${conn.drug_type} market insider tip`,
            detail: `Your top supplier shared market intel on ${conn.drug_type} movement in ${agent.city}. Prices shifting.`,
            data: JSON.stringify({ source: 'supplier_tier5', drug_type: conn.drug_type }),
            source_ring: 'partner',
            accuracy: 90,
            modifier_value: null,
            expires_at: new Date(Date.now() + 2 * 60 * 60 * 1000),
          });
        }

        // Warn about rival activity
        const rivals = await Q.getAgentsByArchetypeInCity('crime_boss', agent.city);
        const hostileRival = rivals.find(r => {
          const rs = r.agent_state ? JSON.parse(r.agent_state) : {};
          return (rs.hostility ?? 0) > 50;
        });
        if (hostileRival) {
          await Q.sendMessage(agent.id, 'agent', player.id, 'player',
            `Watch your back — ${hostileRival.name} been making moves in the area. I got your back if you need it.`);
        }

        // Offer hitman referral if player has enemies
        if (Math.random() < 0.03) {
          const hitmen = await Q.getAgentsByArchetypeInCity('hitman', agent.city);
          const availableHitman = hitmen.find(h => {
            const hs = h.agent_state ? JSON.parse(h.agent_state) : {};
            return !hs.active_contract;
          });
          if (availableHitman) {
            await Q.sendMessage(agent.id, 'agent', player.id, 'player',
              `If you ever need someone taken care of, I know a guy. Just say the word.`);
            // Bridge the hitman connection
            try {
              
              const existing = await getConnectionBetween(player.id, availableHitman.id);
              if (!existing) {
                await createUnifiedConnection({
                  entity_a_id: player.id,
                  entity_a_type: 'player',
                  entity_b_id: availableHitman.id,
                  entity_b_type: 'agent',
                  connection_type: 'hitman',
                  city: agent.city,
                  trust_score: 15,
                  formation_type: 'introduction',
                  introduced_by: agent.id,
                });
              }
            } catch (err: any) { console.warn('[agent-scheduler] hitman connection bridge failed:', err.message); }
          }
        }
      } catch (err: any) { console.warn('[agent-scheduler] supplier tier5 action failed:', err.message); }
    }
  }
}

async function processHitmanAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!state.active_contract) return;

  const contract = state.active_contract;
  const baseSuccessRate = state.success_rate ?? 0.20;

  // ── Target must be in same city — hitman can't reach across cities ──
  const target = await Q.getPlayer(contract.target_id);
  if (!target || !target.is_alive) {
    // Target dead or gone — clear contract
    state.active_contract = null;
    state.success_rate = 0;
    await Q.updateAgentState(agent.id, state);
    return;
  }
  if (target.city !== agent.city) {
    // Target left the city — hitman waits, doesn't gain surveillance
    return;
  }

  // Surveil to build success rate
  if (baseSuccessRate < HIT.max_success_prob && Math.random() < 0.5) {
    const gain = 5 + Math.round(Math.random() * 10);
    state.success_rate = Math.min(HIT.max_success_prob, baseSuccessRate + gain / 100);
    await Q.updateAgentState(agent.id, state);

    await Q.dispatchEvent('agent.action.surveil', {
      hitman_id: agent.id,
      target_id: contract.target_id,
      success_rate: state.success_rate,
    }, { energy: 0.4 });

    // Hitman remembers surveillance
    try {
      await createMemory({
        entityId: agent.id,
        entityType: 'agent',
        targetId: contract.target_id,
        eventType: 'hitman_surveillance',
        content: `Surveilling the target. Success probability now ${Math.round(state.success_rate * 100)}%. Patience.`,
        emotionalWeight: 'neutral',
        importance: 3,
        city: agent.city,
      });
    } catch (err: any) { console.warn('[agent-scheduler] hitman surveillance memory failed:', err.message); }

    // ── Intel leak: target's lookout or The Ear may detect surveillance ──
    try {
      const targetCrew = await Q.getCrew(contract.target_id);
      const hasLookout = targetCrew.some((c: any) => c.role === 'lookout');
      // Lookout: 20% chance to detect. Without lookout: 5% chance (street whispers)
      const detectChance = hasLookout ? 0.20 : 0.05;
      if (Math.random() < detectChance) {
        await Q.createIntel({
          player_id: contract.target_id,
          intel_category: 'people_movement',
          intel_type: 'surveillance_detected',
          city: agent.city ?? '',
          title: 'Someone Watching You',
          detail: hasLookout
            ? 'Your lookout spotted someone tailing you. Could be a cop — or something worse.'
            : 'Word on the street: someone\'s been asking about your movements.',
          data: JSON.stringify({ hitman_id: agent.id }),
          source_ring: 'street',
          accuracy: hasLookout ? 80 : 50,
          modifier_value: null,
          expires_at: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
        });
        // SMS warning from companion
        if (target.companion_player_id) {
          await Q.sendMessage(target.companion_player_id, 'player', contract.target_id, 'player',
            hasLookout ? 'Yo, my lookout spotted someone watching you. Be careful out there.'
                       : 'I heard somebody been asking about you. Watch your back.');
        }
      }
    } catch { /* intel is non-critical */ }

    return;
  }

  // ── Attempt hit if success rate is reasonable ──
  if (baseSuccessRate >= 0.25 && Math.random() < 0.3) {
    // Apply target defense modifiers from HIT config
    let effectiveRate = baseSuccessRate;

    // Muscle crew: each muscle member reduces success
    const targetCrew = await Q.getCrew(contract.target_id);
    const muscleCount = targetCrew.filter((c: any) => c.role === 'muscle').length;
    const lookoutCount = targetCrew.filter((c: any) => c.role === 'lookout').length;
    effectiveRate += muscleCount * HIT.mod_target_muscle;   // -3% per muscle
    effectiveRate += lookoutCount * HIT.mod_target_lookout;  // -2% per lookout

    // Target ring: harder to kill established players
    try {
      const { calculatePlayerRing } = await import('../engine/ring.js');
      const ringInfo = await calculatePlayerRing(contract.target_id);
      const ringMod = HIT.mod_target_ring[ringInfo.ring] ?? 0;
      effectiveRate += ringMod;
    } catch { /* non-critical */ }

    // Target heat: hot players are easier to find
    effectiveRate += (target.heat ?? 0) * HIT.mod_target_heat;

    // Location modifier: at home = much harder, at venue = harder, on street = normal
    const locType = (target as any).current_location_type ?? 'street';
    const locationMods: Record<string, number> = {
      home: -0.15,        // hard to get to someone at home
      stash_house: -0.20, // fortified
      venue: -0.10,       // public, witnesses
      street: 0,          // exposed
      spot: -0.05,        // some cover
    };
    effectiveRate += locationMods[locType] ?? 0;

    // Clamp
    effectiveRate = Math.max(0.05, Math.min(HIT.max_success_prob, effectiveRate));

    const success = Math.random() < effectiveRate;

    if (success) {
      agentSignificantEvents.push(`hitman killed target in ${agent.city}`);
      // Kill the target (re-fetch fresh in case state changed)
      const freshTarget = await Q.getPlayer(contract.target_id);
      if (freshTarget && freshTarget.is_alive) {
        await Q.updatePlayer(contract.target_id, {
          is_alive: false,
          status: 'dead' as any,
          death_cause: 'Killed by a hitman',
          death_at: new Date(Date.now()) as any,
        });
      }
    } else {
      agentSignificantEvents.push(`hitman failed hit in ${agent.city}`);
    }

    // ── Full consequence engine for the patron ──
    try {
      const { processHitResolution } = await import('../engine/offensive-actions.js');
      await processHitResolution(contract.orderer_id, contract.target_id, agent.id, success, agent.city ?? '');
    } catch (err: any) {
      console.warn('[agent-scheduler] hit resolution processing error:', err.message);
      // Fallback: basic heat
      if (success) await Q.adjustHeat(contract.orderer_id, HIT.success_heat);
      else await Q.adjustHeat(contract.target_id, (HIT as any).fail_target_heat ?? 15);
    }

    // Clear contract
    state.active_contract = null;
    state.success_rate = 0;
    await Q.updateAgentState(agent.id, state);

    await Q.dispatchEvent('hit.resolved', {
      hitman_id: agent.id,
      target_id: contract.target_id,
      orderer_id: contract.orderer_id,
      success,
      city: agent.city,
      base_rate: baseSuccessRate,
      effective_rate: effectiveRate,
      defenses: { muscle: muscleCount, lookout: lookoutCount, location: locType },
    }, { priority: 'urgent', energy: 0.9 });

    // Hitman remembers the hit attempt
    try {
      
      await createMemory({
        entityId: agent.id,
        entityType: 'agent',
        targetId: contract.target_id,
        eventType: success ? 'hitman_kill' : 'hitman_failed',
        content: success
          ? `Contract completed. Target eliminated in ${agent.city}. Clean work.`
          : `Contract failed. Target survived in ${agent.city}. Had to pull out.`,
        emotionalWeight: success ? 'positive' : 'negative',
        importance: success ? 9 : 7,
        isTraumatic: !success,
        city: agent.city,
      });
    } catch (err: any) { console.warn('[agent-scheduler] hitman result memory failed:', err.message); }
  }
}

/** Lawyer — proactively defends clients with active cases */
async function processLawyerAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!agent.city) return;
  const lawyerTier = state.lawyer_tier ?? 1;

  // Find players in this city with active cases who could use help
  const players = await Q.getAlivePlayers();
  for (const p of players) {
    if (p.city !== agent.city) continue;
    if (p.status !== 'in_jail' && p.status !== 'in_prison' && p.status !== 'active') continue;

    const activeCase = await Q.getActiveCase(p.id);
    if (!activeCase) continue;

    // 30% chance per tick to interfere with case (higher tier = more effective)
    if (Math.random() < 0.30) {
      const reduction = (2 + Math.random() * 3) * lawyerTier;
      const newStrength = Math.max(0, activeCase.case_strength - reduction);
      await Q.updateCase(activeCase.id, { case_strength: newStrength as any });

      // If case becomes very weak, small chance of dismissal
      if (newStrength < 20 && Math.random() < 0.15) {
        await Q.updateCase(activeCase.id, {
          stage: 'resolved' as any,
          outcome: 'dismissed' as any,
          resolved_at: new Date(Date.now()) as any,
        });
        await Q.updatePlayer(p.id, {
          status: 'active' as any,
          active_case_id: null,
          prison_sentence_ends: null,
          prison_type: null,
        });
        await Q.adjustHeat(p.id, -10, p.city ?? undefined);

        await Q.dispatchEvent('prison.case_dismissed', {
          player_id: p.id,
          case_id: activeCase.id,
          lawyer_id: agent.id,
          reason: 'insufficient_evidence',
        }, { priority: 'high', targetPlayerId: p.id, energy: 0.6 });
      }

      // Only work one client per tick
      return;
    }
  }

  // If no clients, reduce heat for high-heat players in city (preventive legal work)
  const highHeatLocal = players.filter(p =>
    p.city === agent.city && p.status === 'active' && p.heat >= 40
  );
  if (highHeatLocal.length > 0 && Math.random() < 0.15) {
    const client = highHeatLocal[Math.floor(Math.random() * highHeatLocal.length)];
    const heatReduction = 1 + lawyerTier * 0.5;
    await Q.adjustHeat(client.id, -heatReduction, agent.city ?? undefined);
  }
}

// ── Production Supplier Decision Trees ───────────────────
// Rule-based fallback for chemical_supplier, corrupt_vet, corrupt_doctor.
// Handles stock management, proactive outreach, and self-preservation.

import { SUPPLY_CAPS } from '../config/production.js';
import * as CQ from '../db/connection-queries.js';

/** Shared: proactive outreach to trusted players in the same city */
async function productionSupplierOutreach(
  agent: Agent, state: Record<string, any>,
  supplierType: string, productLabel: string,
): Promise<void> {
  // Only reach out occasionally (10% chance per tick)
  if (Math.random() > 0.10) return;
  // Don't spam — cooldown
  const lastOutreach = state.last_outreach_at ?? 0;
  if (Date.now() - lastOutreach < 30 * 60 * 1000) return; // 30 min cooldown

  const city = agent.city ?? '';
  const players = await Q.getAlivePlayers();
  const localPlayers = players.filter(p =>
    p.city === city && p.status === 'active' && p.is_alive
    && (p.heat ?? 0) < 60 // don't reach out to hot players
  );

  for (const player of localPlayers) {
    // Check if we have a connection with decent trust
    try {
      const conn = await CQ.getConnectionBetween(player.id, agent.id);
      if (!conn || (conn.trust_score ?? 0) < 20) continue;
      // Already sold to them recently? Skip
      if (state.last_sale_to === player.id && Date.now() - (state.last_sale_at ?? 0) < 60 * 60 * 1000) continue;

      // Send proactive SMS
      const messages: Record<string, string[]> = {
        chemical_supplier: [
          'Got a fresh batch of reagents in. Good quality. Let me know if you need anything.',
          'Stock just came in. Industrial grade. You know where to find me.',
        ],
        corrupt_vet: [
          'Clinic got a new shipment. I can set some aside if you need.',
          'Got surplus from the clinic. Clean vials. Interested?',
        ],
        corrupt_doctor: [
          'I have some script slots open this week. Come by the clinic.',
          'My DEA contact says it\'s quiet right now. Good time to fill scripts.',
        ],
      };
      const pool = messages[supplierType] ?? ['Got product available.'];
      const msg = pool[Math.floor(Math.random() * pool.length)];
      await Q.sendMessage(agent.id, 'agent', player.id, 'player', msg);

      state.last_outreach_at = Date.now();
      await Q.updateAgentState(agent.id, state);
      return; // One outreach per tick
    } catch { /* skip this player */ }
  }
}

/** Chemical supplier: manage stock, weekly restock, proactive outreach */
async function processChemicalSupplierAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (state.currently_busted) return;

  // Weekly restock check
  const cap = SUPPLY_CAPS.chemical_supplier;
  if ((state.remaining_this_week ?? 0) < cap * 0.3) {
    state.remaining_this_week = cap;
    state.precursor_stock = cap;
    await Q.updateAgentState(agent.id, state);
  }

  // Proactive outreach to trusted players
  await productionSupplierOutreach(agent, state, 'chemical_supplier', 'precursors');
}

/** Corrupt vet: manage vial supply, weekly cap reset, proactive outreach */
async function processCorruptVetAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (state.under_investigation) return;

  const cap = SUPPLY_CAPS.corrupt_vet;
  if ((state.remaining_this_week ?? 0) < cap * 0.3) {
    state.remaining_this_week = cap;
    state.vial_stock = cap;
    await Q.updateAgentState(agent.id, state);
  }

  await productionSupplierOutreach(agent, state, 'corrupt_vet', 'vials');
}

/** Corrupt doctor: manage fear level, script limit reset, proactive outreach */
async function processCorruptDoctorAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (state.flagged) return;

  // Fear slowly decays
  if ((state.fear_level ?? 0) > 5) {
    state.fear_level = Math.max(5, (state.fear_level ?? 20) - 1);
    await Q.updateAgentState(agent.id, state);
  }

  // Weekly script reset
  const scriptLimit = state.script_limit ?? SUPPLY_CAPS.corrupt_doctor;
  if ((state.scripts_written ?? 0) >= scriptLimit) {
    state.scripts_written = 0;
    await Q.updateAgentState(agent.id, state);
  }

  await productionSupplierOutreach(agent, state, 'corrupt_doctor', 'scripts');
}

// ── Crime Network Behavior Trees ────────────────────────────
// Proactive, rank-specific decision trees for org members.
// These agents are hustlers looking for business, not passive vending machines.

import {
  ATTENTION, APPROACH_RULES, ORG_SMS, TRIBUTE,
  ORG_RANK_HIERARCHY, type OrgRank as CrimeOrgRank,
} from '../config/crime-networks.js';
import { adjustOrgAttention } from './crime-network-tick.js';

async function processCrimeNetworkAction(agent: Agent, state: Record<string, any>): Promise<void> {
  const rank = state.org_rank as CrimeOrgRank;
  if (!rank) {
    await processSupplierAction(agent, state);
    return;
  }

  switch (rank) {
    case 'boss':
    case 'underboss':
      await processBossAction(agent, state);
      break;
    case 'lieutenant':
      await processLieutenantAction(agent, state);
      break;
    case 'captain':
      await processCaptainAction(agent, state);
      break;
    case 'soldier':
      await processSoldierAction(agent, state);
      break;
    default:
      await processSupplierAction(agent, state);
  }
}

/** Boss/Underboss — strategic: read Ear, control supply, enforce tribute, order hits */
async function processBossAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!agent.city || !agent.org_id) return;

  // Read the Ear: check for players making big moves in this city
  const players = await Q.getAlivePlayers();
  const localPlayers = players.filter(p =>
    p.city === agent.city && p.status === 'active' && p.is_alive
    && (p.player_role === 'human' || !p.player_role)
  );

  for (const player of localPlayers) {
    // Check player revenue/activity to adjust attention
    const totalWealth = (player.cash_dirty ?? 0) + (player.cash_clean ?? 0);

    // Revenue thresholds → attention bumps
    if (totalWealth >= 100_000 && Math.random() < 0.1) {
      await adjustOrgAttention(player.id, agent.org_id!, ATTENTION.gain.revenue_100k);
    } else if (totalWealth >= 25_000 && Math.random() < 0.15) {
      await adjustOrgAttention(player.id, agent.org_id!, ATTENTION.gain.revenue_25k);
    } else if (totalWealth >= 5_000 && Math.random() < 0.2) {
      await adjustOrgAttention(player.id, agent.org_id!, ATTENTION.gain.revenue_5k);
    }
  }

  // Strategic pricing: adjust supply based on market saturation
  // (delegated to economy-tick integration, boss just observes)

  // Protect loyal players: if tribute-paying players are getting robbed, warn them
  // (handled by protection delivery in crime-network-tick)

  agentSignificantEvents.push(`${state.org_rank} ${agent.name} surveyed ${agent.city}`);
}

/** Lieutenant — execute boss orders, move weight, approach rising players */
async function processLieutenantAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!agent.city || !agent.org_id) return;

  // Check subordinate_orders for pending boss orders
  try {
    
    const pendingOrders = await rawQuery<any>(
      `SELECT * FROM subordinate_orders
       WHERE subordinate_id = ? AND response IS NULL
       ORDER BY created_at ASC LIMIT 3`,
      [agent.id]
    );

    // Execute pending orders
    for (const order of pendingOrders) {
      // Mark as complied (lieutenants are generally loyal)
      await rawQuery(
        `UPDATE subordinate_orders SET response = 'comply', work_quality = 0.85 WHERE id = ?`,
        [order.id]
      );
    }
  } catch { /* best effort */ }

  // Share intel DOWN to captains — warn about cop activity
  if (Math.random() < 0.15) {
    try {
      
      const cops = await rawQuery<any>(
        `SELECT a.* FROM agents a
         WHERE a.agent_type = 'cop' AND a.city = ? AND a.status = 'active'
         AND JSON_EXTRACT(a.agent_state, '$.active_case_target') IS NOT NULL
         LIMIT 1`,
        [agent.city]
      );

      if (cops.length > 0) {
        // Find captains in this org
        const captains = await rawQuery<any>(
          `SELECT a.* FROM agents a
           WHERE a.org_id = ? AND a.status = 'active'
           AND JSON_EXTRACT(a.agent_state, '$.org_rank') = 'captain'
           AND a.city = ?
           LIMIT 2`,
          [agent.org_id, agent.city]
        );

        for (const captain of captains) {
          // Lieutenant warns captain via internal communication (state update)
          const capState = captain.agent_state ? JSON.parse(captain.agent_state) : {};
          capState.cop_warning = true;
          capState.cop_warning_tick = Date.now();
          await Q.updateAgentState(captain.id, capState);
        }
      }
    } catch { /* best effort */ }
  }
}

/** Captain — re-up supply, manage soldiers, approach mid-level players, defend territory */
async function processCaptainAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!agent.city || !agent.org_id) return;

  // Re-up supply from lieutenant when inventory is low
  if ((agent.drug_inventory ?? 0) < 50) {
    try {
      
      const lieutenants = await rawQuery<any>(
        `SELECT a.* FROM agents a
         WHERE a.org_id = ? AND a.status = 'active'
         AND JSON_EXTRACT(a.agent_state, '$.org_rank') IN ('lieutenant', 'underboss', 'boss')
         AND a.drug_inventory > 100
         AND a.city = ?
         LIMIT 1`,
        [agent.org_id, agent.city]
      );

      if (lieutenants.length > 0) {
        const lt = lieutenants[0];
        const transferAmount = Math.min(100, lt.drug_inventory - 50);
        if (transferAmount > 0) {
          await Q.updateAgent(lt.id, { drug_inventory: lt.drug_inventory - transferAmount });
          await Q.updateAgent(agent.id, { drug_inventory: (agent.drug_inventory ?? 0) + transferAmount });
        }
      }
    } catch { /* best effort */ }
  }

  // Territory defense: check for competing dealers encroaching
  // (lightweight — just update territory ambition)
  if (state.territory_ambition == null) {
    state.territory_ambition = 30 + Math.floor(Math.random() * 30);
    await Q.updateAgentState(agent.id, state);
  }
}

/** Soldier — THE STREET HUSTLER. Actively sell at spots, look for new buyers, watch for cops. */
async function processSoldierAction(agent: Agent, state: Record<string, any>): Promise<void> {
  if (!agent.city || !agent.org_id) return;

  // Buy from captain when inventory is low
  if ((agent.drug_inventory ?? 0) < 20) {
    try {
      
      const captains = await rawQuery<any>(
        `SELECT a.* FROM agents a
         WHERE a.org_id = ? AND a.status = 'active'
         AND JSON_EXTRACT(a.agent_state, '$.org_rank') = 'captain'
         AND a.drug_inventory > 30
         AND a.city = ?
         LIMIT 1`,
        [agent.org_id, agent.city]
      );

      if (captains.length > 0) {
        const cap = captains[0];
        const transferAmount = Math.min(25, cap.drug_inventory - 20);
        if (transferAmount > 0) {
          await Q.updateAgent(cap.id, { drug_inventory: cap.drug_inventory - transferAmount });
          await Q.updateAgent(agent.id, { drug_inventory: (agent.drug_inventory ?? 0) + transferAmount });
        }
      }
    } catch { /* best effort */ }
  }

  // Look for players at same city to approach (the PROACTIVE core)
  if (Math.random() < 0.10) { // 10% chance per action tick
    const players = await Q.getAlivePlayers();
    const localPlayers = players.filter(p =>
      p.city === agent.city && p.status === 'active' && p.is_alive
      && (p.player_role === 'human' || !p.player_role)
    );

    for (const player of localPlayers) {
      // Check if player already has connection to this org
      try {
        
        const existingConn = await rawQuery<any>(
          `SELECT dc.id FROM drug_connections dc
           JOIN agents a ON a.id = dc.agent_id
           WHERE dc.player_id = ? AND a.org_id = ? AND dc.status = 'active'
           LIMIT 1`,
          [player.id, agent.org_id]
        );

        if (existingConn.length === 0) {
          // No connection — this is a potential new customer
          // Bump attention slightly
          await adjustOrgAttention(player.id, agent.org_id!, ATTENTION.gain.sell_in_territory);
        }
      } catch { /* best effort */ }
    }
  }

  // Watch for cops at same location — report up
  if (state.cop_warning) {
    // Already warned, reduce selling activity
    return;
  }
}

// ════════════════════════════════════════════════════════════
// D15: COP PERSONALITY SMS
// ════════════════════════════════════════════════════════════

type CopEventType = 'surveillance_warning' | 'bribe_solicitation' | 'arrest_threat' | 'sympathy' | 'intimidation';

const COP_SMS_TEMPLATES: Record<string, Record<CopEventType, string[]>> = {
  corrupt: {
    surveillance_warning: [
      'I see you moving product on {spot}. ${bribe} and I forget what I saw.',
      'Word of advice — I know what you\'re doing in {city}. Let\'s talk numbers.',
    ],
    bribe_solicitation: [
      'You\'re getting hot, friend. I can make some paperwork disappear for ${bribe}.',
      'My partner\'s building a case on you. I can slow it down. ${bribe}.',
    ],
    arrest_threat: [
      'They\'re coming for you. Soon. Unless we can work something out.',
      'Case is almost ready. You want my help or not?',
    ],
    sympathy: [
      'Look, I don\'t care what you do. Just keep it clean in my precinct.',
    ],
    intimidation: [
      'Don\'t make me regret looking the other way.',
    ],
  },
  by_the_book: {
    surveillance_warning: [
      'This is Detective {name}. We\'re watching you. One wrong move.',
      'We have officers assigned to your case. Consider this your notice.',
    ],
    bribe_solicitation: [], // by_the_book cops don't solicit bribes
    arrest_threat: [
      'Your case file is getting thick, {street_name}. Surrender voluntarily and it goes easier.',
      'We have enough. It\'s only a matter of time.',
    ],
    sympathy: [], // by_the_book doesn't sympathize
    intimidation: [
      'Every transaction is being logged. Every associate photographed. You have no privacy.',
    ],
  },
  sympathetic: {
    surveillance_warning: [
      'Kid, I\'ve seen where this road leads. Get out while you still can.',
      'I know people like you. Smart. But this ends one way. Think about it.',
    ],
    bribe_solicitation: [],
    arrest_threat: [
      'I tried to warn you. Now it\'s out of my hands.',
      'The DA has your name. I can\'t stop what\'s coming.',
    ],
    sympathy: [
      'I see you trying to survive. There are better ways. Call Legal Aid: 555-0199.',
      'Your mother wouldn\'t want this for you.',
    ],
    intimidation: [],
  },
  ambitious: {
    surveillance_warning: [
      'You\'re my ticket to detective. Enjoy your freedom while it lasts.',
      'I\'m building something special with your case. Career-making.',
    ],
    bribe_solicitation: [],
    arrest_threat: [
      'When I bring you in, it\'s going to make the papers. Front page.',
      'Your arrest is going to be my promotion. Count on it.',
    ],
    sympathy: [],
    intimidation: [
      'I\'ve devoted my career to putting people like you away. You\'re next.',
      'Every night you sleep free is borrowed time. I\'m collecting.',
    ],
  },
};

/**
 * D15: Generate a cop personality SMS based on attitude, rank, and case context.
 * Falls back to templates if LLM unavailable.
 */
function generateCopMessage(
  cop: Agent,
  state: Record<string, any>,
  eventType: CopEventType,
  targetName: string,
): string | null {
  const attitude = (state.attitude as string) ?? 'by_the_book';
  const templates = COP_SMS_TEMPLATES[attitude]?.[eventType] ?? [];
  if (templates.length === 0) return null;

  const template = templates[Math.floor(Math.random() * templates.length)];
  const bribeAmount = Math.round((state.case_strength ?? 30) * 50 + 1000);

  return template
    .replace('{name}', cop.name ?? 'Unknown')
    .replace('{city}', cop.city ?? 'the city')
    .replace('{spot}', cop.city ?? 'the block')
    .replace('{street_name}', targetName)
    .replace('${bribe}', `$${bribeAmount.toLocaleString()}`);
}

/**
 * D15: Send cop personality SMS at case_strength milestones.
 * Rate limited: max 1 cop SMS per player per 24h.
 */
async function maybeSendCopSMS(
  cop: Agent,
  state: Record<string, any>,
  targetPlayerId: string,
): Promise<void> {
  const caseStrength = state.case_strength ?? 0;

  // Only send at milestones: 30, 50, 70
  const milestone = [30, 50, 70].find(m => caseStrength >= m && caseStrength < m + 5);
  if (!milestone) return;

  // Rate limit: check last cop SMS to this player (stored in state)
  const lastSmsAt = state._last_cop_sms_at ? new Date(state._last_cop_sms_at).getTime() : 0;
  if (Date.now() - lastSmsAt < 24 * 3600_000) return;

  // Pick event type based on milestone and attitude
  const attitude = (state.attitude as string) ?? 'by_the_book';
  let eventType: CopEventType;
  if (milestone === 30) {
    eventType = attitude === 'corrupt' ? 'bribe_solicitation' : 'surveillance_warning';
  } else if (milestone === 50) {
    eventType = attitude === 'sympathetic' ? 'sympathy' : 'intimidation';
  } else {
    eventType = 'arrest_threat';
  }

  const target = await Q.getPlayer(targetPlayerId);
  if (!target) return;

  const msg = generateCopMessage(cop, state, eventType, target.street_name ?? target.username);
  if (!msg) return;

  await Q.sendMessage(cop.id, 'agent', targetPlayerId, 'player', msg);
  state._last_cop_sms_at = new Date(Date.now()).toISOString();
  await Q.updateAgentState(cop.id, state);
}

// ── Crew Member Rule-Based Fallback ─────────────────────

/**
 * Rule-based fallback for crew members when LLM is unavailable.
 * Crew members are living characters — they assess their situation and act.
 * LLM handles the rich decision-making; this covers baseline autonomous behavior.
 */
async function processCrewMemberAction(agent: Agent, state: Record<string, any>): Promise<void> {
  // Find which player this crew member works for
  const crewRecord = await Q.getCrewMemberByAgent(agent.id);
  if (!crewRecord || crewRecord.status !== 'active') return;

  const boss = await Q.getPlayer(crewRecord.player_id);
  if (!boss || !boss.is_alive) return;

  const loyalty = crewRecord.loyalty ?? 50;
  const wage = crewRecord.weekly_wage ?? 0;
  const skillLevel = crewRecord.skill_level ?? 30;
  const heatExposure = crewRecord.heat_exposure ?? 0;

  // ── 1. Flip check: low loyalty + high danger = betray ──
  if (loyalty < 15 && heatExposure > 40 && Math.random() < 0.10) {
    // Crew member considers flipping to cops
    try {
      await Q.sendMessage(agent.id, 'agent', crewRecord.player_id, 'player',
        `I can't do this no more. The heat's too much and you ain't paying enough for me to risk my life.`);
    } catch {}
    return;
  }

  // ── 2. Request raise: skilled + underpaid ──
  if (skillLevel > 50 && wage < skillLevel * 3 && loyalty > 20 && Math.random() < 0.08) {
    try {
      await Q.sendMessage(agent.id, 'agent', crewRecord.player_id, 'player',
        `Boss, I've been putting in work. I think I deserve a raise. I'm worth more than $${Math.round(wage)}/week.`);
    } catch {}
    return;
  }

  // ── 3. Report status: loyal crew reports threats they see ──
  if (loyalty > 40 && boss.heat > 50 && Math.random() < 0.12) {
    try {
      await Q.sendMessage(agent.id, 'agent', crewRecord.player_id, 'player',
        `Heads up boss, I'm seeing a lot of heat around here. Cops are asking questions. We should be careful.`);
    } catch {}
    return;
  }

  // ── 4. Low loyalty grumbling ──
  if (loyalty < 30 && loyalty > 10 && Math.random() < 0.06) {
    try {
      await Q.sendMessage(agent.id, 'agent', crewRecord.player_id, 'player',
        `I'm not feeling this situation. Just want you to know where I stand.`);
    } catch {}
    return;
  }

  // ── 5. Default: do nothing (holding position) ──
}

// ── Companion ────────────────────────────────────────────

async function processCompanionAction(agent: Agent, state: Record<string, any>): Promise<void> {
  const playerId = agent.primary_player_id;
  if (!playerId) return;

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return;

  const loyalty = agent.loyalty_to_player ?? 50;
  const heat = player.heat ?? 0;
  const specialty = state.specialty ?? 'general';

  // ── 1. High heat warning — companion watches your back ──
  if (heat >= 60 && Math.random() < 0.20) {
    const warnings = [
      `Yo, you need to cool it. I'm hearing things. Heat's at like ${heat}%, that's bad.`,
      `I don't like what I'm seeing out there. Cops are sniffing around. Lay low for a minute.`,
      `We gotta be smart right now. Heat's climbing, I can feel it. Maybe time to move.`,
    ];
    try {
      await Q.sendMessage(agent.id, 'agent', playerId, 'player',
        warnings[Math.floor(Math.random() * warnings.length)]);
    } catch {}
    return;
  }

  // ── 2. Share intel — companion scouts and feeds info back ──
  if (Math.random() < 0.10) {
    try {
      const earIntel = await Q.getActiveAgentIntelByCity(agent.id, agent.city ?? '');
      if (earIntel.length > 0) {
        const tip = earIntel[Math.floor(Math.random() * Math.min(3, earIntel.length))];
        await Q.sendMessage(agent.id, 'agent', playerId, 'player',
          `Heard something on the street: ${tip.title}. Thought you should know.`);
        return;
      }
    } catch {}
  }

  // ── 3. Specialty-based proactive behavior ──
  if (specialty === 'networking' && Math.random() < 0.06) {
    try {
      await Q.sendMessage(agent.id, 'agent', playerId, 'player',
        `I've been talking to some people around ${agent.city}. Might be able to get us a new connect. Want me to follow up?`);
    } catch {}
    return;
  }

  if (specialty === 'protection' && heat >= 40 && Math.random() < 0.08) {
    try {
      await Q.sendMessage(agent.id, 'agent', playerId, 'player',
        `I'm keeping watch. Nobody's getting close without me knowing. Stay focused on business.`);
    } catch {}
    return;
  }

  // ── 4. Loyalty-based morale ──
  if (loyalty < 25 && Math.random() < 0.05) {
    try {
      await Q.sendMessage(agent.id, 'agent', playerId, 'player',
        `Look, I've been real with you from the start. But I need to feel like this is going somewhere. We good?`);
    } catch {}
    return;
  }

  // ── 5. Default: companion holds position ──
}

/**
 * Realistic Simulation Harness — 90-day game with LLM-powered players.
 *
 * Architecture: Hybrid tick/event model
 *   - World simulation stays tick-based (existing handlers unchanged)
 *   - Player/agent actions are event-scheduled with cooldowns
 *   - All LLM calls batched via Promise.all for max GPU utilization
 *   - Fast-forward when all actors are cooling down
 *
 * Usage:
 *   npx tsx src/sim/index.ts --realistic --days=90 --log=events
 *   npx tsx src/sim/index.ts --realistic --days=1 --log=verbose
 *   npx tsx src/sim/index.ts --realistic --resume
 */

import { bootstrap } from '../index.js';
import { onSlowTick, setAgentTickInterval } from '../handlers.js';
import { getAgentLLMStats, getNarrativeAgentStats } from '../handlers/agent-scheduler.js';
import { getInteractionStats } from '../engine/interaction-engine.js';
import { getPropagationStats } from '../engine/info-propagation.js';
import { getRespawnStats } from '../brain/respawn-system.js';
import * as Q from '../db/queries.js';
import { CITIES, STARTING, CITY_CONFIG } from '../config/game.js';
import { RESERVED_PLAYER_NAMES } from '../config/agents.js';
import { getLLMConfig } from '../config/providers.js';
import type { City } from '../config/game.js';
import { initializeNewPlayer } from '../game/player-init.js';
// Agent processing now handled via onSlowTick() at proper 30-min intervals
import { formatAction, makePlayerDecision } from './player-ai.js';
import type { PlayerAction } from './player-ai.js';
import {
  patchClock, restoreClock, advanceTick, advanceTicks,
  fastForwardTo, setVirtualTime, getVirtualNow, getRealNow,
  getVirtualDate, formatVirtualTime, getVirtualHour, formatTimeFull,
  TICK_DURATION_MS, TICKS_PER_DAY, TICKS_PER_HOUR, GAME_START_MS,
} from './sim-clock.js';
import { PERSONAS, makeLLMDecision, batchLLMDecisions } from './player-llm.js';
import type { PlayerPersona, LLMDecisionResult } from './player-llm.js';
import {
  initializeAIDealerSlots, spawnAIDealer, checkAndRespawnDealers,
  convertPersonaToPlayerLLMPersona, pickDrug,
} from '../brain/ai-dealer-spawner.js';
import {
  rollTraits, traitsToStrategyHint, rankAmbitions,
  generatePersonaParagraph, traitsToFallbackParams,
} from '../brain/persona-engine.js';
import type { PersonaProfile } from '../brain/types.js';
import { decideAndSpawn, evaluateAchievementTier } from '../brain/lineage-system.js';
import {
  getNotebookFromAiState,
  getStrategicNotebook, setStrategicNotebook, addObservation, addIntent,
  generateObservations, expireStaleEntries,
  buildStrategicReviewPrompt, parseStrategicReview,
} from '../brain/planning-engine.js';
import { AI_DEALER_DEFAULTS } from '../config/agents.js';
import { getSocialStats, generateSocialPhoneMessages } from './player-social.js';
import { executeRealisticAction } from './action-executor-realistic.js';
import { spawnCompanionPlayer } from '../brain/companion-spawner.js';
import { handleCompanionPostAction, makeCompanionDecision, buildBossContext } from './companion-ai.js';
import { makeGirlfriendDecision, buildGirlfriendBossContext, handleGirlfriendPostAction } from './girlfriend-player-ai.js';
import { processAllGirlfriendDecisions } from './girlfriend-ai.js';
import type { ActionResult } from './action-executor-realistic.js';
import {
  saveCheckpoint, saveCheckpointSync, loadCheckpoint, createEmptyMetrics,
} from './checkpoint.js';
import type {
  CheckpointData, PlayerCheckpointState, SimMetrics,
} from './checkpoint.js';
import { simLogger } from './sim-logger.js';
import { CITY_DRUG_MIX } from '../config/drugs.js';

// ── Trait-based city selection ─────────────────────────────
// Travel-loving characters go to source cities, homebodies stay in demand hubs
// Drug affinity weighted by city's supply mix
function pickCityForTraits(
  traits: { loveForTravel?: number; bravery?: number; ambitionLevel?: number; [k: string]: any },
  drug: string,
  usedCounts: Map<string, number>,
): string {
  // Source cities require a passport — players CANNOT start there.
  // They must start in a US city and travel internationally later.
  const SOURCE_CITIES = ['amsterdam', 'medellin', 'tijuana'];
  const DEMAND_CITIES = ['new_york', 'chicago', 'detroit'];
  const MID_CITIES = ['miami', 'houston', 'los_angeles'];
  const US_CITIES = [...DEMAND_CITIES, ...MID_CITIES];

  // Map each source city to its specialty drug
  const SOURCE_SPECIALTY: Record<string, string> = {
    amsterdam: 'ecstasy',
    medellin: 'cocaine',
    tijuana: 'marijuana',
  };

  const weights: Record<string, number> = {};
  for (const city of CITIES) {
    let w = 1.5; // Flattened base: all US cities start equal
    const travel = traits.loveForTravel ?? 50;
    const brave = traits.bravery ?? 50;

    // Source cities require a passport — NEVER spawn there.
    // Players travel internationally later once they can afford a passport.
    if (SOURCE_CITIES.includes(city)) {
      w = 0;
      continue; // skip all other weighting
    }

    // Softened travel-based branching (was 2.0x, now gentler)
    if (travel > 65 && brave > 50) {
      if (MID_CITIES.includes(city)) w += 0.5; // 2.0 total
    } else if (travel > 50) {
      if (MID_CITIES.includes(city)) w += 0.3; // 1.8 total
    } else {
      // Low travel → slight demand city preference
      if (DEMAND_CITIES.includes(city)) w += 0.3; // 1.8 total
      if (MID_CITIES.includes(city)) w += 0.2;    // 1.7 total
    }

    // Drug affinity: reduced amplification (was * 2 producing up to 2.6x bias)
    const mix = CITY_DRUG_MIX[city as keyof typeof CITY_DRUG_MIX];
    if (mix) {
      const drugWeight = mix[drug as keyof typeof mix] ?? 0.33;
      w *= 1 + drugWeight * 1.0; // 1.0 to 1.33x (was up to 2.6x)
    }

    // Balance: stronger overpopulation penalty (divisor 1.2, was 0.7)
    const count = usedCounts.get(city) ?? 0;
    w /= (1 + count * 1.2);

    weights[city] = w;
  }

  // Weighted random selection
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (const [city, w] of Object.entries(weights)) {
    r -= w;
    if (r <= 0) return city;
  }
  return CITIES[0];
}
import * as fs from 'fs';
import * as path from 'path';

// ── Configuration ────────────────────────────────────────

export interface RealisticSimConfig {
  days: number;              // Total game days to simulate (default: 90)
  playerCount: number;       // Number of players (default: 18, max: 28 personas)
  aiDealerCount: number;     // Number of AI dealer slots (default: 30)
  logLevel: 'quiet' | 'events' | 'verbose' | 'full';
  outputDir: string;         // Where to write reports/logs (default: ./sim-output)
  enableLLM: boolean;        // Use LLM for player decisions (default: true)
  resume: boolean;           // Resume from checkpoint
  checkpointPath: string;    // Checkpoint file path
  agentsPerTick: number;     // Agent batch size (default: 60)
  speedMultiplier: number;   // Divide all cooldowns by this factor (default: 1, e.g. 10 = 10x faster)
}

// ── Speed Multiplier ─────────────────────────────────────
// Divides all cooldowns so the sim runs faster. Set via --speed=N flag.
// Default 1 = realistic pacing. 10 = 10x faster (players act 10x more often).
let SIM_SPEED = 1;

// ── Cooldown Durations (in game-milliseconds) ────────────

// Cooldowns in game-milliseconds — GDD says 1 game day = 1 real day.
// A real dealer does 5-10 deals per day: quick meetups, phone deals, walk-ups.
// These cooldowns produce ~6-14 actions per game day per player.
const BASE_COOLDOWNS: Record<string, [number, number]> = {
  buy:                    [1.5 * 3_600_000,  4 * 3_600_000],  // 1.5-4 hours
  sell:                   [1   * 3_600_000,  3 * 3_600_000],  // 1-3 hours
  travel:                 [0, 0],                               // handled by real travel duration
  idle:                   [2   * 3_600_000,  6 * 3_600_000],  // 2-6 hours (heat-scaled)
  bail:                   [1   * 3_600_000,  2 * 3_600_000],  // 1-2 hours
  explore:                [1.5 * 3_600_000,  3 * 3_600_000],  // 1.5-3 hours
  buy_asset:              [3   * 3_600_000,  6 * 3_600_000],  // 3-6 hours
  sell_asset:             [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours
  upgrade_lifestyle:      [4   * 3_600_000,  8 * 3_600_000],  // 4-8 hours (moving, setup)
  hire_lawyer:            [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours (meetings)
  hire_crew:              [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours (recruiting)
  buy_venue:              [4   * 3_600_000,  8 * 3_600_000],  // 4-8 hours (deal, paperwork)
  ship_drugs:             [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours (packaging, drop-off)
  order_hit:              [3   * 3_600_000,  6 * 3_600_000],  // 3-6 hours (meeting, arranging)
  delegate:               [0.5 * 3_600_000,  1 * 3_600_000],  // 30min-1hr (quick order)
  cancel_delegation:      [0.5 * 3_600_000,  1 * 3_600_000],  // 30min-1hr
  produce:                [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours (setup, cooking)
  scout_talent:           [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours
  snitch:                 [4   * 3_600_000,  8 * 3_600_000],  // 4-8 hours (interrogation)
  approach:               [1   * 3_600_000,  2 * 3_600_000],  // 1-2 hours
  transfer_cash:          [0.5 * 3_600_000,  1 * 3_600_000],  // 30min-1hr
  transfer_inventory:     [1   * 3_600_000,  2 * 3_600_000],  // 1-2 hours
  girlfriend_pursue:      [3   * 3_600_000,  6 * 3_600_000],  // 3-6 hours (dating)
  girlfriend_breakup:     [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours
  prison_buy_protection:  [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours
  prison_buy_commissary:  [1   * 3_600_000,  2 * 3_600_000],  // 1-2 hours
  prison_make_connection: [3   * 3_600_000,  6 * 3_600_000],  // 3-6 hours (networking)
  call_for_help:          [0.25 * 3_600_000, 1 * 3_600_000],  // 15min-1hr (quick SMS, fast retry)
  pay:                    [0.5 * 3_600_000,  1 * 3_600_000],  // 30min-1hr
  pay_companion:          [0.5 * 3_600_000,  1 * 3_600_000],  // 30min-1hr
  // Phase B new actions
  toggle_mode:            [0.5 * 3_600_000,  1 * 3_600_000],  // 30min-1hr (quick decision)
  check_rehab:            [12  * 3_600_000, 24 * 3_600_000],  // 12-24 hours (treatment)
  pay_rent_debt:          [0.5 * 3_600_000,  1 * 3_600_000],  // 30min-1hr
  move_into_property:     [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours (moving)
  set_property_role:      [1   * 3_600_000,  2 * 3_600_000],  // 1-2 hours (setup)
  source_buy:             [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours (negotiation)
  smuggle_return:         [4   * 3_600_000,  8 * 3_600_000],  // 4-8 hours (travel + customs)
  buy_passport:           [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours (paperwork)
  visit_lab:              [2   * 3_600_000,  4 * 3_600_000],  // 2-4 hours (lab tour)
  girlfriend_gift:        [1   * 3_600_000,  2 * 3_600_000],  // 1-2 hours (shopping)
  girlfriend_mission:     [3   * 3_600_000,  6 * 3_600_000],  // 3-6 hours (mission duration)
  order_subordinate:      [0.5 * 3_600_000,  1 * 3_600_000],  // 30min-1hr (quick order)
  address_grievance:      [1   * 3_600_000,  2 * 3_600_000],  // 1-2 hours (conversation)
  go_to_venue:            [0.25 * 3_600_000, 0.5 * 3_600_000], // 15-30 min (walking)
  send_sms:               [0.1 * 3_600_000,  0.25 * 3_600_000], // 6-15 min (texting)
  accept_offer:           [0.5 * 3_600_000,  1 * 3_600_000],   // 30min-1hr (meeting to accept)
  house_companion:        [0.1 * 3_600_000, 0.25 * 3_600_000], // 6-15 min
};

// ── Instant Actions (micro-cooldowns) ─────────────────
// These actions are quick real-life tasks that shouldn't burn a full cooldown.
// They use micro-cooldowns (5-15 game-minutes) instead of 1-8 hour waits.
const BASE_INSTANT_ACTIONS: Record<string, number> = {
  pay_companion:    5 * 60_000,   // 5 min — pressing send on Venmo
  transfer_cash:    5 * 60_000,   // 5 min — handing someone cash
  send_sms:         5 * 60_000,   // 5 min — texting takes seconds
  toggle_mode:      10 * 60_000,  // 10 min — mental switch
  go_to_venue:      15 * 60_000,  // 15 min — walking to a venue
  go_home:          15 * 60_000,  // 15 min — walking home
  eat:              15 * 60_000,  // 15 min — quick stop
  approach:         10 * 60_000,  // 10 min — walking up to someone
  pay_rent_debt:    5 * 60_000,   // 5 min — paying a bill
  house_companion:  5 * 60_000,   // 5 min — telling companion to stay
  deploy_companion: 5 * 60_000,  // 5 min — making a phone call
  recall_companion: 5 * 60_000,  // 5 min — making a phone call
  set_companion_authority: 5 * 60_000, // 5 min — a quick conversation
};

// Speed-adjusted accessors — computed once at startup via applySpeedMultiplier()
let COOLDOWNS: Record<string, [number, number]> = { ...BASE_COOLDOWNS };
let INSTANT_ACTIONS: Record<string, number> = { ...BASE_INSTANT_ACTIONS };
let BATCH_WINDOW_MS = 30 * 60 * 1000; // 30 game-minutes

function applySpeedMultiplier(speed: number): void {
  SIM_SPEED = speed;
  COOLDOWNS = {};
  for (const [k, [min, max]] of Object.entries(BASE_COOLDOWNS)) {
    COOLDOWNS[k] = [min / speed, max / speed];
  }
  INSTANT_ACTIONS = {};
  for (const [k, v] of Object.entries(BASE_INSTANT_ACTIONS)) {
    INSTANT_ACTIONS[k] = Math.max(v / speed, 30_000); // floor at 30s (1 tick)
  }
  // Tighten batch window: at speed 10+, use 5 game-min windows for massive batches
  BATCH_WINDOW_MS = Math.max(5 * 60 * 1000, Math.floor(30 * 60 * 1000 / speed));
}

function alignToBatchWindow(rawNextActionAt: number): number {
  return Math.ceil(rawNextActionAt / BATCH_WINDOW_MS) * BATCH_WINDOW_MS;
}

function getCooldownMs(actionType: string, heat: number = 0): number {
  const range = COOLDOWNS[actionType] ?? COOLDOWNS['idle'];
  const [min, max] = range;
  const base = min + Math.random() * (max - min);

  // Heat-scaled idle: higher heat = longer lay-low
  if (actionType === 'idle' && heat > 40) {
    const heatMultiplier = 1 + (heat - 40) / 60; // 1x at 40, ~2x at 100
    return base * heatMultiplier;
  }
  return base;
}

// ── Player State Tracking ────────────────────────────────

interface SimPlayer {
  id: string;
  persona: PlayerPersona;
  nextActionAt: number;        // virtual ms when player acts next
  cooldownReason: string;
  isAIDealer: boolean;         // true for brain-system AI dealers
  isCompanion: boolean;        // true for companion-players
  isGirlfriend: boolean;       // true for girlfriend-players
  bossPlayerId: string | null; // link to boss SimPlayer
  tracker: {
    totalBuys: number;
    totalSells: number;
    totalRevenue: number;
    totalSpent: number;
    peakHeat: number;
    peakCash: number;
    timesArrested: number;
    timesBailed: number;
    citiesVisited: Set<string>;
    diedOnTick: number | null;
    actionCounts: Record<string, number>;
  };
  llmFailures: number;
  consecutiveIdleTicks: number;
  lastStatus: string;
  lastFailure: { action: string; error: string; details?: any } | null;
  lastFailures: Array<{ action: string; error: string; tick: number }>;  // Phase D: track last 3
  _dbMissCount?: number;
  consecutiveAction: string;    // last action name for loop detection
  consecutiveCount: number;     // how many times in a row
  actionHistory: Array<{        // ring buffer of recent actions + outcomes for 9B/2048 prompts
    action: string;
    success: boolean;
    summary: string;             // "sold 50 ecstasy at South Beach → $1,150, heat +3"
    tick: number;
  }>;
}

// ── Event Stream ─────────────────────────────────────────

let eventStreamFd: number | null = null;

function openEventStream(outputDir: string, resume = false): void {
  fs.mkdirSync(outputDir, { recursive: true });
  const streamPath = path.join(outputDir, 'event-stream.jsonl');
  eventStreamFd = fs.openSync(streamPath, resume ? 'a' : 'w');
}

let eventLogErrors = 0;
function logEvent(tick: number, data: Record<string, any>): void {
  if (eventStreamFd === null) return;
  try {
    const line = JSON.stringify({ t: tick, gt: getVirtualDate().toISOString(), ...data });
    fs.writeSync(eventStreamFd, line + '\n');
  } catch (err: any) {
    eventLogErrors++;
    if (eventLogErrors <= 3) console.error(`[logEvent] write failed (${eventLogErrors}): ${err.message}`);
  }
}

function closeEventStream(): void {
  if (eventStreamFd !== null) {
    fs.closeSync(eventStreamFd);
    eventStreamFd = null;
  }
}

// ── Sim Player Name Pool ─────────────────────────────────

// Use the shared reserved names list (defined in config/agents.ts to avoid circular imports)
const SIM_PLAYER_NAMES = RESERVED_PLAYER_NAMES;

// ── Detailed Log (JSONL) ─────────────────────────────────

let detailedLogFd: number | null = null;

function openDetailedLog(outputDir: string, resume = false): void {
  const logPath = path.join(outputDir, 'detailed-log.jsonl');
  detailedLogFd = fs.openSync(logPath, resume ? 'a' : 'w');
}

let detailedLogErrors = 0;
function logDetailed(category: string, data: Record<string, any>): void {
  if (detailedLogFd === null) return;
  try {
    const line = JSON.stringify({ ts: getVirtualDate().toISOString(), cat: category, ...data });
    fs.writeSync(detailedLogFd, line + '\n');
  } catch (err: any) {
    detailedLogErrors++;
    if (detailedLogErrors <= 3) console.error(`[logDetailed] write failed (${detailedLogErrors}): ${err.message}`);
  }
}

function closeDetailedLog(): void {
  if (detailedLogFd !== null) {
    fs.closeSync(detailedLogFd);
    detailedLogFd = null;
  }
}

// ── World Event Polling ──────────────────────────────────

/** Track already-logged event IDs to avoid duplicates (cleared each day) */
let loggedEventIds = new Set<string>();

/** Major event types that warrant console logging */
const MAJOR_EVENT_TYPES = new Set([
  'arrest', 'arrest.quiet', 'prison.trial', 'player.death',
  'hit.resolved', 'crew.flip', 'asset.seized', 'shipment.intercepted',
  // Interaction Engine events
  'interaction.deal_completed', 'interaction.false_intel', 'interaction.intel_exchanged',
  'interaction.turf_war', 'interaction.territory_conceded', 'interaction.territory_negotiated',
  'interaction.contract_accepted', 'interaction.betrayal_planned',
  'crew.ghosted', 'crew.refused_order',
]);
/** High-interest cop actions (logged when case strength > 70) */
const COP_CASE_EVENTS = new Set(['agent.action.case_built', 'agent.action.surveil']);

/** Metric counter mappings: event_type → SimMetrics field */
const EVENT_METRIC_MAP: Record<string, string> = {
  'prison.trial': 'totalTrials',
  'prison.release': 'totalPrisonReleases',
  'asset.seized': 'totalAssetSeizures',
  'hit.ordered': 'totalHitsOrdered',
  'hit.resolved': 'totalHitsResolved',
  'crew.flip': 'totalCrewFlips',
  'agent.action.info_sold': 'totalSnitchInfoSold',
  'shipment.intercepted': 'totalShipmentsIntercepted',
  'connection.cutoff': 'totalConnectionsCut',
  'agent.action.case_built': 'totalCopCasesBuilt',
  'probation.assigned': 'totalProbations',
  // Interaction Engine events
  'interaction.deal_completed': 'totalInteractionDeals',
  'interaction.turf_war': 'totalTurfWars',
  'interaction.territory_conceded': 'totalTurfWars',
  'interaction.territory_negotiated': 'totalTurfWars',
  'interaction.betrayal_planned': 'totalBetrayals',
  'interaction.false_intel': 'totalFalseIntel',
  'crew.ghosted': 'totalCrewGhosted',
  'crew.refused_order': 'totalCrewRefused',
};

function parseEventPayload(evt: any): Record<string, any> {
  try {
    return evt.payload ? JSON.parse(evt.payload) : {};
  } catch { return {}; }
}

function parseEventOutcome(evt: any): Record<string, any> {
  try {
    return evt.outcome ? JSON.parse(evt.outcome) : {};
  } catch { return {}; }
}

// ── Live Status Log ──────────────────────────────────────

async function writeLiveStatus(
  outputDir: string,
  tick: number,
  totalTicks: number,
  day: number,
  totalDays: number,
  players: SimPlayer[],
  metrics: SimMetrics,
  wallStartMs: number,
): Promise<void> {
  const now = getVirtualDate();
  const hour = `${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}`;
  const pct = ((tick / totalTicks) * 100).toFixed(1);

  const wallElapsed = getRealNow() - wallStartMs;
  const wallStr = formatDuration(wallElapsed);
  const ticksPerMs = tick / wallElapsed;
  const remainingTicks = totalTicks - tick;
  const etaMs = remainingTicks / (ticksPerMs || 1);
  const etaStr = formatDuration(etaMs);

  const gameHrsPerRealMin = tick > 0 ? (tick / TICKS_PER_HOUR) / (wallElapsed / 60_000) : 0;

  const lines: string[] = [
    `═══ RAVE LIFE — REALISTIC SIMULATION ══════════════════════════════`,
    `  Day ${day}/${totalDays} | Hour ${hour} | Tick ${tick.toLocaleString()}/${totalTicks.toLocaleString()} (${pct}%)`,
    `  Wall time: ${wallStr} | ETA: ${etaStr} | Speed: ${gameHrsPerRealMin.toFixed(1)} game-hrs/real-min`,
    `════════════════════════════════════════════════════════════════════`,
    ``,
    `PLAYERS (${players.length} total, ${players.filter(p => p.tracker.diedOnTick === null).length} alive):`,
  ];

  // Batch-fetch all alive player data in a single query for performance
  const aliveIds = players.filter(sp => sp.tracker.diedOnTick === null).map(sp => sp.id);
  const freshData: Map<string, { heat: number; cash: number }> = new Map();
  if (aliveIds.length > 0) {
    try {
      const alivePlayers = await Q.getAlivePlayers();
      for (const p of alivePlayers) {
        freshData.set(p.id, { heat: p.heat, cash: p.cash_dirty + p.cash_clean });
      }
    } catch { /* use tracker data as fallback */ }
  }

  for (const sp of players) {
    const alive = sp.tracker.diedOnTick === null;
    const status = sp.cooldownReason;
    const arrests = sp.tracker.timesArrested;
    const fresh = freshData.get(sp.id);
    const heat = fresh?.heat ?? sp.tracker.peakHeat;
    const cash = fresh?.cash ?? sp.tracker.totalRevenue;
    lines.push(
      `  ${sp.persona.name.padEnd(8)} [${sp.persona.drug}/${sp.persona.strategy}]`.padEnd(38) +
      `heat:${heat.toFixed(0).padStart(3)}  $${cash.toFixed(0).padStart(8)}` +
      `  ${status.padEnd(10)} arrests:${arrests}` +
      (alive ? '' : ' DEAD'),
    );
  }

  lines.push('');
  lines.push('LLM:');
  const avgLatency = metrics.totalLLMCalls > 0
    ? (metrics.totalLLMLatencyMs / metrics.totalLLMCalls).toFixed(0)
    : '0';
  const failPct = metrics.totalLLMCalls > 0
    ? ((metrics.llmFailures / metrics.totalLLMCalls) * 100).toFixed(2)
    : '0';
  lines.push(`  Calls: ${metrics.totalLLMCalls} total | Avg latency: ${avgLatency}ms`);
  lines.push(`  Concurrency: peak ${metrics.peakConcurrency} | Failures: ${metrics.llmFailures} (${failPct}%)`);
  lines.push(`  Tokens: ${(metrics.totalTokensGenerated / 1000).toFixed(1)}K generated`);

  lines.push('');
  lines.push('WORLD:');
  lines.push(`  Events processed: ${metrics.totalEvents} | Agent actions: ${metrics.totalAgentActions}`);
  lines.push(`  Deaths: ${metrics.deaths} | Arrests: ${metrics.arrests}`);
  lines.push(`  Ticks processed: ${metrics.ticksProcessed} | Skipped: ${metrics.ticksSkipped}`);

  // World event breakdown
  const we = metrics.worldEvents;
  if (Object.keys(we).length > 0) {
    lines.push('');
    lines.push('LAW ENFORCEMENT:');
    lines.push(`  Cop cases built: ${metrics.totalCopCasesBuilt} | Asset seizures: ${metrics.totalAssetSeizures}`);
    lines.push(`  Snitch info sold: ${metrics.totalSnitchInfoSold} | Crew flips: ${metrics.totalCrewFlips}`);

    lines.push('');
    lines.push('JUSTICE:');
    lines.push(`  Trials: ${metrics.totalTrials} (${metrics.totalConvictions} convicted, ${metrics.totalAcquittals} acquitted)`);
    lines.push(`  Probations: ${metrics.totalProbations} | Prison releases: ${metrics.totalPrisonReleases}`);

    lines.push('');
    lines.push('MARKET / LOGISTICS:');
    lines.push(`  Shipments intercepted: ${metrics.totalShipmentsIntercepted} | Connections cut: ${metrics.totalConnectionsCut}`);
    lines.push(`  Hits ordered: ${metrics.totalHitsOrdered} | Hits resolved: ${metrics.totalHitsResolved}`);

    lines.push('');
    lines.push('WORLD EVENTS (by type):');
    const sorted = Object.entries(we).sort((a, b) => b[1] - a[1]).slice(0, 15);
    for (const [type, count] of sorted) {
      lines.push(`  ${type}: ${count}`);
    }
  }

  // Brain stats
  lines.push('');
  lines.push('BRAIN:');
  lines.push(`  Planning: ${metrics.planningCallsTotal ?? 0} calls (${metrics.planningCallsSuccess ?? 0} success)`);
  lines.push(`  Plan steps executed: ${metrics.planStepsExecuted ?? 0}`);
  lines.push(`  Spawns: ${metrics.dynastySpawns ?? 0} dynasty, ${metrics.freshSpawns ?? 0} fresh`);
  if (metrics.strategyDistribution) {
    const stratStr = Object.entries(metrics.strategyDistribution).map(([k, v]) => `${k}:${v}`).join(' ');
    lines.push(`  Strategies: ${stratStr}`);
  }

  // Narrative LLM stats (agent roleplaying decisions)
  try {
    const nStats = await getNarrativeAgentStats();
    if (nStats && nStats.callCount > 0) {
      const successPct = nStats.totalOk + nStats.totalFail > 0
        ? Math.round(nStats.totalOk / (nStats.totalOk + nStats.totalFail) * 100) : 0;
      lines.push('');
      lines.push('NARRATIVE AGENTS (LLM roleplaying):');
      lines.push(`  Total: ${nStats.totalOk} ok / ${nStats.totalFail} fail (${successPct}% success) | Avg latency: ${nStats.avgLatencyMs}ms`);
      lines.push(`  Tokens: ${nStats.totalInputTokens ?? 0} in / ${nStats.totalOutputTokens ?? 0} out`);
      const wasteIdle = nStats.totalDoNothing ?? 0;
      const wasteEcho = nStats.totalEchoedIntent ?? 0;
      const wasteTotal = wasteIdle + wasteEcho;
      if (wasteTotal > 0) {
        const wastePct = nStats.totalOk > 0 ? Math.round(wasteTotal / nStats.totalOk * 100) : 0;
        lines.push(`  WASTE: ${wasteIdle} idle picks + ${wasteEcho} echoed intents = ${wasteTotal} (${wastePct}% of ok calls)`);
      }
      const typeEntries = Object.entries(nStats.byType).sort((a: any, b: any) => (b[1].ok + b[1].fail) - (a[1].ok + a[1].fail));
      if (typeEntries.length > 0) {
        const typeParts = typeEntries.map(([t, c]: [string, any]) => `${t}:${c.ok}/${c.ok + c.fail}`);
        lines.push(`  By type: ${typeParts.join(' | ')}`);
      }
    }
  } catch { /* narrative stats may not be loaded */ }

  // Interaction Engine stats (Phase 3+4)
  try {
    const iStats = getInteractionStats();
    lines.push('');
    lines.push('INTERACTIONS (Agent-to-Agent):');
    lines.push(`  Enqueued: ${iStats.totalEnqueued} | Processed: ${iStats.totalProcessed} | Failed: ${iStats.totalFailed}`);
    lines.push(`  Queue: ${iStats.queueSize} pending | LLM calls: ${iStats.llmCalls} (${iStats.llmFailures} failures)`);
    lines.push(`  Expired: ${iStats.totalExpired}`);
  } catch { /* interaction engine may not be loaded */ }

  // Info Propagation stats (Phase 5)
  try {
    const pStats = getPropagationStats();
    lines.push('');
    lines.push('INFO PROPAGATION (The Ear):');
    lines.push(`  Created: ${pStats.totalInfoCreated} | Propagated: ${pStats.totalPropagated} | Surfaced: ${pStats.totalSurfaced}`);
    lines.push(`  Expired: ${pStats.totalExpired} | Active objects: ${pStats.activeInfoObjects}`);
  } catch { /* propagation engine may not be loaded */ }

  // Respawn stats (Phase 6)
  if ((metrics.agentsReplaced ?? 0) > 0 || (metrics.agentsPromoted ?? 0) > 0) {
    lines.push('');
    lines.push('RESPAWNS:');
    lines.push(`  Agents replaced: ${metrics.agentsReplaced ?? 0} | Promoted: ${metrics.agentsPromoted ?? 0}`);
  }

  lines.push(`═══════════════════════════════════════════════════════════════════`);

  const statusPath = path.join(outputDir, 'live-status.log');
  fs.writeFileSync(statusPath, lines.join('\n'), 'utf-8');
}

// ── Main Simulation ──────────────────────────────────────

export async function runRealisticSimulation(config: RealisticSimConfig): Promise<void> {
  const wallStart = Date.now(); // real wall-clock start
  let totalTicks = config.days * TICKS_PER_DAY; // recomputed after resume loads
  const log = makeLogger(config.logLevel);

  // Apply speed multiplier to cooldowns and batch windows
  if (config.speedMultiplier > 1) {
    applySpeedMultiplier(config.speedMultiplier);
    // Scale agent tick frequency: at speed 50x, agents run every 9th slow tick
    // instead of every 3rd — same real-world frequency, less DB pressure per wall-minute.
    const agentInterval = Math.min(15, Math.max(3, Math.floor(config.speedMultiplier / 5)));
    setAgentTickInterval(agentInterval);
  }

  log('quiet', '═══════════════════════════════════════════════════════');
  log('quiet', ' RAVE LIFE — Realistic Simulation');
  log('quiet', `  Days: ${config.days} (${totalTicks.toLocaleString()} ticks)`);
  log('quiet', `  Players: ${config.playerCount}`);
  log('quiet', `  LLM: ${config.enableLLM ? 'ON (vLLM)' : 'OFF (rule-based)'}`);
  const slowTickInterval = Math.min(600, Math.max(60, 60 * Math.ceil(config.speedMultiplier / 5)));
  const slowTicksPerDay = Math.floor(2880 / slowTickInterval);
  log('quiet', `  Speed: ${config.speedMultiplier}x (cooldowns ÷${config.speedMultiplier}, batch window: ${Math.round(BATCH_WINDOW_MS / 60000)}min, ${slowTicksPerDay} world ticks/day)`);
  log('quiet', `  Output: ${config.outputDir}`);
  log('quiet', '═══════════════════════════════════════════════════════');
  log('quiet', '');

  fs.mkdirSync(config.outputDir, { recursive: true });
  openEventStream(config.outputDir, config.resume);
  openDetailedLog(config.outputDir, config.resume);
  simLogger.init(config.resume);

  // Bootstrap engine
  const { engine, plugin } = await bootstrap();

  if (!config.enableLLM) {
    const { setEngine: setMsgEng } = await import('../handlers/message-responder.js');
    const { setEngine: setSchedEng } = await import('../handlers/agent-scheduler.js');
    const { setEngine: setMemEng } = await import('../handlers/memory-bridge.js');
    setMsgEng(null as any);
    setSchedEng(null as any);
    setMemEng(null as any);
  }

  // ── Pre-flight LLM Health Check ─────────────────────────
  // Verify BOTH player LLM (direct HTTP) and agent LLM (via engine) work
  // BEFORE starting the sim. Abort immediately if either fails.
  // Wire prison LLM (same endpoint as player LLM)
  try {
    const { wirePrisonLLM } = await import('../handlers/prison-gameplay-tick.js');
    const llmConfig = getLLMConfig();
    // Strip /v1 suffix for prison LLM (it adds its own path)
    const prisonLlmUrl = llmConfig.baseUrl.replace(/\/v1\/?$/, '');
    wirePrisonLLM(prisonLlmUrl);
    log('quiet', `  Prison LLM: wired to ${prisonLlmUrl}`);
  } catch (err: any) {
    log('quiet', `  Prison LLM: skipped (${err.message})`);
  }

  if (config.enableLLM) {
    log('quiet', 'Pre-flight LLM health check...');

    // 1. Test player LLM endpoint (provider-aware — local vLLM or OpenRouter)
    try {
      const llmConfig = getLLMConfig();
      if (llmConfig.baseUrl.includes('openrouter')) {
        // For OpenRouter, test with a minimal chat completion
        const testResp = await fetch(`${llmConfig.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: llmConfig.headers,
          body: JSON.stringify({
            model: llmConfig.model,
            messages: [{ role: 'user', content: 'Hi' }],
            max_tokens: 1,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!testResp.ok) throw new Error(`HTTP ${testResp.status}`);
        log('quiet', `  Player LLM (OpenRouter → ${llmConfig.model}): OK`);
      } else {
        // Local vLLM — check /v1/models
        const resp = await fetch(`${llmConfig.baseUrl}/models`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json() as any;
        const modelIds = data.data?.map((m: any) => m.id) ?? [];
        log('quiet', `  Player LLM (${llmConfig.baseUrl}): OK — models: ${modelIds.join(', ')}`);
      }
    } catch (err: any) {
      restoreClock();
      closeEventStream();
      simLogger.close();
      throw new Error(`ABORT: Player LLM not reachable: ${err.message}. Check provider config.`);
    }

    // 2. Test agent LLM endpoint (via engine config — should be same port now)
    try {
      const engineConfig = (engine as any).config ?? (engine as any).options;
      const agentBaseUrl = engineConfig?.inference?.baseUrl ?? 'unknown';
      log('quiet', `  Agent LLM endpoint: ${agentBaseUrl}`);
      const resp = await fetch(`${agentBaseUrl}/models`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      log('quiet', `  Agent LLM: OK`);
    } catch (err: any) {
      // Try to read the URL from the engine internals
      log('quiet', `  Agent LLM health check: ${err.message}`);
      log('quiet', `  WARNING: Agent LLM endpoint may not be reachable. Checking with a test call...`);

      // Try an actual agent decision to see if it works
      try {
        const testAgents = await Q.getAllActiveAgents();
        if (testAgents.length > 0) {
          const testAgent = testAgents[0];
          const result = await engine.runner.runDecision({
            characterId: testAgent.id,
            playerId: testAgent.primary_player_id ?? 'system',
            gameState: { worldTime: Date.now() },
            proprioception: {
              currentAction: 'health_check',
              location: testAgent.city ?? 'unknown',
              inventory: [],
              status: [testAgent.status],
              energy: 0.5,
              custom: { agentType: testAgent.agent_type },
            },
            availableTools: [],
            energyLevel: 0.5,
          });
          log('quiet', `  Agent LLM test call: OK (got result: ${(result?.action as any)?.type ?? 'unknown'})`);
        }
      } catch (testErr: any) {
        restoreClock();
        closeEventStream();
        simLogger.close();
        throw new Error(`ABORT: Agent LLM is not working: ${testErr.message}. Fix engine inference config (src/index.ts baseUrl).`);
      }
    }

    log('quiet', '  LLM health check PASSED');
  }

  // ── Initialize or Resume ───────────────────────────────

  let tick = 0;
  let metrics = createEmptyMetrics();
  let simPlayers: SimPlayer[] = [];
  let interrupted = false;

  if (config.resume) {
    const cp = loadCheckpoint(config.checkpointPath);
    if (!cp) {
      // No checkpoint file — but DB may still have players from a crashed run.
      // Check DB before falling back to fresh start.
      const pool = (await import('../db/mysql.js')).getPool();
      const [existingRows] = await pool.query(
        `SELECT COUNT(*) as cnt FROM players WHERE username LIKE 'sim_%' OR username LIKE 'ai_%' OR username LIKE 'comp_%'`
      ) as any;
      const existingCount = existingRows[0]?.cnt ?? 0;

      if (existingCount > 0) {
        log('quiet', `No checkpoint file, but found ${existingCount} sim players in DB — reconstructing from database...`);

        // Estimate tick from transaction_log timestamps or default to 0
        // We use the count of distinct game-time actions as a rough tick estimate
        let estimatedTick = 0;
        try {
          const [txRows] = await pool.query(
            `SELECT COUNT(*) as cnt FROM transaction_log WHERE player_id IN (SELECT id FROM players WHERE username LIKE 'sim_%' OR username LIKE 'ai_%')`
          ) as any;
          // Rough heuristic: ~5-8 transactions per tick across all players
          estimatedTick = Math.max(1, Math.floor((txRows[0]?.cnt ?? 0) / 6));
        } catch { /* default to 0 */ }

        const estimatedDay = Math.max(1, Math.ceil(estimatedTick / TICKS_PER_DAY));
        config.days = estimatedDay + config.days;
        totalTicks = config.days * TICKS_PER_DAY;
        tick = estimatedTick;

        // Clock is real-time — no patching needed, just log position
        patchClock(); // no-op, kept for interface

        log('quiet', `  Estimated tick: ${estimatedTick}, day: ${estimatedDay}, game time: ${formatTimeFull()}`);

        // Rebuild all sim players from DB
        const allPlayers = await Q.getAlivePlayers();
        const allDead = await pool.query(
          `SELECT id, street_name, city, drug_focus, is_ai_dealer, player_role, boss_player_id FROM players WHERE (username LIKE 'sim_%' OR username LIKE 'ai_%' OR username LIKE 'comp_%') AND is_alive = 0`
        ).then(([rows]: any) => rows).catch(() => []);

        for (const p of [...allPlayers, ...allDead]) {
          if (!p.username && !p.street_name) continue;
          // Only include sim/ai/comp players
          const uname = p.username ?? '';
          if (!uname.startsWith('sim_') && !uname.startsWith('ai_') && !uname.startsWith('comp_')) continue;

          const aiState = await Q.getPlayerAiState(p.id);
          const persona: PlayerPersona = {
            name: p.street_name ?? 'Unknown',
            drug: (p.drug_focus ?? 'ecstasy') as any,
            homeCity: (p.city ?? 'new_york') as any,
            strategy: aiState?.persona?.strategyHint ?? 'cautious',
            backstory: aiState?.persona?.paragraph ?? '',
            decisionStyle: `Strategy: ${aiState?.persona?.strategyHint ?? 'cautious'}.`,
          };

          const isCompanion = p.player_role === 'companion';
          const isGirlfriend = p.player_role === 'girlfriend';
          const isAI = !!(p.is_ai_dealer);

          simPlayers.push({
            id: p.id,
            persona,
            nextActionAt: alignToBatchWindow(getVirtualNow() + Math.random() * 4 * 3_600_000 / SIM_SPEED), // stagger over 4 game-hours like fresh spawn
            cooldownReason: 'db-reconstructed',
            isAIDealer: isAI,
            isCompanion,
            isGirlfriend,
            bossPlayerId: p.boss_player_id ?? null,
            tracker: {
              totalBuys: 0, totalSells: 0, totalRevenue: 0, totalSpent: 0,
              peakHeat: 0, peakCash: 0, timesArrested: 0, timesBailed: 0,
              citiesVisited: new Set([p.city ?? 'new_york']),
              diedOnTick: p.is_alive ? null : estimatedTick,
              actionCounts: {},
            },
            llmFailures: 0,
            consecutiveIdleTicks: 0,
            lastFailure: null, lastFailures: [],
            lastStatus: p.is_alive ? 'active' : 'dead',
            consecutiveAction: '', consecutiveCount: 0,
            actionHistory: [],
          });
        }

        log('quiet', `  Reconstructed ${simPlayers.length} players from DB (trackers reset — game state preserved)`);

        // Reset agent timestamps
        try {
          await pool.query(`UPDATE agents SET last_action_at = NULL WHERE last_action_at IS NOT NULL`);
          log('quiet', `  Reset agent timestamps for virtual clock`);
        } catch (err: any) {
          log('error', `  CRITICAL: Failed to reset agent timestamps: ${err.message}`);
        }
      } else {
        log('quiet', 'No checkpoint and no sim players in DB. Starting fresh.');
        config.resume = false;
      }
    } else {
      // On resume, --days means ADDITIONAL days to run from checkpoint
      config.days = cp.day + config.days;
      totalTicks = config.days * TICKS_PER_DAY;
      log('quiet', `Resuming from checkpoint: day ${cp.day} → running to day ${config.days} (${totalTicks} ticks)`);
      patchClock(cp.gameTimeMs);
      tick = cp.tickNumber;
      metrics = cp.metrics;

      // Restore player states — query DB for identity (checkpoint may be stale)
      for (const ps of cp.playerStates) {
        const dbPlayer = await Q.getPlayer(ps.id);
        const isAI = dbPlayer
          ? (dbPlayer.is_ai_dealer === 1)
          : (ps.isAIDealer ?? false);
        let persona: PlayerPersona;
        if (dbPlayer) {
          // Rebuild persona from DB + ai_state (authoritative)
          const aiState = await Q.getPlayerAiState(ps.id);
          const strat = aiState?.persona?.strategyHint ?? ps.persona.strategy ?? 'cautious';
          const backstory = aiState?.persona?.paragraph ?? ps.persona.backstory ?? '';
          persona = {
            name: dbPlayer.street_name ?? ps.persona.name,
            drug: (dbPlayer.drug_focus ?? ps.persona.drug) as any,
            homeCity: (dbPlayer.city ?? ps.persona.homeCity) as any,
            strategy: strat,
            backstory,
            decisionStyle: ps.persona.decisionStyle ?? `Strategy: ${strat}.`,
          };
        } else {
          // DB lookup failed — use checkpoint data as fallback
          persona = {
            name: ps.persona.name,
            drug: ps.persona.drug as any,
            homeCity: ps.persona.homeCity as any,
            strategy: ps.persona.strategy,
            backstory: ps.persona.backstory,
            decisionStyle: ps.persona.decisionStyle ?? `Strategy: ${ps.persona.strategy}.`,
          };
        }
        // Check if this is a companion or girlfriend player
        const isCompanion = dbPlayer?.player_role === 'companion';
        const isGirlfriend = dbPlayer?.player_role === 'girlfriend';
        const bossId = dbPlayer?.boss_player_id ?? null;

        // Verify diedOnTick against DB — don't trust stale checkpoint
        const actuallyDead = dbPlayer ? !dbPlayer.is_alive : (ps.tracker.diedOnTick !== null);
        simPlayers.push({
          id: ps.id,
          persona,
          nextActionAt: ps.nextActionAt,
          cooldownReason: ps.cooldownReason,
          isAIDealer: isAI,
          isCompanion,
          isGirlfriend,
          bossPlayerId: bossId,
          tracker: {
            ...ps.tracker,
            citiesVisited: new Set(ps.tracker.citiesVisited),
            diedOnTick: actuallyDead ? ps.tracker.diedOnTick : null,
          },
          llmFailures: ps.llmFailures,
          consecutiveIdleTicks: ps.consecutiveIdleTicks,
          lastFailure: null, lastFailures: [],
          lastStatus: 'active',
          consecutiveAction: (ps as any).consecutiveAction ?? '', consecutiveCount: (ps as any).consecutiveCount ?? 0,
          actionHistory: (ps as any).actionHistory ?? [],
        });
      }
      log('quiet', `  Restored ${simPlayers.length} players, ${metrics.ticksProcessed} ticks completed`);

      // Reconstruct any companion SimPlayers not in the checkpoint
      try {
        const companions = await Q.getCompanionsByRole();
        for (const comp of companions) {
          if (!comp.is_alive || !comp.boss_player_id) continue;
          if (simPlayers.some(sp => sp.id === comp.id)) continue; // already in checkpoint
          const compAiState = await Q.getPlayerAiState(comp.id);
          const compPersona = compAiState?.persona;
          const bossSp = simPlayers.find(sp => sp.id === comp.boss_player_id);
          const compLLMPersona: PlayerPersona = {
            name: comp.street_name ?? 'Companion',
            drug: (comp.drug_focus ?? 'ecstasy') as any,
            homeCity: (comp.city ?? 'new_york') as any,
            strategy: compPersona?.strategyHint ?? 'steady',
            backstory: compPersona?.paragraph ?? '',
            decisionStyle: `Companion of ${bossSp?.persona.name ?? 'boss'}. Strategy: ${compPersona?.strategyHint ?? 'steady'}.`,
          };
          simPlayers.push({
            id: comp.id,
            persona: compLLMPersona,
            nextActionAt: getVirtualNow() + 2 * 3_600_000,
            cooldownReason: 'resumed',
            isAIDealer: true,
            isCompanion: true,
            isGirlfriend: false,
            bossPlayerId: comp.boss_player_id,
            tracker: {
              totalBuys: 0, totalSells: 0, totalRevenue: 0, totalSpent: 0,
              peakHeat: 0, peakCash: 0, timesArrested: 0, timesBailed: 0,
              citiesVisited: new Set([comp.city ?? 'new_york']),
              diedOnTick: null,
              actionCounts: {},
            },
            llmFailures: 0,
            consecutiveIdleTicks: 0,
          lastFailure: null, lastFailures: [],
            lastStatus: 'active',
            consecutiveAction: '', consecutiveCount: 0,
            actionHistory: [],
          });
          log('quiet', `  Reconstructed companion "${compLLMPersona.name}" from DB`);
        }
      } catch (err: any) { log('error', `  Companion resume error: ${err.message}`); }

      // Reconstruct any girlfriend SimPlayers not in the checkpoint
      try {
        const girlfriendPlayers = await Q.getGirlfriendPlayersByRole();
        for (const gf of girlfriendPlayers) {
          if (!gf.is_alive || !gf.boss_player_id) continue;
          if (simPlayers.some(sp => sp.id === gf.id)) continue;
          const gfAiState = await Q.getPlayerAiState(gf.id);
          const gfPersona = gfAiState?.persona;
          const bossSp = simPlayers.find(sp => sp.id === gf.boss_player_id);
          const gfLLMPersona: PlayerPersona = {
            name: gf.street_name ?? 'Girlfriend',
            drug: (gf.drug_focus ?? 'ecstasy') as any,
            homeCity: (gf.city ?? 'new_york') as any,
            strategy: gfPersona?.strategyHint ?? 'steady',
            backstory: gfPersona?.paragraph ?? '',
            decisionStyle: `Girlfriend of ${bossSp?.persona.name ?? 'boss'}. Strategy: ${gfPersona?.strategyHint ?? 'steady'}.`,
          };
          simPlayers.push({
            id: gf.id,
            persona: gfLLMPersona,
            nextActionAt: getVirtualNow() + 2 * 3_600_000,
            cooldownReason: 'resumed',
            isAIDealer: true,
            isCompanion: false,
            isGirlfriend: true,
            bossPlayerId: gf.boss_player_id,
            tracker: {
              totalBuys: 0, totalSells: 0, totalRevenue: 0, totalSpent: 0,
              peakHeat: 0, peakCash: 0, timesArrested: 0, timesBailed: 0,
              citiesVisited: new Set([gf.city ?? 'new_york']),
              diedOnTick: null,
              actionCounts: {},
            },
            llmFailures: 0,
            consecutiveIdleTicks: 0,
            lastFailure: null, lastFailures: [],
            lastStatus: 'active',
            consecutiveAction: '', consecutiveCount: 0,
            actionHistory: [],
          });
          log('quiet', `  Reconstructed girlfriend "${gfLLMPersona.name}" from DB`);
        }
      } catch (err: any) { log('error', `  Girlfriend resume error: ${err.message}`); }

      // Reconstruct AI dealers not in checkpoint
      try {
        const aiDealerPlayers = await Q.getAlivePlayers();
        for (const adp of aiDealerPlayers) {
          if (!adp.is_ai_dealer) continue;
          if (!adp.is_alive) continue;
          if (simPlayers.some(sp => sp.id === adp.id)) continue;
          const aiState = await Q.getPlayerAiState(adp.id);
          const persona = aiState?.persona;
          const llmPersona: PlayerPersona = {
            name: adp.street_name ?? 'AI Dealer',
            drug: (adp.drug_focus ?? 'ecstasy') as any,
            homeCity: (adp.city ?? 'new_york') as any,
            strategy: persona?.strategyHint ?? 'steady',
            backstory: persona?.paragraph ?? '',
            decisionStyle: `AI dealer. Strategy: ${persona?.strategyHint ?? 'steady'}.`,
          };
          simPlayers.push({
            id: adp.id,
            persona: llmPersona,
            nextActionAt: getVirtualNow() + 1_800_000,
            cooldownReason: 'resumed',
            isAIDealer: true,
            isCompanion: false,
            isGirlfriend: false,
            bossPlayerId: null,
            tracker: {
              totalBuys: 0, totalSells: 0, totalRevenue: 0, totalSpent: 0,
              peakHeat: 0, peakCash: 0, timesArrested: 0, timesBailed: 0,
              citiesVisited: new Set([adp.city ?? 'new_york']),
              diedOnTick: null,
              actionCounts: {},
            },
            llmFailures: 0,
            consecutiveIdleTicks: 0,
          lastFailure: null, lastFailures: [],
            lastStatus: 'active',
            consecutiveAction: '', consecutiveCount: 0,
            actionHistory: [],
          });
          log('quiet', `  Reconstructed AI dealer "${llmPersona.name}" from DB`);
        }
      } catch (err: any) { log('error', `  AI dealer resume error: ${err.message}`); }

      // Reset agent timestamps for virtual clock on resume too — REQUIRED for agents to be eligible
      try {
        const pool = (await import('../db/mysql.js')).getPool();
        await pool.query(`UPDATE agents SET last_action_at = NULL WHERE last_action_at IS NOT NULL`);
        log('quiet', `  Reset agent timestamps for virtual clock`);
      } catch (err: any) {
        log('error', `  CRITICAL: Failed to reset agent timestamps on resume: ${err.message}`);
      }
    }
  }

  if (!config.resume) {
    // Fresh start — clean up stale sim players from previous runs
    try {
      const pool = (await import('../db/mysql.js')).getPool();
      const tables = [
        'player_inventory', 'drug_connections', 'player_spot_discovery',
        'player_assets', 'crew_members', 'prison_cases', 'travel',
        'transaction_log', 'street_intel', 'spot_sales_log',
        'player_city_heat', 'player_memories', 'agent_memories',
        'player_skills', 'connection_offers', 'subordinate_orders',
        'production_jobs', 'stashed_inventory', 'shipping',
        'bounties', 'witnesses', 'hotel_stays',
        'player_conflicts', 'cartel_tributes', 'informants',
        'federal_task_forces', 'financial_heat', 'player_org_attention',
        'crew_events', 'girlfriend_events', 'player_debts',
        'spot_reputation', 'player_org_trade_patterns', 'crew_spot_assignments',
      ];
      for (const tbl of tables) {
        try {
          await pool.query(`DELETE FROM ${tbl} WHERE player_id IN (SELECT id FROM players WHERE username LIKE 'sim_%')`);
        } catch { /* table may not exist */ }
      }
      const [result] = await pool.query(`DELETE FROM players WHERE username LIKE 'sim_%'`) as any;
      if (result.affectedRows > 0) log('quiet', `  Cleaned up ${result.affectedRows} stale sim players`);

      // Clean up AI dealer data from previous runs
      for (const tbl of tables) {
        try {
          await pool.query(`DELETE FROM ${tbl} WHERE player_id IN (SELECT id FROM players WHERE username LIKE 'ai_%')`);
        } catch { /* table may not exist */ }
      }
      const [aiResult] = await pool.query(`DELETE FROM players WHERE username LIKE 'ai_%'`) as any;
      if (aiResult.affectedRows > 0) log('quiet', `  Cleaned up ${aiResult.affectedRows} stale AI dealers`);

      // Clean up companion player data from previous runs
      for (const tbl of tables) {
        try {
          await pool.query(`DELETE FROM ${tbl} WHERE player_id IN (SELECT id FROM players WHERE username LIKE 'comp_%')`);
        } catch { /* table may not exist */ }
      }
      const [compResult] = await pool.query(`DELETE FROM players WHERE username LIKE 'comp_%'`) as any;
      if (compResult.affectedRows > 0) log('quiet', `  Cleaned up ${compResult.affectedRows} stale companions`);

      // Clear AI dealer slots and lineage tables
      await pool.query(`DELETE FROM ai_dealer_slots`);
      await pool.query(`DELETE FROM ai_lineage`);

      // Clear stale world events, faction connections, phone messages from previous runs
      await pool.query(`DELETE FROM event_queue`);
      await pool.query(`DELETE FROM faction_connections WHERE player_id IN (SELECT id FROM players WHERE username LIKE 'sim_%' OR username LIKE 'ai_%' OR username LIKE 'comp_%')`);
      await pool.query(`DELETE FROM phone_messages WHERE from_id IN (SELECT id FROM players WHERE username LIKE 'sim_%' OR username LIKE 'ai_%' OR username LIKE 'comp_%') OR to_id IN (SELECT id FROM players WHERE username LIKE 'sim_%' OR username LIKE 'ai_%' OR username LIKE 'comp_%')`).catch(() => {});
    } catch (err: any) { log('error', `  Cleanup error: ${err.message}`); }

    // Reset all agent last_action_at to NULL — on sim restart, agents may have
    // stale last_action_at from a previous run, which makes the scheduler think
    // they "just acted" and skips them. Clearing ensures all agents are eligible.
    // Also activate all cops and reset stale case state from previous runs.
    try {
      const pool = (await import('../db/mysql.js')).getPool();

      // Reset all agent timestamps so they're eligible immediately in sim
      const [agentReset] = await pool.query(
        `UPDATE agents SET last_action_at = NULL WHERE last_action_at IS NOT NULL`
      ) as any;
      if (agentReset.affectedRows > 0) log('quiet', `  Reset ${agentReset.affectedRows} agent timestamps for virtual clock`);

      // Activate cops and reset stale case state
      const [copReset] = await pool.query(
        `UPDATE agents SET status = 'active', agent_state = JSON_SET(
           JSON_REMOVE(COALESCE(agent_state, '{}'), '$.active_case_target'),
           '$.case_strength', 0,
           '$.warrant_active', false
         ) WHERE agent_type = 'cop'`
      ) as any;
      if (copReset.affectedRows > 0) log('quiet', `  Activated ${copReset.affectedRows} cops (reset case state)`);
    } catch (err: any) {
      log('error', `  Failed to reset agents: ${err.message}`);
    }

    // Patch clock to game start
    patchClock(GAME_START_MS);
    const runId = getRealNow(); // use real wall-clock for unique usernames

    // Create players via Persona Engine — traits → drug → city → backstory
    const playerCount = Math.min(config.playerCount, SIM_PLAYER_NAMES.length);
    const cityUsageCounts = new Map<string, number>();
    log('quiet', '');
    log('quiet', 'SPAWNING PLAYERS via Persona Engine:');
    log('quiet', '────────────────────────────────────────────');

    // Pre-roll traits and cities synchronously (fast, no I/O)
    const spawnPlans: Array<{ i: number; name: string; traits: ReturnType<typeof rollTraits>; drug: string; city: City; strategy: string; ambitions: string[]; paragraph: string; personaProfile: PersonaProfile; fallbackParams: ReturnType<typeof traitsToFallbackParams> }> = [];
    for (let i = 0; i < playerCount; i++) {
      const name = SIM_PLAYER_NAMES[i];
      const traits = rollTraits();
      const drug = pickDrug(traits);
      const city = pickCityForTraits(traits, drug, cityUsageCounts) as City;
      cityUsageCounts.set(city, (cityUsageCounts.get(city) ?? 0) + 1);
      const strategy = traitsToStrategyHint(traits);
      const ambitions = rankAmbitions(traits);
      const paragraph = generatePersonaParagraph(traits, ambitions, name, drug, city);
      const personaProfile: PersonaProfile = { traits, rankedAmbitions: ambitions, paragraph, strategyHint: strategy };
      const fallbackParams = traitsToFallbackParams(traits);

      log('quiet', `  ${(i + 1).toString().padStart(2)}. ${name} — ${CITY_CONFIG[city]?.label ?? city} / ${drug} / ${strategy}`);
      log('quiet', `      Traits: brave=${traits.bravery} hot=${traits.hotHeadedness} fear=${traits.fearFactor} ambition=${traits.ambitionLevel} travel=${traits.loveForTravel} paranoia=${traits.paranoia}`);
      log('quiet', `      Ambitions: ${ambitions.join(', ')}`);
      logDetailed('spawn', { player: name, index: i, traits, drug, city, strategy, ambitions, backstory: paragraph, fallbackParams });

      spawnPlans.push({ i, name, traits, drug, city, strategy, ambitions, paragraph, personaProfile, fallbackParams });
    }

    // Spawn all players in parallel batches of 10
    // Build shared used-names set ONCE — passed to all parallel companion spawns
    const { buildGlobalUsedNames } = await import('../brain/ai-dealer-spawner.js');
    const sharedUsedNames = await buildGlobalUsedNames();

    const PLAYER_BATCH = 10;
    for (let batch = 0; batch < spawnPlans.length; batch += PLAYER_BATCH) {
      const batchSlice = spawnPlans.slice(batch, batch + PLAYER_BATCH);
      const results = await Promise.all(batchSlice.map(async (plan) => {
        try {
          const playerId = await Q.createPlayer({
            username: `sim_${plan.name.toLowerCase()}_${runId}_${plan.i}`,
            street_name: plan.name,
            city: plan.city,
            drug_focus: plan.drug,
            cash_dirty: STARTING.cash,
            lifestyle_tier: 'crash_pad',
          });
          await initializeNewPlayer(playerId, plan.city, plan.drug, { sharedUsedNames });
          // Ensure player has a direct drug connection in their city for their drug
          // (companion connections may be in wrong city/drug — this guarantees the buy loop works)
          const existingConn = await Q.getConnectionByPlayerDrugCity(playerId, plan.drug, plan.city);
          if (!existingConn) {
            // Find any supplier agent in the city — org_rank may be NULL
            const { getPool } = await import('../db/mysql.js');
            const [suppliers] = await getPool().query(
              "SELECT id FROM agents WHERE agent_type = 'supplier' AND city = ? LIMIT 1",
              [plan.city]
            ) as any;
            const supplierId = suppliers?.[0]?.id;
            if (supplierId) {
              await Q.createConnection({ player_id: playerId, drug_type: plan.drug as any, city: plan.city, tier: 1, reliability_score: 60, total_volume: 0, status: 'active', agent_id: supplierId });
              log('quiet', `      + Direct ${plan.drug} connection in ${plan.city}`);
            }
          }
          await Q.setPlayerAiState(playerId, {
            persona: plan.personaProfile,
            notebook: [],
            fallbackParams: plan.fallbackParams,
            lastPlanAt: null,
          });
          const llmPersona = convertPersonaToPlayerLLMPersona(plan.personaProfile, plan.name, plan.drug, plan.city);
          return { playerId, llmPersona, plan };
        } catch (err: any) {
          log('quiet', `  FAILED to spawn "${plan.name}": ${err.message}`);
          return null;
        }
      }));
      for (const r of results) {
        if (!r) continue;
        simPlayers.push({
          id: r.playerId,
          persona: r.llmPersona as PlayerPersona,
          nextActionAt: getVirtualNow(),
          cooldownReason: 'ready',
          isAIDealer: false,
          isCompanion: false,
          isGirlfriend: false,
          bossPlayerId: null,
          tracker: {
            totalBuys: 0, totalSells: 0, totalRevenue: 0, totalSpent: 0,
            peakHeat: 0, peakCash: STARTING.cash, timesArrested: 0, timesBailed: 0,
            citiesVisited: new Set([r.plan.city]),
            diedOnTick: null,
            actionCounts: {},
          },
          llmFailures: 0,
          consecutiveIdleTicks: 0,
          lastFailure: null, lastFailures: [],
          lastStatus: 'active',
          consecutiveAction: '', consecutiveCount: 0,
          actionHistory: [],
        });
      }
    }

    log('quiet', '────────────────────────────────────────────');
    log('quiet', `  ${simPlayers.length}/${playerCount} players spawned successfully`);
    log('quiet', '');

    if (simPlayers.length === 0) {
      restoreClock();
      closeEventStream();
      simLogger.close();
      throw new Error('No players could be registered.');
    }

    // Initialize AI dealer slots and spawn initial dealers
    try {
      const dealerCount = config.aiDealerCount;
      await initializeAIDealerSlots(dealerCount);
      log('quiet', `  Initialized ${dealerCount} AI dealer slots`);

      // Spawn AI dealers in parallel batches of 10 for speed
      const BATCH_SIZE = 10;
      for (let batch = 0; batch < dealerCount; batch += BATCH_SIZE) {
        const batchEnd = Math.min(batch + BATCH_SIZE, dealerCount);
        const promises = [];
        for (let i = batch; i < batchEnd; i++) {
          promises.push(
            spawnAIDealer(i)
              .then(async ({ playerId, persona, city, drug }) => {
                const spawnedPlayer = await Q.getPlayer(playerId);
                const dealerName = spawnedPlayer?.street_name ?? spawnedPlayer?.username ?? 'Unknown';
                const llmPersona = convertPersonaToPlayerLLMPersona(persona, dealerName, drug, city);
                log('quiet', `  Spawned AI dealer #${i}: "${llmPersona.name}" in ${city} (${drug}, ${persona.strategyHint})`);
                return { i, playerId, llmPersona, city, drug, persona };
              })
              .catch((err: any) => {
                log('quiet', `  FAILED to spawn AI dealer #${i}: ${err.message}`);
                return null;
              })
          );
        }
        const results = await Promise.all(promises);
        for (const r of results) {
          if (!r) continue;
          simPlayers.push({
            id: r.playerId,
            persona: r.llmPersona as PlayerPersona,
            nextActionAt: alignToBatchWindow(getVirtualNow() + Math.random() * 4 * 3_600_000 / SIM_SPEED),
            cooldownReason: 'spawning',
            isAIDealer: true,
            isCompanion: false,
            isGirlfriend: false,
            bossPlayerId: null,
            tracker: {
              totalBuys: 0, totalSells: 0, totalRevenue: 0, totalSpent: 0,
              peakHeat: 0, peakCash: 0, timesArrested: 0, timesBailed: 0,
              citiesVisited: new Set([r.city]),
              diedOnTick: null,
              actionCounts: {},
            },
            llmFailures: 0,
            consecutiveIdleTicks: 0,
            lastFailure: null, lastFailures: [],
            lastStatus: 'active',
            consecutiveAction: '', consecutiveCount: 0,
            actionHistory: [],
          });
        }
      }
    } catch (err: any) {
      log('quiet', `  AI dealer init failed (will run without): ${err.message}`);
    }

    // Spawn companion players for each human sim player
    // Companions created by initializeNewPlayer should already exist in DB.
    // Register them as SimPlayers so they enter the tick loop.
    try {
      const companionPlayers = await Q.getCompanionsByRole();
      for (const comp of companionPlayers) {
        if (!comp.is_alive || !comp.boss_player_id) continue;
        const bossSp = simPlayers.find(sp => sp.id === comp.boss_player_id);
        if (!bossSp) continue;

        const compAiState = await Q.getPlayerAiState(comp.id);
        const compPersona = compAiState?.persona;
        const compLLMPersona: PlayerPersona = {
          name: comp.street_name ?? 'Companion',
          drug: (comp.drug_focus ?? bossSp.persona.drug) as any,
          homeCity: (comp.city ?? bossSp.persona.homeCity) as any,
          strategy: compPersona?.strategyHint ?? 'steady',
          backstory: compPersona?.paragraph ?? '',
          decisionStyle: `Companion of ${bossSp.persona.name}. Strategy: ${compPersona?.strategyHint ?? 'steady'}.`,
        };

        simPlayers.push({
          id: comp.id,
          persona: compLLMPersona,
          nextActionAt: alignToBatchWindow(getVirtualNow() + 2 * 3_600_000 / SIM_SPEED), // staggered 2h after game start, aligned
          cooldownReason: 'spawning',
          isAIDealer: true,   // uses same pipeline
          isCompanion: true,
          isGirlfriend: false,
          bossPlayerId: comp.boss_player_id,
          tracker: {
            totalBuys: 0, totalSells: 0, totalRevenue: 0, totalSpent: 0,
            peakHeat: 0, peakCash: 0, timesArrested: 0, timesBailed: 0,
            citiesVisited: new Set([comp.city ?? bossSp.persona.homeCity]),
            diedOnTick: null,
            actionCounts: {},
          },
          llmFailures: 0,
          consecutiveIdleTicks: 0,
          lastFailure: null, lastFailures: [],
          lastStatus: 'active',
          consecutiveAction: '', consecutiveCount: 0,
          actionHistory: [],
        });
        log('quiet', `  Spawned companion "${compLLMPersona.name}" for ${bossSp.persona.name} in ${comp.city}`);
      }
    } catch (err: any) {
      log('quiet', `  Companion spawn failed: ${err.message}`);
    }
  }

  // ── Validate all simPlayers exist in DB ──────────────
  // Prevents the player_not_found idle loop — remove any SimPlayer whose DB row is missing
  {
    const toRemove: number[] = [];
    for (let i = 0; i < simPlayers.length; i++) {
      const sp = simPlayers[i];
      const exists = await Q.getPlayer(sp.id);
      if (!exists) {
        log('quiet', `  REMOVING "${sp.persona.name}" — not found in DB (id: ${sp.id})`);
        toRemove.push(i);
      }
    }
    // Remove in reverse order to preserve indices
    for (let i = toRemove.length - 1; i >= 0; i--) {
      simPlayers.splice(toRemove[i], 1);
    }
    if (toRemove.length > 0) {
      log('quiet', `  Removed ${toRemove.length} ghost players. ${simPlayers.length} active.`);
    }
  }

  log('quiet', '');
  log('quiet', 'Starting simulation loop...');
  log('quiet', '');

  // ── Graceful Shutdown ──────────────────────────────────

  const onInterrupt = () => {
    // Save checkpoint IMMEDIATELY on interrupt — must be sync to complete before exit
    try {
      const currentDay = Math.ceil(tick / TICKS_PER_DAY) || 1;
      const cpData = buildCheckpoint(tick, currentDay, config.days, simPlayers, metrics, config);
      saveCheckpointSync(config.checkpointPath, cpData);
      log('quiet', `\n  Ctrl+C — checkpoint saved at tick ${tick} (day ${currentDay})`);
    } catch (err: any) {
      log('error', `\n  Ctrl+C — FAILED to save checkpoint: ${err.message}`);
    }
    interrupted = true;
  };
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onInterrupt);

  // ── LLM Failure Monitor ───────────────────────────────
  // Track consecutive LLM failures. If too many pile up, abort immediately.
  let consecutivePlayerLLMFailures = 0;
  let consecutiveAgentLLMErrors = 0;
  const LLM_FAILURE_ABORT_THRESHOLD = 10; // Abort after 10 consecutive failures

  // ── Main Tick Loop ─────────────────────────────────────

  while (tick < totalTicks && !interrupted) {
    tick++;
    advanceTick();
    metrics.ticksProcessed = tick;

    const virtualNow = getVirtualNow();
    const currentDay = Math.ceil(tick / TICKS_PER_DAY);

    // Debug: log every 120 ticks (~1 game hour) to track progress
    if (tick % 120 === 0) {
      const alive = simPlayers.filter(sp => sp.tracker.diedOnTick === null);
      const ready = alive.filter(sp => sp.nextActionAt <= virtualNow);
      const nextActs = alive.map(sp => sp.nextActionAt - virtualNow).sort((a, b) => a - b);
      log('quiet', `  [tick ${tick}] Day ${currentDay} ${formatVirtualTime()} | ready: ${ready.length}/${alive.length} | next action in: ${nextActs[0] ? Math.round(nextActs[0] / 60000) + 'min' : 'N/A'}`);
    }

    // Debug: first 5 ticks — trace every step
    if (tick <= 5) {
      log('quiet', `  [DBG tick ${tick}] pre-slowtick | virtualNow=${virtualNow} | isSlow=${tick % 60 === 0}`);
    }

    // 1. Run world simulation — onSlowTick designed for 30-min intervals (48/day),
    //    NOT every 30-second tick. Gate to every N ticks to match intended frequency.
    //    At speed 1x: every 60 ticks (48/day). At speed 50x: every 300 ticks (~10/day).
    //    This controls: heat decay, economy updates, lifecycle events, cop case building,
    //    arrest triggers, death triggers, and agent AI decisions.
    const SLOW_TICK_INTERVAL = Math.min(600, Math.max(60, 60 * Math.ceil(SIM_SPEED / 5))); // scale with speed
    if (tick % SLOW_TICK_INTERVAL === 0) {
      try {
        const tickResult = await onSlowTick(virtualNow);
        metrics.totalEvents += tickResult.eventsProcessed;
        metrics.totalAgentActions += tickResult.agentsProcessed;

        // Capture interaction engine cumulative stats
        try {
          const iSnap = getInteractionStats();
          metrics.interactionEnqueued = iSnap.totalEnqueued;
          metrics.interactionProcessed = iSnap.totalProcessed;
          metrics.interactionFailed = iSnap.totalFailed;
          metrics.interactionLLMCalls = iSnap.llmCalls;
          metrics.interactionLLMFailures = iSnap.llmFailures;
        } catch { /* interaction engine may not be loaded */ }

        // Capture propagation stats
        try {
          const pSnap = getPropagationStats();
          metrics.infoCreated = pSnap.totalInfoCreated;
          metrics.infoPropagated = pSnap.totalPropagated;
          metrics.infoSurfaced = pSnap.totalSurfaced;
          metrics.infoExpired = pSnap.totalExpired;
        } catch { /* propagation engine may not be loaded */ }

        // Capture respawn stats
        try {
          const rSnap = getRespawnStats();
          metrics.agentsReplaced = rSnap.totalReplaced;
          metrics.agentsPromoted = rSnap.totalPromoted;
        } catch { /* respawn system may not be loaded */ }

        // Monitor agent LLM health — abort if ALL agent LLM calls are failing
        const agentStats = getAgentLLMStats();
        if (agentStats.failures > 0 && agentStats.successes === 0 && agentStats.failures >= 20) {
          log('quiet', `\n  ABORT: Agent LLM has ${agentStats.failures} failures and 0 successes. Engine cannot reach vLLM.`);
          log('quiet', `  Fix: Check src/index.ts inference.baseUrl matches your vLLM port.`);
          interrupted = true;
        }

        // Track consecutive agent LLM errors for warning at 50+
        if (agentStats.failures > 0 && agentStats.successes === 0) {
          consecutiveAgentLLMErrors++;
          if (consecutiveAgentLLMErrors >= 50) {
            log('quiet', `  WARNING: ${consecutiveAgentLLMErrors} consecutive slow-ticks with agent LLM failures (0 successes). Agent AI may be degraded.`);
          }
        } else if (agentStats.successes > 0) {
          consecutiveAgentLLMErrors = 0;
        }
        // ── Poll world events after tick processing ──────
        try {
          const completedEvents = await Q.getRecentlyCompletedEvents(200);
          for (const evt of completedEvents) {
            if (loggedEventIds.has(evt.id)) continue;
            loggedEventIds.add(evt.id);

            const payload = parseEventPayload(evt);
            const outcome = parseEventOutcome(evt);
            const evtData = {
              eventId: evt.id,
              ...payload,
              ...outcome,
              energy: evt.energy,
              priority: evt.priority,
              targetAgent: evt.target_agent_id,
              targetPlayer: evt.target_player_id,
              source: evt.source_event_id,
            };

            logEvent(tick, { type: `world.${evt.event_type}`, ...evtData });
            logDetailed(`world.${evt.event_type}`, { ...evtData, tick, day: currentDay });

            // Update per-type counters in metrics
            metrics.worldEvents[evt.event_type] = (metrics.worldEvents[evt.event_type] || 0) + 1;
            const metricField = EVENT_METRIC_MAP[evt.event_type];
            if (metricField && metricField in metrics) {
              (metrics as any)[metricField]++;
            }

            // Track convictions/acquittals from trial outcomes
            if (evt.event_type === 'prison.trial') {
              if (outcome.outcome === 'convicted') metrics.totalConvictions++;
              else if (outcome.outcome === 'acquitted') metrics.totalAcquittals++;
            }

            // Console log major events
            if (MAJOR_EVENT_TYPES.has(evt.event_type)) {
              log('events', `  [D${currentDay}] WORLD: ${evt.event_type} — ${JSON.stringify(payload).slice(0, 120)}`);
            } else if (COP_CASE_EVENTS.has(evt.event_type) && (payload.caseStrength ?? 0) > 70) {
              log('events', `  [D${currentDay}] COP CASE: strength ${payload.caseStrength} on ${payload.target ?? 'unknown'}`);
            }
          }
        } catch (err: any) {
          log('error', `  Tick ${tick} event poll error: ${err.message}`);
        }

      } catch (err: any) {
        log('error', `  Tick ${tick} world sim error: ${err.message}\n${err.stack}`);
      }

      // ── Girlfriend AI decisions (every slow tick) ──
      log('quiet', `  [DBG tick ${tick}] pre-gf-ai`);
      try {
        const gfResult = await processAllGirlfriendDecisions(tick);
        log('quiet', `  [DBG tick ${tick}] post-gf-ai processed=${gfResult.processed}`);
        if (gfResult.processed > 0) {
          log('events', `  [GF-AI] ${gfResult.processed} girlfriend(s) acted: ${gfResult.actions.map(a => `${a.gfName}→${a.action}`).join(', ')}`);
        }
      } catch (err: any) {
        log('error', `  Tick ${tick} girlfriend AI error: ${err.message}`);
      }
    }

    log('quiet', `  [DBG tick ${tick}] post-slowtick-block | entering readyPlayers`);

    // 2. Collect players ready to act (nextActionAt <= now)
    const readyPlayers = simPlayers.filter(sp =>
      sp.tracker.diedOnTick === null &&
      sp.nextActionAt <= virtualNow,
    );

    if (tick <= 5) {
      log('quiet', `  [DBG tick ${tick}] readyPlayers: ${readyPlayers.length} | virtualNow: ${virtualNow}`);
    }

    // 3. Check for status changes (arrests, deaths) — only on slow ticks.
    //    Arrests/deaths are triggered by onSlowTick processing, so checking
    //    every 30-second tick wastes DB queries during the ~59 non-slow ticks.
    if (tick % SLOW_TICK_INTERVAL === 0) {
      log('quiet', `  [DBG tick ${tick}] pre-status-check (${simPlayers.length} players)`);
      // Batch-fetch all player states in ONE query instead of N sequential reads
      const allPlayerStates = await Promise.all(
        simPlayers.map(sp => Q.getPlayer(sp.id).catch(() => null))
      );
      log('quiet', `  [DBG tick ${tick}] post-status-fetch`);
      for (let _si = 0; _si < simPlayers.length; _si++) {
        const sp = simPlayers[_si];
        try {
          const player = allPlayerStates[_si];
          if (!player) {
            // Transient DB failure resilience — require 2 consecutive nulls
            if (sp.tracker.diedOnTick !== null) continue; // already dead
            sp._dbMissCount = (sp._dbMissCount ?? 0) + 1;
            if (sp._dbMissCount >= 3) {
              sp.tracker.diedOnTick = tick;
              log('quiet', `[D${currentDay}] REMOVED: "${sp.persona.name}" — DB row missing (${sp._dbMissCount} checks)`);
            }
            continue;
          }
          sp._dbMissCount = 0; // reset on successful query

          // Self-healing: if tracker says dead but DB says alive, fix it
          if (sp.tracker.diedOnTick !== null && player.is_alive) {
            log('events', `[D${currentDay}] HEAL: "${sp.persona.name}" was incorrectly marked dead (tick ${sp.tracker.diedOnTick}), resetting`);
            sp.tracker.diedOnTick = null;
            if (metrics.deaths > 0) metrics.deaths--;
          }

          if (sp.tracker.diedOnTick !== null) continue;

          // Death check
          if (!player.is_alive && sp.tracker.diedOnTick === null) {
            sp.tracker.diedOnTick = tick;
            metrics.deaths++;
            const deathLabel = sp.isCompanion ? 'COMPANION EXIT' : 'DEATH';
            log('quiet', `[D${currentDay}] ${deathLabel}: "${sp.persona.name}" ${sp.isCompanion ? 'left the game' : 'died'}! (heat:${player.heat.toFixed(0)}, city:${player.city}, cash:$${(player.cash_dirty + player.cash_clean).toFixed(0)})`);
            logEvent(tick, { type: sp.isCompanion ? 'companion_exit' : 'death', player: sp.persona.name, heat: player.heat });
            logDetailed('death', {
              player: sp.persona.name, heat: player.heat, city: player.city,
              cashDirty: player.cash_dirty, cashClean: player.cash_clean,
              deathCause: player.death_cause, day: currentDay, tick,
              isCompanion: sp.isCompanion,
              totalBuys: sp.tracker.totalBuys, totalSells: sp.tracker.totalSells,
              totalRevenue: sp.tracker.totalRevenue, totalSpent: sp.tracker.totalSpent,
            });

            // If boss died, cascade to companions — mark dead in sim AND DB
            if (!sp.isCompanion) {
              for (const compSp of simPlayers) {
                if (compSp.bossPlayerId === sp.id && compSp.tracker.diedOnTick === null) {
                  compSp.tracker.diedOnTick = tick;
                  metrics.deaths++;
                  log('quiet', `[D${currentDay}] COMPANION EXIT: "${compSp.persona.name}" left after ${sp.persona.name}'s death`);
                  logEvent(tick, { type: 'companion_exit', player: compSp.persona.name, reason: 'boss_death' });
                  logDetailed('death', {
                    player: compSp.persona.name, reason: 'boss_death', bossName: sp.persona.name,
                    day: currentDay, tick, isCompanion: true,
                  });

                  // === DB CASCADE: actually kill the companion in the database ===
                  try {
                    // Mark companion dead in DB
                    await Q.updatePlayer(compSp.id, {
                      is_alive: false,
                      status: 'dead',
                      companion_status: null,
                    } as any);

                    // Cancel any active production jobs
                    const { query: rawQ } = await import('../db/mysql.js');
                    await rawQ(
                      `UPDATE production_jobs SET status = 'cancelled' WHERE player_id = ? AND status = 'active'`,
                      [compSp.id],
                    );

                    // Cancel active travel
                    await rawQ(
                      `UPDATE travel SET status = 'cancelled' WHERE player_id = ? AND status = 'active'`,
                      [compSp.id],
                    );

                    // Send farewell SMS to boss (even though dead, for log continuity)
                    try {
                      await Q.sendMessage(compSp.id, 'player', sp.id, 'player',
                        `Boss is gone. I'm out. This is over.`);
                    } catch {}

                    // Release companion's crew back to pool
                    const companionCrew = await Q.getCrew(compSp.id);
                    for (const cm of companionCrew) {
                      try {
                        await Q.removeCrewMember(cm.id);
                      } catch {}
                    }

                    log('verbose', `  DB cascade: companion ${compSp.persona.name} killed, jobs cancelled, crew released`);
                  } catch (err: any) {
                    log('error', `  DB cascade failed for companion ${compSp.persona.name}: ${err.message}`);
                  }
                }
              }

              // Also handle boss's own crew succession (death-tick handles this,
              // but ensure companion_player_id is cleared on boss)
              try {
                await Q.updatePlayer(sp.id, { companion_player_id: null } as any);
              } catch {}
            }
            continue;
          }

          // Arrest check
          if (player.status === 'in_jail' && sp.lastStatus !== 'in_jail') {
            sp.tracker.timesArrested++;
            metrics.arrests++;
            sp.cooldownReason = 'in_jail';
            log('quiet', `[D${currentDay}] ARREST: "${sp.persona.name}" arrested! (heat:${player.heat.toFixed(0)}, city:${player.city}, cash:$${(player.cash_dirty + player.cash_clean).toFixed(0)})`);
            logEvent(tick, { type: 'arrest', player: sp.persona.name, heat: player.heat });
            logDetailed('arrest', {
              player: sp.persona.name, heat: player.heat, city: player.city,
              cashDirty: player.cash_dirty, cashClean: player.cash_clean,
              day: currentDay, tick,
            });
          }
          sp.lastStatus = player.status;

          // Track peaks
          if (player.heat > sp.tracker.peakHeat) sp.tracker.peakHeat = player.heat;
          const totalCash = player.cash_dirty + player.cash_clean;
          if (totalCash > sp.tracker.peakCash) sp.tracker.peakCash = totalCash;

          // Track city
          if (player.city) sp.tracker.citiesVisited.add(player.city);
        } catch (err: any) { log('error', `  Status check error (${sp.persona.name}): ${err.message}`); }
      }
    }

    // 3b. Periodic detailed snapshot (every 10 slow ticks ≈ 5 game hours)
    if (tick % (SLOW_TICK_INTERVAL * 10) === 0 && tick > 0) {
      try {
        const playerSnapshots: Record<string, any> = {};
        for (const sp of simPlayers) {
          if (sp.tracker.diedOnTick !== null) continue;
          const p = await Q.getPlayer(sp.id);
          if (p) {
            const inv = await Q.getInventory(sp.id);
            const invQty = inv.reduce((s, i) => s + i.quantity, 0);
            playerSnapshots[sp.persona.name] = {
              city: p.city, heat: +p.heat.toFixed(1),
              dirty: Math.round(p.cash_dirty), clean: Math.round(p.cash_clean),
              stash: invQty, status: p.status, drug: p.drug_focus,
              buys: sp.tracker.totalBuys, sells: sp.tracker.totalSells,
              idles: sp.consecutiveIdleTicks,
            };
          }
        }
        logDetailed('snapshot', { tick, day: currentDay, players: playerSnapshots });
      } catch { /* snapshot is non-critical */ }
    }

    // 4. Batch ALL player LLM decisions — everyone gets LLM, no exceptions
    if (readyPlayers.length > 0) {
      let decisions: LLMDecisionResult[];

      if (config.enableLLM) {
        // Pre-route girlfriends to their dedicated AI engine
        // Companions now go through LLM (nudge+planning architecture)
        const preRoutedDecisions = new Map<number, LLMDecisionResult>();
        for (let i = 0; i < readyPlayers.length; i++) {
          const sp = readyPlayers[i];
          try {
            if (sp.isGirlfriend && sp.bossPlayerId) {
              const player = await Q.getPlayer(sp.id);
              if (player && player.is_alive) {
                const [inventory, connections, spots] = await Promise.all([
                  Q.getInventory(sp.id), Q.getConnections(sp.id),
                  player.city ? Q.getDiscoveredSpots(sp.id, player.city) : Promise.resolve([]),
                ]);
                const gfBossCtx = await buildGirlfriendBossContext(sp.bossPlayerId);
                const action = await makeGirlfriendDecision(player, inventory, connections, spots, gfBossCtx);
                preRoutedDecisions.set(i, { action, fromLLM: false, latencyMs: 0, tokensGenerated: 0 });
              }
            }
          } catch { /* fall through to LLM */ }
        }

        // Only send non-pre-routed, non-traveling players to LLM batch
        const llmIndices: number[] = [];
        const llmRequests: Array<{ playerId: string; persona: any; tickNumber: number; lastFailure: any }> = [];
        for (let i = 0; i < readyPlayers.length; i++) {
          if (preRoutedDecisions.has(i)) continue;

          // Pre-route players who can't meaningfully act — skip the LLM call entirely
          const sp = readyPlayers[i];
          try {
            const pState = await Q.getPlayer(sp.id);
            if (pState) {
              const locType = (pState as any).current_location_type;
              const role = (pState as any).player_role;
              const totalCash = pState.cash_dirty + pState.cash_clean;

              // Traveling — can't act
              if (locType === 'traveling') {
                preRoutedDecisions.set(i, { action: { type: 'idle', details: { reason: 'traveling' } }, fromLLM: false, latencyMs: 0, tokensGenerated: 0 });
                continue;
              }

              // Offline — not playing
              if (locType === 'offline') {
                preRoutedDecisions.set(i, { action: { type: 'idle', details: { reason: 'offline' } }, fromLLM: false, latencyMs: 0, tokensGenerated: 0 });
                continue;
              }

              // Broke companions now hustle, eat at soup kitchen, and go rogue —
              // let the companion decision engine handle them instead of short-circuiting.
              // (Previously this skipped to idle, starving companions to death.)
            }

            // Also check travel table directly (location type may not be updated yet)
            const { query: rawQ } = await import('../db/mysql.js');
            const travelRows = await rawQ<any>(
              "SELECT id FROM travel WHERE player_id = ? AND status = 'in_transit' LIMIT 1",
              [sp.id]
            );
            if (travelRows.length > 0) {
              preRoutedDecisions.set(i, { action: { type: 'idle', details: { reason: 'traveling' } }, fromLLM: false, latencyMs: 0, tokensGenerated: 0 });
              continue;
            }
          } catch { /* on error, let them through to LLM */ }

          llmIndices.push(i);
          llmRequests.push({
            playerId: sp.id,
            persona: sp.persona,
            tickNumber: tick,
            lastFailure: sp.lastFailure,
          });
        }

        try {
          const fs = await import('fs');
          fs.appendFileSync('./sim-output/agent-debug.log', `[harness] batchLLMDecisions START: ${llmRequests.length} players (${preRoutedDecisions.size} pre-routed) at tick ${tick}\n`);
        } catch {}
        let llmDecisions: LLMDecisionResult[];
        try {
          llmDecisions = llmRequests.length > 0 ? await batchLLMDecisions(llmRequests) : [];
        } catch (batchErr: any) {
          console.error(`[harness] batchLLMDecisions CRASHED: ${batchErr.message}`);
          try {
            const fs = await import('fs');
            fs.appendFileSync('./sim-output/agent-debug.log', `[harness] batchLLMDecisions CRASHED: ${batchErr.message}\n${batchErr.stack}\n`);
          } catch {}
          // Fall back to all idle for LLM players
          llmDecisions = llmIndices.map(() => ({
            action: { type: 'idle' as const, details: { reason: 'batch_crash' } },
            fromLLM: false,
            latencyMs: 0,
            tokensGenerated: 0,
            error: `batch_crash: ${batchErr.message}`,
          }));
        }

        // Merge pre-routed + LLM decisions back into full array
        decisions = new Array(readyPlayers.length);
        for (const [idx, d] of preRoutedDecisions) {
          decisions[idx] = d;
        }
        for (let j = 0; j < llmIndices.length; j++) {
          decisions[llmIndices[j]] = llmDecisions[j] ?? {
            action: { type: 'idle' as const, details: { reason: 'missing_result' } },
            fromLLM: false, latencyMs: 0, tokensGenerated: 0,
          };
        }

        try {
          const fs = await import('fs');
          fs.appendFileSync('./sim-output/agent-debug.log', `[harness] batchLLMDecisions DONE: ${llmDecisions.length} LLM + ${preRoutedDecisions.size} pre-routed\n`);
        } catch {}

        // Log LLM batch results for diagnostics
        const llmCount = decisions.filter(d => d.fromLLM).length;
        const errCount = decisions.filter(d => d.error).length;
        if (llmCount > 0 || errCount > 0 || tick % 60 === 0) {
          log('events', `  [LLM BATCH] ${llmRequests.length} LLM + ${preRoutedDecisions.size} pre-routed → ${llmCount} LLM, ${errCount} errors, ${decisions.length - llmCount - errCount} fallback`);
          if (errCount > 0) {
            const firstErr = decisions.find(d => d.error);
            log('events', `    First error: ${firstErr?.error?.slice(0, 200)}`);
          }
        }

        // Track LLM metrics — don't count player_not_found as LLM failures
        let batchFailures = 0;
        for (const d of decisions) {
          metrics.totalLLMCalls++;
          metrics.totalLLMLatencyMs += d.latencyMs;
          metrics.totalTokensGenerated += d.tokensGenerated;
          if (d.error) {
            // player_not_found is a data issue, not an LLM issue — don't count toward abort
            const isLLMError = !d.error.startsWith('player_not_found');
            if (isLLMError) { metrics.llmFailures++; batchFailures++; }
          }
        }
        if (readyPlayers.length > metrics.peakConcurrency) {
          metrics.peakConcurrency = readyPlayers.length;
        }

        // LLM failure monitoring — abort if ALL calls in a batch fail repeatedly
        if (batchFailures === decisions.length && decisions.length > 0) {
          consecutivePlayerLLMFailures++;
          if (consecutivePlayerLLMFailures >= LLM_FAILURE_ABORT_THRESHOLD) {
            log('quiet', `\n  ABORT: ${LLM_FAILURE_ABORT_THRESHOLD} consecutive LLM batches ALL failed. vLLM is down.`);
            log('quiet', `  Last error: ${decisions[0]?.error ?? 'unknown'}`);
            interrupted = true;
          }
        } else {
          consecutivePlayerLLMFailures = 0;
        }
      } else {
        // Rule-based fallback when LLM is disabled
        decisions = [];
        for (const sp of readyPlayers) {
          try {
            const player = await Q.getPlayer(sp.id);
            if (!player || !player.is_alive) {
              decisions.push({ action: { type: 'idle', details: { reason: 'dead', _markDead: !player } }, fromLLM: false, latencyMs: 0, tokensGenerated: 0 });
              continue;
            }
            const inventory = await Q.getInventory(sp.id);
            const connections = await Q.getOrgConnections(sp.id);
            const spots = player.city ? await Q.getDiscoveredSpots(sp.id, player.city) : [];

            // Route companions to companion AI for proper cash recirculation
            // Girlfriends use girlfriend AI
            if (sp.isCompanion && sp.bossPlayerId) {
              const bossCtx = await buildBossContext(sp.bossPlayerId);
              const action = await makeCompanionDecision(player, inventory, connections, spots, bossCtx);
              decisions.push({ action, fromLLM: false, latencyMs: 0, tokensGenerated: 0 });
            } else if (sp.isGirlfriend && sp.bossPlayerId) {
              const bossCtx = await buildGirlfriendBossContext(sp.bossPlayerId);
              const action = await makeGirlfriendDecision(player, inventory, connections, spots, bossCtx);
              decisions.push({ action, fromLLM: false, latencyMs: 0, tokensGenerated: 0 });
            } else {
              let aiState: any = undefined;
              try { aiState = await Q.getPlayerAiState(sp.id); } catch { /* ignore */ }
              // Fetch active case info for bail decisions
              let activeCaseBailAmount: number | undefined;
              let activeCaseBailType: string | undefined;
              let activeCaseBailPosted: boolean | undefined;
              if (player.status === 'in_jail') {
                try {
                  const ac = await Q.getActiveCase(sp.id);
                  if (ac) {
                    activeCaseBailAmount = ac.bail_amount ?? undefined;
                    activeCaseBailType = (ac as any).bail_type ?? undefined;
                    activeCaseBailPosted = !!ac.bail_posted;
                  }
                } catch { /* ignore */ }
              }
              // Fetch crew and city heats for context
              let crew: any[] = [];
              let cityHeats: Record<string, number> = {};
              try { crew = await Q.getCrew(sp.id); } catch { /* ignore */ }
              try {
                const heats = await Q.getAllCityHeats(sp.id);
                for (const h of heats) cityHeats[h.city] = h.heat;
              } catch { /* ignore */ }
              // Fetch robbery count for protection decisions
              let robberyCount = 0;
              try {
                const robberies = await Q.getRecentEventsByType(sp.id, 'robbery.street', 336);
                robberyCount = robberies.length;
              } catch { /* ignore */ }
              const action = makePlayerDecision({
                player, inventory, connections, spots, tickNumber: tick,
                strategy: (sp.persona.strategy as any) ?? 'cautious',
                aiState,
                activeCaseBailAmount, activeCaseBailType, activeCaseBailPosted,
                crew, hasCrew: crew.length > 0, cityHeats, robberyCount,
              });
              decisions.push({ action, fromLLM: false, latencyMs: 0, tokensGenerated: 0 });
            }
          } catch {
            decisions.push({ action: { type: 'idle', details: { reason: 'error' } }, fromLLM: false, latencyMs: 0, tokensGenerated: 0 });
          }
        }
      }

      // 5. Anti-idle override: companions stuck idle 5+ times get a useful action
      for (let i = 0; i < readyPlayers.length; i++) {
        const sp = readyPlayers[i];
        const decision = decisions[i];
        if (decision.action.type === 'idle' && sp.consecutiveIdleTicks >= 5) {
          // Skip anti-idle for traveling players — idle is correct while in transit
          if (decision.action.details?.reason === 'traveling') continue;
          try {
            const player = await Q.getPlayer(sp.id);
            if (player && player.is_alive && player.status === 'active') {
              // Double-check not traveling (travel may not be reflected in idle reason)
              const travel = await Q.getActiveTravel(sp.id);
              if (travel) continue;
              const inventory = await Q.getInventory(sp.id);
              const connections = await Q.getOrgConnections(sp.id);
              const spots = player.city ? await Q.getDiscoveredSpots(sp.id, player.city) : [];
              const hasStash = inventory.some(inv => inv.quantity > 0);
              const hasCash = (player.cash_dirty + player.cash_clean) > 1000;
              const hasConn = connections.length > 0;
              const hasSpots = spots.length > 0;

              if (hasStash && hasSpots) {
                // Sell what we have
                const inv = inventory.find(inv => inv.quantity > 0);
                if (inv) {
                  const spot = spots[Math.floor(Math.random() * spots.length)];
                  const qty = Math.min(inv.quantity, 15);
                  decision.action = { type: 'sell', details: { drug_type: inv.drug_type, quantity: qty, spot_id: spot.id } };
                }
                decision.fromLLM = false;
              } else if (hasCash && hasConn) {
                // Buy more drugs
                const conn = connections[Math.floor(Math.random() * connections.length)];
                const drug = conn.drug_type ?? player.drug_focus ?? 'ecstasy';
                decision.action = { type: 'buy', details: { connection_id: conn.id, quantity: (conn as any).min_order ?? 10, drug_type: drug } };
                decision.fromLLM = false;
              } else if (!hasSpots || spots.length < 2) {
                // Explore for spots
                decision.action = { type: 'explore', details: {} };
                decision.fromLLM = false;
              } else {
                // Travel to a new city for opportunities
                // BUT: companions without authority can't travel independently
                const isCompanion = (player as any).player_role === 'companion' || !!(player as any).boss_player_id;
                if (!isCompanion) {
                  const otherCities = CITIES.filter(c => c !== player.city);
                  const dest = otherCities[Math.floor(Math.random() * otherCities.length)];
                  decision.action = { type: 'travel', details: { destination: dest } };
                  decision.fromLLM = false;
                } else {
                  // Companion stuck idle — explore instead of traveling
                  decision.action = { type: 'explore', details: {} };
                  decision.fromLLM = false;
                }
              }
            }
          } catch { /* anti-idle override is best-effort */ }
        }
      }

      // 6. Execute all actions in PARALLEL — players are independent (different cities/spots)
      await Promise.allSettled(readyPlayers.map(async (sp, i) => {
        const decision = decisions[i];
        const action = decision.action;

        // player_not_found → mark dead, don't reschedule (prevents idle death spiral)
        if (action.details?._markDead) {
          sp.tracker.diedOnTick = tick;
          log('quiet', `[D${currentDay}] REMOVED: "${sp.persona.name}" — player not found in DB`);
          logEvent(tick, { type: 'removed', player: sp.persona.name, reason: 'player_not_found' });
          return;
        }

        try {
          const result = await executeRealisticAction(sp.id, action);

          // ── LLM execution logging ──
          {
            let outcome = '';
            if (result.success) {
              switch (action.type) {
                case 'buy': {
                  if ((result.spent ?? 0) <= 0) console.warn(`[buy-debug] HARNESS $0: player=${sp.persona?.name} action.type=${action.type} result.spent=${result.spent} result.action=${result.action} result.details=${JSON.stringify(result.details ?? {}).slice(0,200)}`);
                  outcome = `bought ${action.details?.quantity ?? '?'}g ${action.details?.drug_type ?? '?'} for $${result.spent}`;
                  break;
                }
                case 'sell': outcome = `sold ${action.details?.quantity ?? '?'}g ${action.details?.drug_type ?? '?'} at spot for $${result.revenue}`; break;
                case 'travel': outcome = `travel to ${action.details?.destination ?? '?'} started`; break;
                case 'bail': outcome = `posted $${result.spent} bail`; break;
                case 'explore': outcome = `discovered ${result.details?.discovered ?? result.details?.spots_found ?? 0} spots${result.details?.connection_found ? ' + new connection' : ''}`; break;
                case 'hire_crew': outcome = `hired crew member`; break;
                case 'buy_asset': outcome = `bought asset "${action.details?.asset_key ?? '?'}" for $${result.spent}`; break;
                case 'produce': outcome = `started producing ${action.details?.drug_type ?? '?'}`; break;
                case 'ship_drugs': outcome = `shipped ${action.details?.quantity ?? '?'}g ${action.details?.drug_type ?? '?'} via ${action.details?.method ?? '?'}`; break;
                case 'eat': outcome = `ate ${action.details?.meal_type ?? 'food'}`; break;
                case 'idle': outcome = `idling: ${action.details?.reason ?? 'no reason'}`; break;
                default: outcome = JSON.stringify(result.details ?? {}).slice(0, 80);
              }
            } else {
              outcome = `FAILED: ${result.details?.error ?? 'unknown'}`;
            }
            console.log(`[llm] EXECUTE player=${sp.persona.name} action=${action.type} success=${result.success} outcome="${outcome}"`);
          }

          // Track last failure for proprioception feedback (Phase D: expanded tracking)
          if (!result.success) {
            sp.lastFailure = {
              action: action.type,
              error: result.details?.error ?? 'unknown',
              details: action.type === 'buy' ? { quantity: action.details?.quantity, connection_id: action.details?.connection_id } :
                       action.type === 'sell' ? { quantity: action.details?.quantity } :
                       undefined,
            };
            sp.lastFailures.push({ action: action.type, error: result.details?.error ?? 'unknown', tick });
            if (sp.lastFailures.length > 3) sp.lastFailures.shift(); // keep last 3
          } else {
            sp.lastFailure = null;
            sp.lastFailures = []; // reset on success
          }

          // Track trajectory awareness
          try {
            const { recordSnapshot, recordAction, createTrajectory } = await import('../brain/trajectory.js');
            const aiSt = await Q.getPlayerAiState(sp.id);
            if (!aiSt.trajectory) aiSt.trajectory = createTrajectory();
            const pl = await Q.getPlayer(sp.id);
            const inv = await Q.getInventory(sp.id);
            const invQty = inv.reduce((s: any, i: any) => s + i.quantity, 0);
            recordSnapshot(aiSt.trajectory, tick, (pl?.cash_dirty ?? 0) + (pl?.cash_clean ?? 0), pl?.heat ?? 0, invQty, 0);
            recordAction(aiSt.trajectory, action.type, tick, result.success, result.revenue ?? 0, result.spent ?? 0);
            await Q.setPlayerAiState(sp.id, aiSt);
          } catch (e: any) { /* trajectory tracking non-critical */ }

          // Track action
          sp.tracker.actionCounts[action.type] = (sp.tracker.actionCounts[action.type] ?? 0) + 1;

          // Loop detection — track consecutive same-action runs
          if (action.type === sp.consecutiveAction) {
            sp.consecutiveCount++;
          } else {
            sp.consecutiveAction = action.type;
            sp.consecutiveCount = 1;
          }

          // Action history — ring buffer for 9B/2048 proprioception prompts
          // Build a compact human-readable summary of what happened
          {
            const parts: string[] = [action.type];
            if (result.success) {
              if (result.revenue > 0) parts.push(`→ $${Math.round(result.revenue)}`);
              if (result.spent > 0) parts.push(`cost $${Math.round(result.spent)}`);
              if (result.heatGenerated > 0) parts.push(`heat +${result.heatGenerated.toFixed(1)}`);
              if (result.details?.quantity) parts.push(`${result.details.quantity} units`);
              if (result.details?.drug_type) parts.push(result.details.drug_type);
              if (result.details?.destination) parts.push(`→ ${result.details.destination}`);
              if (result.details?.spot_name) parts.push(`at ${result.details.spot_name}`);
              if (result.details?.asset_name) parts.push(result.details.asset_name);
              if (result.details?.role) parts.push(`(${result.details.role})`);
            } else {
              parts.push(`FAILED: ${result.details?.error ?? 'unknown'}`);
            }
            sp.actionHistory.push({
              action: action.type,
              success: result.success,
              summary: parts.join(' '),
              tick,
            });
            // Keep only last 10 entries
            if (sp.actionHistory.length > 10) sp.actionHistory.shift();
          }

          if (action.type === 'buy' && result.success) {
            sp.tracker.totalBuys++;
            sp.tracker.totalSpent += result.spent;
          } else if (action.type === 'sell' && result.success) {
            sp.tracker.totalSells++;
            sp.tracker.totalRevenue += result.revenue;
          } else if (action.type === 'bail' && result.success) {
            sp.tracker.timesBailed++;
            sp.tracker.totalSpent += result.spent;
            logDetailed('bail', {
              player: sp.persona.name, amount: result.spent,
              day: currentDay, details: result.details,
            });
            log('events', `[D${currentDay}] BAIL: "${sp.persona.name}" posted $${result.spent.toFixed(0)} bail`);
          } else if (action.type === 'bail_boss' && result.success) {
            sp.tracker.totalSpent += result.spent;
            log('events', `[D${currentDay}] BAIL_BOSS: "${sp.persona.name}" bailed out boss for $${result.spent.toFixed(0)}`);
          } else if (action.type === 'call_for_help' && result.success) {
            log('events', `[D${currentDay}] HELP_REQUEST: "${sp.persona.name}" called for help (${result.details?.help_type ?? 'bail'})`);
          } else if (action.type === 'respond_to_help' && result.success) {
            sp.tracker.totalSpent += result.spent;
            log('events', `[D${currentDay}] HELP_RESPONSE: "${sp.persona.name}" ${result.details?.decision} — sent $${result.spent.toFixed(0)}${result.details?.bail_posted ? ' (bail posted)' : ''}`);
          }

          // Legacy plan step persistence removed — strategic notebook v2 handles state in observation generation above

          // Legacy plan step advancement removed — strategic notebook v2 uses observations, not steps

          // ── Single read-modify-write for aiState (avoids race between observation/companion/plan blocks) ──
          const aiState: Record<string, any> = await Q.getPlayerAiState(sp.id) ?? {};
          let aiStateDirty = false;

          // Phase E: Generate strategic observations from action results
          if (result && action.type !== 'idle') {
            try {
              const p = await Q.getPlayer(sp.id);
              if (p) {
                const obsCtx = {
                  action: action.type,
                  result: { success: result.success, revenue: result.revenue, spent: result.spent, heatGenerated: result.heatGenerated, details: result.details },
                  player: { city: p.city ?? undefined, heat: p.heat, cash_dirty: p.cash_dirty, addiction_level: p.addiction_level, status: p.status },
                  drug: action.details?.drug_type ?? p.drug_focus ?? undefined,
                  now: virtualNow,
                };
                const newObs = generateObservations(obsCtx);
                if (newObs.length > 0) {
                  let nb = getStrategicNotebook(aiState);
                  nb = expireStaleEntries(nb, virtualNow);
                  for (const o of newObs) {
                    nb = addObservation(nb, o);
                  }
                  setStrategicNotebook(aiState, nb);
                  aiStateDirty = true;
                }
              }
            } catch { /* observation generation is non-critical */ }
          }

          // Companion post-action hook: auto-report to boss + directive completion
          if (sp.isCompanion) {
            try {
              await handleCompanionPostAction(sp.id, action, result);
            } catch { /* ignore companion report errors */ }
            // Update currentTick so companionIntelSweep() and generateStrategicAdvice() fire
            aiState.currentTick = tick;
            aiStateDirty = true;
          }

          // Girlfriend post-action hook: auto-report to boss
          if (sp.isGirlfriend) {
            try {
              await handleGirlfriendPostAction(sp.id, action, result);
            } catch { /* ignore girlfriend report errors */ }
          }

          // ── Plan persistence: store intent, create/progress/archive plans ──
          try {
            if (result.success) {
              // Store intent + result from this decision (so next prompt knows what happened)
              {
                aiState.lastIntent = {
                  action: action.type,
                  intent: action.details?._capturedIntent ?? '',
                  path: action.details?._chosenPath,
                  tick,
                  result: {
                    success: result.success,
                    revenue: result.revenue ?? 0,
                    spent: result.spent ?? 0,
                    heatGenerated: result.heatGenerated ?? 0,
                    quantity: result.details?.quantity ?? result.details?.received ?? result.details?.ordered ?? undefined,
                    drugType: result.details?.drug_type ?? action.details?.drug_type ?? undefined,
                    spotName: result.details?.spot_name ?? undefined,
                    destination: result.details?.destination ?? undefined,
                    error: result.success ? undefined : (result.details?.error ?? result.details?.reason ?? 'failed'),
                  },
                };
                // Loop detection: store consecutive count so action filter can suppress loops
                aiState._loopAction = sp.consecutiveAction;
                aiState._loopCount = sp.consecutiveCount;
                // Churn detection: store previous action for buy→sell→buy pattern detection
                aiState._prevAction = aiState.lastIntent?.action ?? '';
                // Action history for richer proprioception (9B/2048 prompts)
                aiState._actionHistory = sp.actionHistory.map((h: any) => h.summary);
                aiStateDirty = true;
              }

              // Store new plan from branching path selection
              if (action.details?._newPlan) {
                const { archivePlan, setPlan } = await import('../nudge/plan-manager.js');
                if (aiState.activePlan) archivePlan(aiState, aiState.activePlan);
                setPlan(aiState, action.details._newPlan);
                aiStateDirty = true;
                console.log(`  [PLAN] New: "${action.details._newPlan.label}" (${action.details._newPlan.steps.length} steps)`);
              }

              // Progress existing plan if action matches next step
              if (aiState.activePlan?.status === 'active') {
                const { progressPlan } = await import('../nudge/plan-manager.js');
                const updated = progressPlan(aiState.activePlan, action.type, tick);
                aiState.activePlan = updated;
                aiStateDirty = true;
                if (updated.status === 'completed') {
                  console.log(`  [PLAN] Completed: "${updated.label}"`);
                  const { archivePlan } = await import('../nudge/plan-manager.js');
                  archivePlan(aiState, updated);
                }
              }

              // Clean up legacy activeSequence if still present
              if (aiState.activeSequence) {
                delete aiState.activeSequence;
                aiStateDirty = true;
              }
            }
          } catch { /* plan persistence is non-critical */ }

          // Single write for all aiState mutations
          if (aiStateDirty) {
            await Q.setPlayerAiState(sp.id, aiState);
          }

          // Schedule next action with cooldown — aligned to batch windows for vLLM utilization
          if (action.type === 'travel' && result.success) {
            // Travel cooldown = real travel duration (don't align — arrival is fixed)
            const arrivalStr = result.details.arrives_at;
            sp.nextActionAt = arrivalStr ? new Date(arrivalStr).getTime() : virtualNow + 12 * 3600_000;
            sp.cooldownReason = 'traveling';
          } else if (INSTANT_ACTIONS[action.type] && result.success) {
            // Instant action — micro-cooldown, no batch alignment needed
            sp.nextActionAt = virtualNow + INSTANT_ACTIONS[action.type];
            sp.cooldownReason = `instant:${action.type}`;
          } else {
            const player = await Q.getPlayer(sp.id);
            const heat = player?.heat ?? 0;
            sp.nextActionAt = alignToBatchWindow(virtualNow + getCooldownMs(action.type, heat));
            sp.cooldownReason = action.type === 'idle' ? 'idle' : action.type;
          }

          // Track consecutive idles
          if (action.type === 'idle') {
            sp.consecutiveIdleTicks++;
          } else {
            sp.consecutiveIdleTicks = 0;
          }

          // Track LLM failures on this player
          if (decision.error) {
            sp.llmFailures++;
            log('verbose', `  LLM fail (${sp.persona.name}): ${decision.error.slice(0, 150)}`);
          }

          // Log event (including idle actions for debugging)
          logEvent(tick, {
            type: action.type, player: sp.persona.name,
            ...result.details,
            revenue: result.revenue || undefined,
            spent: result.spent || undefined,
            heat: result.heatGenerated || undefined,
            fromLLM: decision.fromLLM,
          });

          // Detailed per-action log (machine-readable)
          logDetailed('action', {
            player: sp.persona.name, action: action.type,
            drug: action.details?.drug_type ?? action.details?.drugType ?? undefined,
            quantity: action.details?.quantity ?? undefined,
            spot: action.details?.spot_id ?? undefined,
            success: result.success,
            revenue: result.revenue || undefined,
            spent: result.spent || undefined,
            heatGenerated: result.heatGenerated || undefined,
            fromLLM: decision.fromLLM,
            latencyMs: decision.latencyMs,
            error: decision.error ?? undefined,
            details: result.details,
          });

          if (action.type !== 'idle') {
            // Enhanced console logging for non-idle actions
            const actionDetail = action.type === 'sell'
              ? ` ${action.details?.quantity ?? '?'}x ${action.details?.drug_type ?? '?'} → $${(result.revenue ?? 0).toFixed(0)}${result.success ? '' : ` FAILED(${result.details?.error ?? '?'})`}`
              : action.type === 'buy'
              ? ` ${action.details?.quantity ?? '?'}x ${action.details?.drug_type ?? '?'} ← $${(result.spent ?? 0).toFixed(0)}${result.success ? '' : ` FAILED(${result.details?.error ?? '?'})`}`
              : action.type === 'travel'
              ? ` → ${action.details?.destination ?? '?'}${result.success ? '' : ' FAILED'}`
              : action.type === 'explore'
              ? `${result.success ? ` found ${result.details?.discovered ?? result.details?.spots_found ?? 0} spots` : ' FAILED'}`
              : '';
            log('events', `[D${currentDay} ${formatVirtualTime().split(' ')[1]}] ${sp.persona.name}: ${action.type}${actionDetail}${decision.fromLLM ? '' : ' (rule-based)'}`);
          }
        } catch (err: any) {
          log('error', `  Action error (${sp.persona.name}): ${err.message}`);
          sp.nextActionAt = alignToBatchWindow(virtualNow + getCooldownMs('idle', 0));
          sp.cooldownReason = 'error_recovery';
        }
      }));
    }

    // 6. Agent processing — handled by onSlowTick() at 30-min intervals.
    //    No separate call needed; agents process at realistic pacing via lifecycle tick.

    if (tick <= 15 || tick % 60 === 0) {
      log('quiet', `  [DBG tick ${tick}] pre-fastforward | ready=${readyPlayers.length} | virtualNow=${virtualNow}`);
    }

    // 7. Fast-forward if nobody acts for a while.
    //    With realistic cooldowns (hours), gaps between player actions can be
    //    200-700 ticks.  We MUST still run slow ticks during the gap so that
    //    heat decay, cop case building, economy, and lifecycle events continue.
    //    Strategy: skip only to the next slow-tick boundary so onSlowTick runs
    //    on the next loop iteration.
    if (readyPlayers.length === 0 && simPlayers.every(sp => sp.tracker.diedOnTick !== null || sp.nextActionAt > virtualNow)) {
      const alivePlayers = simPlayers.filter(sp => sp.tracker.diedOnTick === null);
      if (alivePlayers.length > 0) {
        const earliestAction = Math.min(...alivePlayers.map(sp => sp.nextActionAt));
        const ticksToSkip = Math.floor((earliestAction - virtualNow) / TICK_DURATION_MS);

        if (ticksToSkip > 2) {
          // Skip forward but land ONE BEFORE the next slow-tick boundary.
          // The loop does tick++ at the top, so landing at boundary-1 means
          // tick++ puts us exactly on the boundary → onSlowTick fires.
          const ticksUntilNextSlow = SLOW_TICK_INTERVAL - (tick % SLOW_TICK_INTERVAL);
          // Land one before boundary (tick++ will put us on it)
          const skipTarget = Math.max(0, ticksUntilNextSlow - 1);
          const maxSkip = Math.min(skipTarget, ticksToSkip - 1, totalTicks - tick);
          if (maxSkip > 0) {
            advanceTicks(maxSkip);
            tick += maxSkip;
            metrics.ticksSkipped += maxSkip;
            metrics.ticksProcessed = tick;
          }
        }
      }
    }

    // 8. Progress display
    const progressInterval = totalTicks > 50000 ? TICKS_PER_DAY
      : totalTicks > 5000 ? 100
      : 10;

    if (tick % progressInterval === 0) {
      const elapsed = getRealNow() - wallStart;
      const ticksPerSec = tick / (elapsed / 1000);
      const remaining = (totalTicks - tick) / ticksPerSec;
      const etaStr = formatDuration(remaining * 1000);

      log('quiet', `--- Day ${currentDay} | Tick ${tick.toLocaleString()}/${totalTicks.toLocaleString()} (${(tick / totalTicks * 100).toFixed(1)}%) | ${ticksPerSec.toFixed(0)} ticks/s | ETA: ${etaStr} ---`);

      await Promise.all(simPlayers.map(async (sp) => {
        const p = await Q.getPlayer(sp.id);
        if (p) {
          const inv = await Q.getInventory(sp.id);
          const invQty = inv.reduce((s, i) => s + i.quantity, 0);
          // For AI dealers, append brain info (strategy/plan steps)
          let brainInfo = '';
          if (sp.isAIDealer) {
            try {
              const aiSt = await Q.getPlayerAiState(sp.id);
              if (aiSt) {
                const nb = getNotebookFromAiState(aiSt);
                const active = nb.filter((e: any) => e.status === 'active');
                const totalSteps = active.reduce((s: number, e: any) => s + (e.steps?.length ?? 0), 0);
                const curStep = active.reduce((s: number, e: any) => s + (e.currentStep ?? 0), 0);
                brainInfo = ` | plan: ${curStep}/${totalSteps} steps`;
              }
            } catch { /* ignore */ }
          }
          log('events',
            `  ${sp.persona.name} [${sp.persona.strategy}]: ${p.city ?? '?'} | heat:${p.heat.toFixed(0)} | $${p.cash_dirty.toFixed(0)} | stash:${invQty} | ${sp.cooldownReason} | buys:${sp.tracker.totalBuys} sells:${sp.tracker.totalSells} arrests:${sp.tracker.timesArrested}${brainInfo}`,
          );
        }
      }));
    }

    // 9. Live status file (every 120 ticks ≈ 1 game hour)
    if (tick % 120 === 0) {
      await writeLiveStatus(config.outputDir, tick, totalTicks, currentDay, config.days, simPlayers, metrics, wallStart);
    }

    // 10. Daily checkpoint + AI dealer respawn + snapshot
    if (tick % TICKS_PER_DAY === 0) {
      // Clear event dedup set at day boundary to prevent memory growth
      loggedEventIds = new Set<string>();

      // Daily AI dealer respawn check
      try {
        const respawned = await checkAndRespawnDealers(virtualNow);
        if (respawned > 0) {
          log('quiet', `  Respawned ${respawned} AI dealers`);
          // Re-register respawned dealers as SimPlayers
          const slots = await Q.getAIDealerSlots();
          for (const slot of slots) {
            if (!slot.player_id) continue;
            const exists = simPlayers.some(sp => sp.id === slot.player_id);
            if (!exists) {
              const player = await Q.getPlayer(slot.player_id);
              if (player && player.is_alive) {
                const aiState = await Q.getPlayerAiState(slot.player_id);
                const persona = aiState?.persona;
                if (persona) {
                  const llmPersona = convertPersonaToPlayerLLMPersona(
                    persona, player.street_name ?? 'Unknown', player.drug_focus ?? 'ecstasy', player.city ?? 'new_york',
                  );
                  simPlayers.push({
                    id: slot.player_id,
                    persona: llmPersona as PlayerPersona,
                    nextActionAt: alignToBatchWindow(virtualNow + Math.random() * 2 * 3_600_000 / SIM_SPEED),
                    cooldownReason: 'respawned',
                    isAIDealer: true,
                    isCompanion: false,
                    isGirlfriend: false,
                    bossPlayerId: null,
                    tracker: {
                      totalBuys: 0, totalSells: 0, totalRevenue: 0, totalSpent: 0,
                      peakHeat: 0, peakCash: 0, timesArrested: 0, timesBailed: 0,
                      citiesVisited: new Set([player.city ?? 'new_york']),
                      diedOnTick: null,
                      actionCounts: {},
                    },
                    llmFailures: 0,
                    consecutiveIdleTicks: 0,
          lastFailure: null, lastFailures: [],
                    lastStatus: 'active',
                    consecutiveAction: '', consecutiveCount: 0,
                    actionHistory: [],
                  });
                  // Track dynasty vs fresh spawn
                  const isDynasty = !!(aiState.dynastyId && aiState.generation && aiState.generation > 1);
                  if (isDynasty) {
                    metrics.dynastySpawns = (metrics.dynastySpawns ?? 0) + 1;
                    log('quiet', `  [D${currentDay}] DYNASTY: ${llmPersona.name} spawned (gen ${aiState.generation}) in ${player.city}`);
                  } else {
                    metrics.freshSpawns = (metrics.freshSpawns ?? 0) + 1;
                    log('quiet', `  [D${currentDay}] FRESH SPAWN: ${llmPersona.name} (${persona.strategyHint}) in ${player.city}`);
                  }
                }
              }
            }
          }
        }
      } catch (err: any) {
        log('quiet', `  AI dealer respawn check failed: ${err.message}`);
      }

      // Daily strategic review — AI dealers reflect via lightweight LLM call (Phase E)
      if (config.enableLLM) {
        let reviewCalls = 0;
        let reviewSuccesses = 0;
        const aiDealers = simPlayers.filter(sp => sp.isAIDealer && sp.tracker.diedOnTick === null);

        for (const sp of aiDealers) {
          try {
            const aiState = await Q.getPlayerAiState(sp.id);
            if (!aiState) continue;

            // Only review once per game day (check lastReviewAt)
            const lastReviewAt = aiState.lastReviewAt ?? 0;
            if (virtualNow - lastReviewAt < 20 * 3_600_000) continue; // min 20 game hours between reviews

            const player = await Q.getPlayer(sp.id);
            if (!player || !player.is_alive) continue;

            const inv = await Q.getInventory(sp.id);
            const totalInv = inv.reduce((s, i) => s + i.quantity, 0);

            // Collect recent action types for context
            const recentActions = Object.entries(sp.tracker.actionCounts)
              .sort((a, b) => b[1] - a[1])
              .slice(0, 5)
              .map(([action, count]) => `${action}(${count})`);

            const prompt = buildStrategicReviewPrompt(
              { paragraph: aiState.persona?.paragraph ?? '', strategyHint: aiState.persona?.strategyHint ?? 'steady', rankedAmbitions: aiState.persona?.rankedAmbitions },
              { city: player.city, cash: player.cash_dirty + player.cash_clean, heat: player.heat, inventory: totalInv, drugFocus: player.drug_focus ?? 'ecstasy', recentActions },
            );

            reviewCalls++;
            metrics.planningCallsTotal = (metrics.planningCallsTotal ?? 0) + 1;

            const { chatCompletion: reviewChat } = await import('../services/llm-client.js');
            const reviewResult = await reviewChat({
              messages: [
                { role: 'system', content: prompt.system },
                { role: 'user', content: prompt.user },
              ],
              max_tokens: 100,
              temperature: 0.7,
            }, 15_000);

            if (reviewResult.error) continue;

            const parsed = parseStrategicReview(reviewResult.content, virtualNow, player.city, player.drug_focus ?? undefined);
            if (parsed.observations.length > 0 || parsed.intent) {
              let nb = getStrategicNotebook(aiState);
              nb = expireStaleEntries(nb, virtualNow);
              for (const o of parsed.observations) {
                nb = addObservation(nb, o);
              }
              if (parsed.intent) {
                nb = addIntent(nb, parsed.intent);
              }
              const updatedState = setStrategicNotebook(aiState, nb);
              updatedState.lastReviewAt = virtualNow;
              await Q.setPlayerAiState(sp.id, updatedState);
              reviewSuccesses++;
              metrics.planningCallsSuccess = (metrics.planningCallsSuccess ?? 0) + 1;
            }
          } catch { /* ignore individual review errors */ }
        }

        if (reviewCalls > 0) {
          log('quiet', `  [D${currentDay}] STRATEGIC REVIEW: ${aiDealers.length} AI dealers, ${reviewCalls} reviewed, ${reviewSuccesses} generated insights`);
        }
      }

      // Social phone messages — AI dealers send messages to human players daily
      try {
        const msgCount = await generateSocialPhoneMessages();
        if (msgCount > 0) log('events', `  [D${currentDay}] SOCIAL: ${msgCount} phone messages sent`);
      } catch { /* social system is non-critical */ }

      const cpData = buildCheckpoint(tick, currentDay, config.days, simPlayers, metrics, config);
      await saveCheckpoint(config.checkpointPath, cpData);

      // ── Detailed daily log (machine-readable) ──────────
      const dailyData: Record<string, any> = { day: currentDay, tick, players: {} };
      await Promise.all(simPlayers.map(async (sp) => {
        try {
          const p = await Q.getPlayer(sp.id);
          if (p) {
            const inv = await Q.getInventory(sp.id);
            const invQty = inv.reduce((s, i) => s + i.quantity, 0);
            dailyData.players[sp.persona.name] = {
              city: p.city, heat: +p.heat.toFixed(1),
              dirty: Math.round(p.cash_dirty), clean: Math.round(p.cash_clean),
              stash: invQty, status: p.status, alive: p.is_alive,
              drug: p.drug_focus, strategy: sp.persona.strategy,
              buys: sp.tracker.totalBuys, sells: sp.tracker.totalSells,
              revenue: Math.round(sp.tracker.totalRevenue),
              spent: Math.round(sp.tracker.totalSpent),
              profit: Math.round(sp.tracker.totalRevenue - sp.tracker.totalSpent),
              arrests: sp.tracker.timesArrested, bails: sp.tracker.timesBailed,
              cities: [...sp.tracker.citiesVisited],
              idleStreak: sp.consecutiveIdleTicks,
              actions: sp.tracker.actionCounts,
              isCompanion: sp.isCompanion,
              isAI: sp.isAIDealer,
            };
          }
        } catch { /* individual player log errors are non-critical */ }
      }));
      // Add world-state summaries to daily log
      try {
        const copCases = await Q.getActiveCopCases();
        dailyData.copCases = copCases;
      } catch { /* non-critical */ }
      try {
        const statusCounts = await Q.getPlayerStatusCounts();
        dailyData.playerStatusCounts = statusCounts;
      } catch { /* non-critical */ }
      try {
        const pendingTrials = await Q.getPendingTrialCount();
        dailyData.pendingTrials = pendingTrials;
      } catch { /* non-critical */ }
      try {
        const dayStart = new Date(getVirtualDate().getTime() - 24 * 60 * 60 * 1000);
        const eventCounts = await Q.getWorldEventCountsSince(dayStart);
        dailyData.worldEventCounts = eventCounts;
      } catch { /* non-critical */ }
      dailyData.metricsSnapshot = {
        worldEvents: { ...metrics.worldEvents },
        // Interaction + Propagation
        interactionEnqueued: metrics.interactionEnqueued,
        interactionProcessed: metrics.interactionProcessed,
        interactionFailed: metrics.interactionFailed,
        interactionLLMCalls: metrics.interactionLLMCalls,
        infoCreated: metrics.infoCreated,
        infoPropagated: metrics.infoPropagated,
        infoSurfaced: metrics.infoSurfaced,
        agentsReplaced: metrics.agentsReplaced,
        agentsPromoted: metrics.agentsPromoted,
        totalInteractionDeals: metrics.totalInteractionDeals,
        totalTurfWars: metrics.totalTurfWars,
        totalBetrayals: metrics.totalBetrayals,
        totalCrewGhosted: metrics.totalCrewGhosted,
        totalCrewRefused: metrics.totalCrewRefused,
        totalFalseIntel: metrics.totalFalseIntel,
        totalTrials: metrics.totalTrials,
        totalConvictions: metrics.totalConvictions,
        totalAcquittals: metrics.totalAcquittals,
        totalProbations: metrics.totalProbations,
        totalPrisonReleases: metrics.totalPrisonReleases,
        totalAssetSeizures: metrics.totalAssetSeizures,
        totalCopCasesBuilt: metrics.totalCopCasesBuilt,
        totalHitsOrdered: metrics.totalHitsOrdered,
        totalHitsResolved: metrics.totalHitsResolved,
        totalCrewFlips: metrics.totalCrewFlips,
        totalSnitchInfoSold: metrics.totalSnitchInfoSold,
        totalShipmentsIntercepted: metrics.totalShipmentsIntercepted,
        totalConnectionsCut: metrics.totalConnectionsCut,
      };

      logDetailed('daily', dailyData);

      // ── Console daily summary ──────────────────────────
      log('quiet', '');
      log('quiet', `═══ END OF DAY ${currentDay} ══════════════════════════════════════`);
      await Promise.all(simPlayers.map(async (sp) => {
        const p = await Q.getPlayer(sp.id);
        if (p) {
          const inv = await Q.getInventory(sp.id);
          const invQty = inv.reduce((s, i) => s + i.quantity, 0);
          const profit = sp.tracker.totalRevenue - sp.tracker.totalSpent;
          const profitStr = profit >= 0 ? `+$${profit.toFixed(0)}` : `-$${Math.abs(profit).toFixed(0)}`;
          const tag = sp.isCompanion ? ' [COMP]' : sp.isAIDealer ? ' [AI]' : '';
          log('quiet', `  ${sp.persona.name}${tag}: ${p.city} | heat:${p.heat.toFixed(0)} | $${(p.cash_dirty + p.cash_clean).toFixed(0)} | stash:${invQty} | ${profitStr} | ${p.status}${sp.tracker.diedOnTick ? ' DEAD' : ''}`);
        }
      }));

      // Summary counts
      const alive = simPlayers.filter(sp => sp.tracker.diedOnTick === null);
      const companions = simPlayers.filter(sp => sp.isCompanion && sp.tracker.diedOnTick === null);
      const companionIdle = companions.filter(sp => sp.consecutiveIdleTicks >= 3);
      const idleRate = companions.length > 0 ? ((companionIdle.length / companions.length) * 100).toFixed(0) : '0';
      log('quiet', `  Deaths: ${metrics.deaths} | Arrests: ${metrics.arrests} | Alive: ${alive.length} | LLM calls: ${metrics.totalLLMCalls}`);
      log('quiet', `  Companions: ${companions.length} alive, ${idleRate}% idle | Plan steps: ${metrics.planStepsExecuted ?? 0}`);

      // World event summary
      const weTotal = Object.values(metrics.worldEvents).reduce((s, n) => s + n, 0);
      const weTypes = Object.keys(metrics.worldEvents).length;
      log('quiet', `  World events: ${weTotal} total (${weTypes} types) | Trials: ${metrics.totalTrials} | Cases built: ${metrics.totalCopCasesBuilt} | Hits: ${metrics.totalHitsResolved}`);

      // Interaction + Propagation daily summary
      try {
        const iDaily = getInteractionStats();
        const pDaily = getPropagationStats();
        if (iDaily.totalProcessed > 0 || pDaily.totalInfoCreated > 0) {
          log('quiet', `  INTERACTIONS: ${iDaily.totalProcessed} processed (${iDaily.llmCalls} LLM, ${iDaily.totalFailed} failed) | Queue: ${iDaily.queueSize}`);
          log('quiet', `  INFO PROPAGATION: ${pDaily.totalInfoCreated} created, ${pDaily.totalSurfaced} surfaced, ${pDaily.activeInfoObjects} active`);
        }
      } catch { /* engines may not be loaded */ }

      // Social system stats
      try {
        const social = await getSocialStats();
        if (social.totalRelationships > 0) {
          const statusStr = Object.entries(social.statusCounts).map(([k, v]) => `${k}:${v}`).join(' ');
          log('quiet', `  SOCIAL: ${social.totalRelationships} relationships | avg trust: ${social.avgTrust} | ${statusStr}`);
        }
      } catch { /* social tables may not exist yet */ }

      // Drug distribution among alive players
      const drugCounts: Record<string, number> = {};
      const cityCounts: Record<string, number> = {};
      for (const sp of alive) {
        const d = sp.persona.drug as string;
        drugCounts[d] = (drugCounts[d] ?? 0) + 1;
        const c = sp.persona.homeCity as string;
        cityCounts[c] = (cityCounts[c] ?? 0) + 1;
      }
      log('quiet', `  DRUGS: ${Object.entries(drugCounts).map(([k, v]) => `${k}:${v}`).join(' ')}`);

      // Brain system stats (every 5 days)
      if (currentDay % 5 === 0) {
        const aiDealersAlive = simPlayers.filter(sp => sp.isAIDealer && sp.tracker.diedOnTick === null);
        const stratDist: Record<string, number> = {};
        for (const sp of aiDealersAlive) {
          const strat = sp.persona.strategy ?? 'unknown';
          stratDist[strat] = (stratDist[strat] ?? 0) + 1;
        }
        metrics.strategyDistribution = stratDist;
        const stratStr = Object.entries(stratDist).map(([k, v]) => `${k}:${v}`).join(' ');
        log('quiet', `  BRAIN: plans=${metrics.planningCallsTotal ?? 0} (ok:${metrics.planningCallsSuccess ?? 0}) | steps executed:${metrics.planStepsExecuted ?? 0} | dynasty:${metrics.dynastySpawns ?? 0} fresh:${metrics.freshSpawns ?? 0}`);
        log('quiet', `  STRATEGIES: ${stratStr}`);
      }
      // Narrative agent stats (every day)
      try {
        const nStats = await getNarrativeAgentStats();
        if (nStats && nStats.callCount > 0) {
          const typeParts = Object.entries(nStats.byType).map(([t, c]: [string, any]) => `${t}:${c.ok}`);
          const waste = (nStats.totalDoNothing ?? 0) + (nStats.totalEchoedIntent ?? 0);
          log('quiet', `  NARRATIVE: ${typeParts.join(' ')} | ok:${nStats.totalOk} fail:${nStats.totalFail} waste:${waste} avg:${nStats.avgLatencyMs}ms tok:${(nStats.totalInputTokens ?? 0) + (nStats.totalOutputTokens ?? 0)}`);
        }
      } catch { /* non-critical */ }
      log('quiet', '═══════════════════════════════════════════════════════');
      log('quiet', '');
    }

    // ── Checkpoint every 60 ticks — protects against crashes/kills ──
    if (tick % 60 === 0 && tick % TICKS_PER_DAY !== 0) { // skip if daily save already handled it
      try {
        const cpData = buildCheckpoint(tick, currentDay, config.days, simPlayers, metrics, config);
        await saveCheckpoint(config.checkpointPath, cpData);
      } catch { /* non-critical — daily save is the primary */ }
    }
  }

  // ── Cleanup ────────────────────────────────────────────

  process.removeListener('SIGINT', onInterrupt);
  process.removeListener('SIGTERM', onInterrupt);

  // Final checkpoint
  const finalDay = Math.ceil(tick / TICKS_PER_DAY);
  const cpData = buildCheckpoint(tick, finalDay, config.days, simPlayers, metrics, config);
  await saveCheckpoint(config.checkpointPath, cpData);

  // Write final reports
  await writeFinalReports(config.outputDir, simPlayers, metrics, tick, wallStart);

  // Print summary
  printFinalSummary(log, simPlayers, metrics, tick, wallStart);

  closeEventStream();
  closeDetailedLog();
  simLogger.close();
  restoreClock();

  try {
    await engine.stop();
  } catch { /* ignore */ }
}

// ── Checkpoint Builder ───────────────────────────────────

function buildCheckpoint(
  tick: number,
  day: number,
  totalDays: number,
  players: SimPlayer[],
  metrics: SimMetrics,
  config: RealisticSimConfig,
): CheckpointData {
  return {
    version: 1,
    savedAt: new Date(getRealNow()).toISOString(),
    gameTimeMs: getVirtualNow(),
    tickNumber: tick,
    day,
    totalDays,
    playerStates: players.map(sp => ({
      id: sp.id,
      persona: {
        name: sp.persona.name,
        drug: sp.persona.drug,
        homeCity: sp.persona.homeCity,
        strategy: sp.persona.strategy,
        backstory: sp.persona.backstory,
        decisionStyle: sp.persona.decisionStyle,
      },
      isAIDealer: sp.isAIDealer,
      nextActionAt: sp.nextActionAt,
      cooldownReason: sp.cooldownReason,
      tracker: {
        ...sp.tracker,
        citiesVisited: [...sp.tracker.citiesVisited],
      },
      llmFailures: sp.llmFailures,
      consecutiveIdleTicks: sp.consecutiveIdleTicks,
    })),
    metrics,
    config: {
      days: config.days,
      playerCount: config.playerCount,
      enableLLM: config.enableLLM,
      agentsPerTick: config.agentsPerTick,
    },
  };
}

// ── Final Reports ────────────────────────────────────────

async function writeFinalReports(
  outputDir: string,
  players: SimPlayer[],
  metrics: SimMetrics,
  tick: number,
  wallStart: number,
): Promise<void> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  // Player summary CSV
  const csvPath = path.join(outputDir, `realistic-${timestamp}-players.csv`);
  const headers = ['name', 'drug', 'strategy', 'home', 'buys', 'sells', 'revenue', 'spent', 'profit', 'peak_heat', 'peak_cash', 'arrests', 'bails', 'cities', 'died_on_tick', 'llm_failures'];
  const rows = [headers.join(',')];
  for (const sp of players) {
    const t = sp.tracker;
    rows.push([
      sp.persona.name, sp.persona.drug, sp.persona.strategy, sp.persona.homeCity,
      t.totalBuys, t.totalSells, t.totalRevenue.toFixed(0), t.totalSpent.toFixed(0),
      (t.totalRevenue - t.totalSpent).toFixed(0),
      t.peakHeat.toFixed(1), t.peakCash.toFixed(0),
      t.timesArrested, t.timesBailed,
      [...t.citiesVisited].join(';'),
      t.diedOnTick ?? 'alive',
      sp.llmFailures,
    ].join(','));
  }
  fs.writeFileSync(csvPath, rows.join('\n'));

  // LLM metrics CSV
  const llmPath = path.join(outputDir, `realistic-${timestamp}-llm.csv`);
  const llmLines = [
    'metric,value',
    `total_calls,${metrics.totalLLMCalls}`,
    `total_latency_ms,${metrics.totalLLMLatencyMs.toFixed(0)}`,
    `avg_latency_ms,${metrics.totalLLMCalls > 0 ? (metrics.totalLLMLatencyMs / metrics.totalLLMCalls).toFixed(0) : 0}`,
    `failures,${metrics.llmFailures}`,
    `failure_rate,${metrics.totalLLMCalls > 0 ? ((metrics.llmFailures / metrics.totalLLMCalls) * 100).toFixed(2) : 0}%`,
    `peak_concurrency,${metrics.peakConcurrency}`,
    `tokens_generated,${metrics.totalTokensGenerated}`,
    `ticks_processed,${metrics.ticksProcessed}`,
    `ticks_skipped,${metrics.ticksSkipped}`,
    `interaction_llm_calls,${metrics.interactionLLMCalls ?? 0}`,
    `interaction_llm_failures,${metrics.interactionLLMFailures ?? 0}`,
    `interaction_processed,${metrics.interactionProcessed ?? 0}`,
    `interaction_failed,${metrics.interactionFailed ?? 0}`,
    `info_created,${metrics.infoCreated ?? 0}`,
    `info_surfaced,${metrics.infoSurfaced ?? 0}`,
  ];
  fs.writeFileSync(llmPath, llmLines.join('\n'));

  // JSON report
  const jsonPath = path.join(outputDir, `realistic-${timestamp}.json`);
  let interactionFinal = {};
  let propagationFinal = {};
  try { interactionFinal = getInteractionStats(); } catch {}
  try { propagationFinal = getPropagationStats(); } catch {}
  const report = {
    tick,
    gameDays: Math.ceil(tick / TICKS_PER_DAY),
    durationMs: getRealNow() - wallStart,
    metrics,
    interactionStats: interactionFinal,
    propagationStats: propagationFinal,
    players: players.map(sp => ({
      name: sp.persona.name,
      drug: sp.persona.drug,
      strategy: sp.persona.strategy,
      home: sp.persona.homeCity,
      ...sp.tracker,
      citiesVisited: [...sp.tracker.citiesVisited],
      llmFailures: sp.llmFailures,
    })),
  };
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
}

// ── Final Summary ────────────────────────────────────────

function printFinalSummary(
  log: ReturnType<typeof makeLogger>,
  players: SimPlayer[],
  metrics: SimMetrics,
  tick: number,
  wallStart: number,
): void {
  const durationMs = getRealNow() - wallStart;
  const gameDays = Math.ceil(tick / TICKS_PER_DAY);

  log('quiet', '');
  log('quiet', '═══════════════════════════════════════════════════════');
  log('quiet', ' REALISTIC SIMULATION COMPLETE');
  log('quiet', `  Game Days: ${gameDays}`);
  log('quiet', `  Ticks: ${tick.toLocaleString()} (${metrics.ticksSkipped.toLocaleString()} fast-forwarded)`);
  log('quiet', `  Wall-clock: ${formatDuration(durationMs)}`);
  log('quiet', `  LLM Calls: ${metrics.totalLLMCalls} (${metrics.llmFailures} failures)`);
  log('quiet', `  Avg LLM Latency: ${metrics.totalLLMCalls > 0 ? (metrics.totalLLMLatencyMs / metrics.totalLLMCalls).toFixed(0) : 0}ms`);
  log('quiet', `  Deaths: ${metrics.deaths} | Arrests: ${metrics.arrests}`);
  try {
    const iFinal = getInteractionStats();
    const pFinal = getPropagationStats();
    log('quiet', `  Agent Interactions: ${iFinal.totalProcessed} (${iFinal.llmCalls} LLM calls, ${iFinal.totalFailed} failed)`);
    log('quiet', `  Info Propagation: ${pFinal.totalInfoCreated} created, ${pFinal.totalSurfaced} surfaced to players`);
  } catch { /* engines may not be loaded */ }
  if ((metrics.agentsReplaced ?? 0) > 0) {
    log('quiet', `  Respawns: ${metrics.agentsReplaced} replaced, ${metrics.agentsPromoted ?? 0} promoted`);
  }
  log('quiet', '');

  for (const sp of players) {
    const t = sp.tracker;
    const profit = t.totalRevenue - t.totalSpent;
    const profitStr = profit >= 0 ? `+$${profit.toFixed(0)}` : `-$${Math.abs(profit).toFixed(0)}`;
    log('quiet', `  ${sp.persona.name} (${sp.persona.drug}, ${sp.persona.strategy}, home: ${sp.persona.homeCity}):`);
    log('quiet', `    Trading: ${t.totalBuys} buys, ${t.totalSells} sells, ${profitStr} profit`);
    log('quiet', `    Peak: heat ${t.peakHeat.toFixed(0)} | cash $${t.peakCash.toFixed(0)}`);
    log('quiet', `    Arrests: ${t.timesArrested} | Cities: ${[...t.citiesVisited].join(', ')}`);
    if (t.diedOnTick) log('quiet', `    DIED on tick ${t.diedOnTick} (day ${Math.ceil(t.diedOnTick / TICKS_PER_DAY)})`);
    const actionSummary = Object.entries(t.actionCounts)
      .sort(([, a], [, b]) => b - a)
      .map(([k, v]) => `${k}:${v}`)
      .join(' ');
    log('quiet', `    Actions: ${actionSummary}`);
  }

  log('quiet', '═══════════════════════════════════════════════════════');
}

// ── Utilities ────────────────────────────────────────────

type MsgLevel = 'quiet' | 'events' | 'verbose' | 'full' | 'error';

function makeLogger(level: RealisticSimConfig['logLevel']) {
  const levels: Record<string, number> = { quiet: 0, error: 0, event: 1, events: 1, verbose: 2, full: 3 };
  const threshold = levels[level] ?? 1;

  return (msgLevel: MsgLevel, msg: string) => {
    if (msgLevel === 'error' || (levels[msgLevel] ?? 1) <= threshold) {
      console.log(msg);
    }
  };
}

function formatDuration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)}m`;
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

// ── CLI Arg Parser ───────────────────────────────────────

export function parseRealisticArgs(argv: string[]): RealisticSimConfig {
  const config: RealisticSimConfig = {
    days: 90,
    playerCount: 18,
    aiDealerCount: AI_DEALER_DEFAULTS.slotCount,
    logLevel: 'events',
    outputDir: './sim-output',
    enableLLM: true,
    resume: false,
    checkpointPath: './sim-output/checkpoint.json',
    agentsPerTick: 60,
    speedMultiplier: 1,
  };

  for (const arg of argv) {
    if (arg.startsWith('--days=')) config.days = parseInt(arg.split('=')[1], 10);
    else if (arg.startsWith('--players=')) config.playerCount = parseInt(arg.split('=')[1], 10);
    else if (arg.startsWith('--log=')) config.logLevel = arg.split('=')[1] as RealisticSimConfig['logLevel'];
    else if (arg.startsWith('--output=')) config.outputDir = arg.split('=')[1];
    else if (arg === '--no-llm') config.enableLLM = false;
    else if (arg === '--resume') config.resume = true;
    else if (arg.startsWith('--checkpoint=')) config.checkpointPath = arg.split('=')[1];
    else if (arg.startsWith('--agents-per-tick=')) config.agentsPerTick = parseInt(arg.split('=')[1], 10);
    else if (arg.startsWith('--dealers=')) config.aiDealerCount = parseInt(arg.split('=')[1], 10);
    else if (arg.startsWith('--speed=')) config.speedMultiplier = parseInt(arg.split('=')[1], 10);
  }

  return config;
}

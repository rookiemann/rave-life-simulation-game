/**
 * Checkpoint System — save/resume simulation state.
 *
 * Game state (players, agents, inventory, market) lives in MySQL.
 * This checkpoint only stores simulation-specific metadata:
 *   - Virtual clock position
 *   - Per-player scheduling (nextActionAt, cooldownReason, trackers, persona)
 *   - LLM / simulation metrics
 *   - Config snapshot
 *
 * Auto-saves at daily boundaries (every 2,880 ticks) and on SIGINT/SIGTERM.
 */

import * as fs from 'fs';
import * as path from 'path';

// ── Types ────────────────────────────────────────────────

export interface PlayerCheckpointState {
  id: string;
  persona: {
    name: string;
    drug: string;
    homeCity: string;
    strategy: string;
    backstory: string;
    decisionStyle?: string;
  };
  isAIDealer?: boolean;
  nextActionAt: number;         // virtual ms — when this player acts next
  cooldownReason: string;       // what they're doing (selling, traveling, idle, etc.)
  tracker: {
    totalBuys: number;
    totalSells: number;
    totalRevenue: number;
    totalSpent: number;
    peakHeat: number;
    peakCash: number;
    timesArrested: number;
    timesBailed: number;
    citiesVisited: string[];
    diedOnTick: number | null;
    actionCounts: Record<string, number>;
  };
  llmFailures: number;
  consecutiveIdleTicks: number;
}

export interface SimMetrics {
  totalLLMCalls: number;
  totalLLMLatencyMs: number;
  llmFailures: number;
  ticksProcessed: number;
  ticksSkipped: number;
  totalAgentActions: number;
  totalEvents: number;
  deaths: number;
  arrests: number;
  peakConcurrency: number;
  totalTokensGenerated: number;
  // Brain system metrics
  planningCallsTotal?: number;
  planningCallsSuccess?: number;
  planStepsExecuted?: number;
  dynastySpawns?: number;
  freshSpawns?: number;
  strategyDistribution?: Record<string, number>;
  // Interaction Engine metrics (Phase 3+4)
  interactionEnqueued?: number;
  interactionProcessed?: number;
  interactionFailed?: number;
  interactionLLMCalls?: number;
  interactionLLMFailures?: number;
  // Info Propagation metrics (Phase 5)
  infoCreated?: number;
  infoPropagated?: number;
  infoSurfaced?: number;
  infoExpired?: number;
  // Respawn System metrics (Phase 6)
  agentsReplaced?: number;
  agentsPromoted?: number;
  // Interaction event counters (Phase 3+4)
  totalInteractionDeals?: number;
  totalTurfWars?: number;
  totalBetrayals?: number;
  totalCrewGhosted?: number;
  totalCrewRefused?: number;
  totalFalseIntel?: number;
  // World event counters (full-spectrum logging)
  worldEvents: Record<string, number>;
  totalTrials: number;
  totalConvictions: number;
  totalAcquittals: number;
  totalProbations: number;
  totalPrisonReleases: number;
  totalAssetSeizures: number;
  totalCopCasesBuilt: number;
  totalHitsOrdered: number;
  totalHitsResolved: number;
  totalCrewFlips: number;
  totalSnitchInfoSold: number;
  totalShipmentsIntercepted: number;
  totalConnectionsCut: number;
}

export interface CheckpointData {
  version: number;
  savedAt: string;             // ISO wall-clock time of save
  gameTimeMs: number;          // virtual clock position
  tickNumber: number;
  day: number;
  totalDays: number;
  playerStates: PlayerCheckpointState[];
  metrics: SimMetrics;
  config: Record<string, any>;
}

// ── Save ─────────────────────────────────────────────────

/**
 * Serialize and write checkpoint to disk (async — non-blocking).
 */
export async function saveCheckpoint(filePath: string, data: CheckpointData): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });

  // Write to temp file first, then rename (atomic on most filesystems)
  const tmpPath = filePath + '.tmp';
  await fs.promises.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  await fs.promises.rename(tmpPath, filePath);
}

/**
 * Sync version — for SIGINT handler where we must save before exit.
 */
export function saveCheckpointSync(filePath: string, data: CheckpointData): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = filePath + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

// ── Load ─────────────────────────────────────────────────

/**
 * Load and validate a checkpoint file.
 * Returns null if file doesn't exist or is invalid.
 */
export function loadCheckpoint(filePath: string): CheckpointData | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const data = JSON.parse(raw) as CheckpointData;

    // Basic validation
    if (data.version !== 1) {
      console.error(`Checkpoint version mismatch: expected 1, got ${data.version}`);
      return null;
    }
    if (!data.gameTimeMs || !data.tickNumber || !Array.isArray(data.playerStates)) {
      console.error('Checkpoint missing required fields');
      return null;
    }

    return data;
  } catch (err: any) {
    console.error(`Failed to load checkpoint: ${err.message}`);
    return null;
  }
}

// ── Defaults ─────────────────────────────────────────────

export function createEmptyMetrics(): SimMetrics {
  return {
    totalLLMCalls: 0,
    totalLLMLatencyMs: 0,
    llmFailures: 0,
    ticksProcessed: 0,
    ticksSkipped: 0,
    totalAgentActions: 0,
    totalEvents: 0,
    deaths: 0,
    arrests: 0,
    peakConcurrency: 0,
    totalTokensGenerated: 0,
    // Interaction Engine
    interactionEnqueued: 0,
    interactionProcessed: 0,
    interactionFailed: 0,
    interactionLLMCalls: 0,
    interactionLLMFailures: 0,
    // Info Propagation
    infoCreated: 0,
    infoPropagated: 0,
    infoSurfaced: 0,
    infoExpired: 0,
    // Respawn System
    agentsReplaced: 0,
    agentsPromoted: 0,
    // Interaction events
    totalInteractionDeals: 0,
    totalTurfWars: 0,
    totalBetrayals: 0,
    totalCrewGhosted: 0,
    totalCrewRefused: 0,
    totalFalseIntel: 0,
    // World event counters
    worldEvents: {},
    totalTrials: 0,
    totalConvictions: 0,
    totalAcquittals: 0,
    totalProbations: 0,
    totalPrisonReleases: 0,
    totalAssetSeizures: 0,
    totalCopCasesBuilt: 0,
    totalHitsOrdered: 0,
    totalHitsResolved: 0,
    totalCrewFlips: 0,
    totalSnitchInfoSold: 0,
    totalShipmentsIntercepted: 0,
    totalConnectionsCut: 0,
  };
}

/**
 * Universal Respawn System — handles death → replacement for ALL character types.
 *
 * Replaces the broken replacement-tick.ts which just zombied agent rows.
 * New behavior:
 *   1. Dead agent → spawn a FRESH character (new name, new traits, new row)
 *   2. Promotion check first (subordinates can fill the gap)
 *   3. If promotion fills spot → fresh lower-level spawns to backfill
 *   4. AI dealers use lineage system (dynasty/fresh) via existing pipeline
 *   5. Pool agents (girlfriend, crew, production) use replenishment checks
 *   6. Population always maintained at target levels
 *
 * Called every 60 ticks from lifecycle-tick.ts
 */

import * as Q from '../db/queries.js';
import { spawnCharacter, respawnCharacter } from './spawn-factory.js';
import { checkAndRespawnDealers } from './ai-dealer-spawner.js';
import { checkAndReplenishGirlfriends } from './girlfriend-spawner.js';
import { checkAndReplenishPool } from './agent-pool-spawner.js';
import { checkAndReplenishProductionSuppliers } from './production-supplier-spawner.js';
import type { AgentType } from '../config/agents.js';

// ════════════════════════════════════════════════════════════
// REPLACEMENT TIMELINES (days before replacement spawns)
// ════════════════════════════════════════════════════════════

interface ReplacementTimeline {
  minDays: number;
  maxDays: number;
  description: string;
}

const REPLACEMENT_TIMELINES: Record<string, ReplacementTimeline> = {
  cop:                { minDays: 1,  maxDays: 3,  description: 'Transfer from another precinct' },
  supplier:           { minDays: 2,  maxDays: 7,  description: 'Supply chain reorganization' },
  crime_boss:         { minDays: 3,  maxDays: 10, description: 'Power vacuum — new boss emerges' },
  hitman:             { minDays: 3,  maxDays: 7,  description: 'New contractor arrives in town' },
  snitch:             { minDays: 1,  maxDays: 3,  description: 'Cops recruit a new informant' },
  lawyer:             { minDays: 1,  maxDays: 5,  description: 'New counsel sets up practice' },
  family:             { minDays: 14, maxDays: 45, description: 'Estranged family member reconnects' },
  girlfriend:         { minDays: 1,  maxDays: 2,  description: 'New face on the scene' },
  crew_member:        { minDays: 0.5, maxDays: 1, description: 'Word on the street: work available' },
  chemical_supplier:  { minDays: 3,  maxDays: 10, description: 'New lab operation moves in' },
  corrupt_vet:        { minDays: 3,  maxDays: 10, description: 'Another vet gets desperate' },
  corrupt_doctor:     { minDays: 3,  maxDays: 7,  description: 'Another doc needs the money' },
};

// ════════════════════════════════════════════════════════════
// PROMOTION HIERARCHY — who can fill a dead character's spot
// ════════════════════════════════════════════════════════════

interface PromotionPath {
  /** Agent type that can be promoted into this role */
  fromType: AgentType;
  /** Minimum trait threshold for promotion eligibility */
  minAmbition: number;
  /** Minimum loyalty for promotion */
  minLoyalty: number;
  /** Roll probability (0-1) */
  rollChance: number;
  /** What rank does the promoted character backfill at? */
  backfillType: AgentType;
}

const PROMOTION_PATHS: Partial<Record<AgentType, PromotionPath>> = {
  // Dead supplier L2+ → L1 supplier can be promoted, backfill with new L1
  supplier: {
    fromType: 'supplier',
    minAmbition: 50,
    minLoyalty: 30,
    rollChance: 0.35,
    backfillType: 'supplier',
  },
  // Dead cop detective+ → beat cop can be promoted, backfill with new beat cop
  cop: {
    fromType: 'cop',
    minAmbition: 50,
    minLoyalty: 40,
    rollChance: 0.40,
    backfillType: 'cop',
  },
};

// ════════════════════════════════════════════════════════════
// MAIN RESPAWN PIPELINE
// ════════════════════════════════════════════════════════════

export interface RespawnStats {
  agentsReplaced: number;
  agentsPromoted: number;
  poolsReplenished: number;
  errors: string[];
}

/** Cumulative respawn stats for monitoring */
const cumulativeStats = { totalReplaced: 0, totalPromoted: 0 };

export function getRespawnStats() {
  return { ...cumulativeStats };
}

/**
 * Master respawn function — replaces the old spawnReplacements().
 *
 * Handles:
 * 1. Dead/arrested KEY agents (cops, suppliers, crime bosses, hitmen, etc.)
 * 2. Pool replenishment (girlfriends, crew, production suppliers)
 *
 * AI dealer respawning is handled separately by checkAndRespawnDealers()
 * which runs daily from the harness.
 */
export async function processRespawns(): Promise<RespawnStats> {
  const stats: RespawnStats = {
    agentsReplaced: 0,
    agentsPromoted: 0,
    poolsReplenished: 0,
    errors: [],
  };

  // ── 1. Replace dead/arrested key agents ────────────────
  try {
    const replaced = await replaceDeadAgents();
    stats.agentsReplaced = replaced.replaced;
    stats.agentsPromoted = replaced.promoted;
  } catch (err) {
    stats.errors.push(`replaceDeadAgents: ${err}`);
  }

  // ── 2. Replenish pool populations ──────────────────────
  try {
    let poolCount = 0;
    poolCount += await checkAndReplenishGirlfriends();
    poolCount += await checkAndReplenishPool();
    poolCount += await checkAndReplenishProductionSuppliers();
    stats.poolsReplenished = poolCount;
  } catch (err) {
    stats.errors.push(`replenishPools: ${err}`);
  }

  if (stats.agentsReplaced > 0 || stats.agentsPromoted > 0 || stats.poolsReplenished > 0) {
    console.log(
      `[respawn] Replaced: ${stats.agentsReplaced}, Promoted: ${stats.agentsPromoted}, ` +
      `Pools: ${stats.poolsReplenished}` +
      (stats.errors.length > 0 ? `, Errors: ${stats.errors.length}` : ''),
    );
  }

  cumulativeStats.totalReplaced += stats.agentsReplaced;
  cumulativeStats.totalPromoted += stats.agentsPromoted;
  return stats;
}

// ════════════════════════════════════════════════════════════
// DEAD AGENT REPLACEMENT
// ════════════════════════════════════════════════════════════

/**
 * Find all dead/arrested agents and spawn replacements.
 * NEW: creates fresh characters instead of zombying old rows.
 */
async function replaceDeadAgents(): Promise<{ replaced: number; promoted: number }> {
  // Expand query to include ALL agent types
  const deadAgents = await getDeadOrInactiveAgents();
  const now = Date.now();
  let replaced = 0;
  let promoted = 0;

  for (const agent of deadAgents) {
    const agentType = agent.agent_type as AgentType;
    const timeline = REPLACEMENT_TIMELINES[agentType];
    if (!timeline) continue;

    // Check if enough time has passed
    // Use last_action_at if available; if null (reset on death), use died_at or updated_at as fallback
    const lastActionRaw = agent.last_action_at ?? agent.died_at ?? agent.updated_at;
    const lastAction = lastActionRaw ? new Date(lastActionRaw).getTime() : (now - timeline.minDays * 86400000);
    const daysSince = (now - lastAction) / (1000 * 60 * 60 * 24);
    if (daysSince < timeline.minDays) continue;

    // Random delay within the window (don't all respawn at minDays)
    const respawnDay = timeline.minDays + Math.random() * (timeline.maxDays - timeline.minDays);
    if (daysSince < respawnDay) continue;

    const city = agent.city ?? 'new_york';

    // ── Try org-rank-aware succession first ────────────────
    const deadState = safeParseState(agent.agent_state);
    const orgRank = deadState.org_rank;
    if (orgRank && agent.org_id) {
      const didSucceed = await tryOrgSuccession(agent, deadState, city);
      if (didSucceed) {
        promoted++;
        replaced++;
        continue;
      }
    }

    // ── Try standard promotion ──────────────────────────
    const promotionPath = PROMOTION_PATHS[agentType];
    if (promotionPath) {
      const didPromote = await tryPromotion(agent, promotionPath, city);
      if (didPromote) {
        promoted++;
        replaced++; // promotion counts as a replacement
        continue;
      }
    }

    // ── Spawn fresh replacement ──────────────────────────
    try {
      await spawnCharacter(agentType, city, {
        // Inherit some context from the dead agent
        faction: agent.faction,
      });

      // Mark old agent as permanently replaced (don't delete, keep history)
      await Q.updateAgent(agent.id, {
        status: 'replaced',
      } as any);

      replaced++;
    } catch (err) {
      console.error(`[respawn] Failed to replace ${agentType} "${agent.name}" in ${city}:`, err);
    }
  }

  return { replaced, promoted };
}

// ════════════════════════════════════════════════════════════
// PROMOTION LOGIC
// ════════════════════════════════════════════════════════════

/**
 * Try to promote a subordinate into the dead agent's role.
 * If successful, also spawns a backfill at the lower rank.
 */
async function tryPromotion(
  deadAgent: any,
  path: PromotionPath,
  city: string,
): Promise<boolean> {
  // Find eligible subordinates in the same city
  const candidates = await Q.getAgentsByTypeAndCity(path.fromType, city);
  const eligible = candidates.filter(a => {
    if (a.status !== 'active') return false;
    if (a.id === deadAgent.id) return false;

    // Parse agent state for trait data
    let state: any = {};
    try { state = a.agent_state ? JSON.parse(a.agent_state) : {}; } catch { /* */ }

    const ambition = state.persona?.traits?.ambitionLevel ?? state.ambition ?? 30;
    const loyalty = state.persona?.traits?.loyalty ?? state.loyalty_base ?? state.loyalty ?? 30;

    return ambition >= path.minAmbition && loyalty >= path.minLoyalty;
  });

  if (eligible.length === 0) return false;

  // Roll for promotion
  if (Math.random() > path.rollChance) return false;

  // Pick the best candidate (highest ambition)
  const best = eligible.reduce((a, b) => {
    const aState = safeParseState(a.agent_state);
    const bState = safeParseState(b.agent_state);
    const aAmb = aState.persona?.traits?.ambitionLevel ?? aState.ambition ?? 0;
    const bAmb = bState.persona?.traits?.ambitionLevel ?? bState.ambition ?? 0;
    return aAmb >= bAmb ? a : b;
  });

  // "Promote" by marking the dead agent as replaced and keeping the promoted one
  // The promoted agent stays active in the same role but gets enhanced state
  const bestState = safeParseState(best.agent_state);

  // Boost promoted agent's standing
  if (bestState.persona?.traits) {
    bestState.persona.traits.ambitionLevel = Math.min(95, (bestState.persona.traits.ambitionLevel ?? 50) + 10);
  }
  bestState.promoted_from = deadAgent.name;
  bestState.promotion_date = new Date(Date.now()).toISOString();

  await Q.updateAgent(best.id, {
    agent_state: JSON.stringify(bestState),
    cash: Math.round((best.cash ?? 0) * 1.5), // promotion bonus
  } as any);

  // Mark old agent as replaced
  await Q.updateAgent(deadAgent.id, {
    status: 'replaced',
  } as any);

  // Backfill: spawn a new lower-level agent
  try {
    await spawnCharacter(path.backfillType, city, {
      faction: deadAgent.faction,
    });
  } catch (err) {
    console.error(`[respawn] Backfill spawn failed for ${path.backfillType} in ${city}:`, err);
  }

  console.log(`[respawn] Promoted "${best.name}" to replace "${deadAgent.name}" in ${city}`);
  return true;
}

// ════════════════════════════════════════════════════════════
// ORG-RANK-AWARE SUCCESSION — Crime Network Chain of Command
// ════════════════════════════════════════════════════════════

/**
 * When an org member dies, promote from within the chain.
 * Boss death triggers power vacuum events.
 */
async function tryOrgSuccession(
  deadAgent: any,
  deadState: any,
  city: string,
): Promise<boolean> {
  const orgRank = deadState.org_rank;
  const orgId = deadAgent.org_id;
  if (!orgRank || !orgId) return false;

  const { SUCCESSION } = await import('../config/crime-networks.js');

  // Define who can be promoted into each rank
  const successionOrder: Record<string, string> = {
    boss: 'underboss',
    underboss: 'lieutenant',
    lieutenant: 'captain',
    captain: 'soldier',
    soldier: '', // soldiers get replaced, not promoted into
  };

  const fromRank = successionOrder[orgRank];
  if (!fromRank) {
    // Soldier — just spawn a fresh one
    return false;
  }

  // Find eligible successor
  const { query: rawQuery } = await import('../db/mysql.js');
  const candidates = await rawQuery<any>(
    `SELECT a.* FROM agents a
     WHERE a.org_id = ? AND a.status = 'active'
     AND JSON_EXTRACT(a.agent_state, '$.org_rank') = ?
     AND a.city = ?
     ORDER BY a.loyalty_to_player DESC, a.cash DESC
     LIMIT 3`,
    [orgId, fromRank, city]
  );

  if (candidates.length === 0) return false;

  // Roll for promotion
  if (Math.random() > SUCCESSION.promotion.chance) return false;

  const successor = candidates[0];
  const sucState = safeParseState(successor.agent_state);

  // Promote successor to dead agent's rank
  sucState.org_rank = orgRank;
  sucState.promoted_from = deadAgent.name;
  sucState.promotion_date = new Date(Date.now()).toISOString();
  sucState.previous_rank = fromRank;

  await Q.updateAgent(successor.id, {
    agent_state: JSON.stringify(sucState),
    cash: Math.round((successor.cash ?? 0) * 1.5),
  } as any);

  // Mark dead agent as replaced
  await Q.updateAgent(deadAgent.id, { status: 'replaced' } as any);

  // Backfill: spawn fresh agent at the successor's old rank
  try {
    const newAgent = await spawnCharacter('supplier', city, {
      faction: deadAgent.faction,
    });
    if (newAgent) {
      // Set the new agent's org_rank to the vacated lower rank
      const fullAgent = await Q.getAgent(newAgent.id);
      const newState = safeParseState(fullAgent?.agent_state ?? '{}');
      newState.org_rank = fromRank;
      await Q.updateAgent(newAgent.id, {
        org_id: orgId,
        agent_state: JSON.stringify(newState),
        is_infrastructure: 1,
      } as any);
    }
  } catch (err) {
    console.error(`[respawn] Org backfill failed for ${fromRank} in ${city}:`, err);
  }

  // ── Boss death: power vacuum cascade ──────────────────
  if (orgRank === 'boss') {
    const cfg = SUCCESSION.boss_death;

    // Dispatch major event
    try {
      await Q.dispatchEvent('org.boss_killed', {
        org_id: orgId,
        dead_agent_id: deadAgent.id,
        successor_id: successor.id,
        city,
      }, { energy: 0.8 });
    } catch { /* best effort */ }

    // Supply disruption: reduce reliability on all org supply links
    try {
      await rawQuery(
        `UPDATE supply_chain_links scl
         JOIN agents a ON a.id = scl.supplier_id
         SET scl.reliability = MAX(10, scl.reliability + ?)
         WHERE a.org_id = ?`,
        [cfg.supply_reliability_penalty, orgId]
      );
    } catch { /* best effort */ }

    // Reduce power_score
    try {
      await rawQuery(
        `UPDATE organizations SET power_score = MAX(10, power_score - 20) WHERE id = ?`,
        [orgId]
      );
    } catch { /* best effort */ }

    // Notify connected players
    try {
      const connectedPlayers = await rawQuery<any>(
        `SELECT DISTINCT dc.player_id FROM drug_connections dc
         JOIN agents a ON a.id = dc.agent_id
         WHERE a.org_id = ? AND dc.status = 'active'`,
        [orgId]
      );

      const { ORG_SMS } = await import('../config/crime-networks.js');
      const msg = ORG_SMS.boss_killed[Math.floor(Math.random() * ORG_SMS.boss_killed.length)];

      for (const row of connectedPlayers) {
        try {
          await Q.sendMessage(successor.id, 'agent', row.player_id, 'player', msg);
        } catch { /* best effort */ }
      }
    } catch { /* best effort */ }

    console.log(`[respawn] BOSS KILLED: ${deadAgent.name} in ${city}. Successor: ${successor.name}`);
  } else {
    console.log(`[respawn] Org succession: ${successor.name} promoted to ${orgRank} in ${city}`);
  }

  return true;
}

// ════════════════════════════════════════════════════════════
// QUERY HELPERS
// ════════════════════════════════════════════════════════════

/**
 * Get all dead or arrested agents across ALL types.
 * Expanded from the old query which only covered 3 types.
 */
async function getDeadOrInactiveAgents(): Promise<any[]> {
  // Use the existing query but we'll also check additional types
  // We need all types that can die/be arrested
  try {
    // Try the broad query first
    return await Q.getDeadOrArrestedAgents();
  } catch {
    // Fallback to existing narrow query
    return await Q.getDeadOrArrestedKeyAgents();
  }
}

function safeParseState(stateStr: string | null): any {
  if (!stateStr) return {};
  try { return JSON.parse(stateStr); } catch { return {}; }
}

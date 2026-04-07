/**
 * Connection Progression Engine
 *
 * drug_connections.tier = NPC's world-tier (set at creation, never changes).
 * Trust (reliability_score) grows from repeat deals, gives price discounts.
 * At trust 70 + sufficient player rep, NPC introduces player to higher-tier NPC.
 * checkIntroductionEligibility() is the progression path.
 */

import * as Q from '../db/queries.js';
import { simLogger } from '../sim/sim-logger.js';

export interface TierUpResult {
  upgraded: boolean;
  oldTier: number;
  newTier: number;
  nextRequirements: Record<string, any> | null;
}

/**
 * Look up an NPC supplier agent's world-tier from their agent_state.
 * Returns connection_tier_value (1-5), defaulting to 1 if not set.
 */
export async function getNpcWorldTier(agentId: string): Promise<number> {
  try {
    const agent = await Q.getAgent(agentId);
    if (!agent) return 1;
    const state = typeof agent.agent_state === 'string'
      ? JSON.parse(agent.agent_state)
      : agent.agent_state ?? {};
    if (state.connection_tier_value) return state.connection_tier_value;
    // Derive from org_rank / source_level if connection_tier_value not seeded
    const rank = state.org_rank;
    if (rank === 'boss') return 5;
    if (rank === 'underboss') return 4;
    if (rank === 'lieutenant') return 3;
    if (rank === 'captain') return 2;
    const srcLevel = state.source_level ?? 1;
    if (srcLevel >= 3) return 4;
    if (srcLevel >= 2) return 3;
    if (srcLevel >= 1) return 2;
    return 1;
  } catch {
    return 1;
  }
}

// ════════════════════════════════════════════════════════════
// INTRODUCTION CHAIN — trust-based progression to higher-tier NPCs
// ════════════════════════════════════════════════════════════

export interface IntroductionResult {
  introduced: boolean;
  newConnectionId?: string;
  newTier?: number;
  reason?: string;
}

/**
 * Check if a supplier is ready to introduce the player to a higher-tier NPC.
 * Called after every successful buy (replaces evaluateTierUp in the flow).
 *
 * Conditions:
 *   1. Trust (reliability_score) >= 70 with current supplier
 *   2. Player reputation >= threshold for next tier
 *   3. Player heat <= 50 (supplier won't risk it if you're hot)
 *   4. No existing connection to a supplier of the next tier in same city+drug
 *   5. A higher-tier supplier agent exists in the city
 */
export async function checkIntroductionEligibility(
  playerId: string,
  connectionId: string,
): Promise<IntroductionResult> {
  const { INTRODUCTION_REQUIREMENTS } = await import('../config/economy.js');

  const connection = await Q.getConnection(connectionId);
  if (!connection || !connection.agent_id || connection.status !== 'active') {
    return { introduced: false, reason: 'invalid_connection' };
  }

  const currentTrust = connection.reliability_score ?? 0;
  if (currentTrust < INTRODUCTION_REQUIREMENTS.min_trust) {
    return { introduced: false, reason: 'trust_too_low' };
  }

  const currentTier = connection.tier;
  const nextTier = currentTier + 1;
  if (nextTier > 5) {
    return { introduced: false, reason: 'max_tier' };
  }

  const player = await Q.getPlayer(playerId);
  if (!player) return { introduced: false, reason: 'player_not_found' };

  // Rep check
  const repNeeded = INTRODUCTION_REQUIREMENTS.rep_threshold[nextTier] ?? 100;
  if ((player.street_reputation ?? 0) < repNeeded) {
    return { introduced: false, reason: 'rep_too_low' };
  }

  // Heat check — supplier won't introduce a hot player
  if ((player.heat ?? 0) > INTRODUCTION_REQUIREMENTS.max_heat) {
    return { introduced: false, reason: 'too_hot' };
  }

  // Check no existing connection to tier-(N+1) in same city+drug
  const existingConns = await Q.getConnections(playerId);
  const hasTierN1 = existingConns.some((c: any) =>
    c.tier === nextTier && c.city === connection.city && c.drug_type === connection.drug_type && c.status === 'active'
  );
  if (hasTierN1) {
    return { introduced: false, reason: 'already_connected' };
  }

  // Find a tier-(N+1) supplier in the city
  const suppliers = await Q.getSuppliersInCity(connection.city, connection.drug_type);
  let targetAgent: any = null;
  for (const s of suppliers) {
    const tier = await getNpcWorldTier(s.id);
    if (tier === nextTier) {
      targetAgent = s;
      break;
    }
  }

  if (!targetAgent) {
    return { introduced: false, reason: 'no_supplier_available' };
  }

  // Create new drug_connection with the higher-tier supplier
  const newConnId = await Q.createConnection({
    player_id: playerId,
    drug_type: connection.drug_type as any,
    city: connection.city,
    tier: nextTier,
    reliability_score: INTRODUCTION_REQUIREMENTS.initial_trust, // vouched = starts at 20
    total_volume: 0,
    status: 'active',
    agent_id: targetAgent.id,
  });

  // Send introduction SMS from current supplier
  try {
    const currentAgent = await Q.getAgent(connection.agent_id);
    const currentName = currentAgent?.name ?? 'Your connect';
    const targetName = targetAgent.name ?? 'someone bigger';
    await Q.sendMessage(connection.agent_id, 'agent' as any, playerId, 'player',
      `You've been solid. I know ${targetName} — bigger supplier, better prices. I put in a word. They'll deal with you.`);
  } catch { /* SMS non-critical */ }

  // Dispatch introduction event
  await Q.dispatchEvent('connection.introduction', {
    player_id: playerId,
    introduced_by_connection_id: connectionId,
    new_connection_id: newConnId,
    old_tier: currentTier,
    new_tier: nextTier,
    drug_type: connection.drug_type,
    city: connection.city,
  }, {
    targetPlayerId: playerId,
    energy: 0.5,
  });

  simLogger.tickCounters.connectionTierUps++;

  return {
    introduced: true,
    newConnectionId: newConnId,
    newTier: nextTier,
  };
}

/**
 * Bypass Detection — "Going Around"
 *
 * Detects when a player buys from someone upstream of their existing
 * supplier, skipping the chain. This is a betrayal that damages trust
 * and can trigger retaliation or snitching via cascade.
 */

import * as CQ from '../db/connection-queries.js';
import * as Q from '../db/queries.js';
import { BYPASS } from '../config/connections.js';
import type { DrugType, SupplyChainLink } from '../db/models.js';
import { query } from '../db/sqlite.js';

/**
 * Check if buying from a new agent constitutes a bypass of an existing connection.
 * Returns the bypassed connection ID if bypass detected, null otherwise.
 */
export async function checkForBypass(
  playerId: string,
  newAgentId: string,
  drugType: DrugType,
  city: string,
): Promise<string | null> {
  // Get player's active supplier connections for this drug/city
  const playerConnections = await CQ.getConnectionsByEntity(playerId, 'player', {
    connection_type: 'supplier',
    status: 'active',
    city,
  });

  if (playerConnections.length === 0) return null;

  // For each existing supplier connection, check if newAgentId is upstream
  for (const conn of playerConnections) {
    const existingAgentId = conn.entity_a_id === playerId
      ? conn.entity_b_id
      : conn.entity_a_id;

    // Skip if buying from the same agent (not a bypass)
    if (existingAgentId === newAgentId) continue;

    // Check supply_chain_links: is newAgentId upstream of existingAgentId?
    const isUpstream = await checkUpstreamChain(existingAgentId, newAgentId, drugType, city);
    if (isUpstream) {
      return conn.id;
    }
  }

  return null;
}

/**
 * Walk up the supply chain from buyerId to see if supplierId appears upstream.
 * Max 5 hops to prevent infinite loops.
 */
async function checkUpstreamChain(
  buyerId: string,
  targetSupplierId: string,
  drugType: DrugType,
  city: string,
  maxHops: number = 5,
): Promise<boolean> {
  let currentBuyerId = buyerId;

  for (let i = 0; i < maxHops; i++) {
    const links = await query<SupplyChainLink>(
      `SELECT * FROM supply_chain_links
       WHERE buyer_id = ? AND drug_type = ? AND city = ? AND status = 'active'`,
      [currentBuyerId, drugType, city]
    );

    if (links.length === 0) return false;

    for (const link of links) {
      if (link.supplier_id === targetSupplierId) return true;
    }

    // Move up one level (follow the first active link)
    currentBuyerId = links[0].supplier_id;
  }

  return false;
}

/**
 * Process the consequences of a bypass: trust damage, memory, cascade event.
 */
export async function processBypassConsequences(
  playerId: string,
  bypassedConnectionId: string,
  bypassedAgentId: string,
): Promise<void> {
  // 1. Record connection_bypassed trauma on the bypassed connection
  await CQ.createConnectionMemory({
    connection_id: bypassedConnectionId,
    event_type: 'connection_bypassed',
    content: 'Player went around me and bought from my supplier directly',
    trust_delta: BYPASS.trust_penalty,
    importance: BYPASS.memory_importance,
    is_traumatic: true,
    actor_id: playerId,
  });

  // 2. Create agent_memory so the NPC "knows" about the betrayal
  await Q.createAgentMemory(
    bypassedAgentId,
    playerId,
    'connection_bypassed',
    'This player went around me and bought from my supplier directly. Betrayal.',
    'negative',
    BYPASS.memory_importance,
  );

  // 3. Get player city for the cascade payload
  const player = await Q.getPlayer(playerId);
  const city = player?.city ?? '';

  // 4. Dispatch cascade event (may trigger retaliation or snitching)
  await Q.dispatchEvent('connection.bypassed', {
    player_id: playerId,
    bypassed_agent_id: bypassedAgentId,
    bypassed_connection_id: bypassedConnectionId,
    city,
    retaliation_chance: BYPASS.retaliation_chance,
    snitch_chance: BYPASS.snitch_chance,
  }, {
    trigger: 'reactive',
    priority: 'high',
    energy: 0.7,
    targetPlayerId: playerId,
    targetAgentId: bypassedAgentId,
  });
}

/**
 * Connection Formation Engine
 *
 * Handles how new connections form during gameplay:
 * - Proximity encounters (being in the same city)
 * - Reputation attraction (higher ring attracts better connections)
 * - Intel generation (The Ear surfaces connection opportunities)
 * - Forced assignment (POs, public defenders post-conviction)
 */

import * as CQ from '../db/connection-queries.js';
import * as Q from '../db/queries.js';
import { FORMATION_CHANCE_BY_RING, REPUTATION_ATTRACTION, TRUST_THRESHOLDS } from '../config/connections.js';
import type { ConnectionType } from '../db/models.js';
import { calculatePlayerRing } from './ring.js';

/**
 * Detect potential agent encounters for a player based on proximity.
 * Called each tick for active players. Low chance per tick, accumulates over time.
 */
export async function detectAgentEncounters(playerId: string, city: string): Promise<void> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') return;

  const ring = await calculatePlayerRing(playerId);
  const ringName = ring?.ring ?? 'street';
  const baseChance = FORMATION_CHANCE_BY_RING[ringName] ?? 0.02;

  // Get existing connections early (reused for chance boost and duplicate filtering)
  const existingConnections = await CQ.getConnectionsByEntity(playerId, 'player', { city });
  const connectionCount = existingConnections.length;

  // Hard cap: no new connections via proximity above 20 total
  if (connectionCount >= 20) return;

  // Reduced by ~40% — cold approach system now handles location-based discovery
  let chance = baseChance * 0.6;
  if (connectionCount <= 2) chance *= 3.0;       // 3x boost for nearly isolated players
  else if (connectionCount <= 5) chance *= 2.0;   // 2x for thin networks
  else if (connectionCount <= 10) chance *= 1.5;   // slight boost
  else if (connectionCount >= 15) chance *= 0.3;  // significant reduction near cap

  if (Math.random() > chance) return;

  // Pick a random connection type appropriate for this ring
  const attractableTypes = REPUTATION_ATTRACTION[ringName] ?? ['civilian'];
  const connectionType = attractableTypes[Math.floor(Math.random() * attractableTypes.length)];

  // Find an available agent of this type in the city
  const agents = await Q.getAgentsByArchetypeInCity(connectionType, city);
  if (agents.length === 0) return;

  // Filter out agents player already has a connection with
  const existingAgentIds = new Set(
    existingConnections.map(c => c.entity_a_id === playerId ? c.entity_b_id : c.entity_a_id)
  );
  const available = agents.filter(a => !existingAgentIds.has(a.id) && a.status === 'active');
  if (available.length === 0) return;

  const agent = available[Math.floor(Math.random() * available.length)];
  const thresholds = TRUST_THRESHOLDS[connectionType as ConnectionType];

  // Create the connection
  const connId = await CQ.createUnifiedConnection({
    entity_a_id: playerId,
    entity_a_type: 'player',
    entity_b_id: agent.id,
    entity_b_type: 'agent',
    connection_type: connectionType as ConnectionType,
    city,
    trust_score: thresholds?.initial ?? 0,
    formation_type: 'proximity',
  });

  // Bridge: if this is a supplier-type connection, create drug_connection too
  try {
    const { bridgeConnectionToDrugConnection } = await import('./connection-bridge.js');
    await bridgeConnectionToDrugConnection(playerId, agent.id, city);
  } catch { /* bridge is non-critical */ }

  // Record formation memory
  await CQ.createConnectionMemory({
    connection_id: connId,
    event_type: 'formation',
    content: `Met through a chance encounter in ${city}`,
    importance: 4,
    city,
  });

  // Dispatch event for cascade processing
  await Q.dispatchEvent('connection.formed', {
    player_id: playerId,
    agent_id: agent.id,
    connection_type: connectionType,
    formation_type: 'proximity',
    city,
  }, {
    trigger: 'reactive',
    priority: 'background',
    energy: 0.3,
    targetPlayerId: playerId,
  });
}

/**
 * Check if the player's reputation attracts higher-quality connections seeking them out.
 * Higher ring = better connection types approach the player.
 */
export async function checkReputationAttraction(playerId: string): Promise<void> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active' || !player.city) return;

  const ring = await calculatePlayerRing(playerId);
  const ringName = ring?.ring ?? 'street';

  // Formation chance by ring (expanded from cross_faction/source only)
  let attractionChance: number;
  if (ringName === 'source') attractionChance = 0.03;
  else if (ringName === 'cross_faction') attractionChance = 0.025;
  else if (ringName === 'faction') attractionChance = 0.015;
  else if (ringName === 'city') attractionChance = 0.008;
  else return; // street ring still too low for reputation pull

  if (Math.random() > attractionChance) return;

  const attractable = REPUTATION_ATTRACTION[ringName] ?? [];
  // Prefer rarer types (later in array)
  const type = attractable[Math.floor(Math.random() * attractable.length)];
  if (!type) return;

  const agents = await Q.getAgentsByArchetypeInCity(type, player.city);
  if (agents.length === 0) return;

  // Total connection cap
  const allConns = await CQ.getConnectionsByEntity(playerId, 'player', {});
  if (allConns.length >= 20) return;

  // Check if player already has this type
  const existing = await CQ.getConnectionsByType(playerId, type as ConnectionType);
  if (existing.length >= 3) return; // cap at 3 per type via reputation

  const available = agents.filter(a => a.status === 'active' && !a.primary_player_id);
  if (available.length === 0) return;

  const agent = available[Math.floor(Math.random() * available.length)];
  const thresholds = TRUST_THRESHOLDS[type as ConnectionType];

  const connId = await CQ.createUnifiedConnection({
    entity_a_id: playerId,
    entity_a_type: 'player',
    entity_b_id: agent.id,
    entity_b_type: 'agent',
    connection_type: type as ConnectionType,
    city: player.city,
    trust_score: (thresholds?.initial ?? 0) + 5, // slight bonus — they sought you out
    formation_type: 'reputation',
  });

  // Bridge: if this is a supplier-type connection, create drug_connection too
  try {
    const { bridgeConnectionToDrugConnection } = await import('./connection-bridge.js');
    await bridgeConnectionToDrugConnection(playerId, agent.id, player.city);
  } catch { /* bridge is non-critical */ }

  await CQ.createConnectionMemory({
    connection_id: connId,
    event_type: 'reputation_boost',
    content: `Sought you out based on your reputation in ${player.city}`,
    importance: 5,
    city: player.city,
  });
}

/**
 * Generate intel items about available connections ("Word is there's a lawyer in Miami...").
 * Creates Ear intel entries that surface connection opportunities.
 */
export async function generateConnectionIntel(
  playerId: string,
  city: string,
  ring: string,
): Promise<void> {
  // 5% chance per tick
  if (Math.random() > 0.05) return;

  const attractable = REPUTATION_ATTRACTION[ring] ?? ['civilian'];
  const type = attractable[Math.floor(Math.random() * attractable.length)];

  // Check there's actually an agent of this type available
  const agents = await Q.getAgentsByArchetypeInCity(type, city);
  if (agents.length === 0) return;

  const agent = agents[Math.floor(Math.random() * agents.length)];

  // Create a street_intel entry
  await Q.createIntel({
    player_id: playerId,
    intel_category: 'people_movement',
    intel_type: 'connection_opportunity',
    city,
    title: `${type.replace(/_/g, ' ')} available`,
    detail: `Word on the street is there's a ${type.replace(/_/g, ' ')} looking to connect in ${city}.`,
    data: JSON.stringify({ agent_id: agent.id, connection_type: type }),
    source_ring: ring,
    accuracy: 0.7 + Math.random() * 0.25,
    modifier_value: null,
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24h
  });
}

/**
 * Suppliers proactively approach active dealers — "I heard you're moving weight."
 * Triggers when player has high sell count + decent rep, forming new supplier connections.
 */
export async function processSupplierApproach(playerId: string, city: string): Promise<void> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') return;
  if (player.street_reputation < 20) return; // need some rep

  // 2% base chance per tick, boosted by rep
  const chance = 0.02 + (player.street_reputation / 2000); // max ~7% at rep 100
  if (Math.random() > chance) return;

  // Find supplier agents in city not already connected
  const suppliers = await Q.getAgentsByArchetypeInCity('supplier', city);
  if (suppliers.length === 0) return;

  const existingConns = await CQ.getConnectionsByEntity(playerId, 'player', { city });
  const existingIds = new Set(
    existingConns.map(c => c.entity_a_id === playerId ? c.entity_b_id : c.entity_a_id)
  );
  const available = suppliers.filter(a => !existingIds.has(a.id) && a.status === 'active');
  if (available.length === 0) return;

  const supplier = available[Math.floor(Math.random() * available.length)];
  const thresholds = TRUST_THRESHOLDS['supplier' as ConnectionType];

  const connId = await CQ.createUnifiedConnection({
    entity_a_id: playerId,
    entity_a_type: 'player',
    entity_b_id: supplier.id,
    entity_b_type: 'agent',
    connection_type: 'supplier' as ConnectionType,
    city,
    trust_score: (thresholds?.initial ?? 0) + 3,
    formation_type: 'reputation',
  });

  // Bridge: if this is a supplier-type connection, create drug_connection too
  try {
    const { bridgeConnectionToDrugConnection } = await import('./connection-bridge.js');
    await bridgeConnectionToDrugConnection(playerId, supplier.id, city);
  } catch { /* bridge is non-critical */ }

  await CQ.createConnectionMemory({
    connection_id: connId,
    event_type: 'reputation_boost',
    content: `${supplier.name ?? 'A supplier'} heard you're moving product in ${city} and wants to do business.`,
    importance: 6,
    city,
  });

  // Send an SMS to the player about the new connection
  try {
    await Q.sendMessage(supplier.id, 'agent', playerId, 'player',
      `Hey, I heard you're making moves in ${city}. I can get you product. Hit me up when you need to re-up.`);
  } catch { /* message delivery is best-effort */ }

  await Q.dispatchEvent('connection.formed', {
    player_id: playerId,
    agent_id: supplier.id,
    connection_type: 'supplier',
    formation_type: 'supplier_approach',
    city,
  }, {
    trigger: 'reactive',
    priority: 'background',
    energy: 0.3,
    targetPlayerId: playerId,
  });
}

/**
 * Assign a forced connection (POs, public defenders) post-conviction.
 * These connections are not optional — the system assigns them.
 */
export async function assignForcedConnection(
  playerId: string,
  connectionType: ConnectionType,
  city: string,
): Promise<string | null> {
  const agentArchetype = connectionType === 'parole_officer' ? 'cop' : 'lawyer';
  const agents = await Q.getAgentsByArchetypeInCity(agentArchetype, city);
  if (agents.length === 0) return null;

  // Pick the least busy agent
  const agent = agents[Math.floor(Math.random() * agents.length)];

  // Skip if already connected to this agent
  const existing = await CQ.getConnectionBetween(playerId, agent.id);
  if (existing) return existing.id;

  const thresholds = TRUST_THRESHOLDS[connectionType];

  const connId = await CQ.createUnifiedConnection({
    entity_a_id: playerId,
    entity_a_type: 'player',
    entity_b_id: agent.id,
    entity_b_type: 'agent',
    connection_type: connectionType,
    city,
    trust_score: thresholds?.initial ?? -20,
    formation_type: 'forced',
  });

  // Bridge: if this is a supplier-type connection, create drug_connection too
  try {
    const { bridgeConnectionToDrugConnection } = await import('./connection-bridge.js');
    await bridgeConnectionToDrugConnection(playerId, agent.id, city);
  } catch { /* bridge is non-critical */ }

  await CQ.createConnectionMemory({
    connection_id: connId,
    event_type: 'forced_assignment',
    content: `Assigned as ${connectionType.replace(/_/g, ' ')} by the court`,
    importance: 7,
    city,
  });

  return connId;
}

/**
 * Run all connection formation checks for all active players.
 * Called from the lifecycle tick handler.
 */
export async function processConnectionFormation(): Promise<void> {
  const players = await Q.getAlivePlayers();

  for (const player of players) {
    if (player.status !== 'active' || !player.city) continue;

    await detectAgentEncounters(player.id, player.city);
    await checkReputationAttraction(player.id);
    await processSupplierApproach(player.id, player.city);

    const ring = await calculatePlayerRing(player.id);
    await generateConnectionIntel(player.id, player.city, ring?.ring ?? 'street');
  }
}

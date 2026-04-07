/**
 * Connection Bridge — links the unified `connections` table to `drug_connections`.
 *
 * When a player builds enough trust with a venue agent (supplier type) through
 * the unified connection system, this bridge creates a corresponding drug_connections
 * row so the player can actually buy from them.
 */

import * as Q from '../db/queries.js';
import * as CQ from '../db/connection-queries.js';
import { query as rawQuery } from '../db/sqlite.js';

/** Minimum trust score in unified connections to enable drug trading.
 * Lowered from 30 to 10 — allows quicker trading access after a few interactions. */
const BRIDGE_TRUST_THRESHOLD = 3;

/** Agent types that can become drug suppliers */
const SUPPLIER_AGENT_TYPES = new Set(['supplier', 'crime_boss', 'chemical_supplier', 'corrupt_vet', 'corrupt_doctor']);

/** Minimum venue hierarchy tier to be a supplier (manager+) */
const MIN_VENUE_TIER_FOR_SUPPLY = 3;

/**
 * Check if a unified connection should be bridged to drug_connections.
 * Called after trust changes in venue-connections.ts and connection-formation.ts.
 */
export async function bridgeConnectionToDrugConnection(
  playerId: string,
  agentId: string,
  city: string,
): Promise<{ bridged: boolean; connectionId?: string; drugType?: string }> {
  // 1. Check unified connection exists with sufficient trust
  const unifiedConn = await CQ.getConnectionBetween(playerId, agentId);
  if (!unifiedConn || unifiedConn.trust_score < BRIDGE_TRUST_THRESHOLD) {
    return { bridged: false };
  }

  // 2. Check agent is a supplier type OR a high-tier venue agent
  const agents = await rawQuery<any>(`SELECT * FROM agents WHERE id = ? AND status = 'active'`, [agentId]);
  if (agents.length === 0) return { bridged: false };
  const agent = agents[0];

  const agentState = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const isSupplierType = SUPPLIER_AGENT_TYPES.has(agent.agent_type);
  const isHighTierVenue = (agentState.connection_tier_value ?? 0) >= MIN_VENUE_TIER_FOR_SUPPLY;

  if (!isSupplierType && !isHighTierVenue) return { bridged: false };

  // 3. Check no existing active drug_connection for this player+agent
  const existing = await rawQuery<any>(
    `SELECT id FROM drug_connections WHERE player_id = ? AND agent_id = ? AND status = 'active'`,
    [playerId, agentId]
  );
  if (existing.length > 0) return { bridged: false };

  // 4. Determine drug type from agent's drug_focus or city primary
  const drugType = agentState.drug_focus ?? agentState.drug_type ?? await getCityPrimaryDrug(city);

  // 4b. Check no existing active drug_connection for this player+drug (prevents duplicates)
  // Previous bug: 478 duplicate rows (41% of table) from repeated connection.formed events
  const existingDrug = await rawQuery<any>(
    `SELECT id FROM drug_connections WHERE player_id = ? AND drug_type = ? AND city = ? AND status = 'active' LIMIT 1`,
    [playerId, drugType, city]
  );
  if (existingDrug.length > 0) return { bridged: false };

  // 5. Calculate initial reliability from trust score
  const reliability = Math.min(90, 50 + Math.floor(unifiedConn.trust_score / 5));

  // 6. Determine starting tier based on trust level
  const tier = unifiedConn.trust_score >= 60 ? 2 : 1;

  // 7. Create drug_connection (skip dual-write since unified row already exists)
  const { randomUUID } = await import('crypto');
  const { execute } = await import('../db/mysql.js');
  const connId = randomUUID();
  await execute(
    `INSERT INTO drug_connections (id, player_id, drug_type, city, tier, reliability_score, total_volume, status, agent_id)
     VALUES (?, ?, ?, ?, ?, ?, 0, 'active', ?)`,
    [connId, playerId, drugType, city, tier, reliability, agentId]
  );

  // 8. Update unified connection metadata to link the two
  const existingMeta = unifiedConn.metadata ? (typeof unifiedConn.metadata === 'string' ? JSON.parse(unifiedConn.metadata) : unifiedConn.metadata) : {};
  await CQ.updateConnection(unifiedConn.id, {
    metadata: { ...existingMeta, drug_connection_id: connId, drug_type: drugType, tier },
  });

  // 9. Send SMS notification
  try {
    await Q.sendMessage(agentId, 'agent', playerId, 'player',
      `I'm ready to do business. You've earned my trust — come find me when you need product.`);
  } catch { /* best effort */ }

  // 10. Dispatch event
  await Q.dispatchEvent('connection.bridged', {
    player_id: playerId,
    agent_id: agentId,
    drug_type: drugType,
    city,
    tier,
    source: 'trust_threshold',
  }, { priority: 'normal', targetPlayerId: playerId, energy: 0.4 });

  return { bridged: true, connectionId: connId, drugType };
}

/**
 * Get the primary drug for a city based on CITY_DRUG_MIX.
 */
async function getCityPrimaryDrug(city: string): Promise<string> {
  try {
    const { CITY_DRUG_MIX } = await import('../config/drugs.js');
    const mix = CITY_DRUG_MIX[city as keyof typeof CITY_DRUG_MIX];
    if (mix) {
      const entries = Object.entries(mix) as Array<[string, number]>;
      entries.sort((a, b) => b[1] - a[1]);
      if (entries.length > 0) return entries[0][0];
    }
  } catch {}
  return 'cocaine'; // fallback
}

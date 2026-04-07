/**
 * Query helpers for rave_life SQLite database.
 * Parameterized queries, not a full ORM.
 */

import { randomUUID } from 'crypto';
import { query, queryOne, execute, getDb } from './sqlite.js';
import { cachedQuery, bulkUpdateTable, bulkSetCityHeats as bulkSetCityHeatsRaw, bulkSyncGlobalHeats, bulkExecute } from './db-layer.js';
import type { BulkUpdate } from './db-layer.js';
import type {
  Player, Agent, DrugConnection, PlayerInventory,
  CrewMember, FactionConnection, PrisonCase, EventQueue, Spot,
  TransactionLog, AgentMemory, BuyerConnection, Venue,
  SupplyChainLink, TerritoryControl, CityMarketState,
  PlayerAsset, StreetIntel, User, PhoneMessage, Travel,
  PlayerMemory, PlayerRelationship, PlayerRelationshipStatus,
  PlayerSkill, GirlfriendRelationship,
  PlayerCityHeat,
  PropertyCash,
} from './models.js';

function uuid(): string {
  return randomUUID();
}

// ── Players ───────────────────────────────────────────────

export async function getPlayer(id: string): Promise<Player | null> {
  return queryOne<Player>('SELECT * FROM players WHERE id = ?', [id]);
}

export async function getAlivePlayers(): Promise<Player[]> {
  return cachedQuery('getAlivePlayers', () =>
    query<Player>('SELECT * FROM players WHERE is_alive = 1')
  );
}

export async function getPlayersWithDeployedCompanions(): Promise<Player[]> {
  return query<Player>(
    `SELECT * FROM players WHERE is_alive = 1 AND companion_status = 'deployed' AND companion_player_id IS NOT NULL`,
  );
}

/** Return ALL player street_names (alive + dead) for name uniqueness checks */
export async function getAllPlayerStreetNames(): Promise<string[]> {
  const rows = await query<{ street_name: string }>(
    'SELECT DISTINCT street_name FROM players WHERE street_name IS NOT NULL'
  );
  return rows.map(r => r.street_name);
}

export async function getPlayerByUsername(username: string): Promise<Player | null> {
  return queryOne<Player>('SELECT * FROM players WHERE username = ?', [username]);
}

export async function getPlayerByStreetName(streetName: string): Promise<Player | null> {
  return queryOne<Player>('SELECT * FROM players WHERE street_name = ?', [streetName]);
}

export async function updatePlayer(id: string, fields: Partial<Player>): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  await execute(`UPDATE players SET ${sets} WHERE id = ?`, [...vals, id]);
}

export async function adjustCash(playerId: string, dirtyDelta: number, cleanDelta: number): Promise<void> {
  await execute(
    'UPDATE players SET cash_dirty = MAX(0, cash_dirty + ?), cash_clean = MAX(0, cash_clean + ?) WHERE id = ?',
    [dirtyDelta, cleanDelta, playerId]
  );
}

// ── Atomic Cash Deductions (race-condition-safe) ─────────────
// These combine the balance check + deduction into a single UPDATE WHERE.
// Returns true if the deduction succeeded, false if insufficient funds.

/** Atomically deduct from dirty cash only. Returns false if insufficient. */
export async function atomicDeductDirty(playerId: string, amount: number): Promise<boolean> {
  if (amount <= 0) return true;
  const result = await execute(
    'UPDATE players SET cash_dirty = cash_dirty - ? WHERE id = ? AND cash_dirty >= ?',
    [amount, playerId, amount]
  );
  return result.affectedRows > 0;
}

/** Atomically deduct from clean cash only. Returns false if insufficient. */
export async function atomicDeductClean(playerId: string, amount: number): Promise<boolean> {
  if (amount <= 0) return true;
  const result = await execute(
    'UPDATE players SET cash_clean = cash_clean - ? WHERE id = ? AND cash_clean >= ?',
    [amount, playerId, amount]
  );
  return result.affectedRows > 0;
}

/**
 * Atomically deduct from combined cash (dirty + clean). Returns false if insufficient.
 * prefer = 'clean': take from clean first, overflow to dirty (travel, bail, lawyer)
 * prefer = 'dirty': take from dirty first, overflow to clean (bounty payoff)
 *
 * SQLite evaluates SET left-to-right with OLD column values for columns not yet assigned,
 * so we order the assignments to read the "source" column before it's modified.
 */
export async function atomicDeductMixed(
  playerId: string, amount: number, prefer: 'clean' | 'dirty' = 'clean',
): Promise<boolean> {
  if (amount <= 0) return true;
  // Order SET so the "overflow" column is computed first (reads the preferred column's OLD value)
  const sql = prefer === 'clean'
    ? `UPDATE players SET
         cash_dirty = cash_dirty - MAX(0, ? - cash_clean),
         cash_clean = MAX(0, cash_clean - ?)
       WHERE id = ? AND (cash_dirty + cash_clean) >= ?`
    : `UPDATE players SET
         cash_clean = cash_clean - MAX(0, ? - cash_dirty),
         cash_dirty = MAX(0, cash_dirty - ?)
       WHERE id = ? AND (cash_dirty + cash_clean) >= ?`;
  const result = await execute(sql, [amount, amount, playerId, amount]);
  return result.affectedRows > 0;
}

export async function adjustHeat(playerId: string, delta: number, city?: string): Promise<void> {
  // When city is provided, update per-city heat and sync global
  if (city) {
    await adjustCityHeat(playerId, city, delta);
    return;
  }
  // Fallback: look up player's current city
  const player = await getPlayer(playerId);
  if (player?.city) {
    await adjustCityHeat(playerId, player.city, delta);
    return;
  }
  // Last resort: just update global (no city known)
  await execute(
    'UPDATE players SET heat = MIN(100, MAX(0, heat + ?)) WHERE id = ?',
    [delta, playerId]
  );
}

// ── Per-City Heat ────────────────────────────────────────

export async function getCityHeat(playerId: string, city: string): Promise<number> {
  const row = await queryOne<{ heat: number }>(
    'SELECT heat FROM player_city_heat WHERE player_id = ? AND city = ?',
    [playerId, city]
  );
  return row?.heat ?? 0;
}

export async function getAllCityHeats(playerId: string): Promise<import('./models.js').PlayerCityHeat[]> {
  return query<import('./models.js').PlayerCityHeat>(
    'SELECT * FROM player_city_heat WHERE player_id = ? ORDER BY heat DESC',
    [playerId]
  );
}

export async function adjustCityHeat(playerId: string, city: string, delta: number): Promise<void> {
  // Apply city heat multiplier (heat builds slower in corrupt/source cities)
  let adjustedDelta = delta;
  if (delta > 0) {
    try {
      // Source cities have their own multiplier (0.4-0.6)
      const { getSourceCityConfig } = await import('../config/source-cities.js');
      const sourceCfg = getSourceCityConfig(city);
      if (sourceCfg) {
        adjustedDelta = Math.round(delta * sourceCfg.heat_multiplier);
      } else {
        // US cities: corruption-based multiplier (0.65-0.95)
        const { CITY_CONFIG } = await import('../config/cities.js');
        const cityCfg = CITY_CONFIG[city as import('../config/cities.js').City];
        if (cityCfg && cityCfg.heat_multiplier < 1.0) {
          adjustedDelta = Math.round(delta * cityCfg.heat_multiplier);
        }
      }
    } catch { /* non-critical */ }

    // Municipal exposure: consecutive dealing in same city ramps heat
    try {
      const { MUNICIPAL_EXPOSURE } = await import('../config/law.js');
      const cityHeatRow = await queryOne<any>(
        'SELECT consecutive_deal_ticks FROM player_city_heat WHERE player_id = ? AND city = ?',
        [playerId, city]
      );
      const consecutiveTicks = cityHeatRow?.consecutive_deal_ticks ?? 0;
      if (consecutiveTicks > MUNICIPAL_EXPOSURE.ramp_start_ticks) {
        const exposureMult = 1.0 + Math.min(
          MUNICIPAL_EXPOSURE.max_multiplier - 1.0,
          ((consecutiveTicks - MUNICIPAL_EXPOSURE.ramp_start_ticks) / 100) * MUNICIPAL_EXPOSURE.ramp_per_100_ticks
        );
        adjustedDelta = Math.round(adjustedDelta * exposureMult);
      }
    } catch { /* non-critical */ }
  }

  const id = uuid();
  await execute(
    `INSERT INTO player_city_heat (id, player_id, city, heat, last_action)
     VALUES (?, ?, ?, MIN(100, MAX(0, ?)), datetime('now'))
     ON CONFLICT(player_id, city) DO UPDATE SET
       heat = MIN(100, MAX(0, heat + ?)),
       last_action = datetime('now')`,
    [id, playerId, city, Math.max(0, adjustedDelta), adjustedDelta]
  );
  await syncGlobalHeat(playerId);
}

export async function setCityHeat(playerId: string, city: string, heat: number): Promise<void> {
  const id = uuid();
  const clamped = Math.min(100, Math.max(0, heat));
  await execute(
    `INSERT INTO player_city_heat (id, player_id, city, heat, last_action)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(player_id, city) DO UPDATE SET
       heat = ?,
       last_action = datetime('now')`,
    [id, playerId, city, clamped, clamped]
  );
  await syncGlobalHeat(playerId);
}

export async function syncGlobalHeat(playerId: string): Promise<void> {
  await execute(
    `UPDATE players SET heat = COALESCE(
       (SELECT MAX(heat) FROM player_city_heat WHERE player_id = ?),
       0
     ) WHERE id = ?`,
    [playerId, playerId]
  );
}

// D10: Mark city as arrested-in for heat floor
export async function markCityArrested(playerId: string, city: string): Promise<void> {
  await execute(
    `UPDATE player_city_heat SET arrested_in = 1 WHERE player_id = ? AND city = ?`,
    [playerId, city]
  );
}

// ── Agents ────────────────────────────────────────────────

export async function getAgent(id: string): Promise<Agent | null> {
  return queryOne<Agent>('SELECT * FROM agents WHERE id = ?', [id]);
}

export async function getActiveAgentsByCity(city: string): Promise<Agent[]> {
  return query<Agent>(
    "SELECT * FROM agents WHERE city = ? AND status = 'active'",
    [city]
  );
}

export async function getAgentsByType(agentType: string): Promise<Agent[]> {
  return cachedQuery(`getAgentsByType:${agentType}`, () =>
    query<Agent>(
      "SELECT * FROM agents WHERE agent_type = ? AND status = 'active'",
      [agentType]
    )
  );
}

export async function getAgentsByPlayer(playerId: string): Promise<Agent[]> {
  return query<Agent>(
    "SELECT * FROM agents WHERE primary_player_id = ? AND status = 'active'",
    [playerId]
  );
}

export async function updateAgent(id: string, fields: Partial<Agent>): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  await execute(`UPDATE agents SET ${sets} WHERE id = ?`, [...vals, id]);
}

// ── Drug Connections ──────────────────────────────────────

export async function getConnections(playerId: string): Promise<DrugConnection[]> {
  return query<DrugConnection>(
    "SELECT * FROM drug_connections WHERE player_id = ? AND status = 'active'",
    [playerId]
  );
}

export async function getConnection(id: string): Promise<DrugConnection | null> {
  return queryOne<DrugConnection>('SELECT * FROM drug_connections WHERE id = ?', [id]);
}

export async function getConnectionByPlayerDrugCity(playerId: string, drugType: string, city: string): Promise<DrugConnection | null> {
  return queryOne<DrugConnection>(
    "SELECT * FROM drug_connections WHERE player_id = ? AND drug_type = ? AND city = ? AND status = 'active'",
    [playerId, drugType, city]
  );
}

export async function updateConnection(id: string, fields: Partial<DrugConnection>): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  await execute(`UPDATE drug_connections SET ${sets} WHERE id = ?`, [...vals, id]);
}

// ── Org-Level Connection Sharing ──────────────────────────
// Boss + companion share connections. Either can use the other's NPC supplier connections.

/** Get all org member player IDs (boss + companion, or companion + boss). */
export async function getOrgPlayerIds(playerId: string): Promise<string[]> {
  // Check if this player is a boss with a companion
  const companion = await getCompanionPlayer(playerId);
  if (companion) return [playerId, companion.id];

  // Check if this player IS the companion (has a boss)
  const player = await getPlayer(playerId);
  if (player?.boss_player_id) return [player.boss_player_id, playerId];

  // Solo player — no org partner
  return [playerId];
}

/** Get active connections for entire org (boss + companion). */
export async function getOrgConnections(playerId: string): Promise<DrugConnection[]> {
  const orgIds = await getOrgPlayerIds(playerId);
  if (orgIds.length === 1) return getConnections(playerId);

  const placeholders = orgIds.map(() => '?').join(',');
  return query<DrugConnection>(
    `SELECT * FROM drug_connections WHERE player_id IN (${placeholders}) AND status = 'active'`,
    orgIds,
  );
}

// ── Player Inventory ──────────────────────────────────────

export async function getInventory(playerId: string): Promise<PlayerInventory[]> {
  return query<PlayerInventory>(
    'SELECT * FROM player_inventory WHERE player_id = ? AND quantity > 0',
    [playerId]
  );
}

export async function getInventoryByDrug(playerId: string, drugType: string): Promise<PlayerInventory | null> {
  return queryOne<PlayerInventory>(
    'SELECT * FROM player_inventory WHERE player_id = ? AND drug_type = ? AND quantity > 0 ORDER BY acquired_at ASC LIMIT 1',
    [playerId, drugType]
  );
}

// ── Crew Members ──────────────────────────────────────────

export async function getCrew(playerId: string): Promise<CrewMember[]> {
  return query<CrewMember>(
    "SELECT * FROM crew_members WHERE player_id = ? AND status = 'active'",
    [playerId]
  );
}

export async function getCrewMember(id: string): Promise<CrewMember | null> {
  return queryOne<CrewMember>('SELECT * FROM crew_members WHERE id = ?', [id]);
}

export async function getCrewMemberByAgent(agentId: string): Promise<CrewMember | null> {
  return queryOne<CrewMember>(
    "SELECT * FROM crew_members WHERE agent_id = ? AND status = 'active'",
    [agentId]
  );
}

export async function removeCrewMember(id: string): Promise<void> {
  await execute("UPDATE crew_members SET status = 'quit' WHERE id = ?", [id]);
}

// ── Faction Standing ──────────────────────────────────────

export async function getFactionStanding(playerId: string, city: string): Promise<FactionConnection | null> {
  return queryOne<FactionConnection>(
    'SELECT * FROM faction_connections WHERE player_id = ? AND city = ?',
    [playerId, city]
  );
}

export async function getAllFactionStandings(playerId: string): Promise<FactionConnection[]> {
  return query<FactionConnection>(
    'SELECT * FROM faction_connections WHERE player_id = ?',
    [playerId]
  );
}

// ── Prison Cases ──────────────────────────────────────────

export async function getActiveCase(playerId: string): Promise<PrisonCase | null> {
  return queryOne<PrisonCase>(
    "SELECT * FROM prison_cases WHERE player_id = ? AND stage != 'resolved' ORDER BY created_at DESC LIMIT 1",
    [playerId]
  );
}

export async function updateCase(id: string, fields: Partial<PrisonCase>): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  await execute(`UPDATE prison_cases SET ${sets} WHERE id = ?`, [...vals, id]);
}

// ── Events ────────────────────────────────────────────────

export async function dispatchEvent(
  eventType: string,
  payload: Record<string, any>,
  opts?: {
    trigger?: 'cron' | 'scheduled' | 'reactive';
    priority?: 'urgent' | 'high' | 'normal' | 'background';
    energy?: number;
    targetAgentId?: string;
    targetPlayerId?: string;
    sourceEventId?: string;
    scheduledAt?: Date;
  }
): Promise<string> {
  const id = uuid();
  const scheduledAtVal = opts?.scheduledAt ? opts.scheduledAt.toISOString().slice(0, 19).replace('T', ' ') : null;
  await execute(
    `INSERT INTO event_queue (id, event_type, trigger_type, scheduled_at, priority, energy, payload, status, target_agent_id, target_player_id, source_event_id)
     VALUES (?, ?, ?, ${scheduledAtVal ? '?' : "datetime('now')"}, ?, ?, ?, 'pending', ?, ?, ?)`,
    [
      id, eventType,
      opts?.trigger ?? 'reactive',
      ...(scheduledAtVal ? [scheduledAtVal] : []),
      opts?.priority ?? 'normal',
      opts?.energy ?? 1.0,
      JSON.stringify(payload),
      opts?.targetAgentId ?? null,
      opts?.targetPlayerId ?? null,
      opts?.sourceEventId ?? null,
    ]
  );
  return id;
}

export async function pollEvents(limit: number = 50): Promise<EventQueue[]> {
  return query<EventQueue>(
    "SELECT * FROM event_queue WHERE status = 'pending' AND scheduled_at <= datetime('now') ORDER BY priority ASC, created_at ASC LIMIT ?",
    [limit]
  );
}

export async function completeEvent(id: string, outcome?: Record<string, any>): Promise<void> {
  await execute(
    "UPDATE event_queue SET status = 'complete', resolved_at = datetime('now'), outcome = ? WHERE id = ?",
    [outcome ? JSON.stringify(outcome) : null, id]
  );
}

export async function failEvent(id: string, error: string): Promise<void> {
  await execute(
    "UPDATE event_queue SET status = 'failed', resolved_at = datetime('now'), outcome = ? WHERE id = ?",
    [JSON.stringify({ error }), id]
  );
}

// ── Spots ─────────────────────────────────────────────────

export async function getSpotsByCity(city: string): Promise<Spot[]> {
  return query<Spot>(
    "SELECT * FROM spots WHERE city = ? AND status = 'active'",
    [city]
  );
}

export async function getSpot(id: string): Promise<Spot | null> {
  return queryOne<Spot>('SELECT * FROM spots WHERE id = ?', [id]);
}

// ── Transaction Log ───────────────────────────────────────

export async function logTransaction(tx: Omit<TransactionLog, 'id' | 'created_at'>): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO transaction_log (id, player_id, connection_id, drug_type, city, action, quantity, price_per_unit, total_cost, heat_generated, tier_at_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, tx.player_id, tx.connection_id, tx.drug_type, tx.city, tx.action, tx.quantity, tx.price_per_unit, tx.total_cost, tx.heat_generated, tx.tier_at_time]
  );
  return id;
}

// ── Cash Flow Log (non-drug expenses) ─────────────────────

export type CashFlowCategory =
  | 'crew_salary' | 'rent' | 'food' | 'travel' | 'robbery_loss'
  | 'bail' | 'lawyer' | 'maintenance' | 'launder_fee' | 'bribe'
  | 'gift' | 'asset_purchase' | 'shipment_loss' | 'income' | 'other';

export async function logCashFlow(
  playerId: string,
  category: CashFlowCategory,
  amount: number,
  description?: string,
  city?: string | null,
): Promise<void> {
  if (amount === 0) return;
  const id = uuid();
  await execute(
    `INSERT INTO cash_flow_log (id, player_id, category, amount, description, city, created_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
    [id, playerId, category, amount, description ?? null, city ?? null]
  );
}

// ── Agent Memories ────────────────────────────────────────

export async function getAgentMemories(agentId: string, limit: number = 5): Promise<AgentMemory[]> {
  return query<AgentMemory>(
    'SELECT * FROM agent_memories WHERE agent_id = ? ORDER BY created_at DESC LIMIT ?',
    [agentId, limit]
  );
}

export async function createAgentMemory(
  agentId: string,
  playerId: string | null,
  eventType: string,
  content: string,
  emotionalWeight: 'positive' | 'negative' | 'neutral',
  importance: number,
): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO agent_memories (id, agent_id, player_id, event_type, content, emotional_weight, importance)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, agentId, playerId, eventType, content, emotionalWeight, importance]
  );
  return id;
}

/** Full agent memory creation with embedding, trauma flag, city, and target_agent_id */
export async function createAgentMemoryFull(fields: {
  agent_id: string;
  player_id: string | null;
  target_agent_id: string | null;
  event_type: string;
  content: string;
  emotional_weight: string;
  importance: number;
  is_traumatic: boolean;
  city: string | null;
  embedding: string | null;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO agent_memories
      (id, agent_id, player_id, target_agent_id, event_type, content,
       emotional_weight, importance, is_traumatic, city, embedding)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, fields.agent_id, fields.player_id, fields.target_agent_id,
      fields.event_type, fields.content, fields.emotional_weight,
      fields.importance, fields.is_traumatic ? 1 : 0,
      fields.city, fields.embedding,
    ]
  );
  return id;
}

/** Get agent memories that have embeddings (for semantic search) */
export async function getAgentMemoriesWithEmbedding(agentId: string): Promise<any[]> {
  return query<any>(
    'SELECT * FROM agent_memories WHERE agent_id = ? AND embedding IS NOT NULL',
    [agentId]
  );
}

/** Get agent memories about a specific target player */
export async function getAgentMemoriesAbout(agentId: string, targetId: string, limit: number = 10): Promise<any[]> {
  return query<any>(
    `SELECT * FROM agent_memories
     WHERE agent_id = ? AND (player_id = ? OR target_agent_id = ?)
     ORDER BY importance DESC, created_at DESC LIMIT ?`,
    [agentId, targetId, targetId, limit]
  );
}

/** Get agent memories about a target with embeddings */
export async function getAgentMemoriesAboutWithEmbedding(agentId: string, targetId: string): Promise<any[]> {
  return query<any>(
    `SELECT * FROM agent_memories
     WHERE agent_id = ? AND (player_id = ? OR target_agent_id = ?)
       AND embedding IS NOT NULL`,
    [agentId, targetId, targetId]
  );
}

/** Get traumatic (permanent) agent memories */
export async function getAgentTraumaticMemories(agentId: string): Promise<any[]> {
  return query<any>(
    'SELECT * FROM agent_memories WHERE agent_id = ? AND is_traumatic = 1 ORDER BY created_at DESC',
    [agentId]
  );
}

// ── Aggregate Queries ─────────────────────────────────────

export async function countTransactions(playerId: string, connectionId?: string): Promise<number> {
  if (connectionId) {
    const row = await queryOne<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM transaction_log WHERE player_id = ? AND connection_id = ?',
      [playerId, connectionId]
    );
    return row?.cnt ?? 0;
  }
  const row = await queryOne<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM transaction_log WHERE player_id = ?',
    [playerId]
  );
  return row?.cnt ?? 0;
}

export async function getPlayerTotalVolume(playerId: string, drugType?: string): Promise<number> {
  const sql = drugType
    ? "SELECT COALESCE(SUM(quantity), 0) AS vol FROM transaction_log WHERE player_id = ? AND drug_type = ? AND action = 'buy'"
    : "SELECT COALESCE(SUM(quantity), 0) AS vol FROM transaction_log WHERE player_id = ? AND action = 'buy'";
  const params = drugType ? [playerId, drugType] : [playerId];
  const row = await queryOne<{ vol: number }>(sql, params);
  return row?.vol ?? 0;
}

export async function getPlayerTransactionCount(playerId: string): Promise<number> {
  const row = await queryOne<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM transaction_log WHERE player_id = ?',
    [playerId]
  );
  return row?.cnt ?? 0;
}

/** Count sell transactions in the last N ticks (N * 30s) */
export async function getRecentSellCount(playerId: string, ticksBack: number): Promise<number> {
  const cutoff = new Date(Date.now() - ticksBack * 30_000).toISOString();
  const row = await queryOne<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM transaction_log WHERE player_id = ? AND action = 'sell' AND created_at >= ?",
    [playerId, cutoff]
  );
  return row?.cnt ?? 0;
}

/** Get player assets purchased recently (within N ticks) */
export async function getRecentPlayerAssets(playerId: string, ticksBack: number): Promise<any[]> {
  const cutoff = new Date(Date.now() - ticksBack * 30_000).toISOString();
  return query<any>(
    "SELECT * FROM player_assets WHERE player_id = ? AND status = 'owned' AND acquired_at >= ?",
    [playerId, cutoff]
  );
}

/** Get latest intel entries targeting a player */
export async function getLatestIntelForPlayer(playerId: string): Promise<any[]> {
  return query<any>(
    "SELECT * FROM street_intel WHERE player_id = ? ORDER BY created_at DESC LIMIT 5",
    [playerId]
  );
}

/** Get all prison_cases for a player */
export async function getPlayerCases(playerId: string): Promise<any[]> {
  return query<any>(
    "SELECT * FROM prison_cases WHERE player_id = ? ORDER BY created_at DESC",
    [playerId]
  );
}

/** Count transactions between two players (for snitch system) */
export async function getTransactionCountBetween(playerA: string, playerB: string): Promise<number> {
  // Check if playerB has a connection to playerA via agent connections
  // Look for transactions where the connection involves both players
  const row = await queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM transaction_log
     WHERE (player_id = ? AND connection_id IN (
       SELECT id FROM drug_connections WHERE agent_id IN (
         SELECT id FROM agents WHERE primary_player_id = ?
       )
     )) OR (player_id = ? AND connection_id IN (
       SELECT id FROM drug_connections WHERE agent_id IN (
         SELECT id FROM agents WHERE primary_player_id = ?
       )
     ))`,
    [playerA, playerB, playerB, playerA]
  );
  return row?.cnt ?? 0;
}

/** Get players by status */
export async function getPlayersByStatus(status: string): Promise<Player[]> {
  return query<Player>('SELECT * FROM players WHERE status = ? AND is_alive = 1', [status]);
}

// ── Buyer Connections ─────────────────────────────────────

export async function getBuyerConnections(playerId: string): Promise<BuyerConnection[]> {
  return query<BuyerConnection>(
    "SELECT * FROM buyer_connections WHERE player_id = ? AND status = 'active'",
    [playerId]
  );
}

export async function getBuyerConnection(id: string): Promise<BuyerConnection | null> {
  return queryOne<BuyerConnection>('SELECT * FROM buyer_connections WHERE id = ?', [id]);
}

// ── Venues ────────────────────────────────────────────────

export async function getPlayerVenues(playerId: string): Promise<any[]> {
  return query('SELECT * FROM venues WHERE player_id = ?', [playerId]);
}

// ── Supply Chain ─────────────────────────────────────────

export async function getSuppliers(buyerId: string): Promise<SupplyChainLink[]> {
  return query<SupplyChainLink>(
    "SELECT * FROM supply_chain_links WHERE buyer_id = ? AND status = 'active'",
    [buyerId]
  );
}

export async function getBuyers(supplierId: string): Promise<SupplyChainLink[]> {
  return query<SupplyChainLink>(
    "SELECT * FROM supply_chain_links WHERE supplier_id = ? AND status = 'active'",
    [supplierId]
  );
}

export async function getSupplyChainByCity(city: string): Promise<SupplyChainLink[]> {
  return query<SupplyChainLink>(
    "SELECT * FROM supply_chain_links WHERE city = ? AND status = 'active'",
    [city]
  );
}

// ── Territory ────────────────────────────────────────────

export async function getTerritoryByAgent(agentId: string): Promise<TerritoryControl[]> {
  return query<TerritoryControl>(
    "SELECT * FROM territory_control WHERE agent_id = ? AND status = 'active'",
    [agentId]
  );
}

export async function getTerritoryBySpot(spotId: string): Promise<TerritoryControl[]> {
  return query<TerritoryControl>(
    "SELECT * FROM territory_control WHERE spot_id = ? AND status = 'active'",
    [spotId]
  );
}

export async function getSpotController(spotId: string): Promise<TerritoryControl | null> {
  return queryOne<TerritoryControl>(
    "SELECT * FROM territory_control WHERE spot_id = ? AND status = 'active' ORDER BY control_pct DESC LIMIT 1",
    [spotId]
  );
}

// ── Market State ─────────────────────────────────────────

export async function getMarketState(city: string, drugType: string): Promise<CityMarketState | null> {
  return queryOne<CityMarketState>(
    'SELECT * FROM city_market_state WHERE city = ? AND drug_type = ?',
    [city, drugType]
  );
}

export async function getCityMarketStates(city: string): Promise<CityMarketState[]> {
  return query<CityMarketState>(
    'SELECT * FROM city_market_state WHERE city = ?',
    [city]
  );
}

export async function updateMarketState(
  city: string, drugType: string,
  fields: Partial<Pick<CityMarketState, 'daily_demand' | 'daily_supply' | 'saturation' | 'price_modifier'>>
): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  await execute(
    `UPDATE city_market_state SET ${sets} WHERE city = ? AND drug_type = ?`,
    [...vals, city, drugType]
  );
}

// ── Bulk Seeding Helpers ─────────────────────────────────

export async function bulkInsertAgents(rows: Record<string, any>[]): Promise<void> {
  if (rows.length === 0) return;
  const cols = Object.keys(rows[0]);
  const placeholders = `(${cols.map(() => '?').join(', ')})`;
  const sql = `INSERT INTO agents (${cols.map(c => `\`${c}\``).join(', ')}) VALUES ${rows.map(() => placeholders).join(', ')}`;
  const vals = rows.flatMap(r => cols.map(c => r[c]));
  await execute(sql, vals);
}

export async function bulkInsertSpots(rows: Record<string, any>[]): Promise<void> {
  if (rows.length === 0) return;
  const cols = Object.keys(rows[0]);
  const placeholders = `(${cols.map(() => '?').join(', ')})`;
  const sql = `INSERT INTO spots (${cols.map(c => `\`${c}\``).join(', ')}) VALUES ${rows.map(() => placeholders).join(', ')}`;
  const vals = rows.flatMap(r => cols.map(c => r[c]));
  await execute(sql, vals);
}

// ── Agent State Helpers ──────────────────────────────────

export async function getAgentsByArchetypeInCity(archetype: string, city: string): Promise<Agent[]> {
  return cachedQuery(`getAgentsByArchetypeInCity:${archetype}:${city}`, () =>
    query<Agent>(
      "SELECT * FROM agents WHERE agent_type = ? AND city = ? AND status = 'active'",
      [archetype, city]
    )
  );
}

export async function getAgentState(agentId: string): Promise<Record<string, any>> {
  const agent = await getAgent(agentId);
  if (!agent?.agent_state) return {};
  return JSON.parse(agent.agent_state);
}

export async function updateAgentState(agentId: string, patch: Record<string, any>): Promise<void> {
  const current = await getAgentState(agentId);
  const merged = { ...current, ...patch };
  await updateAgent(agentId, { agent_state: JSON.stringify(merged) });
}

// ── Connection Helpers ──────────────────────────────────

export async function getConnectionsByAgent(agentId: string): Promise<DrugConnection[]> {
  return query<DrugConnection>(
    "SELECT * FROM drug_connections WHERE agent_id = ? AND status = 'active'",
    [agentId]
  );
}

export async function createConnection(fields: Partial<DrugConnection>): Promise<string> {
  const id = uuid();
  const cols = Object.keys(fields);
  const placeholders = ['id', ...cols].map(() => '?').join(', ');
  const colNames = ['id', ...cols].map(c => `\`${c}\``).join(', ');
  await execute(
    `INSERT INTO drug_connections (${colNames}) VALUES (${placeholders})`,
    [id, ...cols.map(c => (fields as any)[c])]
  );

  // Dual-write: also create a unified connections row
  if (fields.player_id && (fields.agent_id || fields.source_player_id)) {
    try {
      const { createUnifiedConnection } = await import('./connection-queries.js');
      const isPlayerSource = !!fields.source_player_id;
      await createUnifiedConnection({
        entity_a_id: fields.player_id,
        entity_a_type: 'player',
        entity_b_id: isPlayerSource ? fields.source_player_id! : fields.agent_id!,
        entity_b_type: isPlayerSource ? 'player' : 'agent',
        connection_type: 'supplier',
        city: fields.city ?? '',
        trust_score: (fields.reliability_score ?? 50) - 50,
        status: (fields.status as any) ?? 'active',
        formation_type: isPlayerSource ? 'companion' : 'registration',
        metadata: {
          drug_connection_id: id,
          drug_type: fields.drug_type,
          tier: fields.tier ?? 1,
        },
      });
    } catch {
      // Unified table may not exist yet during migrations — silently skip
    }
  }

  return id;
}

export async function burnConnection(connectionId: string): Promise<void> {
  await execute(
    "UPDATE drug_connections SET status = 'burned' WHERE id = ?",
    [connectionId]
  );
}

// ── Connection Offers (P2P Trading) ────────────────────────

export async function createConnectionOffer(fields: {
  offerer_id: string;
  target_id: string;
  drug_type: string;
  price_per_unit: number;
  message?: string;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO connection_offers (id, offerer_id, target_id, drug_type, price_per_unit, message, status, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', datetime('now', '+24 hours'))`,
    [id, fields.offerer_id, fields.target_id, fields.drug_type, fields.price_per_unit, fields.message ?? null]
  );
  return id;
}

export async function getConnectionOffer(id: string): Promise<any | null> {
  return queryOne<any>('SELECT * FROM connection_offers WHERE id = ?', [id]);
}

export async function getPendingOffersForPlayer(playerId: string): Promise<any[]> {
  return query<any>(
    `SELECT co.*, COALESCE(p.street_name, p.username) AS offerer_name
     FROM connection_offers co
     LEFT JOIN players p ON co.offerer_id = p.id
     WHERE co.target_id = ? AND co.status = 'pending' AND co.expires_at > datetime('now')
     ORDER BY co.created_at DESC`,
    [playerId]
  );
}

export async function getOutgoingOffers(playerId: string): Promise<any[]> {
  return query<any>(
    `SELECT co.*, COALESCE(p.street_name, p.username) AS target_name
     FROM connection_offers co
     LEFT JOIN players p ON co.target_id = p.id
     WHERE co.offerer_id = ? AND co.status = 'pending'
     ORDER BY co.created_at DESC`,
    [playerId]
  );
}

export async function updateConnectionOffer(id: string, status: 'accepted' | 'rejected' | 'expired'): Promise<void> {
  await execute(
    "UPDATE connection_offers SET status = ?, updated_at = datetime('now') WHERE id = ?",
    [status, id]
  );
}

export async function getPlayersInCity(city: string, excludeId?: string): Promise<any[]> {
  let sql = `SELECT id, COALESCE(street_name, username) AS name, street_name, city, street_reputation, status,
             current_location_type, current_location_id, companion_player_id, boss_player_id, player_role
             FROM players
             WHERE city = ? AND status = 'active' AND is_alive = 1`;
  const params: any[] = [city];
  if (excludeId) {
    sql += ' AND id != ?';
    params.push(excludeId);
  }
  return query<any>(sql, params);
}

// ── Crew Helpers ────────────────────────────────────────

export async function getCrewByAgent(agentId: string): Promise<CrewMember[]> {
  return query<CrewMember>(
    "SELECT * FROM crew_members WHERE agent_id = ? AND status = 'active'",
    [agentId]
  );
}

export async function updateCrewMember(id: string, fields: Partial<CrewMember>): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  await execute(`UPDATE crew_members SET ${sets} WHERE id = ?`, [...vals, id]);
}

export async function createCrewMember(fields: Partial<CrewMember>): Promise<string> {
  const id = uuid();
  const cols = Object.keys(fields);
  const placeholders = ['id', ...cols].map(() => '?').join(', ');
  const colNames = ['id', ...cols].map(c => `\`${c}\``).join(', ');
  await execute(
    `INSERT INTO crew_members (${colNames}) VALUES (${placeholders})`,
    [id, ...cols.map(c => (fields as any)[c])]
  );
  return id;
}

// ── Territory Helpers ───────────────────────────────────

export async function updateTerritoryControl(id: string, fields: Partial<TerritoryControl>): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  await execute(`UPDATE territory_control SET ${sets} WHERE id = ?`, [...vals, id]);
}

export async function createTerritoryControl(fields: Partial<TerritoryControl>): Promise<string> {
  const id = uuid();
  const cols = Object.keys(fields);
  const placeholders = ['id', ...cols].map(() => '?').join(', ');
  const colNames = ['id', ...cols].map(c => `\`${c}\``).join(', ');
  await execute(
    `INSERT INTO territory_control (${colNames}) VALUES (${placeholders})`,
    [id, ...cols.map(c => (fields as any)[c])]
  );
  return id;
}

// ── Venue Helpers ───────────────────────────────────────

export async function getVenuesByAgent(agentId: string): Promise<Venue[]> {
  return query<Venue>(
    "SELECT * FROM venues WHERE manager_id = ? AND status = 'open'",
    [agentId]
  );
}

export async function updateVenue(id: string, fields: Partial<Venue>): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  await execute(`UPDATE venues SET ${sets} WHERE id = ?`, [...vals, id]);
}

// ── Prison Helpers ──────────────────────────────────────

export async function getPrisonCasesByPlayer(playerId: string): Promise<PrisonCase[]> {
  return query<PrisonCase>(
    "SELECT * FROM prison_cases WHERE player_id = ? AND stage != 'resolved' ORDER BY created_at DESC",
    [playerId]
  );
}

// ── Bulk Market / Agent Queries ─────────────────────────

export async function getAllMarketStates(): Promise<CityMarketState[]> {
  return query<CityMarketState>('SELECT * FROM city_market_state');
}

export async function getAllActiveAgents(): Promise<Agent[]> {
  return cachedQuery('getAllActiveAgents', () =>
    query<Agent>("SELECT * FROM agents WHERE status = 'active'")
  );
}

export async function getAllActiveCrew(): Promise<CrewMember[]> {
  return cachedQuery('getAllActiveCrew', () =>
    query<CrewMember>("SELECT * FROM crew_members WHERE status = 'active'")
  );
}

export async function getAllActiveVenues(): Promise<Venue[]> {
  return query<Venue>("SELECT * FROM venues WHERE status = 'open'");
}

// ── Bulk Helpers ──────────────────────────────────────────

export async function purgeOldEvents(olderThanHours: number = 24): Promise<number> {
  const result = await execute(
    "DELETE FROM event_queue WHERE status IN ('complete', 'failed') AND resolved_at < datetime('now', '-' || ? || ' hours')",
    [olderThanHours]
  );
  return result.affectedRows;
}

// ── Player Assets ──────────────────────────────────────

export async function getPlayerAssets(playerId: string): Promise<PlayerAsset[]> {
  return query<PlayerAsset>(
    "SELECT * FROM player_assets WHERE player_id = ? AND status = 'owned'",
    [playerId]
  );
}

export async function getPlayerAssetsByCity(playerId: string, city: string): Promise<PlayerAsset[]> {
  return query<PlayerAsset>(
    "SELECT * FROM player_assets WHERE player_id = ? AND city = ? AND status = 'owned'",
    [playerId, city]
  );
}

export async function getPlayerAsset(id: string): Promise<PlayerAsset | null> {
  return queryOne<PlayerAsset>('SELECT * FROM player_assets WHERE id = ?', [id]);
}

export async function createPlayerAsset(fields: Omit<PlayerAsset, 'id' | 'acquired_at'>): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO player_assets (id, player_id, asset_category, asset_name, asset_subtype, city, purchase_price, current_value, paid_with, condition_pct, is_visible, is_seizable, status, operational_role, heat_generated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, fields.player_id, fields.asset_category, fields.asset_name, fields.asset_subtype,
      fields.city, fields.purchase_price, fields.current_value, fields.paid_with,
      fields.condition_pct, fields.is_visible ? 1 : 0, fields.is_seizable ? 1 : 0,
      fields.status, fields.operational_role, fields.heat_generated,
    ]
  );
  return id;
}

export async function updatePlayerAsset(id: string, fields: Partial<PlayerAsset>): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  await execute(`UPDATE player_assets SET ${sets} WHERE id = ?`, [...vals, id]);
}

export async function getVisibleAssetValue(playerId: string): Promise<number> {
  const row = await queryOne<{ total: number }>(
    "SELECT COALESCE(SUM(current_value), 0) AS total FROM player_assets WHERE player_id = ? AND status = 'owned' AND is_visible = 1",
    [playerId]
  );
  return row?.total ?? 0;
}

export async function getTotalAssetValue(playerId: string): Promise<number> {
  const row = await queryOne<{ total: number }>(
    "SELECT COALESCE(SUM(current_value), 0) AS total FROM player_assets WHERE player_id = ? AND status = 'owned'",
    [playerId]
  );
  return row?.total ?? 0;
}

export async function getSeizableAssets(playerId: string): Promise<PlayerAsset[]> {
  return query<PlayerAsset>(
    "SELECT * FROM player_assets WHERE player_id = ? AND status = 'owned' AND is_seizable = 1 ORDER BY current_value DESC",
    [playerId]
  );
}

// ── Property Cash ───────────────────────────────────────

export async function getPropertyCash(playerPropertyId: string): Promise<PropertyCash | null> {
  const rows = await query<PropertyCash>(
    'SELECT * FROM property_cash WHERE property_asset_id = ?',
    [playerPropertyId]
  );
  return rows[0] ?? null;
}

export async function getPlayerCashDistribution(playerId: string): Promise<PropertyCash[]> {
  return query<PropertyCash>(
    'SELECT pc.*, pa.asset_name, pa.city, pa.operational_role FROM property_cash pc JOIN player_assets pa ON pc.property_asset_id = pa.id WHERE pc.player_id = ? AND pa.status = \'owned\'',
    [playerId]
  );
}

export async function getTotalStashedCash(playerId: string): Promise<number> {
  const rows = await query<{ total: number }>(
    'SELECT COALESCE(SUM(amount), 0) as total FROM property_cash WHERE player_id = ?',
    [playerId]
  );
  return Number(rows[0]?.total ?? 0);
}

export async function stashCash(playerId: string, propertyAssetId: string, amount: number): Promise<void> {
  const id = uuid();
  await execute(
    `INSERT INTO property_cash (id, player_id, property_asset_id, amount)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(player_id, property_asset_id) DO UPDATE SET amount = amount + ?, updated_at = datetime('now')`,
    [id, playerId, propertyAssetId, amount, amount]
  );
}

export async function retrieveCash(propertyAssetId: string, amount: number): Promise<void> {
  await execute(
    "UPDATE property_cash SET amount = MAX(0, amount - ?), updated_at = datetime('now') WHERE property_asset_id = ?",
    [amount, propertyAssetId]
  );
}

export async function getPropertyCashByProperty(propertyAssetId: string): Promise<number> {
  const rows = await query<{ amount: number }>(
    'SELECT COALESCE(amount, 0) as amount FROM property_cash WHERE property_asset_id = ?',
    [propertyAssetId]
  );
  return Number(rows[0]?.amount ?? 0);
}

// ── Street Intel (The Ear) ──────────────────────────────

export async function getActiveIntel(playerId: string): Promise<StreetIntel[]> {
  return query<StreetIntel>(
    "SELECT * FROM street_intel WHERE player_id = ? AND expires_at > datetime('now') ORDER BY discovered_at DESC",
    [playerId]
  );
}

export async function getActiveIntelByCity(playerId: string, city: string): Promise<StreetIntel[]> {
  // Dedup by title+detail — identical intel entries pile up from per-tick generation
  // Keep only the most recent entry per unique title+detail combo, cap at 50
  return query<StreetIntel>(
    `SELECT si.* FROM street_intel si
     INNER JOIN (
       SELECT MAX(id) as max_id FROM street_intel
       WHERE player_id = ? AND city = ? AND expires_at > datetime('now')
       GROUP BY title, detail
     ) dedup ON si.id = dedup.max_id
     ORDER BY si.discovered_at DESC
     LIMIT 50`,
    [playerId, city]
  );
}

export async function getActiveIntelCount(playerId: string, city?: string): Promise<number> {
  const sql = city
    ? "SELECT COUNT(*) AS cnt FROM street_intel WHERE player_id = ? AND city = ? AND expires_at > datetime('now')"
    : "SELECT COUNT(*) AS cnt FROM street_intel WHERE player_id = ? AND expires_at > datetime('now')";
  const params = city ? [playerId, city] : [playerId];
  const row = await queryOne<{ cnt: number }>(sql, params);
  return row?.cnt ?? 0;
}

export async function createIntel(fields: Omit<StreetIntel, 'id' | 'discovered_at' | 'is_read' | 'is_acted_on' | 'entity_type' | 'agent_id' | 'recipient_role'> & {
  entity_type?: 'player' | 'agent'; agent_id?: string | null; recipient_role?: string | null;
}): Promise<string> {
  const id = uuid();
  // Only include entity_type/agent_id/recipient_role columns if provided (migration 039 adds them)
  const hasExtendedCols = fields.entity_type !== undefined || fields.agent_id !== undefined || fields.recipient_role !== undefined;
  if (hasExtendedCols) {
    await execute(
      `INSERT INTO street_intel (id, player_id, entity_type, agent_id, recipient_role, intel_category, intel_type, city, title, detail, data, source_ring, accuracy, modifier_value, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, fields.player_id, fields.entity_type ?? 'player', fields.agent_id ?? null,
        fields.recipient_role ?? null, fields.intel_category, fields.intel_type, fields.city,
        fields.title, fields.detail, fields.data, fields.source_ring, fields.accuracy,
        fields.modifier_value, fields.expires_at,
      ]
    );
  } else {
    await execute(
      `INSERT INTO street_intel (id, player_id, intel_category, intel_type, city, title, detail, data, source_ring, accuracy, modifier_value, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, fields.player_id, fields.intel_category, fields.intel_type, fields.city,
        fields.title, fields.detail, fields.data, fields.source_ring, fields.accuracy,
        fields.modifier_value, fields.expires_at,
      ]
    );
  }
  return id;
}

export async function markIntelRead(id: string): Promise<void> {
  await execute("UPDATE street_intel SET is_read = 1 WHERE id = ?", [id]);
}

export async function markIntelActedOn(id: string): Promise<void> {
  await execute("UPDATE street_intel SET is_acted_on = 1 WHERE id = ?", [id]);
}

export async function expireOldIntel(): Promise<number> {
  const result = await execute(
    "DELETE FROM street_intel WHERE expires_at < datetime('now')",
    []
  );
  return result.affectedRows;
}

// ── Agent Intel (Ear Overhaul) ──────────────────────────────

export async function createAgentIntel(fields: {
  agent_id: string; recipient_role: string; intel_category: string; intel_type: string;
  city: string; title: string; detail: string | null; data: string | null;
  source_ring: string; accuracy: number; modifier_value: number | null; expires_at: Date;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO street_intel (id, player_id, entity_type, agent_id, recipient_role,
       intel_category, intel_type, city, title, detail, data, source_ring, accuracy, modifier_value, expires_at)
     VALUES (?, NULL, 'agent', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, fields.agent_id, fields.recipient_role, fields.intel_category, fields.intel_type,
      fields.city, fields.title, fields.detail, fields.data, fields.source_ring,
      fields.accuracy, fields.modifier_value, fields.expires_at,
    ]
  );
  return id;
}

export async function getActiveAgentIntel(agentId: string): Promise<StreetIntel[]> {
  return query<StreetIntel>(
    "SELECT * FROM street_intel WHERE agent_id = ? AND entity_type = 'agent' AND expires_at > datetime('now') ORDER BY discovered_at DESC",
    [agentId]
  );
}

export async function getActiveAgentIntelByCity(agentId: string, city: string): Promise<StreetIntel[]> {
  return query<StreetIntel>(
    "SELECT * FROM street_intel WHERE agent_id = ? AND entity_type = 'agent' AND city = ? AND expires_at > datetime('now') ORDER BY discovered_at DESC",
    [agentId, city]
  );
}

export async function getAmbientCityIntel(city: string): Promise<StreetIntel[]> {
  return query<StreetIntel>(
    "SELECT * FROM street_intel WHERE city = ? AND source_ring = 'ambient' AND expires_at > datetime('now') ORDER BY discovered_at DESC LIMIT 5",
    [city]
  );
}

// ── Users (Auth) ──────────────────────────────────────────

export async function getUserByEmail(email: string): Promise<User | null> {
  return queryOne<User>('SELECT * FROM users WHERE email = ?', [email]);
}

export async function getUserById(id: string): Promise<User | null> {
  return queryOne<User>('SELECT * FROM users WHERE id = ?', [id]);
}

export async function getUserByPlayerId(playerId: string): Promise<User | null> {
  return queryOne<User>('SELECT * FROM users WHERE player_id = ?', [playerId]);
}

export async function createUser(email: string, passwordHash: string): Promise<string> {
  const id = uuid();
  await execute(
    'INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)',
    [id, email, passwordHash]
  );
  return id;
}

export async function linkUserToPlayer(userId: string, playerId: string): Promise<void> {
  await execute('UPDATE users SET player_id = ? WHERE id = ?', [playerId, userId]);
}

// ── Player Creation ──────────────────────────────────────

export async function createPlayer(fields: {
  username: string;
  street_name: string;
  city: string;
  drug_focus: string;
  cash_dirty: number;
  lifestyle_tier: string;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO players (id, username, street_name, city, starting_city, drug_focus, cash_dirty, lifestyle_tier)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, fields.username, fields.street_name, fields.city, fields.city, fields.drug_focus, fields.cash_dirty, fields.lifestyle_tier]
  );
  return id;
}

// ── Phone Messages ──────────────────────────────────────

export async function getMessages(playerId: string, agentId: string, limit: number = 50): Promise<PhoneMessage[]> {
  return query<PhoneMessage>(
    `SELECT * FROM phone_messages
     WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)
     ORDER BY created_at DESC LIMIT ?`,
    [playerId, agentId, agentId, playerId, limit]
  );
}

export async function getUnreadMessages(playerId: string): Promise<PhoneMessage[]> {
  return query<PhoneMessage>(
    "SELECT * FROM phone_messages WHERE to_id = ? AND to_type = 'player' AND is_read = 0 ORDER BY created_at DESC",
    [playerId]
  );
}

export async function sendMessage(fromId: string, fromType: 'player' | 'agent', toId: string, toType: 'player' | 'agent', content: string): Promise<string> {
  const id = uuid();
  await execute(
    'INSERT INTO phone_messages (id, from_id, to_id, from_type, to_type, content) VALUES (?, ?, ?, ?, ?, ?)',
    [id, fromId, toId, fromType, toType, content]
  );
  return id;
}

export async function markMessagesRead(playerId: string, agentId: string): Promise<void> {
  await execute(
    "UPDATE phone_messages SET is_read = 1 WHERE to_id = ? AND from_id = ? AND is_read = 0",
    [playerId, agentId]
  );
}

export async function getPlayerContacts(playerId: string): Promise<{ agent_id: string; last_message_at: Date }[]> {
  return query<{ agent_id: string; last_message_at: Date }>(
    `SELECT
       CASE WHEN from_id = ? THEN to_id ELSE from_id END AS agent_id,
       MAX(created_at) AS last_message_at
     FROM phone_messages
     WHERE from_id = ? OR to_id = ?
     GROUP BY agent_id
     ORDER BY last_message_at DESC`,
    [playerId, playerId, playerId]
  );
}

// ── Player-to-Player Messages ───────────────────────────

export async function getPlayerToPlayerMessages(
  playerAId: string, playerBId: string, limit: number = 50,
): Promise<PhoneMessage[]> {
  return query<PhoneMessage>(
    `SELECT * FROM phone_messages
     WHERE ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))
       AND from_type = 'player' AND to_type = 'player'
     ORDER BY created_at DESC LIMIT ?`,
    [playerAId, playerBId, playerBId, playerAId, limit]
  );
}

export async function markPlayerMessagesRead(
  recipientId: string, senderId: string,
): Promise<void> {
  await execute(
    "UPDATE phone_messages SET is_read = 1 WHERE to_id = ? AND from_id = ? AND to_type = 'player' AND is_read = 0",
    [recipientId, senderId]
  );
}

// ── SMS Rate Limiting Queries ───────────────────────────

/** Count messages sent by a player today (all contacts) */
export async function getPlayerMessageCountToday(playerId: string): Promise<number> {
  const rows = await query<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM phone_messages
     WHERE from_id = ? AND from_type = 'player' AND created_at >= date('now')`,
    [playerId],
  );
  return rows[0]?.cnt ?? 0;
}

/** Count messages sent by a player to a specific contact today */
export async function getPlayerMessageCountToContactToday(
  playerId: string, contactId: string,
): Promise<number> {
  const rows = await query<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM phone_messages
     WHERE from_id = ? AND to_id = ? AND from_type = 'player' AND created_at >= date('now')`,
    [playerId, contactId],
  );
  return rows[0]?.cnt ?? 0;
}

/** Get timestamp of last message from player to a specific contact */
export async function getLastMessageToContact(
  playerId: string, contactId: string,
): Promise<Date | null> {
  const rows = await query<{ created_at: Date }>(
    `SELECT created_at FROM phone_messages
     WHERE from_id = ? AND to_id = ? AND from_type = 'player'
     ORDER BY created_at DESC LIMIT 1`,
    [playerId, contactId],
  );
  return rows[0]?.created_at ?? null;
}

export async function getPlayerDealerContacts(playerId: string): Promise<Array<{
  id: string; name: string; street_name: string | null; trust_score: number;
  status: string; city: string | null; is_ai_dealer: boolean;
  last_message_at: Date | null; unread_count: number;
}>> {
  // Get all known dealers via relationships
  const relationships = await getPlayerRelationships(playerId);
  const results: Array<{
    id: string; name: string; street_name: string | null; trust_score: number;
    status: string; city: string | null; is_ai_dealer: boolean;
    last_message_at: Date | null; unread_count: number;
  }> = [];

  for (const rel of relationships) {
    const otherId = rel.player_a_id === playerId ? rel.player_b_id : rel.player_a_id;
    const other = await getPlayer(otherId);
    if (!other || !other.is_alive) continue;

    // Get last message time between these two players
    const lastMsg = await queryOne<{ last_message_at: Date }>(
      `SELECT MAX(created_at) AS last_message_at FROM phone_messages
       WHERE ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))
         AND from_type = 'player' AND to_type = 'player'`,
      [playerId, otherId, otherId, playerId]
    );

    // Get unread count from this player
    const unreadRow = await queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM phone_messages
       WHERE to_id = ? AND from_id = ? AND to_type = 'player' AND from_type = 'player' AND is_read = 0`,
      [playerId, otherId]
    );

    results.push({
      id: otherId,
      name: other.street_name ?? other.username,
      street_name: other.street_name,
      trust_score: rel.trust_score,
      status: rel.status,
      city: other.city,
      is_ai_dealer: !!other.is_ai_dealer,
      last_message_at: lastMsg?.last_message_at ?? null,
      unread_count: unreadRow?.cnt ?? 0,
    });
  }

  return results;
}

// ── Travel ──────────────────────────────────────────────

export async function createTravel(fields: {
  player_id: string;
  from_city: string;
  to_city: string;
  method: 'drive' | 'fly' | 'amtrak' | 'greyhound' | 'border_crossing';
  departs_at: Date;
  arrives_at: Date;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO travel (id, player_id, from_city, to_city, method, departs_at, arrives_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, fields.player_id, fields.from_city, fields.to_city, fields.method, fields.departs_at, fields.arrives_at]
  );
  return id;
}

export async function getActiveTravel(playerId: string): Promise<Travel | null> {
  return queryOne<Travel>(
    "SELECT * FROM travel WHERE player_id = ? AND status = 'in_transit' ORDER BY created_at DESC LIMIT 1",
    [playerId]
  );
}

export async function completeTravel(id: string): Promise<void> {
  await execute("UPDATE travel SET status = 'arrived' WHERE id = ?", [id]);
}

export async function getArrivedTravels(now?: Date): Promise<Travel[]> {
  if (now) {
    return query<Travel>(
      "SELECT * FROM travel WHERE status = 'in_transit' AND arrives_at <= ?",
      [now]
    );
  }
  return query<Travel>(
    "SELECT * FROM travel WHERE status = 'in_transit' AND arrives_at <= datetime('now')"
  );
}

// ── Inventory Mutations ─────────────────────────────────

export async function addInventory(fields: {
  player_id: string;
  drug_type: string;
  quantity: number;
  unit: string;
  buy_price_per_unit: number;
  connection_tier: number;
  stash_location?: string;
  purity?: number;
  producer_id?: string;
  stamp_id?: string;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO player_inventory (id, player_id, drug_type, quantity, unit, buy_price_per_unit, connection_tier, stash_location, purity, producer_id, stamp_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, fields.player_id, fields.drug_type, fields.quantity, fields.unit,
     fields.buy_price_per_unit, fields.connection_tier, fields.stash_location ?? null,
     fields.purity ?? 100.00, fields.producer_id ?? null, fields.stamp_id ?? null]
  );
  return id;
}

export async function reduceInventory(id: string, quantity: number): Promise<void> {
  await execute(
    'UPDATE player_inventory SET quantity = MAX(0, quantity - ?) WHERE id = ?',
    [quantity, id]
  );
}

// ── Supplier Lookup ────────────────────────────────────

export async function getSuppliersInCity(city: string, drugType?: string): Promise<Agent[]> {
  if (drugType) {
    return query<Agent>(
      `SELECT a.* FROM agents a
       WHERE a.agent_type = 'supplier' AND a.city = ? AND a.status = 'active'
       AND json_extract(a.agent_state, '$.drug_focus') = ?`,
      [city, drugType]
    );
  }
  return query<Agent>(
    "SELECT * FROM agents WHERE agent_type = 'supplier' AND city = ? AND status = 'active'",
    [city]
  );
}

export async function getPublicSpotsInCity(city: string, limit: number = 5): Promise<Spot[]> {
  return query<Spot>(
    "SELECT * FROM spots WHERE city = ? AND status = 'active' AND visibility = 'public' ORDER BY RANDOM() LIMIT ?",
    [city, limit]
  );
}

// ── Faction Standing Upsert ────────────────────────────

export async function upsertFactionStanding(playerId: string, city: string, standingDelta: number): Promise<void> {
  const id = uuid();
  await execute(
    `INSERT INTO faction_connections (id, player_id, city, standing, last_interaction)
     VALUES (?, ?, ?, MAX(0, ?), datetime('now'))
     ON CONFLICT(player_id, city) DO UPDATE SET
       standing = MAX(0, MIN(100, standing + ?)),
       last_interaction = datetime('now')`,
    [id, playerId, city, standingDelta, standingDelta]
  );
}

// ── Prison Case Creation ──────────────────────────────

export async function createPrisonCase(fields: {
  player_id: string;
  arresting_agent_id: string | null;
  charges: string;
  drug_type: string | null;
  charge_severity: 'misdemeanor' | 'felony' | 'federal';
  case_strength: number;
  base_sentence_days: number;
  bail_amount: number;
  prior_convictions: number;
  // Phase 4 fields
  court_type?: 'municipal' | 'federal';
  bail_type?: 'ror' | 'cash' | 'denied' | null;
  arrest_visibility?: 'quiet' | 'public';
  snitch_source_case_id?: string | null;
  lawyer_tier?: number;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO prison_cases (id, player_id, arresting_agent_id, charges, drug_type, charge_severity, case_strength, base_sentence_days, bail_amount, prior_convictions, court_type, bail_type, arrest_visibility, snitch_source_case_id, lawyer_tier, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, fields.player_id, fields.arresting_agent_id, fields.charges,
      fields.drug_type, fields.charge_severity, fields.case_strength,
      fields.base_sentence_days, fields.bail_amount, fields.prior_convictions,
      fields.court_type ?? 'municipal',
      fields.bail_type ?? 'cash',
      fields.arrest_visibility ?? 'public',
      fields.snitch_source_case_id ?? null,
      fields.lawyer_tier ?? 1,
      await (async () => { try { const { getVirtualNow } = await import('../sim/sim-clock.js'); return new Date(getVirtualNow()); } catch { return new Date(); } })(),
    ]
  );
  return id;
}

// ── Venue Purchase ─────────────────────────────────────

export async function getVenuesInCity(city: string): Promise<Venue[]> {
  return query<Venue>(
    "SELECT * FROM venues WHERE city = ? AND status = 'open'",
    [city]
  );
}

export async function getAvailableVenues(city: string): Promise<Venue[]> {
  return query<Venue>(
    "SELECT * FROM venues WHERE city = ? AND player_id IS NULL AND status = 'open'",
    [city]
  );
}

export async function createVenue(fields: Partial<Venue>): Promise<string> {
  const id = uuid();
  const cols = Object.keys(fields);
  const placeholders = ['id', ...cols].map(() => '?').join(', ');
  const colNames = ['id', ...cols].map(c => `\`${c}\``).join(', ');
  await execute(
    `INSERT INTO venues (${colNames}) VALUES (${placeholders})`,
    [id, ...cols.map(c => (fields as any)[c])]
  );
  return id;
}

// ── Shipping ──────────────────────────────────────────────

export async function createShipment(fields: {
  player_id: string;
  method: string;
  from_city: string;
  to_city: string;
  drug_type: string;
  quantity: number;
  cost: number;
  departs_at: Date;
  arrives_at: Date;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO shipping (id, player_id, method, from_city, to_city, drug_type, quantity, cost, status, departs_at, arrives_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'in_transit', ?, ?)`,
    [id, fields.player_id, fields.method, fields.from_city, fields.to_city,
     fields.drug_type, fields.quantity, fields.cost, fields.departs_at, fields.arrives_at]
  );
  return id;
}

export async function getActiveShipments(playerId: string): Promise<any[]> {
  return query(
    "SELECT * FROM shipping WHERE player_id = ? AND status = 'in_transit'",
    [playerId]
  );
}

export async function getArrivedShipments(now?: Date): Promise<any[]> {
  if (now) {
    return query(
      "SELECT * FROM shipping WHERE status = 'in_transit' AND arrives_at <= ?",
      [now]
    );
  }
  return query(
    "SELECT * FROM shipping WHERE status = 'in_transit' AND arrives_at <= datetime('now')"
  );
}

export async function completeShipment(id: string, status: 'delivered' | 'intercepted'): Promise<void> {
  await execute(
    "UPDATE shipping SET status = ? WHERE id = ?",
    [status, id]
  );
}

// ── Leaderboard ──────────────────────────────────────────

export async function getLeaderboard(limit: number = 50): Promise<{
  id: string; street_name: string | null; city: string | null;
  visible_value: number; cash_clean: number; status: string; is_alive: boolean;
}[]> {
  return query(
    `SELECT p.id, p.street_name, p.city, p.cash_clean, p.status, p.is_alive,
       COALESCE(SUM(CASE WHEN a.is_visible = 1 AND a.status = 'owned' THEN a.current_value ELSE 0 END), 0) AS visible_value
     FROM players p
     LEFT JOIN player_assets a ON a.player_id = p.id
     WHERE p.is_alive = 1
     GROUP BY p.id
     ORDER BY visible_value DESC, p.cash_clean DESC
     LIMIT ?`,
    [limit]
  );
}

// ── Hits ─────────────────────────────────────────────────

export async function createHit(fields: {
  orderer_id: string; target_id: string; hitman_id: string;
  cost: number; success_prob: number;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO hits (id, orderer_id, target_id, hitman_id, cost, success_prob, status)
     VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
    [id, fields.orderer_id, fields.target_id, fields.hitman_id, fields.cost, fields.success_prob]
  );
  return id;
}

export async function getHitmanInCity(city: string): Promise<Agent | null> {
  return queryOne<Agent>(
    "SELECT * FROM agents WHERE agent_type = 'hitman' AND city = ? AND status = 'active' AND (agent_state IS NULL OR json_extract(agent_state, '$.active_contract') IS NULL) LIMIT 1",
    [city]
  );
}

// ── Delegation ───────────────────────────────────────────

export async function getDelegations(playerId: string): Promise<CrewMember[]> {
  return query<CrewMember>(
    "SELECT * FROM crew_members WHERE player_id = ? AND status = 'active' AND current_delegation IS NOT NULL",
    [playerId]
  );
}

// ── Prison Gameplay ──────────────────────────────────────

export async function adjustCommissary(playerId: string, delta: number): Promise<void> {
  await execute(
    'UPDATE players SET commissary_balance = MAX(0, commissary_balance + ?) WHERE id = ?',
    [delta, playerId]
  );
}

// ── Available Crew Agents ──────────────────────────────

export async function getAvailableCrewAgents(city: string): Promise<Agent[]> {
  return query<Agent>(
    "SELECT * FROM agents WHERE agent_type = 'crew_member' AND city = ? AND status = 'active' AND primary_player_id IS NULL",
    [city]
  );
}

// ── Spot Discovery ──────────────────────────────────────

export async function getDiscoveredSpots(playerId: string, city?: string): Promise<Spot[]> {
  if (city) {
    return query<Spot>(
      `SELECT s.* FROM spots s
       JOIN player_spot_discovery d ON d.spot_id = s.id
       WHERE d.player_id = ? AND s.city = ? AND s.status = 'active'`,
      [playerId, city]
    );
  }
  return query<Spot>(
    `SELECT s.* FROM spots s
     JOIN player_spot_discovery d ON d.spot_id = s.id
     WHERE d.player_id = ? AND s.status = 'active'`,
    [playerId]
  );
}

export async function discoverSpot(playerId: string, spotId: string): Promise<void> {
  const id = uuid();
  await execute(
    'INSERT OR IGNORE INTO player_spot_discovery (id, player_id, spot_id) VALUES (?, ?, ?)',
    [id, playerId, spotId]
  );
}

export async function hasDiscoveredSpot(playerId: string, spotId: string): Promise<boolean> {
  const row = await queryOne<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM player_spot_discovery WHERE player_id = ? AND spot_id = ?',
    [playerId, spotId]
  );
  return (row?.cnt ?? 0) > 0;
}

// ── Dead/Arrested Key Agents ──────────────────────────────

export async function getDeadOrArrestedKeyAgents(): Promise<Agent[]> {
  return query<Agent>(
    "SELECT * FROM agents WHERE status IN ('dead', 'arrested') AND agent_type IN ('crime_boss', 'supplier', 'cop')",
    []
  );
}

/** Get ALL dead or arrested agents across all types (for universal respawn) */
export async function getDeadOrArrestedAgents(): Promise<Agent[]> {
  return query<Agent>(
    "SELECT * FROM agents WHERE status IN ('dead', 'arrested')",
    []
  );
}

// ── Faction Standing Update ──────────────────────────────

export async function updateFactionStanding(id: string, standing: number): Promise<void> {
  await execute(
    'UPDATE faction_connections SET standing = ? WHERE id = ?',
    [standing, id]
  );
}

// ── Event Query Helpers ──────────────────────────────────

export async function getPendingEventsByType(eventType: string): Promise<EventQueue[]> {
  return query<EventQueue>(
    "SELECT * FROM event_queue WHERE event_type = ? AND status = 'pending' AND scheduled_at <= datetime('now')",
    [eventType]
  );
}

export async function getRecentlyCompletedEvents(limit: number = 50): Promise<EventQueue[]> {
  return query<EventQueue>(
    `SELECT * FROM event_queue
     WHERE status = 'complete'
       AND resolved_at >= datetime('now', '-10 minutes')
       AND (outcome IS NULL OR json_extract(outcome, '$.cascaded') IS NULL)
     ORDER BY resolved_at ASC
     LIMIT ?`,
    [limit]
  );
}

/** Get recent events of a specific type targeting a player (within last N ticks) */
export async function getRecentEventsByType(playerId: string, eventType: string, tickWindow: number = 336): Promise<EventQueue[]> {
  // Each tick ≈ 30 game-minutes, tickWindow defaults to 7 days (336 ticks)
  const hoursAgo = Math.ceil(tickWindow * 0.5); // 30 min per tick
  return query<EventQueue>(
    `SELECT * FROM event_queue
     WHERE event_type = ?
       AND target_player_id = ?
       AND created_at >= datetime('now', '-' || ? || ' hours')
     ORDER BY created_at DESC`,
    [eventType, playerId, hoursAgo]
  );
}

export async function getEventSourceChain(eventId: string): Promise<string | null> {
  const row = await queryOne<EventQueue>(
    'SELECT source_event_id FROM event_queue WHERE id = ?',
    [eventId]
  );
  return row?.source_event_id ?? null;
}

// ── Prison Case Creation (from cop arrest tool) ──────────

export async function createPrisonCaseBasic(fields: {
  player_id: string;
  arresting_agent_id: string;
  charges: string;
  charge_severity: string;
  case_strength: number;
  base_sentence_days: number;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO prison_cases (id, player_id, arresting_agent_id, charges, charge_severity, stage, case_strength, base_sentence_days, created_at)
     VALUES (?, ?, ?, ?, ?, 'arraignment', ?, ?, ?)`,
    [id, fields.player_id, fields.arresting_agent_id, fields.charges, fields.charge_severity, fields.case_strength, fields.base_sentence_days, await (async () => { try { const { getVirtualNow } = await import('../sim/sim-clock.js'); return new Date(getVirtualNow()); } catch { return new Date(); } })()]
  );
  return id;
}

// ── AI Dealer Slots ─────────────────────────────────────

export async function getAIDealerSlots(): Promise<any[]> {
  return query('SELECT * FROM ai_dealer_slots ORDER BY slot_index');
}

export async function getAIDealerSlot(slotIndex: number): Promise<any | null> {
  return queryOne('SELECT * FROM ai_dealer_slots WHERE slot_index = ?', [slotIndex]);
}

export async function upsertAIDealerSlot(fields: {
  slot_index: number;
  player_id?: string | null;
  persona_hash?: string | null;
  lineage_id?: string | null;
  spawned_at?: Date | null;
  died_at?: Date | null;
  death_cause?: string | null;
  respawn_at?: Date | null;
  achievement_tier?: string;
}): Promise<void> {
  await execute(
    `INSERT INTO ai_dealer_slots (slot_index, player_id, persona_hash, lineage_id, spawned_at, died_at, death_cause, respawn_at, achievement_tier)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(slot_index) DO UPDATE SET
       player_id = excluded.player_id,
       persona_hash = excluded.persona_hash,
       lineage_id = excluded.lineage_id,
       spawned_at = excluded.spawned_at,
       died_at = excluded.died_at,
       death_cause = excluded.death_cause,
       respawn_at = excluded.respawn_at,
       achievement_tier = excluded.achievement_tier`,
    [
      fields.slot_index, fields.player_id ?? null, fields.persona_hash ?? null,
      fields.lineage_id ?? null, fields.spawned_at ?? null, fields.died_at ?? null,
      fields.death_cause ?? null, fields.respawn_at ?? null, fields.achievement_tier ?? 'street',
    ]
  );
}

export async function updateAIDealerSlot(slotIndex: number, fields: Record<string, any>): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => fields[k]);
  await execute(`UPDATE ai_dealer_slots SET ${sets} WHERE slot_index = ?`, [...vals, slotIndex]);
}

// ── AI Lineage ──────────────────────────────────────────

export async function createLineageRecord(fields: {
  dynasty_id: string;
  generation: number;
  player_id: string;
  predecessor_player_id?: string | null;
  predecessor_name?: string | null;
  death_cause?: string | null;
  relationship: string;
  inherited_city?: string | null;
  inherited_connections?: number;
  legacy_awareness?: string | null;
  achievement_tier?: string;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO ai_lineage (id, dynasty_id, generation, player_id, predecessor_player_id, predecessor_name, death_cause, relationship, inherited_city, inherited_connections, legacy_awareness, achievement_tier)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, fields.dynasty_id, fields.generation, fields.player_id,
      fields.predecessor_player_id ?? null, fields.predecessor_name ?? null,
      fields.death_cause ?? null, fields.relationship,
      fields.inherited_city ?? null, fields.inherited_connections ?? 0,
      fields.legacy_awareness ?? null, fields.achievement_tier ?? 'street',
    ]
  );
  return id;
}

export async function getLineageByDynasty(dynastyId: string): Promise<any[]> {
  return query('SELECT * FROM ai_lineage WHERE dynasty_id = ? ORDER BY generation', [dynastyId]);
}

export async function getLineageByPlayer(playerId: string): Promise<any | null> {
  return queryOne('SELECT * FROM ai_lineage WHERE player_id = ?', [playerId]);
}

// ── AI State (on players table) ─────────────────────────

export async function getPlayerAiState(playerId: string): Promise<any | null> {
  const row = await queryOne<{ ai_state: string | null }>('SELECT ai_state FROM players WHERE id = ?', [playerId]);
  if (!row?.ai_state) return null;
  return typeof row.ai_state === 'string' ? JSON.parse(row.ai_state) : row.ai_state;
}

export async function setPlayerAiState(playerId: string, aiState: any): Promise<void> {
  const json = typeof aiState === 'string' ? aiState : JSON.stringify(aiState);
  await execute('UPDATE players SET ai_state = ? WHERE id = ?', [json, playerId]);
}

// ── Lifetime Stats (for achievement tiers) ──────────────

export async function getPlayerLifetimeStats(playerId: string): Promise<{
  totalRevenue: number;
  totalTransactions: number;
  connectionCount: number;
  citiesActive: number;
}> {
  const revenue = await queryOne<{ total: number }>(
    `SELECT COALESCE(SUM(total_cost), 0) AS total FROM transaction_log
     WHERE player_id = ? AND action = 'sell'`,
    [playerId]
  );
  const txCount = await queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM transaction_log WHERE player_id = ?`,
    [playerId]
  );
  const connCount = await queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM drug_connections WHERE player_id = ? AND status = 'active'`,
    [playerId]
  );
  const cityCount = await queryOne<{ cnt: number }>(
    `SELECT COUNT(DISTINCT city) AS cnt FROM drug_connections WHERE player_id = ? AND status = 'active'`,
    [playerId]
  );
  return {
    totalRevenue: revenue?.total ?? 0,
    totalTransactions: txCount?.cnt ?? 0,
    connectionCount: connCount?.cnt ?? 0,
    citiesActive: cityCount?.cnt ?? 0,
  };
}

// ── AI Dealer Players ───────────────────────────────────

export async function getAIDealerPlayers(): Promise<Player[]> {
  return query<Player>('SELECT * FROM players WHERE is_ai_dealer = 1 AND is_alive = 1');
}

export async function getAliveAIDealerCount(): Promise<number> {
  const row = await queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM players WHERE is_ai_dealer = 1 AND is_alive = 1');
  return row?.cnt ?? 0;
}

export async function getAIDealerCountInCity(city: string): Promise<number> {
  const row = await queryOne<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM players WHERE is_ai_dealer = 1 AND is_alive = 1 AND city = ?',
    [city]
  );
  return row?.cnt ?? 0;
}

// ── Player Memories & Relationships ─────────────────────

export async function createPlayerMemory(fields: Omit<PlayerMemory, 'id' | 'created_at'>): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO player_memories (id, subject_id, target_id, event_type, content, trust_delta, importance, is_traumatic, city)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, fields.subject_id, fields.target_id, fields.event_type, fields.content,
     fields.trust_delta, fields.importance, fields.is_traumatic ? 1 : 0, fields.city]
  );
  return id;
}

/**
 * Upsert aggregated memory — one row per subject+target+event_type.
 * Increments occurrence_count on repeat, updates content and timestamp.
 */
export async function upsertAggregatedMemory(fields: Omit<PlayerMemory, 'id' | 'created_at'>): Promise<string> {
  const existing = await query<any>(
    `SELECT id, occurrence_count FROM player_memories
     WHERE subject_id = ? AND target_id = ? AND event_type = ?
     ORDER BY created_at DESC LIMIT 1`,
    [fields.subject_id, fields.target_id, fields.event_type]
  );

  if (existing.length > 0) {
    await execute(
      `UPDATE player_memories
       SET occurrence_count = occurrence_count + 1, content = ?, created_at = datetime('now')
       WHERE id = ?`,
      [fields.content, existing[0].id]
    );
    return existing[0].id;
  }

  // No existing row — insert new with occurrence_count = 1
  const id = uuid();
  await execute(
    `INSERT INTO player_memories (id, subject_id, target_id, event_type, content, trust_delta, importance, is_traumatic, city, occurrence_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    [id, fields.subject_id, fields.target_id, fields.event_type, fields.content,
     fields.trust_delta, fields.importance, fields.is_traumatic ? 1 : 0, fields.city]
  );
  return id;
}

/** Bulk mark all messages as read for a player */
export async function markAllMessagesRead(playerId: string): Promise<void> {
  await execute(
    `UPDATE phone_messages SET is_read = 1 WHERE to_id = ? AND to_type = 'player' AND is_read = 0`,
    [playerId]
  );
}

export async function getPlayerMemories(subjectId: string, targetId: string, limit = 20): Promise<PlayerMemory[]> {
  return query<PlayerMemory>(
    'SELECT * FROM player_memories WHERE subject_id = ? AND target_id = ? ORDER BY created_at DESC LIMIT ?',
    [subjectId, targetId, limit]
  );
}

export async function getRecentPlayerMemories(subjectId: string, limit = 50): Promise<PlayerMemory[]> {
  return query<PlayerMemory>(
    'SELECT * FROM player_memories WHERE subject_id = ? ORDER BY created_at DESC LIMIT ?',
    [subjectId, limit]
  );
}

/** Full player memory creation with embedding */
export async function createPlayerMemoryFull(fields: {
  subject_id: string;
  target_id: string;
  event_type: string;
  content: string;
  trust_delta: number;
  importance: number;
  is_traumatic: boolean;
  city: string | null;
  embedding: string | null;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO player_memories
      (id, subject_id, target_id, event_type, content, trust_delta,
       importance, is_traumatic, city, embedding)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, fields.subject_id, fields.target_id, fields.event_type,
      fields.content, fields.trust_delta, fields.importance,
      fields.is_traumatic ? 1 : 0, fields.city, fields.embedding,
    ]
  );
  return id;
}

/** Get player memories with embeddings (for semantic search) */
export async function getPlayerMemoriesWithEmbedding(subjectId: string): Promise<any[]> {
  return query<any>(
    'SELECT * FROM player_memories WHERE subject_id = ? AND embedding IS NOT NULL',
    [subjectId]
  );
}

/** Get player memories about a target with embeddings */
export async function getPlayerMemoriesAboutWithEmbedding(subjectId: string, targetId: string): Promise<any[]> {
  return query<any>(
    `SELECT * FROM player_memories
     WHERE subject_id = ? AND target_id = ? AND embedding IS NOT NULL`,
    [subjectId, targetId]
  );
}

/** Get traumatic (permanent) player memories */
export async function getPlayerTraumaticMemories(subjectId: string): Promise<any[]> {
  return query<any>(
    'SELECT * FROM player_memories WHERE subject_id = ? AND is_traumatic = 1 ORDER BY created_at DESC',
    [subjectId]
  );
}

export async function getRelationship(playerAId: string, playerBId: string): Promise<PlayerRelationship | null> {
  const [a, b] = playerAId < playerBId ? [playerAId, playerBId] : [playerBId, playerAId];
  return queryOne<PlayerRelationship>(
    'SELECT * FROM player_relationships WHERE player_a_id = ? AND player_b_id = ?',
    [a, b]
  );
}

export async function upsertRelationship(
  playerAId: string, playerBId: string,
  trustDelta: number, encounterAt: Date,
  newStatus: PlayerRelationshipStatus,
): Promise<string> {
  const [a, b] = playerAId < playerBId ? [playerAId, playerBId] : [playerBId, playerAId];
  const id = uuid();
  const initTrust = Math.max(-100, Math.min(100, trustDelta));
  // Atomic upsert — avoids race condition on concurrent inserts for same pair
  await execute(
    `INSERT INTO player_relationships (id, player_a_id, player_b_id, trust_score, total_encounters, last_encounter_at, status)
     VALUES (?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(player_a_id, player_b_id) DO UPDATE SET
       trust_score = MAX(-100, MIN(100, trust_score + ?)),
       total_encounters = total_encounters + 1,
       last_encounter_at = ?,
       status = ?`,
    [id, a, b, initTrust, encounterAt, newStatus, trustDelta, encounterAt, newStatus]
  );
  // Return the actual id (may be different if row existed)
  const existing = await getRelationship(a, b);
  return existing?.id ?? id;
}

export async function updateRelationshipTrust(id: string, trustScore: number, status: PlayerRelationshipStatus): Promise<void> {
  await execute(
    'UPDATE player_relationships SET trust_score = ?, status = ? WHERE id = ?',
    [Math.max(-100, Math.min(100, trustScore)), status, id]
  );
}

export async function getAllRelationships(): Promise<PlayerRelationship[]> {
  return query<PlayerRelationship>('SELECT * FROM player_relationships');
}

export async function getPlayerRelationships(playerId: string): Promise<PlayerRelationship[]> {
  return query<PlayerRelationship>(
    'SELECT * FROM player_relationships WHERE player_a_id = ? OR player_b_id = ? ORDER BY ABS(trust_score) DESC',
    [playerId, playerId]
  );
}

export async function getAlivePlayersByCity(): Promise<Record<string, Player[]>> {
  const players = await query<Player>('SELECT * FROM players WHERE is_alive = 1 AND city IS NOT NULL AND status = \'active\'');
  const grouped: Record<string, Player[]> = {};
  for (const p of players) {
    if (!p.city) continue;
    if (!grouped[p.city]) grouped[p.city] = [];
    grouped[p.city].push(p);
  }
  return grouped;
}

export async function getRecentSellersAtCity(city: string, withinHours: number, excludePlayerId: string): Promise<{ player_id: string }[]> {
  return query<{ player_id: string }>(
    `SELECT DISTINCT player_id FROM transaction_log
     WHERE city = ? AND action = 'sell' AND player_id != ?
       AND created_at >= datetime('now', '-' || ? || ' hours')`,
    [city, excludePlayerId, withinHours]
  );
}

export async function getPlayersAtSpot(spotId: string, excludePlayerId: string): Promise<Player[]> {
  return query<Player>(
    "SELECT * FROM players WHERE current_spot_id = ? AND id != ? AND is_alive = 1 AND status = 'active'",
    [spotId, excludePlayerId]
  );
}

export async function clearStaleSpotPresence(): Promise<void> {
  await execute(
    "UPDATE players SET current_spot_id = NULL WHERE current_spot_id IS NOT NULL AND last_action_at < datetime('now', '-2 hours')",
    []
  );
}

export async function hasRecentPlayerIntel(playerId: string, targetPlayerId: string): Promise<boolean> {
  const row = await queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM street_intel
     WHERE player_id = ? AND intel_type IN ('dealer_in_city','dealer_at_spot')
       AND expires_at > datetime('now') AND data LIKE ?`,
    [playerId, `%${targetPlayerId}%`]
  );
  return (row?.cnt ?? 0) > 0;
}

// ── Companion Player Queries ─────────────────────────────

/** Get the companion player for a given boss player */
export async function getCompanionPlayer(bossPlayerId: string): Promise<Player | null> {
  return queryOne<Player>(
    "SELECT * FROM players WHERE boss_player_id = ? AND player_role = 'companion' AND is_alive = 1",
    [bossPlayerId]
  );
}

/** Get the boss player for a given companion */
export async function getBossPlayer(companionPlayerId: string): Promise<Player | null> {
  const companion = await getPlayer(companionPlayerId);
  if (!companion?.boss_player_id) return null;
  return getPlayer(companion.boss_player_id);
}

/** Get all alive companion players (no cache — must reflect DB state during batch spawn) */
export async function getCompanionsByRole(): Promise<Player[]> {
  return query<Player>(
    "SELECT * FROM players WHERE player_role = 'companion' AND is_alive = 1"
  );
}

/** Get all alive girlfriend players */
export async function getGirlfriendPlayersByRole(): Promise<Player[]> {
  return query<Player>(
    "SELECT * FROM players WHERE player_role = 'girlfriend' AND is_alive = 1"
  );
}

/** Get a girlfriend player row for a given boss */
export async function getGirlfriendPlayer(bossPlayerId: string): Promise<Player | null> {
  return queryOne<Player>(
    "SELECT * FROM players WHERE boss_player_id = ? AND player_role = 'girlfriend' AND is_alive = 1",
    [bossPlayerId]
  );
}

/**
 * Cascade-delete a companion player entirely. Companion is ERASED on boss death.
 * Deletes from tables without FK cascades first, then the player row itself
 * (which cascades to inventory, drug_connections, crew_members, faction_connections,
 * prison_cases, player_assets, street_intel, travel, shipping, player_spot_discovery,
 * production_log, spot_sales_log, transaction_log, player_memories, player_relationships).
 */
export async function deleteCompanionCascade(companionPlayerId: string): Promise<void> {
  // Tables with polymorphic or no FK cascade references
  await execute('DELETE FROM phone_messages WHERE from_id = ? OR to_id = ?', [companionPlayerId, companionPlayerId]);
  await execute('DELETE FROM connections WHERE entity_a_id = ? OR entity_b_id = ?', [companionPlayerId, companionPlayerId]);
  await execute('DELETE FROM hits WHERE target_id = ? OR orderer_id = ?', [companionPlayerId, companionPlayerId]);
  await execute('DELETE FROM production_jobs WHERE player_id = ? OR producer_id = ?', [companionPlayerId, companionPlayerId]);
  // Player row delete — FK cascades handle the rest
  await execute('DELETE FROM players WHERE id = ?', [companionPlayerId]);
}

/** Transfer cash between two players (dirty or clean) */
export async function transferCash(
  fromId: string, toId: string, amount: number, cashType: 'dirty' | 'clean',
): Promise<boolean> {
  const col = cashType === 'dirty' ? 'cash_dirty' : 'cash_clean';
  // Atomic deduct from sender — only credit receiver if deduct succeeds
  const result = await execute(
    `UPDATE players SET ${col} = ${col} - ? WHERE id = ? AND ${col} >= ?`,
    [amount, fromId, amount]
  );
  if (result.affectedRows === 0) return false;
  await execute(
    `UPDATE players SET ${col} = ${col} + ? WHERE id = ?`,
    [amount, toId]
  );
  return true;
}

/** Transfer inventory between two players (must be in same city) */
// ── Simulation Logging Queries ────────────────────────────

export async function getActiveCopCases(): Promise<{ count: number; avgStrength: number; highestStrength: number }> {
  const row = await queryOne<{ cnt: number; avg_str: number; max_str: number }>(
    `SELECT COUNT(*) as cnt,
            COALESCE(AVG(CAST(json_extract(ai_state, '$.caseStrength') AS REAL)), 0) as avg_str,
            COALESCE(MAX(CAST(json_extract(ai_state, '$.caseStrength') AS REAL)), 0) as max_str
     FROM agents
     WHERE agent_type = 'cop'
       AND json_extract(ai_state, '$.active_case_target') IS NOT NULL`,
    []
  );
  return {
    count: row?.cnt ?? 0,
    avgStrength: row?.avg_str ?? 0,
    highestStrength: row?.max_str ?? 0,
  };
}

export async function getWorldEventCountsSince(sinceDate: Date): Promise<Record<string, number>> {
  const rows = await query<{ event_type: string; cnt: number }>(
    `SELECT event_type, COUNT(*) as cnt
     FROM event_queue
     WHERE created_at >= ?
     GROUP BY event_type
     ORDER BY cnt DESC`,
    [sinceDate]
  );
  const counts: Record<string, number> = {};
  for (const r of rows) {
    counts[r.event_type] = r.cnt;
  }
  return counts;
}

export async function getPlayerStatusCounts(): Promise<Record<string, number>> {
  const rows = await query<{ status: string; cnt: number }>(
    `SELECT status, COUNT(*) as cnt FROM players WHERE is_alive = 1 GROUP BY status`,
    []
  );
  const counts: Record<string, number> = {};
  for (const r of rows) {
    counts[r.status] = r.cnt;
  }
  return counts;
}

// ── Debt System ──────────────────────────────────────────

export interface PlayerDebt {
  id: string;
  debtor_id: string;
  creditor_id: string;
  original_amount: number;
  remaining_amount: number;
  debt_type: 'bail' | 'cash' | 'drugs' | 'favor';
  reason: string | null;
  created_tick: number;
  last_payment_tick: number | null;
  status: 'active' | 'paid' | 'defaulted' | 'forgiven';
  created_at: string;
  updated_at: string;
}

export async function createDebt(
  debtorId: string, creditorId: string, amount: number,
  debtType: 'bail' | 'cash' | 'drugs' | 'favor', reason?: string, tick?: number,
): Promise<string> {
  const id = (await import('uuid')).v4();
  await execute(
    `INSERT INTO player_debts (id, debtor_id, creditor_id, original_amount, remaining_amount, debt_type, reason, created_tick)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, debtorId, creditorId, amount, amount, debtType, reason ?? null, tick ?? 0]
  );
  return id;
}

export async function getDebtsOwedBy(playerId: string): Promise<PlayerDebt[]> {
  return query<PlayerDebt>(
    `SELECT * FROM player_debts WHERE debtor_id = ? AND status = 'active' ORDER BY created_at ASC`,
    [playerId]
  );
}

export async function getDebtsOwedTo(playerId: string): Promise<PlayerDebt[]> {
  return query<PlayerDebt>(
    `SELECT * FROM player_debts WHERE creditor_id = ? AND status = 'active' ORDER BY created_at ASC`,
    [playerId]
  );
}

export async function getDebtsBetween(playerA: string, playerB: string): Promise<PlayerDebt[]> {
  return query<PlayerDebt>(
    `SELECT * FROM player_debts
     WHERE status = 'active'
       AND ((debtor_id = ? AND creditor_id = ?) OR (debtor_id = ? AND creditor_id = ?))
     ORDER BY created_at ASC`,
    [playerA, playerB, playerB, playerA]
  );
}

export async function makeDebtPayment(debtId: string, amount: number, tick?: number): Promise<void> {
  await execute(
    `UPDATE player_debts
     SET remaining_amount = MAX(0, remaining_amount - ?),
         last_payment_tick = ?,
         status = CASE WHEN remaining_amount - ? <= 0 THEN 'paid' ELSE status END
     WHERE id = ?`,
    [amount, tick ?? 0, amount, debtId]
  );
}

export async function defaultDebt(debtId: string): Promise<void> {
  await execute(
    `UPDATE player_debts SET status = 'defaulted' WHERE id = ?`,
    [debtId]
  );
}

export async function forgiveDebt(debtId: string): Promise<void> {
  await execute(
    `UPDATE player_debts SET status = 'forgiven', remaining_amount = 0 WHERE id = ?`,
    [debtId]
  );
}

export async function confiscateAllInventory(playerId: string): Promise<{ drug_type: string; quantity: number }[]> {
  const inv = await getInventory(playerId);
  const confiscated = inv.filter(i => i.quantity > 0).map(i => ({ drug_type: i.drug_type, quantity: i.quantity }));
  if (confiscated.length > 0) {
    await execute(
      `UPDATE player_inventory SET quantity = 0 WHERE player_id = ? AND quantity > 0`,
      [playerId]
    );
  }
  return confiscated;
}

export async function confiscateInventoryPercent(
  playerId: string, percent: number,
): Promise<{ drug_type: string; quantity: number; confiscated: number }[]> {
  const inv = await getInventory(playerId);
  const results: { drug_type: string; quantity: number; confiscated: number }[] = [];
  for (const row of inv) {
    if (row.quantity <= 0) continue;
    const take = Math.max(1, Math.round(row.quantity * percent));
    await reduceInventory(row.id, take);
    results.push({ drug_type: row.drug_type, quantity: row.quantity, confiscated: take });
  }
  return results;
}

export async function getPendingTrialCount(): Promise<number> {
  const row = await queryOne<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM prison_cases WHERE outcome IS NULL AND trial_scheduled_at IS NOT NULL`,
    []
  );
  return row?.cnt ?? 0;
}

export async function transferInventory(
  fromId: string, toId: string, inventoryId: string, quantity: number,
): Promise<void> {
  // Reduce from sender
  await execute(
    'UPDATE player_inventory SET quantity = MAX(0, quantity - ?) WHERE id = ? AND player_id = ?',
    [quantity, inventoryId, fromId]
  );
  // Get the inventory item details for the add
  const item = await queryOne<PlayerInventory>('SELECT * FROM player_inventory WHERE id = ?', [inventoryId]);
  if (!item) return;
  // Add to receiver
  const id = uuid();
  await execute(
    `INSERT INTO player_inventory (id, player_id, drug_type, quantity, unit, buy_price_per_unit, connection_tier, stash_location)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, toId, item.drug_type, quantity, item.unit, item.buy_price_per_unit, item.connection_tier, item.stash_location ?? null]
  );
}

// ── Batch Queries (for pre-fetch optimization) ──────────────

export async function batchGetPlayers(ids: string[]): Promise<Player[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  return query<Player>(`SELECT * FROM players WHERE id IN (${placeholders})`, ids);
}

export async function batchGetInventories(ids: string[]): Promise<PlayerInventory[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  return query<PlayerInventory>(
    `SELECT * FROM player_inventory WHERE player_id IN (${placeholders}) AND quantity > 0`,
    ids
  );
}

export async function batchGetConnections(ids: string[]): Promise<DrugConnection[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  return query<DrugConnection>(
    `SELECT dc.*, a.agent_type FROM drug_connections dc LEFT JOIN agents a ON a.id = dc.agent_id WHERE dc.player_id IN (${placeholders}) AND dc.status = 'active'`,
    ids
  );
}

export async function batchGetCrew(ids: string[]): Promise<CrewMember[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  return query<CrewMember>(
    `SELECT * FROM crew_members WHERE player_id IN (${placeholders}) AND status = 'active'`,
    ids
  );
}

export async function batchGetPrisonCases(ids: string[]): Promise<PrisonCase[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  return query<PrisonCase>(
    `SELECT * FROM prison_cases WHERE player_id IN (${placeholders}) AND stage != 'resolved'`,
    ids
  );
}

export async function batchGetActiveTravel(ids: string[]): Promise<Travel[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  return query<Travel>(
    `SELECT * FROM travel WHERE player_id IN (${placeholders}) AND status = 'in_transit' ORDER BY created_at DESC`,
    ids
  );
}

export async function batchGetSpotDiscoveries(ids: string[]): Promise<Array<{ player_id: string; spot_id: string }>> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  return query<{ player_id: string; spot_id: string }>(
    `SELECT player_id, spot_id FROM player_spot_discovery WHERE player_id IN (${placeholders})`,
    ids
  );
}

export async function batchGetActiveIntel(ids: string[]): Promise<StreetIntel[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  return query<StreetIntel>(
    `SELECT * FROM street_intel WHERE player_id IN (${placeholders}) AND expires_at > datetime('now') ORDER BY discovered_at DESC`,
    ids
  );
}

export async function batchGetRelationships(ids: string[]): Promise<PlayerRelationship[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  return query<PlayerRelationship>(
    `SELECT * FROM player_relationships WHERE player_a_id IN (${placeholders}) OR player_b_id IN (${placeholders})`,
    [...ids, ...ids]
  );
}

export async function batchGetRecentMemories(ids: string[]): Promise<PlayerMemory[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  // Limit to 10 most recent per player via a ranked subquery.
  // Without LIMIT this returns ALL memories for ALL players — unbounded and crash-prone.
  return query<PlayerMemory>(
    `SELECT m.* FROM (
       SELECT *, ROW_NUMBER() OVER (PARTITION BY subject_id ORDER BY created_at DESC) AS rn
       FROM player_memories
       WHERE subject_id IN (${placeholders})
     ) m WHERE m.rn <= 10`,
    ids
  );
}

export async function getAllActiveSpots(): Promise<Spot[]> {
  return query<Spot>("SELECT * FROM spots WHERE status = 'active'");
}

// ── Player Skills ────────────────────────────────────────

export async function getPlayerSkills(playerId: string): Promise<PlayerSkill[]> {
  return query<PlayerSkill>(
    'SELECT * FROM player_skills WHERE player_id = ?',
    [playerId]
  );
}

export async function getPlayerSkill(playerId: string, skillName: string): Promise<PlayerSkill | null> {
  return queryOne<PlayerSkill>(
    'SELECT * FROM player_skills WHERE player_id = ? AND skill_name = ?',
    [playerId, skillName]
  );
}

export async function grantSkillXP(
  playerId: string,
  skillName: string,
  xpDelta: number,
): Promise<{ newLevel: number; newXP: number; leveledUp: boolean }> {
  // Upsert: insert or update XP, recalculate level as min(100, sqrt(xp))
  const id = uuid();
  await execute(
    `INSERT INTO player_skills (id, player_id, skill_name, xp, level)
     VALUES (?, ?, ?, ?, MIN(100, SQRT(?)))
     ON CONFLICT(player_id, skill_name) DO UPDATE SET
       xp = xp + excluded.xp,
       level = MIN(100, SQRT(xp + excluded.xp))`,
    [id, playerId, skillName, xpDelta, xpDelta]
  );

  const updated = await getPlayerSkill(playerId, skillName);
  const newXP = updated?.xp ?? xpDelta;
  const newLevel = updated?.level ?? Math.min(100, Math.sqrt(xpDelta));
  const oldLevel = Math.min(100, Math.sqrt(Math.max(0, newXP - xpDelta)));
  const leveledUp = Math.floor(newLevel) > Math.floor(oldLevel);

  return { newLevel, newXP, leveledUp };
}

export async function initializePlayerSkills(
  playerId: string,
  traitNudges?: Partial<Record<string, number>>,
): Promise<void> {
  const skills = ['negotiation', 'evasion', 'distribution', 'chemistry', 'streetwise', 'intimidation'];
  for (const skill of skills) {
    const nudgeXP = traitNudges?.[skill] ?? 0;
    const level = Math.min(100, Math.sqrt(nudgeXP));
    await execute(
      `INSERT OR IGNORE INTO player_skills (id, player_id, skill_name, xp, level)
       VALUES (?, ?, ?, ?, ?)`,
      [uuid(), playerId, skill, nudgeXP, level]
    );
  }
}

export async function batchGetPlayerSkills(playerIds: string[]): Promise<PlayerSkill[]> {
  if (playerIds.length === 0) return [];
  const placeholders = playerIds.map(() => '?').join(',');
  return query<PlayerSkill>(
    `SELECT * FROM player_skills WHERE player_id IN (${placeholders})`,
    playerIds
  );
}

export async function batchGetAssetValues(playerIds: string[]): Promise<Map<string, number>> {
  if (playerIds.length === 0) return new Map();
  const placeholders = playerIds.map(() => '?').join(',');
  const rows = await query<{ player_id: string; total: number }>(
    `SELECT player_id, COALESCE(SUM(current_value), 0) AS total FROM player_assets WHERE player_id IN (${placeholders}) AND status = 'owned' GROUP BY player_id`,
    playerIds
  );
  const map = new Map<string, number>();
  for (const r of rows) map.set(r.player_id, r.total);
  return map;
}

export async function batchGetOwnedAssets(playerIds: string[]): Promise<Map<string, PlayerAsset[]>> {
  if (playerIds.length === 0) return new Map();
  const placeholders = playerIds.map(() => '?').join(',');
  const rows = await query<PlayerAsset>(
    `SELECT * FROM player_assets WHERE player_id IN (${placeholders}) AND status = 'owned'`,
    playerIds
  );
  const map = new Map<string, PlayerAsset[]>();
  for (const r of rows) {
    if (!map.has(r.player_id)) map.set(r.player_id, []);
    map.get(r.player_id)!.push(r);
  }
  return map;
}

// ── Agent Creation & Type Queries ────────────────────────

export async function createAgent(fields: {
  id: string;
  agent_type: string;
  name: string;
  city: string | null;
  faction: string | null;
  personality_summary: string | null;
  character_summary: string | null;
  backstory: string | null;
  motivation: string | null;
  status: string;
  heat: number;
  cash: number;
  loyalty_to_player: number;
  agent_state: string | null;
}): Promise<string> {
  await execute(
    `INSERT INTO agents (id, agent_type, name, city, faction, personality_summary, character_summary, backstory, motivation, status, heat, cash, loyalty_to_player, agent_state)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      fields.id, fields.agent_type, fields.name, fields.city, fields.faction,
      fields.personality_summary, fields.character_summary, fields.backstory, fields.motivation,
      fields.status, fields.heat, fields.cash, fields.loyalty_to_player, fields.agent_state,
    ]
  );

  // Auto-save original_traits for trait drift bounds — covers all spawn paths
  try {
    if (fields.agent_state) {
      const parsed = JSON.parse(fields.agent_state);
      const traits = parsed?.persona?.traits ?? parsed?.traits;
      if (traits && typeof traits === 'object') {
        await execute(
          'UPDATE agents SET original_traits = ? WHERE id = ?',
          [JSON.stringify(traits), fields.id]
        );
      }
    }
  } catch { /* original_traits column may not exist yet */ }

  return fields.id;
}

export async function getAgentsByTypeAndCity(agentType: string, city: string): Promise<Agent[]> {
  return query<Agent>(
    "SELECT * FROM agents WHERE agent_type = ? AND city = ? AND status = 'active'",
    [agentType, city]
  );
}

export async function getAgentsByCity(city: string): Promise<Agent[]> {
  return query<Agent>(
    "SELECT * FROM agents WHERE city = ? AND status = 'active'",
    [city]
  );
}

// ── Girlfriend Relationship Queries ─────────────────────

export async function getAvailableGirlfriends(city: string): Promise<Agent[]> {
  return query<Agent>(
    "SELECT * FROM agents WHERE agent_type = 'girlfriend' AND city = ? AND status = 'active' AND primary_player_id IS NULL",
    [city]
  );
}

export async function getPlayerGirlfriends(playerId: string): Promise<GirlfriendRelationship[]> {
  return query<GirlfriendRelationship>(
    "SELECT * FROM player_girlfriends WHERE player_id = ? AND status = 'active'",
    [playerId]
  );
}

export async function getPlayerGirlfriendByAgent(playerId: string, agentId: string): Promise<GirlfriendRelationship | null> {
  return queryOne<GirlfriendRelationship>(
    "SELECT * FROM player_girlfriends WHERE player_id = ? AND agent_id = ? AND status = 'active'",
    [playerId, agentId]
  );
}

export async function createPlayerGirlfriend(fields: {
  player_id: string;
  agent_id: string;
  relationship_type: string;
  loyalty: number;
  status: string;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO player_girlfriends (id, player_id, agent_id, relationship_type, loyalty, status)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, fields.player_id, fields.agent_id, fields.relationship_type, fields.loyalty, fields.status]
  );
  return id;
}

export async function getPlayerGirlfriendById(id: string): Promise<GirlfriendRelationship | null> {
  return queryOne<GirlfriendRelationship>(
    "SELECT * FROM player_girlfriends WHERE id = ?",
    [id]
  );
}

export async function updatePlayerGirlfriend(id: string, fields: Partial<GirlfriendRelationship>): Promise<void> {
  if ('loyalty' in fields && typeof fields.loyalty === 'number') {
    fields.loyalty = Math.max(0, Math.min(100, fields.loyalty));
  }
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  await execute(`UPDATE player_girlfriends SET ${sets} WHERE id = ?`, [...vals, id]);
}

export async function endPlayerGirlfriend(id: string): Promise<void> {
  await execute("UPDATE player_girlfriends SET status = 'ended', ended_at = datetime('now') WHERE id = ?", [id]);
}

/** Set grudge status with expiry on a broken-up relationship */
export async function setGirlfriendGrudge(id: string, grudgeDays: number): Promise<void> {
  await execute(
    "UPDATE player_girlfriends SET status = 'grudge', grudge_expires_at = datetime('now', '+' || ? || ' days') WHERE id = ?",
    [grudgeDays, id]
  );
}

/** Get all active grudges for a player (status='grudge' and not expired) */
export async function getActiveGrudges(playerId: string): Promise<any[]> {
  return query(
    "SELECT * FROM player_girlfriends WHERE player_id = ? AND status = 'grudge' AND grudge_expires_at > datetime('now')",
    [playerId]
  );
}

/** Expire old grudges — called from girlfriend tick */
export async function expireGrudges(): Promise<number> {
  const result = await execute(
    "UPDATE player_girlfriends SET status = 'ended' WHERE status = 'grudge' AND grudge_expires_at <= datetime('now')"
  );
  return (result as any)?.affectedRows ?? 0;
}

/** Count recent exes (ended or grudge) within last N days */
export async function countRecentExes(playerId: string, days: number): Promise<number> {
  const row = await queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM player_girlfriends
     WHERE player_id = ? AND status IN ('ended', 'grudge')
     AND ended_at >= datetime('now', '-' || ? || ' days')`,
    [playerId, days]
  );
  return row?.cnt ?? 0;
}

/** Record breakup timestamp on player for cooldown */
export async function setPlayerBreakupTime(playerId: string): Promise<void> {
  await execute("UPDATE players SET last_breakup_at = datetime('now') WHERE id = ?", [playerId]);
}

// ── Rent Debt Queries ─────────────────────────────────

export async function getRentDebts(playerId: string, city?: string): Promise<any[]> {
  if (city) {
    return query<any>('SELECT * FROM rent_debts WHERE player_id = ? AND city = ?', [playerId, city]);
  }
  return query<any>('SELECT * FROM rent_debts WHERE player_id = ?', [playerId]);
}

export async function updateRentDebt(id: string, fields: { status?: string; resolved_at?: Date }): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => (fields as any)[k]);
  await execute(`UPDATE rent_debts SET ${sets} WHERE id = ?`, [...vals, id]);
}

// ── Agent Pool Queries ──────────────────────────────────

export async function getAvailablePoolAgents(city: string, role?: string): Promise<Agent[]> {
  if (role) {
    return query<Agent>(
      `SELECT * FROM agents WHERE agent_type = 'crew_member' AND city = ? AND status = 'active'
       AND primary_player_id IS NULL AND json_extract(agent_state, '$.available') = true
       AND json_extract(agent_state, '$.pool_role') = ?`,
      [city, role]
    );
  }
  return query<Agent>(
    `SELECT * FROM agents WHERE agent_type = 'crew_member' AND city = ? AND status = 'active'
     AND primary_player_id IS NULL AND json_extract(agent_state, '$.available') = true`,
    [city]
  );
}

export async function markAgentHired(agentId: string, playerId: string): Promise<void> {
  const agent = await getAgent(agentId);
  if (!agent) return;
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  state.available = false;
  state.hired_by = playerId;
  await updateAgent(agentId, {
    primary_player_id: playerId,
    agent_state: JSON.stringify(state),
  } as any);
}

export async function markAgentAvailable(agentId: string): Promise<void> {
  const agent = await getAgent(agentId);
  if (!agent) return;
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  state.available = true;
  state.hired_by = undefined;
  await updateAgent(agentId, {
    primary_player_id: null,
    agent_state: JSON.stringify(state),
  } as any);
}

// ── Crew by Dead Dealer ─────────────────────────────────

export async function getCrewByDeadDealer(deadPlayerId: string): Promise<CrewMember[]> {
  return query<CrewMember>(
    "SELECT * FROM crew_members WHERE player_id = ? AND status = 'active'",
    [deadPlayerId]
  );
}

// ── Production Job Queries ─────────────────────────────

export async function createProductionJob(fields: {
  player_id: string;
  producer_id: string;
  producer_type: 'player' | 'crew';
  drug_type: string;
  quantity: number;
  ticks_remaining: number;
  ticks_total: number;
  purity_estimate: number;
  connection_id: string;
  total_cost: number;
  city: string;
  heat_generated: number;
}): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO production_jobs
     (id, player_id, producer_id, producer_type, drug_type, quantity, ticks_remaining, ticks_total,
      purity_estimate, connection_id, total_cost, status, city, heat_generated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_progress', ?, ?)`,
    [id, fields.player_id, fields.producer_id, fields.producer_type,
     fields.drug_type, fields.quantity, fields.ticks_remaining, fields.ticks_total,
     fields.purity_estimate, fields.connection_id, fields.total_cost,
     fields.city, fields.heat_generated]
  );
  return id;
}

export async function getActiveProductionJobs(playerId: string): Promise<any[]> {
  return query(
    "SELECT * FROM production_jobs WHERE player_id = ? AND status = 'in_progress'",
    [playerId]
  );
}

export async function getActiveProductionJobByProducer(producerId: string): Promise<any | null> {
  return queryOne(
    "SELECT * FROM production_jobs WHERE producer_id = ? AND status = 'in_progress' LIMIT 1",
    [producerId]
  );
}

export async function tickProductionJobs(): Promise<number> {
  const result = await execute(
    "UPDATE production_jobs SET ticks_remaining = ticks_remaining - 1 WHERE status = 'in_progress' AND ticks_remaining > 0"
  );
  return (result as any).affectedRows ?? 0;
}

export async function getCompletedProductionJobs(): Promise<any[]> {
  return query(
    "SELECT * FROM production_jobs WHERE ticks_remaining <= 0 AND status = 'in_progress'"
  );
}

export async function completeProductionJob(jobId: string, status: 'completed' | 'raided' | 'failed'): Promise<void> {
  await execute(
    "UPDATE production_jobs SET status = ?, completed_at = datetime('now') WHERE id = ?",
    [status, jobId]
  );
}

export async function getProductionSuppliersInCity(city: string, agentType: string): Promise<Agent[]> {
  return query<Agent>(
    "SELECT * FROM agents WHERE agent_type = ? AND city = ? AND status = 'active'",
    [agentType, city]
  );
}

export async function scoutProductionTalent(city: string, minSkill: number = 0): Promise<Agent[]> {
  // Find pool agents with production skills above threshold
  return query<Agent>(
    `SELECT * FROM agents WHERE city = ? AND status = 'active'
     AND agent_type = 'crew_member' AND primary_player_id IS NULL
     AND (
       json_extract(agent_state, '$.chemistry') >= ?
       OR json_extract(agent_state, '$.cooking') >= ?
       OR json_extract(agent_state, '$.charm') >= ?
     )
     ORDER BY MAX(
       COALESCE(json_extract(agent_state, '$.chemistry'), 0),
       COALESCE(json_extract(agent_state, '$.cooking'), 0),
       COALESCE(json_extract(agent_state, '$.charm'), 0)
     ) DESC
     LIMIT 10`,
    [city, minSkill, minSkill, minSkill]
  );
}

// ══════════════════════════════════════════════════════════
// BULK BATCH READS — fetch data for ALL players in one query
// ══════════════════════════════════════════════════════════

/** Fetch all city heat rows for all players in one query */
export async function batchGetAllCityHeats(playerIds: string[]): Promise<PlayerCityHeat[]> {
  if (playerIds.length === 0) return [];
  const placeholders = playerIds.map(() => '?').join(',');
  return query<PlayerCityHeat>(
    `SELECT * FROM player_city_heat WHERE player_id IN (${placeholders})`,
    playerIds
  );
}

/** Fetch all faction standings for all players in one query */
export async function batchGetAllFactionStandings(playerIds: string[]): Promise<FactionConnection[]> {
  if (playerIds.length === 0) return [];
  const placeholders = playerIds.map(() => '?').join(',');
  return query<FactionConnection>(
    `SELECT * FROM faction_connections WHERE player_id IN (${placeholders})`,
    playerIds
  );
}

/** Fetch all drug connections for all players in one query */
export async function batchGetAllConnections(playerIds: string[]): Promise<DrugConnection[]> {
  if (playerIds.length === 0) return [];
  const placeholders = playerIds.map(() => '?').join(',');
  return query<DrugConnection>(
    `SELECT * FROM drug_connections WHERE player_id IN (${placeholders}) AND status = 'active'`,
    playerIds
  );
}

/** Fetch all inventories for all players in one query */
export async function batchGetAllInventories(playerIds: string[]): Promise<PlayerInventory[]> {
  if (playerIds.length === 0) return [];
  const placeholders = playerIds.map(() => '?').join(',');
  return query<PlayerInventory>(
    `SELECT * FROM player_inventory WHERE player_id IN (${placeholders}) AND quantity > 0`,
    playerIds
  );
}

/** Fetch all active travel for all players in one query */
export async function batchGetAllActiveTravel(playerIds: string[]): Promise<Travel[]> {
  if (playerIds.length === 0) return [];
  const placeholders = playerIds.map(() => '?').join(',');
  return query<Travel>(
    `SELECT * FROM travel WHERE player_id IN (${placeholders}) AND status = 'in_transit'`,
    playerIds
  );
}

/** Fetch recent sell counts per player in one query */
export async function batchGetRecentActivityCounts(playerIds: string[], ticksBack: number): Promise<Map<string, number>> {
  if (playerIds.length === 0) return new Map();
  const cutoff = new Date(Date.now() - ticksBack * 30_000).toISOString();
  const placeholders = playerIds.map(() => '?').join(',');
  const rows = await query<{ player_id: string; cnt: number }>(
    `SELECT player_id, COUNT(*) AS cnt FROM transaction_log
     WHERE player_id IN (${placeholders}) AND action IN ('buy', 'sell') AND created_at >= ?
     GROUP BY player_id`,
    [...playerIds, cutoff]
  );
  const map = new Map<string, number>();
  for (const r of rows) map.set(r.player_id, r.cnt);
  return map;
}

export async function batchGetRecentSellCounts(playerIds: string[], ticksBack: number): Promise<Map<string, number>> {
  if (playerIds.length === 0) return new Map();
  let now: number;
  try {
    const { getVirtualNow } = await import('../sim/sim-clock.js');
    now = getVirtualNow();
  } catch { now = Date.now(); }
  const cutoff = new Date(now - ticksBack * 30_000).toISOString();
  const placeholders = playerIds.map(() => '?').join(',');
  const rows = await query<{ player_id: string; cnt: number }>(
    `SELECT player_id, COUNT(*) AS cnt FROM transaction_log
     WHERE player_id IN (${placeholders}) AND action = 'sell' AND created_at >= ?
     GROUP BY player_id`,
    [...playerIds, cutoff]
  );
  const map = new Map<string, number>();
  for (const r of rows) map.set(r.player_id, r.cnt);
  return map;
}

// ══════════════════════════════════════════════════════════
// BULK WRITES — execute many updates in one transaction
// ══════════════════════════════════════════════════════════

/** Bulk update players — single connection, single transaction */
export async function bulkUpdatePlayers(updates: BulkUpdate[]): Promise<number> {
  return bulkUpdateTable(getDb(), 'players', updates);
}

/** Bulk update agents — single connection, single transaction */
export async function bulkUpdateAgents(updates: BulkUpdate[]): Promise<number> {
  return bulkUpdateTable(getDb(), 'agents', updates);
}

/** Bulk update crew_members — single connection, single transaction */
export async function bulkUpdateCrewMembers(updates: BulkUpdate[]): Promise<number> {
  return bulkUpdateTable(getDb(), 'crew_members', updates);
}

/** Bulk update drug_connections — single connection, single transaction */
export async function bulkUpdateConnections(updates: BulkUpdate[]): Promise<number> {
  return bulkUpdateTable(getDb(), 'drug_connections', updates);
}

/** Bulk update faction_connections — single connection, single transaction */
export async function bulkUpdateFactionStandings(updates: BulkUpdate[]): Promise<number> {
  return bulkUpdateTable(getDb(), 'faction_connections', updates);
}

/** Bulk set city heat values + sync global heat */
export async function bulkSetAndSyncCityHeats(
  heatUpdates: Array<{ id: string; playerId: string; city: string; heat: number }>,
  playerIds: string[],
): Promise<void> {
  await bulkSetCityHeatsRaw(getDb(), heatUpdates);
  await bulkSyncGlobalHeats(getDb(), playerIds);
}

// ══════════════════════════════════════════════════════════
// SOURCE PRODUCTION (Economic Governor)
// ══════════════════════════════════════════════════════════

export async function getSourceProduction(city: string, drug: string): Promise<{ daily_quota: number; produced_today: number; last_reset_at: Date } | null> {
  return queryOne<any>('SELECT * FROM source_production WHERE source_city = ? AND drug_type = ?', [city, drug]);
}

export async function upsertSourceProduction(city: string, drug: string, dailyQuota: number, produced: number): Promise<void> {
  const id = uuid();
  await execute(
    `INSERT INTO source_production (id, source_city, drug_type, daily_quota, produced_today, last_reset_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(source_city, drug_type) DO UPDATE SET produced_today = ?, daily_quota = ?`,
    [id, city, drug, dailyQuota, produced, produced, dailyQuota]
  );
}

export async function resetDailyProductionCounters(): Promise<void> {
  await execute("UPDATE source_production SET produced_today = 0, last_reset_at = datetime('now')", []);
}

export async function countActiveHumanPlayersByCity(): Promise<Map<string, number>> {
  const rows = await query<{ city: string; cnt: number }>(
    "SELECT city, COUNT(*) as cnt FROM players WHERE is_alive = 1 AND player_role = 'human' AND city IS NOT NULL GROUP BY city",
    []
  );
  const map = new Map<string, number>();
  for (const r of rows) map.set(r.city, r.cnt);
  return map;
}

// ══════════════════════════════════════════════════════════
// MUNICIPAL EXPOSURE (Deal Ticks)
// ══════════════════════════════════════════════════════════

export async function incrementDealTicks(playerId: string, city: string): Promise<void> {
  await execute(
    `UPDATE player_city_heat SET consecutive_deal_ticks = consecutive_deal_ticks + 1, last_deal_at = datetime('now') WHERE player_id = ? AND city = ?`,
    [playerId, city]
  );
}

export async function decayDealTicks(playerId: string, city: string, amount: number): Promise<void> {
  await execute(
    `UPDATE player_city_heat SET consecutive_deal_ticks = MAX(0, consecutive_deal_ticks - ?) WHERE player_id = ? AND city = ?`,
    [amount, playerId, city]
  );
}

export async function resetDealTicks(playerId: string, city: string): Promise<void> {
  await execute(
    `UPDATE player_city_heat SET consecutive_deal_ticks = 0 WHERE player_id = ? AND city = ?`,
    [playerId, city]
  );
}

// ── Stash Inventory ───────────────────────────────────────

export async function depositToStash(
  playerId: string, propertyAssetId: string, drugType: string, quantity: number,
): Promise<void> {
  // Subtract from player inventory
  await execute(
    `UPDATE player_inventory SET quantity = MAX(0, quantity - ?) WHERE player_id = ? AND drug_type = ?`,
    [quantity, playerId, drugType]
  );
  // Upsert into stash
  const id = randomUUID();
  await execute(
    `INSERT INTO stashed_inventory (id, player_id, property_asset_id, drug_type, quantity)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(player_id, property_asset_id, drug_type) DO UPDATE SET quantity = quantity + ?`,
    [id, playerId, propertyAssetId, drugType, quantity, quantity]
  );
}

export async function withdrawFromStash(
  playerId: string, propertyAssetId: string, drugType: string, quantity: number,
): Promise<void> {
  // Subtract from stash
  await execute(
    `UPDATE stashed_inventory SET quantity = MAX(0, quantity - ?) WHERE player_id = ? AND property_asset_id = ? AND drug_type = ?`,
    [quantity, playerId, propertyAssetId, drugType]
  );
  // Add to player inventory (upsert)
  await execute(
    `INSERT INTO player_inventory (id, player_id, drug_type, quantity)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(player_id, drug_type) DO UPDATE SET quantity = quantity + ?`,
    [randomUUID(), playerId, drugType, quantity, quantity]
  );
  // Clean up zero-quantity stash rows
  await execute(
    `DELETE FROM stashed_inventory WHERE player_id = ? AND property_asset_id = ? AND drug_type = ? AND quantity <= 0`,
    [playerId, propertyAssetId, drugType]
  );
}

export async function getStash(playerId: string, propertyAssetId?: string): Promise<Array<{
  id: string; player_id: string; property_asset_id: string; drug_type: string; quantity: number;
}>> {
  if (propertyAssetId) {
    return query(
      `SELECT * FROM stashed_inventory WHERE player_id = ? AND property_asset_id = ? AND quantity > 0`,
      [playerId, propertyAssetId]
    );
  }
  return query(
    `SELECT * FROM stashed_inventory WHERE player_id = ? AND quantity > 0`,
    [playerId]
  );
}

// ── Crime Network Queries ───────────────────────────────────

/** Find org supplier by rank, matching city and drug focus */
export async function getOrgSupplierByRank(
  city: string,
  drugFocus: string,
  preferredRanks: string[],
): Promise<Agent | null> {
  for (const rank of preferredRanks) {
    const results = await query<Agent>(
      `SELECT a.* FROM agents a
       WHERE a.agent_type = 'supplier' AND a.status = 'active' AND a.city = ?
       AND json_extract(a.agent_state, '$.org_rank') = ?
       AND (json_extract(a.agent_state, '$.drug_focus') LIKE ? OR a.drug_inventory_type = ?)
       ORDER BY RANDOM() LIMIT 1`,
      [city, rank, `%${drugFocus}%`, drugFocus]
    );
    if (results.length > 0) return results[0];
  }
  // Fallback: any supplier with org_rank in this city
  const fallback = await query<Agent>(
    `SELECT a.* FROM agents a
     WHERE a.agent_type = 'supplier' AND a.status = 'active' AND a.city = ?
     AND json_extract(a.agent_state, '$.org_rank') IS NOT NULL
     ORDER BY RANDOM() LIMIT 1`,
    [city]
  );
  return fallback.length > 0 ? fallback[0] : null;
}

/** Get player's attention level with a specific org */
export async function getPlayerOrgAttention(
  playerId: string,
  orgId: string,
): Promise<{ attention_level: number; tribute_status: string; protection_active: boolean } | null> {
  return queryOne(
    `SELECT attention_level, tribute_status, protection_active FROM player_org_attention
     WHERE player_id = ? AND org_id = ?`,
    [playerId, orgId]
  );
}

/** Get all attention records for a player */
export async function getPlayerAllOrgAttention(
  playerId: string,
): Promise<Array<{ org_id: string; attention_level: number; tribute_status: string; protection_active: boolean; org_name?: string }>> {
  return query(
    `SELECT poa.*, o.name as org_name FROM player_org_attention poa
     JOIN organizations o ON o.id = poa.org_id
     WHERE poa.player_id = ? AND poa.attention_level > 0
     ORDER BY poa.attention_level DESC`,
    [playerId]
  );
}

/** Get organizations in a city */
export async function getOrganizationsInCity(
  city: string,
): Promise<Array<{ id: string; name: string; short_name: string; drug_focus: string; tribute_rate: number }>> {
  return query(
    `SELECT id, name, short_name, drug_focus, tribute_rate FROM organizations
     WHERE city = ? AND status = 'active'`,
    [city]
  );
}

// ── Hotel Stays ─────────────────────────────────────────────

export async function createHotelStay(stay: {
  id: string; player_id: string; city: string; spot_id?: string;
  daily_rate: number; balance_prepaid: number;
}): Promise<void> {
  await execute(
    `INSERT INTO hotel_stays (id, player_id, city, spot_id, daily_rate, balance_prepaid)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [stay.id, stay.player_id, stay.city, stay.spot_id ?? null, stay.daily_rate, stay.balance_prepaid],
  );
}

export async function getActiveHotelStay(
  playerId: string, city: string,
): Promise<any | null> {
  return queryOne(
    `SELECT * FROM hotel_stays WHERE player_id = ? AND city = ? AND status = 'active'`,
    [playerId, city],
  );
}

export async function getAllActiveHotelStays(): Promise<any[]> {
  return query(`SELECT * FROM hotel_stays WHERE status = 'active'`);
}

export async function updateHotelStay(
  id: string, fields: Record<string, any>,
): Promise<void> {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `${k} = ?`).join(', ');
  await execute(`UPDATE hotel_stays SET ${sets} WHERE id = ?`, [...keys.map(k => fields[k]), id]);
}

export async function checkOutHotel(id: string): Promise<void> {
  await execute(
    `UPDATE hotel_stays SET status = 'checked_out', checked_out_at = datetime('now') WHERE id = ?`,
    [id],
  );
}

// ── Spot Sales Log ───────────────────────────────────────

export async function logSpotSale(sale: {
  player_id: string;
  spot_id: string;
  drug_type: string;
  quantity: number;
  price_per_unit: number;
  total_revenue: number;
  heat_generated: number;
  sale_type?: 'retail' | 'bulk' | 'meetup';
}): Promise<void> {
  const id = uuid();
  await execute(
    `INSERT INTO spot_sales_log (id, player_id, spot_id, drug_type, quantity, price_per_unit, total_revenue, heat_generated, sale_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, sale.player_id, sale.spot_id, sale.drug_type, sale.quantity, sale.price_per_unit, sale.total_revenue, sale.heat_generated, sale.sale_type ?? 'retail']
  );
}

/** Units sold at a specific spot by a player in the last N minutes */
export async function getRecentSpotSellVolume(playerId: string, spotId: string, minutesBack: number): Promise<number> {
  const row = await queryOne<{ vol: number }>(
    `SELECT COALESCE(SUM(quantity), 0) AS vol FROM spot_sales_log
     WHERE player_id = ? AND spot_id = ? AND created_at >= datetime('now', '-' || ? || ' minutes')`,
    [playerId, spotId, minutesBack]
  );
  return row?.vol ?? 0;
}

/** Total units sold by a player across ALL spots in the last 24 hours */
export async function getDailySellVolume(playerId: string): Promise<number> {
  const row = await queryOne<{ vol: number }>(
    `SELECT COALESCE(SUM(quantity), 0) AS vol FROM spot_sales_log
     WHERE player_id = ? AND created_at >= datetime('now', '-24 hours')`,
    [playerId]
  );
  return row?.vol ?? 0;
}

/** Most recent sell timestamp at a specific spot by a player */
export async function getLastSellAtSpot(playerId: string, spotId: string): Promise<Date | null> {
  const row = await queryOne<{ last_sale: Date }>(
    `SELECT MAX(created_at) AS last_sale FROM spot_sales_log
     WHERE player_id = ? AND spot_id = ?`,
    [playerId, spotId]
  );
  return row?.last_sale ?? null;
}

// ── Place Messages (face-to-face chat) ────────────────────

export interface PlaceMessageRow {
  id: string;
  location_type: string;
  location_id: string | null;
  city: string;
  sender_id: string;
  sender_type: 'player' | 'agent';
  sender_name: string;
  content: string;
  message_type: string;
  context_tag: string | null;
  expires_at: Date;
  created_at: Date;
}

/** Insert a place message with TTL (default 30 minutes) */
export async function createPlaceMessage(params: {
  city: string;
  locationType: string;
  locationId: string | null;
  senderId: string;
  senderType: 'player' | 'agent';
  senderName: string;
  content: string;
  messageType?: string;
  contextTag?: string | null;
  ttlMinutes?: number;
}): Promise<string> {
  const id = uuid();
  const ttl = params.ttlMinutes ?? 30;
  await execute(
    `INSERT INTO place_messages
       (id, location_type, location_id, city, sender_id, sender_type, sender_name,
        content, message_type, context_tag, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+' || ? || ' minutes'))`,
    [
      id, params.locationType, params.locationId, params.city,
      params.senderId, params.senderType, params.senderName,
      params.content, params.messageType ?? 'dialogue',
      params.contextTag ?? null, ttl,
    ]
  );
  return id;
}

/** Get recent place messages at a location */
export async function getRecentPlaceChat(
  city: string,
  locationType: string,
  locationId: string | null,
  sinceMinutes: number = 30,
  limit: number = 20,
): Promise<PlaceMessageRow[]> {
  if (locationId) {
    return query<PlaceMessageRow>(
      `SELECT * FROM place_messages
       WHERE city = ? AND location_type = ? AND location_id = ?
       AND created_at >= datetime('now', '-' || ? || ' minutes')
       AND expires_at > datetime('now')
       ORDER BY created_at DESC LIMIT ?`,
      [city, locationType, locationId, sinceMinutes, limit]
    );
  }
  // Street-level (location_id IS NULL)
  return query<PlaceMessageRow>(
    `SELECT * FROM place_messages
     WHERE city = ? AND location_type = ? AND location_id IS NULL
     AND created_at >= datetime('now', '-' || ? || ' minutes')
     AND expires_at > datetime('now')
     ORDER BY created_at DESC LIMIT ?`,
    [city, locationType, sinceMinutes, limit]
  );
}

/** Delete expired place messages */
export async function expirePlaceMessages(): Promise<number> {
  const result = await execute("DELETE FROM place_messages WHERE expires_at <= datetime('now')");
  return result.affectedRows;
}

/** Get recent messages by a specific sender (for dedup) */
export async function getPlaceMessagesForEntity(
  senderId: string,
  sinceMinutes: number = 5,
): Promise<PlaceMessageRow[]> {
  return query<PlaceMessageRow>(
    `SELECT * FROM place_messages
     WHERE sender_id = ? AND created_at >= datetime('now', '-' || ? || ' minutes')
     ORDER BY created_at DESC LIMIT 10`,
    [senderId, sinceMinutes]
  );
}

// ═══════════════════════════════════════════════════════════
// WESTERN UNION TRANSFERS
// ═══════════════════════════════════════════════════════════

export interface WUTransfer {
  id: string;
  sender_id: string;
  sender_type: 'player' | 'agent';
  receiver_id: string;
  receiver_type: 'player' | 'agent';
  amount_sent: number;
  amount_received: number;
  fee: number;
  city_sent: string;
  status: 'pending' | 'picked_up' | 'expired' | 'cancelled';
  sent_at: Date;
  picked_up_at: Date | null;
  expires_at: Date;
}

export async function createWUTransfer(transfer: Omit<WUTransfer, 'status' | 'sent_at' | 'picked_up_at'>): Promise<string> {
  const id = transfer.id;
  await execute(
    `INSERT INTO wu_transfers (id, sender_id, sender_type, receiver_id, receiver_type, amount_sent, amount_received, fee, city_sent, status, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [id, transfer.sender_id, transfer.sender_type, transfer.receiver_id, transfer.receiver_type,
     transfer.amount_sent, transfer.amount_received, transfer.fee, transfer.city_sent, transfer.expires_at]
  );
  return id;
}

export async function getWUTransfer(id: string): Promise<WUTransfer | null> {
  return queryOne<WUTransfer>('SELECT * FROM wu_transfers WHERE id = ?', [id]);
}

export async function getPendingWUTransfersForReceiver(receiverId: string): Promise<WUTransfer[]> {
  return query<WUTransfer>(
    `SELECT * FROM wu_transfers WHERE receiver_id = ? AND status = 'pending' AND expires_at > datetime('now') ORDER BY sent_at DESC`,
    [receiverId]
  );
}

export async function pickUpWUTransfer(id: string): Promise<boolean> {
  const result = await execute(
    `UPDATE wu_transfers SET status = 'picked_up', picked_up_at = datetime('now') WHERE id = ? AND status = 'pending'`,
    [id]
  );
  return (result as any).affectedRows > 0;
}

export async function expireWUTransfers(): Promise<WUTransfer[]> {
  const expired = await query<WUTransfer>(
    `SELECT * FROM wu_transfers WHERE status = 'pending' AND expires_at <= datetime('now')`,
    []
  );
  if (expired.length > 0) {
    await execute(
      `UPDATE wu_transfers SET status = 'expired' WHERE status = 'pending' AND expires_at <= datetime('now')`,
      []
    );
  }
  return expired;
}

export async function getWUSpotInCity(city: string): Promise<any | null> {
  return queryOne<any>(
    `SELECT * FROM spots WHERE city = ? AND spot_type = 'western_union' AND status = 'active' LIMIT 1`,
    [city]
  );
}

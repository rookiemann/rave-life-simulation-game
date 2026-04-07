/**
 * Prison Sim database queries -- isolated to prison_* tables only.
 *
 * SQLite port: Uses getDb() directly via query/execute helpers.
 * No connection pool, no retry logic needed.
 *
 * Patterns:
 *   - All reads go through queryRows/queryOne helpers
 *   - Repeated reads within a day use cachedQuery (facilities, agents)
 *   - Writes use direct exec or buffered via bufferWrite
 *   - INSERT-heavy operations (events, choices, economy) are buffered and flushed
 */

import { getDb } from '../db/sqlite.js';
import { cachedQuery, invalidateCache, bulkExecute } from '../db/db-layer.js';
import { v4 as uuid } from 'uuid';
import type {
  PrisonFacility, PrisonInmate, PrisonAgent, PrisonRelationship,
  PrisonSkill, PrisonEconomyTx, PrisonEvent, PrisonDailyChoice, PrisonVisitor,
  PhoneTier, InmateStatus, PrisonAgentRole, PrisonEventType, EventSeverity,
  PrisonTransactionType, VisitorType,
} from './models.js';
import type { PrisonLocation, RelationshipStage, PrisonSkillName, TimeBlock, FacilityType } from './config.js';

// ── Write Buffer ────────────────────────────────────────────
// Buffers INSERT statements and flushes them in one transaction.
// Prevents excessive individual INSERTs per time block.

const writeBuffer: Array<{ sql: string; params: any[] }> = [];
const FLUSH_THRESHOLD = 30; // auto-flush at 30 buffered writes

function bufferWrite(sql: string, params: any[]): void {
  writeBuffer.push({ sql, params });
  if (writeBuffer.length >= FLUSH_THRESHOLD) {
    // Fire-and-forget flush (awaited at day boundary via flushWrites)
    flushWrites().catch(err => console.error('Write buffer flush error:', err.message));
  }
}

/** Flush all buffered writes in a single transaction. Call at day/block boundaries. */
export async function flushWrites(): Promise<number> {
  if (writeBuffer.length === 0) return 0;
  const batch = writeBuffer.splice(0);
  await bulkExecute(getDb(), batch);
  return batch.length;
}

// ── Helpers ─────────────────────────────────────────────────

async function queryRows<T>(sql: string, params?: any[]): Promise<T[]> {
  const db = getDb();
  const stmt = db.prepare(sql);
  const safe = params?.map(p => {
    if (p === true) return 1;
    if (p === false) return 0;
    if (p !== null && p !== undefined && typeof p === 'object') return JSON.stringify(p);
    return p;
  });
  const rows = safe ? stmt.all(...safe) : stmt.all();
  return rows as T[];
}

async function queryOne<T>(sql: string, params?: any[]): Promise<T | null> {
  const rows = await queryRows<T>(sql, params);
  return rows[0] ?? null;
}

async function exec(sql: string, params?: any[]): Promise<void> {
  const db = getDb();
  const stmt = db.prepare(sql);
  const safe = params?.map(p => {
    if (p === true) return 1;
    if (p === false) return 0;
    if (p !== null && p !== undefined && typeof p === 'object') return JSON.stringify(p);
    return p;
  });
  if (safe) stmt.run(...safe); else stmt.run();
}

// ── Facilities ──────────────────────────────────────────────

export async function createFacility(f: Omit<PrisonFacility, 'id' | 'created_at'>): Promise<string> {
  const id = uuid();
  await exec(
    `INSERT INTO prison_facilities (id, city, name, facility_type, capacity, corruption_level,
     violence_level, contraband_flow, visiting_frequency_days, drug_testing)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, f.city, f.name, f.facility_type, f.capacity, f.corruption_level,
     f.violence_level, f.contraband_flow, f.visiting_frequency_days, f.drug_testing],
  );
  invalidateCache('prison_facilities');
  return id;
}

export async function getFacilityByCity(city: string, facilityType?: FacilityType): Promise<PrisonFacility | null> {
  return facilityType
    ? queryOne<PrisonFacility>('SELECT * FROM prison_facilities WHERE city = ? AND facility_type = ?', [city, facilityType])
    : queryOne<PrisonFacility>('SELECT * FROM prison_facilities WHERE city = ? LIMIT 1', [city]);
}

export async function getFacility(id: string): Promise<PrisonFacility | null> {
  // Facilities don't change -- cache aggressively
  return cachedQuery(`prison_fac_${id}`, () =>
    queryOne<PrisonFacility>('SELECT * FROM prison_facilities WHERE id = ?', [id])
  );
}

export async function getAllFacilities(): Promise<PrisonFacility[]> {
  return cachedQuery('prison_facilities', () =>
    queryRows<PrisonFacility>('SELECT * FROM prison_facilities')
  );
}

// ── Inmates ─────────────────────────────────────────────────

export async function admitInmate(data: {
  player_id: string; facility_id: string; case_id?: string;
  admitted_at: Date; release_at?: Date; commissary_balance?: number;
}): Promise<string> {
  const id = uuid();
  await exec(
    `INSERT INTO prison_inmates (id, player_id, facility_id, case_id, admitted_at, release_at,
     commissary_balance, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`,
    [id, data.player_id, data.facility_id, data.case_id || null,
     data.admitted_at, data.release_at || null, data.commissary_balance || 20],
  );
  invalidateCache('prison_active_inmates', `prison_inmates_${data.facility_id}`);
  return id;
}

export async function getInmate(id: string): Promise<PrisonInmate | null> {
  return queryOne<PrisonInmate>('SELECT * FROM prison_inmates WHERE id = ?', [id]);
}

export async function getInmateByPlayer(playerId: string): Promise<PrisonInmate | null> {
  return queryOne<PrisonInmate>(
    `SELECT * FROM prison_inmates WHERE player_id = ? AND status = 'active' LIMIT 1`,
    [playerId],
  );
}

export async function getActiveInmates(facilityId?: string): Promise<PrisonInmate[]> {
  if (facilityId) {
    return cachedQuery(`prison_inmates_${facilityId}`, () =>
      queryRows<PrisonInmate>(
        `SELECT * FROM prison_inmates WHERE facility_id = ? AND status = 'active'`, [facilityId],
      )
    );
  }
  return cachedQuery('prison_active_inmates', () =>
    queryRows<PrisonInmate>(`SELECT * FROM prison_inmates WHERE status = 'active'`)
  );
}

export async function updateInmate(id: string, updates: Partial<PrisonInmate>): Promise<void> {
  const fields: string[] = [];
  const values: any[] = [];
  for (const [key, val] of Object.entries(updates)) {
    if (key === 'id' || key === 'created_at') continue;
    fields.push(`${key} = ?`);
    values.push(val);
  }
  if (fields.length === 0) return;
  values.push(id);
  await exec(`UPDATE prison_inmates SET ${fields.join(', ')} WHERE id = ?`, values);
  invalidateCache('prison_active_inmates');
}

export async function releaseInmate(id: string): Promise<void> {
  await exec(
    `UPDATE prison_inmates SET status = 'released', updated_at = datetime('now') WHERE id = ?`, [id],
  );
  invalidateCache('prison_active_inmates');
}

// ── Prison Agents ───────────────────────────────────────────

export async function createPrisonAgent(a: Omit<PrisonAgent, 'id' | 'created_at'>): Promise<string> {
  const id = uuid();
  await exec(
    `INSERT INTO prison_agents (id, facility_id, name, role, personality, backstory,
     connection_city, connection_drug, connection_tier, crew_potential, crew_role,
     skill_teaches, is_corrupt, bribe_cost, shakedown_rate, release_day, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, a.facility_id, a.name, a.role, a.personality, a.backstory,
     a.connection_city, a.connection_drug, a.connection_tier, a.crew_potential, a.crew_role,
     a.skill_teaches, a.is_corrupt, a.bribe_cost, a.shakedown_rate, a.release_day, a.status],
  );
  invalidateCache(`prison_agents_${a.facility_id}`);
  return id;
}

export async function getAgentsByFacility(facilityId: string, role?: PrisonAgentRole): Promise<PrisonAgent[]> {
  if (role) {
    return queryRows<PrisonAgent>(
      `SELECT * FROM prison_agents WHERE facility_id = ? AND role = ? AND status = 'active'`,
      [facilityId, role],
    );
  }
  // Cache full agent list per facility -- doesn't change during a day
  return cachedQuery(`prison_agents_${facilityId}`, () =>
    queryRows<PrisonAgent>(
      `SELECT * FROM prison_agents WHERE facility_id = ? AND status = 'active'`, [facilityId],
    )
  );
}

export async function getPrisonAgent(id: string): Promise<PrisonAgent | null> {
  return cachedQuery(`prison_agent_${id}`, () =>
    queryOne<PrisonAgent>('SELECT * FROM prison_agents WHERE id = ?', [id])
  );
}

export async function updatePrisonAgent(id: string, updates: Partial<PrisonAgent>): Promise<void> {
  const fields: string[] = [];
  const values: any[] = [];
  for (const [key, val] of Object.entries(updates)) {
    if (key === 'id' || key === 'created_at') continue;
    fields.push(`${key} = ?`);
    values.push(val);
  }
  if (fields.length === 0) return;
  values.push(id);
  await exec(`UPDATE prison_agents SET ${fields.join(', ')} WHERE id = ?`, values);
  invalidateCache(`prison_agent_${id}`);
}

// ── Relationships ───────────────────────────────────────────

export async function createRelationship(inmateId: string, agentId: string): Promise<string> {
  const id = uuid();
  await exec(
    `INSERT INTO prison_relationships (id, inmate_id, agent_id) VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET id = id`,
    [id, inmateId, agentId],
  );
  invalidateCache(`prison_rels_${inmateId}`);
  return id;
}

export async function getRelationship(inmateId: string, agentId: string): Promise<PrisonRelationship | null> {
  return queryOne<PrisonRelationship>(
    `SELECT * FROM prison_relationships WHERE inmate_id = ? AND agent_id = ?`,
    [inmateId, agentId],
  );
}

export async function getRelationships(inmateId: string): Promise<PrisonRelationship[]> {
  return cachedQuery(`prison_rels_${inmateId}`, () =>
    queryRows<PrisonRelationship>(
      `SELECT * FROM prison_relationships WHERE inmate_id = ? ORDER BY trust DESC`,
      [inmateId],
    )
  );
}

export async function updateRelationship(id: string, updates: Partial<PrisonRelationship>): Promise<void> {
  const fields: string[] = [];
  const values: any[] = [];
  for (const [key, val] of Object.entries(updates)) {
    if (key === 'id' || key === 'created_at') continue;
    fields.push(`${key} = ?`);
    values.push(val);
  }
  if (fields.length === 0) return;
  values.push(id);
  await exec(`UPDATE prison_relationships SET ${fields.join(', ')} WHERE id = ?`, values);
  // Invalidate relationship caches for the affected inmate
  const rel = await queryOne<PrisonRelationship>('SELECT inmate_id FROM prison_relationships WHERE id = ?', [id]);
  if (rel) invalidateCache(`prison_rels_${rel.inmate_id}`);
}

// ── Skills ──────────────────────────────────────────────────

export async function getOrCreateSkill(playerId: string, skillName: PrisonSkillName): Promise<PrisonSkill> {
  const existing = await queryOne<PrisonSkill>(
    `SELECT * FROM prison_skills WHERE player_id = ? AND skill_name = ?`,
    [playerId, skillName],
  );
  if (existing) return existing;

  const id = uuid();
  await exec(
    `INSERT INTO prison_skills (id, player_id, skill_name, level, xp, xp_next_level)
     VALUES (?, ?, ?, 0, 0, 100)
     ON CONFLICT(id) DO UPDATE SET id = id`,
    [id, playerId, skillName],
  );
  return { id, player_id: playerId, skill_name: skillName, level: 0, xp: 0, xp_next_level: 100, source_facility: null, created_at: new Date(Date.now()), updated_at: new Date(Date.now()) };
}

export async function addSkillXP(playerId: string, skillName: PrisonSkillName, amount: number, facilityId?: string): Promise<{ leveled: boolean; newLevel: number }> {
  const skill = await getOrCreateSkill(playerId, skillName);
  const newXP = skill.xp + amount;
  let leveled = false;
  let newLevel = skill.level;

  if (newXP >= skill.xp_next_level && skill.level < 3) {
    newLevel = skill.level + 1;
    const nextXP = newLevel >= 3 ? 99999 : (newLevel === 1 ? 300 : 700);
    await exec(
      `UPDATE prison_skills SET xp = ?, level = ?, xp_next_level = ?, source_facility = COALESCE(source_facility, ?)
       WHERE player_id = ? AND skill_name = ?`,
      [newXP, newLevel, nextXP, facilityId || null, playerId, skillName],
    );
    leveled = true;
  } else {
    await exec(
      `UPDATE prison_skills SET xp = ? WHERE player_id = ? AND skill_name = ?`,
      [newXP, playerId, skillName],
    );
  }

  return { leveled, newLevel };
}

export async function getPlayerSkills(playerId: string): Promise<PrisonSkill[]> {
  return queryRows<PrisonSkill>('SELECT * FROM prison_skills WHERE player_id = ?', [playerId]);
}

// ── Economy (buffered writes) ───────────────────────────────

export async function recordTransaction(tx: {
  inmate_id: string; transaction_type: PrisonTransactionType;
  counterparty_id?: string; amount: number; item?: string;
}): Promise<string> {
  const id = uuid();
  bufferWrite(
    `INSERT INTO prison_economy (id, inmate_id, transaction_type, counterparty_id, amount, item)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, tx.inmate_id, tx.transaction_type, tx.counterparty_id || null, tx.amount, tx.item || null],
  );
  return id;
}

// ── Events (buffered writes) ────────────────────────────────

export async function recordEvent(ev: {
  inmate_id: string; facility_id: string; event_type: PrisonEventType;
  severity: EventSeverity; description?: string; outcome?: string;
  affected_relationships?: any; xp_gained?: any; commissary_delta?: number;
}): Promise<string> {
  const id = uuid();
  bufferWrite(
    `INSERT INTO prison_events (id, inmate_id, facility_id, event_type, severity,
     description, outcome, affected_relationships, xp_gained, commissary_delta)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, ev.inmate_id, ev.facility_id, ev.event_type, ev.severity,
     ev.description || null, ev.outcome || null,
     ev.affected_relationships ? JSON.stringify(ev.affected_relationships) : null,
     ev.xp_gained ? JSON.stringify(ev.xp_gained) : null,
     ev.commissary_delta || 0],
  );
  return id;
}

export async function getRecentEvents(inmateId: string, limit: number = 20): Promise<PrisonEvent[]> {
  return queryRows<PrisonEvent>(
    `SELECT * FROM prison_events WHERE inmate_id = ? ORDER BY created_at DESC LIMIT ?`,
    [inmateId, limit],
  );
}

// ── Daily Choices (buffered writes) ─────────────────────────

export async function recordDailyChoice(dc: {
  inmate_id: string; game_day: number; time_block: TimeBlock;
  location_chosen: PrisonLocation; activity?: string;
  agent_interacted?: string; xp_gained?: any; event_triggered?: string;
}): Promise<string> {
  const id = uuid();
  // Use INSERT OR IGNORE to prevent duplicate (inmate_id, game_day, time_block) entries.
  bufferWrite(
    `INSERT OR IGNORE INTO prison_daily_choices (id, inmate_id, game_day, time_block, location_chosen,
     activity, agent_interacted, xp_gained, event_triggered)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, dc.inmate_id, dc.game_day, dc.time_block, dc.location_chosen,
     dc.activity || null, dc.agent_interacted || null,
     dc.xp_gained ? JSON.stringify(dc.xp_gained) : null, dc.event_triggered || null],
  );
  return id;
}

export async function getChoicesForDay(inmateId: string, gameDay: number): Promise<PrisonDailyChoice[]> {
  return queryRows<PrisonDailyChoice>(
    `SELECT * FROM prison_daily_choices WHERE inmate_id = ? AND game_day = ? ORDER BY time_block`,
    [inmateId, gameDay],
  );
}

// ── Visitors ────────────────────────────────────────────────

export async function scheduleVisitor(v: {
  inmate_id: string; visitor_type: VisitorType; visitor_agent_id?: string;
  visitor_name?: string; scheduled_day: number;
}): Promise<string> {
  const id = uuid();
  bufferWrite(
    `INSERT INTO prison_visitors (id, inmate_id, visitor_type, visitor_agent_id, visitor_name, scheduled_day)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, v.inmate_id, v.visitor_type, v.visitor_agent_id || null, v.visitor_name || null, v.scheduled_day],
  );
  return id;
}

export async function getVisitorsForDay(inmateId: string, gameDay: number): Promise<PrisonVisitor[]> {
  return queryRows<PrisonVisitor>(
    `SELECT * FROM prison_visitors WHERE inmate_id = ? AND scheduled_day = ? AND completed = 0`,
    [inmateId, gameDay],
  );
}

export async function completeVisit(id: string, outcome: string, smuggleSuccess?: boolean): Promise<void> {
  await exec(
    `UPDATE prison_visitors SET completed = 1, outcome = ?, smuggle_success = ? WHERE id = ?`,
    [outcome, smuggleSuccess ?? null, id],
  );
}

// ── Utility ─────────────────────────────────────────────────

export async function clearAllPrisonData(): Promise<void> {
  const tables = [
    'prison_visitors', 'prison_daily_choices', 'prison_events',
    'prison_economy', 'prison_skills', 'prison_relationships',
    'prison_agents', 'prison_inmates', 'prison_facilities',
  ];
  for (const t of tables) {
    await exec(`DELETE FROM ${t}`);
  }
  invalidateCache('prison_facilities', 'prison_active_inmates');
}

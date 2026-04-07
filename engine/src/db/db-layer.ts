/**
 * Database performance layer — tick cache, bulk write helpers.
 *
 * SQLite port: No retry logic needed (no connection pool / network errors).
 * Bulk ops use SQLite transactions via getDb().transaction().
 */

import { getDb } from './sqlite.js';

// ── Tick Read Cache ─────────────────────────────────────

const tickCache = new Map<string, any>();

export function clearTickCache(): void {
  tickCache.clear();
}

export async function cachedQuery<T>(
  key: string,
  fetcher: () => Promise<T>,
): Promise<T> {
  const existing = tickCache.get(key);
  if (existing !== undefined) return existing as T;

  const data = await fetcher();
  tickCache.set(key, data);
  return data;
}

export function invalidateCache(...keys: string[]): void {
  for (const k of keys) tickCache.delete(k);
}

// ── Retry Wrapper (passthrough for SQLite) ──────────────

export async function withRetry<T>(
  fn: () => Promise<T>,
  _maxRetries = 3,
  _baseDelayMs = 50,
): Promise<T> {
  // SQLite is in-process — no connection issues. Just call directly.
  return fn();
}

// ── Bulk Write Helpers ──────────────────────────────────

export interface BulkUpdate {
  id: string;
  fields: Record<string, any>;
}

/**
 * Execute many UPDATEs to a single table using one SQLite transaction.
 */
export async function bulkUpdateTable(
  _pool: any,  // ignored — uses getDb() directly
  table: string,
  updates: BulkUpdate[],
): Promise<number> {
  if (updates.length === 0) return 0;

  const db = getDb();
  let count = 0;

  const txn = db.transaction(() => {
    for (const update of updates) {
      const keys = Object.keys(update.fields);
      if (keys.length === 0) continue;
      const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
      const vals = keys.map(k => {
        const v = update.fields[k];
        if (v === true) return 1;
        if (v === false) return 0;
        if (v !== null && v !== undefined && typeof v === 'object') return JSON.stringify(v);
        return v;
      });
      db.prepare(`UPDATE \`${table}\` SET ${sets} WHERE id = ?`).run(...vals, update.id);
      count++;
    }
  });

  txn();
  return count;
}

/**
 * Bulk UPSERT for player_city_heat.
 */
export async function bulkSetCityHeats(
  _pool: any,
  updates: Array<{ id: string; playerId: string; city: string; heat: number }>,
): Promise<void> {
  if (updates.length === 0) return;

  const db = getDb();
  const txn = db.transaction(() => {
    for (const u of updates) {
      const clamped = Math.min(100, Math.max(0, u.heat));
      db.prepare(
        `INSERT INTO player_city_heat (id, player_id, city, heat, last_action)
         VALUES (?, ?, ?, ?, datetime('now'))
         ON CONFLICT(id) DO UPDATE SET heat = ?, last_action = datetime('now')`,
      ).run(u.id, u.playerId, u.city, clamped, clamped);
    }
  });
  txn();
}

/**
 * Bulk sync global heat from city heats.
 */
export async function bulkSyncGlobalHeats(
  _pool: any,
  playerIds: string[],
): Promise<void> {
  if (playerIds.length === 0) return;

  const db = getDb();
  const txn = db.transaction(() => {
    for (const pid of playerIds) {
      db.prepare(
        `UPDATE players SET heat = COALESCE(
           (SELECT MAX(heat) FROM player_city_heat WHERE player_id = ?),
           0
         ) WHERE id = ?`,
      ).run(pid, pid);
    }
  });
  txn();
}

/**
 * Execute a batch of arbitrary SQL statements in one transaction.
 */
export async function bulkExecute(
  _pool: any,
  statements: Array<{ sql: string; params: any[] }>,
): Promise<void> {
  if (statements.length === 0) return;

  const db = getDb();
  const txn = db.transaction(() => {
    for (const stmt of statements) {
      const params = stmt.params.map(p => {
        if (p === true) return 1;
        if (p === false) return 0;
        if (p !== null && p !== undefined && typeof p === 'object') return JSON.stringify(p);
        return p;
      });
      db.prepare(stmt.sql).run(...params);
    }
  });
  txn();
}

// ── Tick Lifecycle ──────────────────────────────────────

export function beginTick(): void {
  clearTickCache();
}

export async function endTick(): Promise<void> {
  clearTickCache();
}

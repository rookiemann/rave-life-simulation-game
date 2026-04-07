import Database from 'better-sqlite3';
import dotenv from 'dotenv';

dotenv.config();

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) {
    db = new Database(process.env.SQLITE_PATH || './game.db');
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
  }
  return db;
}

/** Sanitize params for SQLite: booleans → 0/1, objects/arrays → JSON string */
function sanitize(params?: any[]): any[] | undefined {
  if (!params) return params;
  return params.map(p => {
    if (p === true) return 1;
    if (p === false) return 0;
    if (p !== null && p !== undefined && typeof p === 'object') return JSON.stringify(p);
    return p;
  });
}

export async function query<T = any>(
  sql: string,
  params?: any[]
): Promise<T[]> {
  const stmt = getDb().prepare(sql);
  const safe = sanitize(params);
  const rows = safe ? stmt.all(...safe) : stmt.all();
  return rows as T[];
}

export async function queryOne<T = any>(
  sql: string,
  params?: any[]
): Promise<T | null> {
  const rows = await query<T>(sql, params);
  return rows[0] ?? null;
}

export async function execute(
  sql: string,
  params?: any[]
): Promise<{ insertId: number | bigint; affectedRows: number }> {
  const stmt = getDb().prepare(sql);
  const safe = sanitize(params);
  const info = safe ? stmt.run(...safe) : stmt.run();
  return { insertId: info.lastInsertRowid, affectedRows: info.changes };
}

export async function transaction<T>(
  fn: (db: Database.Database) => T
): Promise<T> {
  const txn = getDb().transaction(() => {
    return fn(getDb());
  });
  return txn();
}

export async function closeDb(): Promise<void> {
  if (db) {
    db.close();
    db = null;
  }
}

// Aliases for backward compatibility with mysql.ts API
export { closeDb as closePool };

/**
 * MySQL-compatible pool shim.
 * Many game files do `const pool = getPool(); pool.query(sql, params)`.
 * This wraps the SQLite db with a .query() that returns MySQL-style [rows].
 */
export interface PoolShim {
  query(sql: string, params?: any[]): Promise<[any[], any]>;
  execute(sql: string, params?: any[]): Promise<[any, any]>;
}

export function getPool(): PoolShim {
  return {
    async query(sql: string, params?: any[]): Promise<[any[], any]> {
      // MySQL pool.query() works for both SELECT and UPDATE/DELETE.
      // SQLite stmt.all() only works for SELECT. Detect and route accordingly.
      const trimmed = sql.trimStart().toUpperCase();
      if (trimmed.startsWith('SELECT') || trimmed.startsWith('SHOW') || trimmed.startsWith('PRAGMA')) {
        const rows = await query(sql, params);
        return [rows, []];
      }
      // Non-SELECT: use run() and return MySQL-compatible result
      const result = await execute(sql, params);
      return [{ affectedRows: result.affectedRows, insertId: result.insertId } as any, []];
    },
    async execute(sql: string, params?: any[]): Promise<[any, any]> {
      const result = await execute(sql, params);
      return [{ affectedRows: result.affectedRows, insertId: result.insertId }, []];
    },
  };
}

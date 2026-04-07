/**
 * mysql.ts — Compatibility shim that re-exports sqlite.ts
 * Many game files still dynamically import '../db/mysql.js'.
 * This redirects them to the SQLite backend.
 */
export { query, queryOne, execute, transaction, closeDb, closePool, getPool, getDb } from './sqlite.js';

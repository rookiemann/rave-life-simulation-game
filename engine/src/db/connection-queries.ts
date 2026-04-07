/**
 * Query layer for the unified connection system.
 * Operates on `connections` and `connection_memories` tables.
 *
 * Converted from MySQL to SQLite.
 */

import { randomUUID } from 'crypto';
import { query, queryOne, execute } from './sqlite.js';
import type {
  Connection, ConnectionMemory, ConnectionType, EntityType,
  UnifiedConnectionStatus, ConnectionFormation, ConnectionMemoryEventType,
} from './models.js';

// Inline clampTrust — avoids dependency on config/connections which may not exist yet
function clampTrust(val: number, min: number = -100, max: number = 100): number {
  return Math.max(min, Math.min(max, val));
}

// Embedding stubs — embeddings are disabled, always return null
async function embedText(_text: string): Promise<number[] | null> {
  return null;
}
function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function uuid(): string {
  return randomUUID();
}

// ── Connection CRUD ───────────────────────────────────────

export interface CreateConnectionParams {
  entity_a_id: string;
  entity_a_type: EntityType;
  entity_b_id: string;
  entity_b_type: EntityType;
  connection_type: ConnectionType;
  city: string;
  trust_score?: number;
  status?: UnifiedConnectionStatus;
  introduced_by?: string | null;
  formation_type?: ConnectionFormation;
  metadata?: Record<string, unknown> | null;
}

export async function createUnifiedConnection(params: CreateConnectionParams): Promise<string> {
  const id = uuid();
  await execute(
    `INSERT INTO connections
      (id, entity_a_id, entity_a_type, entity_b_id, entity_b_type,
       connection_type, city, trust_score, status, introduced_by,
       formation_type, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      params.entity_a_id,
      params.entity_a_type,
      params.entity_b_id,
      params.entity_b_type,
      params.connection_type,
      params.city,
      params.trust_score ?? 0,
      params.status ?? 'active',
      params.introduced_by ?? null,
      params.formation_type ?? 'manual',
      params.metadata ? JSON.stringify(params.metadata) : null,
    ]
  );
  return id;
}

export async function getConnectionById(id: string): Promise<Connection | null> {
  return queryOne<Connection>('SELECT * FROM connections WHERE id = ?', [id]);
}

export async function updateConnection(
  id: string,
  fields: Partial<Pick<Connection, 'trust_score' | 'status' | 'last_interaction' | 'total_interactions' | 'metadata'>>
): Promise<void> {
  if ('trust_score' in fields && typeof fields.trust_score === 'number') {
    fields.trust_score = Math.max(-100, Math.min(100, fields.trust_score));
  }
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map(k => `\`${k}\` = ?`).join(', ');
  const vals = keys.map(k => {
    const v = (fields as any)[k];
    return k === 'metadata' && typeof v === 'object' ? JSON.stringify(v) : v;
  });
  await execute(`UPDATE connections SET ${sets} WHERE id = ?`, [...vals, id]);
}

// ── Connection Lookups ────────────────────────────────────

export interface ConnectionFilterOpts {
  connection_type?: ConnectionType;
  status?: UnifiedConnectionStatus;
  city?: string;
}

export async function getConnectionsByEntity(
  entityId: string,
  entityType: EntityType,
  opts?: ConnectionFilterOpts
): Promise<Connection[]> {
  let sql = `SELECT * FROM connections
    WHERE ((entity_a_id = ? AND entity_a_type = ?) OR (entity_b_id = ? AND entity_b_type = ?))`;
  const params: unknown[] = [entityId, entityType, entityId, entityType];

  if (opts?.connection_type) {
    sql += ' AND connection_type = ?';
    params.push(opts.connection_type);
  }
  if (opts?.status) {
    sql += ' AND status = ?';
    params.push(opts.status);
  }
  if (opts?.city) {
    sql += ' AND city = ?';
    params.push(opts.city);
  }
  sql += ' ORDER BY created_at DESC';
  return query<Connection>(sql, params);
}

export async function getConnectionBetween(
  entityAId: string,
  entityBId: string
): Promise<Connection | null> {
  return queryOne<Connection>(
    `SELECT * FROM connections
     WHERE (entity_a_id = ? AND entity_b_id = ?)
        OR (entity_a_id = ? AND entity_b_id = ?)
     LIMIT 1`,
    [entityAId, entityBId, entityBId, entityAId]
  );
}

export async function getConnectionsByType(
  entityId: string,
  connectionType: ConnectionType
): Promise<Connection[]> {
  return query<Connection>(
    `SELECT * FROM connections
     WHERE (entity_a_id = ? OR entity_b_id = ?)
       AND connection_type = ?
       AND status = 'active'
     ORDER BY trust_score DESC`,
    [entityId, entityId, connectionType]
  );
}

export async function getConnectionsIntroducedBy(
  introducerConnectionId: string
): Promise<Connection[]> {
  return query<Connection>(
    'SELECT * FROM connections WHERE introduced_by = ?',
    [introducerConnectionId]
  );
}

export interface ConnectionSummaryRow extends Connection {
  other_name: string | null;
  other_agent_type: string | null;
}

export async function getPlayerConnectionSummary(
  playerId: string
): Promise<ConnectionSummaryRow[]> {
  return query<ConnectionSummaryRow>(
    `SELECT c.*,
            a.name AS other_name,
            a.agent_type AS other_agent_type
     FROM connections c
     LEFT JOIN agents a ON (
       (c.entity_b_id = a.id AND c.entity_a_id = ?)
       OR (c.entity_a_id = a.id AND c.entity_b_id = ?)
     )
     WHERE (c.entity_a_id = ? AND c.entity_a_type = 'player')
        OR (c.entity_b_id = ? AND c.entity_b_type = 'player')
     ORDER BY c.connection_type, c.trust_score DESC`,
    [playerId, playerId, playerId, playerId]
  );
}

// ── Trust Adjustment ──────────────────────────────────────

export async function adjustConnectionTrust(
  connectionId: string,
  trustDelta: number
): Promise<void> {
  // Try drug_connections first (most callers pass drug_connection IDs),
  // then fall back to connections table for unified connection IDs.
  const result = await execute(
    `UPDATE drug_connections
     SET reliability_score = MIN(100, MAX(0, reliability_score + ?))
     WHERE id = ?`,
    [trustDelta, connectionId]
  );
  if (result.affectedRows === 0) {
    await execute(
      `UPDATE connections
       SET trust_score = MIN(100, MAX(-100, trust_score + ?))
       WHERE id = ?`,
      [trustDelta, connectionId]
    );
  }
}

export async function recordInteraction(connectionId: string): Promise<void> {
  await execute(
    `UPDATE connections
     SET last_interaction = datetime('now'),
         total_interactions = total_interactions + 1
     WHERE id = ?`,
    [connectionId]
  );
}

// ── Connection Memories ───────────────────────────────────

export interface CreateMemoryParams {
  connection_id: string;
  event_type: ConnectionMemoryEventType;
  content: string;
  trust_delta?: number;
  importance?: number;
  is_traumatic?: boolean;
  actor_id?: string | null;
  city?: string | null;
}

export async function createConnectionMemory(params: CreateMemoryParams): Promise<string> {
  const id = uuid();

  // Compute embedding asynchronously (non-blocking — null if endpoint unavailable)
  const embedding = await embedText(params.content);
  if (!embedding) {
    console.warn(`[memory] EMBED_NULL connection_memory: connection=${params.connection_id} type=${params.event_type} — saved without embedding`);
  }

  try {
    await execute(
      `INSERT INTO connection_memories
        (id, connection_id, event_type, content, trust_delta, importance,
         is_traumatic, actor_id, city, embedding)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        params.connection_id,
        params.event_type,
        params.content,
        params.trust_delta ?? 0,
        params.importance ?? 5,
        params.is_traumatic ? 1 : 0,
        params.actor_id ?? null,
        params.city ?? null,
        embedding ? JSON.stringify(embedding) : null,
      ]
    );
  } catch (err: any) {
    console.warn(`[memory] FAILED connection_memory: connection=${params.connection_id} type=${params.event_type} err=${err.message}`);
    throw err;
  }

  const snippet = params.content.length > 80 ? params.content.slice(0, 80) + '...' : params.content;
  console.log(`[memory] CREATED connection_memory: connection=${params.connection_id} type=${params.event_type} importance=${params.importance ?? 5} traumatic=${params.is_traumatic ?? false} embed=${!!embedding} trust_delta=${params.trust_delta ?? 0} "${snippet}"`);

  // Also adjust trust on the connection
  if (params.trust_delta && params.trust_delta !== 0) {
    await adjustConnectionTrust(params.connection_id, params.trust_delta);
  }

  return id;
}

export async function getConnectionMemories(
  connectionId: string,
  limit: number = 50
): Promise<ConnectionMemory[]> {
  return query<ConnectionMemory>(
    `SELECT * FROM connection_memories
     WHERE connection_id = ?
     ORDER BY created_at DESC
     LIMIT ?`,
    [connectionId, limit]
  );
}

export async function getTraumaticMemories(
  connectionId: string
): Promise<ConnectionMemory[]> {
  return query<ConnectionMemory>(
    `SELECT * FROM connection_memories
     WHERE connection_id = ? AND is_traumatic = 1
     ORDER BY created_at DESC`,
    [connectionId]
  );
}

// ── Bulk Operations ───────────────────────────────────────

export async function getActiveConnectionsInCity(city: string): Promise<Connection[]> {
  return query<Connection>(
    `SELECT * FROM connections WHERE city = ? AND status = 'active'`,
    [city]
  );
}

export async function setConnectionStatus(
  connectionId: string,
  status: UnifiedConnectionStatus
): Promise<void> {
  await execute(
    'UPDATE connections SET status = ? WHERE id = ?',
    [status, connectionId]
  );
}

// ── Semantic Search ──────────────────────────────────────

interface ConnectionMemoryWithEmbedding extends ConnectionMemory {
  embedding: string | null;
}

/**
 * Search a single connection's memories by semantic similarity.
 * Falls back to recency if embeddings are unavailable.
 */
export async function searchConnectionMemories(
  connectionId: string,
  queryText: string,
  limit: number = 5
): Promise<ConnectionMemory[]> {
  const queryEmbedding = await embedText(queryText);

  // If embedding is unavailable, fall back to recency + importance
  if (!queryEmbedding) {
    console.warn(`[memory] SEARCH_EMBED_NULL connection: connection=${connectionId} query="${queryText.slice(0, 60)}" — falling back to recency`);
    const fallback = await query<ConnectionMemory>(
      `SELECT * FROM connection_memories
       WHERE connection_id = ?
       ORDER BY is_traumatic DESC, importance DESC, created_at DESC
       LIMIT ?`,
      [connectionId, limit]
    );
    console.log(`[memory] SEARCH connection: connection=${connectionId} query="${queryText.slice(0, 60)}" results=${fallback.length} semantic=false`);
    return fallback;
  }

  // Fetch all embedded memories for this connection
  const rows = await query<ConnectionMemoryWithEmbedding>(
    `SELECT * FROM connection_memories
     WHERE connection_id = ? AND embedding IS NOT NULL`,
    [connectionId]
  );

  // Score by cosine similarity
  const scored = rows.map(row => {
    const emb = JSON.parse(row.embedding!) as number[];
    return { ...row, score: cosineSimilarity(queryEmbedding, emb) };
  });

  scored.sort((a, b) => b.score - a.score);
  const results = scored.slice(0, limit).map(({ score, embedding, ...rest }) => rest as ConnectionMemory);
  console.log(`[memory] SEARCH connection: connection=${connectionId} query="${queryText.slice(0, 60)}" results=${results.length} semantic=true`);
  return results;
}

/**
 * Search across ALL of an entity's connection memories by semantic similarity.
 * Useful for proprioception — "what do I remember about betrayals?"
 */
export async function searchAllConnectionMemories(
  entityId: string,
  entityType: EntityType,
  queryText: string,
  limit: number = 10
): Promise<Array<ConnectionMemory & { connection_type: ConnectionType }>> {
  const queryEmbedding = await embedText(queryText);

  // Fallback: traumatic + high-importance, most recent
  if (!queryEmbedding) {
    console.warn(`[memory] SEARCH_ALL_CONNECTIONS_EMBED_NULL ${entityType}: entity=${entityId} query="${queryText.slice(0, 60)}" — falling back to recency`);
    const fallback = await query<ConnectionMemory & { connection_type: ConnectionType }>(
      `SELECT cm.*, COALESCE(c.connection_type, 'supplier') AS connection_type
       FROM connection_memories cm
       LEFT JOIN connections c ON cm.connection_id = c.id
       LEFT JOIN drug_connections dc ON cm.connection_id = dc.id
       WHERE (c.entity_a_id = ? AND c.entity_a_type = ?)
          OR (c.entity_b_id = ? AND c.entity_b_type = ?)
          OR (dc.player_id = ? AND ? = 'player')
          OR (dc.agent_id = ? AND ? = 'agent')
       ORDER BY cm.is_traumatic DESC, cm.importance DESC, cm.created_at DESC
       LIMIT ?`,
      [entityId, entityType, entityId, entityType, entityId, entityType, entityId, entityType, limit]
    );
    console.log(`[memory] SEARCH_ALL_CONNECTIONS ${entityType}: entity=${entityId} query="${queryText.slice(0, 60)}" results=${fallback.length} semantic=false`);
    return fallback;
  }

  // Fetch all embedded memories across all connections for this entity
  const rows = await query<ConnectionMemoryWithEmbedding & { connection_type: ConnectionType }>(
    `SELECT cm.*, COALESCE(c.connection_type, 'supplier') AS connection_type
     FROM connection_memories cm
     LEFT JOIN connections c ON cm.connection_id = c.id
     LEFT JOIN drug_connections dc ON cm.connection_id = dc.id
     WHERE ((c.entity_a_id = ? AND c.entity_a_type = ?)
        OR (c.entity_b_id = ? AND c.entity_b_type = ?)
        OR (dc.player_id = ? AND ? = 'player')
        OR (dc.agent_id = ? AND ? = 'agent'))
       AND cm.embedding IS NOT NULL`,
    [entityId, entityType, entityId, entityType, entityId, entityType, entityId, entityType]
  );

  const scored = rows.map(row => {
    const emb = JSON.parse(row.embedding!) as number[];
    return { ...row, score: cosineSimilarity(queryEmbedding, emb) };
  });

  scored.sort((a, b) => b.score - a.score);
  const results = scored.slice(0, limit).map(({ score, embedding, ...rest }) =>
    rest as ConnectionMemory & { connection_type: ConnectionType }
  );
  console.log(`[memory] SEARCH_ALL_CONNECTIONS ${entityType}: entity=${entityId} query="${queryText.slice(0, 60)}" results=${results.length} semantic=true`);
  return results;
}

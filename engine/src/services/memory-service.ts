/**
 * Universal Memory Service — embedding-powered memory for ALL characters.
 *
 * Provides a single API for creating, searching, and retrieving memories
 * for any entity in the game (agents AND players). Every memory gets an
 * embedding vector for semantic search.
 *
 * This replaces the patchwork of:
 * - Q.createAgentMemory (no embedding, no search)
 * - Q.createPlayerMemory (no embedding, no search)
 * - connection-queries.createConnectionMemory (has embedding — was the model for this)
 *
 * All three MySQL tables (agent_memories, player_memories, connection_memories)
 * are now unified under one service with consistent embedding + semantic search.
 */

import * as Q from '../db/queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { embedText, embedBatch, cosineSimilarity, isAvailable } from './embedding-client.js';

// ════════════════════════════════════════════════════════════
// TYPES
// ════════════════════════════════════════════════════════════

export type EntityType = 'agent' | 'player';

export interface CreateMemoryOptions {
  /** Who remembers this */
  entityId: string;
  /** Is the rememberer an agent or player? */
  entityType: EntityType;
  /** Who/what is this memory about? (player_id for agent memories, target player for player memories) */
  targetId: string | null;
  /** For agent-to-agent memories: the target agent ID */
  targetAgentId?: string | null;
  /** What kind of event created this memory */
  eventType: string;
  /** The memory content — natural language description */
  content: string;
  /** Emotional weight */
  emotionalWeight?: 'positive' | 'negative' | 'neutral';
  /** Importance 0-10 (drives retrieval priority and decay resistance) */
  importance?: number;
  /** Trust adjustment associated with this memory */
  trustDelta?: number;
  /** Permanent memory that never decays */
  isTraumatic?: boolean;
  /** City where this happened */
  city?: string | null;
}

export interface MemoryRecord {
  id: string;
  entityId: string;
  entityType: EntityType;
  targetId: string | null;
  targetAgentId: string | null;
  eventType: string;
  content: string;
  emotionalWeight: string;
  importance: number;
  isTraumatic: boolean;
  city: string | null;
  createdAt: string;
  /** Similarity score (only populated during semantic search) */
  similarityScore?: number;
}

// ════════════════════════════════════════════════════════════
// CREATE MEMORY
// ════════════════════════════════════════════════════════════

/**
 * Create a memory for any entity with embedding.
 * Automatically routes to the correct table (agent_memories or player_memories).
 */
export async function createMemory(opts: CreateMemoryOptions): Promise<string> {
  // Compute embedding (non-blocking — null if endpoint unavailable)
  const embedding = await embedText(opts.content);
  if (!embedding) {
    console.warn(`[memory] EMBED_NULL ${opts.entityType}_memory: entity=${opts.entityId} type=${opts.eventType} — saved without embedding`);
  }

  let id: string;
  if (opts.entityType === 'agent') {
    id = await createAgentMemoryWithEmbedding(opts, embedding);
  } else {
    id = await createPlayerMemoryWithEmbedding(opts, embedding);
  }

  const snippet = opts.content.length > 80 ? opts.content.slice(0, 80) + '...' : opts.content;
  console.log(`[memory] CREATED ${opts.entityType}_memory: entity=${opts.entityId} type=${opts.eventType} importance=${opts.importance ?? 5} traumatic=${opts.isTraumatic ?? false} embed=${!!embedding} "${snippet}"`);
  return id;
}

/**
 * Create memories in batch with embeddings computed in one request.
 * Much more efficient than individual creates during world seed or tick processing.
 */
export async function createMemoryBatch(memories: CreateMemoryOptions[]): Promise<string[]> {
  if (memories.length === 0) return [];

  // Batch embed all contents at once
  const contents = memories.map(m => m.content);
  const embeddings = await embedBatch(contents);
  if (!embeddings) {
    console.warn(`[memory] BATCH_EMBED_NULL: batch of ${memories.length} memories — all saved without embeddings`);
  }

  const ids: string[] = [];
  for (let i = 0; i < memories.length; i++) {
    const emb = embeddings ? embeddings[i] : null;
    const opts = memories[i];

    let id: string;
    if (opts.entityType === 'agent') {
      id = await createAgentMemoryWithEmbedding(opts, emb);
    } else {
      id = await createPlayerMemoryWithEmbedding(opts, emb);
    }
    ids.push(id);

    const snippet = opts.content.length > 80 ? opts.content.slice(0, 80) + '...' : opts.content;
    console.log(`[memory] CREATED_BATCH ${opts.entityType}_memory: entity=${opts.entityId} type=${opts.eventType} importance=${opts.importance ?? 5} traumatic=${opts.isTraumatic ?? false} embed=${!!emb} "${snippet}"`);
  }

  console.log(`[memory] BATCH_COMPLETE: ${ids.length} memories created`);
  return ids;
}

// ════════════════════════════════════════════════════════════
// SEMANTIC SEARCH
// ════════════════════════════════════════════════════════════

/**
 * Search an entity's memories by semantic similarity.
 * Returns the most relevant memories for a given query.
 *
 * Falls back to recency + importance if embeddings are unavailable.
 */
export async function searchMemories(
  entityId: string,
  entityType: EntityType,
  queryText: string,
  limit: number = 5,
): Promise<MemoryRecord[]> {
  const queryEmbedding = await embedText(queryText);
  if (!queryEmbedding) {
    console.warn(`[memory] SEARCH_EMBED_NULL ${entityType}: entity=${entityId} query="${queryText.slice(0, 60)}" — falling back to recency`);
  }

  let results: MemoryRecord[];
  if (entityType === 'agent') {
    results = await searchAgentMemories(entityId, queryEmbedding, limit);
  } else {
    results = await searchPlayerMemories(entityId, queryEmbedding, limit);
  }

  console.log(`[memory] SEARCH ${entityType}: entity=${entityId} query="${queryText.slice(0, 60)}" results=${results.length} semantic=${!!queryEmbedding}`);
  return results;
}

/**
 * Search memories about a specific target.
 * "What do I remember about this person?"
 */
export async function searchMemoriesAbout(
  entityId: string,
  entityType: EntityType,
  targetId: string,
  queryText: string,
  limit: number = 5,
): Promise<MemoryRecord[]> {
  const queryEmbedding = await embedText(queryText);

  let results: MemoryRecord[];
  if (entityType === 'agent') {
    results = await searchAgentMemoriesAbout(entityId, targetId, queryEmbedding, limit);
  } else {
    results = await searchPlayerMemoriesAbout(entityId, targetId, queryEmbedding, limit);
  }

  console.log(`[memory] SEARCH_ABOUT ${entityType}: entity=${entityId} target=${targetId} query="${queryText.slice(0, 60)}" results=${results.length}`);
  return results;
}

// ════════════════════════════════════════════════════════════
// RETRIEVAL (non-semantic)
// ════════════════════════════════════════════════════════════

/**
 * Get recent memories for an entity (no semantic search, just chronological).
 */
export async function getRecentMemories(
  entityId: string,
  entityType: EntityType,
  limit: number = 10,
): Promise<MemoryRecord[]> {
  let records: MemoryRecord[];
  if (entityType === 'agent') {
    const rows = await Q.getAgentMemories(entityId, limit);
    records = rows.map(toAgentMemoryRecord);
  } else {
    const rows = await Q.getRecentPlayerMemories(entityId, limit);
    records = rows.map(toPlayerMemoryRecord);
  }
  console.log(`[memory] GET_RECENT ${entityType}: entity=${entityId} retrieved=${records.length}`);
  return records;
}

/**
 * Get traumatic (permanent) memories for an entity.
 */
export async function getTraumaticMemories(
  entityId: string,
  entityType: EntityType,
): Promise<MemoryRecord[]> {
  let records: MemoryRecord[];
  if (entityType === 'agent') {
    const rows = await Q.getAgentTraumaticMemories(entityId);
    records = rows.map(toAgentMemoryRecord);
  } else {
    const rows = await Q.getPlayerTraumaticMemories(entityId);
    records = rows.map(toPlayerMemoryRecord);
  }
  console.log(`[memory] GET_TRAUMATIC ${entityType}: entity=${entityId} retrieved=${records.length}`);
  return records;
}

/**
 * Build a memory context block for LLM proprioception.
 * Combines traumatic memories (always included) + semantically relevant recent memories.
 *
 * @param entityId - Who is remembering
 * @param entityType - agent or player
 * @param situationContext - What's happening now (used as semantic query)
 * @param maxMemories - Maximum total memories to include
 */
export async function buildMemoryBlock(
  entityId: string,
  entityType: EntityType,
  situationContext: string,
  maxMemories: number = 8,
): Promise<string> {
  // D16: Always include traumatic memories — guarantee minimum 2 slots for trauma
  const traumatic = await getTraumaticMemories(entityId, entityType);
  const minTraumaSlots = Math.min(traumatic.length, Math.max(2, Math.floor(maxMemories / 2)));
  const includedTrauma = traumatic.slice(0, minTraumaSlots);

  // Fill remaining slots with semantically relevant memories
  const remainingSlots = maxMemories - includedTrauma.length;
  let relevant: MemoryRecord[] = [];
  if (remainingSlots > 0 && situationContext) {
    relevant = await searchMemories(entityId, entityType, situationContext, remainingSlots);
    // Deduplicate against trauma
    const traumaIds = new Set(includedTrauma.map(m => m.id));
    relevant = relevant.filter(m => !traumaIds.has(m.id));
    // D16: Recency tiebreaker — among equal-relevance memories, prefer newer ones
    relevant.sort((a, b) => {
      const scoreDiff = (b.similarityScore ?? 0) - (a.similarityScore ?? 0);
      if (Math.abs(scoreDiff) < 0.05) {
        // Within 5% relevance, prefer newer
        return new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime();
      }
      return scoreDiff;
    });
    relevant = relevant.slice(0, remainingSlots);
  }

  // Format for prompt
  const lines: string[] = [];

  if (includedTrauma.length > 0) {
    lines.push('PERMANENT MEMORIES (things you will never forget):');
    for (const m of includedTrauma) {
      lines.push(`- [${m.eventType}] ${m.content}`);
    }
  }

  if (relevant.length > 0) {
    lines.push('');
    lines.push('RELEVANT MEMORIES:');
    for (const m of relevant) {
      const score = m.similarityScore ? ` (relevance: ${Math.round(m.similarityScore * 100)}%)` : '';
      lines.push(`- [${m.eventType}] ${m.content}${score}`);
    }
  }

  if (lines.length === 0) {
    console.log(`[memory] BUILD_BLOCK ${entityType}: entity=${entityId} traumatic=0 relevant=0 — no memories`);
    return 'No significant memories yet.';
  }

  console.log(`[memory] BUILD_BLOCK ${entityType}: entity=${entityId} traumatic=${includedTrauma.length} relevant=${relevant.length} total_lines=${lines.length}`);
  return lines.join('\n');
}

// ════════════════════════════════════════════════════════════
// REFLECT — SITUATION-AWARE MEMORY RETRIEVAL FOR DECISION CHAIN
// ════════════════════════════════════════════════════════════

/**
 * Retrieve memories relevant to the player's current situation for the reflect step.
 * Uses event_type filtering (not embeddings) to surface contextually appropriate memories.
 */
export async function getReflectMemories(
  playerId: string,
  situation: {
    heat: number;
    cashDirty: number;
    hasInventory: boolean;
    wasRobbed: boolean;
    city: string;
    drug: string;
  },
  limit: number = 3,
): Promise<Array<{ content: string; event_type: string }>> {
  const types: string[] = [];

  // Cash/robbery exposure → surface robbery and territory loss memories
  if (situation.wasRobbed || situation.cashDirty > 5000) {
    types.push('robbery_victim', 'territory_steal');
  }

  // Heat pressure → surface cop and arrest memories
  if (situation.heat > 25) {
    types.push('cop_encounter', 'witnessed_arrest');
  }

  // Holding product → surface deal outcome memories
  if (situation.hasInventory) {
    types.push('drug_sale', 'good_business', 'price_undercut');
  }

  // Always include betrayal (high-impact) and recent social
  types.push('betrayal', 'friendly_approach');

  if (types.length === 0) return [];

  try {
    const placeholders = types.map(() => '?').join(',');
    const rows: any[] = await rawQuery(
      `SELECT content, event_type FROM player_memories
       WHERE subject_id = ? AND event_type IN (${placeholders})
       ORDER BY importance DESC, created_at DESC
       LIMIT ?`,
      [playerId, ...types, limit],
    );
    return rows.map(r => ({
      content: String(r.content ?? '').slice(0, 80),
      event_type: String(r.event_type ?? ''),
    }));
  } catch (err) {
    console.log(`[memory] REFLECT_MEMORIES error for ${playerId}: ${(err as Error).message}`);
    return [];
  }
}

// ════════════════════════════════════════════════════════════
// INTERNAL — AGENT MEMORY OPERATIONS
// ════════════════════════════════════════════════════════════

async function createAgentMemoryWithEmbedding(
  opts: CreateMemoryOptions,
  embedding: number[] | null,
): Promise<string> {
  return Q.createAgentMemoryFull({
    agent_id: opts.entityId,
    player_id: opts.targetId,
    target_agent_id: opts.targetAgentId ?? null,
    event_type: opts.eventType,
    content: opts.content,
    emotional_weight: opts.emotionalWeight ?? 'neutral',
    importance: opts.importance ?? 5,
    is_traumatic: opts.isTraumatic ?? false,
    city: opts.city ?? null,
    embedding: embedding ? JSON.stringify(embedding) : null,
  });
}

async function searchAgentMemories(
  agentId: string,
  queryEmbedding: number[] | null,
  limit: number,
): Promise<MemoryRecord[]> {
  if (!queryEmbedding) {
    // Fallback: recency + importance
    const rows = await Q.getAgentMemories(agentId, limit);
    return rows.map(toAgentMemoryRecord);
  }

  // Fetch all embedded memories
  const rows = await Q.getAgentMemoriesWithEmbedding(agentId);
  return rankBySimilarity(rows, queryEmbedding, limit, 'agent');
}

async function searchAgentMemoriesAbout(
  agentId: string,
  targetId: string,
  queryEmbedding: number[] | null,
  limit: number,
): Promise<MemoryRecord[]> {
  if (!queryEmbedding) {
    const rows = await Q.getAgentMemoriesAbout(agentId, targetId, limit);
    return rows.map(toAgentMemoryRecord);
  }

  const rows = await Q.getAgentMemoriesAboutWithEmbedding(agentId, targetId);
  return rankBySimilarity(rows, queryEmbedding, limit, 'agent');
}

// ════════════════════════════════════════════════════════════
// INTERNAL — PLAYER MEMORY OPERATIONS
// ════════════════════════════════════════════════════════════

async function createPlayerMemoryWithEmbedding(
  opts: CreateMemoryOptions,
  embedding: number[] | null,
): Promise<string> {
  return Q.createPlayerMemoryFull({
    subject_id: opts.entityId,
    target_id: opts.targetId ?? '',
    event_type: opts.eventType,
    content: opts.content,
    trust_delta: opts.trustDelta ?? 0,
    importance: opts.importance ?? 5,
    is_traumatic: opts.isTraumatic ?? false,
    city: opts.city ?? null,
    embedding: embedding ? JSON.stringify(embedding) : null,
  });
}

async function searchPlayerMemories(
  playerId: string,
  queryEmbedding: number[] | null,
  limit: number,
): Promise<MemoryRecord[]> {
  if (!queryEmbedding) {
    const rows = await Q.getRecentPlayerMemories(playerId, limit);
    return rows.map(toPlayerMemoryRecord);
  }

  const rows = await Q.getPlayerMemoriesWithEmbedding(playerId);
  return rankBySimilarity(rows, queryEmbedding, limit, 'player');
}

async function searchPlayerMemoriesAbout(
  playerId: string,
  targetId: string,
  queryEmbedding: number[] | null,
  limit: number,
): Promise<MemoryRecord[]> {
  if (!queryEmbedding) {
    const rows = await Q.getPlayerMemories(playerId, targetId, limit);
    return rows.map(toPlayerMemoryRecord);
  }

  const rows = await Q.getPlayerMemoriesAboutWithEmbedding(playerId, targetId);
  return rankBySimilarity(rows, queryEmbedding, limit, 'player');
}

// ════════════════════════════════════════════════════════════
// SHARED UTILITIES
// ════════════════════════════════════════════════════════════

function rankBySimilarity(
  rows: any[],
  queryEmbedding: number[],
  limit: number,
  type: EntityType,
): MemoryRecord[] {
  const scored = rows
    .filter(row => row.embedding)
    .map(row => {
      const emb = typeof row.embedding === 'string' ? JSON.parse(row.embedding) : row.embedding;
      const score = cosineSimilarity(queryEmbedding, emb);
      const record = type === 'agent' ? toAgentMemoryRecord(row) : toPlayerMemoryRecord(row);
      return { ...record, similarityScore: score };
    });

  scored.sort((a, b) => (b.similarityScore ?? 0) - (a.similarityScore ?? 0));
  return scored.slice(0, limit);
}

function toAgentMemoryRecord(row: any): MemoryRecord {
  return {
    id: row.id,
    entityId: row.agent_id,
    entityType: 'agent',
    targetId: row.player_id,
    targetAgentId: row.target_agent_id ?? null,
    eventType: row.event_type,
    content: row.content,
    emotionalWeight: row.emotional_weight ?? 'neutral',
    importance: row.importance ?? 5,
    isTraumatic: !!row.is_traumatic,
    city: row.city ?? null,
    createdAt: row.created_at,
  };
}

function toPlayerMemoryRecord(row: any): MemoryRecord {
  return {
    id: row.id,
    entityId: row.subject_id,
    entityType: 'player',
    targetId: row.target_id,
    targetAgentId: null,
    eventType: row.event_type,
    content: row.content,
    emotionalWeight: 'neutral',
    importance: row.importance ?? 5,
    isTraumatic: !!row.is_traumatic,
    city: row.city ?? null,
    createdAt: row.created_at,
  };
}

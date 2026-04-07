/**
 * Runtime types for Rave Life llama.cpp port.
 * Combines llama_game infrastructure types with Rave Life game types.
 */

// ── LLM Types ────────────────────────────────────────────

export interface LLMRequest {
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  jsonMode?: boolean;
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMResponse {
  content: string;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  latencyMs: number;
  model: string;
}

// ── Server Config (llama-server) ─────────────────────────

export interface ServerConfig {
  modelPath: string;
  host: string;
  port: number;
  ctxSize: number;
  parallel: number;
  gpuLayers: number;
  cacheTypeK: string;
  cacheTypeV: string;
  batchSize: number;
  ubatchSize: number;
  flashAttn: boolean;
  cudaDevice?: number;
}

// ── GPU Profile ──────────────────────────────────────────

export interface GpuProfile {
  name: string;
  vramGb: number;
  parallel: number;
  ctxSize: number;
  cacheTypeK: string;
  cacheTypeV: string;
  flashAttn: boolean;
  description: string;
}

// ── Embedding Types ──────────────────────────────────────

export interface EmbeddingRequest {
  texts: string[];
  model?: string;
}

export interface EmbeddingResponse {
  embeddings: number[][];
  model: string;
  dimensions: number;
}

// ── Memory Types ─────────────────────────────────────────

export interface AgentMemoryRecord {
  id: string;
  agentId: string;
  content: string;
  type: MemoryType;
  importance: number;       // 1-10
  isTraumatic: boolean;     // Never decays
  createdAt: Date;
  lastAccessedAt: Date;
  accessCount: number;
}

export enum MemoryType {
  WORKING = 'working',
  EPISODIC = 'episodic',
  SEMANTIC = 'semantic',
}

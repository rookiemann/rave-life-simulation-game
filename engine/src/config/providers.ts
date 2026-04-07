/**
 * Provider Configuration — llama.cpp local inference.
 *
 * Merged from:
 * - llama_game pattern (LLMProviderConfig, getLLMProviderConfig)
 * - Rave Life domain (ProprioceptionLimits, LLMParams presets)
 */

import { getConfig } from './index.js';

// ════════════════════════════════════════════════════════════
// LLM PROVIDER CONFIG
// ════════════════════════════════════════════════════════════

export type ProviderType = 'local' | 'openrouter';

export interface LLMProviderConfig {
  baseUrl: string;
  apiKey?: string;
  model: string;
  isFrontier: boolean;
  maxContext: number;
  supportsJsonMode: boolean;
  supportsStructuredOutput: boolean;
  defaultParams: {
    temperature: number;
    topP: number;
    maxTokens: number;
  };
}

export function getLLMProviderConfig(): LLMProviderConfig {
  const config = getConfig();

  if (config.LLM_PROVIDER === 'openrouter') {
    return {
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: config.OPENROUTER_API_KEY,
      model: config.OPENROUTER_LLM_MODEL,
      isFrontier: true,
      maxContext: 200000,
      supportsJsonMode: true,
      supportsStructuredOutput: false,
      defaultParams: {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 1024,
      },
    };
  }

  // Local llama.cpp — Qwen 3.5-9B or Gemma 4 E4B
  return {
    baseUrl: config.VLLM_URL,
    model: config.VLLM_MODEL,
    isFrontier: false,
    maxContext: 2048,
    supportsJsonMode: false,
    supportsStructuredOutput: false,
    defaultParams: {
      temperature: 0.7,
      topP: 0.9,
      maxTokens: 200,
    },
  };
}

// Backward-compatible aliases
export function getLLMProvider(): ProviderType {
  return getConfig().LLM_PROVIDER as ProviderType;
}

export function isOpenRouter(): boolean {
  return getConfig().LLM_PROVIDER === 'openrouter';
}

export function getLLMConfig(): LLMProviderConfig & { headers: Record<string, string> } {
  const config = getLLMProviderConfig();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers['Authorization'] = `Bearer ${config.apiKey}`;
  return { ...config, headers };
}

// ════════════════════════════════════════════════════════════
// PROPRIOCEPTION LIMITS — tight context budget for local model
// ════════════════════════════════════════════════════════════

export interface ProprioceptionLimits {
  maxCrewMembers: number;
  maxSpots: number;
  maxRelationships: number;
  maxSocialRecs: number;
  maxIntel: number;
  maxLocalConnections: number;
  maxOtherCityConnections: number;
  maxTransactionHistory: number;
  maxMemories: number;
  truncationChars: number;
  showConnectionHistory: boolean;
  showMarketComparison: boolean;
  showCrewTrends: boolean;
  showTransactionLog: boolean;
}

export function getProprioceptionLimits(): ProprioceptionLimits {
  const provider = getLLMProviderConfig();

  if (provider.isFrontier) {
    return {
      maxCrewMembers: 12,
      maxSpots: 15,
      maxRelationships: 20,
      maxSocialRecs: 10,
      maxIntel: 15,
      maxLocalConnections: 15,
      maxOtherCityConnections: 20,
      maxTransactionHistory: 10,
      maxMemories: 20,
      truncationChars: 12000,
      showConnectionHistory: true,
      showMarketComparison: true,
      showCrewTrends: true,
      showTransactionLog: true,
    };
  }

  // Local model — tight context budget
  return {
    maxCrewMembers: 6,
    maxSpots: 8,
    maxRelationships: 10,
    maxSocialRecs: 5,
    maxIntel: 5,
    maxLocalConnections: 8,
    maxOtherCityConnections: 10,
    maxTransactionHistory: 0,
    maxMemories: 10,
    truncationChars: 4200,
    showConnectionHistory: false,
    showMarketComparison: false,
    showCrewTrends: false,
    showTransactionLog: false,
  };
}

// ════════════════════════════════════════════════════════════
// LLM PARAMETER PROFILES
// ════════════════════════════════════════════════════════════

export interface LLMParams {
  temperature: number;
  top_p: number;
  repetition_penalty?: number;
  max_tokens: number;
  stop?: string[];
}

/** Default params for player action decisions */
export function getPlayerDecisionParams(): LLMParams {
  return {
    temperature: 0.7,
    top_p: 0.8,
    repetition_penalty: 1.05,
    max_tokens: 200,
    stop: ['}\n\n', '\n\n{'],
  };
}

/** Default params for name generation */
export function getNameGenParams(): LLMParams {
  return {
    temperature: 0.95,
    top_p: 0.9,
    repetition_penalty: 1.2,
    max_tokens: 20,
  };
}

/** Default params for creative generation (assets, events) */
export function getCreativeParams(): LLMParams {
  return {
    temperature: 0.95,
    top_p: 0.9,
    repetition_penalty: 1.1,
    max_tokens: 60,
  };
}

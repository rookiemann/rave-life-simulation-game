/**
 * LLM Client compatibility wrapper.
 * Preserves the chatCompletion() function signature that all callers expect,
 * but delegates to the new LLMClient class from runtime/llm-client.ts.
 */

import { LLMClient } from '../runtime/llm-client.js';
import { getLLMProviderConfig } from '../config/providers.js';
import type { LLMParams } from '../config/providers.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionParams {
  messages: ChatMessage[];
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  repetition_penalty?: number;
  stop?: string[];
  response_format?: any;
  model?: string;
}

export interface ChatCompletionResult {
  content: string;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  error?: string;
  latencyMs: number;
}

// Singleton client instance
let _client: LLMClient | null = null;

function getClient(): LLMClient {
  if (!_client) {
    _client = new LLMClient({ maxConcurrent: 40, timeoutMs: 30000, maxRetries: 2 });
  }
  return _client;
}

/**
 * Make a chat completion call — backward-compatible wrapper.
 */
export async function chatCompletion(
  params: ChatCompletionParams,
  timeoutMs: number = 30_000,
): Promise<ChatCompletionResult> {
  const start = performance.now();

  try {
    const response = await getClient().chatCompletion({
      messages: params.messages,
      temperature: params.temperature,
      maxTokens: params.max_tokens,
      topP: params.top_p,
      jsonMode: !!params.response_format,
    });

    return {
      content: response.content,
      usage: {
        prompt_tokens: response.usage.promptTokens,
        completion_tokens: response.usage.completionTokens,
        total_tokens: response.usage.totalTokens,
      },
      latencyMs: response.latencyMs,
    };
  } catch (err: any) {
    return {
      content: '',
      latencyMs: performance.now() - start,
      error: err.message,
    };
  }
}

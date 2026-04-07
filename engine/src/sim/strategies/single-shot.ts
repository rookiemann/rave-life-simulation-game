/**
 * Single-Shot Strategy — wraps the legacy one-call approach.
 *
 * Everything crammed into one prompt: proprioception, state, actions, schemas.
 * Kept as baseline for A/B comparison with chained strategies.
 */

import type { PromptStrategy, ChainStep, StepContext } from '../prompt-strategy.js';
import type { PlayerAction } from '../player-ai.js';

/**
 * The single-shot strategy delegates to the existing buildPrompt/parseActionResponse
 * functions in player-llm.ts. It's a thin wrapper that lets those functions participate
 * in the strategy framework.
 *
 * Usage: pass buildPromptFn and parseFn from player-llm.ts when creating.
 */
export function createSingleShotStrategy(
  buildPromptFn: (persona: any, state: any) => string | Promise<string>,
  parseResponseFn: (raw: string, state: any, persona: any) => PlayerAction | null,
): PromptStrategy {
  const singleStep: ChainStep = {
    key: 'single',

    async build(ctx: StepContext) {
      // buildPromptFn returns a JSON string (the full request body).
      // We need to extract messages and schema from it for the caller interface.
      const raw = await buildPromptFn(ctx.persona, ctx.state);
      const requestBody = JSON.parse(raw);

      return {
        messages: requestBody.messages,
        schema: requestBody.response_format?.json_schema?.schema ?? {},
        maxTokens: requestBody.max_tokens ?? 200,
        temperature: requestBody.temperature ?? 0.7,
      };
    },

    parse(response: string, ctx: StepContext) {
      const action = parseResponseFn(response, ctx.state, ctx.persona);
      if (action) {
        return { data: { action: action.type }, nextStep: null, action };
      }
      return { data: {}, nextStep: null, error: 'Failed to parse single-shot response' };
    },
  };

  const steps = new Map<string, ChainStep>();
  steps.set('single', singleStep);

  return {
    name: 'single-shot',
    maxDepth: 1,
    steps,
    firstStep: 'single',

    shortCircuit(state: any, _persona: any): PlayerAction | null {
      if (state.activeTravel) {
        return { type: 'idle', details: { reason: 'traveling' } };
      }
      return null;
    },
  };
}

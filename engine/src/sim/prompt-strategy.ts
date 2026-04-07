/**
 * Prompt Strategy Framework — swappable LLM prompting pipelines.
 *
 * Supports chained multi-step decision trees (tight synapses, fewer options per call)
 * and single-shot (legacy) approaches. Model-agnostic runner.
 */

import type { PlayerAction } from './player-ai.js';

// ── Core Types ──────────────────────────────────────────

/**
 * State and persona types are passed as `any` through the strategy interface
 * to avoid circular imports with player-llm.ts. The concrete strategies
 * (hybrid, single-shot) know the actual shapes.
 */

/** Result of a single LLM HTTP call */
export interface LLMStepResult {
  raw: string;
  latencyMs: number;
  tokensGenerated: number;
  error?: string;
}

/** Accumulated result from the full chain */
export interface ChainResult {
  action: PlayerAction | null;
  fromLLM: boolean;
  totalLatencyMs: number;
  totalTokens: number;
  stepsCompleted: number;
  stepLog: Array<{ step: string; latencyMs: number; tokens: number; output: string }>;
  error?: string;
}

/** A single step in a prompt chain */
export interface ChainStep {
  /** Unique key for this step */
  key: string;

  /** Build the LLM request for this step (may be sync or async) */
  build(ctx: StepContext): {
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    schema: Record<string, any>;   // JSON schema for constrained decoding
    maxTokens?: number;
    temperature?: number;
    stop?: string[];               // optional stop sequences
  } | Promise<{
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    schema: Record<string, any>;
    maxTokens?: number;
    temperature?: number;
    stop?: string[];
  }>;

  /**
   * Parse the LLM response and decide what happens next.
   * Returns the parsed data + optionally the next step key.
   * If `nextStep` is null, the chain is complete.
   * If `action` is set, that's the final action (chain done).
   */
  parse(response: string, ctx: StepContext): {
    data: Record<string, any>;
    nextStep: string | null;
    action?: PlayerAction;
    error?: string;
  } | Promise<{
    data: Record<string, any>;
    nextStep: string | null;
    action?: PlayerAction;
    error?: string;
  }>;
}

/** Context passed through all chain steps */
export interface StepContext {
  state: any;         // PlayerGameState
  persona: any;       // PlayerPersona
  priorSteps: Array<{ key: string; data: Record<string, any> }>;
}

/** A complete prompt strategy (chain of steps) */
export interface PromptStrategy {
  name: string;
  maxDepth: number;
  steps: Map<string, ChainStep>;
  firstStep: string;

  /**
   * Optional: skip the chain entirely and return a fast action.
   * Use for obvious situations (traveling, in jail, heat 95+).
   * Return null to proceed with the full chain.
   */
  shortCircuit?(state: any, persona: any): PlayerAction | null;
}

// ── LLM Caller Interface ────────────────────────────────

/** Abstract LLM caller — decoupled from fetch/vLLM specifics */
export interface LLMCaller {
  call(params: {
    messages: Array<{ role: string; content: string }>;
    schema: Record<string, any>;
    maxTokens: number;
    temperature: number;
    stop?: string[];
  }): Promise<LLMStepResult>;
}

// ── Chain Runner ─────────────────────────────────────────

/**
 * Execute a prompt strategy chain against the LLM.
 * Each step narrows the decision space until a final action is produced.
 */
export async function runChain(
  strategy: PromptStrategy,
  state: any,
  persona: any,
  caller: LLMCaller,
): Promise<ChainResult> {
  // Check short-circuit first (obvious decisions skip LLM entirely)
  if (strategy.shortCircuit) {
    const fast = strategy.shortCircuit(state, persona);
    if (fast) {
      // Build short-circuit reason for logging
      const reason = fast.details?.reason ?? fast.type;
      const travelInfo = state.activeTravel
        ? `(${state.activeTravel.from_city ?? '?'}→${state.activeTravel.to_city ?? '?'}, ${state.activeTravel.ticks_remaining ?? '?'} ticks left)`
        : '';
      console.log(`[llm] SHORTCIRCUIT player=${persona.name ?? '?'} reason=${reason}${travelInfo}`);
      return {
        action: fast,
        fromLLM: false,
        totalLatencyMs: 0,
        totalTokens: 0,
        stepsCompleted: 0,
        stepLog: [],
      };
    }
  }

  const ctx: StepContext = { state, persona, priorSteps: [] };
  const stepLog: ChainResult['stepLog'] = [];
  let totalLatencyMs = 0;
  let totalTokens = 0;

  let currentStepKey: string | null = strategy.firstStep;

  for (let depth = 0; depth < strategy.maxDepth && currentStepKey; depth++) {
    const step = strategy.steps.get(currentStepKey);
    if (!step) {
      return {
        action: null, fromLLM: false, totalLatencyMs, totalTokens,
        stepsCompleted: depth,
        stepLog,
        error: `Unknown step: ${currentStepKey}`,
      };
    }

    // Build request (may be sync or async)
    const req = await step.build(ctx);

    // Estimate prompt tokens (all message content / 4)
    const promptChars = req.messages.reduce((s, m) => s + (m.content?.length ?? 0), 0);
    const promptTokenEstimate = Math.round(promptChars / 4);

    // Log full prompt to debug file
    try {
      const fs = await import('fs');
      const promptLog = req.messages.map((m: any) => `[${m.role}] ${m.content}`).join('\n');
      fs.appendFileSync('./sim-output/agent-debug.log',
        `\n[LLM_PROMPT] player=${persona.name ?? '?'} step=${currentStepKey} tokens~${promptTokenEstimate}\n${promptLog}\n`);
    } catch { /* best effort */ }

    // Call LLM
    const result = await caller.call({
      messages: req.messages,
      schema: req.schema,
      maxTokens: req.maxTokens ?? 150,
      temperature: req.temperature ?? 0.7,
      stop: req.stop,
    });

    totalLatencyMs += result.latencyMs;
    totalTokens += result.tokensGenerated;
    stepLog.push({
      step: currentStepKey,
      latencyMs: result.latencyMs,
      tokens: result.tokensGenerated,
      output: result.raw.slice(0, 200),
    });

    // Log response to debug file
    try {
      const fs = await import('fs');
      fs.appendFileSync('./sim-output/agent-debug.log',
        `[LLM_RESPONSE] player=${persona.name ?? '?'} step=${currentStepKey} tokens=${result.tokensGenerated} latency=${result.latencyMs.toFixed(0)}ms\n${result.raw}\n`);
    } catch { /* best effort */ }

    // Log token/cost tracking per step
    console.log(`[llm] STEP player=${persona.name ?? '?'} step=${currentStepKey} promptTokens~${promptTokenEstimate} completionTokens=${result.tokensGenerated} latency=${result.latencyMs}ms`);

    if (result.error) {
      console.log(`[llm] STEP_ERROR player=${persona.name ?? '?'} step=${currentStepKey} error="${result.error}"`);
      return {
        action: null, fromLLM: false, totalLatencyMs, totalTokens,
        stepsCompleted: depth + 1,
        stepLog,
        error: `Step ${currentStepKey}: ${result.error}`,
      };
    }

    // Parse response
    const parsed = await step.parse(result.raw, ctx);

    if (parsed.error) {
      console.log(`[llm] PARSE_FAIL player=${persona.name ?? '?'} step=${currentStepKey} raw="${result.raw.slice(0, 200)}" error="${parsed.error}"`);
      return {
        action: null, fromLLM: false, totalLatencyMs, totalTokens,
        stepsCompleted: depth + 1,
        stepLog,
        error: `Step ${currentStepKey} parse: ${parsed.error}`,
      };
    }

    // Record step result for next steps
    ctx.priorSteps.push({ key: currentStepKey, data: parsed.data });

    // If action is produced, we're done
    if (parsed.action) {
      return {
        action: parsed.action,
        fromLLM: true,
        totalLatencyMs,
        totalTokens,
        stepsCompleted: depth + 1,
        stepLog,
      };
    }

    // Move to next step
    currentStepKey = parsed.nextStep;
  }

  // Chain exhausted without producing an action
  return {
    action: null, fromLLM: false, totalLatencyMs, totalTokens,
    stepsCompleted: strategy.maxDepth,
    stepLog,
    error: 'Chain exhausted without action',
  };
}

/**
 * Lightweight Engine class stub replacing ai-character-engine.
 *
 * Routes all subsystem calls to the game's own implementations:
 * - runner.runDecision → LLMClient
 * - tools.execute → in-memory tool registry
 * - memory.recordEvent → SQLite-based memory service
 * - chatWith → LLMClient
 */

import type {
  EngineConfig,
  GamePlugin,
  ToolDefinition,
  ToolExecutorFn,
  ToolResult,
  ToolExecutionContext,
  GameEvent,
  AgentDecisionRequest,
  AgentDecisionResult,
  ChatMessage,
  MemoryRecord,
} from './types.js';

import { v4 as uuid } from 'uuid';
import { LLMClient } from '../runtime/llm-client.js';

// ── Tool Registry ────────────────────────────────────────

class ToolRegistry {
  private tools: Map<string, { definition: ToolDefinition; executor: ToolExecutorFn }> = new Map();

  register(definition: ToolDefinition, executor: ToolExecutorFn): void {
    this.tools.set(definition.name, { definition, executor });
  }

  registerAll(tools: Array<{ definition: ToolDefinition; executor: ToolExecutorFn }>): void {
    for (const t of tools) this.register(t.definition, t.executor);
  }

  async execute(
    toolName: string,
    args: Record<string, unknown>,
    context?: ToolExecutionContext,
  ): Promise<ToolResult> {
    const tool = this.tools.get(toolName);
    if (!tool) return { success: false, error: `Unknown tool: ${toolName}` };
    return tool.executor(args, context);
  }

  getAllDefinitions(): ToolDefinition[] {
    return Array.from(this.tools.values()).map(t => t.definition);
  }

  getDefinitionsForCategory(category: string): ToolDefinition[] {
    return this.getAllDefinitions().filter(d => d.category === category);
  }

  has(toolName: string): boolean {
    return this.tools.has(toolName);
  }
}

// ── Memory Manager Stub ──────────────────────────────────

class MemoryManager {
  recordEvent(
    characterId: string,
    playerId: string,
    event: GameEvent,
    content: string,
    summary: string,
    tags: string[],
  ): void {
    // Stub — game uses its own agent_memories / player_memories tables directly
    // via services/memory-service.ts. This is kept for API compatibility.
  }

  recordTrauma(
    characterId: string,
    playerId: string,
    content: string,
    summary: string,
    tags: string[],
  ): void {
    // Stub — same as above
  }

  getContext(
    characterId: string,
    playerId: string,
    options?: { tags?: string[]; eventType?: string },
  ): { episodicMemories: MemoryRecord[]; workingMemory: any[]; summary: any } {
    return { episodicMemories: [], workingMemory: [], summary: null };
  }
}

// ── Agent Runner Stub ────────────────────────────────────

class AgentRunner {
  private llmClient: LLMClient;

  constructor(llmClient: LLMClient) {
    this.llmClient = llmClient;
  }

  async runDecision(request: AgentDecisionRequest): Promise<AgentDecisionResult> {
    // The game's agent-scheduler.ts already has its own LLM decision pipeline
    // that bypasses this method for most agent types. This stub handles
    // the few remaining cases where engine.runner.runDecision is called directly.
    const start = Date.now();

    const toolList = request.availableTools
      .map((t, i) => `${i + 1}. ${t.name}: ${t.description}`)
      .join('\n');

    const systemPrompt = `You are an AI agent. Choose the best action from the available tools. Reply with ONLY the number of your choice.`;
    const userPrompt = `${JSON.stringify(request.proprioception?.custom ?? {})}\n\nAvailable actions:\n${toolList}\n\nWhat do you do?`;

    try {
      const response = await this.llmClient.chatCompletion({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        maxTokens: 16,
        temperature: 0.7,
      });

      const choiceNum = parseInt(response.content.trim()) - 1;
      const chosenTool = request.availableTools[choiceNum];

      return {
        characterId: request.characterId,
        action: chosenTool
          ? { toolName: chosenTool.name, arguments: {} }
          : { type: 'idle' as const, thought: response.content },
        reasoning: chosenTool
          ? `Chose action: ${chosenTool.name} — ${chosenTool.description}`
          : `Idle (unrecognized choice: ${response.content})`,
        tokensUsed: response.usage.totalTokens,
        inferenceTier: 'light',
        durationMs: Date.now() - start,
      };
    } catch {
      return {
        characterId: request.characterId,
        action: { type: 'idle' as const },
        tokensUsed: 0,
        inferenceTier: 'light',
        durationMs: Date.now() - start,
      };
    }
  }
}

// ── Engine Class ─────────────────────────────────────────

export class Engine {
  public readonly tools: ToolRegistry;
  public readonly memory: MemoryManager;
  public readonly runner: AgentRunner;

  private plugin: GamePlugin | null = null;
  private config: EngineConfig;
  private llmClient: LLMClient;

  constructor(config: EngineConfig) {
    this.config = config;
    this.tools = new ToolRegistry();
    this.memory = new MemoryManager();
    this.llmClient = new LLMClient({
      maxConcurrent: config.inference.maxConcurrency ?? 40,
      timeoutMs: config.inference.timeoutMs ?? 30000,
      maxRetries: config.inference.maxRetries ?? 2,
    });
    this.runner = new AgentRunner(this.llmClient);
  }

  async loadPlugin(plugin: GamePlugin): Promise<void> {
    this.plugin = plugin;

    // Register tools
    const tools = plugin.getTools();
    this.tools.registerAll(tools);

    // Initialize plugin
    if (plugin.initialize) {
      await plugin.initialize();
    }

    console.log(`[engine] Plugin "${plugin.name}" loaded (${tools.length} tools)`);
  }

  async healthCheck(): Promise<{ inference: boolean; database: boolean }> {
    let inference = false;
    let database = false;

    // Check LLM server
    try {
      const config = this.config.inference;
      const url = `${config.baseUrl.replace('/v1', '')}/health`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      inference = res.ok;
    } catch {
      // not running
    }

    // Check SQLite
    try {
      const { getDb } = await import('../db/sqlite.js');
      getDb().pragma('integrity_check');
      database = true;
    } catch {
      // db error
    }

    return { inference, database };
  }

  async chatWith(
    characterId: string,
    message: string,
    playerId?: string,
  ): Promise<ChatMessage> {
    const response = await this.llmClient.chatCompletion({
      messages: [
        { role: 'system', content: 'You are an AI character in a game. Respond in character.' },
        { role: 'user', content: message },
      ],
      maxTokens: 200,
      temperature: 0.7,
    });

    return {
      id: uuid(),
      characterId,
      playerId: playerId ?? 'system',
      role: 'character',
      content: response.content,
      createdAt: Date.now(),
    };
  }

  async stop(): Promise<void> {
    if (this.plugin?.shutdown) {
      await this.plugin.shutdown();
    }
    try {
      const { closeDb } = await import('../db/sqlite.js');
      await closeDb();
    } catch {
      // ignore
    }
    console.log('[engine] Stopped');
  }

  getPlugin(): GamePlugin | null {
    return this.plugin;
  }

  getLLMClient(): LLMClient {
    return this.llmClient;
  }
}

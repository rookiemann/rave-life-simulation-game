/**
 * Type stubs for ai-character-engine.
 * These replace the external dependency with local type definitions.
 * Shapes are reverse-engineered from RaveLifePlugin usage.
 */

// ── Activity Tier ────────────────────────────────────────

export type ActivityTier = 'foreground' | 'background' | 'dormant';

export type InferenceTier = 'heavy' | 'mid' | 'light';

// ── Character Types ──────────────────────────────────────

export interface CharacterIdentity {
  personality: string;
  backstory: string;
  goals: string[];
  traits: string[];
  speechStyle?: string;
  quirks?: string[];
}

export interface CharacterDefinition {
  id: string;
  name: string;
  archetype: string;
  identity: CharacterIdentity;
  initialCloseness?: number;
  metadata?: Record<string, unknown>;
}

export interface CharacterState {
  id: string;
  name: string;
  archetype: string;
  identity: CharacterIdentity;
  metadata?: Record<string, unknown>;
}

export interface CharacterProprioception {
  currentAction?: string;
  location?: string;
  inventory?: string[];
  status?: string[];
  energy?: number;
  custom?: Record<string, unknown>;
}

// ── Game State ───────────────────────────────────────────

export interface GameState {
  worldTime: number;
  location?: string;
  nearbyEntities?: string[];
  recentEvents?: string[];
  custom?: Record<string, unknown>;
}

export interface GameEvent {
  type: string;
  source?: string;
  target?: string;
  data?: Record<string, unknown>;
  importance?: number;
  timestamp: number;
}

// ── Tool Types ───────────────────────────────────────────

export interface ToolParameter {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  description: string;
  required?: boolean;
  enum?: string[];
  default?: unknown;
  min?: number;
  max?: number;
  maxLength?: number;
  maxItems?: number;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ToolParameter[];
  requiredTier?: ActivityTier;
  minCloseness?: number;
  category?: string;
  cooldownMs?: number;
}

export interface ToolResult {
  success: boolean;
  result?: unknown;
  error?: string;
  sideEffects?: GameEvent[];
}

export interface ToolExecutionContext {
  characterId?: string;
  characterName?: string;
  activityTier?: ActivityTier;
  closeness?: number;
  gameState?: GameState;
  proprioception?: CharacterProprioception;
  /** Agent scheduler passes these for tool dispatch */
  agentId?: string;
  status?: string;
}

export type ToolExecutorFn = (
  args: Record<string, unknown>,
  context?: ToolExecutionContext
) => Promise<ToolResult> | ToolResult;

// ── Agent Decision Types ─────────────────────────────────

export interface AgentDecisionRequest {
  characterId: string;
  playerId: string;
  triggerEvent?: GameEvent;
  gameState: GameState;
  proprioception: CharacterProprioception;
  availableTools: ToolDefinition[];
  energyLevel: number;
}

export interface ToolCallAction {
  toolName: string;
  arguments: Record<string, unknown>;
}

export interface DialogueAction {
  type: 'dialogue';
  target?: string;
  content: string;
}

export interface IdleAction {
  type: 'idle';
  thought?: string;
}

export interface AgentDecisionResult {
  characterId: string;
  action: ToolCallAction | DialogueAction | IdleAction;
  reasoning?: string;
  tokensUsed: number;
  inferenceTier: InferenceTier;
  durationMs: number;
}

// ── Archetype & Hierarchy ────────────────────────────────

export interface ArchetypeDefinition {
  id: string;
  name: string;
  description: string;
  defaultIdentity: {
    personality: string;
    backstory: string;
    goals: string[];
    traits: string[];
  };
}

export interface HierarchyRankDef {
  level: number;
  name: string;
  maxMembers?: number;
}

export interface HierarchyDefinition {
  factionId: string;
  factionName: string;
  ranks: HierarchyRankDef[];
  metadata?: Record<string, unknown>;
}

// ── Memory Types ─────────────────────────────────────────

export interface MemoryRecord {
  id: string;
  characterId: string;
  playerId: string;
  type: 'observation' | 'interaction' | 'reflection' | 'dialogue';
  content: string;
  summary: string;
  importance: number;
  currentImportance: number;
  isDeep: boolean;
  isPermanent: boolean;
  tags: string[];
  eventType?: string;
  decayRate: number;
  createdAt: number;
  lastAccessedAt: number;
}

export interface ChatMessage {
  id: string;
  characterId: string;
  playerId: string;
  role: 'player' | 'character';
  content: string;
  createdAt: number;
}

// ── Engine Config ────────────────────────────────────────

export interface EngineConfig {
  database: { path: string };
  inference: {
    type: string;
    baseUrl: string;
    models: Record<string, string>;
    maxConcurrency: number;
    timeoutMs: number;
    maxRetries: number;
  };
  tick: {
    fastTickMs: number;
    slowTickMs: number;
    maxAgentsPerFastTick: number;
    maxAgentsPerSlowTick: number;
    batchSize: number;
  };
  memory: {
    workingMemorySize: number;
    episodicRetrievalCount: number;
    importanceThreshold: number;
    decayInterval: number;
    pruneThreshold: number;
    summaryRegenerateInterval: number;
  };
  proximity: {
    decayRatePerTick: number;
    interactionBoost: number;
    promotionThreshold: number;
    backgroundThreshold: number;
    dormantThreshold: number;
  };
  logging: { level: string; pretty: boolean };
}

// ── GamePlugin Interface ─────────────────────────────────

export interface GamePlugin {
  id: string;
  name: string;
  initialize?(): Promise<void> | void;
  shutdown?(): Promise<void> | void;
  getArchetypes(): ArchetypeDefinition[];
  getInitialCharacters?(): CharacterDefinition[];
  getTools(): Array<{ definition: ToolDefinition; executor: ToolExecutorFn }>;
  getGameState(): GameState;
  getProprioception(characterId: string): CharacterProprioception;
  getProprioceptionAsync?(characterId: string): Promise<CharacterProprioception>;
  scoreImportance?(characterId: string, event: GameEvent): number | undefined;
  getWorldRules?(): string;
  getEventTypes?(): string[];
  onCharacterAction?(characterId: string, action: string, args: Record<string, unknown>): void;
  onSlowTick?(timestamp: number): void | Promise<void>;
  onFastTick?(timestamp: number): void;
  onCharacterAdded?(character: CharacterState): void;
  onCharacterRemoved?(characterId: string): void;
  onTierChanged?(characterId: string, oldTier: ActivityTier, newTier: ActivityTier): void;
  beforeDecision?(characterId: string, request: AgentDecisionRequest): boolean | void;
  afterDecision?(characterId: string, result: AgentDecisionResult): void;
  filterEvent?(characterId: string, event: GameEvent): boolean;
  spawnReplacement?(diedCharId: string): CharacterDefinition | null;
  getTargetPopulation?(): number;
  getHierarchyDefinitions?(): HierarchyDefinition[];
  onSuccession?(factionId: string, vacatedRank: number, candidates: Array<{ characterId: string; score: number }>): string | null;
}

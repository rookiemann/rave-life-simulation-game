/**
 * Prison Sim — public exports.
 */

export { runPrisonSimulation, parseArgs } from './harness.js';
export type { PrisonSimConfig, PrisonSimReport } from './harness.js';
export { seedPrisonSim } from './seed.js';
export { processTimeBlock, generateDailyEvents, calculateReleasePayoff, advanceRelationship, upgradePhoneTier, useSMS } from './engines.js';
export type { TimeBlockResult, ReleasePayoff } from './engines.js';
export { chooseLocation, rollPersonality, updateAIState } from './prison-ai.js';
export type { PrisonAIState, PrisonPersonality } from './prison-ai.js';
export { processPrisonAgentBatch, setLLMClient, getLLMStats } from './agent-scheduler.js';
export type { AgentDecision } from './agent-scheduler.js';
export { getPrisonTools, getToolsForRole } from './tools.js';
export { writePayoffToPlayer, PRISON_TO_GAME_SKILL } from './release.js';
export * from './config.js';
export * from './models.js';
export { flushWrites } from './queries.js';
export * as PrisonQueries from './queries.js';

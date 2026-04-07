/**
 * Nudge + Planning Architecture — public API.
 *
 * Universal decision-making framework: every LLM call gets
 * 3 fact-based nudges, persistent plans, branching paths, and intent capture.
 */

export type {
  ActivePlan, PlanStep, DecisionIntent, NudgeSet, BranchingPath,
} from './types.js';

export { buildSelfNudge } from './self-nudge.js';
export { buildCompanionToBossNudge, buildBossToCompanionNudge } from './companion-nudge.js';
export { buildPlanningNudge } from './planning-nudge.js';
export { buildBranchingPaths, formatBranchesForPrompt } from './branch-builder.js';
export {
  createPlanFromPath, progressPlan, abandonPlan,
  getPlan, setPlan, archivePlan,
} from './plan-manager.js';

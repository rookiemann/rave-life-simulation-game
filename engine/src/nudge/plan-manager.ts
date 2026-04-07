/**
 * Plan Manager — lifecycle management for ActivePlan objects.
 *
 * Plans persist in ai_state across ticks. The LLM confirms or pivots
 * at every step — no blind automation.
 */

import { randomUUID } from 'crypto';
import type { ActivePlan, PlanStep, BranchingPath } from './types.js';

const MAX_PLAN_HISTORY = 3;

// ════════════════════════════════════════════════════════════
// CREATE
// ════════════════════════════════════════════════════════════

/** Create a new plan from a branching path the LLM selected */
export function createPlanFromPath(
  path: BranchingPath,
  intent: string,
  tick: number,
): ActivePlan {
  return {
    id: randomUUID(),
    label: path.label,
    createdAtTick: tick,
    status: 'active',
    steps: path.steps.map(s => ({ ...s })),  // deep copy
    lastIntent: intent,
  };
}

// ════════════════════════════════════════════════════════════
// PROGRESS
// ════════════════════════════════════════════════════════════

/** Mark the first pending step as completed if it matches the action */
export function progressPlan(
  plan: ActivePlan,
  completedAction: string,
  tick: number,
): ActivePlan {
  const updated = { ...plan, steps: plan.steps.map(s => ({ ...s })) };

  for (const step of updated.steps) {
    if (step.status === 'pending' && step.action === completedAction) {
      step.status = 'completed';
      step.tick = tick;
      break;
    }
  }

  // Check if all steps are done
  const allDone = updated.steps.every(s => s.status !== 'pending');
  if (allDone) {
    updated.status = 'completed';
  }

  return updated;
}

// ════════════════════════════════════════════════════════════
// ABANDON / PIVOT
// ════════════════════════════════════════════════════════════

/** Abandon a plan with a reason */
export function abandonPlan(plan: ActivePlan, reason: string): ActivePlan {
  return { ...plan, status: 'abandoned', reason };
}

// ════════════════════════════════════════════════════════════
// AI STATE ACCESSORS
// ════════════════════════════════════════════════════════════

/** Get the active plan from ai_state (null if none) */
export function getPlan(aiState: any): ActivePlan | null {
  if (!aiState?.activePlan) return null;
  const plan = aiState.activePlan;
  if (plan.status !== 'active') return null;
  return plan;
}

/** Set the active plan on ai_state */
export function setPlan(aiState: any, plan: ActivePlan): void {
  aiState.activePlan = plan;
}

/** Archive a completed/abandoned plan to history, keeping last N */
export function archivePlan(aiState: any, plan: ActivePlan): void {
  if (!aiState.planHistory) aiState.planHistory = [];
  aiState.planHistory.push({
    id: plan.id,
    label: plan.label,
    status: plan.status,
    reason: plan.reason,
    createdAtTick: plan.createdAtTick,
    lastIntent: plan.lastIntent,
    stepCount: plan.steps.length,
    completedSteps: plan.steps.filter(s => s.status === 'completed').length,
  });
  // Keep only last N
  if (aiState.planHistory.length > MAX_PLAN_HISTORY) {
    aiState.planHistory = aiState.planHistory.slice(-MAX_PLAN_HISTORY);
  }
  // Clear active plan
  delete aiState.activePlan;
}

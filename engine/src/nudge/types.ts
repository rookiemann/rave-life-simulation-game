/**
 * Nudge + Planning Architecture — shared types.
 *
 * Every entity that gets an LLM call must understand what they're doing,
 * why, and what the consequences are. These types power the universal
 * decision-making framework for players, companions, and (future) all agent types.
 */

// ════════════════════════════════════════════════════════════
// ACTIVE PLAN — persistent across ticks, tracks strategy
// ════════════════════════════════════════════════════════════

export interface ActivePlan {
  id: string;
  label: string;                    // "Build LA operation"
  createdAtTick: number;
  status: 'active' | 'completed' | 'abandoned' | 'pivoted';
  reason?: string;                  // why abandoned/pivoted
  steps: PlanStep[];
  pivotedFrom?: string;             // id of previous plan
  lastIntent?: string;              // reasoning from the LLM
}

export interface PlanStep {
  action: string;
  label: string;                    // human-readable description
  status: 'pending' | 'completed' | 'blocked' | 'skipped';
  tick?: number;                    // when completed
  blocker?: string;                 // why blocked
}

// ════════════════════════════════════════════════════════════
// DECISION INTENT — captured from every LLM response
// ════════════════════════════════════════════════════════════

export interface DecisionIntent {
  action: string;
  intent: string;                   // LLM's reasoning
  path?: string;                    // which branching path chosen
  tick: number;
}

// ════════════════════════════════════════════════════════════
// NUDGE SET — 3 fact-based nudges per LLM call
// ════════════════════════════════════════════════════════════

export interface NudgeSet {
  self: string;                     // self-intuitive facts
  relationship: string;             // from companion (for boss) or from boss (for companion)
  planning: string;                 // plan state + progress
}

// ════════════════════════════════════════════════════════════
// BRANCHING PATHS — follow-up options after action
// ════════════════════════════════════════════════════════════

export interface BranchingPath {
  id: string;                       // 'A', 'B', 'C', 'D'
  label: string;                    // "Restock and lay low"
  steps: PlanStep[];                // what happens if chosen
  description: string;              // prose for prompt
}

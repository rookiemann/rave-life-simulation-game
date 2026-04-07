/**
 * Trajectory Awareness — tracks agent progress over time and generates
 * natural language narratives about their trajectory, failures, and momentum.
 *
 * Stored in ai_state.trajectory (JSON). Zero LLM cost — all template-based.
 */

// ── Types ────────────────────────────────────────────────

interface TrajectorySnapshot {
  tick: number;
  cash: number;
  heat: number;
  invQty: number;
  rank: number;
}

interface ActionRecord {
  action: string;
  tick: number;
  success: boolean;
  revenue: number;
}

export interface AgentTrajectory {
  snapshots: TrajectorySnapshot[];   // ring buffer, max 10
  recentActions: ActionRecord[];     // ring buffer, max 15
  peakCash: number;
  peakRank: number;
  totalRevenue: number;
  totalSpent: number;
  consecutiveFailures: Record<string, number>;  // action → fail count
  lastSuccessfulSale: { tick: number; revenue: number } | null;
}

// ── Record ───────────────────────────────────────────────

export function createTrajectory(): AgentTrajectory {
  return {
    snapshots: [],
    recentActions: [],
    peakCash: 0,
    peakRank: 999,
    totalRevenue: 0,
    totalSpent: 0,
    consecutiveFailures: {},
    lastSuccessfulSale: null,
  };
}

export function recordSnapshot(
  traj: AgentTrajectory,
  tick: number,
  cash: number,
  heat: number,
  invQty: number,
  rank: number,
): void {
  traj.snapshots.push({ tick, cash, heat, invQty, rank });
  if (traj.snapshots.length > 10) traj.snapshots.shift();
  if (cash > traj.peakCash) traj.peakCash = cash;
  if (rank > 0 && rank < traj.peakRank) traj.peakRank = rank;
}

export function recordAction(
  traj: AgentTrajectory,
  action: string,
  tick: number,
  success: boolean,
  revenue: number,
  spent: number,
): void {
  traj.recentActions.push({ action, tick, success, revenue });
  if (traj.recentActions.length > 15) traj.recentActions.shift();

  if (revenue > 0) traj.totalRevenue += revenue;
  if (spent > 0) traj.totalSpent += spent;

  if (success) {
    traj.consecutiveFailures[action] = 0;
    if (revenue > 0) traj.lastSuccessfulSale = { tick, revenue };
  } else {
    traj.consecutiveFailures[action] = (traj.consecutiveFailures[action] ?? 0) + 1;
  }
}

// ── Narratives ───────────────────────────────────────────

/**
 * Build 1-3 lines about the agent's trajectory. Natural language, human-feeling.
 */
export function buildTrajectoryNarrative(
  traj: AgentTrajectory | undefined,
  currentCash: number,
  currentHeat: number,
  currentRank: number,
): string[] {
  if (!traj || traj.snapshots.length < 2) return [];

  const lines: string[] = [];
  const prev = traj.snapshots[traj.snapshots.length - 2];
  const oldest = traj.snapshots[0];

  // Cash trajectory
  const cashDiff = currentCash - prev.cash;
  const cashTrend = currentCash - oldest.cash;
  if (cashDiff < -5000) {
    lines.push(`Lost $${Math.round(Math.abs(cashDiff)).toLocaleString()} since last move. Bleeding money.`);
  } else if (cashDiff > 5000) {
    lines.push(`Up $${Math.round(cashDiff).toLocaleString()} since last move. Momentum.`);
  } else if (cashTrend < -10000 && traj.snapshots.length >= 5) {
    lines.push(`Down $${Math.round(Math.abs(cashTrend)).toLocaleString()} overall. Things are not going well.`);
  } else if (cashTrend > 10000 && traj.snapshots.length >= 5) {
    lines.push(`Up $${Math.round(cashTrend).toLocaleString()} overall. Building something.`);
  }

  // Peak memory
  if (traj.peakCash > currentCash * 3 && traj.peakCash > 10000) {
    lines.push(`Peak was $${Math.round(traj.peakCash).toLocaleString()}. Now $${Math.round(currentCash).toLocaleString()}. Long way to fall.`);
  }

  // Heat trajectory
  const heatDiff = currentHeat - prev.heat;
  if (heatDiff > 10) {
    lines.push(`Heat jumped ${Math.round(heatDiff)} points. Getting noticed fast.`);
  } else if (heatDiff < -10) {
    lines.push(`Heat dropped ${Math.round(Math.abs(heatDiff))}. Cooling off.`);
  }

  // Rank trajectory
  if (currentRank > 0 && traj.peakRank > 0 && currentRank > traj.peakRank + 10) {
    lines.push(`Was ranked #${traj.peakRank}. Now #${currentRank}. Falling behind.`);
  }

  return lines.slice(0, 3);
}

/**
 * Build escalating failure warnings. The "insanity" detector.
 */
export function buildFailureNarrative(
  traj: AgentTrajectory | undefined,
): string[] {
  if (!traj) return [];

  const lines: string[] = [];

  for (const [action, count] of Object.entries(traj.consecutiveFailures)) {
    if (count < 2) continue;

    if (count === 2) {
      lines.push(`You tried ${action} twice. Nothing happened. Think about why.`);
    } else if (count === 3) {
      lines.push(`Three times ${action} failed. Doing the same thing expecting different results is insanity. Try something else.`);
    } else if (count >= 5) {
      const suggestions = getSuggestion(action);
      lines.push(`STOP. ${action} has failed ${count} times. ${suggestions}`);
    }
  }

  // Also detect repeated non-productive actions (success but zero revenue)
  const recent = traj.recentActions.slice(-5);
  const sameAction = recent.length >= 4 && recent.every(a => a.action === recent[0].action);
  if (sameAction && recent.every(a => a.revenue === 0)) {
    lines.push(`You have done ${recent[0].action} ${recent.length} times straight with nothing to show. Change your approach.`);
  }

  return lines.slice(0, 2);
}

function getSuggestion(action: string): string {
  switch (action) {
    case 'explore': return 'All spots may be found here. Travel to a new city.';
    case 'buy': return 'You cannot afford it or connection is unavailable. Sell what you have or find a new connect.';
    case 'sell': return 'No inventory or no spots. Buy product first.';
    case 'go_to_venue': return 'The venue is not helping you. Focus on dealing.';
    case 'order_subordinate': return 'Your crew cannot execute. Handle it yourself.';
    case 'approach': return 'Nobody nearby wants to talk. Explore or travel.';
    case 'hire_crew': return 'Cannot hire right now. Focus on making money first.';
    default: return 'Try a completely different approach.';
  }
}

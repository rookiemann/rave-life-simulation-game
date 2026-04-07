/**
 * Planning Nudge — renders the plan state for the LLM prompt.
 *
 * Reads ai_state.activePlan, lastIntent (with result), and planHistory
 * to build a compact planning section that tells the LLM:
 * - What just happened (action + result)
 * - Where they are in their plan
 * - What the plan says to do next
 * - Whether to continue or pivot
 */

import type { ActivePlan, DecisionIntent } from './types.js';

/**
 * Build the planning nudge from ai_state.
 * Zero LLM cost — pure state reading.
 */
export function buildPlanningNudge(aiState: any, state?: any): string {
  const lines: string[] = [];

  // ── What just happened ──
  const lastIntent: any = aiState?.lastIntent;
  if (lastIntent) {
    const resultLine = formatLastResult(lastIntent);
    if (resultLine) {
      lines.push(resultLine);
    }
    if (lastIntent.intent) {
      lines.push(`Your reasoning: "${lastIntent.intent}"`);
    }
  }

  // ── Active plan state ──
  const plan: ActivePlan | undefined = aiState?.activePlan;
  if (plan && plan.status === 'active') {
    const total = plan.steps.length;
    const completed = plan.steps.filter(s => s.status === 'completed').length;
    const nextStep = plan.steps.find(s => s.status === 'pending');
    const blockedStep = plan.steps.find(s => s.status === 'blocked');

    lines.push(`Active plan: "${plan.label}" (${completed}/${total} steps done)`);

    if (blockedStep) {
      lines.push(`  BLOCKED: ${blockedStep.label} — ${blockedStep.blocker ?? 'unknown reason'}`);
    }

    if (nextStep) {
      lines.push(`  Next step: ${nextStep.label} (${nextStep.action})`);
      lines.push(`  Continue with your plan, or change direction?`);
    }
  } else if (plan && plan.status === 'completed') {
    lines.push(`Plan "${plan.label}" is COMPLETE. What's next?`);
  } else if (!plan) {
    const history: any[] = aiState?.planHistory ?? [];
    if (history.length > 0) {
      const last = history[history.length - 1];
      if (last.status === 'abandoned') {
        lines.push(`You dropped "${last.label}" because: ${last.reason ?? 'conditions changed'}.`);
      } else if (last.status === 'completed') {
        lines.push(`You completed "${last.label}". No active plan — pick a new direction.`);
      }
    } else {
      lines.push('No active plan. Pick a direction.');
    }

    // ── Path suggestions (only when no active plan) ──
    if (state) {
      const paths = buildPathSuggestions(state);
      if (paths.length > 0) {
        lines.push(`Suggested paths:`);
        for (const p of paths) {
          lines.push(`  PATH: ${p}`);
        }
      }
    }
  }

  // ── Plan history (last 3) ──
  const history: any[] = aiState?.planHistory ?? [];
  if (history.length > 0) {
    const recent = history.slice(-3).reverse();
    const historyLines = recent.map((h: any) => {
      const statusLabel = h.status === 'completed' ? 'done' :
        h.status === 'abandoned' ? `dropped` : h.status;
      return `${h.label}: ${statusLabel}`;
    });
    lines.push(`Past plans: ${historyLines.join('; ')}`);
  }

  return lines.join('\n');
}

/**
 * Generate 2-3 strategic path suggestions based on current game state.
 * Only called when no active plan exists — gives the LLM concrete directions.
 */
function buildPathSuggestions(state: any): string[] {
  const paths: string[] = [];
  const player = state.player;
  if (!player) return paths;

  const totalCash = (player.cash_dirty ?? 0) + (player.cash_clean ?? 0);
  const dirtyCash = player.cash_dirty ?? 0;
  const cleanCash = player.cash_clean ?? 0;
  const totalInventory = state.inventory?.reduce((s: any, i: any) => s + i.quantity, 0) ?? 0;
  const ownedVenues = state.ownedVenues?.length ?? 0;
  const crewCount = state.crew?.length ?? 0;
  const cityHeat = state.currentCityHeat ?? player.heat ?? 0;
  const hasPassport = state.playerAssets?.some((a: any) => a.subtype === 'passport') ?? false;
  const readyConns = state.connections?.filter((c: any) =>
    c.city === player.city && c.status !== 'burned',
  )?.length ?? 0;

  if (dirtyCash >= 20000 && ownedVenues === 0) {
    paths.push('Buy venue → launder dirty cash → buy visible assets → climb leaderboard');
  }
  if (totalInventory === 0 && readyConns > 0 && totalCash > 500) {
    paths.push('Restock from connections → sell at peak hours → build cash reserves');
  }
  if (cityHeat >= 50 && totalInventory > 0) {
    paths.push('Lay low until heat drops → sell remaining inventory → travel to fresh city');
  }
  if (hasPassport && totalCash >= 5000) {
    paths.push('Source buy in Medellin/Amsterdam → smuggle back → sell at 10x markup');
  }
  if (readyConns <= 1 && totalCash >= 1000) {
    paths.push('Explore city → find new connections → diversify supply chain');
  }
  if (ownedVenues > 0 && dirtyCash >= 5000 && cleanCash < 1000) {
    paths.push('Launder through venue → convert to clean cash → buy assets');
  }
  if (crewCount === 0 && totalCash >= 3000) {
    paths.push('Hire muscle + lookout → sell safely → reduce robbery/arrest risk');
  }

  // Cap at 3 most relevant paths
  return paths.slice(0, 3);
}

/**
 * Format the last action result into a human-readable line.
 * "You sold 50 ecstasy at Strip District for $1,118 (+3.1 heat)."
 */
function formatLastResult(lastIntent: any): string {
  const action = lastIntent.action;
  const r = lastIntent.result;
  if (!r) return `Last action: ${action}`;

  if (!r.success) {
    return `Last action: ${action} — FAILED${r.error ? ` (${r.error})` : ''}`;
  }

  switch (action) {
    case 'sell': {
      const qty = r.quantity ?? '?';
      const drug = r.drugType ?? '?';
      const spot = r.spotName ? ` at ${r.spotName}` : '';
      const rev = r.revenue ? ` for $${Math.round(r.revenue).toLocaleString()}` : '';
      const heat = r.heatGenerated ? ` (+${r.heatGenerated.toFixed(1)} heat)` : '';
      return `You sold ${qty} ${drug}${spot}${rev}${heat}.`;
    }
    case 'buy': {
      const qty = r.quantity ?? '?';
      const drug = r.drugType ?? '?';
      const cost = r.spent ? ` for $${Math.round(r.spent).toLocaleString()}` : '';
      return `You bought ${qty} ${drug}${cost}.`;
    }
    case 'travel': {
      const dest = r.destination ?? '?';
      return `You traveled to ${dest}. Arrived.`;
    }
    case 'hire_crew':
      return `You hired a new crew member.`;
    case 'house_companion':
      return `You housed your companion.`;
    case 'transfer_cash': {
      const amt = r.spent ? `$${Math.round(r.spent).toLocaleString()}` : 'cash';
      return `You transferred ${amt} to your companion.`;
    }
    case 'manual_launder': {
      const amt = r.spent ? `$${Math.round(r.spent).toLocaleString()}` : 'cash';
      return `You laundered ${amt} through your venue.`;
    }
    case 'explore':
      return `You explored the area. Discovered new spots/connections.`;
    case 'lay_low':
      return `You laid low. Heat is decaying.`;
    case 'bail':
      return `You posted bail and got out.`;
    default:
      return `Last action: ${action}${r.success ? ' (success)' : ''}`;
  }
}

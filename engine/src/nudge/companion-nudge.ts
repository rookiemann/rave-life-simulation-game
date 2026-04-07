/**
 * Companion Nudge — relationship-based nudges between boss and companion.
 *
 * Two functions:
 *   buildCompanionToBossNudge() — game-mechanic advisory for the boss
 *   buildBossToCompanionNudge() — boss's plan rendered for companion
 *
 * Zero LLM cost — pure code queries.
 */

import { CONNECTION_COOLDOWN } from '../config/economy.js';
import { CITY_SELL_PRICES } from '../config/game.js';
import type { City, Drug } from '../config/game.js';

/** Resolve a readable name for a connection — never '?' */
function connName(c: any): string {
  return c.agent_name ?? c.source_player_name ?? `${c.drug_type} supplier`;
}

/**
 * Advisory nudge for the BOSS from the companion's perspective.
 * The companion never sees this — it's game-mechanic insight
 * presented as if the companion is whispering advice.
 */
export function buildCompanionToBossNudge(
  state: any,
  companionState: any,
): string {
  if (!companionState) return '';

  const lines: string[] = [];
  const { player, connections } = state;
  const now = Date.now();

  // ── Consolidated connection summary (grouped by drug) ──
  const localConns = connections?.filter((c: any) => c.city === player?.city && c.status !== 'burned') ?? [];

  // Classify each connection as ready or on cooldown
  const classified = localConns.map((c: any) => {
    const cooldownMin = CONNECTION_COOLDOWN.base_minutes[c.tier as keyof typeof CONNECTION_COOLDOWN.base_minutes] ?? 240;
    const cooldownMs = cooldownMin * 60 * 1000;
    let ready = true;
    let remainingMin = 0;
    if (c.last_transaction) {
      const elapsed = now - new Date(c.last_transaction).getTime();
      if (elapsed < cooldownMs) {
        ready = false;
        remainingMin = Math.ceil((cooldownMs - elapsed) / 60000);
      }
    }
    return { ...c, ready, remainingMin };
  });

  // Group by drug_type for compact display
  const drugGroups = new Map<string, typeof classified>();
  for (const c of classified) {
    const drug = c.drug_type ?? 'unknown';
    if (!drugGroups.has(drug)) drugGroups.set(drug, []);
    drugGroups.get(drug)!.push(c);
  }

  for (const [drug, group] of drugGroups) {
    const readyCount = group.filter((c: any) => c.ready).length;
    const cooldownCount = group.length - readyCount;
    const tiers = group.map((c: any) => c.tier ?? 1);
    const tierRange = tiers.length === 1 ? `tier ${tiers[0]}` :
      `tier ${Math.min(...tiers)}-${Math.max(...tiers)}`;
    const buyPrice = group[0]?.buy_price ? `, $${Math.round(group[0].buy_price)}/ea` : '';

    if (group.length <= 2) {
      // Show individual listings for 1-2 connections
      for (const c of group) {
        if (c.ready) {
          lines.push(`${connName(c)} (${drug}, tier ${c.tier ?? 1}) — ready now`);
        } else {
          const hrs = Math.floor(c.remainingMin / 60);
          const mins = c.remainingMin % 60;
          const timeStr = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
          lines.push(`${connName(c)} (${drug}, tier ${c.tier ?? 1}) — cooldown (${timeStr})`);
        }
      }
    } else {
      // Grouped summary for 3+ connections
      const cooldownStr = cooldownCount > 0 ?
        `, ${cooldownCount} on cooldown` : '';
      lines.push(`${group.length} ${drug} connections (${tierRange}${buyPrice}) — ${readyCount} ready${cooldownStr}`);
    }
  }

  // ── Risk analysis ──
  const cityHeat = state.currentCityHeat ?? player?.heat ?? 0;
  if (cityHeat >= 40) {
    const recentBuys = localConns.filter((c: any) => {
      if (!c.last_transaction) return false;
      return now - new Date(c.last_transaction).getTime() < 24 * 3600_000;
    }).length;
    if (recentBuys >= CONNECTION_COOLDOWN.cop_tip_threshold - 1) {
      lines.push(`RISK: ${recentBuys} buys in 24h — one more triggers a cop tip (threshold: ${CONNECTION_COOLDOWN.cop_tip_threshold})`);
    }
  }

  // ── Strategic synthesis (best buy opportunity) ──
  const readyConns = classified.filter((c: any) => c.ready);
  const totalInventory = state.inventory?.reduce((s: any, i: any) => s + i.quantity, 0) ?? 0;
  const totalCash = (player?.cash_dirty ?? 0) + (player?.cash_clean ?? 0);

  if (readyConns.length > 0 && totalCash > 500) {
    // Find highest-margin ready connection
    let bestConn: any = null;
    let bestMargin = 0;
    for (const c of readyConns) {
      const sellRange = CITY_SELL_PRICES[player?.city as City]?.[c.drug_type as Drug];
      if (!sellRange) continue;
      const sellMid = (sellRange[0] + sellRange[1]) / 2;
      const buyPrice = c.buy_price ?? sellMid * 0.5; // estimate if no buy_price
      const margin = sellMid / buyPrice;
      if (margin > bestMargin) {
        bestMargin = margin;
        bestConn = { ...c, sellMid, buyPrice };
      }
    }
    if (bestConn && bestMargin > 1.2) {
      const marginPct = ((bestMargin - 1) * 100).toFixed(0);
      // Check if any drug is flooded to warn against it
      const localMarket = state.marketStates?.filter((m: any) => m.city === player?.city) ?? [];
      const floodedDrugs = localMarket.filter((m: any) => m.saturation > 0.8).map((m: any) => m.drug_type);
      const floodWarning = floodedDrugs.length > 0 ? ` ${floodedDrugs.join(', ')} flooded — avoid.` : '';
      lines.push(`Best buy: ${bestConn.drug_type} from ${connName(bestConn)} at $${Math.round(bestConn.buyPrice)}/ea → sells for $${Math.round(bestConn.sellMid)} (+${marginPct}% margin).${floodWarning}`);
    }
  }

  if (totalInventory > 0 && state.spots?.length > 0) {
    lines.push(`Holding ${totalInventory} units with ${state.spots.length} spots available. Sell first.`);
  } else if (totalInventory === 0 && readyConns.length === 0 && totalCash > 500) {
    lines.push(`No inventory, all connections on cooldown. Lay low, explore, or travel.`);
  }

  // ── Companion status report ──
  const compMood = companionState.mood ?? 'content';
  if (compMood === 'resentful' || compMood === 'annoyed') {
    lines.push(`Your companion ${companionState.name} is ${compMood}. Address their grievances.`);
  }

  // Cap at 5 lines
  return lines.slice(0, 5).join('\n');
}

/**
 * Nudge for the COMPANION showing the boss's full plan and reasoning.
 * This is how the companion understands what the boss wants.
 */
export function buildBossToCompanionNudge(bossAiState: any): string {
  if (!bossAiState) return 'Boss has no plan. Act on your own judgment.';

  const lines: string[] = [];

  // Boss's active plan
  const plan = bossAiState.activePlan;
  if (plan && plan.status === 'active') {
    const total = plan.steps.length;
    const completed = plan.steps.filter((s: any) => s.status === 'completed').length;
    const nextStep = plan.steps.find((s: any) => s.status === 'pending');

    lines.push(`Boss's plan: "${plan.label}" (${completed}/${total} done)`);
    if (nextStep) {
      lines.push(`  Boss's next move: ${nextStep.label}`);
    }
  } else {
    lines.push('Boss has no active plan.');
  }

  // Boss's last intent
  const lastIntent = bossAiState.lastIntent;
  if (lastIntent) {
    lines.push(`Boss's last decision: ${lastIntent.action} — "${lastIntent.intent}"`);
  }

  // Companion's role in the plan
  // (derived from plan steps that reference companion actions)
  if (plan?.steps) {
    const companionSteps = plan.steps.filter((s: any) =>
      s.action?.includes('companion') || s.action?.includes('transfer') || s.label?.includes('companion'),
    );
    if (companionSteps.length > 0) {
      const pending = companionSteps.filter((s: any) => s.status === 'pending');
      if (pending.length > 0) {
        lines.push(`Your role in the plan: ${pending.map((s: any) => s.label).join(', ')}`);
      }
    }
  }

  if (lines.length === 0) {
    return 'Boss has no plan. Act on your own judgment.';
  }

  return lines.join('\n');
}

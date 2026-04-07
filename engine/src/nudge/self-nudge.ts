/**
 * Self Nudge — fact-based situational awareness for the LLM.
 *
 * Replaces the 8 hardcoded `strategicNudges` blocks in hybrid.ts.
 * Same data sources but presented as FACTS not opinions.
 * Zero LLM cost — pure code queries.
 */

import { CITY_SELL_PRICES, CITIES } from '../config/game.js';
import type { City, Drug } from '../config/game.js';
import { CONNECTION_COOLDOWN } from '../config/economy.js';

/**
 * Build self-awareness nudge for a player or companion.
 * Returns a multi-line string of factual observations.
 */
export function buildSelfNudge(
  state: any,
  persona: any,
  entityType: 'player' | 'companion',
): string {
  if (entityType === 'companion') {
    return buildCompanionSelfNudge(state);
  }
  return buildPlayerSelfNudge(state, persona);
}

// ════════════════════════════════════════════════════════════
// PLAYER SELF NUDGE
// ════════════════════════════════════════════════════════════

function buildPlayerSelfNudge(state: any, persona: any): string {
  const { player, inventory, connections, crew, spots } = state;
  const totalInventory = inventory?.reduce((s: any, i: any) => s + i.quantity, 0) ?? 0;
  const totalCash = (player?.cash_dirty ?? 0) + (player?.cash_clean ?? 0);
  const cityHeat = state.currentCityHeat ?? player?.heat ?? 0;
  const ownedVenues = state.ownedVenues?.length ?? 0;
  const lines: string[] = [];

  // ── Heat status + consequences ──
  if (cityHeat >= 90) {
    lines.push(`CRITICAL: Heat ${cityHeat.toFixed(0)}/100. One more deal could kill you. Flee or lay low NOW.`);
  } else if (cityHeat >= 70) {
    lines.push(`Heat ${cityHeat.toFixed(0)}/100 — suppliers will refuse you above 75. Arrest imminent. Get out or bribe.`);
  } else if (cityHeat >= 50) {
    lines.push(`Heat ${cityHeat.toFixed(0)}/100 — cops building a case. Lay low, bribe, or travel.`);
  } else if (cityHeat >= 30) {
    lines.push(`Heat ${cityHeat.toFixed(0)}/100 — starting to get noticed. Be careful.`);
  }

  // Heat decay forecast
  if (cityHeat > 30) {
    const decayRate = cityHeat >= 80 ? 0.3 : cityHeat >= 50 ? 0.5 : 0.8;
    const ticksToSafe = Math.ceil((cityHeat - 30) / decayRate);
    lines.push(`Heat decays ~${decayRate}/tick. ${ticksToSafe} ticks to reach safe zone (30).`);
  }

  // ── Arrest projection (only when heat is dangerous) ──
  if (cityHeat >= 50) {
    const dirtySeized = Math.round(Math.min(player?.cash_dirty ?? 0, 100000) * 0.40);
    const seizableAssets = state.playerAssets?.filter((a: any) => a.seizable !== false) ?? [];
    const seizableCount = Math.min(seizableAssets.length, 3);
    const estimatedBail = cityHeat >= 70 ? 25000 : 10000;
    const canBail = (player?.cash_clean ?? 0) >= estimatedBail;
    lines.push(`If arrested NOW: $${dirtySeized.toLocaleString()} seized, ${seizableCount} assets confiscated. Bail ~$${estimatedBail.toLocaleString()}. You ${canBail ? 'could make bail' : 'CANNOT make bail — prison time'}.`);
  }

  // ── Cash analysis ──
  if (player?.cash_dirty >= 30000 && ownedVenues === 0) {
    lines.push(`$${Math.round(player.cash_dirty).toLocaleString()} dirty cash sitting idle. No venue to launder through. Dirty cash = robbery target + zero leaderboard value.`);
  } else if (player?.cash_dirty >= 20000 && ownedVenues > 0 && player?.cash_clean === 0) {
    lines.push(`$${Math.round(player.cash_dirty).toLocaleString()} dirty cash, ${ownedVenues} venue(s) available. You haven't laundered yet. Clean cash → assets → leaderboard rank.`);
  } else if (player?.cash_clean >= 10000) {
    lines.push(`$${Math.round(player.cash_clean).toLocaleString()} clean cash available. Buy visible assets to climb the leaderboard.`);
  }

  // ── Vulnerability ──
  const crewHasMuscle = crew?.some((c: any) => c.assigned_role === 'muscle' || c.role === 'muscle');
  const robberyCount = state.robberyCount ?? 0;
  if (robberyCount >= 2 && (!crew || crew.length === 0)) {
    lines.push(`Robbed ${robberyCount} times with no crew. Muscle cuts robbery chance 50%.`);
  } else if (totalCash >= 30000 && !crewHasMuscle) {
    lines.push(`Carrying $${Math.round(totalCash).toLocaleString()} with no muscle. High robbery risk.`);
  }

  // ── Crew warning ──
  if (crew?.length > 0) {
    for (const c of crew) {
      const loyalty = c.loyalty ?? 50;
      const name = c.agent_name ?? c.name ?? 'crew member';
      if (loyalty < 20) {
        lines.push(`Crew member ${name} loyalty ${loyalty}/100 — HOSTILE. Risk of betrayal.`);
      } else if (loyalty < 40) {
        lines.push(`Crew member ${name} loyalty ${loyalty}/100 — DISGRUNTLED. Address grievances.`);
      }
    }
  }

  // ── Market opportunity (price differentials) ──
  if (totalInventory > 50) {
    const playerDrug = persona?.drug as Drug;
    const hereRange = CITY_SELL_PRICES[player?.city as City]?.[playerDrug];
    const hereMid = hereRange ? (hereRange[0] + hereRange[1]) / 2 : 0;
    let bestCity = '', bestMid = 0;
    for (const c of CITIES) {
      const range = CITY_SELL_PRICES[c as City]?.[playerDrug];
      if (range) {
        const mid = (range[0] + range[1]) / 2;
        if (mid > bestMid) { bestMid = mid; bestCity = c; }
      }
    }
    if (bestCity && bestCity !== player?.city && bestMid > hereMid * 1.3) {
      const diff = Math.round(totalInventory * (bestMid - hereMid));
      lines.push(`${playerDrug} sells for $${Math.round(bestMid)} in ${bestCity} vs $${Math.round(hereMid)} here. ${totalInventory} units = $${diff.toLocaleString()} more profit there.`);
    }
  }

  // ── Diversification nudge ──
  if (state.marketStates?.length > 0) {
    const localMarket = state.marketStates.filter((m: any) => m.city === player?.city);
    const playerDrug = persona?.drug as Drug;
    const primarySat = localMarket.find((m: any) => m.drug_type === playerDrug)?.saturation ?? 0;
    if (primarySat > 0.8) {
      const bestAlt = localMarket
        .filter((m: any) => m.drug_type !== playerDrug && m.saturation < 0.3)
        .sort((a: any, b: any) => a.saturation - b.saturation)[0];
      if (bestAlt) {
        const hasConn = connections?.some((c: any) =>
          c.city === player?.city && c.drug_type === bestAlt.drug_type && c.status !== 'burned',
        );
        const satPct = (primarySat * 100).toFixed(0);
        const demandPct = (bestAlt.saturation * 100).toFixed(0);
        if (hasConn) {
          lines.push(`Your ${playerDrug} is FLOODED (${satPct}%). You have a ${bestAlt.drug_type} connection — switch to it (${demandPct}% saturation, HIGH DEMAND).`);
        } else {
          lines.push(`Your ${playerDrug} is FLOODED (${satPct}%). ${bestAlt.drug_type} is HIGH DEMAND (${demandPct}%). Find a ${bestAlt.drug_type} connection.`);
        }
      }
    }
  }

  // ── Connection cooldown awareness ──
  const localConns = connections?.filter((c: any) => c.city === player?.city && c.status !== 'burned') ?? [];
  const now = Date.now();
  const readyConns: string[] = [];
  const cooldownConns: string[] = [];
  for (const c of localConns.slice(0, 5)) {
    const cooldownMin = CONNECTION_COOLDOWN.base_minutes[c.tier as keyof typeof CONNECTION_COOLDOWN.base_minutes] ?? 240;
    const cooldownMs = cooldownMin * 60 * 1000;
    if (c.last_transaction) {
      const elapsed = now - new Date(c.last_transaction).getTime();
      if (elapsed < cooldownMs) {
        const remaining = Math.ceil((cooldownMs - elapsed) / 60000);
        cooldownConns.push(`${c.agent_name ?? c.drug_type} (${remaining}min)`);
      } else {
        readyConns.push(c.agent_name ?? c.drug_type);
      }
    } else {
      readyConns.push(c.agent_name ?? c.drug_type);
    }
  }
  if (cooldownConns.length > 0) {
    lines.push(`Connections on cooldown: ${cooldownConns.join(', ')}`);
  }
  if (readyConns.length > 0 && totalInventory === 0) {
    lines.push(`Ready to sell: ${readyConns.join(', ')}. You have no inventory — consider buying.`);
  }

  // ── Connection quality ──
  if (localConns.length > 0) {
    const allTier1 = localConns.every((c: any) => (c.tier ?? 1) === 1);
    if (allTier1) {
      lines.push(`All ${localConns.length} connections are T1 street-level suppliers (worst prices). Build trust by buying repeatedly from the same supplier — at trust 70+ they'll introduce you to bigger connects with better prices.`);
    }
    // Show highest trust connection as progression hint
    const bestTrust = localConns.reduce((max: number, c: any) => Math.max(max, c.reliability_score ?? 0), 0);
    if (bestTrust >= 50 && bestTrust < 70) {
      lines.push(`Your best supplier trusts you ${Math.round(bestTrust)}% — keep buying from them. At 70% they'll introduce you up the chain.`);
    }
  }

  // ── Leaderboard stagnation ──
  if (state.leaderboardRank > 40 && player?.cash_dirty >= 50000) {
    lines.push(`Ranked #${state.leaderboardRank} with $${Math.round(player.cash_dirty).toLocaleString()} dirty cash. Convert to assets to climb.`);
  }

  // ── Companion emotional state ──
  if (state.companionState) {
    const cs = state.companionState;
    const compCash = cs.cash ?? 0;
    const compHousing = cs.housing_source ?? 'homeless';
    const owed = cs.revenueOwed ?? 0;
    const bond = cs.trustScore ?? cs.bond ?? 60;

    if (compCash <= 0 && compHousing === 'homeless') {
      lines.push(`Companion ${cs.name} is homeless and broke. They need money and housing to be useful.`);
    } else if (bond < -30 && owed > 1000) {
      lines.push(`Companion ${cs.name} is hostile (bond: ${bond}). You owe them $${Math.round(owed)}. Betrayed companions become liabilities.`);
    } else if (owed > 5000) {
      lines.push(`Companion ${cs.name} is owed $${Math.round(owed)}. Pay up or risk losing them.`);
    } else if ((cs.authorityLevel ?? 0) < 3 && bond >= 50) {
      lines.push(`Companion ${cs.name} can be promoted — trust is ${bond}. Higher authority = more independence = more value.`);
    }
  }

  // ── Broke survival ──
  if (totalCash < 500 && totalInventory === 0 && lines.length === 0) {
    lines.push(`Broke and empty-handed. Find a connection, buy product, sell it. Survival mode.`);
  }

  // ── Time awareness ──
  if (state.timePeriod) {
    const period = state.timePeriod;
    if ((period === 'night' || period === 'late_night') && state.isWeekend) {
      lines.push(`Weekend night — party drug demand peaks. Good time to sell ecstasy/GHB.`);
    }
  }

  // ── Advancement roadmap (directive — tells player WHAT TO DO) ──
  const ring = state.ring ?? 'street';
  if (player?.cash_dirty >= 20000 && ownedVenues === 0 && ring === 'street') {
    lines.push(`NEXT STEP: Buy venue ($25K+) → launder dirty cash → buy visible assets → climb leaderboard`);
  } else if (ownedVenues > 0 && (player?.cash_clean ?? 0) < 1000 && (player?.cash_dirty ?? 0) >= 5000) {
    lines.push(`NEXT STEP: Launder through your venue → buy visible assets → leaderboard`);
  } else if ((player?.cash_clean ?? 0) >= 10000 && (!state.playerAssets || state.playerAssets.length < 3)) {
    lines.push(`NEXT STEP: Buy visible assets NOW with your $${Math.round(player.cash_clean).toLocaleString()} clean cash`);
  }

  // Cap at 6 lines to avoid prompt bloat
  return lines.slice(0, 6).join('\n');
}

// ════════════════════════════════════════════════════════════
// COMPANION SELF NUDGE
// ════════════════════════════════════════════════════════════

function buildCompanionSelfNudge(state: any): string {
  const { player } = state;
  const lines: string[] = [];
  const totalCash = (player?.cash_dirty ?? 0) + (player?.cash_clean ?? 0);
  const authority = state.aiState?.authorityLevel ?? 0;
  const hunger = (player as any)?.hunger ?? 0;
  const housing = state.aiState?.housing_source ?? 'homeless';
  const cityHeat = state.currentCityHeat ?? player?.heat ?? 0;

  // ── Own needs ──
  if (hunger >= 50) {
    lines.push(`You're hungry (${hunger}/100). Eat soon or you'll starve.`);
  }
  if (housing === 'homeless') {
    lines.push(`You're homeless. You can't discover connections or operate effectively without housing.`);
    if (totalCash >= 300) {
      lines.push(`You have $${Math.round(totalCash)} — enough for a hotel.`);
    }
  }
  if (totalCash < 100) {
    lines.push(`Almost broke ($${Math.round(totalCash)}). Need to earn money.`);
  }

  // ── Authority level awareness ──
  const authLabels: Record<number, string> = {
    0: 'Restricted — you can only idle and explore. Boss must promote you.',
    1: 'Basic — you can buy and sell. Limited but functional.',
    2: 'Manager — you can hire crew and manage operations.',
    3: 'Strategist — full autonomy, can travel and negotiate independently.',
    4: 'Full autonomy — act on your own judgment. Find opportunities, build the org.',
  };
  lines.push(`Authority level ${authority}: ${authLabels[authority] ?? 'unknown'}`);

  // ── Heat ──
  if (cityHeat >= 50) {
    lines.push(`Heat ${cityHeat.toFixed(0)}/100 — be careful, arrest risk is real.`);
  }

  // ── Bond/grievance state ──
  const bond = state.companionState?.trustScore ?? state.companionState?.bond ?? 60;
  const owed = state.companionState?.revenueOwed ?? 0;
  if (owed > 3000) {
    lines.push(`Boss owes you $${Math.round(owed)}. You've earned it and haven't been paid.`);
  }
  if (bond < 10) {
    lines.push(`Trust with boss is very low (${bond}). Your loyalty is being tested.`);
  }

  return lines.join('\n');
}

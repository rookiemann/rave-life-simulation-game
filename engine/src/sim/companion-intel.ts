/**
 * Companion Intel System — Street Knowledge & Game Wisdom
 *
 * The companion becomes the player's strategic advisor. A happy companion with
 * high authority delivers rich, actionable intel directly in the player's
 * proprioception — real DB data framed as street knowledge, plus contextual
 * game mechanic wisdom.
 *
 * This is NOT SMS — it's a proprioception block (`YOUR COMPANION REPORTS:`)
 * that scales with happiness/authority. Also saved as player memories so
 * knowledge accumulates.
 */

import type { PlayerGameState } from './player-llm.js';
import type { PlayerPersona } from './player-llm.js';
import * as Q from '../db/queries.js';
import { query } from '../db/sqlite.js';
import { PARTY_DRUGS, CITY_BUY_COEFFICIENT } from '../config/drugs.js';
import { CONNECTION_COOLDOWN } from '../config/economy.js';
import { COPS } from '../config/law.js';
import { PARTY_MODE, BUSINESS_MODE } from '../config/mode.js';
import { CITIES } from '../config/cities.js';
import type { Drug } from '../config/drugs.js';
import type { CityMarketState } from '../db/models.js';
import { getTimePeriod } from '../engine/time-of-day.js';
import { getHour, isWeekend as clockIsWeekend } from './sim-clock.js';

// ── Trust tier thresholds ───────────────────────────────────
type TrustTier = 'hostile' | 'unreliable' | 'disgruntled' | 'professional' | 'loyal';

function getTrustTier(trustScore: number): TrustTier {
  if (trustScore < -10) return 'hostile';
  if (trustScore < 10) return 'unreliable';
  if (trustScore < 30) return 'disgruntled';
  if (trustScore < 60) return 'professional';
  return 'loyal';
}

// ── Memory cooldown (ticks between intel saves) ─────────────
const INTEL_MEMORY_COOLDOWN_TICKS = 30;

/**
 * Build the companion intel block for inclusion in the player's LLM prompt.
 * Returns an array of lines (empty if no companion or hostile companion).
 */
export async function buildCompanionIntelBlock(
  bossState: PlayerGameState,
  persona: PlayerPersona,
): Promise<string[]> {
  const cs = bossState.companionState;
  if (!cs) return [];

  const trustTier = getTrustTier(cs.trustScore);
  const authority = cs.authorityLevel;

  // First-week check: player created within ~336 ticks (7 game days at 48 ticks/day)
  const playerCreatedAt = bossState.player.created_at ? new Date(bossState.player.created_at).getTime() : 0;
  const isFirstWeek = playerCreatedAt > 0 && (Date.now() - playerCreatedAt) < 7 * 24 * 3600 * 1000;

  // During first week, treat companion as loyal regardless of actual trust
  const effectiveTrustTier = isFirstWeek ? 'loyal' : trustTier;
  const effectiveAuthority = isFirstWeek ? Math.max(authority, 3) : authority;

  // Hostile or very low trust → silent (but first-week overrides this)
  if (effectiveTrustTier === 'hostile') return [];
  if (effectiveTrustTier === 'unreliable' && effectiveAuthority < 1) return [];

  const lines: string[] = [];
  const player = bossState.player;
  const city = player.city;

  // Unreliable companion → single vague warning
  if (effectiveTrustTier === 'unreliable') {
    lines.push(`YOUR COMPANION "${cs.name}" REPORTS:`);
    lines.push(`  "Be careful out there."`);
    return lines;
  }

  // ── Gather additional data ─────────────────────────────────
  const isLoyal = effectiveTrustTier === 'loyal' && effectiveAuthority >= 3;
  const isProfessional = effectiveTrustTier === 'professional' || (effectiveTrustTier === 'loyal' && effectiveAuthority < 3);

  // Cross-city market data (loyal only)
  let allMarkets: CityMarketState[] = [];
  if (isLoyal) {
    try { allMarkets = await Q.getAllMarketStates(); } catch { /* non-critical */ }
  }

  // Active case against boss
  let activeCase: any = null;
  try { activeCase = await Q.getActiveCase(player.id); } catch { /* non-critical */ }

  // Org attention levels
  let orgAttention: Array<{ org_id: string; attention_level: number; tribute_status: string; org_name?: string }> = [];
  if (isProfessional || isLoyal) {
    try { orgAttention = await Q.getPlayerAllOrgAttention(player.id); } catch { /* non-critical */ }
  }

  // Active city events
  let cityEvents: Array<{ city: string; title: string; heat_modifier: number; demand_modifier: number; sell_price_modifier: number }> = [];
  if (isProfessional || isLoyal) {
    try {
      cityEvents = await query<any>(
        `SELECT city, title, heat_modifier, demand_modifier, sell_price_modifier
         FROM city_events WHERE ends_at > datetime('now') LIMIT 10`,
      );
    } catch { /* non-critical */ }
  }

  // Recently arrested/dead players (loyal only — territory openings)
  let recentlyOut: Array<{ name: string; city: string; status: string }> = [];
  if (isLoyal) {
    try {
      recentlyOut = await query<any>(
        `SELECT name, city, status FROM players
         WHERE (is_alive = 0 OR status IN ('in_jail','in_prison'))
         AND updated_at > datetime('now', '-24 hours')
         AND is_companion = 0 AND is_npc = 0
         LIMIT 5`,
      );
    } catch { /* non-critical */ }
  }

  // ── Build header ───────────────────────────────────────────
  lines.push(`YOUR COMPANION "${cs.name}" REPORTS:`);

  // ══════════════════════════════════════════════════════════
  // LAYER 1: Street Knowledge (DB data) — what's happening now
  // ══════════════════════════════════════════════════════════

  const streetLines: string[] = [];

  // Active case warning (all non-hostile tiers)
  if (activeCase) {
    const strength = activeCase.case_strength ?? 0;
    if (strength >= 60) {
      streetLines.push(`  "Cops got a strong case on you — ${activeCase.charges}, strength ${Math.round(strength)}%. Get a lawyer NOW."`);
    } else if (strength >= 30) {
      streetLines.push(`  "Word is cops are building something on you — ${Math.round(strength)}% case strength. Watch yourself."`);
    }
  }

  // Heat warnings (disgruntled sees these)
  const cityHeat = bossState.currentCityHeat ?? player.heat;
  if (cityHeat >= 50 && cityHeat < 75) {
    streetLines.push(`  "Heat's at ${Math.round(cityHeat)} here — suppliers gonna surcharge you 15%. Maybe move operations."`);
  } else if (cityHeat >= 75) {
    streetLines.push(`  "Heat's ${Math.round(cityHeat)} — nobody gonna sell to you in this city. We gotta move."`);
  }

  // Disgruntled tier stops here — warnings only
  if (trustTier === 'disgruntled') {
    lines.push(...streetLines);
    return lines;
  }

  // ── Professional+ content ──────────────────────────────────

  // City events (current city)
  const localEvents = cityEvents.filter(e => e.city === city);
  for (const ev of localEvents.slice(0, 2)) {
    const effects: string[] = [];
    if (ev.demand_modifier > 1.05) effects.push(`demand +${Math.round((ev.demand_modifier - 1) * 100)}%`);
    if (ev.demand_modifier < 0.95) effects.push(`demand ${Math.round((ev.demand_modifier - 1) * 100)}%`);
    if (ev.heat_modifier > 1.05) effects.push(`heat +${Math.round((ev.heat_modifier - 1) * 100)}%`);
    if (ev.sell_price_modifier > 1.05) effects.push(`prices +${Math.round((ev.sell_price_modifier - 1) * 100)}%`);
    if (effects.length > 0) {
      streetLines.push(`  "${ev.title} — ${effects.join(', ')}"`);
    }
  }

  // Connection health — burned or cold connections
  const burnedConns = (bossState.connections ?? []).filter((c: any) => c.is_burned || c.trust < 10);
  if (burnedConns.length > 0) {
    streetLines.push(`  "${burnedConns.length} connection${burnedConns.length > 1 ? 's' : ''} burned or going cold — need fresh connects."`);
  }

  // Org attention approaching tribute
  for (const org of orgAttention.slice(0, 2)) {
    if (org.attention_level >= 60 && org.tribute_status !== 'paid') {
      streetLines.push(`  "${org.org_name ?? 'The org'} got their eye on us — attention ${Math.round(org.attention_level)}%. Pay tribute before they move."`);
    }
  }

  // Dealer counts — empty cities (professional sees current city, loyal sees all)
  const emptyCities: string[] = [];
  const cityPlayers = bossState.cityPlayerCounts ?? {};
  const citiesToCheck = isLoyal ? Object.keys(CITIES) : (city ? [city] : []);
  for (const c of citiesToCheck) {
    if ((cityPlayers[c] ?? 0) === 0 && c !== (city ?? '')) {
      emptyCities.push(c.replace(/_/g, ' '));
    }
  }

  // ── Loyal-only: recently arrested/dead players ─────────────
  if (isLoyal && recentlyOut.length > 0) {
    for (const p of recentlyOut.slice(0, 2)) {
      const action = p.status === 'dead' ? 'got killed' : 'got locked up';
      streetLines.push(`  "${p.name} ${action} in ${p.city.replace(/_/g, ' ')} — territory's up for grabs."`);
    }
  }

  lines.push(...streetLines);

  // ══════════════════════════════════════════════════════════
  // LAYER 2: Game Mechanic Wisdom — contextual tips
  // ══════════════════════════════════════════════════════════

  const tipLines: string[] = [];
  const hour = getHour();
  const timePeriod = getTimePeriod(hour);
  const weekend = clockIsWeekend();
  const isPartyDrug = PARTY_DRUGS.includes(persona.drug);
  const inventory = bossState.inventory ?? [];
  const totalInventory = inventory.reduce((s, i) => s + i.quantity, 0);
  const crew = bossState.crew ?? [];
  const dirtyCash = (player as any).cash_dirty ?? 0;
  const cleanCash = (player as any).cash_clean ?? 0;
  const playerMode = (player as any).mode ?? 'business';

  // Selling party drugs during dead hours
  if (isPartyDrug && ['dawn', 'morning', 'midday'].includes(timePeriod)) {
    tipLines.push(`  "Prices are dead right now. Peak hours 10pm-2am — party drugs move for +35% more."`);
  }

  // Weekend opportunity for party drugs
  if (isPartyDrug && !weekend) {
    tipLines.push(`  "Weekend nights are where the real money is — E and GHB go for +52%."`);
  }

  // Heat supplier surcharge warning
  if (cityHeat >= 50 && cityHeat < 75 && streetLines.every(l => !l.includes('surcharge'))) {
    tipLines.push(`  "At ${Math.round(cityHeat)} heat, suppliers charge 15% more. Hit 75 and they refuse entirely."`);
  }

  // No lawyer + active case
  if (activeCase && cityHeat >= 30) {
    const hasLawyer = (bossState.connections ?? []).some((c: any) =>
      c.agent_type === 'lawyer' && c.tier >= 2,
    );
    if (!hasLawyer) {
      tipLines.push(`  "You got a case building and no lawyer? A tier 2 lawyer can get that thrown out."`);
    }
  }

  // Cocaine heat warning
  if (persona.drug === 'cocaine') {
    const cocaineInv = inventory.find(i => i.drug_type === 'cocaine');
    if (cocaineInv && cocaineInv.quantity > 100) {
      tipLines.push(`  "Coke generates 3.5x the heat of most drugs. Benzos? 0.5x. Mix it up or lay low between moves."`);
    }
  }

  // Dirty cash warning
  if (dirtyCash > cleanCash * 3 && dirtyCash > 2000) {
    tipLines.push(`  "All that dirty cash paints a target — $${Math.round(dirtyCash).toLocaleString()} dirty. Launder it or buy assets."`);
  }

  // No crew + has cash
  if (crew.length === 0 && (dirtyCash + cleanCash) > 5000) {
    tipLines.push(`  "You're walking around with $${Math.round(dirtyCash + cleanCash).toLocaleString()} and no protection. One robbery takes half."`);
  }

  // Party mode too long
  if (playerMode === 'party') {
    const modeSwitchedAt = (player as any).mode_switched_at;
    if (modeSwitchedAt) {
      const msSinceSwitch = Date.now() - new Date(modeSwitchedAt).getTime();
      const ticksSinceSwitch = Math.floor(msSinceSwitch / (30 * 60 * 1000)); // ~30min ticks
      if (ticksSinceSwitch >= 20) {
        tipLines.push(`  "Party mode's fun but you're 75% more likely to get robbed and cops build cases 40% faster."`);
      }
    }
  }

  // Tier 1 connections only
  const connectionTiers = (bossState.connections ?? []).map((c: any) => c.tier ?? 1);
  const maxTier = connectionTiers.length > 0 ? Math.max(...connectionTiers) : 0;
  if (maxTier <= 1 && connectionTiers.length > 0) {
    tipLines.push(`  "Keep buying from the same connect — 3 buys gets tier 2, better prices and bigger orders."`);
  }

  // High inventory pressure (cocaine specifically)
  const cocaineInv = inventory.find(i => i.drug_type === 'cocaine');
  if (cocaineInv && cocaineInv.quantity > 500) {
    tipLines.push(`  "Sitting on ${cocaineInv.quantity} grams of coke builds addiction pressure. Move it or stash it."`);
  }

  // Low dealer city = P2P connection opportunity
  const localDealerCount = cityPlayers[city ?? ''] ?? 0;
  const approachable = bossState.approachablePlayers ?? [];
  if (localDealerCount >= 1 && localDealerCount <= 3 && approachable.length > 0) {
    tipLines.push(`  "Only ${localDealerCount} other dealer${localDealerCount > 1 ? 's' : ''} in ${(city ?? '').replace(/_/g, ' ')} — approach them, offer a supply connection. Less competition = better terms."`);
  } else if (localDealerCount >= 1 && localDealerCount <= 3 && approachable.length === 0) {
    tipLines.push(`  "Only ${localDealerCount} dealer${localDealerCount > 1 ? 's' : ''} here — hang around, hit some spots. You'll run into them eventually."`);
  }

  // Apply tier-based limit on tips
  const maxTips = isLoyal ? 4 : 2;
  lines.push(...tipLines.slice(0, maxTips));

  // ══════════════════════════════════════════════════════════
  // LAYER 3: Opportunity Signals — proactive suggestions (loyal only)
  // ══════════════════════════════════════════════════════════

  if (isLoyal && allMarkets.length > 0) {
    const oppLines: string[] = [];

    // Cross-city arbitrage (CITY_BUY_COEFFICIENT only covers major drugs)
    const coeffs = CITY_BUY_COEFFICIENT as Record<string, Record<string, number> | undefined>;
    const getCoeff = (c: string, d: string) => coeffs[c]?.[d] ?? 1;
    const drugMarkets = allMarkets.filter(m => m.drug_type === persona.drug);
    const cheapCity = drugMarkets.reduce((best, m) =>
      getCoeff(m.city, persona.drug) < getCoeff(best.city, persona.drug) ? m : best,
      drugMarkets[0],
    );
    const expensiveCity = drugMarkets.reduce((best, m) =>
      getCoeff(m.city, persona.drug) > getCoeff(best.city, persona.drug) ? m : best,
      drugMarkets[0],
    );
    if (cheapCity && expensiveCity && cheapCity.city !== expensiveCity.city && cheapCity.city !== city) {
      const cheapCoeff = getCoeff(cheapCity.city, persona.drug);
      const expCoeff = getCoeff(expensiveCity.city, persona.drug);
      if (expCoeff / cheapCoeff >= 1.4) {
        oppLines.push(`  "Buy ${persona.drug} cheap in ${cheapCity.city.replace(/_/g, ' ')} (${(cheapCoeff * 100).toFixed(0)}% price), sell in ${expensiveCity.city.replace(/_/g, ' ')} (${(expCoeff * 100).toFixed(0)}% price)."`);
      }
    }

    // Empty city callouts
    if (emptyCities.length > 0) {
      oppLines.push(`  "${emptyCities.slice(0, 2).join(' and ')} — zero dealers. Wide open market, no competition."`);
    }

    // Low-dealer cities in other locations — partnership opportunities
    const lowDealerCities = Object.entries(cityPlayers)
      .filter(([c, count]) => count >= 1 && count <= 3 && c !== (city ?? ''))
      .map(([c, count]) => ({ city: c, count }));
    if (lowDealerCities.length > 0 && emptyCities.length === 0) {
      const best = lowDealerCities[0];
      oppLines.push(`  "${best.city.replace(/_/g, ' ')} only has ${best.count} dealer${best.count > 1 ? 's' : ''} — good spot to set up and form supply connections."`);
    }

    // Undersupplied drug
    const localMarkets = allMarkets.filter(m => m.city === city);
    for (const m of localMarkets) {
      if (m.saturation < 0.6 && m.drug_type === persona.drug) {
        oppLines.push(`  "${persona.drug} supply in ${(city ?? '').replace(/_/g, ' ')} is low (${Math.round(m.saturation * 100)}% saturated) — prices are up."`);
      }
    }

    // Weekend timing
    if (isPartyDrug && !weekend) {
      // Already covered in tips — skip duplicate
    }

    lines.push(...oppLines.slice(0, 3));
  }

  // ══════════════════════════════════════════════════════════
  // FIRST-WEEK GUIDE — starter tips from a veteran companion
  // "I've been working these streets before you showed up"
  // ══════════════════════════════════════════════════════════

  if (isFirstWeek) {
    const firstWeekLines: string[] = [];
    const drugFocus = persona.drug ?? player.drug_focus ?? 'ecstasy';

    // Passport + source city pricing
    firstWeekLines.push(`  "I've been working these streets before you showed up. Listen up."`);
    firstWeekLines.push(`  "$2K clean cash gets you a passport — that's your ticket to source cities where product is dirt cheap."`);

    // Source city pricing by drug
    const sourceTips: Record<string, string> = {
      ecstasy: 'Amsterdam ecstasy is 60% cheaper than here. That\'s where the real money starts.',
      cocaine: 'Medellin cocaine runs 40% cheaper. One trip pays for itself ten times over.',
      marijuana: 'Tijuana weed is half the price. Buy there, sell here — simple math.',
    };
    if (sourceTips[drugFocus]) {
      firstWeekLines.push(`  "${sourceTips[drugFocus]}"`);
    }

    // Cross-city sell advice
    const sellTips: Record<string, string> = {
      ecstasy: 'NYC and Chicago clubs pay top dollar for E. Detroit too — less competition.',
      cocaine: 'NYC and Detroit pay the best for coke. LA is decent but watch the heat.',
      marijuana: 'Houston and Detroit are hungry for green. Less cops than NYC.',
    };
    if (sellTips[drugFocus]) {
      firstWeekLines.push(`  "${sellTips[drugFocus]}"`);
    }

    // Connection sharing tip
    firstWeekLines.push(`  "My connect is your connect — we're a team. Buy from them, build the relationship, tier up."`);

    lines.push(...firstWeekLines);
  }

  // ── Memory persistence (cooldown-gated) ────────────────────
  try {
    const aiState = bossState.aiState ?? {};
    const lastIntelTick = aiState.lastCompanionIntelTick ?? 0;
    const currentTick = aiState.currentTick ?? 0;
    if (currentTick - lastIntelTick >= INTEL_MEMORY_COOLDOWN_TICKS && lines.length > 1) {
      // Condense intel into a memory
      const intelContent = lines.slice(1) // skip header
        .map(l => l.trim().replace(/^"/, '').replace(/"$/, ''))
        .join(' | ');
      const importance = isLoyal ? 7 : isProfessional ? 5 : 4;

      await Q.createPlayerMemoryFull({
        subject_id: cs.id,
        target_id: player.id,
        event_type: 'companion_intel',
        content: intelContent.slice(0, 500),
        trust_delta: 0,
        importance,
        is_traumatic: false,
        city: city ?? null,
        embedding: null,
      });

      // Update cooldown — caller should persist aiState
      if (bossState.aiState) {
        bossState.aiState.lastCompanionIntelTick = currentTick;
      }
    }
  } catch { /* memory save is not critical */ }

  return lines;
}

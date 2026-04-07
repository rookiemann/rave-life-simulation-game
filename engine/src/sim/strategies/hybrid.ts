/**
 * Hybrid Strategy — Rule engine filters actions, single LLM call decides.
 *
 * Architecture:
 *   1. Rule engine evaluates ALL conditions → produces 4-10 valid actions
 *   2. ONE LLM call sees full proprioception + action list → picks action + params
 *   3. Parse response, auto-fill simple params where possible
 *
 * Benefits over 3-step chain:
 *   - 1 LLM call instead of 3 (66% fewer calls)
 *   - Full context at decision time (no information loss between steps)
 *   - No intent bottleneck (wrong intent can't poison downstream)
 *   - No nudge patching (rules handle constraints, LLM handles tradeoffs)
 *   - ~800-1000 tokens total — fits 3072 context with room
 *
 * The LLM's job: weigh tradeoffs with personality. NOT classify intent.
 * The rule engine's job: hard constraints. What you CAN'T do is never offered.
 */

import type { PromptStrategy, ChainStep, StepContext } from '../prompt-strategy.js';
import type { PlayerAction } from '../player-ai.js';
import { DRUGS, CITIES, CITY_SELL_PRICES, CITY_CONFIG } from '../../config/game.js';
import type { City, Drug } from '../../config/game.js';
import { SPOT_TYPE_DEFAULTS } from '../../db/spot-templates.js';
import { getAvailableAssets } from '../../config/asset-catalog.js';
import { getRingFromValue } from '../../engine/ring.js';
import { getHour, isWeekend as clockIsWeekend, formatTimeFull, isSimMode, formatVirtualTime, getVirtualHour, isVirtualWeekend, getVirtualNow } from '../sim-clock.js';
import { getTimePeriod, getTimePeriodLabel, getTimePriceModifier } from '../../engine/time-of-day.js';
import { PARTY_DRUGS } from '../../config/game.js';
import { CITY_BUY_COEFFICIENT, getCityAdjustedBuyPrice } from '../../config/drugs.js';
import { getProprioceptionLimits, isOpenRouter } from '../../config/providers.js';
import { buildMemoryBlock, getReflectMemories } from '../../services/memory-service.js';
import { getVisiblePlayers, getVisibleAgents } from '../../engine/co-location.js';
import { getRecentPlaceChat } from '../../db/queries.js';
import {
  getStrategicNotebook, formatStrategicNotebook, expireStaleEntries,
} from '../../brain/planning-engine.js';
import { buildInnerVoice } from '../../brain/inner-voice.js';
import type { Ambition } from '../../brain/types.js';
import {
  buildSelfNudge, buildCompanionToBossNudge, buildBossToCompanionNudge,
  buildPlanningNudge, buildBranchingPaths, formatBranchesForPrompt,
  createPlanFromPath,
} from '../../nudge/index.js';
import type { BranchingPath } from '../../nudge/index.js';

// ── Source/demand city lookups ───────────────────────────

/** Map Ear intel category + detail keywords to actionable hints */
function getActionHint(category: string, detail: string): string {
  const d = detail.toLowerCase();
  switch (category) {
    case 'drug_market':
      if (d.includes('disrupt') || d.includes('down') || d.includes('shortage'))
        return ' → Prices may rise, hold inventory';
      if (d.includes('demand') || d.includes('premium') || d.includes('spike'))
        return ' → Sell now for premium';
      if (d.includes('flood') || d.includes('surplus') || d.includes('glut'))
        return ' → Market flooded, hold or travel';
      return '';
    case 'cop_activity':
      return ' → Lay low, bribe, or travel';
    case 'people_movement':
      if (d.includes('rival') || d.includes('dealer') || d.includes('competition'))
        return ' → Competition: try different spot or city';
      if (d.includes('left') || d.includes('arrested') || d.includes('gone'))
        return ' → Territory opportunity';
      return '';
    case 'event_intel':
      if (d.includes('party') || d.includes('event') || d.includes('rave'))
        return ' → High demand window';
      if (d.includes('vacuum') || d.includes('went down') || d.includes('busted'))
        return ' → Territory opportunity';
      return '';
    default:
      return '';
  }
}

const SOURCE_CITIES: Record<string, string[]> = {
  cocaine: ['medellin', 'miami'],
  ecstasy: ['amsterdam', 'miami', 'los_angeles'],
  marijuana: ['tijuana', 'houston'],
  ghb: ['miami', 'los_angeles'],
  ketamine: ['los_angeles'],
  benzos: ['tijuana', 'detroit'],
  steroids: ['tijuana', 'houston'],
  rohypnol: ['tijuana', 'miami'],
};

const HIGH_DEMAND_CITIES: Record<string, string[]> = {
  cocaine: ['new_york', 'chicago', 'detroit'],
  ecstasy: ['new_york', 'chicago', 'detroit'],
  marijuana: ['new_york', 'detroit', 'chicago'],
  ghb: ['new_york', 'chicago'],
  ketamine: ['new_york', 'chicago', 'detroit'],
  benzos: ['new_york', 'los_angeles', 'chicago'],
  steroids: ['los_angeles', 'houston', 'miami'],
  rohypnol: ['miami', 'new_york', 'los_angeles'],
};

// ══════════════════════════════════════════════════════════
//  RULE ENGINE — evaluates all conditions, returns valid actions
// ══════════════════════════════════════════════════════════

interface ActionOption {
  action: string;
  hint: string;          // compact description for LLM
  priority: number;      // higher = more urgent (for ordering in prompt)
  params?: Record<string, any>;  // pre-filled params for no-LLM actions
}

async function getAvailableActions(state: any, persona: any): Promise<ActionOption[]> {
  const { player, inventory, connections, spots, crew, activeCases, marketStates } = state;
  const totalInventory = inventory.reduce((s: any, i: any) => s + i.quantity, 0);
  const totalCash = player.cash_dirty + player.cash_clean;
  const cityHeat = state.currentCityHeat ?? player.heat;
  const allLocalConns = connections.filter((c: any) => c.city === player.city && c.status !== 'burned');
  const localConns = allLocalConns.filter((c: any) => c.drug_type === persona.drug);
  const otherCities = CITIES.filter((c: string) => c !== player.city);

  const actions: ActionOption[] = [];

  // ── DEALING ──────────────────────────────────────────
  // Buy — try primary drug first, fall back to ANY available drug in city
  // CRITICAL: Filter out connections still on cooldown to prevent buy-fail spam
  // Use virtual time in sim mode so cooldowns align with game clock, not wall clock.
  // Cooldown by NPC world-tier: higher-tier suppliers restock faster.
  // Trust reduces cooldown up to 30% — loyal customers get priority.
  const CONN_COOLDOWN_MIN: Record<number, number> = { 1: 60, 2: 45, 3: 30, 4: 20, 5: 10 };
  let now = Date.now();
  try { const { isSimMode, getVirtualNow } = await import('../sim-clock.js'); if (isSimMode()) now = getVirtualNow(); } catch { /* live server fallback */ }
  const isOffCooldown = (c: any) => {
    if (!c.last_transaction) return true;
    const baseCooldown = CONN_COOLDOWN_MIN[c.tier] ?? 60;
    const trustReduction = Math.min(0.30, (c.reliability_score ?? 0) / 100 * 0.30);
    const cooldownMs = baseCooldown * (1 - trustReduction) * 60 * 1000;
    return now - new Date(c.last_transaction).getTime() >= cooldownMs;
  };
  const readyLocalConns = allLocalConns.filter(isOffCooldown);
  const readyPrimaryConns = localConns.filter(isOffCooldown);

  if (readyLocalConns.length > 0 && cityHeat < 75 && player.cash_dirty >= 10 && player.status === 'active') {
    // Check which connections have affordable supply — use BUDGET (personality %), not total cash
    // This prevents offering buy when budget can't cover minimum order
    const baseBudgetPct = state.aiState?.fallbackParams?.buyBudgetPct ?? 0.35;
    const buyBudgetPct = totalInventory === 0 ? Math.max(baseBudgetPct, 0.60) : baseBudgetPct;
    const budgetCash = Math.floor(player.cash_dirty * buyBudgetPct);
    const affordableCheck = (conns: any[]) => conns.some((c: any) => {
      const drug = DRUGS[c.drug_type as Drug];
      const price = drug?.buy_price[c.tier] ?? drug?.buy_price[1] ?? Infinity;
      const minOrd = drug?.min_order[c.tier] ?? drug?.min_order[1] ?? 1;
      return budgetCash >= price * minOrd;
    });
    const cheapestOf = (conns: any[]) => conns.reduce((min: number, c: any) => {
      const drug = DRUGS[c.drug_type as Drug];
      return Math.min(min, drug?.buy_price[c.tier] ?? drug?.buy_price[1] ?? Infinity);
    }, Infinity);

    // Prefer primary drug, but if no primary connections exist locally, use any drug
    const buyConns = readyPrimaryConns.length > 0 ? readyPrimaryConns : readyLocalConns;
    const buyDrugLabel = readyPrimaryConns.length > 0 ? persona.drug : 'available drugs';

    if (affordableCheck(buyConns)) {
      const cheapest = cheapestOf(buyConns);
      const maxAfford = Math.floor(budgetCash / cheapest);
      const estCost = Math.round(Math.min(maxAfford, 100) * cheapest);
      // Priority boosted: dealing is the core loop. Re-up when empty (90), or when
      // sitting on cash that could be working as product (65).
      const prio = totalInventory === 0 ? 90 : (totalCash > estCost * 3 ? 65 : 50);
      actions.push({ action: 'buy', hint: `buy ${buyDrugLabel} ~$${cheapest.toFixed(0)}/ea, ~${maxAfford} units for ~$${estCost}. Heat +1-3. Cooldown 1-2hr.`, priority: prio });
    }
  }

  // Sell — THE CORE MONEY-MAKING ACTION. Priority boosted.
  // Data: only 4.8% of actions were dealing. Sell must beat travel/assets in normal play.
  // SUPPRESS sell in source cities where margins are terrible — push travel instead
  const isInSourceCity = SOURCE_CITIES[persona.drug]?.includes(player.city ?? '') ?? false;
  if (totalInventory > 0 && spots.length > 0 && player.status === 'active') {
    const bestItem = inventory.filter((i: any) => i.quantity > 0).sort((a: any, b: any) => b.quantity - a.quantity)[0];
    const sellDrug = bestItem?.drug_type ?? persona.drug;
    const sellQty = bestItem?.quantity ?? 0;
    const bestSpot = spots.reduce((a: any, b: any) => (b.demand_multiplier > a.demand_multiplier ? b : a), spots[0]);
    // Priority RAISED — selling is the core game loop and should be the default action when holding inventory.
    let prio = 70; // base: holding product = sell it
    if (totalInventory > 100) prio += 5;
    if (totalInventory > 500) prio += 10;
    if (totalCash < 5000) prio += 10; // low on cash = urgent to sell
    prio = Math.min(prio, 90); // cap raised from 65 to 90
    if (isInSourceCity) prio = 5;
    const sourceWarning = isInSourceCity ? ' ⚠ SOURCE — travel to sell' : '';
    const drugInfo = DRUGS[sellDrug as Drug];
    const baseSellPrice = drugInfo ? (drugInfo.sell_price_min + drugInfo.sell_price_max) / 2 : 0;
    const estSellPrice = Math.round(baseSellPrice * (bestSpot?.demand_multiplier ?? 1));
    const estSellQty = Math.min(sellQty, bestSpot?.max_sell_per_visit ?? 50);
    const estRevenue = estSellPrice * estSellQty;
    actions.push({ action: 'sell', hint: `sell ~${estSellQty} ${sellDrug} → ~$${estRevenue.toLocaleString()} revenue. Heat +2-5. ${bestSpot?.demand_multiplier?.toFixed(1) ?? '?'}x demand.${sourceWarning}`, priority: prio });
  }

  // Ship drugs — if inventory and can afford shipping
  if (totalInventory > 0 && player.status === 'active' && player.cash_dirty >= 10) {
    actions.push({ action: 'ship_drugs', hint: `ship ${persona.drug} to another city (USPS/FedEx/courier)`, priority: 25 });
  }

  // Produce — only if player has BOTH the right skill AND supplier in city
  if (player.status === 'active' && player.cash_dirty >= 500) {
    const skills = state.skills ?? {};
    const { PRODUCTION_LOCKS: PROD_LOCKS } = await import('../../config/production.js');
    const productionRoutes = Object.entries(PROD_LOCKS as Record<string, { connection_type: string; required_skill: string; skill_gate_level: number }>).map(([drug, lock]) => ({
      drug, skill: lock.required_skill, required: lock.skill_gate_level, supplier: lock.connection_type,
    }));
    const viable = productionRoutes.filter(r =>
      (skills[r.skill] ?? 0) >= r.required &&
      state.connections?.some((c: any) => c.agent_type === r.supplier && c.city === player.city)
    );
    if (viable.length > 0) {
      const drugList = viable.map(r => r.drug).join('/');
      actions.push({ action: 'produce', hint: `produce ${drugList} (skill + supplier ready)`, priority: 30 });
    }
  }

  // ── HEAT MANAGEMENT ─────────────────────────────────
  // These get HIGH priority when heat is elevated

  // Lay low — only worth doing at meaningful heat levels
  if (player.status === 'active' && cityHeat >= 15) {
    const prio = cityHeat >= 50 ? 95 : cityHeat >= 30 ? 70 : 10;
    const estHoursToSafe = Math.max(1, Math.round((cityHeat - 20) / 3));
    actions.push({ action: 'lay_low', hint: `go quiet 2-6hr, heat drops 3-5/hr. Heat ${cityHeat.toFixed(0)} → safe in ~${estHoursToSafe}hr. Can't deal while hiding.`, priority: prio });
  }

  // Travel — available to anyone, priority scales with heat.
  // DEPRIORITIZED: Data shows 1,577 travel actions (24% of all actions!) with players
  // making 33+ trips in 24 days. Travel is the #1 action, above dealing. Flights cost
  // $150-$1,200 each and constant movement erases all heat, preventing arrests.
  // Also on crush list at threshold 3.
  const hasBoss = !!(state.aiState?.bossPlayerId || player.boss_player_id || (player as any).player_role === 'companion');
  const companionAuth = state.companionState?.authorityLevel ?? state.aiState?.authorityLevel ?? state.aiState?.authority ?? 0;
  const isRestrictedCompanion = hasBoss && companionAuth < 3 && !state.aiState?.deployed;
  if (otherCities.length > 0 && player.status === 'active' && !isRestrictedCompanion) {
    const saferCities = state.cityHeats?.filter((h: any) => h.city !== player.city && h.heat < cityHeat) ?? [];
    const saferStr = saferCities.length > 0
      ? `safer: ${saferCities.slice(0, 3).map((h: any) => `${h.city}:${h.heat.toFixed(0)}`).join(', ')}`
      : '8 cities';
    const allMkt = (state as any).allCityMarkets as any[] | undefined;
    let saturationStr = '';
    if (allMkt && persona.drug) {
      const destMarkets = allMkt
        .filter((m: any) => m.city !== player.city && m.drug_type === persona.drug)
        .sort((a: any, b: any) => (a.saturation ?? 1) - (b.saturation ?? 1));
      const best = destMarkets[0];
      if (best && (best.saturation ?? 1) < 0.8) {
        saturationStr = ` | ★ ${best.city} needs ${persona.drug} (${Math.round((best.saturation ?? 1) * 100)}% sat — top dollar)`;
      }
    }
    const counts = (state as any).cityPlayerCounts as Record<string, number> | undefined;
    if (counts) {
      const emptyCities = otherCities.filter(c => !counts[c] || counts[c] === 0);
      if (emptyCities.length > 0 && !saturationStr) {
        saturationStr = ` | wide open: ${emptyCities.slice(0, 3).join(', ')}`;
      }
    }
    const isTraveler = persona.archetype === 'traveler';
    // Priority greatly reduced. Only high when carrying inventory in source city or fleeing heat.
    // Normal travel should be LOW priority — stay and deal instead of constantly moving.
    let prio = cityHeat >= 60 ? 75 : (isTraveler && totalInventory > 50 ? 45 : 15);
    // Source city with inventory — still important but reduced from 95 to 80
    if (isInSourceCity && totalInventory > 0) {
      prio = 80;
    }
    // If player just arrived (last action was travel), suppress further travel
    const lastWasTravel = state.aiState?.lastIntent?.action === 'travel';
    if (lastWasTravel) prio = Math.min(prio, 10);
    const demandCities = HIGH_DEMAND_CITIES[persona.drug] ?? [];
    const demandHint = (isInSourceCity && totalInventory > 0)
      ? ` | CARRY ${totalInventory} units to demand city: ${demandCities.filter(c => c !== player.city).slice(0, 3).join(', ')}`
      : '';
    const travelTime = totalInventory > 0 ? '6-12hr with product' : '3-6hr';
    // Remove "heat drops in transit" from hint — it encourages travel as heat management
    const flyCost = totalInventory > 0 ? ' Flights cost $200-$1200.' : '';
    actions.push({ action: 'travel', hint: `move city, ${travelTime}.${flyCost} ${saferStr}${saturationStr}${demandHint}`, priority: prio });
  }

  // Bribe cop — available when heat building
  if (player.status === 'active' && cityHeat >= 15 && totalCash >= 500) {
    const prio = cityHeat >= 40 ? 75 : 35;
    actions.push({ action: 'bribe_cop', hint: `bribe cop to slow case (heat: ${cityHeat.toFixed(0)}, $500-$50K)`, priority: prio });
  }

  // Hire lawyer — if case pending
  if (activeCases.length > 0 && totalCash >= 5000) {
    actions.push({ action: 'hire_lawyer', hint: `legal defense for: ${activeCases[0].charges} ($5K-$20K)`, priority: 80 });
  }

  // ── EXPANSION ───────────────────────────────────────

  // Buy asset — smart gate: must afford asset AND sustain the hustle
  // Calculate actual re-up cost from their cheapest available connection
  const totalPlayerCash = player.cash_dirty + player.cash_clean;
  const hasProduct = totalInventory > 0;
  let reupCost = 3000; // fallback if no connection data
  const bestLocalConn = allLocalConns[0];
  if (bestLocalConn) {
    const reupDrug = DRUGS[bestLocalConn.drug_type as Drug];
    if (reupDrug) {
      const reupPrice = reupDrug.buy_price[bestLocalConn.tier] ?? reupDrug.buy_price[1] ?? 10;
      const reupMin = reupDrug.min_order[bestLocalConn.tier] ?? reupDrug.min_order[1] ?? 25;
      reupCost = reupPrice * reupMin;
    }
  }
  // If they already have product in hand, re-up is less urgent
  const safeReserve = hasProduct ? reupCost * 0.5 : reupCost * 1.5;
  const assetBudget = totalPlayerCash - safeReserve;

  // Suppress buy_asset until player has SOLD drugs. Having inventory from a buy doesn't count —
  // you need to complete the deal loop (buy → sell) before flexing with assets.
  // trajectory.totalRevenue > 0 means at least one successful sell happened.
  const hasSoldDrugs = (state.aiState?.trajectory?.totalRevenue ?? 0) > 0
    || (state.aiState?.trajectory?.lastSuccessfulSale != null);
  // Asset buying — DEPRIORITIZED. Data shows 711 buy_asset + 892 sell_asset = $400K+ destroyed
  // through depreciation in 24 days. Assets lose 30% on resale. Only offer when flush AND
  // player has completed multiple deal cycles (not just one sale).
  const assetChurnCount = state.aiState?.trajectory?.assetBuySellCycles ?? 0;
  const recentAssetAction = [state.aiState?.lastIntent?.action, state.aiState?._prevAction].includes('buy_asset')
    || [state.aiState?.lastIntent?.action, state.aiState?._prevAction].includes('sell_asset');
  if (assetBudget >= 2000 && player.status === 'active' && hasSoldDrugs && !recentAssetAction) {
    const ring = getRingFromValue(state.totalAssetValue ?? 0);
    const city = (player.city ?? 'miami') as City;
    const { CITY_ASSET_MULTIPLIERS } = await import('../../config/asset-catalog.js');
    const affordable = getAvailableAssets(ring, city)
      .filter((t: any) => {
        const cityMult = (CITY_ASSET_MULTIPLIERS as any)[city]?.[t.category] ?? 1.0;
        const basePrice = Math.round(t.price_range[0] * cityMult);
        const surchargeRate = Math.min(0.40, 0.10 + (basePrice / 100000) * 0.30);
        const priceWithSurcharge = Math.round(basePrice * (1 + surchargeRate));
        return priceWithSurcharge <= assetBudget;
      });
    if (affordable.length > 0) {
      // Priority CAPPED LOW — dealing should always win over asset buying.
      // Only reaches moderate priority when sitting on massive surplus.
      const surplusRatio = assetBudget / (reupCost || 1);
      const prio = surplusRatio >= 10 ? 45   // 10x re-up cost → consider it
                 : surplusRatio >= 5  ? 35   // 5x → mild option
                 : 25;                       // below 5x → background noise
      const cheapestAsset = affordable.reduce((m: any, a: any) => a.price_range[0] < m.price_range[0] ? a : m, affordable[0]);
      const cheapestName = cheapestAsset?.name ?? 'asset';
      const cheapestPrice = Math.round(cheapestAsset?.price_range[0] ?? 0);
      const resaleValue = Math.round(cheapestPrice * 0.70);
      actions.push({ action: 'buy_asset', hint: `BUY asset (${affordable.length} options, cheapest ~$${cheapestPrice.toLocaleString()}, resells at ~$${resaleValue.toLocaleString()} — 30% loss). Budget: $${Math.round(assetBudget).toLocaleString()}.`, priority: prio });
    }
  }

  // Hire crew — priority scales with robbery risk and carrying value, NOT just heat
  // Check crew cap BEFORE offering (prevents crew_full failures)
  const CREW_CAP: Record<string, number> = { street: 4, city: 6, faction: 10, cross_faction: 16, source: 24 };
  const maxCrewForRing = CREW_CAP[state.ringLabel ?? 'street'] ?? 4;
  const carryingValue = totalCash + totalInventory * 10; // rough value estimate
  const robberyCount = state.robberyCount ?? 0;
  if (totalCash >= 500 && player.status === 'active' && crew.length < maxCrewForRing) {
    let prio = 20;
    if (crew.length === 0 && robberyCount >= 2) prio = 75;       // urgent — getting robbed with no crew
    else if (crew.length === 0 && carryingValue >= 50000) prio = 68; // sitting on a fortune unprotected
    else if (crew.length === 0 && robberyCount >= 1) prio = 60;     // robbed once, no crew
    else if (crew.length === 0 && totalCash >= 10000) prio = 68;    // no crew + flush with cash
    else if (crew.length === 0) prio = 50;                          // no crew at all — always compete above sell
    else if (crew.length < 3 && robberyCount >= 1) prio = 40;       // thin crew after robbery
    const robberyNote = robberyCount > 0 ? ` — ROBBED ${robberyCount}x` : '';
    actions.push({ action: 'hire_crew', hint: `hire muscle/lookout for protection (${crew.length} current)${robberyNote}`, priority: prio });
  }

  // Delegate crew — DISABLED: subordinate-tick clears delegations immediately,
  // causing re-delegation every tick with no actual crew execution. Pure money sink.
  // TODO: Fix subordinate-tick delegation persistence before re-enabling.
  // if (crew.length > 0 && player.status === 'active') { ... }

  // Buy venue — CRITICAL for laundering dirty cash. High priority when flush with dirty money.
  if (player.street_reputation >= 5 && player.cash_dirty >= 30000 && player.status === 'active') {
    const ownedVenues = state.ownedVenues?.length ?? 0;
    if (ownedVenues === 0) {
      // No venue = can't launder = can't buy assets = can't climb leaderboard. Bootstrap NOW.
      const prio = player.cash_dirty >= 80000 ? 82 : player.cash_dirty >= 50000 ? 72 : 40;
      actions.push({ action: 'buy_venue', hint: `BUY A VENUE ($50K-$150K, dirty cash OK for first one) — REQUIRED to launder cash and climb leaderboard`, priority: prio });
    } else {
      actions.push({ action: 'buy_venue', hint: `buy another venue for more laundering capacity`, priority: 15 });
    }
  }

  // Upgrade lifestyle — dynamic priority based on robbery exposure and cash
  if (totalCash >= 5000 && player.status === 'active') {
    const lt = (player as any).lifestyle_tier ?? 'crash_pad';
    if (lt !== 'penthouse') { // don't offer if already at max tier
      const robberyCount = state.recentRobberies?.count ?? 0;
      let upgPrio = 10;
      if (lt === 'homeless' && totalCash >= 1000) upgPrio = 75;
      else if (lt === 'crash_pad' && robberyCount >= 2) upgPrio = 65;
      else if (lt === 'crash_pad' && player.cash_dirty > 8000) upgPrio = 55;
      else if (lt === 'crash_pad' && totalCash >= 5000) upgPrio = 35;
      const robNote = robberyCount > 0 ? ` (robbed ${robberyCount}x)` : '';
      const costNote = lt === 'crash_pad' ? 'crash_pad→studio: robbery 15%→8%, ~$100/wk' : 'upgrade housing, less robbery risk';
      actions.push({ action: 'upgrade_lifestyle', hint: `${costNote}${robNote}`, priority: upgPrio });
    }
  }

  // ── SOCIAL ──────────────────────────────────────────

  // Explore — if spots undiscovered
  // Reduce priority if last action was also explore (avoid explore spam when discovery rate is low)
  // Once player has 5+ spots, explore has near-zero marginal value — crush to background noise
  const lastActionWasExplore = state.aiState?.lastIntent?.action === 'explore';
  if (state.undiscoveredSpotCount > 0 && player.status === 'active') {
    let prio = spots.length < 3 ? 70 : spots.length < 5 ? 25 : 5;
    if (lastActionWasExplore) prio = Math.max(3, prio - 20);
    actions.push({ action: 'explore', hint: `discover spots/connections (${state.undiscoveredSpotCount} undiscovered, you know ${spots.length})`, priority: prio });
  }

  // Approach — build player-to-player connections (key for P2P trading)
  // High priority early game when player has no network. Once inventory is loaded,
  // approach competes with sell. Having inventory makes you a potential supplier.
  const lastActionWasApproach = state.aiState?.lastIntent?.action === 'approach';
  const playerRelCount = state.approachablePlayers?.filter((p: any) => p.relationship !== 'stranger').length ?? 0;
  if (state.approachablePlayers?.length > 0 && player.status === 'active') {
    let prio = localConns.length === 0 ? 85           // no drug connections — networking is survival
             : playerRelCount < 3 ? 70                // know fewer than 3 people — build network first
             : playerRelCount < 6 ? 50                // growing network — still important
             : 25;                                    // well-connected — background option
    if (totalInventory > 0) prio = Math.max(prio, 60); // carrying product = potential supplier, approach to offer
    if (lastActionWasApproach) prio = Math.max(5, prio - 25);
    actions.push({ action: 'approach', hint: `talk to nearby dealer (${state.approachablePlayers.length} available${totalInventory > 0 ? ' — you have product to offer' : ''})`, priority: prio });
  }

  // Order hit — nuclear option, faction ring+ only ($250K+ assets, $50K+ cash)
  // Executor validates ring, standing, and cost. This gate keeps it off the menu for small-timers.
  if (player.status === 'active' && player.cash_dirty >= 50000 && state.totalAssetValue >= 250000) {
    actions.push({ action: 'order_hit', hint: `order a hit on a rival ($50K+ — nuclear option, heavy consequences on success AND failure)`, priority: 5 });
  }

  // Pay companion — hostile companions are a liability (will betray you)
  if (state.companionState && state.companionState.revenueOwed > 0 && player.cash_dirty >= 100) {
    const mood = state.companionState.mood;
    const bond = state.companionState.bond ?? 0;
    const prio = bond < -50 ? 80 : ['annoyed', 'resentful'].includes(mood) ? 65 : bond < 0 ? 45 : 25;
    const warning = bond < -50 ? ' — HOSTILE, will betray you!' : bond < 0 ? ' — unhappy, pay up' : '';
    actions.push({ action: 'pay_companion', hint: `pay ${state.companionState.name} (owed $${state.companionState.revenueOwed}, mood: ${mood}${warning})`, priority: prio });
  }

  // Companion housing decisions — companion starts living with boss (robbery protection).
  // Boss can give companion their own place to unlock connection discovery + crew hiring for the org.
  // Different city = even stronger connection discovery (expanding org reach).
  if (state.companionState && player.status === 'active') {
    const compHousing = (state.companionState as any).housing_source ?? 'with_boss';
    const compName = state.companionState.name;
    const totalCash = player.cash_dirty + (player.cash_clean ?? 0);

    if (compHousing === 'with_boss' && totalCash >= 200) {
      // Companion is on your couch — safe but can't find connections or hire crew
      actions.push({
        action: 'set_companion_housing',
        hint: `give ${compName} their own place ($200) — unlocks finding new connections for your org and hiring crew. Different city = even more connections. Right now they're crashing with you: robbery protection but can't grow the network.`,
        priority: 55,
      });
    }

    if (compHousing === 'homeless' && player.lifestyle_tier !== 'homeless') {
      // Companion is homeless — bring them back in
      actions.push({ action: 'house_companion', hint: `${compName} is on the street — bring them home for robbery protection. They can't do anything homeless.`, priority: 70 });
    }
  }

  // Set companion authority — promote when trust is high
  if (state.companionState && player.status === 'active') {
    const compAuth = state.companionState.authorityLevel ?? 0;
    const compTrust = state.companionState.trustScore ?? 0;
    if (compTrust >= 50 && compAuth < 3) {
      const nextLabel = compAuth === 1 ? 'Trusted (can sell)' : 'Strategist (full autonomy)';
      actions.push({ action: 'set_companion_authority', hint: `promote ${state.companionState.name} to ${nextLabel} (trust: ${compTrust})`, priority: 15 });
    }
  }

  // Transfer cash to destitute companion — high priority because a broke companion is useless
  // Only 3 transfers happened in the last 49-day sim — bosses ignore companions. Push harder.
  if (state.companionState && player.status === 'active' && player.cash_dirty >= 50) {
    const compCash = state.companionState?.cash ?? 0;
    const companionDestitute = compCash < 500;
    if (companionDestitute) {
      const compHungerForPrio = (state.companionState as any)?.hunger ?? 0;
      // Priority: broke companion can't buy, sell, or do anything productive.
      // Boss with $5K+ should fund them BEFORE buying assets.
      let fundPriority = 50;
      if (compHungerForPrio >= 70) fundPriority = 90;        // STARVING — emergency
      else if (compHungerForPrio >= 40) fundPriority = 75;   // hungry — urgent
      else if (totalCash >= 5000) fundPriority = 80;         // boss is flush — fund your people BEFORE buying assets
      else if (totalCash >= 2000) fundPriority = 65;         // boss can afford it
      else if (totalCash >= 1000) fundPriority = 55;         // tight but companion needs SOMETHING
      actions.push({ action: 'transfer_cash', hint: `FUND ${state.companionState?.name ?? 'companion'} (has $${Math.round(compCash)} — BROKE, can't deal for you). Send $1K-2K.`, priority: fundPriority });
    }
  }

  // Deploy companion — send on independent mission
  if (state.companionState && player.status === 'active') {
    const compAuth = state.companionState.authorityLevel ?? 0;
    const compStatus = (player as any).companion_status ?? 'with_boss';
    if (compAuth >= 3 && compStatus === 'with_boss') {
      actions.push({ action: 'deploy_companion', hint: `send ${state.companionState.name} to another city (scout/sell/connect)`, priority: 15 });
    }
    // Recall companion — bring back from deployment
    if (compStatus === 'deployed') {
      actions.push({ action: 'recall_companion', hint: `recall ${state.companionState.name} from ${state.companionState.city}`, priority: 20 });
    }
  }

  // Set companion authority — handled by short-circuit (mechanical promotion)

  // ── BODY NEEDS ──────────────────────────────────────
  // Eating is AUTOMATIC — cost-of-living tick deducts meal cost from cash.
  // No manual eat action needed. Hunger rises only when player has $0.

  // SURVIVAL NUDGE: If player is nearly broke and hunger is climbing, override priorities.
  // Without this, AI players can idle for days and starve.
  const hunger = player.hunger ?? 0;
  if (totalCash < 100 && hunger > 50 && player.status === 'active') {
    // Desperate — override everything. Must earn money or die.
    if (totalInventory > 0 && spots.length > 0) {
      actions.push({ action: 'sell', hint: `DESPERATE: sell NOW or starve (hunger ${Math.round(hunger)}, cash $${Math.round(totalCash)})`, priority: 100 });
    } else if (readyLocalConns && readyLocalConns.length > 0 && player.cash_dirty >= 10) {
      actions.push({ action: 'buy', hint: `DESPERATE: buy product to flip or starve (hunger ${Math.round(hunger)}, cash $${Math.round(totalCash)})`, priority: 100 });
    } else {
      actions.push({ action: 'explore', hint: `DESPERATE: find connections/spots or starve (hunger ${Math.round(hunger)}, cash $${Math.round(totalCash)})`, priority: 100 });
    }
  }

  // ── PRISON ──────────────────────────────────────────

  if (player.status === 'in_jail') {
    const bailType = activeCases[0]?.bail_type ?? 'cash';
    const bailNeeded = activeCases[0]?.bail_amount ?? 5000;
    const cleanCash = player.cash_clean ?? 0;
    if (bailType !== 'denied' && cleanCash >= bailNeeded) {
      actions.push({ action: 'bail', hint: `post bail ($${bailNeeded}) — CLEAN CASH ONLY`, priority: 95 });
    }
    // Call for help — when you CAN'T self-bail (not enough clean cash)
    const lastHelp = state.aiState?.lastHelpRequestTick ?? 0;
    const currentTick = state.aiState?.currentTick ?? 0;
    if (cleanCash < bailNeeded && (currentTick - lastHelp) >= 10) {
      actions.push({ action: 'call_for_help', hint: `call connection for bail money ($${bailNeeded} needed, you have $${Math.round(cleanCash)} clean)`, priority: 85 });
    }
  }
  if (player.status === 'in_jail' || player.status === 'in_prison') {
    if (player.cash_dirty > 0) {
      actions.push({ action: 'prison_buy_commissary', hint: `convert cash to commissary`, priority: 50 });
    }
    if ((player as any).commissary_balance >= 50) {
      actions.push({ action: 'prison_buy_protection', hint: `buy inmate protection`, priority: 45 });
    }
    if ((player as any).commissary_balance >= 25) {
      actions.push({ action: 'prison_make_connection', hint: `network in prison`, priority: 40 });
    }
    if (activeCases.length > 0) {
      actions.push({ action: 'snitch', hint: `cooperate for reduced sentence (burns bridges!)`, priority: 10 });
    }
  }

  // ── MISC ────────────────────────────────────────────

  // Sell asset — emergency cash only. STRICT churn prevention.
  // Data: 892 sell_asset actions destroyed hundreds of thousands through depreciation.
  // Only offer when truly broke AND no other options (no inventory to sell, no connections to buy from).
  if (state.ownedAssets?.length > 0 && player.status === 'active' && totalCash < 200 && totalInventory === 0) {
    const lastAction = state.aiState?.lastIntent?.action;
    const recentBuyAsset = lastAction === 'buy_asset' || lastAction === 'sell_asset';
    const prio = recentBuyAsset ? 5 : 60; // hard suppress if any recent asset action
    actions.push({ action: 'sell_asset', hint: `sell asset for emergency cash (30% loss on resale!)${recentBuyAsset ? ' [STOP — asset churn loses money every time]' : ''}`, priority: prio });
  }

  // Launder — critical for climbing leaderboard. Available at any dirty cash level with venue.
  if (player.status === 'active' && player.cash_dirty >= 500 && (state.ownedVenues?.length ?? 0) > 0) {
    const launderPrio = player.cash_dirty >= 50000 ? 78 : player.cash_dirty >= 20000 ? 68 : player.cash_dirty >= 5000 ? 35 : 15;
    const launderAmt = Math.min(Math.round(player.cash_dirty * 0.5), 10000);
    actions.push({ action: 'manual_launder', hint: `LAUNDER $${launderAmt} dirty cash through venue → clean cash for assets/leaderboard`, priority: launderPrio });
  }

  // WU Launder — street-level money cleaning, available to everyone with dirty cash.
  // 18% fee, max $2,500 per visit. Slower and more expensive than venue laundering
  // but accessible from Day 1. No venue required.
  if (player.status === 'active' && player.cash_dirty >= 500 && (state.ownedVenues?.length ?? 0) === 0) {
    const wuAmt = Math.min(2500, Math.round(player.cash_dirty * 0.4));
    const wuPrio = player.cash_dirty >= 10000 ? 45 : player.cash_dirty >= 5000 ? 35 : 20;
    actions.push({ action: 'wu_launder', hint: `clean $${wuAmt} dirty cash at Western Union (18% fee) → clean cash for rent, lawyers, assets`, priority: wuPrio });
  }

  // Cancel delegation
  if (crew.some((c: any) => c.current_delegation) && player.status === 'active') {
    actions.push({ action: 'cancel_delegation', hint: `recall delegated crew`, priority: 5 });
  }

  // ── NEW ACTIONS (Phase B expansion) ────────────────

  // Toggle mode — business ↔ party (only suggest if not on cooldown and not already in recommended mode)
  const playerMode = (player as any).player_mode ?? 'business';
  if (player.status === 'active') {
    // Check cooldown — don't offer toggle if still on cooldown
    const modeChangedAtAction = (player as any).mode_changed_at ? new Date((player as any).mode_changed_at).getTime() : 0;
    const modeOnCooldown = modeChangedAtAction > 0 && (Date.now() - modeChangedAtAction) < 12 * 3600_000;
    if (!modeOnCooldown) {
      const connectionCount = state.connections?.length ?? 0;
      const needsConnections = connectionCount < 5;
      const recommendedMode = needsConnections ? 'party' : 'business';
      if (playerMode !== recommendedMode) {
        let modePrio = 15;
        let modeHint: string;
        if (recommendedMode === 'party') {
          modeHint = connectionCount < 3
            ? `switch to PARTY MODE — you NEED more connections to grow (2x faster discovery, meet suppliers/crew)`
            : `switch to PARTY (+2x connection discovery, better crew recruitment, venue revenue +10%)`;
          if (connectionCount < 3) modePrio = 60;
          else modePrio = 40;
        } else {
          modeHint = `switch to BUSINESS (+10% buy discount, -25% robbery risk, +20% snitch detection, addiction decays)`;
          modePrio = connectionCount > 10 ? 40 : 25;
        }
        actions.push({ action: 'toggle_mode', hint: modeHint, priority: modePrio });
      }
    }
  }

  // Check into hotel — temporary housing for traveling/homeless players
  const currentHousing = (player as any).housing_source ?? 'homeless';
  if (player.status === 'active' && totalCash >= 200 && currentHousing !== 'owned' && currentHousing !== 'hotel') {
    const { HOTEL_RATES: HR } = await import('../../config/economy.js');
    const hotelRate = HR[player.city ?? 'miami'] ?? 30;
    actions.push({ action: 'check_into_hotel', hint: `hotel in ${player.city} ($${hotelRate}/day, prepay 3 days)`, priority: 25 });
  }

  // Check into rehab — addiction management
  const addiction = player.addiction_level ?? 0;
  if (addiction >= 30 && totalCash >= 2000 && player.status === 'active') {
    // Priority escalates sharply near the selling block (51) and death zone (100)
    let rehabPrio = 25;
    if (addiction >= 80) rehabPrio = 95;       // near death — EMERGENCY
    else if (addiction >= 60) rehabPrio = 85;  // can't sell, spiral incoming
    else if (addiction >= 45) rehabPrio = 75;  // 6 points from selling block — URGENT
    else if (addiction >= 40) rehabPrio = 55;  // getting dangerous
    const daysToBlock = Math.max(0, Math.round((51 - addiction) / 0.5)); // rough estimate
    const urgency = addiction >= 45 ? 'URGENT: selling blocked at 51!' : addiction >= 40 ? 'WARNING: approaching selling block' : '';
    actions.push({ action: 'check_rehab', hint: `rehab ($2K+, addiction ${addiction.toFixed(0)}% → recovery). ${urgency}`, priority: rehabPrio });
  }

  // Downgrade lifestyle — if player can't afford current rent and is degrading
  const missedRentWeeks = (player as any).missed_rent_weeks ?? 0;
  if (missedRentWeeks >= 2 && player.status === 'active') {
    const lt = (player as any).lifestyle_tier ?? 'crash_pad';
    const TIERS = ['crash_pad', 'studio', 'apartment', 'condo', 'penthouse'];
    const curIdx = TIERS.indexOf(lt);
    if (curIdx > 0) {
      const lowerTier = TIERS[curIdx - 1];
      actions.push({ action: 'upgrade_lifestyle', hint: `DOWNGRADE to ${lowerTier} — your place is degrading, can't afford rent. Cheaper = safer than staying here broke`, priority: 65 });
    }
  }

  // Move into property — if homeless but owns real property (not crash_pad — that's a starter asset)
  const housing = (player as any).housing_source ?? 'homeless';
  const ownedRealEstate = state.ownedAssets?.filter((a: any) =>
    (a.category === 'real_estate' || a.asset_category === 'real_estate') &&
    a.asset_name !== 'Crash Pad' && a.status === 'owned') ?? [];
  if (housing === 'homeless' && ownedRealEstate.length > 0 && player.status === 'active') {
    actions.push({ action: 'move_into_property', hint: `move into owned property (currently homeless)`, priority: 35 });
  }

  // Set property role — stash_house/safe_house
  const ownedProperties = state.ownedAssets?.filter((a: any) => a.category === 'real_estate' && !a.operational_role) ?? [];
  if (ownedProperties.length > 0 && player.status === 'active') {
    actions.push({ action: 'set_property_role', hint: `assign property role (stash:-30% seizure, safe:2x heat decay)`, priority: 15 });
  }

  // Stash drugs if carrying too much and has property or residence
  if (totalInventory > 50 && player.status === 'active') {
    const hasProperty = state.ownedAssets?.some((a: any) => a.category === 'real_estate');
    const hasResidence = housing !== 'homeless';
    if (hasProperty || hasResidence) {
      actions.push({ action: 'stash_drugs', hint: `stash drugs at property (carrying ${totalInventory} units)`, priority: 30 });
    }
  }

  // Designate home as stash if heat is high and drugs at non-stash home
  if ((player as any).heat > 40 && !(player as any).home_is_stash && housing !== 'homeless' && housing !== 'owned' && player.status === 'active') {
    actions.push({ action: 'designate_home_stash', hint: `designate home as stash (heat: ${(player as any).heat})`, priority: 55 });
  }

  // Source city operations (reuses isInSourceCity from sell block above)
  if (isInSourceCity && player.status === 'active') {
    const hasPassport = state.aiState?.hasPassport ?? false;
    if (!hasPassport && totalCash >= 2000) {
      actions.push({ action: 'buy_passport', hint: `get passport for source operations ($2000)`, priority: 30 });
    }
    if (hasPassport && totalCash >= 500) {
      actions.push({ action: 'source_buy', hint: `buy at source prices (much cheaper)`, priority: 60 });
    }
    if (state.skills?.chemistry > 20 || state.skills?.cooking > 20) {
      actions.push({ action: 'visit_lab', hint: `visit lab (learn production techniques)`, priority: 20 });
    }
  }
  // Smuggle return — if holding source city inventory
  if (state.aiState?.sourceInventory && player.status === 'active') {
    const srcInv = state.aiState.sourceInventory as Record<string, { quantity: number; purity: number; price: number }>;
    const srcItems = Object.entries(srcInv).filter(([, v]) => v.quantity > 0);
    if (srcItems.length > 0) {
      const srcDesc = srcItems.map(([d, v]) => `${v.quantity} ${d}`).join(', ');
      actions.push({ action: 'smuggle_return', hint: `SMUGGLE ${srcDesc} back to US (you MUST smuggle before you can sell — product is stuck in source country)`, priority: 90 });
    }
  }

  // Girlfriend pursue — available when single + has a connection or sighting intel
  const hasGirlfriend = state.aiState?.hasGirlfriend ?? false;
  if (!hasGirlfriend && player.status === 'active' && player.street_reputation >= 15) {
    const hasGfConnection = state.girlfriendConnections?.length > 0;
    // Check for girlfriend sighting intel
    const gfSighting = (state.activeIntel ?? []).find((i: any) => i.intel_type === 'girlfriend_sighting');

    if (hasGfConnection) {
      // Player has met a girlfriend — pursue her
      const gfConn = state.girlfriendConnections[0];
      actions.push({
        action: 'girlfriend_pursue',
        hint: `PURSUE ${gfConn.name} — lock her down. She boosts leaderboard rank, runs missions, warns about cops, helps launder money`,
        priority: 60,
      });
    } else if (gfSighting) {
      // Player has sighting intel — go to the venue to meet her
      const sightingData = typeof gfSighting.data === 'string' ? JSON.parse(gfSighting.data) : (gfSighting.data ?? {});
      actions.push({
        action: 'go_to_venue',
        hint: `Go to ${sightingData.venue ?? 'a venue'} to meet ${gfSighting.title ?? 'a girl'} — ${sightingData.benefits_summary ?? 'strategic asset'}`,
        priority: 35,
      });
    }
    // No generic "GET A GIRLFRIEND" action — she must be discovered through The Ear first
  }

  // Girlfriend interactions — already has one
  if (hasGirlfriend && player.status === 'active') {
    if (totalCash >= 200) {
      actions.push({ action: 'girlfriend_gift', hint: `gift girlfriend (+loyalty, +status)`, priority: 10 });
    }
    const gfAuthority = state.aiState?.girlfriendAuthority ?? 0;
    if (gfAuthority >= 2) {
      actions.push({ action: 'girlfriend_mission', hint: `send girlfriend on mission (scout/distract/charm)`, priority: 12 });
    }
  }

  // Subordinate orders — if have crew with idle members
  // Deprioritize heavily if last action was also order_subordinate (prevents spam)
  if (crew.length > 0 && player.status === 'active') {
    const idleCrew = crew.filter((c: any) => !c.current_delegation);
    const lastWasOrder = state.aiState?.lastIntent?.action === 'order_subordinate';
    if (idleCrew.length > 0 && !lastWasOrder) {
      actions.push({ action: 'order_subordinate', hint: `order ${idleCrew[0]?.street_name ?? 'crew'} (sell/lookout/protect/deliver)`, priority: 15 });
    }
    // Address grievances
    const grievances = state.aiState?.pendingGrievances ?? 0;
    if (grievances > 0) {
      actions.push({ action: 'address_grievance', hint: `address crew grievance (${grievances} pending — risk losing them)`, priority: 55 });
    }
  }

  // Use drugs — party/relax (only if low addiction and have drugs)
  if (totalInventory > 0 && addiction < 40 && playerMode === 'party' && player.status === 'active') {
    actions.push({ action: 'use_drugs', hint: `use drugs (buzz, connections, +addiction)`, priority: 5 });
  }

  // ── LOCATION MANAGEMENT ──────────────────────────────
  const currentLocation = (player as any).current_location_type ?? 'street';

  // High heat on street -> go home
  if (player.heat > 50 && currentLocation === 'street' && player.lifestyle_tier !== 'homeless' && player.status === 'active') {
    const prio = Math.min(85, 40 + Math.floor(player.heat / 2));
    actions.push({ action: 'go_home', hint: `go home to lay low (heat: ${player.heat})`, priority: prio });
  }

  // Explore — available when active and not traveling, BUT gated on need
  // Only add if there are undiscovered spots OR player lacks local drug connections
  if (player.status === 'active') {
    const connections = state.connections?.length ?? 0;
    const hasExploreNeed = (state.undiscoveredSpotCount > 0) || (localConns.length < 2);
    const exploreHint = state.undiscoveredSpotCount > 0 ? 'spots/connections' : 'new connections';
    const existingExplores = () => actions.filter(a => a.action === 'explore').length;

    if (hasExploreNeed) {
      if (currentLocation === 'home' && existingExplores() < 2) {
        // At home -> get out and explore
        const explorePrio = totalInventory === 0 ? 40 : 25;
        actions.push({ action: 'explore', hint: `get out and find ${exploreHint}`, priority: explorePrio });
      } else if (currentLocation !== 'venue' && currentLocation !== 'home' && existingExplores() < 2) {
        // On the street -> explore for better spots/connections
        const explorePrio = totalInventory === 0 ? 40 : 25;
        actions.push({ action: 'explore', hint: `explore the city to find ${exploreHint}`, priority: explorePrio });
      }
      // Boost: few connections -> bump priority
      if (connections < 3 && currentLocation !== 'venue' && existingExplores() < 2) {
        actions.push({ action: 'explore', hint: `urgently need more connections (only ${connections})`, priority: 40 });
      }
    }

    // Low heat at home -> get back to work (only if explore is still needed)
    if (player.heat < 20 && currentLocation === 'home' && hasExploreNeed && existingExplores() < 2) {
      actions.push({ action: 'explore', hint: `heat is low, get back out there`, priority: 30 });
    }
  }

  // ── GO TO VENUE ──────────────────────────────────────
  // Offer venue destinations when player is NOT already at a venue
  // ONLY offer venues in the player's CURRENT city (prevents venue_not_found_in_city failures)
  // Suppress venue visits if player just did go_to_venue (prevents Cheech-style loops)
  const lastAction = state.aiState?.trajectory?.recentActions?.slice(-1)[0];
  const justVisitedVenue = lastAction?.action === 'go_to_venue';
  if (currentLocation !== 'venue' && player.status === 'active' && !justVisitedVenue) {
    const venues = (state.ownedVenues ?? []).filter((v: any) => v.city === player.city);
    // Owned venues — higher priority (launder, manage, front business)
    for (const v of venues.slice(0, 3)) {
      actions.push({
        action: 'go_to_venue',
        hint: `go to ${(v as any).name ?? (v as any).venue_type} (your venue — launder, manage)`,
        priority: 15,
        params: { venue_id: (v as any).id },
      });
    }
    // Discovered venues — ONLY offer if player owns no venue (for discovery/approach).
    // go_to_venue executor is a location-only no-op — no laundering, no social effects.
    // Previous sim: 1,276 venue visits (14% of actions) producing zero economic value.
    // Only worth visiting owned venues (which trigger launder/manage flows).
    if (venues.length === 0) {
      const localDiscVenues = (state.discoveredVenues ?? []).filter((v: any) => v.city === player.city);
      if (localDiscVenues.length > 0 && spots.length < 3) {
        // Only offer one venue visit if player has very few spots (exploration alternative)
        actions.push({
          action: 'go_to_venue',
          hint: `check out ${localDiscVenues[0].name ?? localDiscVenues[0].venue_type} (scope the scene)`,
          priority: 5,
          params: { venue_id: localDiscVenues[0].id },
        });
      }
    }
  }

  // ── SEND SMS ─────────────────────────────────────────
  // Offer SMS when there are unread messages or companion needs attention
  if (player.status === 'active') {
    const companionId = player.companion_player_id;
    if (companionId) {
      const companionMood = state.aiState?.companionMood ?? 'unknown';
      if (companionMood === 'annoyed' || companionMood === 'resentful' || companionMood === 'hostile') {
        actions.push({
          action: 'send_sms',
          hint: `text your companion (mood: ${companionMood} — reassure them)`,
          priority: 30,
          params: { target_id: companionId },
        });
      }
    }
    // Unread messages — offer reply
    const unreadCount = state.aiState?.unreadMessages ?? 0;
    if (unreadCount > 0) {
      actions.push({
        action: 'send_sms',
        hint: `reply to messages (${unreadCount} unread)`,
        priority: 25,
      });
    }
  }

  // ── ACCEPT CONNECTION OFFERS ───────────────────────────
  // If there are pending supply offers, offer to accept them
  if (player.status === 'active' && state.aiState?.pendingOffers?.length > 0) {
    for (const offer of state.aiState.pendingOffers.slice(0, 3)) {
      actions.push({
        action: 'accept_offer',
        hint: `accept supply offer from ${offer.from_name ?? 'a dealer'} (${offer.drug_type} at $${offer.price_per_unit}/unit — P2P deal)`,
        priority: 75,
        params: { offer_id: offer.id },
      });
    }
  }

  // ── STASH DRUGS ──────────────────────────────────────
  // If player has inventory AND a place to stash, offer stashing
  if (totalInventory > 0 && player.lifestyle_tier !== 'homeless' && player.status === 'active') {
    actions.push({ action: 'stash_drugs', hint: `stash drugs at home (reduces seizure risk on arrest)`, priority: 15 });
  }

  // ── COMPANION PRODUCTIVITY FIX ──────────────────────────
  const isComp = !!(state.aiState?.bossPlayerId || player.boss_player_id || (player as any).player_role === 'companion');
  if (isComp && player.status === 'active') {
    const bossId = state.aiState?.bossPlayerId || player.boss_player_id;
    const hasLocalConns = allLocalConns.length > 0; // includes on-cooldown — companion HAS suppliers in this city
    const hasReadyConns = readyLocalConns.length > 0; // off-cooldown — can buy RIGHT NOW
    const hasAnyConns = allLocalConns.length > 0 || connections.length > 0;
    const hasCash = totalCash >= 100;
    const hasInv = totalInventory > 0;

    if (!hasCash && !hasInv) {
      // BROKE + NO PRODUCT — text boss for funds, but don't spam
      // Gator sent 91 identical "Checking in" messages — suppress after first ask
      const lastSmsAction = state.aiState?.lastIntent?.action === 'send_sms';
      const recentSmsCount = (state.aiState?._actionHistory as string[] | undefined)
        ?.filter((h: string) => h.includes('send_sms') || h.includes('SMS'))?.length ?? 0;
      if (bossId && recentSmsCount < 2) {
        // Only offer SMS if boss can actually help AND we haven't spammed already
        const bossPlayer = state.bossSnapshot;
        const bossCash = bossPlayer?.cash_dirty ?? 0;
        if (bossCash >= 1000) {
          const smsPrio = lastSmsAction ? 30 : 70; // drop priority if we just texted
          actions.push({
            action: 'send_sms',
            hint: `text your boss — request funds (you're broke, boss has $${Math.round(bossCash)})`,
            priority: smsPrio,
            params: { target_id: bossId },
          });
        }
        // If boss is also broke, don't bother texting — both need to earn
      }
      if (state.nearbyPlayers?.length > 0) {
        actions.push({ action: 'approach', hint: `approach nearby dealers — broke, need opportunities`, priority: 60 });
      }
      // Crush explore — exploring broke is pointless
      for (const a of actions) {
        if (a.action === 'explore') a.priority = Math.max(3, a.priority - 40);
      }
    } else if (hasCash && !hasInv && !hasLocalConns && hasAnyConns) {
      // HAS CASH + NO LOCAL CONNECTIONS — travel to where connections are
      // Find cities where companion has drug connections
      const connCities = [...new Set(connections.filter((c: any) => c.city !== player.city && c.status === 'active').map((c: any) => c.city))];
      if (connCities.length > 0) {
        actions.push({
          action: 'travel',
          hint: `travel to ${connCities[0]} where you have connections — no local suppliers here`,
          priority: 85,
        });
      }
    } else if (hasCash && !hasInv && hasLocalConns) {
      // HAS CASH + LOCAL CONNECTIONS + NO INVENTORY — MUST BUY DRUGS
      if (hasReadyConns) {
        // Can buy RIGHT NOW — boost buy above everything
        for (const a of actions) {
          if (a.action === 'buy') a.priority = Math.max(a.priority, 95);
          if (a.action === 'go_to_venue') a.priority = Math.min(a.priority, 5);
          if (a.action === 'explore') a.priority = Math.min(a.priority, 10);
        }
      } else {
        // Connections on cooldown — suppress distractions, let idle/explore fill time
        for (const a of actions) {
          if (a.action === 'go_to_venue') a.priority = Math.min(a.priority, 5);
        }
      }
    }

    // Companions should deal, not hang out. Suppress go_to_venue unless they own a venue.
    // Companions with inventory should SELL. Without inventory should BUY. Venues are for laundering only.
    // Previous sim: Black Snake 77 venue visits, King Louie 62 — pure waste.
    const ownsVenue = (state.ownedVenues?.length ?? 0) > 0;
    if (!ownsVenue) {
      for (const a of actions) {
        if (a.action === 'go_to_venue') a.priority = 1; // barely above idle — companions don't hang at bars
      }
    }
    // If companion has inventory, boost sell priority
    if (hasInv && spots.length > 0) {
      for (const a of actions) {
        if (a.action === 'sell') a.priority = Math.max(a.priority, 85);
      }
    }
  }

  // Idle — always available as last resort
  actions.push({ action: 'idle', hint: `do nothing, wait`, priority: 1 });

  // Loop breaker — if player repeated the same action too many times, crush its priority
  // so the LLM picks something different. Exceptions: sell (legitimate high-volume),
  // idle (can't help it), lay_low (deliberate defensive play), buy (restocking).
  // Tighter threshold (3) for known spam actions: transfer_cash, send_sms, go_to_venue, explore.
  const loopAction = state.aiState?._loopAction;
  const loopCount = state.aiState?._loopCount ?? 0;
  const loopExempt = ['sell', 'idle', 'lay_low', 'buy'];
  const loopThreshold = ['transfer_cash', 'send_sms', 'go_to_venue', 'explore', 'hire_crew', 'buy_asset', 'sell_asset', 'travel'].includes(loopAction ?? '') ? 3 : 5;
  if (loopAction && loopCount >= loopThreshold && !loopExempt.includes(loopAction)) {
    for (const a of actions) {
      if (a.action === loopAction) {
        // Escalating crush: -50 at threshold, then remove entirely at 2x threshold
        if (loopCount >= loopThreshold * 2) {
          a.priority = 0; // effectively removed — forces LLM to pick something else
          a.hint = `[BLOCKED — repeated ${loopCount}x, must try something different]`;
        } else {
          a.priority = Math.max(1, a.priority - 50);
          a.hint += ` [repeated ${loopCount}x — try something else]`;
        }
      }
    }
  }

  // Prison action loop prevention — add prison actions to loop detection
  if (loopAction && ['prison_buy_protection', 'prison_buy_commissary', 'prison_make_connection'].includes(loopAction) && loopCount >= 3) {
    for (const a of actions) {
      if (a.action === loopAction) {
        a.priority = 0;
        a.hint = `[BLOCKED — repeated ${loopCount}x in prison]`;
      }
    }
  }

  // Sort by priority descending — LLM sees most urgent first
  actions.sort((a, b) => b.priority - a.priority);

  // Companion authority gating — filter actions above authority level
  const isCompanion = !!(state.aiState?.bossPlayerId || player.boss_player_id || (player as any).player_role === 'companion');
  if (isCompanion) {
    // Default to 1 (operator) for companions — they spawn at 1 but aiState can be null/missing
    // Previous bug: defaulting to 0 blocked buy/sell for 17+ companions with cash+connections
    const authority = state.aiState?.authorityLevel ?? 1;
    const isBroke = totalCash < 100 && totalInventory === 0;
    const AUTHORITY_ACTIONS: Record<string, number> = {
      idle: 0, explore: 0, eat: 0,
      buy: 1, sell: 1,
      hire_crew: 2, delegate: 2, order_subordinate: 2,
      travel: 3, approach: isBroke ? 1 : 3, send_sms: isBroke ? 1 : 3, // broke companions can always text boss / approach
      buy_venue: 4, buy_asset: 4, manual_launder: 4,
    };
    const filtered = actions.filter(a => {
      const required = AUTHORITY_ACTIONS[a.action];
      if (required === undefined) return true; // actions not in the map are always allowed
      return authority >= required;
    });
    return filtered.slice(0, 20);
  }

  // Cap at 20 actions (was 10) — expanded action space
  return actions.slice(0, 20);
}

// ── Prose label helpers — consistent vocabulary for LLM prompts ──

function describeHeat(heat: number): string {
  if (heat >= 90) return 'death imminent, cops closing in';
  if (heat >= 75) return 'suppliers refusing you, arrest imminent';
  if (heat >= 50) return 'arrest likely, consider fleeing or bribing';
  if (heat >= 30) return 'cops building cases, stay cautious';
  if (heat >= 10) return 'minor police attention';
  return 'clean, no police interest';
}

function describeReliability(rel: number): string {
  if (rel >= 90) return 'very reliable';
  if (rel >= 70) return 'reliable';
  if (rel >= 50) return 'inconsistent';
  return 'unreliable';
}

function describeLoyalty(loy: number): string {
  if (loy >= 80) return 'devoted';
  if (loy >= 60) return 'loyal';
  if (loy >= 40) return 'neutral';
  if (loy >= 20) return 'disgruntled';
  return 'hostile';
}

function describeCopPresence(cop: number): string {
  if (cop >= 70) return 'heavy police presence';
  if (cop >= 40) return 'moderate police presence';
  if (cop >= 15) return 'light police presence';
  return 'minimal police presence';
}

function describeTier(tier: number): string {
  const labels: Record<number, string> = {
    1: 'tier 1 (street-level, worst prices)',
    2: 'tier 2 (mid-level, better prices)',
    3: 'tier 3 (wholesale, good prices)',
    4: 'tier 4 (direct source, best prices)',
  };
  return labels[tier] ?? `tier ${tier}`;
}

function describeDemand(mult: number): string {
  if (mult >= 1.8) return 'extreme demand, premium prices';
  if (mult >= 1.4) return 'above average, good prices';
  if (mult >= 1.0) return 'average demand';
  if (mult >= 0.7) return 'below average, lower prices';
  return 'very low demand, poor prices';
}

// ══════════════════════════════════════════════════════════
//  PROMPT BUILDER — single compact LLM call
// ══════════════════════════════════════════════════════════

async function buildHybridPrompt(state: any, persona: any, actions: ActionOption[]): Promise<{
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  schema: Record<string, any>;
}> {
  const limits = getProprioceptionLimits();
  const { player, inventory, connections, spots, crew, activeCases, marketStates } = state;
  const totalInventory = inventory.reduce((s: any, i: any) => s + i.quantity, 0);
  const totalCash = player.cash_dirty + player.cash_clean;
  const cityHeat = state.currentCityHeat ?? player.heat;
  // Show ALL same-city connections (primary drug first, then others for diversification)
  const allLocalConns = connections.filter((c: any) => c.city === player.city && c.status !== 'burned');
  const localConns = allLocalConns.filter((c: any) => c.drug_type === persona.drug);
  const otherDrugConns = allLocalConns.filter((c: any) => c.drug_type !== persona.drug);

  const hour = isSimMode() ? getVirtualHour() : getHour(player.city);
  const period = getTimePeriod(hour);
  const periodLabel = getTimePeriodLabel(period);
  const weekend = isSimMode() ? isVirtualWeekend() : clockIsWeekend(player.city);
  const timeStr = isSimMode() ? formatVirtualTime() : formatTimeFull(player.city);
  const isPartyDrug = PARTY_DRUGS.includes(persona.drug);
  const priceMod = getTimePriceModifier(persona.drug, period, weekend);

  const isSourceCity = SOURCE_CITIES[persona.drug]?.includes(player.city ?? '') ?? false;
  const isHighDemand = HIGH_DEMAND_CITIES[persona.drug]?.includes(player.city ?? '') ?? false;

  // Ring info
  const ringLabels: Record<string, string> = {
    street: 'Street ring (assets under $50K)',
    city: 'City ring (assets $50K-$250K)',
    faction: 'Faction ring (assets $250K-$1M)',
    cross_faction: 'Cross-Faction ring (assets $1M-$5M)',
    source: 'Source ring (assets $5M+)',
  };
  const currentRingLabel = ringLabels[state.ringLabel] ?? state.ringLabel;
  const nextRingStr = state.nextRing
    ? `Next ring: ${ringLabels[state.nextRing] ?? state.nextRing} at $${(state.nextRingThreshold ?? 0).toLocaleString()}`
    : 'MAX RING — you are at the top';

  // Inventory one-liner
  const invStr = inventory.length > 0
    ? inventory.map((i: any) => `${i.quantity} units of ${i.drug_type}`).join(', ')
    : 'empty';

  // Source inventory (stuck in source country, needs smuggling)
  let sourceInvStr = '';
  if (state.aiState?.sourceInventory) {
    const srcInv = state.aiState.sourceInventory as Record<string, { quantity: number; purity: number; price: number }>;
    const srcItems = Object.entries(srcInv).filter(([, v]) => v.quantity > 0);
    if (srcItems.length > 0) {
      sourceInvStr = srcItems.map(([d, v]) => `${v.quantity} ${d} (purity ${v.purity}%)`).join(', ');
    }
  }

  // Crew detail — roles matter for protection
  const hasMuscle = crew.some((c: any) => c.role === 'muscle');
  const hasLookout = crew.some((c: any) => c.role === 'lookout');
  const crewIdle = crew.filter((c: any) => !c.current_delegation).length;
  let crewStr: string;
  if (crew.length === 0) {
    crewStr = 'NONE — no protection from robbery';
  } else {
    const roles = crew.map((c: any) => c.role).join(', ');
    const protection = hasMuscle && hasLookout ? 'well-protected' : hasMuscle ? 'muscle only' : hasLookout ? 'lookout only' : 'no protection roles';
    crewStr = `${crew.length} (${crewIdle} idle, roles: ${roles}) [${protection}]`;
  }

  // Body state
  const hunger = (player as any).hunger ?? 0;
  const addiction = player.addiction_level ?? 0;
  const playerMode = (player as any).player_mode ?? 'business';

  // Skills — what am I good at?
  const skills = state.skills ?? {};
  const skillPairs = Object.entries(skills).filter(([, v]) => (v as number) > 0).map(([k, v]) => `${k} ${v}/100`);

  // Market saturation — what's selling well vs flooded?
  const marketLines: string[] = [];
  if (marketStates?.length > 0) {
    const localMarket = marketStates.filter((m: any) => m.city === player.city);
    for (const m of localMarket) {
      const sat = m.saturation;
      const label = sat > 0.8 ? 'FLOODED' : sat > 0.5 ? 'saturated' : sat > 0.3 ? 'ok' : 'HIGH DEMAND';
      if (m.drug_type === persona.drug || sat > 0.7 || sat < 0.3) {
        marketLines.push(`${m.drug_type}:${label}(${(sat * 100).toFixed(0)}%)`);
      }
    }
  }

  // Time-of-day awareness — what does this hour MEAN for the streets?
  let timeContext = '';
  if (period === 'the_fade') {
    timeContext = '⚠ THE FADE (4-6AM): Streets dead. Robbery risk 3x. Prices crashed 30%. Go home.';
  } else if (period === 'the_after_hours') {
    timeContext = '⚠ AFTER HOURS (2-4AM): Robbery risk 2x. Premium prices but dangerous.';
  } else if (period === 'the_peak') {
    if (isPartyDrug) {
      timeContext = weekend
        ? '★ PEAK + WEEKEND: Party drugs at max demand! Prices +50%. Best time to sell.'
        : '★ PEAK HOURS: Party drug prices +35%. Prime selling time.';
    } else {
      timeContext = '★ PEAK HOURS: Prices +10%. Good selling time.';
    }
  } else if (period === 'the_evening') {
    timeContext = isPartyDrug ? 'Evening: Party demand building. Prices +15%.' : 'Evening: Prices +5%.';
  } else if (period === 'the_dawn') {
    timeContext = 'Dawn: Low demand, prices -20%. Good time to buy/restock.';
  } else if (period === 'the_setup') {
    timeContext = 'Setup: Moderate activity, prices -10%. Position yourself.';
  } else {
    timeContext = 'Afternoon: Normal prices. Steady hustling time.';
  }

  // Robbery risk assessment — would a smart dealer feel safe right now?
  let robberyRisk = '';
  const carryingValue = player.cash_dirty + totalInventory * 10; // rough street value
  if (carryingValue > 5000 && !hasMuscle && !hasLookout) {
    if (period === 'the_fade' || period === 'the_after_hours') {
      robberyRisk = `⚠ HIGH ROBBERY RISK: Carrying $${player.cash_dirty.toFixed(0)} + ${totalInventory} units, no crew, late night. Hire muscle/lookout or stash product.`;
    } else if (playerMode === 'party') {
      robberyRisk = `⚠ ROBBERY RISK: In PARTY MODE + carrying valuables, no crew protection. Easy target.`;
    } else if (carryingValue > 20000) {
      robberyRisk = `⚠ ROBBERY RISK: Carrying high value ($${carryingValue.toFixed(0)}), no crew protection.`;
    }
  }

  // Leaderboard
  const lbStr = state.leaderboardNearby?.length > 0
    ? state.leaderboardNearby.map((e: any) => `#${e.rank} ${e.name} $${e.value.toLocaleString()}`).join(', ')
    : '';

  // Assets summary — show all with flags
  const assetStr = state.ownedAssets?.length > 0
    ? state.ownedAssets.map((a: any) => {
        const flags: string[] = [];
        if (a.visible) flags.push('visible — counts for leaderboard');
        if (a.seizable) flags.push('seizable — cops can take on arrest');
        const flagStr = flags.length > 0 ? ` (${flags.join(', ')})` : '';
        return `${a.name} worth $${a.value.toLocaleString()}${flagStr}`;
      }).join('; ')
    : 'none';

  // City heats — where's hot, where's cool?
  const cityHeatStr = state.cityHeats?.length > 0
    ? state.cityHeats.filter((h: any) => h.heat > 0 || h.city === player.city)
        .map((h: any) => `${h.city}: ${h.heat.toFixed(0)} (${describeHeat(h.heat)})`).join(', ')
    : '';

  // Best arbitrage — where should I sell for max profit?
  let bestSellCity = '';
  if (totalInventory > 0) {
    const currentSellPrices = CITY_SELL_PRICES[player.city as City]?.[persona.drug as Drug];
    const currentMid = currentSellPrices ? (currentSellPrices[0] + currentSellPrices[1]) / 2 : 0;
    let bestCity = '';
    let bestPrice = currentMid;
    for (const c of CITIES) {
      if (c === player.city) continue;
      const prices = CITY_SELL_PRICES[c as City]?.[persona.drug as Drug];
      if (prices) {
        const mid = (prices[0] + prices[1]) / 2;
        if (mid > bestPrice) { bestPrice = mid; bestCity = c; }
      }
    }
    if (bestCity && bestPrice > currentMid * 1.15) {
      const markup = ((bestPrice / currentMid - 1) * 100).toFixed(0);
      bestSellCity = `Best sell: ${bestCity} $${bestPrice.toFixed(0)}/ea (+${markup}% vs here)`;
    }
  }

  // Danger flags — escalating urgency
  const dangers: string[] = [];
  if (cityHeat >= 90) dangers.push('☠ HEAT 90+ — DEATH IMMINENT. LAY LOW NOW.');
  else if (cityHeat >= 75) dangers.push('☠ HEAT 75+ — suppliers refuse, arrest imminent!');
  else if (cityHeat >= 50) dangers.push('⚠ HEAT 50+ — arrest likely, consider travel/bribe');
  else if (cityHeat >= 30) dangers.push('Heat 30+ — cops building cases, stay cautious');
  if (activeCases.length > 0) {
    const c = activeCases[0];
    dangers.push(`CASE: ${c.charges} (${c.case_stage ?? 'pending'})${c.bail_amount ? ` bail:$${c.bail_amount}` : ''}`);
  }
  if (addiction >= 80) dangers.push(`☠ ADDICTION ${addiction}% — overdose risk at 100!`);
  else if (addiction >= 50) dangers.push(`Addiction ${addiction}% — growing dependency`);
  if (hunger >= 80) dangers.push(`☠ STARVING (${hunger.toFixed(0)}/100) — death at 100!`);
  else if (hunger >= 50) dangers.push(`Hungry (${hunger.toFixed(0)}/100) — eat soon`);
  if (player.status === 'in_jail') dangers.push('IN JAIL — post bail or make prison moves');
  if (player.status === 'in_prison') dangers.push('IN PRISON — serve time, make connections');
  if (player.status === 'probation') dangers.push('PROBATION — extra heat on any crime');
  if (robberyRisk) dangers.push(robberyRisk);

  // Stash vulnerability
  const stashTotal = state.stashTotal ?? 0;
  if (stashTotal > 0) {
    const companionGuarding = state.companionState && state.companionState.city === player.city &&
      (player as any).companion_status !== 'deployed';
    if (companionGuarding) {
      dangers.push(`Your companion is watching your stash (${stashTotal} units)`);
    } else {
      dangers.push(`⚠ Your stash (${stashTotal} units) is UNGUARDED — no companion in city`);
    }
  }

  // Companion context — full detail with bond narrative + authority
  let companionStr = '';
  if (state.companionState) {
    const cs = state.companionState;
    const compInv = cs.inventory?.length > 0 ? cs.inventory.map((i: any) => `${i.quantity} units of ${i.drug_type}`).join(', ') : 'nothing';
    const authLabel = cs.authorityLevel >= 3 ? 'full autonomy (can act independently)' : cs.authorityLevel >= 2 ? 'can sell on your behalf' : 'restricted (follows orders only)';
    const compStatus = (player as any).companion_status ?? 'with_boss';
    const deployedInfo = compStatus === 'deployed' ? ` [DEPLOYED to ${cs.city}]` : compStatus === 'traveling' ? ` [TRAVELING]` : '';
    const canTravel = cs.authorityLevel >= 3 ? 'yes (Strategist)' : 'no (needs authority 3)';
    const compHousingSource = (cs as any).housing_source ?? 'with_boss';
    const housingDesc = compHousingSource === 'with_boss' ? 'Living with you (robbery protection, but CANNOT find connections or hire crew)'
      : compHousingSource === 'own_property' ? 'Own place (can find connections for the org + hire crew)'
      : compHousingSource === 'hotel' ? 'Hotel (temporary, can find connections)'
      : 'HOMELESS (cannot operate — bring them home or give them a place)';
    companionStr = `${cs.name} — your Day One companion${deployedInfo}\n  Bond: ${cs.trustScore ?? 60}/100 (${cs.loyaltyTier ?? 'loyal'}), Status: ${cs.status ?? 'partner'}\n  ${cs.bondNarrative ?? 'Ride or die.'}\n  Located in: ${cs.city}, Heat: ${cs.heat ?? 0}/100, Cash: $${cs.cash}\n  Housing: ${housingDesc}\n  Mood: ${cs.mood}, Authority: level ${cs.authorityLevel} — ${authLabel}\n  Can travel independently: ${canTravel}\n  Revenue owed to you: $${cs.revenueOwed}, Carrying: ${compInv}`;
  }

  // Connections in OTHER cities — for travel planning
  const otherCityConns: string[] = [];
  if (connections?.length > 0) {
    const otherConns = connections.filter((c: any) => c.city !== player.city && !c.is_burned);
    const byCityDrug = new Map<string, string[]>();
    for (const c of otherConns.slice(0, limits.maxOtherCityConnections)) {
      const key = c.city;
      if (!byCityDrug.has(key)) byCityDrug.set(key, []);
      byCityDrug.get(key)!.push(`${c.drug_type} ${describeTier(c.tier)}`);
    }
    for (const [city, drugs] of byCityDrug) {
      otherCityConns.push(`${city}: ${drugs.join(', ')}`);
    }
  }

  // Burned connections — trust broken, avoid
  const burnedConns = connections?.filter((c: any) => c.is_burned)?.length ?? 0;

  // Approachable players — nearby dealers to interact with
  const approachStr = state.approachablePlayers?.length > 0
    ? state.approachablePlayers.slice(0, limits.maxRelationships).map((p: any) => `${p.name} (trust ${p.trust}/100, ${p.relationship})`).join(', ')
    : '';

  // Help contacts — allies for backup
  const helpStr = state.aiState?.helpContacts?.length > 0
    ? state.aiState.helpContacts.slice(0, limits.maxRelationships).map((c: any) => `${c.name} (trust ${c.trust}/100)`).join(', ')
    : '';

  // Debts — fix to use correct fields from gatherPlayerState
  const debtsOwed = state.aiState?.debtsOwed ?? [];
  const debtsOwedTo = state.aiState?.debtsOwedTo ?? [];

  // Housing & lifestyle
  const housing = (player as any).housing_source ?? 'rented';
  const missedRent = (player as any).missed_rent_weeks ?? 0;
  const lifestyle = player.lifestyle_tier ?? 'crash_pad';

  // Street rep — how known am I?
  const streetRep = player.street_reputation ?? 0;

  // Inventory detail — buy prices for profit calc
  const invDetail: string[] = [];
  for (const item of inventory) {
    if (item.quantity > 0) {
      const purityStr = item.purity < 100 ? `, ${item.purity}% purity` : '';
      invDetail.push(`${item.quantity} units of ${item.drug_type}, bought at $${item.buy_price_per_unit?.toFixed(0) ?? '?'} each${purityStr}`);
    }
  }

  // Intel — what have I heard on the street?
  let intelStr = '';
  if (state.activeIntel?.length > 0) {
    const intelBits = state.activeIntel.slice(0, limits.maxIntel).map((i: any) => i.content ?? i.description ?? `${i.intel_type}: ${i.details}`);
    intelStr = intelBits.join('; ');
  }

  // Strategic notebook v2 — observations + intents
  let notebookText = '';
  if (state.aiState) {
    const strategicNb = getStrategicNotebook(state.aiState);
    notebookText = formatStrategicNotebook(strategicNb, Date.now());
  }

  // ── System prompt: rich identity + backstory + strategy ──
  const isFrontier = isOpenRouter();

  // Build personality traits description
  const traitDesc: string[] = [];
  const traits = persona.traits ?? {};
  if (traits.bravery > 70) traitDesc.push('fearless');
  else if (traits.bravery < 30) traitDesc.push('cautious and risk-averse');
  if (traits.hotHeadedness > 70) traitDesc.push('explosive temper');
  else if (traits.hotHeadedness < 30) traitDesc.push('cool-headed and patient');
  if (traits.paranoia > 70) traitDesc.push('deeply paranoid');
  else if (traits.paranoia < 30) traitDesc.push('trusting, maybe too much');
  if (traits.ambitionLevel > 70) traitDesc.push('driven to build an empire');
  else if (traits.ambitionLevel < 30) traitDesc.push('content with small wins');
  if (traits.loveForTravel > 70) traitDesc.push('restless, always moving between cities');
  else if (traits.loveForTravel < 20) traitDesc.push('a homebody who stays local');
  if (traits.sociability > 70) traitDesc.push('a natural networker');
  else if (traits.sociability < 30) traitDesc.push('a lone wolf');
  if (traits.loyalty > 70) traitDesc.push('fiercely loyal to crew');
  else if (traits.loyalty < 30) traitDesc.push('self-serving, loyalty is earned');

  // Ambitions
  const ambitions = persona.rankedAmbitions ?? persona.ambitions ?? [];
  const ambitionStr = ambitions.length > 0 ? ambitions.join(', ') : 'money, survival';

  const backstory = persona.backstory ?? persona.paragraph ?? '';

  let systemPrompt: string;
  if (isFrontier) {
    systemPrompt = `You are ${persona.name}. You are a REAL PERSON in 1996, not a game character.

BACKSTORY: ${backstory || `${persona.name} is a ${persona.drug} dealer working the streets of ${persona.homeCity ?? player.city}. ${persona.decisionStyle ?? ''}`}

PERSONALITY: ${traitDesc.length > 0 ? traitDesc.join('. ') + '.' : persona.decisionStyle ?? 'Street-smart and adaptive.'}
AMBITIONS: ${ambitionStr}
STRATEGY STYLE: ${persona.strategy ?? 'steady'} — ${
  persona.strategy === 'aggressive' ? 'takes big risks for big rewards, confrontational' :
  persona.strategy === 'cautious' ? 'slow and careful, avoids unnecessary risks' :
  persona.strategy === 'volume' ? 'moves maximum product, quantity over margins' :
  persona.strategy === 'traveler' ? 'follows the money across cities, exploits arbitrage' :
  persona.strategy === 'underground' ? 'stays hidden, avoids attention, works in shadows' :
  'reliable and consistent, builds steady income'}

HOW TO PLAY THIS CHARACTER:
- Your personality DRIVES your decisions. A paranoid dealer checks their back before buying. A hothead starts beef. A networker builds connections before scaling product.
- Think 2-3 moves ahead. If you sell now, can you re-up? If you travel, what opens up?
- Your connections, crew, and rivals are PEOPLE with motivations. A reliable supplier is worth protecting. A disloyal crew member is a liability.
- Dirty cash is a ticking time bomb — robberies scale with how much you carry, cops notice flashy spending. Launder through venues to convert to clean cash. Do NOT buy assets just to spend money — assets lose 30% on resale.
- You have your own voice, opinions, and gut feelings. Don't just optimize — BE this person.

GAME MECHANICS REFERENCE:

Rings (your power level, based on total asset value):
  Street ring: under $50,000 in assets. You're a nobody. Limited crew, limited options.
  City ring: $50,000-$250,000. Cops start noticing. Can hire more crew, access better assets.
  Faction ring: $250,000-$1,000,000. You run territory. Rivals actively target you.
  Cross-Faction ring: $1M-$5M. Multi-city power. Federal attention. Major targets.
  Source ring: $5M+. Top of the food chain. Everyone wants your crown.

Connection tiers (your supplier relationships):
  Tier 1: Street-level. Worst prices, small orders. Where everyone starts.
  Tier 2: Mid-level. Better prices, larger orders. Earned through repeat business.
  Tier 3: Wholesale. Good prices, bulk orders. Reserved for trusted buyers.
  Tier 4: Direct source. Best prices, maximum volume. The inner circle.
  Tiers upgrade automatically after enough purchases at each level.

Heat (police attention, 0-100):
  0-29: Safe. Cops don't know you exist. Deal freely.
  30-49: Cautious. Cops building cases. Consider bribes or laying low.
  50-74: Dangerous. Arrest likely. Suppliers get nervous. Travel or bribe.
  75-89: Critical. Suppliers refuse you. Arrest imminent. Flee the city.
  90-94: Emergency. One more mistake and you're dead.
  95-100: FATAL. Cops kill you on sight. Game over.

Leaderboard and assets:
  The leaderboard ranks all players by VISIBLE asset value (cars, jewelry, property).
  Assets lose 30% of value when resold — do NOT buy and sell repeatedly.
  Only buy assets you plan to KEEP. Prioritize dealing and cash flow over asset purchases.

Dirty vs clean cash:
  Dirty cash: earned from drug sales. Attracts robbery. Cannot buy legitimate assets.
  Clean cash: laundered through venues. Safe from robbery. Usable everywhere.

Crew roles:
  Muscle: reduces robbery chance by 50%. Your bodyguard.
  Lookout: can prevent robbery entirely. Your eyes on the street.
  No crew = easy target for robbery, especially at night or in party mode.

Selling spots:
  Demand multiplier: how much extra buyers will pay at this location. 1.4x = 40% above base price.
  Cop presence: likelihood of police interference at this spot. Above 60% is risky.

Core loop: Buy drugs from connections → sell at spots for profit → reinvest in MORE PRODUCT → grow your empire. Cash flow beats assets.
Timing: Sell at peak hours (10PM-2AM) and evenings for best prices. The Fade (4-6AM) means robbery risk triples and prices crash.
Arbitrage: Buy cheap at source cities (Amsterdam, Medellin, Tijuana), sell expensive at demand cities (NYC, Chicago, Detroit).

THINK about your situation, then pick ONE action. Say WHY. If follow-up paths are shown, pick one (A/B/C/D). Respond with brief reasoning then JSON on the last line:
<reasoning>1-2 sentences about why</reasoning>
{"action":"<name>","intent":"why you chose this","path":"A"}`;
  } else {
    systemPrompt = `You are ${persona.name}, a ${persona.archetype ?? ''} ${persona.drug} dealer in the 90s. ${persona.decisionStyle ?? ''}
CORE LOOP: Buy drugs → sell at spots for profit → reinvest in MORE PRODUCT → grow. Cash flow is KING.
LONG-TERM GOAL: Build a dealing empire. Keep dealing, stack cash, expand territory. Assets lose 30% on resale �� only buy what you keep.
DEATH: Heat 95+ = killed. Hunger 100 = starved. Addiction 100 = overdose.
PROTECTION: Crew with muscle (-50% robbery) and lookout (can prevent robbery).
TIMING: Sell at peak/evening. Avoid the_fade (4-6AM).
STRATEGY: Buy low at source cities, sell high at demand cities. Explore for spots. Delegate crew.
SURVIVAL: Eat before hunger 60. Lay low when heat rises.
Pick ONE action. Say why. If paths shown, pick A/B/C/D. JSON: {"action":"<name>","intent":"why","path":"A"}`;
  }

  // Companion system prompt overlay — add role context for companions
  const isCompanionPlayer = !!(state.aiState?.bossPlayerId || player.boss_player_id || (player as any).player_role === 'companion');
  if (isCompanionPlayer) {
    const compAuth = state.aiState?.authorityLevel ?? 0;
    const authLabel = compAuth >= 3 ? 'Strategist — full autonomy, act independently'
      : compAuth >= 2 ? 'Manager — can sell, buy, hire crew'
      : compAuth >= 1 ? 'Basic — can buy and sell only'
      : 'Restricted — can only idle and explore';
    systemPrompt += `\n\nYOU ARE A COMPANION — you work for your boss, not yourself.
Your authority level: ${compAuth} (${authLabel}).
Your job: support the boss's operation. Follow the boss's plan if one exists.
Low authority = limited options. Earn trust to unlock more autonomy.
High authority = act on your own judgment. Find opportunities, build connections, earn for the org.`;
  }

  // ── User prompt: full proprioception with named sections ──
  const lines: string[] = [];

  // Retry nudge — when a prior step in this tick was rejected (e.g. buy unaffordable)
  const retryNudge = (state as any)._retryNudge as string | undefined;
  if (retryNudge) {
    lines.push(retryNudge);
    lines.push('');
    delete (state as any)._retryNudge;
  }

  // Repeated action nudge — tell the player WHY their last action was unproductive
  const lastIntent = state.aiState?.lastIntent;
  if (lastIntent && lastIntent.revenue === 0 && lastIntent.spent === 0) {
    const action = lastIntent.action;
    let nudge = '';
    if (action === 'order_subordinate' || action === 'delegate') {
      const hasInv = inventory.reduce((s: any, i: any) => s + i.quantity, 0) > 0;
      nudge = hasInv
        ? `⚠ You ordered crew to sell but they can't execute orders reliably yet. Sell the product YOURSELF at your discovered spots — you'll make more money.`
        : `⚠ You ordered crew to sell but you have NO INVENTORY. Your crew can't sell what you don't have. Travel to a source city, buy product, then sell it yourself.`;
    } else if (action === 'deploy_companion' || action === 'recall_companion') {
      nudge = `⚠ You just ${action === 'deploy_companion' ? 'deployed' : 'recalled'} your companion. Focus on making money now — buy product and sell it.`;
    } else if (action === 'set_property_role') {
      nudge = `⚠ You just set a property role. That's done. Now focus on dealing — buy product from a connection, sell at your spots.`;
    } else if (action === 'explore' && (state.undiscoveredSpotCount ?? 0) === 0) {
      nudge = `⚠ You explored but all spots are already discovered in this city. Focus on buying and selling, or travel to a new city.`;
    }
    if (nudge) {
      lines.push(nudge);
      lines.push('');
    }
  }

  // Last action failure feedback — nudge LLM away from repeating the same mistake
  const lastFailure = (state as any)._lastFailure as { action: string; error: string; details?: any } | undefined;
  if (lastFailure) {
    const err = lastFailure.error;
    let warning = `${lastFailure.action} failed: ${err}`;
    if (err === 'insufficient_funds') {
      warning = `You tried to buy ${lastFailure.details?.quantity ?? '?'} units but CAN'T AFFORD it. You have $${player.cash_dirty.toFixed(0)} dirty cash. Buy fewer units or sell first.`;
    } else if (err.startsWith('below_min_order_')) {
      const min = err.replace('below_min_order_', '');
      warning = `You tried to buy ${lastFailure.details?.quantity ?? '?'} but minimum order is ${min}. Buy at least ${min}.`;
    } else if (err === 'no_inventory') {
      warning = `You tried to sell but have NO INVENTORY. Buy drugs first.`;
    } else if (err === 'heat_refused') {
      warning = `Supplier REFUSED you — heat too high. Lay low or travel first.`;
    } else if (err === 'wrong_city') {
      warning = `That connection is in a different city. Use connections in YOUR city.`;
    }
    lines.push(`⚠ LAST ACTION FAILED: ${warning}`);
    lines.push('');
  }

  // ═══════════════════════════════════════════════════════
  // === TIME AND PLACE ===
  // ═══════════════════════════════════════════════════════
  const cityLabel = player.city ? CITY_CONFIG[player.city as City]?.label ?? player.city : '?';
  const sourceCityNote = isSourceCity ? ' (source city — cheap buying)' : '';
  const demandCityNote = isHighDemand ? ' (high demand — premium selling)' : '';
  lines.push('=== TIME AND PLACE ===');
  lines.push(`${timeStr} — ${periodLabel}, ${weekend ? 'WEEKEND' : 'Weekday'}`);
  lines.push(`${timeContext}`);
  // Location detail — specific place, not just city
  const currentLocType = (player as any).current_location_type ?? 'street';
  const currentLocId = (player as any).current_location_id ?? null;
  let placeLabel = cityLabel;
  if (currentLocType === 'venue' && currentLocId) {
    try {
      const venueRows = await import('../../db/sqlite.js').then(m => m.query<any>(`SELECT name, venue_subtype FROM venues WHERE id = ?`, [currentLocId]));
      if (venueRows?.[0]) placeLabel = `${venueRows[0].name} (${venueRows[0].venue_subtype ?? 'venue'}) in ${cityLabel}`;
    } catch {}
  } else if (currentLocType === 'spot' && currentLocId) {
    const currentSpot = spots?.find((s: any) => s.id === currentLocId);
    if (currentSpot) placeLabel = `${currentSpot.name} in ${cityLabel}`;
  } else if (currentLocType === 'home') {
    placeLabel = `Home in ${cityLabel}`;
  } else if (currentLocType === 'traveling') {
    placeLabel = `Traveling`;
  } else {
    placeLabel = `On the street in ${cityLabel}`;
  }
  lines.push(`Location: ${placeLabel}${sourceCityNote}${demandCityNote}`);
  lines.push(`Status: ${player.status}`);

  // ═══════════════════════════════════════════════════════
  // === IMMEDIATE NEEDS === (companion care, hunger — before everything else)
  // ═══════════════════════════════════════════════════════
  const immediateNeeds: string[] = [];

  if (state.companionState) {
    const cs = state.companionState;
    const compPlayer = cs as any;
    const compHousing = compPlayer.housing_source ?? compPlayer.lifestyle ?? 'unknown';
    const compCash = cs.cash ?? 0;
    const compHunger = compPlayer.hunger ?? 0;
    const isCompHere = cs.city === player.city;

    if (compHousing === 'homeless' || compHousing === 'with_boss') {
      if (compHousing === 'homeless') {
        immediateNeeds.push(`YOUR COMPANION ${cs.name} IS HOMELESS — give them cash so they can find a place, or let them stay with you`);
      }
    }
    if (compCash <= 0) {
      immediateNeeds.push(`YOUR COMPANION ${cs.name} IS BROKE ($0) — they can't eat or survive without your help`);
    } else if (compCash < 100) {
      immediateNeeds.push(`Your companion ${cs.name} has almost no money ($${Math.round(compCash)}) — they need cash soon`);
    }
    if (compHunger >= 70) {
      immediateNeeds.push(`YOUR COMPANION ${cs.name} IS STARVING (hunger ${compHunger}/100) — give them money to eat NOW`);
    } else if (compHunger >= 40) {
      immediateNeeds.push(`Your companion ${cs.name} is getting hungry (hunger ${compHunger}/100)`);
    }
    if (isCompHere) {
      immediateNeeds.push(`${cs.name} is HERE with you right now`);
    }
  }

  // Player's own hunger
  const playerHunger = (player as any).hunger ?? 0;
  if (playerHunger >= 70) {
    immediateNeeds.push(`YOU are starving (hunger ${playerHunger}/100) — eat something`);
  }

  if (immediateNeeds.length > 0) {
    lines.push('');
    lines.push('=== IMMEDIATE NEEDS ===');
    for (const need of immediateNeeds) {
      lines.push(need);
    }
  }

  // ═══════════════════════════════════════════════════════
  // === WHO'S HERE === (visible players + agents at current location)
  // ═══════════════════════════════════════════════════════
  try {
    const visiblePlayers = await getVisiblePlayers(player.id);
    const visibleAgents = await getVisibleAgents(player.id);

    const hereLines: string[] = [];
    if (visiblePlayers.length > 0) {
      for (const vp of visiblePlayers.slice(0, 5)) {
        hereLines.push(`${(vp as any).is_companion ? '[YOUR COMPANION] ' : ''}${vp.name}`);
      }
    }
    if (visibleAgents.length > 0) {
      for (const va of visibleAgents.slice(0, 5)) {
        if (va.is_known && va.name) {
          hereLines.push(`${va.name} (${va.agent_type.replace(/_/g, ' ')}${va.role ? ', ' + va.role : ''}) — you know them`);
        } else if (va.description) {
          hereLines.push(`${va.description} (${va.agent_type.replace(/_/g, ' ')}) — unknown, could approach`);
        }
      }
    }

    if (hereLines.length > 0) {
      lines.push('');
      lines.push(`=== WHO'S HERE (at ${currentLocType === 'street' ? 'your location' : placeLabel}) ===`);
      for (const hl of hereLines) {
        lines.push(`  ${hl}`);
      }
    }
  } catch { /* co-location not available */ }

  // ═══════════════════════════════════════════════════════
  // === WHAT'S BEING SAID (overheard place chat) ===
  // ═══════════════════════════════════════════════════════
  try {
    const placeChat = await getRecentPlaceChat(
      player.city ?? '',
      currentLocType,
      (player as any).current_location_id ?? null,
      5, // last 5 minutes
      8, // max 8 messages
    );
    if (placeChat.length > 0) {
      lines.push('');
      lines.push(`=== WHAT'S BEING SAID (overheard at ${currentLocType === 'street' ? 'your location' : placeLabel}) ===`);
      for (const msg of placeChat.reverse()) { // oldest first
        const tagHint = msg.context_tag === 'org_threat' ? ' [THREAT]'
          : msg.context_tag === 'org_approach' ? ' [ORG]'
          : '';
        lines.push(`  ${msg.sender_name}: "${msg.content}"${tagHint}`);
      }
    }
  } catch { /* place chat not available */ }

  // ═══════════════════════════════════════════════════════
  // === DANGERS AND WARNINGS ===
  // ═══════════════════════════════════════════════════════
  if (dangers.length > 0) {
    lines.push('');
    lines.push('=== DANGERS AND WARNINGS ===');
    for (const d of dangers) {
      lines.push(d);
    }
  }

  // Heat decay forecast
  if (cityHeat > 10) {
    const decayRate = cityHeat >= 80 ? 0.3 : cityHeat >= 50 ? 0.5 : 0.8;
    const ticksTo30 = cityHeat > 30 ? Math.ceil((cityHeat - 30) / decayRate) : 0;
    const ticksTo50 = cityHeat > 50 ? Math.ceil((cityHeat - 50) / decayRate) : 0;
    if (cityHeat >= 75) {
      lines.push(`Heat forecast: approximately ${ticksTo50} ticks to drop below 50 (suppliers resume dealing), ${ticksTo30} ticks to safe zone below 30`);
    } else if (cityHeat >= 50) {
      lines.push(`Heat forecast: approximately ${ticksTo30} ticks to reach safe zone below 30. Lay low or travel to speed up decay.`);
    }
  }

  // Addiction interpretation
  if (addiction > 0) {
    let addictionLabel = '';
    if (addiction >= 91) addictionLabel = 'DESTROYING — death roll active every tick, suppliers may refuse to deal with you';
    else if (addiction >= 76) addictionLabel = 'DEPENDENT — withdrawal hits hard, 40% profit penalty, suppliers getting wary';
    else if (addiction >= 51) addictionLabel = 'PROBLEM — losing time to binges, 25% profit penalty';
    else if (addiction >= 26) addictionLabel = 'HABIT — 10% profit penalty, dependency growing';
    else addictionLabel = 'BUZZ — mild, manageable for now';
    lines.push(`Addiction level ${addiction}/100: ${addictionLabel}`);
  }

  // Supply chain warnings
  if (state.supplyWarnings?.length > 0) {
    lines.push(`Supply problems: ${state.supplyWarnings.join('. ')}`);
  }

  // Connection risks
  if (state.connectionRisks?.length > 0) {
    const risks = state.connectionRisks;
    if (risks.length > 0) {
      const riskStr = risks.map((r: any) => `${r.drug} ${describeTier(r.tier)}: ${r.risk === 'unreliable' ? 'unreliable (below 50% reliability)' : r.risk === 'out_of_stock' ? 'OUT OF STOCK — cannot buy' : r.risk}`).join('; ');
      lines.push(`Connections at risk: ${riskStr}`);
    }
  }

  // Crew grievances
  if (state.pendingGrievances > 0) {
    lines.push(`Crew warning: ${state.pendingGrievances} pending grievance${state.pendingGrievances > 1 ? 's' : ''} — address them or risk losing crew members`);
  }

  // Crew skill decay
  if (state.skillDecayWarnings?.length > 0) {
    lines.push(`Crew skill decay: ${state.skillDecayWarnings.join('. ')}`);
  }

  // ═══════════════════════════════════════════════════════
  // === SITUATION AWARENESS === (nudge system)
  // Fact-based self-awareness, relationship advisory, plan state
  // ═══════════════════════════════════════════════════════
  const isCompanionEntity = !!(state.aiState?.bossPlayerId || player.boss_player_id || (player as any).player_role === 'companion');
  const entityType = isCompanionEntity ? 'companion' as const : 'player' as const;

  const selfNudge = buildSelfNudge(state, persona, entityType);
  if (selfNudge) {
    lines.push('');
    lines.push('=== SITUATION AWARENESS ===');
    lines.push(selfNudge);
  }

  // Relationship nudge — different for boss vs companion
  if (isCompanionEntity) {
    // Companion sees boss's plan
    const bossNudge = buildBossToCompanionNudge(state.bossAiState ?? {});
    if (bossNudge) {
      lines.push('');
      lines.push("=== BOSS'S PLAN ===");
      lines.push(bossNudge);
    }
  } else if (state.companionState) {
    // Boss sees companion advisory
    const relationshipNudge = buildCompanionToBossNudge(state, state.companionState);
    if (relationshipNudge) {
      lines.push('');
      lines.push('=== YOUR COMPANION SAYS ===');
      lines.push(relationshipNudge);
    }
  }

  // === YOUR PLAN === (persistent plan state + progress)
  const planningNudge = buildPlanningNudge(state.aiState ?? {}, state);
  if (planningNudge) {
    lines.push('');
    lines.push('=== YOUR PLAN ===');
    lines.push(planningNudge);
  }

  // ═══════════════════════════════════════════════════════
  // === YOUR STANDING ===
  // ═══════════════════════════════════════════════════════
  lines.push('');
  lines.push('=== YOUR STANDING ===');
  lines.push(`Leaderboard rank: #${state.leaderboardRank} of ${state.leaderboardTotal} players`);
  lines.push(`Current ring: ${currentRingLabel}`);
  lines.push(`${nextRingStr}`);
  lines.push(`Street reputation: ${streetRep}`);
  lines.push(`Convictions: ${player.total_convictions ?? 0}${player.status === 'probation' ? ' — ON PROBATION (extra heat on any crime)' : ''}`);
  lines.push(`Heat in ${cityLabel}: ${cityHeat.toFixed(0)}/100 (${describeHeat(cityHeat)})`);
  if (lbStr) lines.push(`Nearby on leaderboard: ${lbStr}`);

  // Antagonism level
  if (state.antagonismTier) {
    const tierLabels: Record<string, string> = {
      'minor': 'Below the radar — rivals ignore you',
      'notable': 'Rivals are watching — occasional interference expected',
      'major': 'Expect aggressive rivals and territory disputes',
      'dominant': 'TOP TARGET — rivals, cops, and everyone is gunning for you',
    };
    lines.push(`Dominance level: ${state.antagonismTier} — ${tierLabels[state.antagonismTier] ?? 'unknown'}`);
  }

  // ═══════════════════════════════════════════════════════
  // === FINANCES ===
  // ═══════════════════════════════════════════════════════
  lines.push('');
  lines.push('=== FINANCES ===');
  lines.push(`Total cash: $${totalCash.toFixed(0)}`);
  lines.push(`  Dirty cash: $${player.cash_dirty.toFixed(0)} (from drug sales — attracts robbery, doesn't count for leaderboard)`);
  lines.push(`  Clean cash: $${player.cash_clean.toFixed(0)} (laundered — safe from robbery, usable everywhere)`);
  lines.push(`Inventory: ${invDetail.length > 0 ? invDetail.join('; ') : invStr}`);
  if (sourceInvStr) {
    lines.push(`SOURCE COUNTRY STASH: ${sourceInvStr} — STUCK overseas, must smuggle_return to bring back before you can sell!`);
  }

  // Assets & Leaderboard
  const ringProgress = state.nextRingThreshold
    ? ` (need $${(state.nextRingThreshold - state.totalAssetValue).toLocaleString()} more to reach ${state.nextRing} ring)`
    : '';
  lines.push(`Visible asset value: $${state.visibleAssetValue?.toLocaleString() ?? '0'} (this is your leaderboard score)`);
  lines.push(`Total asset value: $${state.totalAssetValue?.toLocaleString() ?? '0'}${ringProgress}`);
  if (state.ownedAssets?.length > 0) {
    lines.push(`Owned assets: ${assetStr}`);
  }

  // Debts
  if (debtsOwed.length > 0 || debtsOwedTo.length > 0) {
    if (debtsOwedTo.length > 0) {
      const total = debtsOwedTo.reduce((s: number, d: any) => s + (d.remaining_amount ?? 0), 0);
      const names = debtsOwedTo.map((d: any) => d.debtor_name ?? '?').join(', ');
      lines.push(`Owed to you: $${total} by ${names}`);
    }
    if (debtsOwed.length > 0) {
      const total = debtsOwed.reduce((s: number, d: any) => s + (d.remaining_amount ?? 0), 0);
      const names = debtsOwed.map((d: any) => d.creditor_name ?? '?').join(', ');
      lines.push(`You owe: $${total} to ${names}`);
    }
  }

  // ═══════════════════════════════════════════════════════
  // === YOUR CONNECTIONS (suppliers) ===
  // ═══════════════════════════════════════════════════════
  lines.push('');
  lines.push('=== YOUR CONNECTIONS (suppliers) ===');
  if (localConns.length > 0) {
    const connDetails = localConns.slice(0, limits.maxLocalConnections).map((c: any) => {
      const drug = DRUGS[c.drug_type as Drug];
      const rawPrice = drug?.buy_price?.[c.tier] ?? drug?.buy_price?.[1] ?? 0;
      const price = Math.round(getCityAdjustedBuyPrice(player.city!, c.drug_type, rawPrice) * 100) / 100;
      const reliability = c.reliability ?? 100;
      const sellPrices = CITY_SELL_PRICES[player.city as City]?.[c.drug_type as Drug];
      const sellMid = sellPrices ? Math.round((sellPrices[0] + sellPrices[1]) / 2) : 0;
      const profitStr = sellMid > price ? `, profit $${(sellMid - price).toFixed(0)} per unit` : '';
      const historyStr = limits.showConnectionHistory && c.total_buys ? ` — ${c.total_buys} deals done, $${c.total_spent?.toLocaleString() ?? '0'} total spent` : '';
      return `  ${c.drug_type}: ${describeTier(c.tier)}, $${price.toFixed(0)} per unit, ${reliability.toFixed(0)}% ${describeReliability(reliability)}${profitStr}${historyStr}`;
    });
    lines.push(`${localConns.length} connection${localConns.length > 1 ? 's' : ''} in ${cityLabel}:`);
    lines.push(...connDetails);
  } else {
    lines.push(`NO connections in ${cityLabel} — you need to find a supplier! Explore or approach nearby dealers.`);
  }
  if (otherCityConns.length > 0) {
    lines.push(`Connections in other cities: ${otherCityConns.join('; ')}`);
  }
  if (burnedConns > 0) {
    lines.push(`${burnedConns} burned connection${burnedConns > 1 ? 's' : ''} — these suppliers refuse to deal with you. Find new ones.`);
  }

  // ═══════════════════════════════════════════════════════
  // === YOUR CREW ===
  // ═══════════════════════════════════════════════════════
  lines.push('');
  lines.push('=== YOUR CREW ===');
  if (crew.length > 0) {
    lines.push(`${crew.length} crew member${crew.length > 1 ? 's' : ''}, ${crewIdle} idle. ${hasMuscle && hasLookout ? 'Well-protected (muscle + lookout).' : hasMuscle ? 'Has muscle (reduces robbery 50%) but no lookout.' : hasLookout ? 'Has lookout (can prevent robbery) but no muscle.' : 'No protection roles assigned — vulnerable to robbery.'}`);
    const crewDetails = crew.slice(0, limits.maxCrewMembers).map((c: any) => {
      const name = c.street_name ?? c.agent_name ?? '?';
      const role = c.assigned_role ?? 'idle';
      const loyalty = c.loyalty ?? 0;
      const skill = c.skill_level ?? 0;
      const skillStr = limits.showCrewTrends && skill > 0 ? `, skill ${skill}/100` : '';
      return `  ${name}: ${role}, loyalty ${loyalty}/100 (${describeLoyalty(loyalty)})${skillStr}`;
    });
    lines.push(...crewDetails);
  } else {
    lines.push('NO crew — you have no protection from robbery. Hire muscle and lookout when you can afford it.');
  }

  // ═══════════════════════════════════════════════════════
  // === SELLING SPOTS ===
  // ═══════════════════════════════════════════════════════
  lines.push('');
  lines.push('=== SELLING SPOTS ===');
  if (spots.length > 0) {
    lines.push(`${spots.length} of ${state.totalSpotCount} spots discovered.${state.undiscoveredSpotCount > 0 ? ` ${state.undiscoveredSpotCount} more hidden — explore to find them.` : ''}`);
    // Show actual $/unit for the player's drug at each spot
    const playerDrugPrices = CITY_SELL_PRICES[player.city as City]?.[persona.drug as Drug];
    const spotDetails = spots.slice(0, limits.maxSpots).map((s: any) => {
      const copStr = describeCopPresence(s.cop_presence ?? 0);
      let priceStr = '';
      if (playerDrugPrices) {
        const basePrice = (playerDrugPrices[0] + playerDrugPrices[1]) / 2;
        const spotPrice = Math.round(basePrice * (s.demand_multiplier ?? 1));
        priceStr = `, ~$${spotPrice} per ${persona.drug}`;
      }
      return `  ${s.name}: ${s.demand_multiplier?.toFixed(1) ?? '?'}x demand${priceStr}, ${copStr}`;
    });
    lines.push(...spotDetails);

    // Show what their inventory is worth HERE
    const playerInvQty = inventory.filter((i: any) => i.drug_type === persona.drug).reduce((s: number, i: any) => s + i.quantity, 0);
    if (playerInvQty > 0 && playerDrugPrices) {
      const avgSpotPrice = Math.round((playerDrugPrices[0] + playerDrugPrices[1]) / 2);
      const invValue = playerInvQty * avgSpotPrice;
      lines.push(`→ Your ${playerInvQty} ${persona.drug} is worth ~$${invValue.toLocaleString()} if sold here in ${cityLabel}`);
    }
  } else {
    lines.push(`0 of ${state.totalSpotCount} spots discovered — you need to explore to find selling locations!`);
  }

  // === CROSS-CITY PRICE COMPARISON (for player's drug) ===
  if (totalInventory > 0) {
    const playerDrug = persona.drug as Drug;
    const priceComps: Array<{ city: string; avg: number }> = [];
    for (const c of CITIES) {
      const range = CITY_SELL_PRICES[c as City]?.[playerDrug];
      if (range) priceComps.push({ city: c, avg: Math.round((range[0] + range[1]) / 2) });
    }
    priceComps.sort((a, b) => b.avg - a.avg);
    const top3 = priceComps.slice(0, 3);
    const currentCityPrice = priceComps.find(p => p.city === player.city);
    if (top3.length > 0) {
      lines.push(`Best cities to sell ${playerDrug}: ${top3.map(p => `${p.city} $${p.avg}${p.city === player.city ? ' (HERE)' : ''}`).join(', ')}`);
      if (currentCityPrice && !top3.find(p => p.city === player.city)) {
        lines.push(`  ${cityLabel} pays only $${currentCityPrice.avg} — consider traveling to a higher-paying city`);
      }
    }
  }

  // ═══════════════════════════════════════════════════════
  // === MARKET CONDITIONS ===
  // ═══════════════════════════════════════════════════════
  lines.push('');
  lines.push('=== MARKET CONDITIONS ===');
  const fullMarketLines: string[] = [];
  if (marketStates?.length > 0) {
    const localMarket = marketStates.filter((m: any) => m.city === player.city);
    for (const m of localMarket) {
      const sat = m.saturation;
      const label = sat > 0.8 ? 'FLOODED — too much supply, prices crashed' : sat > 0.5 ? 'saturated — supply is high' : sat > 0.3 ? 'balanced market' : 'HIGH DEMAND — buyers paying premium';
      const sellPrices = CITY_SELL_PRICES[player.city as City]?.[m.drug_type as Drug];
      const priceStr = sellPrices ? `, sells for $${sellPrices[0]}-$${sellPrices[1]} per unit` : '';
      fullMarketLines.push(`  ${m.drug_type}: ${label} (${(sat * 100).toFixed(0)}% saturation)${priceStr}`);
    }
  }
  if (fullMarketLines.length > 0) {
    lines.push(`Local market in ${cityLabel}:`);
    lines.push(...fullMarketLines);
    if (priceMod !== 1.0) {
      lines.push(`Time-of-day price modifier: ${priceMod > 1 ? '+' : ''}${((priceMod - 1) * 100).toFixed(0)}% (${periodLabel})`);
    }
  }
  if (bestSellCity) lines.push(bestSellCity);

  // City events
  if (state.activeCityEvents?.length > 0) {
    for (const evt of state.activeCityEvents) {
      const mods: string[] = [];
      if (evt.heat_modifier) mods.push(`heat ${evt.heat_modifier > 0 ? '+' : ''}${(evt.heat_modifier * 100).toFixed(0)}%`);
      if (evt.demand_modifier) mods.push(`demand ${evt.demand_modifier > 0 ? '+' : ''}${(evt.demand_modifier * 100).toFixed(0)}%`);
      lines.push(`Active city event: "${evt.name}" — ${mods.join(', ')}${evt.hours_left ? `, ${evt.hours_left} hours remaining` : ''}`);
    }
  }

  // City heat map
  if (cityHeatStr) lines.push(`Heat across all cities: ${cityHeatStr}`);

  // ═══════════════════════════════════════════════════════
  // === BODY AND LIFESTYLE ===
  // ═══════════════════════════════════════════════════════
  lines.push('');
  lines.push('=== BODY AND LIFESTYLE ===');
  // Mode + cooldown awareness (prevents wasted toggle_mode actions)
  const modeChangedAt = (player as any).mode_changed_at ? new Date((player as any).mode_changed_at).getTime() : 0;
  const modeCooldownMs = 12 * 3600_000; // MODE_TOGGLE.cooldown_ms
  const modeCooldownRemaining = modeChangedAt ? Math.max(0, modeCooldownMs - (Date.now() - modeChangedAt)) : 0;
  const modeCooldownStr = modeCooldownRemaining > 0
    ? ` (COOLDOWN: ${Math.ceil(modeCooldownRemaining / 3600_000)}h remaining — cannot switch yet)`
    : ' (can switch now)';
  lines.push(`Mode: ${playerMode.toUpperCase()}${modeCooldownStr}`);
  if (playerMode === 'party') {
    lines.push(`  Party mode bonuses: 2x connection discovery, 2x crew recruitment, +10% venue revenue`);
    lines.push(`  Party mode risks: +50% robbery chance, +25% cop visibility, addiction grows +0.5 per tick`);
  } else {
    lines.push(`  Business mode bonuses: +10% buy discount, +15% crew efficiency, -25% robbery chance`);
    lines.push(`  Business mode costs: fewer connection opportunities, addiction decays slowly`);
  }
  lines.push(`Hunger: ${hunger.toFixed(0)}/100${hunger >= 80 ? ' — STARVING, death at 100!' : hunger >= 50 ? ' — getting hungry, eat soon' : ''}`);
  if (addiction > 0) lines.push(`Addiction: ${addiction}/100${addiction >= 50 ? ' — see DANGERS above' : ''}`);

  // Housing
  const degradeNote = missedRent >= 2 ? ` — DEGRADING (${missedRent} weeks unpaid, safety dropping). Pay rent or downgrade!` : missedRent === 1 ? ` — rent overdue, place getting sketchy` : '';
  lines.push(`Housing: ${lifestyle} (${housing})${degradeNote}`);

  // Skills
  if (skillPairs.length > 0) {
    lines.push(`Skills: ${skillPairs.join(', ')}`);
  }

  // Production gates
  if (state.productionGates && player.status === 'active') {
    const gates = state.productionGates;
    const canProduce = gates.filter((g: any) => g.canProduce);
    const cantProduce = gates.filter((g: any) => !g.canProduce);
    if (canProduce.length > 0) {
      lines.push(`Can produce: ${canProduce.map((g: any) => `${g.drug} (${g.skill} ${g.skillLevel}/100)`).join(', ')}`);
    }
    if (cantProduce.length > 0 && isFrontier) {
      lines.push(`Cannot produce: ${cantProduce.map((g: any) => `${g.drug} (need ${g.skill} at ${g.required}, you have ${g.skillLevel})`).join(', ')}`);
    }
  }

  // ═══════════════════════════════════════════════════════
  // === PROPERTIES === (conditional)
  // ═══════════════════════════════════════════════════════
  if (state.ownedAssets?.length > 0) {
    const properties = state.ownedAssets.filter((a: any) => a.category === 'real_estate');
    if (properties.length > 0) {
      lines.push('');
      lines.push('=== PROPERTIES ===');
      for (const p of properties) {
        const role = (p as any).operational_role;
        const roleLabel = role === 'stash_house' ? ' — stash house (30% less asset seizure on arrest)' :
                         role === 'safe_house' ? ' — safe house (heat decays 2x faster)' : ' — no role assigned';
        lines.push(`  ${p.name}${roleLabel}`);
      }
    }
  }

  // ═══════════════════════════════════════════════════════
  // === TERRITORY AND DOMINANCE === (conditional)
  // ═══════════════════════════════════════════════════════
  if (state.territoryShare) {
    const ts = state.territoryShare;
    const bonusStr = ts.priceBonus > 0 ? `. Price bonus: +${(ts.priceBonus * 100).toFixed(0)}% from market dominance.` : '';
    lines.push('');
    lines.push('=== TERRITORY AND DOMINANCE ===');
    lines.push(`${ts.drug} market share in ${cityLabel}: ${(ts.share * 100).toFixed(0)}%${bonusStr}`);
  }

  // ═══════════════════════════════════════════════════════
  // === STREET INTELLIGENCE === (conditional)
  // ═══════════════════════════════════════════════════════
  if (state.activeIntel?.length > 0) {
    lines.push('');
    lines.push('=== STREET INTELLIGENCE (The Ear) ===');
    // Dedup intel by title+detail — identical entries pile up from per-tick generation
    const seenIntel = new Set<string>();
    const dedupedIntel: any[] = [];
    for (const i of state.activeIntel) {
      const key = `${i.title ?? ''}|${i.detail ?? ''}`;
      if (!seenIntel.has(key)) {
        seenIntel.add(key);
        dedupedIntel.push(i);
      }
    }

    // Sort by urgency: threats first, opportunities last
    const urgencyOrder: Record<string, number> = {
      cop_activity: 0, people_movement: 1, drug_market: 2,
      asset_opportunity: 3, property_listing: 4, event_intel: 5,
    };
    dedupedIntel.sort((a: any, b: any) =>
      (urgencyOrder[a.intel_category ?? 'event_intel'] ?? 9) -
      (urgencyOrder[b.intel_category ?? 'event_intel'] ?? 9)
    );

    const playerRep = state.player?.street_reputation ?? 0;
    const intelPieces = dedupedIntel.slice(0, limits.maxIntel).map((i: any) => {
      // accuracy: normalize to 0-100, then verbal confidence label
      const rawAcc = i.accuracy ?? 0;
      const accPct = rawAcc > 1 ? rawAcc : rawAcc * 100;
      const accLabel = accPct >= 75 ? ' (very likely)' : accPct >= 50 ? ' (possible)' : accPct > 0 ? ' (rumor)' : '';
      const cat = i.intel_category ?? i.intel_type ?? 'tip';
      const detail = i.detail ? `: ${i.detail.slice(0, 120)}` : '';
      // Rep-gated action hints — low-rep players get raw facts, high-rep get advice
      const hint = playerRep >= 25 ? getActionHint(cat, i.detail ?? '') : '';
      return `  [${cat}] ${i.title ?? 'tip'}${detail}${accLabel}${hint}`;
    });
    lines.push(...intelPieces);
  }

  // ═══════════════════════════════════════════════════════
  // === RELATIONSHIPS AND SOCIAL === (conditional)
  // ═══════════════════════════════════════════════════════
  const hasRelationships = approachStr || helpStr || state.relationshipContext || state.girlfriend ||
    state.socialRecommendations?.length > 0;
  if (hasRelationships) {
    lines.push('');
    lines.push('=== RELATIONSHIPS AND SOCIAL ===');

    if (approachStr) lines.push(`Nearby dealers you can talk to: ${approachStr}`);
    if (helpStr) lines.push(`Allies you can call for help: ${helpStr}`);

    if (state.girlfriend) {
      const gf = state.girlfriend;
      const gfDiscretion = gf.discretion ?? 50;
      const heatPerTick = ((100 - gfDiscretion) * 0.001).toFixed(3);
      lines.push(`Girlfriend: ${gf.name} (${gf.archetype}), loyalty ${gf.loyalty}/100, authority: ${gf.authority_label ?? '?'}`);
      if (gf.benefits) {
        const topBenefits = Object.entries(gf.benefits)
          .filter(([, v]) => typeof v === 'number' && (v as number) > 0)
          .slice(0, 3)
          .map(([k, v]) => `${k}: +${typeof v === 'number' ? (v < 1 ? (v as number * 100).toFixed(0) + '%' : v) : v}`)
          .join(', ');
        if (topBenefits) lines.push(`  Active benefits: ${topBenefits}`);
      }
      lines.push(`  Heat impact: +${heatPerTick}/tick from low discretion — she draws attention to you`);
    } else if (player.street_reputation >= 15) {
      // Check for girlfriend sighting intel
      const gfSighting = (state.activeIntel ?? []).find((i: any) => i.intel_type === 'girlfriend_sighting');
      const hasGfConnection = state.girlfriendConnections?.length > 0;

      if (hasGfConnection) {
        const gfConn = state.girlfriendConnections[0];
        lines.push(`You've met ${gfConn.name}. She's interested. Pursue her to lock it down.`);
      } else if (gfSighting) {
        const sData = typeof gfSighting.data === 'string' ? JSON.parse(gfSighting.data) : (gfSighting.data ?? {});
        lines.push(`You're single. You've heard about ${gfSighting.title ?? 'someone'} at ${sData.venue ?? 'a spot'}. She brings: ${sData.benefits_summary ?? 'help'}. Costs $${sData.maintenance ?? '?'}/wk. Go there to meet her.`);
      }
      // No mention for players with no intel — she's not on his radar yet
    }

    if (state.relationshipContext) {
      const relLines = state.relationshipContext.split('\n').filter((l: string) => l.trim()).slice(0, limits.maxRelationships);
      if (relLines.length > 0) {
        lines.push(...relLines);
      }
    }

    if (state.socialRecommendations?.length > 0) {
      lines.push(`Social advice: ${state.socialRecommendations.slice(0, limits.maxSocialRecs).join('. ')}`);
    }
  }

  // ═══════════════════════════════════════════════════════
  // === PHONE MESSAGES === (classified unread messages)
  // ═══════════════════════════════════════════════════════
  if (state.pendingMessages || state.aiState?.pendingMessages) {
    const msgs = state.pendingMessages ?? state.aiState?.pendingMessages;
    if (msgs) {
      const { formatMessagesForPrompt } = await import('../../handlers/message-processing-tick.js');
      const msgLines = formatMessagesForPrompt(msgs);
      if (msgLines.length > 0) {
        lines.push('');
        lines.push('=== PHONE MESSAGES ===');
        lines.push(...msgLines);
      }
    }
  }

  // ═══════════════════════════════════════════════════════
  // === YOUR COMPANION === (conditional)
  // ═══════════════════════════════════════════════════════
  if (companionStr) {
    lines.push('');
    lines.push('=== YOUR COMPANION ===');
    lines.push(companionStr);
    if (state.companionState?.recentMessages?.length > 0) {
      const recentIn = state.companionState.recentMessages.filter((m: any) => m.direction === 'in');
      if (recentIn.length > 0) {
        lines.push(`Last message from ${state.companionState.name}: "${recentIn[0].content.slice(0, 80)}"`);
      }
    }
  }

  // ═══════════════════════════════════════════════════════
  // === YOUR NOTEBOOK === (observations + intents from strategic notebook)
  // ═══════════════════════════════════════════════════════
  if (notebookText) {
    lines.push('');
    lines.push('=== YOUR NOTEBOOK ===');
    lines.push(notebookText);
  }

  // ═══════════════════════════════════════════════════════
  // === FLASHBACK === (skipped when reflect step already handled memories)
  // ═══════════════════════════════════════════════════════
  if (!(state as any)._reflection) {
    try {
      // Build a rich situation query so semantic search surfaces the most relevant memories
      const flashbackParts: string[] = [`${persona.drug} dealer in ${player.city}`];

      // What am I doing right now?
      if (totalInventory > 0) flashbackParts.push(`carrying ${totalInventory} ${persona.drug}`);
      else flashbackParts.push('empty-handed, need to buy');
      if (cityHeat > 30) flashbackParts.push(`heat ${cityHeat}, police attention`);

      // Who's around?
      if (state.approachablePlayers?.length > 0) {
        const nearbyNames = state.approachablePlayers.slice(0, 3).map((p: any) => p.name);
        flashbackParts.push(`near ${nearbyNames.join(', ')}`);
      }

      // Connection context — who am I buying from?
      if (connections.length > 0) {
        const connNames = connections.slice(0, 2).map((c: any) => c.agent_name ?? c.source_player_name ?? 'unknown');
        flashbackParts.push(`connected to ${connNames.join(', ')}`);
      }

      // Companion
      if (state.companionState?.name) {
        flashbackParts.push(`with ${state.companionState.name}`);
      }

      // Crew tension
      const disgruntled = crew.filter((c: any) => (c.loyalty ?? 50) < 30);
      if (disgruntled.length > 0) flashbackParts.push('crew loyalty low');

      // Recent trouble
      if (state.recentRobberies?.count > 0) flashbackParts.push('recently robbed');

      const flashbackQuery = flashbackParts.join(', ');
      const flashbackBlock = await buildMemoryBlock(player.id, 'player', flashbackQuery, Math.min(5, limits.maxMemories));
      if (flashbackBlock && flashbackBlock !== 'No significant memories yet.') {
        lines.push('');
        lines.push('=== FLASHBACK ===');
        lines.push('Memories surfacing right now — things you remember about this situation:');
        lines.push(flashbackBlock);
      }
    } catch { /* memory system may not be available */ }
  }

  // Inner voice — self-identity + environmental awareness (unchanged)
  {
    const playerTraits = persona.traits ?? {};
    const playerAmbitions: Ambition[] = persona.rankedAmbitions ?? persona.ambitions ?? [];
    const currentSpotName = spots?.find((s: any) => s.id === player.current_spot_id)?.name;
    const currentVenueName = state.currentVenueName ?? state.venueName;
    const locationType = player.status === 'traveling' ? 'traveling'
      : player.location_type ?? (currentVenueName ? 'venue' : currentSpotName ? 'spot' : 'street');
    const primaryDrugSat = marketStates?.find(
      (m: any) => m.city === player.city && m.drug_type === persona.drug
    )?.saturation;

    const activeIntel = state.activeIntel ?? [];
    const hasPoliceIntel = activeIntel.some(
      (i: any) => (i.intel_category ?? i.intel_type ?? '').toLowerCase().includes('police')
        || (i.intel_category ?? i.intel_type ?? '').toLowerCase().includes('cop')
        || (i.intel_category ?? i.intel_type ?? '').toLowerCase().includes('law')
    );
    const hasRivalIntel = activeIntel.some(
      (i: any) => (i.intel_category ?? i.intel_type ?? '').toLowerCase().includes('rival')
        || (i.intel_category ?? i.intel_type ?? '').toLowerCase().includes('dealer')
        || (i.intel_category ?? i.intel_type ?? '').toLowerCase().includes('competition')
    );
    const hasSupplyIntel = activeIntel.some(
      (i: any) => (i.intel_category ?? i.intel_type ?? '').toLowerCase().includes('supply')
        || (i.intel_category ?? i.intel_type ?? '').toLowerCase().includes('market')
        || (i.intel_category ?? i.intel_type ?? '').toLowerCase().includes('source')
    );

    const innerVoice = buildInnerVoice(playerTraits, 'player', playerAmbitions, {
      timePeriod: period,
      locationType,
      locationName: currentVenueName ?? currentSpotName,
      isWeekend: weekend,
      cityHeat,
      copPresence: state.currentSpotCopPresence,
      drugSaturation: primaryDrugSat,
      cashOnPerson: player.cash_dirty,
      hasInventory: totalInventory > 0,
      addiction: player.addiction_level ?? 0,
      mode: player.mode,
      hasIntel: activeIntel.length > 0,
      intelCount: activeIntel.length,
      hasPoliceIntel,
      hasRivalIntel,
      hasSupplyIntel,
    });
    if (innerVoice.length > 0) {
      lines.push('');
      lines.push('INNER VOICE:');
      innerVoice.forEach(line => lines.push(`  "${line}"`));
    }
  }

  // ── Frontier-only: enriched context sections ──
  if (limits.showMarketComparison && marketStates?.length > 0) {
    const cities = [...new Set(marketStates.map((m: any) => m.city))];
    const comparisons: string[] = [];
    for (const c of cities) {
      if (c === player.city) continue;
      const cityMarket = marketStates.filter((m: any) => m.city === c);
      const drugSummaries = cityMarket.map((m: any) => {
        const sat = m.saturation;
        const label = sat > 0.8 ? 'FLOODED' : sat > 0.5 ? 'saturated' : sat > 0.3 ? 'balanced' : 'HIGH DEMAND';
        const sellP = CITY_SELL_PRICES[c as City]?.[m.drug_type as Drug];
        const priceStr = sellP ? ` $${sellP[0]}-$${sellP[1]}` : '';
        return `${m.drug_type}: ${label}${priceStr}`;
      });
      if (drugSummaries.length > 0) comparisons.push(`${c}: ${drugSummaries.join(', ')}`);
    }
    if (comparisons.length > 0) {
      lines.push(`Other city markets: ${comparisons.join(' | ')}`);
    }
  }

  if (limits.showTransactionLog && state.recentTransactions?.length > 0) {
    const txLines = state.recentTransactions.slice(0, limits.maxTransactionHistory).map((tx: any) => {
      const dir = tx.action === 'buy' ? 'bought' : 'sold';
      return `${dir} ${tx.quantity} ${tx.drug_type} for $${tx.amount?.toFixed(0) ?? '?'} in ${tx.city}`;
    });
    lines.push(`Recent deals: ${txLines.join('; ')}`);
  }

  // ═══════════════════════════════════════════════════════
  // === STRATEGIC GUIDANCE === (help LLM make smart tradeoffs)
  // ═══════════════════════════════════════════════════════
  {
    const guidance: string[] = [];
    const heat = player.heat ?? 0;
    const addiction = player.addiction_level ?? 0;
    const dirtyPct = totalCash > 0 ? player.cash_dirty / totalCash : 0;

    // CRISIS MODE — survival trumps profit
    if (heat >= 75) {
      guidance.push(`CRISIS: Heat ${Math.round(heat)}/100 — ARREST IMMINENT. DO NOT buy or sell. Only safe: lay_low, travel, bribe_cop.`);
    } else if (heat >= 50) {
      guidance.push(`WARNING: Heat ${Math.round(heat)} — cops building case. Consider: bribe ($${Math.round(heat * 200)}), travel to low-heat city, or lay_low.`);
    }
    if (addiction >= 76) {
      guidance.push(`CRISIS: Addiction ${Math.round(addiction)} — connections refusing, crew deserting. Get rehab ($5K) or lose everything.`);
    } else if (addiction >= 51) {
      guidance.push(`WARNING: Addiction ${Math.round(addiction)} — 25% profit penalty, inventory theft. Rehab costs $5K but saves your operation.`);
    }

    // STRATEGIC DIRECTION — what should I do to win?
    if (heat < 50 && guidance.length === 0) {
      if (totalInventory === 0 && totalCash >= 500) {
        guidance.push('PRIORITY: You have cash but no product. BUY drugs from a connection, then SELL at spots for profit.');
      } else if (totalInventory > 0 && totalCash < 1000) {
        guidance.push(`PRIORITY: You have ${totalInventory} units to sell. SELL NOW to build cash before you get robbed.`);
      } else if (dirtyPct > 0.7 && player.cash_dirty > 10000) {
        guidance.push(`PRIORITY: $${Math.round(player.cash_dirty)} dirty cash (${Math.round(dirtyPct * 100)}% of your money). Launder through venues or buy a venue to start laundering — dirty cash gets seized on arrest.`);
      } else if (totalCash > 50000 && (state.totalAssetValue ?? 0) < 10000) {
        guidance.push('PRIORITY: Sitting on serious cash. Consider buying a venue to launder money, or invest in ONE quality asset. Do NOT churn assets — you lose 30% every resale.');
      }
    }

    // DO NOT list — prevent obviously bad decisions
    const doNots: string[] = [];
    const isSourceCity = SOURCE_CITIES[persona.drug]?.includes(player.city ?? '') ?? false;
    const currentLoopAction = state.aiState?._loopAction;
    if (isSourceCity && totalInventory > 0) {
      doNots.push(`DON'T sell here (source city — terrible prices). Travel to sell.`);
    }
    if (state.undiscoveredSpotCount === 0 && currentLoopAction === 'explore') {
      doNots.push(`DON'T explore — all spots discovered. Focus on dealing.`);
    }
    if (heat >= 60 && totalInventory > 0) {
      doNots.push(`DON'T sell right now — heat ${Math.round(heat)} is too high, reduce it first.`);
    }
    if (doNots.length > 0) guidance.push(...doNots);

    if (guidance.length > 0) {
      lines.push('');
      lines.push('=== STRATEGIC GUIDANCE ===');
      for (const g of guidance) lines.push(g);
    }
  }

  // ═══════════════════════════════════════════════════════
  // === AVAILABLE ACTIONS ===
  // ═══════════════════════════════════════════════════════
  lines.push('');

  const actionCategories: Record<string, string[]> = {
    DEALING: ['buy', 'sell', 'produce', 'source_buy', 'smuggle_return', 'visit_lab', 'ship_drugs'],
    PROTECTION: ['lay_low', 'bribe_cop', 'hire_lawyer', 'toggle_mode', 'hire_crew', 'check_rehab'],
    EXPANSION: ['buy_asset', 'buy_venue', 'explore', 'delegate', 'order_subordinate', 'set_property_role', 'buy_passport', 'upgrade_lifestyle', 'girlfriend_pursue'],
    SOCIAL: ['approach', 'pay_companion', 'girlfriend_gift', 'girlfriend_mission', 'address_grievance', 'order_hit', 'transfer_cash', 'send_sms', 'accept_offer'],
    MOVEMENT: ['go_to_venue', 'go_home', 'explore'],
    SURVIVAL: ['eat', 'bail', 'sell_asset', 'move_into_property', 'use_drugs', 'call_for_help', 'snitch'],
    PRISON: ['prison_buy_commissary', 'prison_buy_protection', 'prison_make_connection'],
    OTHER: ['idle', 'cancel_delegation', 'manual_launder', 'wu_launder', 'scout_talent'],
  };

  const grouped = new Map<string, ActionOption[]>();
  for (const a of actions) {
    let cat = 'OTHER';
    for (const [category, types] of Object.entries(actionCategories)) {
      if (types.includes(a.action)) { cat = category; break; }
    }
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat)!.push(a);
  }

  lines.push('=== AVAILABLE ACTIONS (pick one) ===');
  for (const [cat, catActions] of grouped) {
    if (catActions.length === 0) continue;
    // Sort within category by priority descending so most urgent shows first
    catActions.sort((a, b) => b.priority - a.priority);
    lines.push(`  ${cat}:`);
    for (const a of catActions) {
      lines.push(`    ${a.action} — ${a.hint}`);
    }
  }

  // ═══════════════════════════════════════════════════════
  // === FOLLOW-UP PATHS === (branching plays for available actions)
  // ═══════════════════════════════════════════════════════
  // Show branches for every action that has meaningful follow-ups (not just top 2)
  const allBranches: BranchingPath[] = [];
  const branchSections: string[] = [];
  const seenActions = new Set<string>();
  for (const a of actions) {
    if (seenActions.has(a.action)) continue;
    seenActions.add(a.action);
    const branches = buildBranchingPaths(a.action, state, persona);
    if (branches.length > 0) {
      const branchText = formatBranchesForPrompt(a.action, branches);
      if (branchText) branchSections.push(branchText);
      allBranches.push(...branches);
    }
  }
  if (branchSections.length > 0) {
    lines.push('');
    // Limit to 3 action sections to avoid token bloat
    for (const section of branchSections.slice(0, 3)) {
      lines.push(section);
    }
  }
  // Store branches in state for parse step to use
  (state as any)._branchingPaths = allBranches;

  lines.push('');
  lines.push('Respond with JSON: {"action":"...","intent":"why you chose this","path":"A/B/C/D or omit"}');

  let userPrompt = lines.join('\n');

  // ── Token budget trimmer ─────────────────────────────────
  // Protects critical sections (STRATEGIC GUIDANCE, AVAILABLE ACTIONS, JSON instruction)
  // and trims from the MIDDLE of the prompt (inner voice, flashbacks, notebook)
  // which are flavor, not decision-critical.
  // 9B model at 2048 context — 1600 budget leaves 448 headroom for output + safety
  const TOKEN_BUDGET = 1600;
  const OUTPUT_RESERVE = 80;
  const PROMPT_BUDGET = TOKEN_BUDGET - OUTPUT_RESERVE;

  // Token estimate: ~1 token per 2.7 chars for Qwen tokenizer
  const estimateTokens = (text: string) => Math.ceil(text.length / 2.7);

  const totalEst = estimateTokens(systemPrompt) + estimateTokens(userPrompt);
  if (totalEst > PROMPT_BUDGET) {
    // Split prompt into protected (actions/guidance/JSON) and trimmable (context/flavor) zones
    const actionsIdx = userPrompt.indexOf('=== STRATEGIC GUIDANCE ===');
    const actionsIdx2 = actionsIdx === -1 ? userPrompt.indexOf('=== AVAILABLE ACTIONS') : actionsIdx;
    const splitPoint = actionsIdx2 !== -1 ? actionsIdx2 : userPrompt.length;

    let trimmable = userPrompt.slice(0, splitPoint);
    const protectedZone = userPrompt.slice(splitPoint);

    // Remove low-value sections first (inner voice, flashback, notebook details)
    const removableSections = ['=== INNER VOICE ===', '=== FLASHBACK ===', '=== YOUR NOTEBOOK ===', 'Your last moves:'];
    for (const sectionHeader of removableSections) {
      const sIdx = trimmable.indexOf(sectionHeader);
      if (sIdx === -1) continue;
      // Find next section boundary (=== or end of trimmable)
      const nextSection = trimmable.indexOf('\n===', sIdx + sectionHeader.length);
      const endIdx = nextSection !== -1 ? nextSection : trimmable.length;
      trimmable = trimmable.slice(0, sIdx) + trimmable.slice(endIdx);
      // Check if we're within budget now
      const est = estimateTokens(systemPrompt) + estimateTokens(trimmable + protectedZone);
      if (est <= PROMPT_BUDGET) break;
    }

    userPrompt = trimmable + protectedZone;

    // Fallback: stop-word stripping on trimmable zone only
    const stillOver = estimateTokens(systemPrompt) + estimateTokens(userPrompt) - PROMPT_BUDGET;
    if (stillOver > 0) {
      const STOP_WORDS = new Set([
        'the','a','an','is','are','was','were','be','been','being',
        'have','has','had','do','does','did','will','would','shall',
        'should','may','might','must','can','could','to','of','in',
        'for','on','with','at','by','from','as','into','through',
        'during','before','after','between','out','off','over','under',
        'again','further','then','once','that','this','these','those',
        'it','its','and','but','or','nor','not','so','very','just',
        'also','than','your','you','they','them','their','which','who',
        'here','there','when','where','how','what','if','about',
      ]);
      // Only strip from trimmable zone, leave protected zone intact
      const trimIdx = userPrompt.length - protectedZone.length;
      const trimPart = userPrompt.slice(0, trimIdx);
      const words = trimPart.split(/(\s+)/);
      const charsToRemove = stillOver * 3.2 * 2;
      let charsRemoved = 0;
      for (let i = words.length - 1; i >= 0 && charsRemoved < charsToRemove; i--) {
        const w = words[i];
        if (/^\s*$/.test(w)) continue;
        const lower = w.replace(/[^a-zA-Z]/g, '').toLowerCase();
        if (STOP_WORDS.has(lower) && lower.length > 0) {
          charsRemoved += words[i].length;
          words[i] = '';
        }
      }
      userPrompt = words.join('').replace(/  +/g, ' ').replace(/\n /g, '\n') + protectedZone;
    }

    // Final hard truncate — cut from middle, always keep actions + JSON at end
    const finalEst = estimateTokens(systemPrompt) + estimateTokens(userPrompt);
    if (finalEst > PROMPT_BUDGET) {
      const sysTokens = estimateTokens(systemPrompt);
      const protectedTokens = estimateTokens(protectedZone);
      const maxTrimmableChars = (PROMPT_BUDGET - sysTokens - protectedTokens) * 3.2;
      const currentTrimmable = userPrompt.slice(0, userPrompt.length - protectedZone.length);
      if (currentTrimmable.length > maxTrimmableChars) {
        userPrompt = currentTrimmable.slice(0, Math.floor(maxTrimmableChars)) + '\n' + protectedZone;
      }
    }
  }

  const actionNames = actions.map(a => a.action);

  return {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: actionNames },
        intent: { type: 'string' },
        path: { type: 'string', enum: ['A', 'B', 'C', 'D'] },
      },
      required: ['action'],
      additionalProperties: false,
    },
  };
}

// ══════════════════════════════════════════════════════════
//  PARAMS BUILDER — action-specific context for step 2
// ══════════════════════════════════════════════════════════

function buildParamsPrompt(action: string, state: any, persona: any, limits = getProprioceptionLimits()): {
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  schema: Record<string, any>;
  maxTokens: number;
} | null {
  const { player, inventory, connections, spots, crew } = state;
  const totalInventory = inventory.reduce((s: any, i: any) => s + i.quantity, 0);

  switch (action) {
    case 'buy': {
      // Show ALL local connections — agent connections need to be used for tier-up.
      // Order: agent connections with stock first, then companion, then others.
      const allLocal = connections.filter((c: any) =>
        c.city === player.city && c.status !== 'burned');
      if (allLocal.length === 0) return null;

      // Separate agent connections (have agent_id) from player connections (companion)
      const agentConns = allLocal.filter((c: any) => c.agent_id && !c.source_player_id);
      const playerConns = allLocal.filter((c: any) => c.source_player_id);

      // Sort: agent connections first (builds tier-up), then player/companion connections
      const sortedConns = [...agentConns, ...playerConns];

      const buyBudgetPct = state.aiState?.fallbackParams?.buyBudgetPct ?? 0.35;
      const budgetCash = Math.floor(player.cash_dirty * buyBudgetPct);
      const sliced = sortedConns.slice(0, limits.maxLocalConnections);
      const connDetails = sliced.map((c: any, i: number) => {
        const drug = DRUGS[c.drug_type as Drug];
        const basePrice = drug?.buy_price[c.tier] ?? drug?.buy_price[1] ?? 0;
        const price = getCityAdjustedBuyPrice(player.city!, c.drug_type, basePrice);
        const minOrd = drug?.min_order[c.tier] ?? drug?.min_order[1] ?? 1;
        const maxAfford = price > 0 ? Math.floor(budgetCash / price) : 0;
        const sourceTag = c.source_player_id ? ' (your companion)' : '';
        const trustPct = Math.round(c.reliability_score ?? 50);
        return `C${i + 1}: ${c.drug_type} — T${c.tier} supplier (trust ${trustPct}%)${sourceTag} — $${price.toFixed(0)}/unit — min order ${minOrd} — max affordable: ${maxAfford}`;
      });
      const shortIds = sliced.map((_: any, i: number) => `C${i + 1}`);
      (state as any)._idMap = (state as any)._idMap ?? {};
      sliced.forEach((c: any, i: number) => { (state as any)._idMap[`C${i + 1}`] = c.id; });

      return {
        messages: [
          { role: 'system', content: `Pick a connection and quantity to buy from. "connection_id" = C1/C2/etc. "quantity" = number of units. Budget rule: spend at most ${Math.round(buyBudgetPct * 100)}% of your dirty cash per buy. "tier" means supplier level (1=worst prices, 4=best). "min" = minimum order they accept. "max" = most you can afford within budget. Building relationships with direct suppliers (not your companion) unlocks better tiers and prices over time. Respond ONLY with JSON: {"connection_id":"<id>","quantity":<number>}` },
          { role: 'user', content: `Your dirty cash: $${player.cash_dirty.toFixed(0)} (spending budget: $${budgetCash.toLocaleString()})\n${connDetails.join('\n')}` },
        ],
        schema: {
          type: 'object',
          properties: {
            connection_id: { type: 'string', enum: shortIds },
            quantity: { type: 'integer' },
          },
          required: ['connection_id', 'quantity'],
          additionalProperties: false,
        },
        maxTokens: isOpenRouter() ? 250 : 50,
      };
    }

    case 'sell': {
      // Show ALL drugs the player holds, not just primary
      const drugHoldings = inventory.filter((i: any) => i.quantity > 0);
      const totalInvQty = drugHoldings.reduce((s: number, i: any) => s + i.quantity, 0);
      if (totalInvQty === 0 || spots.length === 0) return null;
      const heldDrugs = [...new Set(drugHoldings.map((i: any) => i.drug_type))] as string[];
      const holdingSummary = drugHoldings.map((i: any) => `${i.quantity} ${i.drug_type}`).join(', ');
      const slicedSpots = spots.slice(0, limits.maxSpots);
      const primaryDrug = heldDrugs.includes(persona.drug) ? persona.drug : heldDrugs[0];
      const spotDetails = slicedSpots.map((s: any, i: number) => {
        const perDrug = SPOT_TYPE_DEFAULTS[s.spot_type]?.drug_sell_limits?.[primaryDrug] ?? s.max_sell_per_visit;
        const sellPrices = CITY_SELL_PRICES[player.city as City]?.[primaryDrug as Drug];
        const midPrice = sellPrices ? ((sellPrices[0] + sellPrices[1]) / 2).toFixed(0) : '?';
        return `S${i + 1}: ${s.name} — ${s.demand_multiplier.toFixed(1)}x demand (${describeDemand(s.demand_multiplier)}) — max ${perDrug} units — ~$${midPrice} per unit — ${s.cop_presence}% cop presence (${describeCopPresence(s.cop_presence)})`;
      });
      const shortIds = slicedSpots.map((_: any, i: number) => `S${i + 1}`);
      (state as any)._idMap = (state as any)._idMap ?? {};
      slicedSpots.forEach((s: any, i: number) => { (state as any)._idMap[`S${i + 1}`] = s.id; });

      return {
        messages: [
          { role: 'system', content: `Pick a drug, spot, and quantity to sell. "spot_id" = S1/S2/etc. Higher demand means better prices. High cop presence means risk of getting caught. Respond ONLY with JSON: {"drug_type":"<drug>","spot_id":"<id>","quantity":<number>}` },
          { role: 'user', content: `Your inventory: ${holdingSummary}\n${spotDetails.join('\n')}` },
        ],
        schema: {
          type: 'object',
          properties: {
            drug_type: { type: 'string', enum: heldDrugs },
            spot_id: { type: 'string', enum: shortIds },
            quantity: { type: 'integer' },
          },
          required: ['drug_type', 'spot_id', 'quantity'],
          additionalProperties: false,
        },
        maxTokens: isOpenRouter() ? 250 : 30,
      };
    }

    case 'travel': {
      const otherCities = CITIES.filter((c: string) => c !== player.city);
      const cityHeat = state.currentCityHeat ?? player.heat;
      const cityInfo = otherCities.map((c: string) => {
        const heat = state.cityHeats?.find((h: any) => h.city === c)?.heat ?? 0;
        const sellPrices = CITY_SELL_PRICES[c as City]?.[persona.drug as Drug];
        const midPrice = sellPrices ? `, ${persona.drug} sells at ~$${((sellPrices[0] + sellPrices[1]) / 2).toFixed(0)} per unit` : '';
        const isSrc = SOURCE_CITIES[persona.drug]?.includes(c) ? ' (source city — cheap buying)' : '';
        const isDem = HIGH_DEMAND_CITIES[persona.drug]?.includes(c) ? ' (high demand — premium selling)' : '';
        return `${c}: heat ${heat.toFixed(0)} (${describeHeat(heat)})${midPrice}${isSrc}${isDem}`;
      });

      return {
        messages: [
          { role: 'system', content: `Pick a destination city and travel method. "drive" is slower but always available. "fly" is faster but BLOCKED when your city heat is 70 or higher. Respond ONLY with JSON: {"destination":"<city>","method":"drive"|"fly"}` },
          { role: 'user', content: `You are in ${player.city}, heat ${cityHeat.toFixed(0)} (${describeHeat(cityHeat)}).\nAvailable destinations:\n${cityInfo.join('\n')}` },
        ],
        schema: {
          type: 'object',
          properties: {
            destination: { type: 'string', enum: otherCities },
            method: { type: 'string', enum: ['drive', 'fly'] },
          },
          required: ['destination', 'method'],
          additionalProperties: false,
        },
        maxTokens: isOpenRouter() ? 200 : 40,
      };
    }

    case 'buy_asset': {
      // Handled by autoFillParams — should not reach here
      return null;
    }

    case 'approach': {
      const targets = state.approachablePlayers?.slice(0, 4) ?? [];
      const targetDetails = targets.map((p: any, i: number) => `P${i + 1}: ${p.name} — ${p.relationship}, trust ${p.trust}/100`);
      const shortIds = targets.map((_: any, i: number) => `P${i + 1}`);
      (state as any)._idMap = (state as any)._idMap ?? {};
      targets.forEach((p: any, i: number) => { (state as any)._idMap[`P${i + 1}`] = p.id; });

      return {
        messages: [
          { role: 'system', content: `Pick who to approach and your intent. "target_player_id" = P1/P2/etc. "intent" = how you approach them: friendly (open, build trust), cautious (careful, feel them out), or hostile (confrontational). Respond ONLY with JSON: {"target_player_id":"<id>","intent":"friendly"|"cautious"|"hostile"}` },
          { role: 'user', content: `Nearby dealers:\n${targetDetails.join('\n')}` },
        ],
        schema: {
          type: 'object',
          properties: {
            target_player_id: { type: 'string', enum: shortIds },
            intent: { type: 'string', enum: ['friendly', 'cautious', 'hostile'] },
          },
          required: ['target_player_id', 'intent'],
          additionalProperties: false,
        },
        maxTokens: isOpenRouter() ? 200 : 40,
      };
    }

    case 'ship_drugs': {
      const shipCities = CITIES.filter((c: string) => c !== player.city);
      const drugInv = inventory.filter((i: any) => i.drug_type === persona.drug).reduce((s: number, i: any) => s + i.quantity, 0);

      return {
        messages: [
          { role: 'system', content: `Ship drugs to another city. Pick quantity, destination, and shipping method. Methods: "usps" = cheapest but 2% interception risk, "fedex" = moderate cost with 5% interception risk, "courier" = fastest but 10% interception risk. Respond ONLY with JSON: {"drug_type":"${persona.drug}","quantity":<number>,"to_city":"<city>","method":"usps"|"fedex"|"courier"}` },
          { role: 'user', content: `You have ${drugInv} units of ${persona.drug} available to ship.` },
        ],
        schema: {
          type: 'object',
          properties: {
            drug_type: { type: 'string', enum: [persona.drug] },
            quantity: { type: 'integer' },
            to_city: { type: 'string', enum: shipCities },
            method: { type: 'string', enum: ['usps', 'fedex', 'courier'] },
          },
          required: ['drug_type', 'quantity', 'to_city', 'method'],
          additionalProperties: false,
        },
        maxTokens: isOpenRouter() ? 250 : 50,
      };
    }

    // All other actions use rule-based params (no LLM needed)
    default:
      return null;
  }
}

/**
 * Auto-fill params for actions that don't need LLM.
 * Returns completed PlayerAction or null if LLM is needed.
 */
async function autoFillParams(action: string, state: any, persona: any): Promise<PlayerAction | null> {
  const { player, crew, activeCases } = state;

  switch (action) {
    case 'lay_low':
      return { type: 'lay_low', details: {} };

    case 'idle':
      return { type: 'idle', details: { reason: 'waiting' } };

    case 'explore':
      return { type: 'explore', details: { city: player.city } };

    case 'bail':
      return { type: 'bail', details: {} };

    case 'rest':
      return { type: 'rest', details: { hours: 1 } };

    case 'eat': {
      const cash = player.cash_dirty + player.cash_clean;
      const meal = cash >= 500 ? 'restaurant' : cash >= 100 ? 'diner' : 'street_food';
      return { type: 'eat', details: { meal_type: meal } };
    }

    case 'buy_asset': {
      // Auto-pick best visible asset — use same budget calc as getAvailableActions to avoid mismatch
      const totalBudget = player.cash_dirty + player.cash_clean;
      const invTotal = (state.inventory ?? []).reduce((s: any, i: any) => s + i.quantity, 0);
      const localConn = (state.connections ?? []).find((c: any) => c.city === player.city && c.status !== 'burned');
      let reup = 3000;
      if (localConn) {
        const d = DRUGS[localConn.drug_type as Drug];
        if (d) reup = (d.buy_price[localConn.tier] ?? d.buy_price[1] ?? 10) * (d.min_order[localConn.tier] ?? d.min_order[1] ?? 25);
      }
      const spendable = totalBudget - (invTotal > 0 ? reup * 0.5 : reup * 1.5);
      if (spendable < 200) return null; // Lowered from 500 — let auto-fill try, affordable filter catches it
      const ring = getRingFromValue(state.totalAssetValue ?? 0);
      const city = (player.city ?? 'miami') as City;
      const { CITY_ASSET_MULTIPLIERS } = await import('../../config/asset-catalog.js');
      const affordable = getAvailableAssets(ring, city)
        .filter((t: any) => {
          const cityMult = (CITY_ASSET_MULTIPLIERS as any)[city]?.[t.category] ?? 1.0;
          return Math.round(t.price_range[0] * cityMult) <= spendable * 0.5;
        })
        .sort((a: any, b: any) => b.price_range[0] - a.price_range[0]);
      const visibleAssets = affordable.filter((t: any) => t.visible !== false);
      const pick = visibleAssets[0] ?? affordable[0];
      if (!pick) return null;
      return { type: 'buy_asset', details: { asset_name: pick.base_name, pay_with: player.cash_clean > 0 ? 'mixed' : 'dirty' } };
    }

    case 'buy': {
      // Smart auto-fill: pick best affordable connection, budget-capped quantity
      // CRITICAL: filter by cooldown to prevent buy-fail spam
      const buyBudgetPct = state.aiState?.fallbackParams?.buyBudgetPct ?? 0.35;
      const budget = Math.floor(player.cash_dirty * buyBudgetPct);
      // Match getAvailableActions cooldowns — NPC tier + trust reduction
      const COOLDOWN_MIN_AF: Record<number, number> = { 1: 60, 2: 45, 3: 30, 4: 20, 5: 10 };
      const nowAF = Date.now();
      const offCooldownAF = (c: any) => {
        if (!c.last_transaction) return true;
        const baseCd = COOLDOWN_MIN_AF[c.tier] ?? 60;
        const trustRed = Math.min(0.30, (c.reliability_score ?? 0) / 100 * 0.30);
        return nowAF - new Date(c.last_transaction).getTime() >= baseCd * (1 - trustRed) * 60 * 1000;
      };
      const allLocal = (state.connections ?? []).filter((c: any) => c.city === player.city && c.status !== 'burned' && offCooldownAF(c));
      const primaryConns = allLocal.filter((c: any) => c.drug_type === persona.drug);
      const buyConns = primaryConns.length > 0 ? primaryConns : allLocal;
      if (buyConns.length === 0) return null; // all on cooldown — don't buy
      // Pick highest tier connection
      const bestConn = buyConns.sort((a: any, b: any) => (b.tier ?? 1) - (a.tier ?? 1))[0];
      if (!bestConn) return null;
      const drug = DRUGS[bestConn.drug_type as Drug];
      if (!drug) return null;
      const price = drug.buy_price?.[bestConn.tier] ?? drug.buy_price?.[1] ?? Infinity;
      const minOrd = drug.min_order?.[bestConn.tier] ?? drug.min_order?.[1] ?? 1;
      const maxQty = Math.floor(budget / price);
      if (maxQty < minOrd) return null;
      return { type: 'buy', details: { connection_id: bestConn.id, quantity: Math.min(maxQty, minOrd * 3) } };
    }

    case 'sell': {
      // Smart auto-fill: pick best spot, sell primary drug
      const inv = (state.inventory ?? []).filter((i: any) => i.quantity > 0);
      if (inv.length === 0) return null;
      const bestSpot = (state.spots ?? []).sort((a: any, b: any) => (b.demand_multiplier ?? 1) - (a.demand_multiplier ?? 1))[0];
      if (!bestSpot) return null;
      // Prefer primary drug, fallback to whatever we have
      const primaryInv = inv.find((i: any) => i.drug_type === persona.drug);
      const sellItem = primaryInv ?? inv[0];
      const maxPerVisit = bestSpot.max_sell_per_visit ?? 100;
      return { type: 'sell', details: { spot_id: bestSpot.id, drug_type: sellItem.drug_type, quantity: Math.min(sellItem.quantity, maxPerVisit) } };
    }

    case 'travel': {
      // Smart auto-fill: pick safest city or best arbitrage city
      const otherCities = CITIES.filter((c: string) => c !== player.city);
      const cityHeats = state.cityHeats ?? [];
      const heatMap = new Map(cityHeats.map((h: any) => [h.city, h.heat]));
      // If high heat, go to safest city
      const heat = state.currentCityHeat ?? player.heat;
      if (heat >= 40) {
        const safest = otherCities.sort((a, b) => (Number(heatMap.get(a)) || 0) - (Number(heatMap.get(b)) || 0))[0];
        return { type: 'travel', details: { destination: safest, method: 'fly' } };
      }
      // Otherwise pick source/demand city for drug
      const sources = SOURCE_CITIES[persona.drug] ?? [];
      const demands = HIGH_DEMAND_CITIES[persona.drug] ?? [];
      const invQty = (state.inventory ?? []).reduce((s: number, i: any) => s + i.quantity, 0);
      // If have inventory, go to demand; if not, go to source
      const targets = invQty > 0 ? demands : sources;
      const dest = targets.filter(c => c !== player.city)[0] ?? otherCities[0];
      return { type: 'travel', details: { destination: dest, method: 'fly' } };
    }

    case 'approach': {
      // Smart auto-fill: pick first approachable player
      const approachable = state.approachablePlayers ?? [];
      if (approachable.length === 0) return null;
      return { type: 'approach', details: { target_player_id: approachable[0].id, intent: 'friendly' } };
    }

    case 'bribe_cop': {
      const heat = state.currentCityHeat ?? player.heat;
      const amount = Math.min(player.cash_dirty * 0.3, Math.max(500, heat * 100));
      return { type: 'bribe_cop', details: { amount: Math.round(amount) } };
    }

    case 'hire_lawyer': {
      const budget = player.cash_dirty + player.cash_clean;
      const tier = Math.min(4, Math.floor(budget / 5000));
      return { type: 'hire_lawyer', details: { tier: Math.max(1, tier) } };
    }

    case 'hire_crew': {
      // Smart role selection: muscle first (50% robbery reduction), then lookout, then runner
      const existingRoles = (state.crew ?? []).map((c: any) => c.role);
      let role = 'muscle';
      if (existingRoles.includes('muscle')) role = 'lookout';
      if (existingRoles.includes('muscle') && existingRoles.includes('lookout')) role = 'runner';
      return { type: 'hire_crew', details: { role } };
    }

    case 'delegate':
      return { type: 'delegate', details: { task: 'sell' } };

    case 'cancel_delegation':
      return { type: 'cancel_delegation', details: {} };

    case 'prison_buy_commissary':
      return { type: 'prison_buy_commissary', details: { amount: Math.min(player.cash_dirty, 500) } };

    case 'prison_buy_protection':
      return { type: 'prison_buy_protection', details: {} };

    case 'prison_make_connection':
      return { type: 'prison_make_connection', details: {} };

    case 'snitch':
      return { type: 'snitch', details: {} };

    case 'sell_asset': {
      const assets = state.ownedAssets ?? [];
      if (assets.length > 0) {
        // Sell lowest-value asset first
        const cheapest = assets.reduce((a: any, b: any) => (a.value < b.value ? a : b));
        return { type: 'sell_asset', details: { asset_id: cheapest.id } };
      }
      return { type: 'idle', details: { reason: 'no_assets_to_sell' } };
    }

    case 'manual_launder': {
      const venues = state.ownedVenues ?? [];
      if (venues.length > 0) {
        const amount = Math.min(player.cash_dirty * 0.5, 10000);
        return { type: 'manual_launder', details: { venue_id: venues[0].id, amount: Math.round(amount) } };
      }
      return { type: 'idle', details: { reason: 'no_venue' } };
    }

    case 'wu_launder': {
      const amount = Math.min(2500, Math.round(player.cash_dirty * 0.4));
      if (amount < 100) return null;
      return { type: 'wu_launder', details: { amount } };
    }

    case 'buy_venue': {
      // Pick cheapest affordable venue type — NOT hardcoded nightclub ($300K+)
      const venueTypes: Array<{ type: string; minCost: number; rep: number }> = [
        { type: 'check_casher', minCost: 30000, rep: 5 },  // cheapest — best bootstrap
        { type: 'rave_venue', minCost: 50000, rep: 15 },
        { type: 'escort_agency', minCost: 60000, rep: 15 },
        { type: 'bar', minCost: 80000, rep: 20 },
        { type: 'strip_joint', minCost: 200000, rep: 30 },
        { type: 'nightclub', minCost: 300000, rep: 40 },
      ];
      const affordable = venueTypes.filter(v =>
        player.cash_dirty >= v.minCost && player.street_reputation >= v.rep
      );
      const pick = affordable[0] ?? venueTypes[0]; // cheapest affordable, or cheapest overall
      return { type: 'buy_venue', details: { venue_type: pick.type, city: player.city } };
    }

    case 'upgrade_lifestyle': {
      const TIERS = ['crash_pad', 'studio', 'apartment', 'condo', 'penthouse'];
      const curTier = (player as any).lifestyle_tier ?? 'crash_pad';
      const curIdx = TIERS.indexOf(curTier);
      const missedWeeks = (player as any).missed_rent_weeks ?? 0;
      // If degrading (missed rent), downgrade. Otherwise upgrade.
      if (missedWeeks >= 2 && curIdx > 0) {
        return { type: 'upgrade_lifestyle', details: { new_tier: TIERS[curIdx - 1] } };
      }
      const nextTier = TIERS[Math.min(curIdx + 1, TIERS.length - 1)];
      return { type: 'upgrade_lifestyle', details: { new_tier: nextTier } };
    }

    case 'order_hit':
      return { type: 'order_hit', details: { tier: 'standard' } };

    case 'scout_talent':
      return { type: 'scout_talent', details: {} };

    case 'produce':
      return { type: 'produce', details: { drug_type: persona.drug, quantity: 20 } };

    // ── New Phase B auto-fill actions ──

    case 'toggle_mode': {
      const currentMode = (player as any).player_mode ?? 'business';
      return { type: 'toggle_mode', details: { mode: currentMode === 'business' ? 'party' : 'business' } };
    }

    case 'check_rehab':
      return { type: 'check_rehab', details: {} };

    case 'pay_rent_debt': {
      // Rent debt system removed — no back rent. Just pay current week.
      return null;
    }

    case 'move_into_property': {
      const props = state.ownedAssets?.filter((a: any) => a.category === 'real_estate') ?? [];
      return { type: 'move_into_property', details: { asset_id: props[0]?.id } };
    }

    case 'set_property_role': {
      const unroled = state.ownedAssets?.filter((a: any) => a.category === 'real_estate' && !a.operational_role) ?? [];
      if (unroled.length === 0) return { type: 'idle', details: { reason: 'no_unroled_property' } };
      const heat = state.currentCityHeat ?? player.heat;
      const role = heat >= 40 ? 'safe_house' : 'stash_house';
      return { type: 'set_property_role', details: { asset_id: unroled[0].id, role } };
    }

    case 'ship_drugs': {
      // Ship primary drug to a demand city
      const inv = (state.inventory ?? []).filter((i: any) => i.quantity > 0);
      if (inv.length === 0) return null;
      const shipItem = inv.find((i: any) => i.drug_type === persona.drug) ?? inv[0];
      const demandCities = HIGH_DEMAND_CITIES[shipItem.drug_type] ?? [];
      const dest = demandCities.filter((c: string) => c !== player.city)[0];
      if (!dest) return null;
      return { type: 'ship_drugs', details: { drug_type: shipItem.drug_type, quantity: Math.min(shipItem.quantity, 50), to_city: dest, method: 'standard_post' } };
    }

    case 'buy_passport':
      return { type: 'buy_passport', details: {} };

    case 'source_buy':
      return { type: 'source_buy', details: { drug_type: persona.drug, quantity: 100 } };

    case 'smuggle_return':
      return { type: 'smuggle_return', details: { method: 'cargo' } };

    case 'visit_lab':
      return { type: 'visit_lab', details: {} };

    case 'girlfriend_gift':
      return { type: 'girlfriend_gift', details: { gift_type: 'jewelry', budget: Math.min(player.cash_dirty * 0.1, 2000) } };

    case 'girlfriend_mission':
      return { type: 'girlfriend_mission', details: { mission_type: 'scout' } };

    case 'order_subordinate': {
      const idle = crew.filter((c: any) => !c.current_delegation);
      return { type: 'order_subordinate', details: { crew_id: idle[0]?.id, order_type: 'sell' } };
    }

    case 'address_grievance':
      return { type: 'address_grievance', details: { resolution: 'raise' } };

    case 'accept_offer': {
      const offerIdParam = state._actionParams?.offer_id;
      if (offerIdParam) return { type: 'accept_offer', details: { offer_id: offerIdParam } };
      // Fallback: accept first pending offer
      const pending = state.aiState?.pendingOffers ?? [];
      if (pending.length > 0) return { type: 'accept_offer', details: { offer_id: pending[0].id } };
      return { type: 'idle', details: { reason: 'no_offers' } };
    }

    case 'go_to_venue': {
      // Use params from action builder if available
      const venueIdParam = state._actionParams?.venue_id;
      if (venueIdParam) return { type: 'go_to_venue', details: { venue_id: venueIdParam } };
      // Fallback: pick first owned venue or first discovered venue
      const ownedV = state.ownedVenues ?? [];
      if (ownedV.length > 0) return { type: 'go_to_venue', details: { venue_id: ownedV[0].id } };
      const discV = state.discoveredVenues ?? [];
      if ((discV as any[]).length > 0) return { type: 'go_to_venue', details: { venue_id: (discV as any[])[0].id } };
      return { type: 'explore', details: { city: player.city } }; // no venues known, explore instead
    }

    case 'send_sms': {
      const targetSms = state._actionParams?.target_id ?? player.companion_player_id;
      // Use the LLM's generated content if available, otherwise derive from context
      const llmContent = state._actionParams?.content;
      let smsContent = llmContent || 'Checking in. How are things?';
      // If companion is broke and texting boss, generate a fund request (not small talk)
      const isComp = !!(state.aiState?.bossPlayerId || player.boss_player_id);
      const isBroke = (player.cash_dirty + player.cash_clean) < 500;
      const textingBoss = targetSms === (state.aiState?.bossPlayerId || player.boss_player_id);
      if (isComp && isBroke && textingBoss && (!llmContent || llmContent === 'Checking in. How are things?')) {
        const inv = state.inventory?.reduce((s: any, i: any) => s + i.quantity, 0) ?? 0;
        smsContent = inv === 0
          ? `Boss, I'm dry — no cash, no product. Send me $1-2K so I can re-up and get back to work.`
          : `Running low on cash ($${Math.round(player.cash_dirty + player.cash_clean)}). Need funds to keep moving product.`;
      }
      return { type: 'send_sms', details: { target_id: targetSms, content: smsContent } };
    }

    case 'use_drugs': {
      const invDrug = state.inventory?.find((i: any) => i.quantity > 0);
      return { type: 'use_drugs', details: { drug_type: invDrug?.drug_type ?? persona.drug } };
    }

    case 'pay_companion': {
      const owed = state.companionState?.revenueOwed ?? 0;
      const amount = Math.min(player.cash_dirty, Math.max(owed, 100));
      return { type: 'pay_companion', details: { amount: Math.round(amount) } };
    }

    case 'house_companion':
      return { type: 'house_companion', details: {} };

    case 'transfer_cash': {
      const companion = state.companionState;
      const companionInCity = companion && companion.city === player.city;
      const nearby = state.approachablePlayers ?? [];
      let targetId: string | null = null;
      // Give companion enough to operate for several ticks — 10-20% of boss cash, min $2000
      let amount = Math.min(player.cash_dirty * 0.15, 5000);
      amount = Math.max(amount, Math.min(player.cash_dirty, 2000));
      if (companionInCity && player.companion_player_id) {
        targetId = player.companion_player_id;
      } else if (nearby.length > 0) {
        targetId = nearby[0].id;
        amount = Math.min(player.cash_dirty, 500); // smaller for non-companion
      }
      if (!targetId) return { type: 'idle', details: { reason: 'no_transfer_target' } };
      return { type: 'transfer_cash', details: { target_id: targetId, amount: Math.round(amount) } };
    }

    case 'deploy_companion': {
      const otherCities = CITIES.filter((c: string) => c !== player.city);
      const dest = otherCities[Math.floor(Math.random() * otherCities.length)] ?? 'miami';
      return { type: 'deploy_companion', details: { destination: dest, mission: 'scout' } };
    }

    case 'recall_companion':
      return { type: 'recall_companion', details: {} };

    case 'set_companion_authority': {
      const currentAuth = state.companionState?.authorityLevel ?? 1;
      return { type: 'set_companion_authority', details: { level: Math.min(3, currentAuth + 1) } };
    }

    case 'call_for_help': {
      const bailAmt = activeCases?.[0]?.bail_amount ?? 5000;
      const companionId = player.companion_player_id ?? null;
      if (companionId) {
        return { type: 'call_for_help', details: { target_id: companionId, help_type: 'bail', amount: bailAmt } };
      }
      const helpContacts = state.aiState?.helpContacts ?? [];
      if (helpContacts.length > 0) {
        return { type: 'call_for_help', details: { target_id: helpContacts[0].id, help_type: 'bail', amount: bailAmt } };
      }
      return { type: 'idle', details: { reason: 'no_one_to_call' } };
    }

    default:
      return null; // needs LLM for params
  }
}

// ══════════════════════════════════════════════════════════
//  STRATEGY — implements PromptStrategy interface
// ══════════════════════════════════════════════════════════

/** Feature flag — set false to instantly revert to 2-step chain */
const ENABLE_REFLECT = true;

const CITY_LABELS: Record<string, string> = {
  new_york: 'New York', miami: 'Miami', los_angeles: 'Los Angeles',
  chicago: 'Chicago', detroit: 'Detroit', houston: 'Houston',
  amsterdam: 'Amsterdam', medellin: 'Medellín', tijuana: 'Tijuana',
};

/**
 * Step 0: "reflect" — LLM reads compressed state + memories, produces gut reaction.
 * Output feeds into decide step as "YOUR READ: ..."
 */
const reflectStep: ChainStep = {
  key: 'reflect',

  async build(ctx: StepContext) {
    const { player, inventory, crew, connections } = ctx.state;
    const persona = ctx.persona;
    const totalInv = inventory.reduce((s: any, i: any) => s + i.quantity, 0);
    const cityHeat = ctx.state.currentCityHeat ?? player.heat ?? 0;
    const hasMuscle = crew?.some((c: any) => c.role === 'muscle');
    const addiction = player.addiction_level ?? 0;
    const period = getTimePeriod(player.city);
    const cityName = CITY_LABELS[player.city] ?? player.city;

    const stratFlavor = persona.strategy === 'aggressive' ? 'You take big risks for big rewards.'
      : persona.strategy === 'volume' ? 'You move maximum product.'
      : persona.strategy === 'cautious' ? 'You move slow and careful.'
      : persona.strategy === 'traveler' ? 'You follow the money across cities.'
      : 'You play it steady.';

    const system = `You are ${persona.name}, ${persona.drug} dealer in ${cityName}, 1996. ${stratFlavor}\nSay what stands out about your situation right now. 2-3 sentences, first person. Be real.`;

    // ── Build user prompt: hard facts + memories + plan ──
    const L: string[] = [];

    // Atmosphere (1 line)
    const periodLabel = period.replace(/_/g, ' ').replace(/^the /, '');
    L.push(`${periodLabel.charAt(0).toUpperCase() + periodLabel.slice(1)} in ${cityName}.`);

    // Hard facts (4-6 lines)
    L.push(`Cash: $${Math.round(player.cash_dirty)} dirty, $${Math.round(player.cash_clean)} clean.`);
    if (totalInv > 0) {
      const primaryInv = inventory.find((i: any) => i.drug_type === persona.drug);
      if (primaryInv) {
        L.push(`Carrying: ${primaryInv.quantity} ${primaryInv.drug_type}.`);
      } else {
        L.push(`Carrying: ${totalInv} units (mixed).`);
      }
    } else {
      L.push('Stash is empty.');
    }
    L.push(`Heat: ${Math.round(cityHeat)}/100.${cityHeat >= 50 ? ' Case building.' : cityHeat >= 30 ? ' Cops noticed you.' : ''}`);
    if (!hasMuscle && (crew?.length ?? 0) === 0) L.push('No crew. Nobody watching your back.');
    if (addiction >= 20) L.push(`Addiction: ${Math.round(addiction)}/100.${addiction >= 50 ? ' It\'s costing you.' : ''}`);

    // Memories (2-3 lines — the crucial missing piece)
    try {
      const memories = await getReflectMemories(player.id, {
        heat: cityHeat,
        cashDirty: player.cash_dirty ?? 0,
        hasInventory: totalInv > 0,
        wasRobbed: (ctx.state.recentRobberies?.count ?? 0) > 0,
        city: player.city ?? '',
        drug: persona.drug ?? '',
      }, 3);
      for (const m of memories) {
        L.push(`You remember: ${m.content}`);
      }
    } catch { /* memories unavailable — continue without */ }

    // Active plan (1 line)
    const plan = ctx.state.aiState?.activePlan
      ?? ctx.state.aiState?.strategicNotebook?.currentObjective;
    if (plan) {
      L.push(`Your plan: ${String(plan).slice(0, 60)}`);
    }

    // Trajectory (1 line)
    const traj = ctx.state.aiState?.trajectory;
    if (traj?.trend === 'rising') {
      L.push('Momentum is up. Things are moving your way.');
    } else if (traj?.trend === 'falling') {
      L.push('Things are slipping. You need to turn it around.');
    }

    // Action history — what you did recently and what happened (9B/2048 proprioception)
    const history = ctx.state.aiState?._actionHistory as string[] | undefined;
    if (history && history.length > 0) {
      L.push('');
      L.push('Your last moves:');
      // Show last 5 (most recent last) — compact one-liners
      const recent = history.slice(-5);
      for (let i = 0; i < recent.length; i++) {
        L.push(`${i + 1}. ${recent[i]}`);
      }
    }

    return {
      messages: [
        { role: 'system' as const, content: system },
        { role: 'user' as const, content: L.join('\n') },
      ],
      schema: {},
      maxTokens: 50,   // bumped from 30 for richer reflection with history context
      temperature: 0.75,
      stop: ['\n\n'],
    };
  },

  parse(response: string, _ctx: StepContext) {
    const reflection = response.trim().slice(0, 200);
    return {
      data: { reflection },
      nextStep: 'decide',
    };
  },
};

/**
 * Step 1: "decide" — rule engine filters actions, LLM picks one
 * Step 2: "params" — LLM fills complex params (buy/sell/travel/asset/approach/ship)
 *
 * Most actions auto-fill params (no step 2 needed) = single LLM call.
 * Complex actions (buy, sell, travel, buy_asset, approach, ship_drugs) get a second call.
 */

const decideStep: ChainStep = {
  key: 'decide',

  async build(ctx: StepContext) {
    let actions = await getAvailableActions(ctx.state, ctx.persona);

    // If a prior step rejected an action (e.g. buy unaffordable), exclude it
    const rejectedActions = ctx.priorSteps
      .filter(s => s.data?.rejected)
      .map(s => s.data.action);
    if (rejectedActions.length > 0) {
      actions = actions.filter(a => !rejectedActions.includes(a.action));
      // Build rich planning context for the retry nudge
      const { player, inventory } = ctx.state;
      const totalInv = inventory.reduce((s: any, i: any) => s + i.quantity, 0);
      const totalCash = player.cash_dirty + player.cash_clean;
      const resourceSummary = [
        `Cash: $${totalCash.toFixed(0)} ($${player.cash_dirty.toFixed(0)} dirty)`,
        totalInv > 0 ? `Inventory: ${totalInv} units (worth selling)` : `Inventory: EMPTY`,
        ctx.state.spots?.length > 0 ? `${ctx.state.spots.length} selling spots known` : `No spots — explore first`,
        ctx.state.crew?.length > 0 ? `Crew: ${ctx.state.crew.length} members` : `No crew`,
      ].join(' | ');
      const rejectedReasons = ctx.priorSteps
        .filter(s => s.data?.rejected)
        .map(s => `${s.data.action}: ${s.data.reason?.replace(/_/g, ' ')}`)
        .join('; ');
      (ctx.state as any)._retryNudge = `⚠ REJECTED: ${rejectedReasons}\nYour resources: ${resourceSummary}\nThink about what you CAN do with what you HAVE.`;
    }

    // Store actions in context for parse step
    (ctx as any)._availableActions = actions;

    // Build inner voice for this player — personality reacting to situation
    try {
      const { player, inventory, crew, connections: conns } = ctx.state;
      const totalInvSC = inventory.reduce((s: any, i: any) => s + i.quantity, 0);
      const localConsSC = conns?.filter((c: any) => c.city === player.city && c.status !== 'burned') ?? [];
      const hasMuscle = crew?.some((c: any) => c.role === 'muscle');
      const hasLookout = crew?.some((c: any) => c.role === 'lookout');
      const crewDisg = crew?.some((c: any) => (c.loyalty ?? 50) < 30);
      const traj = ctx.state.aiState?.trajectory;
      const playerTraits = ctx.persona.traits ?? {};
      const playerAmbitions = ctx.persona.rankedAmbitions ?? ctx.persona.ambitions ?? ['money'];
      const period = getTimePeriod(player.city);
      const { isWeekend: isWeekendNow } = await import('../sim-clock.js');

      ctx.state.innerVoice = buildInnerVoice(playerTraits, 'player', playerAmbitions, {
        timePeriod: period,
        locationType: (player as any).current_location_type ?? 'street',
        isWeekend: isWeekendNow(player.city),
        cityHeat: ctx.state.currentCityHeat ?? player.heat ?? 0,
        cashOnPerson: player.cash_dirty ?? 0,
        hasInventory: totalInvSC > 0,
        addiction: player.addiction_level ?? 0,
        mode: (player as any).player_mode ?? 'business',
        // Situational fields (Layer 4)
        cashTotal: (player.cash_dirty ?? 0) + (player.cash_clean ?? 0),
        rank: ctx.state.leaderboardRank ?? 0,
        wasRobbed: (ctx.state.recentRobberies?.count ?? 0) > 0,
        crewDisgruntled: crewDisg,
        inPrison: player.status === 'in_prison' || player.status === 'in_jail',
        noCrew: !hasMuscle && !hasLookout,
        noConnections: localConsSC.length === 0,
        hunger: (player as any).hunger ?? 0,
        peakCash: traj?.peakCash ?? 0,
      });
    } catch { ctx.state.innerVoice = []; }

    // Inject reflection from prior reflect step (if it ran)
    const reflectData = ctx.priorSteps.find(s => s.key === 'reflect')?.data;
    if (reflectData?.reflection) {
      (ctx.state as any)._reflection = reflectData.reflection;
    }

    // Use narrative prompt format — compact prose instead of dashboard
    const { buildDealerNarrativePrompt } = await import('../narrative-prompt.js');
    const narrative = await buildDealerNarrativePrompt(ctx.state, ctx.persona, actions);
    return {
      messages: [
        { role: 'system' as const, content: narrative.system },
        { role: 'user' as const, content: narrative.user },
      ],
      schema: {},
      maxTokens: 4,
      temperature: 0.6,
    };
  },

  async parse(response: string, ctx: StepContext) {
    const actions: ActionOption[] = (ctx as any)._availableActions ?? [];
    // Actions are sorted by priority in the prompt (highest first), sliced to 10
    const sorted = [...actions].sort((a, b) => b.priority - a.priority).slice(0, 10);

    const text = response.trim();
    const match = text.match(/(\d+)/);
    const idx = match ? parseInt(match[1], 10) - 1 : -1; // 1-indexed in prompt

    let action: string;
    if (idx >= 0 && idx < sorted.length) {
      action = sorted[idx].action;
    } else {
      // No valid number — fall back to highest priority action
      action = sorted[0]?.action ?? 'idle';
    }

    // Pass pre-filled params from action builder to auto-fill
    const matchedActionEntry = sorted.find(a => a.action === action);
    if (matchedActionEntry?.params) {
      (ctx.state as any)._actionParams = matchedActionEntry.params;
    }

    const autoAction = await autoFillParams(action, ctx.state, ctx.persona);
    if (autoAction) {
      return {
        data: { action },
        nextStep: null,
        action: autoAction,
      };
    }

    // Check if params builder has a prompt for this action before going to LLM
    const testPrompt = buildParamsPrompt(action, ctx.state, ctx.persona);
    if (!testPrompt) {
      // No LLM params needed AND autoFill returned null — just run the action with empty details
      return { data: { action }, nextStep: null, action: { type: action as any, details: {} } };
    }
    // Needs LLM for params — go to step 2
    return { data: { action }, nextStep: 'params' };
  },
};

const paramsStep: ChainStep = {
  key: 'params',

  build(ctx: StepContext) {
    const action = ctx.priorSteps.find(s => s.key === 'decide')?.data?.action ?? 'idle';
    const prompt = buildParamsPrompt(action, ctx.state, ctx.persona);

    if (!prompt) {
      // Params builder returned null — this action uses autoFillParams, not LLM.
      // Return a signal that parse() should use autoFill instead of LLM output.
      (ctx.state as any)._skipParamsLLM = true;
      return {
        messages: [
          { role: 'system' as const, content: 'Say: done' },
          { role: 'user' as const, content: 'Confirm.' },
        ],
        schema: {},
        maxTokens: 5,
        temperature: 0,
      };
    }

    return {
      messages: prompt.messages,
      schema: prompt.schema,
      maxTokens: prompt.maxTokens,
      temperature: 0.4,
    };
  },

  async parse(response: string, ctx: StepContext) {
    const action = ctx.priorSteps.find(s => s.key === 'decide')?.data?.action ?? 'idle';

    // If params builder returned null, skip LLM parsing and use autoFillParams directly
    if ((ctx.state as any)._skipParamsLLM) {
      delete (ctx.state as any)._skipParamsLLM;
      const filled = await autoFillParams(action, ctx.state, ctx.persona);
      if (filled) return { data: { action: filled.type, details: filled.details }, nextStep: null };
      return { data: { action, details: {} }, nextStep: null };
    }

    try {
      let text = response.trim();
      text = text.replace(/<reasoning>[\s\S]*?<\/reasoning>/g, '').trim();
      let json = text;
      const start = json.lastIndexOf('{');
      const end = json.lastIndexOf('}');
      if (start >= 0 && end > start) json = json.slice(start, end + 1);
      const parsed = JSON.parse(json);

      // Validate required fields — empty JSON {} is valid parse but useless params
      const REQUIRED_FIELDS: Record<string, string[]> = {
        buy: ['connection_id', 'quantity'],
        sell: ['drug_type', 'spot_id', 'quantity'],
        travel: ['destination'],
        approach: ['target_player_id'],
        ship_drugs: ['drug_type', 'destination'],
      };
      const required = REQUIRED_FIELDS[action];
      if (required && !required.every(f => parsed[f] !== undefined && parsed[f] !== null)) {
        // Missing required fields — fall back to auto-fill
        const auto = await autoFillParams(action, ctx.state, ctx.persona);
        if (auto) return { data: { action }, nextStep: null, action: auto };
        // auto-fill also failed — explore as last resort
        return {
          data: { action },
          nextStep: null,
          action: { type: 'explore', details: { city: ctx.state.player?.city } } as PlayerAction,
        };
      }

      // Resolve short IDs (C1, S2, P1) back to real UUIDs
      const idMap: Record<string, string> = (ctx.state as any)?._idMap ?? {};
      if (parsed.connection_id && idMap[parsed.connection_id]) parsed.connection_id = idMap[parsed.connection_id];
      if (parsed.spot_id && idMap[parsed.spot_id]) parsed.spot_id = idMap[parsed.spot_id];
      if (parsed.target_player_id && idMap[parsed.target_player_id]) parsed.target_player_id = idMap[parsed.target_player_id];

      // Clamp buy quantity to budget (personality-driven % of cash)
      if (action === 'buy' && parsed.quantity && parsed.connection_id) {
        const conn = ctx.state.connections?.find((c: any) => c.id === parsed.connection_id);
        if (conn) {
          const drug = DRUGS[conn.drug_type as Drug];
          const basePrice = drug?.buy_price?.[conn.tier] ?? drug?.buy_price?.[1] ?? Infinity;
          // Include city coefficient with source-price floor to match executor pricing
          const price = getCityAdjustedBuyPrice(ctx.state.player.city!, conn.drug_type, basePrice);
          if (price > 0) {
            const clampBudgetPct = ctx.state.aiState?.fallbackParams?.buyBudgetPct ?? 0.35;
            const clampBudget = Math.floor(ctx.state.player.cash_dirty * clampBudgetPct);
            const maxAfford = Math.floor(clampBudget / price);
            const minOrder = drug?.min_order?.[conn.tier] ?? drug?.min_order?.[1] ?? 1;
            if (maxAfford < minOrder) {
              // Can't afford minimum order — let the LLM pick a different action
              return {
                data: { action: 'buy', rejected: true, reason: 'cant_afford_minimum_order' },
                nextStep: 'decide',  // re-run decide with buy excluded
              };
            }
            parsed.quantity = Math.min(parsed.quantity, maxAfford);
          }
        }
      }

      // Merge action type with parsed params — carry intent/path from decide step
      const decideData = ctx.priorSteps.find(s => s.key === 'decide')?.data;
      const intentFromDecide = decideData?.intent ?? '';
      const pathFromDecide = decideData?.path ?? '';
      const details: Record<string, any> = { ...parsed };
      if (intentFromDecide) details._capturedIntent = intentFromDecide;
      if (pathFromDecide) {
        details._chosenPath = pathFromDecide;
        const branches: BranchingPath[] = (ctx.state as any)?._branchingPaths ?? [];
        const chosenBranch = branches.find(b => b.id === pathFromDecide);
        if (chosenBranch) {
          details._newPlan = createPlanFromPath(chosenBranch, intentFromDecide, ctx.state.aiState?.currentTick ?? 0);
        }
      }
      return {
        data: { action, params: parsed },
        nextStep: null,
        action: { type: action, details } as PlayerAction,
      };
    } catch {
      // Fallback to auto-fill — if that fails too, explore (earns hustle cash + finds connections)
      const auto = await autoFillParams(action, ctx.state, ctx.persona);
      const fallback = auto ?? (ctx.state.player?.status === 'active'
        ? { type: 'explore' as const, details: { city: ctx.state.player.city } }
        : { type: 'idle' as const, details: { reason: 'params_parse_error' } });
      return {
        data: { action },
        nextStep: null,
        action: fallback as PlayerAction,
      };
    }
  },
};

// ── Short-circuit ────────────────────────────────────────

function shortCircuit(state: any, persona: any): PlayerAction | null {
  const { player, activeCases, inventory } = state;
  const totalInventory = inventory.reduce((s: any, i: any) => s + i.quantity, 0);
  const totalCash = player.cash_dirty + player.cash_clean;
  const cityHeat = state.currentCityHeat ?? player.heat;

  // Traveling — can't do anything
  if (state.activeTravel) {
    return { type: 'idle', details: { reason: 'traveling' } };
  }

  // Dead
  if (!player.is_alive && player.is_alive !== undefined) {
    return { type: 'idle', details: { reason: 'dead' } };
  }

  // Auto-eat at critical hunger
  // If completely broke, eat street_food anyway (soup kitchen / charity — prevents pointless starvation deaths)
  const hunger = (player as any).hunger ?? 0;
  if (hunger >= 50 && player.status === 'active') {
    if (totalCash >= 3) {
      const meal = totalCash >= 500 ? 'restaurant' : totalCash >= 100 ? 'diner' : 'street_food';
      return { type: 'eat', details: { meal_type: meal } };
    } else if (hunger >= 80) {
      // Broke and starving — force free meal (soup kitchen). The streets don't let you die that easy.
      return { type: 'eat', details: { meal_type: 'street_food', free: true } };
    }
  }

  // Heat critical — force lay low
  if (cityHeat >= 90 && player.status === 'active') {
    return { type: 'lay_low', details: { reason: 'heat_critical' } };
  }

  // Auto-bail after 2+ ticks in jail — CLEAN CASH ONLY for self-bail
  if (player.status === 'in_jail' && activeCases.length > 0) {
    const bailType = activeCases[0]?.bail_type ?? 'cash';
    const bailNeeded = activeCases[0]?.bail_amount ?? 5000;
    if (bailType !== 'denied' && (player.cash_clean ?? 0) >= bailNeeded) {
      return { type: 'bail', details: {} };
    }
  }

  // Stuck rescue — broke with assets, must liquidate
  // Skip for companions — they wait for boss to fund them, not sell their beeper
  const isCompanionSC = !!(state.aiState?.bossPlayerId || player.boss_player_id || (player as any).player_role === 'companion');
  if (totalCash < 100 && totalInventory === 0 && (state.ownedAssets?.length ?? 0) > 0 && player.status === 'active' && !isCompanionSC) {
    const assets = state.ownedAssets;
    const cheapest = assets.reduce((a: any, b: any) => (a.value < b.value ? a : b));
    return { type: 'sell_asset', details: { asset_id: cheapest.id } };
  }

  // No connections and has cash — must find supplier
  // BUT: skip this short-circuit if companion needs setup — let LLM see the full board
  // (nudges + actions + companion state = real strategic first decision)
  // Companion needs setup ONLY if homeless — once housed, boss moves on to business.
  // Companion will use boss's connections to buy once boss has them.
  const companionNeedsSetup = state.companionState &&
    ((state.companionState as any).housing_source ?? 'homeless') === 'homeless';
  const localConns = state.connections?.filter((c: any) =>
    c.city === player.city && c.status !== 'burned') ?? [];
  const primaryLocalConns = localConns.filter((c: any) => c.drug_type === persona.drug);
  if (localConns.length === 0 && totalCash >= 500 && player.status === 'active' && totalInventory === 0 && !companionNeedsSetup) {
    console.log(`  [SC] ${persona.name}: no local conns (total conns: ${state.connections?.length ?? 0}, drug: ${persona.drug}, city: ${player.city})`);

    // If player has connections in OTHER cities, travel there instead of looping approach
    // BUT: companions can't travel independently unless authority >= 3 or deployed
    const isCompanionPlayer = !!(state.aiState?.bossPlayerId || player.boss_player_id || (player as any).player_role === 'companion');
    const remoteConns = state.connections?.filter((c: any) =>
      c.city !== player.city && c.status === 'active') ?? [];
    if (remoteConns.length > 0 && !isCompanionPlayer) {
      // Prefer city with a connection matching the player's drug focus
      const primaryRemote = remoteConns.filter((c: any) => c.drug_type === persona.drug);
      const bestConn = primaryRemote.length > 0 ? primaryRemote[0] : remoteConns[0];
      console.log(`  [SC] ${persona.name}: traveling to ${bestConn.city} (has ${remoteConns.length} remote conns)`);
      return { type: 'travel', details: { destination: bestConn.city, method: totalCash >= 2000 ? 'fly' : 'drive' } };
    }

    // No connections anywhere — explore to find one (40% chance per explore)
    return { type: 'explore', details: { city: player.city } };
  }

  // Broke + empty + no local connections + not enough cash to do anything useful
  // Explore always — hustle cash ($100-500) triggers when cash < $200,
  // and explore has 40% chance to find a new connection
  if (totalCash < 10 && totalInventory === 0 && localConns.length === 0 && player.status === 'active') {
    console.log(`  [SC] ${persona.name}: broke+empty, exploring for hustle cash + connections`);
    return { type: 'explore', details: { city: player.city } };
  }

  // In prison with no clean bail money — only prison actions available, pick the smartest
  // Self-bail requires CLEAN cash. Dirty cash can buy commissary/protection but not bail.
  if ((player.status === 'in_prison' || player.status === 'in_jail') && activeCases.length > 0) {
    const bailNeeded = activeCases[0]?.bail_amount ?? 99999;
    const cleanCash = player.cash_clean ?? 0;
    if (cleanCash < bailNeeded) {
      // Can't self-bail — use dirty cash for prison survival
      if (player.cash_dirty >= 100) {
        const commAmount = Math.min(500, Math.floor(player.cash_dirty * 0.3));
        if (commAmount >= 10) { // must afford at least $10 worth
          console.log(`  [SC] ${persona.name}: in prison, can't bail (need $${bailNeeded} clean, have $${Math.round(cleanCash)}), buying commissary $${commAmount}`);
          return { type: 'prison_buy_commissary', details: { amount: commAmount } };
        }
      }
      // Broke or can't afford commissary — make connections if has commissary, else idle
      if ((player as any).commissary_balance >= 25) {
        console.log(`  [SC] ${persona.name}: in prison, broke, making connections`);
        return { type: 'prison_make_connection', details: {} };
      }
      // Truly broke — pass to LLM for call_for_help or other prison action
      return null; // let the LLM decide
    }
  }

  console.log(`  [SC] ${persona.name}: passing to LLM (conns: ${localConns.length}, cash: ${totalCash}, inv: ${totalInventory})`);
  return null; // proceed to LLM
}

// ── Export factory ───────────────────────────────────────

export function createHybridStrategy(): import('../prompt-strategy.js').PromptStrategy {
  const steps = new Map<string, ChainStep>();
  if (ENABLE_REFLECT) steps.set('reflect', reflectStep);
  steps.set('decide', decideStep);
  steps.set('params', paramsStep);

  return {
    name: 'hybrid',
    maxDepth: ENABLE_REFLECT ? 4 : 3,
    steps,
    firstStep: ENABLE_REFLECT ? 'reflect' : 'decide',
    shortCircuit,
  };
}

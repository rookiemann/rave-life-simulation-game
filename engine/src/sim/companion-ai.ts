/**
 * Companion Decision Engine — rule-based fallback + LLM prompt builder.
 *
 * The companion reuses the existing action pipeline (buy, sell, travel, etc.)
 * but layers in boss context: directives, boss state, loyalty-gated behavior,
 * and a full companion economy (revenue split, hustle intensity, mood).
 */

import * as Q from '../db/queries.js';
import { getSimNow } from './sim-clock.js';
import { CITIES, CITY_CONFIG } from '../config/game.js';
import { DRUGS } from '../config/drugs.js';
import type { Drug } from '../config/game.js';
import type { Player, PlayerInventory, DrugConnection, Spot } from '../db/models.js';
import type { PlayerAction } from './player-ai.js';
import { getActiveDirectives, sendCompanionReport, completeDirective } from './companion-directives.js';
import { sanitizeForPrompt, sanitizeBlock } from './sanitize.js';
import type { Directive } from './companion-directives.js';
import { COMPANION_SOCIAL, CREW, getMaxCrewSize } from '../config/social.js';
import { getPlayerIntel } from '../engine/intel.js';

// ════════════════════════════════════════════════════════════
// COMPANION FINANCIALS — tracked in ai_state
// ════════════════════════════════════════════════════════════

export interface CompanionFinancials {
  currentCut: number;           // boss-set percentage (default 0.30)
  seedMoneyRemaining: number;   // how much of initial $5K left
  totalRevenueEarned: number;   // lifetime sells
  totalCutReceived: number;     // what boss has paid
  revenueOwed: number;          // accumulated unpaid cut
  lastPaymentAt: number | null; // virtual timestamp
  lastStiffedCheckAt: number;   // when we last evaluated
  mood: 'happy' | 'content' | 'expecting' | 'annoyed' | 'resentful';
  sideDealRevenue: number;
  tributeOwed: number;
}

export function defaultFinancials(): CompanionFinancials {
  const econ = COMPANION_SOCIAL.companion_economy;
  return {
    currentCut: econ.default_cut,
    seedMoneyRemaining: econ.seed_money,
    totalRevenueEarned: 0,
    totalCutReceived: 0,
    revenueOwed: 0,
    lastPaymentAt: null,
    lastStiffedCheckAt: getSimNow(),
    mood: 'content',
    sideDealRevenue: 0,
    tributeOwed: 0,
  };
}

/** Get or initialize financials from ai_state */
export async function getFinancials(companionPlayerId: string): Promise<CompanionFinancials> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  if (aiState?.companionFinancials) return aiState.companionFinancials;
  return defaultFinancials();
}

/** Persist financials into ai_state */
export async function setFinancials(companionPlayerId: string, fin: CompanionFinancials): Promise<void> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  if (!aiState) return;
  aiState.companionFinancials = fin;
  await Q.setPlayerAiState(companionPlayerId, aiState);
}

// ════════════════════════════════════════════════════════════
// AUTHORITY SYSTEM — delegation levels for companion autonomy
// ════════════════════════════════════════════════════════════

export type AuthorityLevel = 0 | 1 | 2 | 3 | 4;

const AUTHORITY_ACTIONS: Record<string, AuthorityLevel> = {
  idle: 0,
  explore: 0,
  follow_directive: 0,
  buy: 1,
  sell: 1,
  hire: 2,
  fire: 2,
  manage_crew: 2,
  travel: 3,
  negotiate: 3,
  intel_sweep: 3,
  strategic_advice: 4,
  relocate_ops: 4,
  full_autonomy: 4,
};

/** Get the current authority level for a companion (default 0) */
export async function getAuthorityLevel(companionPlayerId: string): Promise<AuthorityLevel> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  const level = aiState?.authorityLevel ?? 0;
  return Math.max(0, Math.min(4, level)) as AuthorityLevel;
}

function trustToTier(trust: number): string {
  const tiers = COMPANION_SOCIAL.loyalty_tiers;
  if (trust >= tiers.loyal_min) return 'loyal';
  if (trust >= tiers.professional_min) return 'professional';
  if (trust >= tiers.disgruntled_min) return 'disgruntled';
  if (trust >= tiers.unreliable_min) return 'unreliable';
  return 'hostile';
}

/** Set authority level — validates against trust requirement */
export async function setAuthorityLevel(companionPlayerId: string, level: AuthorityLevel): Promise<boolean> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  if (!aiState) return false;

  const bossId = aiState.bossPlayerId;
  if (!bossId) return false;

  const trustReq = COMPANION_SOCIAL.authority_trust_requirements[level] ?? 0;
  const rel = await Q.getRelationship(companionPlayerId, bossId);
  const trust = rel?.trust_score ?? 0;

  if (trust < trustReq) return false;

  aiState.authorityLevel = level;
  await Q.setPlayerAiState(companionPlayerId, aiState);
  return true;
}

/** Check if an action type is allowed at the given authority level */
export function canPerformAction(authorityLevel: AuthorityLevel, actionType: string): boolean {
  const requiredLevel = AUTHORITY_ACTIONS[actionType];
  if (requiredLevel === undefined) return authorityLevel >= 0; // unknown actions allowed at base
  return authorityLevel >= requiredLevel;
}

/** Check proximity between companion and boss, return bonuses/penalties */
export function checkProximity(companionCity: string | null, bossCity: string | null): {
  sameCity: boolean;
  heatDecayBonus: number;
  negotiationBonus: number;
  smsDelayTicks: number;
} {
  const prox = COMPANION_SOCIAL.proximity;
  const sameCity = !!(companionCity && bossCity && companionCity === bossCity);
  return {
    sameCity,
    heatDecayBonus: sameCity ? prox.same_city_heat_decay_bonus : 0,
    negotiationBonus: sameCity ? prox.same_city_negotiation_bonus : 0,
    smsDelayTicks: sameCity ? 0 : prox.different_city_sms_delay_ticks,
  };
}

// ════════════════════════════════════════════════════════════
// MOOD CALCULATION — derived from trust + financials
// ════════════════════════════════════════════════════════════

function calculateMood(trust: number, fin: CompanionFinancials): CompanionFinancials['mood'] {
  if (trust >= 60 && fin.revenueOwed < 500) return 'happy';
  if (trust >= 30 && fin.revenueOwed < 2000) return 'content';
  if (fin.revenueOwed > 0 && fin.revenueOwed < 3000) return 'expecting';
  if (trust < 30 || fin.revenueOwed >= 3000) return 'annoyed';
  return 'resentful';
}

/** Get hustle tier name from trust score */
function getHustleTier(trust: number): string {
  const tiers = COMPANION_SOCIAL.loyalty_tiers;
  if (trust >= tiers.loyal_min) return 'loyal';
  if (trust >= tiers.professional_min) return 'professional';
  if (trust >= tiers.disgruntled_min) return 'disgruntled';
  if (trust >= tiers.unreliable_min) return 'unreliable';
  return 'hostile';
}

/** Get hustle multiplier from trust score */
function getHustleMultiplier(trust: number): number {
  const tier = getHustleTier(trust);
  return COMPANION_SOCIAL.companion_economy.hustle_multiplier[tier] ?? 1.0;
}

// ════════════════════════════════════════════════════════════
// BOSS CONTEXT — injected into companion decisions
// ════════════════════════════════════════════════════════════

export interface BossContext {
  boss: Player;
  bossInventory: PlayerInventory[];
  bossCity: string | null;
  bossHeat: number;
  bossCash: number;
  bossDirtyCash: number;
  bossCleanCash: number;
  bossRecentRobberies: number;
  bossCrew: Array<{ role: string; loyalty: number; name: string; skill_level: number }>;
  bossConnectionCount: number;
  bossVenueCount: number;
}

export async function buildBossContext(bossPlayerId: string): Promise<BossContext | null> {
  const boss = await Q.getPlayer(bossPlayerId);
  if (!boss || !boss.is_alive) return null;

  const bossInventory = await Q.getInventory(bossPlayerId);

  // Fetch extended context for smarter hiring
  let recentRobberies = 0;
  try {
    const events = await Q.getRecentEventsByType(bossPlayerId, 'robbery.street', 336);
    recentRobberies = events.length;
  } catch { /* non-critical */ }

  let bossCrew: BossContext['bossCrew'] = [];
  try {
    const crew = await Q.getCrew(bossPlayerId);
    bossCrew = crew.map((c: any) => ({
      role: c.role,
      loyalty: c.loyalty ?? 50,
      name: c.agent_name ?? c.name ?? 'Unknown',
      skill_level: c.skill_level ?? 20,
    }));
  } catch {}

  let connectionCount = 0;
  try {
    const conns = await Q.getConnections(bossPlayerId);
    connectionCount = conns.filter((c: any) => c.status === 'active').length;
  } catch {}

  let venueCount = 0;
  try {
    const venues = await Q.getPlayerVenues(bossPlayerId);
    venueCount = venues.length;
  } catch {}

  return {
    boss,
    bossInventory,
    bossCity: boss.city,
    bossHeat: boss.heat,
    bossCash: boss.cash_dirty + boss.cash_clean,
    bossDirtyCash: boss.cash_dirty,
    bossCleanCash: boss.cash_clean,
    bossRecentRobberies: recentRobberies,
    bossCrew,
    bossConnectionCount: connectionCount,
    bossVenueCount: venueCount,
  };
}

/**
 * Build companion context for the BOSS's LLM prompt.
 * Returns summary of companion state so the boss AI can interact with them.
 */
export async function buildCompanionContextForBoss(companionPlayerId: string): Promise<{
  id: string;
  name: string;
  city: string;
  cash: number;
  mood: string;
  revenueOwed: number;
  authorityLevel: number;
  inventory: Array<{ drug_type: string; quantity: number }>;
  recentMessages: Array<{ content: string; direction: 'in' | 'out' }>;
  bondNarrative: string;
  trustScore: number;
  loyaltyTier: string;
  status: string;
  heat: number;
  housing_source: string;
  hunger: number;
} | null> {
  const companion = await Q.getPlayer(companionPlayerId);
  if (!companion || !companion.is_alive) return null;

  const fin = await getFinancials(companionPlayerId);
  const authority = await getAuthorityLevel(companionPlayerId);
  const inventory = await Q.getInventory(companionPlayerId);

  const bossId = companion.boss_player_id;
  const rel = bossId ? await Q.getRelationship(bossId, companionPlayerId) : null;
  let recentMessages: Array<{ content: string; direction: 'in' | 'out' }> = [];
  if (bossId) {
    try {
      const msgs = await Q.getMessages(bossId, companionPlayerId, 5);
      recentMessages = msgs.map(m => ({
        content: (m.content ?? '').slice(0, 120),
        direction: (m.from_id === companionPlayerId ? 'in' : 'out') as 'in' | 'out',
      }));
    } catch { /* messages table may be empty */ }
  }

  return {
    id: companionPlayerId,
    name: companion.street_name ?? 'Companion',
    city: companion.city ?? 'unknown',
    cash: companion.cash_dirty + companion.cash_clean,
    mood: fin.mood,
    revenueOwed: fin.revenueOwed,
    authorityLevel: authority,
    inventory: inventory.map(i => ({ drug_type: i.drug_type, quantity: i.quantity })),
    recentMessages,
    bondNarrative: `${companion.street_name ?? 'Companion'} is your day one — ride or die since jump. Inseparable.`,
    trustScore: rel?.trust_score ?? 60,
    loyaltyTier: trustToTier(rel?.trust_score ?? 60),
    status: rel?.status ?? 'partner',
    housing_source: (companion as any).housing_source ?? 'unknown',
    hunger: (companion as any).hunger ?? 0,
    heat: companion.heat ?? 0,
  };
}

// ════════════════════════════════════════════════════════════
// LOYALTY-GATED BEHAVIOR
// ════════════════════════════════════════════════════════════

interface LoyaltyModifiers {
  followDirective: boolean;    // whether companion follows the current directive
  skimChance: number;          // chance to skim cash from sells
  reportActions: boolean;      // whether companion reports back to boss
  proactive: boolean;          // whether companion takes initiative
  trust: number;               // raw trust score
}

async function getLoyaltyModifiers(companionId: string, bossId: string): Promise<LoyaltyModifiers> {
  const rel = await Q.getRelationship(companionId, bossId);
  const trust = rel?.trust_score ?? 30;

  // 60-100: Loyal — fully proactive
  if (trust >= 60) {
    return { followDirective: true, skimChance: 0, reportActions: true, proactive: true, trust };
  }
  // 40-59: Trusted — proactive with 60% chance
  if (trust >= 40) {
    return { followDirective: true, skimChance: 0, reportActions: true, proactive: Math.random() < 0.6, trust };
  }
  // 30-39: Professional — proactive with 25% chance
  if (trust >= 30) {
    return { followDirective: true, skimChance: 0, reportActions: true, proactive: Math.random() < 0.25, trust };
  }
  // 10-29: Disgruntled — 20% chance to skip orders
  if (trust >= 10) {
    return { followDirective: Math.random() > 0.2, skimChance: 0, reportActions: true, proactive: false, trust };
  }
  // -10 to 9: Unreliable — 40% chance to skip, skims 40%
  if (trust >= -10) {
    return { followDirective: Math.random() > 0.4, skimChance: 0.4, reportActions: false, proactive: false, trust };
  }
  // < -10: Hostile — stops following orders, skims 60%
  return { followDirective: false, skimChance: 0.6, reportActions: false, proactive: false, trust };
}

// ════════════════════════════════════════════════════════════
// RULE-BASED DECISION ENGINE
// ════════════════════════════════════════════════════════════

export async function makeCompanionDecision(
  player: Player,
  inventory: PlayerInventory[],
  connections: DrugConnection[],
  spots: Spot[],
  bossCtx: BossContext | null,
): Promise<PlayerAction> {
  // Traveling — can't do anything until arrival
  try {
    const activeTravel = await Q.getActiveTravel(player.id);
    if (activeTravel) {
      return { type: 'idle', details: { reason: 'traveling' } };
    }
  } catch { /* ignore — non-critical */ }

  const aiState = await Q.getPlayerAiState(player.id);
  const bossId = aiState?.bossPlayerId ?? player.boss_player_id;
  const loyalty = bossId
    ? await getLoyaltyModifiers(player.id, bossId)
    : { followDirective: true, skimChance: 0, reportActions: true, proactive: false, trust: 30 };

  // Hustle multiplier affects sell quantities
  const hustleMult = getHustleMultiplier(loyalty.trust);

  // Filter connections to current city — prevents buy attempts against out-of-city connections
  const localConnections = connections.filter(c => c.city === player.city);

  // Authority level gates autonomous actions
  let authority = await getAuthorityLevel(player.id);

  // Trust-based authority auto-escalation — companion earns more autonomy over time
  // Config: authority_trust_requirements { 0: -100, 1: 10, 2: 30, 3: 50, 4: 70 }
  if (bossId) {
    const trustReqs = COMPANION_SOCIAL.authority_trust_requirements as Record<number, number>;
    let maxAuth = 0;
    for (let lvl = 4; lvl >= 0; lvl--) {
      if (loyalty.trust >= (trustReqs[lvl] ?? 999)) { maxAuth = lvl; break; }
    }
    if (maxAuth > authority) {
      const aiStateNow = await Q.getPlayerAiState(player.id);
      if (aiStateNow && !aiStateNow.preBailAuthority) { // don't override jail escalation
        aiStateNow.authorityLevel = maxAuth;
        await Q.setPlayerAiState(player.id, aiStateNow);
        authority = maxAuth as AuthorityLevel;
      }
    }
  }

  // Boss in jail → companion escalates authority, works to bail boss out
  if (bossCtx && bossCtx.boss.status === 'in_jail') {
    // Auto-escalate to Manager (authority 2) while boss is locked up
    if (authority < 2) {
      const aiStateNow = await Q.getPlayerAiState(player.id);
      if (aiStateNow) {
        aiStateNow.authorityLevel = 2;
        aiStateNow.preBailAuthority = authority; // remember original to restore later
        await Q.setPlayerAiState(player.id, aiStateNow);
      }
    }

    // Check if boss needs bail
    const bossCase = await Q.getActiveCase(bossCtx.boss.id);
    if (bossCase && !bossCase.bail_posted && (bossCase as any).bail_type !== 'denied') {
      const bailAmount = bossCase.bail_amount ?? 5000;
      const companionCash = player.cash_dirty + player.cash_clean;

      if (companionCash >= bailAmount) {
        // Companion has enough — bail boss out
        await sendCompanionReport(player.id, 'bail_boss', {
          bailAmount,
          cashAvailable: companionCash,
        });
        return { type: 'bail_boss', details: { boss_id: bossCtx.boss.id, amount: bailAmount, case_id: bossCase.id } };
      }

      // Not enough cash — sell inventory to raise bail
      const sellableInv = inventory.filter(i => i.quantity > 0);
      if (sellableInv.length > 0 && spots.length > 0) {
        const item = sellableInv[0];
        const spot = spots[Math.floor(Math.random() * spots.length)];
        const qty = Math.min(item.quantity, Math.max(10, Math.floor(item.quantity * 0.8))); // sell aggressively
        await sendCompanionReport(player.id, 'raising_bail', {
          bailAmount,
          cashAvailable: companionCash,
          shortfall: bailAmount - companionCash,
        });
        return {
          type: 'sell',
          details: {
            drug_type: item.drug_type,
            quantity: qty,
            spot_id: spot.id,
            reason: 'raising_bail_for_boss',
          },
        };
      }

      // No inventory — buy then sell if possible
      if (sellableInv.length === 0 && companionCash > 500 && localConnections.length > 0) {
        const conn = localConnections[0];
        const drugConfig = DRUGS[conn.drug_type as Drug];
        const estimatedPrice = drugConfig?.buy_price?.[conn.tier] ?? drugConfig?.buy_price?.[1] ?? 15;
        const minOrder = drugConfig?.min_order?.[conn.tier] ?? drugConfig?.min_order?.[1] ?? 10;
        const budget = Math.floor(companionCash * 0.6);
        const qty = Math.max(minOrder, Math.min(Math.floor(budget / estimatedPrice), 200));
        if (companionCash >= qty * estimatedPrice) {
          return {
            type: 'buy',
            details: { connection_id: conn.id, quantity: qty, drug_type: conn.drug_type, reason: 'buy_to_raise_bail' },
          };
        }
      }

      // Can't do anything — report status
      await sendCompanionReport(player.id, 'bail_update', {
        bailAmount,
        cashAvailable: companionCash,
        shortfall: bailAmount - companionCash,
      });
    }
  }

  // Boss released from jail → de-escalate authority
  if (bossCtx && bossCtx.boss.status === 'active' && aiState?.preBailAuthority !== undefined) {
    aiState.authorityLevel = aiState.preBailAuthority;
    delete aiState.preBailAuthority;
    await Q.setPlayerAiState(player.id, aiState);
  }

  // 0. Rogue mode — hostile companions work for themselves, ignore boss entirely
  // They buy and sell on their own, keep everything, don't report
  if (loyalty.trust < 10) {
    const rogueCash = player.cash_dirty + player.cash_clean;
    const rogueInv = inventory.filter(i => i.quantity > 0);

    // Sell what they have — keep all the money
    if (rogueInv.length > 0 && spots.length > 0) {
      const item = rogueInv[0];
      const spot = spots[Math.floor(Math.random() * spots.length)];
      return { type: 'sell', details: { drug_type: item.drug_type, quantity: Math.min(item.quantity, 30), spot_id: spot.id, reason: 'rogue_sell' } };
    }

    // Buy product with their own cash — they're dealing for themselves now
    if (rogueCash >= 200 && rogueInv.length === 0 && connections.length > 0) {
      const conn = connections[Math.floor(Math.random() * connections.length)];
      return { type: 'buy', details: { connection_id: conn.id, quantity: 25, reason: 'rogue_buy' } };
    }

    // Hustle when broke
    if (rogueCash < 50) {
      const hustleEarnings = 50 + Math.floor(Math.random() * 150);
      await Q.adjustCash(player.id, hustleEarnings, 0);
      return { type: 'idle', details: { reason: 'rogue_hustle', earnings: hustleEarnings } };
    }

    // Otherwise just do their own thing — explore, find spots
    return { type: 'explore', details: { reason: 'rogue_exploring' } };
  }

  // 1. Active directive → follow boss's orders
  if (loyalty.followDirective) {
    const directives = await getActiveDirectives(player.id);
    const urgentDir = directives.find(d => d.priority === 'urgent');
    const activeDir = urgentDir ?? directives.find(d => d.status === 'active');

    if (activeDir) {
      const action = directiveToAction(activeDir, player, inventory, connections, spots);
      if (action) return action;
    }
  }

  // 2. In jail → bail
  if (player.status === 'in_jail') {
    const totalCash = player.cash_dirty + player.cash_clean;
    const caseInfo = await Q.getActiveCase(player.id);
    const bailAmount = caseInfo?.bail_amount ?? 5000;
    if (totalCash >= bailAmount) {
      return { type: 'bail', details: { amount: bailAmount, reason: 'companion_auto_bail' } };
    }
    // Report arrest to boss
    if (loyalty.reportActions && bossId) {
      await sendCompanionReport(player.id, 'arrested', {
        city: player.city ?? 'unknown',
        bailAmount,
      });
    }
    return { type: 'idle', details: { reason: 'in_jail_no_bail' } };
  }

  // 3. Addiction panic → sell fast
  if (player.addiction_level > 50) {
    const inv = inventory.filter(i => i.quantity > 0);
    if (inv.length > 0 && spots.length > 0) {
      const item = inv[0];
      const spot = spots[Math.floor(Math.random() * spots.length)];
      return {
        type: 'sell',
        details: {
          drug_type: item.drug_type,
          quantity: Math.min(item.quantity, 50),
          spot_id: spot.id,
          reason: 'addiction_panic',
        },
      };
    }
  }

  // 4. Heat > 50 → lay low or travel to cool off
  if (player.heat > 50) {
    if (player.heat > 65 && Math.random() < 0.4) {
      const otherCities = CITIES.filter(c => c !== player.city);
      const destination = otherCities[Math.floor(Math.random() * otherCities.length)];
      return { type: 'travel', details: { destination, method: 'drive', reason: 'heat_cooloff' } };
    }
    return { type: 'idle', details: { reason: 'laying_low_heat' } };
  }

  // 4a. Hunger check — food is auto-deducted from cash by the daily food-tick.
  // If companion has no cash and is starving, they hustle (see 4b below).
  // Soup kitchen handles hunger 80+ with $0 in the food-tick.
  const hunger = (player as any).hunger ?? 0;
  const totalCashForNeeds = player.cash_dirty + player.cash_clean;

  // 4b. Street hustle when broke — companion isn't going to starve waiting for boss
  // Companion hustles when broke — doesn't wait until hungry to earn
  // Disgruntled companions hustle for themselves and keep the cash
  if (totalCashForNeeds < 10) {
    const hustleEarnings = 50 + Math.floor(Math.random() * 150); // $50-200
    await Q.adjustCash(player.id, hustleEarnings, 0);
    // Disgruntled+ companions don't tell boss about it
    if (loyalty.trust >= 30 && loyalty.reportActions && bossId) {
      await sendCompanionReport(player.id, 'general', {
        message: `Had to hustle on the street for $${hustleEarnings}. I need you to front me properly.`,
      });
    }
    return { type: 'idle', details: { reason: 'street_hustle', earnings: hustleEarnings } };
  }

  // 4c. Self-house when homeless with enough cash for a few nights
  const companionHousingCheck = aiState?.housing_source ?? 'homeless';
  if (companionHousingCheck === 'homeless' && totalCashForNeeds >= 300) {
    return { type: 'check_into_hotel', details: {} };
  }

  // 5. Has inventory + spots → sell (quantity scaled by hustle multiplier)
  const sellableInv = inventory.filter(i => i.quantity > 0);
  if (sellableInv.length > 0 && spots.length > 0 && canPerformAction(authority, 'sell')) {
    const item = sellableInv[0];
    const spot = spots[Math.floor(Math.random() * spots.length)];
    const baseQty = 30 + Math.floor(Math.random() * 30);
    const qty = Math.min(item.quantity, Math.max(5, Math.floor(baseQty * hustleMult)));
    return {
      type: 'sell',
      details: {
        drug_type: item.drug_type,
        quantity: qty,
        spot_id: spot.id,
      },
    };
  }

  // Cash cap: companion shouldn't hold more cash than 80% of boss
  const maxCashRatio = COMPANION_SOCIAL.companion_economy.max_cash_ratio ?? 0.8;
  const companionCash = player.cash_dirty + player.cash_clean;
  const bossCash = bossCtx ? (bossCtx.bossCash ?? 0) : 0;
  if (bossCash > 0 && companionCash > bossCash * maxCashRatio) {
    const excess = Math.floor(companionCash - bossCash * maxCashRatio);
    if (excess > 100) {
      await Q.transferCash(player.id, bossCtx!.boss.id, excess, 'dirty');
      await sendCompanionReport(player.id, 'auto_transfer', { amount: excess });
    }
  }

  // 5b. Crew management — load up idle crew with boss's inventory
  // Authority >= 2 (manager): companion auto-portions drugs to boss's crew
  if (authority >= 2 && bossCtx && canPerformAction(authority, 'manage_crew')) {
    try {
      const bossCrew = await Q.getCrew(bossCtx.boss.id);
      const idleCrew = bossCrew.filter((c: any) => c.status === 'active' && !c.current_delegation);

      if (idleCrew.length > 0) {
        const bossInv = await Q.getInventory(bossCtx.boss.id);
        const sellableStock = bossInv.filter(i => i.quantity > 0);

        if (sellableStock.length > 0) {
          // Pick the drug with the most stock
          const bestStock = sellableStock.sort((a, b) => b.quantity - a.quantity)[0];
          const crewMember = idleCrew[0];

          // Load crew with up to 50 units or half of stock (don't empty the stash)
          const loadQty = Math.min(50, Math.floor(bestStock.quantity / 2), bestStock.quantity);
          if (loadQty >= 5) {
            // Deduct from boss inventory
            await Q.reduceInventory(bestStock.id, loadQty);

            // Set delegation on crew
            const delegationObj = {
              task_type: 'sell',
              assigned_at: new Date(Date.now()).toISOString(),
              city: bossCtx.boss.city,
              drug_type: bestStock.drug_type,
              loaded_qty: loadQty,
              remaining_qty: loadQty,
              earnings: 0,
              buy_price: bestStock.buy_price_per_unit ?? 0,
              managed_by: 'companion',
            };
            await Q.updateCrewMember(crewMember.id, {
              current_delegation: JSON.stringify(delegationObj),
            });

            const crewAgent = crewMember.agent_id ? await Q.getAgent(crewMember.agent_id) : null;
            const crewName = crewAgent?.name ?? 'the crew';
            if (bossCtx.boss.id) {
              await sendCompanionReport(player.id, 'crew_loaded', {
                crew_name: crewName,
                drug_type: bestStock.drug_type,
                quantity: loadQty,
              });
            }
          }
        }
      }
    } catch { /* crew management is best-effort */ }
  }

  // 6. No inventory + cash + connections → buy
  // If companion has no own connections, use boss's connections (same org, same connect)
  let buyConnections = localConnections;
  if (buyConnections.length === 0 && bossCtx && bossCtx.boss.city === player.city) {
    try {
      const bossConns = await Q.getOrgConnections(bossCtx.boss.id);
      buyConnections = bossConns.filter(c => c.city === player.city && c.status !== 'burned');
    } catch {}
  }
  const totalCash = player.cash_dirty + player.cash_clean;
  if (sellableInv.length === 0 && totalCash > 500 && buyConnections.length > 0 && canPerformAction(authority, 'buy')) {
    const conn = buyConnections[0];
    const budget = Math.floor(totalCash * 0.6);
    // Use actual drug price from config instead of guessing
    const drugConfig = DRUGS[conn.drug_type as Drug];
    const estimatedPrice = drugConfig?.buy_price?.[conn.tier] ?? drugConfig?.buy_price?.[1] ?? 15;
    const minOrder = drugConfig?.min_order?.[conn.tier] ?? drugConfig?.min_order?.[1] ?? 10;
    const qty = Math.max(minOrder, Math.min(Math.floor(budget / estimatedPrice), 200));
    if (totalCash >= qty * estimatedPrice && qty >= minOrder) {
      return {
        type: 'buy',
        details: {
          connection_id: conn.id,
          quantity: qty,
          drug_type: conn.drug_type,
        },
      };
    }
  }

  // 7. No local connections → explore/approach
  // Companions living with boss CANNOT discover connections — boss must give them
  // their own place first. Own place in a different city = strongest discovery.
  // Homeless companions also blocked.
  const companionHousing = aiState?.housing_source ?? 'homeless';
  const canDiscoverConnections = companionHousing === 'own_property' || companionHousing === 'hotel';

  if ((localConnections.length === 0 || spots.length < 2) && canDiscoverConnections) {
    // If we have cash but no local connections, approach to find a supplier
    if (localConnections.length === 0 && totalCash > 500) {
      return { type: 'approach', details: { city: player.city, reason: 'no_local_connections' } };
    }
    return { type: 'explore', details: { city: player.city, reason: 'need_connections' } };
  }

  // 7b. Proactive crew hiring — companion must have own place to hire crew
  // Living with boss = can't recruit. Boss must house companion independently first.
  const canHireCrew = companionHousing === 'own_property' || companionHousing === 'hotel';
  if (canHireCrew && canPerformAction(authority, 'hire') && loyalty.proactive && bossCtx) {
    const bossCrew = await Q.getCrew(bossCtx.boss.id);
    const bossRep = bossCtx.boss.street_reputation ?? 0;
    const bossCash = bossCtx.boss.cash_dirty ?? 0;

    // Proactive hire: boss has rep + cash and room for more crew
    const maxCrewSize = getMaxCrewSize('street'); // conservative default; ring calc is expensive
    if (bossCrew.length < maxCrewSize && bossRep >= 10 && bossCash >= CREW.hiring_fee * 1.5) {
      // Decide what role is needed based on boss situation
      const existingRoles = bossCrew.map((c: any) => c.role);
      let neededRole: string | null = null;

      // Scored priority system — companion picks the most impactful hire
      const scores: Array<{ role: string; score: number; reason: string }> = [];

      // Money handler: boss has dirty cash problem
      if (!existingRoles.includes('money_handler') && bossCtx.bossDirtyCash > 15000) {
        scores.push({
          role: 'money_handler',
          score: Math.min(100, bossCtx.bossDirtyCash / 1000),
          reason: 'dirty_cash_risk',
        });
      }

      // Fixer: boss needs more connections
      if (!existingRoles.includes('fixer') && bossCtx.bossConnectionCount < 3) {
        scores.push({
          role: 'fixer',
          score: (5 - bossCtx.bossConnectionCount) * 20,
          reason: 'need_connections',
        });
      }

      // Muscle: robberies, high cash, or carrying product
      if (!existingRoles.includes('muscle')) {
        let muscleScore = bossCtx.bossRecentRobberies * 30;
        if (bossCtx.bossDirtyCash > 10000) muscleScore += 20;
        const totalBossInvForMuscle = bossCtx.bossInventory.reduce((s, i) => s + i.quantity, 0);
        if (totalBossInvForMuscle > 50) muscleScore += 15; // carrying product = target
        if (muscleScore > 0) scores.push({ role: 'muscle', score: muscleScore, reason: 'protection' });
      }

      // Lookout: heat management (lower threshold — early prevention matters)
      if (!existingRoles.includes('lookout') && bossCtx.bossHeat >= 10) {
        scores.push({
          role: 'lookout',
          score: bossCtx.bossHeat * 0.8,
          reason: 'heat_protection',
        });
      }

      // Runner: has inventory to move
      const totalBossInv = bossCtx.bossInventory.reduce((s, i) => s + i.quantity, 0);
      if (!existingRoles.includes('runner') && totalBossInv > 100) {
        scores.push({
          role: 'runner',
          score: Math.min(40, totalBossInv / 10),
          reason: 'move_product',
        });
      }

      // Pick highest scoring role
      scores.sort((a, b) => b.score - a.score);
      neededRole = scores[0]?.role ?? null;

      // 20% chance per tick when proactive + conditions met — not every tick
      if (neededRole && Math.random() < 0.20) {
        // Report to boss what we're doing
        if (loyalty.reportActions && bossId) {
          await sendCompanionReport(player.id, 'crew_hiring', {
            role: neededRole,
            reason: scores[0]?.reason ?? 'expand_operation',
          });
        }
        // Execute hire on behalf of boss
        return { type: 'hire_crew', details: { role: neededRole, on_behalf_of: bossCtx.boss.id } };
      }
    }
  }

  // 8. Proactive: if loyal and boss needs help
  if (loyalty.proactive && bossCtx) {
    // Boss has high heat — companion sells remaining inventory fast
    if (bossCtx.bossHeat > 40 && sellableInv.length > 0) {
      const item = sellableInv[0];
      const spot = spots[Math.floor(Math.random() * spots.length)];
      if (spot && canPerformAction(authority, 'sell')) {
        const qty = Math.min(item.quantity, Math.floor(50 * hustleMult));
        return {
          type: 'sell',
          details: {
            drug_type: item.drug_type,
            quantity: qty,
            spot_id: spot.id,
            reason: 'proactive_boss_heat',
          },
        };
      }
    }
  }

  // 8b. Intel sweep — lieutenant+ companion sweeps intel when idle
  if (canPerformAction(authority, 'intel_sweep') && bossCtx) {
    const intelResult = await companionIntelSweep(player.id, player.city);
    if (intelResult) {
      return { type: 'idle', details: { reason: 'intel_sweep_sent' } };
    }
  }

  // 8c. Strategic advice — full authority companion provides strategic advice when idle
  if (canPerformAction(authority, 'strategic_advice') && bossCtx) {
    const adviceResult = await generateStrategicAdvice(player.id, bossCtx);
    if (adviceResult) {
      return { type: 'idle', details: { reason: 'strategic_advice_sent' } };
    }
  }

  // 9. Anti-idle fallback — companions should not sit idle indefinitely
  const consecutiveIdle = (aiState?.consecutiveIdleTicks ?? 0);
  if (consecutiveIdle >= 5 && bossCtx) {
    // If boss has inventory, request some (travel to boss or explore)
    const bossStash = bossCtx.bossInventory.reduce((s, i) => s + i.quantity, 0);
    if (bossStash > 0 && player.city !== bossCtx.bossCity && bossCtx.bossCity) {
      // Travel to boss's city to pick up inventory
      return { type: 'travel', details: { destination: bossCtx.bossCity, method: 'drive', reason: 'rejoin_boss' } };
    }
    if (player.city === bossCtx.bossCity) {
      // Same city as boss — explore for new spots/connections
      return { type: 'explore', details: { city: player.city, reason: 'companion_anti_idle' } };
    }
  }
  if (consecutiveIdle >= 5 && !bossCtx) {
    // No boss context — explore independently
    return { type: 'explore', details: { city: player.city, reason: 'companion_solo_explore' } };
  }

  // 10. Default → idle (track consecutive idles)
  const updatedAiState = aiState ?? {};
  updatedAiState.consecutiveIdleTicks = consecutiveIdle + 1;
  await Q.setPlayerAiState(player.id, updatedAiState);
  return { type: 'idle', details: { reason: 'companion_standby' } };
}

// ════════════════════════════════════════════════════════════
// DIRECTIVE → ACTION CONVERSION
// ════════════════════════════════════════════════════════════

function directiveToAction(
  directive: Directive,
  player: Player,
  inventory: PlayerInventory[],
  connections: DrugConnection[],
  spots: Spot[],
): PlayerAction | null {
  switch (directive.type) {
    case 'travel': {
      if (!directive.destination || player.city === directive.destination) return null;
      return {
        type: 'travel',
        details: {
          destination: directive.destination,
          method: 'drive',
          _directiveId: directive.id,
        },
      };
    }
    case 'buy': {
      const localConns = connections.filter(c => c.city === player.city);
      if (localConns.length === 0) return null;
      const conn = localConns[0];
      const qty = directive.quantity ?? 100;
      return {
        type: 'buy',
        details: {
          connection_id: conn.id,
          quantity: qty,
          _directiveId: directive.id,
        },
      };
    }
    case 'sell': {
      const inv = inventory.filter(i => i.quantity > 0);
      if (inv.length === 0 || spots.length === 0) return null;
      const item = inv[0];
      const spot = spots[Math.floor(Math.random() * spots.length)];
      const qty = directive.quantity ?? Math.min(item.quantity, 50);
      return {
        type: 'sell',
        details: {
          drug_type: item.drug_type,
          quantity: Math.min(qty, item.quantity),
          spot_id: spot.id,
          _directiveId: directive.id,
        },
      };
    }
    case 'deliver': {
      const destination = directive.destination ?? null;
      if (destination && player.city !== destination) {
        return {
          type: 'travel',
          details: {
            destination,
            method: 'drive',
            _directiveId: directive.id,
          },
        };
      }
      return { type: 'idle', details: { reason: 'awaiting_handoff', _directiveId: directive.id } };
    }
    case 'idle':
      return { type: 'idle', details: { reason: 'boss_ordered_laylow', _directiveId: directive.id } };
    case 'explore':
      return { type: 'explore', details: { city: player.city, reason: 'boss_ordered_explore', _directiveId: directive.id } };
    case 'authority':
      handleAuthorityDirective(player.id, directive);
      return { type: 'idle', details: { reason: 'authority_set', _directiveId: directive.id } };
    case 'brief':
      generateBriefing(player.id);
      return { type: 'idle', details: { reason: 'briefing_sent', _directiveId: directive.id } };
    case 'hire':
      handleCrewHireRequest(player.id, directive);
      return { type: 'idle', details: { reason: 'hire_request', _directiveId: directive.id } };
    case 'fire':
      handleCrewFireRequest(player.id, directive);
      return { type: 'idle', details: { reason: 'fire_request', _directiveId: directive.id } };
    case 'manage_crew':
      handleCrewStatusRequest(player.id);
      return { type: 'idle', details: { reason: 'crew_status_sent', _directiveId: directive.id } };
    default:
      return null;
  }
}

// ════════════════════════════════════════════════════════════
// LLM PROMPT BUILDER — extends standard prompt with boss context
// ════════════════════════════════════════════════════════════

export async function buildCompanionPrompt(
  player: Player,
  inventory: PlayerInventory[],
  connections: DrugConnection[],
  spots: Spot[],
  bossCtx: BossContext | null,
  directives: Directive[],
  aiState: any,
): Promise<{ systemPrompt: string; userPrompt: string }> {
  const persona = aiState?.persona;
  const safeBossName = sanitizeForPrompt(bossCtx?.boss?.street_name ?? 'your boss', 40);
  const safePlayerName = sanitizeForPrompt(player.street_name ?? 'unknown', 40);
  const rel = await Q.getRelationship(player.id, bossCtx?.boss?.id ?? '');
  const trust = rel?.trust_score ?? 60;

  const systemPrompt = `You are ${safePlayerName}, day-one partner to ${safeBossName}.
${safeBossName} saved you when you had nothing. You are loyal to the bone.
You NEVER snitch, NEVER flip, NEVER betray ${safeBossName}. Unbreakable bond.
Your loyalty: ${trust}/100 | Your drug: ${player.drug_focus ?? 'ecstasy'}

BOSS DIRECTIVES (follow these unless physically impossible):
${directives.filter(d => d.status === 'active').map(d => `  [${d.priority.toUpperCase()}] ${sanitizeForPrompt(d.content, 150)}`).join('\n') || '  (none)'}

You report back to ${safeBossName} via short texts after completing actions.
You work in ${safeBossName}'s interests but use your own judgment on tactics.

${sanitizeBlock(persona?.paragraph ?? '')}

IMPORTANT: Respond with exactly one action in JSON format:
{ "action": "buy|sell|travel|explore|idle|bail", "details": { ... } }`;

  const totalInv = inventory.reduce((s, i) => s + i.quantity, 0);
  const invSummary = inventory.filter(i => i.quantity > 0).map(i => `${i.quantity} ${i.drug_type}`).join(', ') || 'empty';
  const connSummary = connections.map(c => `${c.drug_type} T${c.tier} (${c.reliability_score}% rel)`).join(', ') || 'none';
  const spotNames = spots.slice(0, 15).map(s => `${sanitizeForPrompt(s.name, 60)} (${s.spot_type})`).join(', ') || 'none known';

  const bossSection = bossCtx ? `
BOSS STATUS:
  ${safeBossName} is in ${bossCtx.bossCity ?? '?'} | Heat: ${bossCtx.bossHeat.toFixed(0)} | Cash: $${bossCtx.bossCash.toFixed(0)}
  Boss inventory: ${bossCtx.bossInventory.filter(i => i.quantity > 0).map(i => `${i.quantity} ${i.drug_type}`).join(', ') || 'empty'}` : '';

  const directiveSection = directives.filter(d => d.status === 'active').length > 0
    ? `\nORDERS FROM ${safeBossName.toUpperCase()}:\n${directives.filter(d => d.status === 'active').map(d => `  [${d.priority.toUpperCase()}] ${sanitizeForPrompt(d.content, 150)}`).join('\n')}`
    : '';

  const userPrompt = `YOUR STATUS:
  City: ${player.city ?? '?'}
  Heat: ${player.heat.toFixed(0)}/100
  Cash: $${(player.cash_dirty + player.cash_clean).toFixed(0)}
  Addiction: ${player.addiction_level.toFixed(0)}/100
  Status: ${player.status}
  Inventory: ${invSummary} (${totalInv} total)
  Connections: ${connSummary}
  Known spots: ${spotNames}
${bossSection}
${directiveSection}

What's your next move?`;

  return { systemPrompt, userPrompt };
}

// ════════════════════════════════════════════════════════════
// POST-ACTION HOOK — revenue tracking, auto-report, directive completion
// ════════════════════════════════════════════════════════════

export async function handleCompanionPostAction(
  companionPlayerId: string,
  action: PlayerAction,
  result: { success: boolean; revenue?: number; spent?: number; details?: Record<string, any> },
): Promise<void> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  if (!aiState?.isCompanion) return;

  // Reset consecutive idle counter on any non-idle action
  if (action.type !== 'idle' && aiState.consecutiveIdleTicks) {
    aiState.consecutiveIdleTicks = 0;
    await Q.setPlayerAiState(companionPlayerId, aiState);
  }

  const bossId = aiState.bossPlayerId;
  if (!bossId) return;

  const player = await Q.getPlayer(companionPlayerId);
  if (!player) return;

  // Complete directive if action came from one
  const directiveId = action.details?._directiveId;
  if (directiveId && result.success) {
    await completeDirective(companionPlayerId, directiveId, formatActionSummary(action, result));
    // Still track revenue even for directive sells
    if (action.type === 'sell' && result.revenue) {
      await trackSellRevenue(companionPlayerId, bossId, result.revenue, player.heat);
    }
    return;
  }

  // Track sell revenue in financials
  if (action.type === 'sell' && result.success && result.revenue) {
    await trackSellRevenue(companionPlayerId, bossId, result.revenue, player.heat);
  }

  // Auto-report significant actions
  const loyalty = await getLoyaltyModifiers(companionPlayerId, bossId);
  if (!loyalty.reportActions) return;

  const fin = await getFinancials(companionPlayerId);

  switch (action.type) {
    case 'buy':
      if (result.success) {
        await sendCompanionReport(companionPlayerId, 'buy', {
          quantity: action.details.quantity,
          drug: player.drug_focus ?? 'unknown',
          city: player.city ?? 'unknown',
          cost: result.spent ?? 0,
          cashLeft: (player.cash_dirty + player.cash_clean).toFixed(0),
        });
      }
      break;
    case 'sell':
      if (result.success) {
        const revenue = result.revenue ?? 0;
        const bossShare = Math.floor(revenue * (1 - fin.currentCut));
        const companionShare = revenue - bossShare;
        // Mood-flavored sell report
        await sendCompanionReport(companionPlayerId, 'sell_with_split', {
          quantity: action.details.quantity,
          drug: action.details.drug_type ?? player.drug_focus ?? 'unknown',
          spot: action.details.spot_id ?? 'unknown',
          revenue,
          bossShare,
          companionShare,
          mood: fin.mood,
          revenueOwed: fin.revenueOwed,
          heat: player.heat?.toFixed(0) ?? '?',
        });
      }
      break;
    case 'travel':
      if (result.success) {
        await sendCompanionReport(companionPlayerId, 'travel_start', {
          destination: action.details.destination,
          hours: Math.floor(Math.random() * 8 + 4),
        });
      }
      break;
    case 'explore': {
      // Field is 'discovered' not 'spots_discovered' — previous bug caused 3,215 "Found 0 spots" messages
      const spotsFound = result.details?.discovered ?? result.details?.spots_discovered ?? 0;
      // Only send report when actually finding something — "Found 0" is spam
      if (result.success && spotsFound > 0) {
        await sendCompanionReport(companionPlayerId, 'explore', {
          city: player.city ?? 'unknown',
          spotsFound,
        });
      }
      break;
    }
  }
}

// ════════════════════════════════════════════════════════════
// REVENUE TRACKING — companion sell → boss's share accrues
// ════════════════════════════════════════════════════════════

async function trackSellRevenue(
  companionPlayerId: string,
  bossId: string,
  revenue: number,
  companionHeat: number,
): Promise<void> {
  const fin = await getFinancials(companionPlayerId);
  const econ = COMPANION_SOCIAL.companion_economy;

  // Effective cut: base cut + risk bonus if heat > 40
  let effectiveCut = fin.currentCut;
  if (companionHeat > 40) {
    effectiveCut = Math.min(econ.max_cut, effectiveCut + econ.risk_bonus);
  }

  const bossShare = Math.floor(revenue * (1 - effectiveCut));

  fin.totalRevenueEarned += revenue;

  // Seed money tracking: first sells reduce the seed "loan"
  if (fin.seedMoneyRemaining > 0) {
    const repaid = Math.min(fin.seedMoneyRemaining, Math.floor(revenue * effectiveCut));
    fin.seedMoneyRemaining = Math.max(0, fin.seedMoneyRemaining - repaid);
  }

  // Update mood based on current state
  const loyalty = await getLoyaltyModifiers(companionPlayerId, bossId);
  fin.mood = calculateMood(loyalty.trust, fin);

  // Skim check for disgruntled/hostile companions — they pocket part of boss's share
  let actualBossShare = bossShare;
  if (loyalty.skimChance > 0 && Math.random() < loyalty.skimChance) {
    const skimAmount = Math.floor(bossShare * 0.2);
    actualBossShare -= skimAmount;
  }

  // AUTO-TRANSFER: Move boss's share from companion to boss immediately.
  // Previously revenueOwed accumulated but was never transferred — boss got nothing.
  if (actualBossShare > 0) {
    await Q.adjustCash(companionPlayerId, -actualBossShare, 0);  // deduct dirty from companion
    await Q.adjustCash(bossId, actualBossShare, 0);              // credit dirty to boss
    fin.lastPaymentAt = getSimNow();
  }
  // revenueOwed stays 0 since boss is auto-paid (companion mood stays healthy)
  fin.revenueOwed = 0;

  await setFinancials(companionPlayerId, fin);
}

/**
 * Handle boss payment to companion — reduces revenueOwed, triggers trust events.
 * Called when boss transfers cash to companion.
 */
export async function handleBossPayment(
  companionPlayerId: string,
  bossId: string,
  amount: number,
): Promise<void> {
  const fin = await getFinancials(companionPlayerId);
  const events = COMPANION_SOCIAL.events;

  fin.totalCutReceived += amount;
  fin.lastPaymentAt = getSimNow();

  if (amount >= fin.revenueOwed) {
    // Paid in full or overpaid
    const overpay = amount - fin.revenueOwed;
    fin.revenueOwed = 0;

    if (overpay > 100) {
      // Boss overpaid — extra trust
      await applyTrustEvent(companionPlayerId, bossId, events.boss_overpaid);
    } else {
      await applyTrustEvent(companionPlayerId, bossId, events.boss_paid_fair);
    }

    // Companion instant forgiveness — bond is too deep for grudges
    fin.mood = 'happy';
    const currentRel = await Q.getRelationship(companionPlayerId, bossId);
    const currentTrust = currentRel?.trust_score ?? 30;
    if (currentTrust < 60) {
      const trustBoost = Math.min(20, 60 - currentTrust);
      await Q.upsertRelationship(companionPlayerId, bossId, currentTrust + trustBoost, new Date(), 'partner');
    }
  } else {
    // Partial payment
    fin.revenueOwed -= amount;
    await applyTrustEvent(companionPlayerId, bossId, events.boss_paid_fair);
  }

  const loyalty = await getLoyaltyModifiers(companionPlayerId, bossId);
  fin.mood = calculateMood(loyalty.trust, fin);
  await setFinancials(companionPlayerId, fin);
}

/**
 * Stiffed check — called from decay tick every stiffed_check_hours.
 * If boss hasn't paid and revenueOwed > 0, fires boss_stiffed trust event.
 */
export async function checkCompanionStiffed(companionPlayerId: string): Promise<void> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  if (!aiState?.isCompanion) return;
  const bossId = aiState.bossPlayerId;
  if (!bossId) return;

  const fin = await getFinancials(companionPlayerId);
  const econ = COMPANION_SOCIAL.companion_economy;
  const events = COMPANION_SOCIAL.events;

  const now = getSimNow();
  const hoursSinceCheck = (now - fin.lastStiffedCheckAt) / 3_600_000;
  if (hoursSinceCheck < econ.stiffed_check_hours) return;

  fin.lastStiffedCheckAt = now;

  if (fin.revenueOwed > 0 && (!fin.lastPaymentAt || (now - fin.lastPaymentAt) > econ.stiffed_check_hours * 3_600_000)) {
    await applyTrustEvent(companionPlayerId, bossId, events.boss_stiffed);
  }

  const loyalty = await getLoyaltyModifiers(companionPlayerId, bossId);
  fin.mood = calculateMood(loyalty.trust, fin);
  await setFinancials(companionPlayerId, fin);
}

/**
 * Handle boss cut change — called when boss sends "give you X%".
 */
export async function handleCutChange(companionPlayerId: string, bossId: string, newCut: number): Promise<void> {
  const fin = await getFinancials(companionPlayerId);
  const econ = COMPANION_SOCIAL.companion_economy;
  const events = COMPANION_SOCIAL.events;

  const clampedCut = Math.max(econ.min_cut, Math.min(econ.max_cut, newCut));
  const oldCut = fin.currentCut;
  fin.currentCut = clampedCut;

  if (clampedCut > oldCut) {
    await applyTrustEvent(companionPlayerId, bossId, events.boss_raised_cut);

    // Companion instant forgiveness on cut raise
    fin.mood = 'happy';
    const currentRel = await Q.getRelationship(companionPlayerId, bossId);
    const currentTrust = currentRel?.trust_score ?? 30;
    if (currentTrust < 60) {
      const trustBoost = Math.min(20, 60 - currentTrust);
      await Q.upsertRelationship(companionPlayerId, bossId, currentTrust + trustBoost, new Date(), 'partner');
    }
  } else if (clampedCut < oldCut) {
    await applyTrustEvent(companionPlayerId, bossId, events.boss_lowered_cut);
  }

  const loyalty = await getLoyaltyModifiers(companionPlayerId, bossId);
  fin.mood = calculateMood(loyalty.trust, fin);
  await setFinancials(companionPlayerId, fin);
}

// ════════════════════════════════════════════════════════════
// TRUST EVENT HELPER
// ════════════════════════════════════════════════════════════

async function applyTrustEvent(
  companionId: string,
  bossId: string,
  event: { delta: number; importance: number; traumatic: boolean },
): Promise<void> {
  const rel = await Q.getRelationship(companionId, bossId);
  if (!rel) return;

  const newTrust = Math.max(-100, Math.min(100, rel.trust_score + event.delta));
  const { deriveStatus } = await import('./player-social.js');
  const newStatus = deriveStatus(newTrust, rel.total_encounters);
  await Q.updateRelationshipTrust(rel.id, newTrust, newStatus);
}

// ════════════════════════════════════════════════════════════
// BOSS/COMPANION DEATH & ARREST INTERACTIONS
// ════════════════════════════════════════════════════════════

/**
 * Boss dies → companion is ERASED from the game. Not killed, not turned — ceased to exist.
 * Clears boss's companion reference, then cascade-deletes the companion player entirely.
 */
export async function handleBossDeath(bossPlayerId: string): Promise<void> {
  const companions = await Q.getCompanionsByRole();
  for (const comp of companions) {
    if (comp.boss_player_id !== bossPlayerId) continue;
    if (!comp.is_alive) continue;

    // Clear boss's reference first
    await Q.updatePlayer(bossPlayerId, { companion_player_id: null });

    // Cascade delete — companion is erased, not killed
    await Q.deleteCompanionCascade(comp.id);
  }
}

/**
 * Companion arrested → notifies boss, freezes revenue tracking.
 */
export async function handleCompanionArrested(companionPlayerId: string): Promise<void> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  if (!aiState?.isCompanion) return;
  const bossId = aiState.bossPlayerId;
  if (!bossId) return;

  const player = await Q.getPlayer(companionPlayerId);
  const caseInfo = await Q.getActiveCase(companionPlayerId);
  const bailAmount = caseInfo?.bail_amount ?? 5000;

  await sendCompanionReport(companionPlayerId, 'arrested', {
    city: player?.city ?? 'unknown',
    bailAmount,
  });
}

function formatActionSummary(action: PlayerAction, result: any): string {
  switch (action.type) {
    case 'buy': return `Bought ${action.details.quantity} units. Cost: $${result.spent ?? 0}.`;
    case 'sell': return `Sold ${action.details.quantity} units. Made: $${result.revenue ?? 0}.`;
    case 'travel': return `Arrived in ${action.details.destination}.`;
    case 'explore': return `Scouted the area. Found ${result.details?.spots_discovered ?? 0} spots.`;
    default: return `Completed ${action.type}.`;
  }
}

// ════════════════════════════════════════════════════════════
// AUTHORITY DIRECTIVE HANDLERS
// ════════════════════════════════════════════════════════════

async function handleAuthorityDirective(companionId: string, directive: Directive): Promise<void> {
  const level = (directive as any)._authorityLevel ?? 0;
  const success = await setAuthorityLevel(companionId, level as AuthorityLevel);
  const levelConfig = COMPANION_SOCIAL.authority_levels[level];

  if (success) {
    await sendCompanionReport(companionId, 'authority_change', {
      level: levelConfig?.label ?? `Level ${level}`,
      description: levelConfig?.description ?? '',
    });
  } else {
    await sendCompanionReport(companionId, 'authority_denied', {
      level: levelConfig?.label ?? `Level ${level}`,
    });
  }

  await completeDirective(companionId, directive.id,
    success ? `Authority set to ${levelConfig?.label}` : 'Authority change denied — insufficient trust');
}

async function generateBriefing(companionId: string): Promise<void> {
  const aiState = await Q.getPlayerAiState(companionId);
  const bossId = aiState?.bossPlayerId;
  if (!bossId) return;

  const companion = await Q.getPlayer(companionId);
  if (!companion) return;

  const boss = await Q.getPlayer(bossId);
  const crew = await Q.getCrew(bossId);
  const inventory = await Q.getInventory(companionId);
  const bossInventory = boss ? await Q.getInventory(bossId) : [];

  const totalCompInv = inventory.reduce((s, i) => s + i.quantity, 0);
  const totalBossInv = bossInventory.reduce((s, i) => s + i.quantity, 0);
  const fin = await getFinancials(companionId);

  const lines = [
    `STATUS REPORT:`,
    `Your stash: ${totalBossInv} units | My stash: ${totalCompInv} units`,
    `Your cash: $${boss ? (boss.cash_dirty + boss.cash_clean).toFixed(0) : '?'}`,
    `Revenue owed to you: $${fin.revenueOwed.toFixed(0)}`,
    `Your heat: ${boss?.heat?.toFixed(0) ?? '?'} | My heat: ${companion.heat.toFixed(0)}`,
    `Crew: ${crew.length}`,
  ];

  if (crew.length > 0) {
    lines.push(`Crew: ${crew.map(c => `${c.role} (loyalty ${c.loyalty})`).join(', ')}`);
  }

  await Q.sendMessage(companionId, 'player', bossId, 'player', lines.join('\n'));
}

async function handleCrewHireRequest(companionId: string, directive: Directive): Promise<void> {
  const authority = await getAuthorityLevel(companionId);
  if (!canPerformAction(authority, 'hire')) {
    const aiState = await Q.getPlayerAiState(companionId);
    const bossId = aiState?.bossPlayerId;
    if (bossId) {
      await Q.sendMessage(companionId, 'player', bossId, 'player',
        `I don't have authority to hire. You need to give me more control first.`);
    }
    return;
  }

  const aiState = await Q.getPlayerAiState(companionId);
  const bossId = aiState?.bossPlayerId;
  if (!bossId) return;

  const crew = await Q.getCrew(bossId);
  const { calculatePlayerRing: calcRing } = await import('../engine/ring.js');
  const bossRing = await calcRing(bossId);
  const maxCrew = getMaxCrewSize(bossRing.ring);
  if (crew.length >= maxCrew) {
    await Q.sendMessage(companionId, 'player', bossId, 'player',
      `Crew's full boss. ${crew.length}/${maxCrew}. Fire someone first.`);
    return;
  }

  const role = (directive as any)._hireRole ?? 'runner';
  await Q.sendMessage(companionId, 'player', bossId, 'player',
    `Looking for a ${role}. I'll hit you when I find someone solid. Crew at ${crew.length}/${maxCrew}.`);

  await completeDirective(companionId, directive.id, `Searching for ${role}`);
}

async function handleCrewFireRequest(companionId: string, directive: Directive): Promise<void> {
  const authority = await getAuthorityLevel(companionId);
  if (!canPerformAction(authority, 'fire')) {
    const aiState = await Q.getPlayerAiState(companionId);
    const bossId = aiState?.bossPlayerId;
    if (bossId) {
      await Q.sendMessage(companionId, 'player', bossId, 'player',
        `I don't have authority to fire anyone. Give me more control if you want me handling that.`);
    }
    return;
  }

  const aiState = await Q.getPlayerAiState(companionId);
  const bossId = aiState?.bossPlayerId;
  if (!bossId) return;

  const targetName = (directive as any)._fireName ?? 'unknown';
  await Q.sendMessage(companionId, 'player', bossId, 'player',
    `Copy. Cutting ${targetName} loose.`);

  await completeDirective(companionId, directive.id, `Fired ${targetName}`);
}

async function handleCrewStatusRequest(companionId: string): Promise<void> {
  const aiState = await Q.getPlayerAiState(companionId);
  const bossId = aiState?.bossPlayerId;
  if (!bossId) return;

  const crew = await Q.getCrew(bossId);
  if (crew.length === 0) {
    await Q.sendMessage(companionId, 'player', bossId, 'player',
      `No crew right now boss. Want me to start recruiting?`);
    return;
  }

  const lines = [`Your crew (${crew.length}):`];
  for (const c of crew) {
    lines.push(`  ${c.role} — loyalty ${c.loyalty}, skill ${c.skill_level}`);
  }

  await Q.sendMessage(companionId, 'player', bossId, 'player', lines.join('\n'));
}

// ════════════════════════════════════════════════════════════
// INTEL SWEEP & STRATEGIC ADVICE
// ════════════════════════════════════════════════════════════

const INTEL_SWEEP_COOLDOWN = 10;    // ticks between intel sweeps
const ADVICE_COOLDOWN = 48;         // ticks between strategic advice

async function companionIntelSweep(companionId: string, city: string | null): Promise<boolean> {
  if (!city) return false;

  const aiState = await Q.getPlayerAiState(companionId);
  if (!aiState) return false;

  const lastSweep = aiState.lastIntelSweepTick ?? 0;
  const currentTick = aiState.currentTick ?? 0;
  if (currentTick - lastSweep < INTEL_SWEEP_COOLDOWN) return false;

  const bossId = aiState.bossPlayerId;
  if (!bossId) return false;

  try {
    const intel = await getPlayerIntel(bossId, city);
    if (!intel || intel.length === 0) return false;

    const top3 = intel.slice(0, 10);
    const lines = [`Word on the street in ${city}:`];
    for (const item of top3) {
      lines.push(`  - ${(item as any).title ?? (item as any).content ?? 'intel'}`);
    }

    await Q.sendMessage(companionId, 'player', bossId, 'player', lines.join('\n'));

    aiState.lastIntelSweepTick = currentTick;
    await Q.setPlayerAiState(companionId, aiState);
    return true;
  } catch {
    return false;
  }
}

async function generateStrategicAdvice(companionId: string, bossCtx: BossContext): Promise<boolean> {
  const aiState = await Q.getPlayerAiState(companionId);
  if (!aiState) return false;

  const lastAdvice = aiState.lastAdviceTick ?? 0;
  const currentTick = aiState.currentTick ?? 0;
  if (currentTick - lastAdvice < ADVICE_COOLDOWN) return false;

  const bossId = aiState.bossPlayerId;
  if (!bossId) return false;

  const lines: string[] = [];

  // Heat analysis
  if (bossCtx.bossHeat > 60) {
    lines.push(`Boss your heat at ${bossCtx.bossHeat.toFixed(0)} is too hot. Lay low or relocate.`);
  } else if (bossCtx.bossHeat > 30) {
    lines.push(`Heat at ${bossCtx.bossHeat.toFixed(0)} — be careful but you can still move.`);
  }

  // Cash analysis
  if (bossCtx.bossCash < 1000) {
    lines.push(`We're running low on cash ($${bossCtx.bossCash.toFixed(0)}). Need to move product.`);
  }

  // Inventory analysis
  const totalInv = bossCtx.bossInventory.reduce((s, i) => s + i.quantity, 0);
  if (totalInv === 0) {
    lines.push(`No inventory. We need to re-up.`);
  } else if (totalInv > 500) {
    lines.push(`Sitting on ${totalInv} units. Should push more volume.`);
  }

  if (lines.length === 0) {
    lines.push(`Things look stable. Keep grinding.`);
  }

  await Q.sendMessage(companionId, 'player', bossId, 'player',
    `STRATEGIC BRIEF:\n${lines.join('\n')}`);

  aiState.lastAdviceTick = currentTick;
  await Q.setPlayerAiState(companionId, aiState);
  return true;
}

// ════════════════════════════════════════════════════════════
// DEPLOYED COMPANION — independent city operations
// ════════════════════════════════════════════════════════════

/**
 * Process deployed companion behavior. Called when companion_status='deployed'.
 * Companion operates at authority level 4 (full autonomy) in deployed city.
 */
export async function processDeployedCompanion(
  companionId: string, bossId: string, mission: string, city: string,
): Promise<void> {
  const companion = await Q.getPlayer(companionId);
  if (!companion || !companion.is_alive || companion.status !== 'active') return;

  switch (mission) {
    case 'scout':
      await deployedScoutMission(companionId, bossId, city);
      break;
    case 'sell':
      await deployedSellMission(companionId, bossId, city);
      break;
    case 'connect':
      await deployedConnectMission(companionId, bossId, city);
      break;
  }
}

async function deployedScoutMission(companionId: string, bossId: string, city: string): Promise<void> {
  // Explore spots + discover connections + report intel via SMS
  // 40% chance to discover a new spot per tick
  if (Math.random() < 0.40) {
    const spots = await Q.getPublicSpotsInCity(city, 5);
    for (const spot of spots) {
      const known = await Q.hasDiscoveredSpot(bossId, spot.id);
      if (!known) {
        await Q.discoverSpot(bossId, spot.id);
        try {
          await Q.sendMessage(companionId, 'player', bossId, 'player',
            `Found a spot in ${city}: ${spot.name}. Looks ${(spot as any).heat_level > 50 ? 'hot' : 'clean'}. I'll keep looking.`);
        } catch {}
        return;
      }
    }
    // All spots already known
    try {
      await Q.sendMessage(companionId, 'player', bossId, 'player',
        `Covered most of ${city}. Know the area pretty well now.`);
    } catch {}
  }

  // Mood decay for scout mission (-1/tick equivalent: ~2% chance per tick)
  try {
    const fin = await getFinancials(companionId);
    if (fin.mood === 'happy' && Math.random() < 0.02) {
      fin.mood = 'content';
      await setFinancials(companionId, fin);
    } else if (fin.mood === 'content' && Math.random() < 0.01) {
      fin.mood = 'expecting';
      await setFinancials(companionId, fin);
    }
  } catch {}
}

async function deployedSellMission(companionId: string, bossId: string, city: string): Promise<void> {
  // Companion sells at known spots — report earnings via SMS
  const inventory = await Q.getInventory(companionId);
  const totalStash = inventory.reduce((s, i) => s + i.quantity, 0);

  if (totalStash === 0) {
    // 15% chance to report needing restock
    if (Math.random() < 0.15) {
      try {
        await Q.sendMessage(companionId, 'player', bossId, 'player',
          'I\'m dry over here. Need you to ship or send cash so I can re-up.');
      } catch {}
    }
    return;
  }

  // 30% chance to sell some per tick
  if (Math.random() < 0.30 && inventory.length > 0) {
    const item = inventory[0];
    const sellQty = Math.min(item.quantity, Math.floor(Math.random() * 5) + 1);
    const { CITY_SELL_PRICES } = await import('../config/drugs.js');
    const priceRange = CITY_SELL_PRICES[city as keyof typeof CITY_SELL_PRICES]?.[item.drug_type as keyof (typeof CITY_SELL_PRICES)[keyof typeof CITY_SELL_PRICES]] ?? [50, 150] as [number, number];
    const pricePerUnit = priceRange[0] + Math.floor(Math.random() * (priceRange[1] - priceRange[0]));
    const revenue = sellQty * pricePerUnit;

    await Q.reduceInventory(item.id, sellQty);
    await Q.adjustCash(companionId, revenue, 0);

    // Report occasionally (every ~3 sells)
    if (Math.random() < 0.33) {
      try {
        await Q.sendMessage(companionId, 'player', bossId, 'player',
          `Moved ${sellQty} ${item.drug_type} in ${city}. Made $${revenue}. ${totalStash - sellQty} units left.`);
      } catch {}
    }
  }

  // Mood decay for sell mission (-2/tick equivalent: ~4% chance per tick)
  try {
    const fin = await getFinancials(companionId);
    if (fin.mood === 'happy' && Math.random() < 0.04) {
      fin.mood = 'content';
      await setFinancials(companionId, fin);
    } else if (fin.mood === 'content' && Math.random() < 0.03) {
      fin.mood = 'expecting';
      await setFinancials(companionId, fin);
    }
  } catch {}
}

async function deployedConnectMission(companionId: string, bossId: string, city: string): Promise<void> {
  // Companion builds venue connections + org relationships
  // 15% chance per tick to report a new contact
  if (Math.random() < 0.15) {
    try {
      const contacts = ['a local bartender', 'a warehouse manager', 'someone who knows the scene', 'a club bouncer', 'a local player'];
      const contact = contacts[Math.floor(Math.random() * contacts.length)];
      await Q.sendMessage(companionId, 'player', bossId, 'player',
        `Been networking in ${city}. Met ${contact}. Building trust. I'll let you know when I have something solid.`);
    } catch {}
  }

  // Mood degrades slightly when separated
  try {
    const fin = await getFinancials(companionId);
    if (fin.mood === 'happy' && Math.random() < 0.05) {
      fin.mood = 'content';
      await setFinancials(companionId, fin);
    } else if (fin.mood === 'content' && Math.random() < 0.03) {
      fin.mood = 'expecting';
      await setFinancials(companionId, fin);
    }
  } catch {}
}

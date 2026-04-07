/**
 * Girlfriend Tier System — player attractiveness scoring and tier gating.
 */

import { RINGS } from '../config/economy.js';
import type { Player, Agent, PlayerAsset, CrewMember } from '../db/models.js';
import { simLogger } from '../sim/sim-logger.js';

// ════════════════════════════════════════════════════════════
// TIER THRESHOLDS
// ════════════════════════════════════════════════════════════

export const TIER_THRESHOLDS = {
  1: 15,    // street-level player with a gold chain
  2: 50,    // city-level dealer, some visible assets
  3: 120,   // faction ring, real assets, clean cash, rep
  4: 250,   // cross_faction+, major assets, low heat
} as const;

const RING_SCORES: Record<string, number> = {
  street: 10,
  city: 25,
  faction: 50,
  cross_faction: 80,
  source: 100,
};

// ════════════════════════════════════════════════════════════
// ATTRACTIVENESS CALCULATION
// ════════════════════════════════════════════════════════════

export interface AttractivenessInput {
  player: Player;
  ring: string;
  visibleAssetValue: number;
  crewCount: number;
}

/**
 * Calculate a player's attractiveness score for girlfriend tier gating.
 * Higher score = access to higher-tier girlfriends.
 */
export function calculatePlayerAttractiveness(input: AttractivenessInput): number {
  const { player, ring, visibleAssetValue, crewCount } = input;

  const ringScore = (RING_SCORES[ring] ?? 10) * 30 / 100; // normalized: 3 to 30
  const assetScore = visibleAssetValue / 1000;              // $50K = 50 points
  const cashScore = player.cash_clean / 500;                // $10K clean = 20 points
  const repScore = (player.street_reputation ?? 0) * 1.5;   // 50 rep = 75 points
  const crewScore = crewCount * 3;                          // 4 crew = 12 points

  const heatPenalty = (player.heat ?? 0) * 2;               // 50 heat = -100 points
  const addictionPenalty = (player.addiction_level ?? 0) * 1.5; // 30 addiction = -45 points

  return Math.max(0, ringScore + assetScore + cashScore + repScore + crewScore - heatPenalty - addictionPenalty);
}

/**
 * Get the maximum girlfriend tier a player can pursue.
 */
export function getMaxPursuableTier(attractiveness: number): number {
  if (attractiveness >= TIER_THRESHOLDS[4]) return 4;
  if (attractiveness >= TIER_THRESHOLDS[3]) return 3;
  if (attractiveness >= TIER_THRESHOLDS[2]) return 2;
  if (attractiveness >= TIER_THRESHOLDS[1]) return 1;
  return 0; // can't pursue anyone
}

/**
 * Check if a player meets the tier gate for a specific girlfriend tier.
 * Returns eligibility and a human-readable reason if not eligible.
 */
export function meetsGirlfriendTierGate(
  attractiveness: number,
  tier: number,
): { eligible: boolean; reason?: string } {
  const threshold = TIER_THRESHOLDS[tier as keyof typeof TIER_THRESHOLDS];
  if (!threshold) return { eligible: false, reason: 'Invalid tier' };

  if (attractiveness >= threshold) {
    return { eligible: true };
  }

  const gap = threshold - attractiveness;
  const tierLabels = { 1: 'Street', 2: 'City', 3: 'Faction', 4: 'Elite' };
  const label = tierLabels[tier as keyof typeof tierLabels] ?? 'Unknown';

  if (gap > 100) {
    return { eligible: false, reason: `She's way out of your league. ${label}-tier women need serious status, assets, and reputation.` };
  } else if (gap > 50) {
    return { eligible: false, reason: `Not enough status for a ${label}-tier woman. Build your rep, buy visible assets, keep your heat low.` };
  } else {
    return { eligible: false, reason: `Almost there for ${label}-tier. A few more assets or reputation points would do it.` };
  }
}

/**
 * Ring gate check — some tiers require minimum ring level.
 */
const RING_GATES: Record<number, string> = {
  1: 'street',
  2: 'city',
  3: 'faction',
  4: 'cross_faction',
};

const RING_ORDER = ['street', 'city', 'faction', 'cross_faction', 'source'];

export function meetsRingGate(playerRing: string, tier: number): boolean {
  const requiredRing = RING_GATES[tier];
  if (!requiredRing) return false;
  return RING_ORDER.indexOf(playerRing) >= RING_ORDER.indexOf(requiredRing);
}

/**
 * Get the skill ceiling for a given girlfriend tier.
 * Skills can't grow beyond this in the skill learning system.
 */
export function getGirlfriendSkillCeiling(tier: number): number {
  const ceilings: Record<number, number> = { 1: 40, 2: 55, 3: 70, 4: 85 };
  return ceilings[tier] ?? 40;
}

/**
 * Calculate a girlfriend's growth potential score.
 * Used to determine if she can tier-up when her player rises.
 */
export function calculateGrowthPotential(
  currentTier: number,
  looks: number,
  style: number,
  discretion: number,
  loyalty: number,
): number {
  // Growth potential = average of key stats, weighted
  const raw = (looks * 0.25 + style * 0.25 + discretion * 0.20 + loyalty * 0.30);
  // Penalize if already at high tier (harder to grow further)
  const tierPenalty = currentTier * 10;
  return Math.max(0, raw - tierPenalty);
}

/**
 * Check if a girlfriend qualifies for a tier upgrade.
 * Requirements: high growth potential + player at appropriate ring + high loyalty.
 * Tier-up is rare and meaningful — she grows WITH the player.
 */
export function checkTierUpEligibility(
  currentTier: number,
  looks: number,
  style: number,
  discretion: number,
  loyalty: number,
  playerRing: string,
): { eligible: boolean; reason?: string } {
  if (currentTier >= 4) return { eligible: false, reason: 'Already at max tier' };

  const nextTier = currentTier + 1;

  // Player must be at or above the ring gate for the next tier
  if (!meetsRingGate(playerRing, nextTier)) {
    return { eligible: false, reason: 'Player ring too low for next tier' };
  }

  // Growth potential must be high enough
  const potential = calculateGrowthPotential(currentTier, looks, style, discretion, loyalty);
  const thresholds: Record<number, number> = { 2: 55, 3: 65, 4: 75 };
  const needed = thresholds[nextTier] ?? 70;

  if (potential < needed) {
    return { eligible: false, reason: `Growth potential ${Math.round(potential)} < ${needed} needed for tier ${nextTier}` };
  }

  // Loyalty must be high (she's committed to growing with this player)
  if (loyalty < 60) {
    return { eligible: false, reason: 'Loyalty too low — she needs to be committed' };
  }

  return { eligible: true };
}

/**
 * Execute a tier-up: upgrade girlfriend's tier and adjust attributes.
 * Called when checkTierUpEligibility returns eligible.
 */
export async function executeTierUp(
  agentId: string,
  newTier: number,
): Promise<void> {
  simLogger.tickCounters.girlfriendTierUps++;
  const { TIER_ATTRIBUTE_RANGES } = await import('../config/girlfriend.js');
  const tierRange = TIER_ATTRIBUTE_RANGES[newTier];
  if (!tierRange) return;

  const Q = await import('../db/queries.js');
  const agent = await Q.getAgent(agentId);
  if (!agent) return;

  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  // Boost attributes to at least the new tier's floor
  state.looks = Math.max(state.looks ?? 50, tierRange.looks_floor);
  state.style = Math.max(state.style ?? 50, tierRange.style_floor);
  state.discretion = Math.max(state.discretion ?? 50, tierRange.discretion_floor);

  await Q.updateAgent(agentId, {
    girlfriend_tier: newTier,
    agent_state: JSON.stringify(state),
  } as any);
}

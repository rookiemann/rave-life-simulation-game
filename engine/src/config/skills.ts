/**
 * Skill System Configuration — registry, XP tables, modifier formulas, production gates.
 *
 * Skills: negotiation, evasion, distribution, chemistry, streetwise, intimidation
 * Level formula: min(100, sqrt(xp))
 *   - 100 XP = level 10, 2500 XP = level 50, 10000 XP = level 100
 */

import type { PersonaTraits } from '../brain/types.js';

// ── Skill Names ──────────────────────────────────────────

export const SKILL_NAMES = [
  'negotiation', 'evasion', 'distribution', 'chemistry', 'streetwise', 'intimidation',
  'cooking', 'charm',
] as const;

export type SkillName = typeof SKILL_NAMES[number];

// ── Level Calculation ────────────────────────────────────

export function calculateLevel(xp: number): number {
  return Math.min(100, Math.sqrt(Math.max(0, xp)));
}

// ── XP Grants Per Action ─────────────────────────────────

export type ActionKey =
  | 'buy_success' | 'buy_bulk' | 'sell_success' | 'sell_high_volume'
  | 'explore_success' | 'spot_discovered' | 'connection_formed'
  | 'tier_up' | 'produce_success' | 'produce_fail'
  | 'produce_ghb_success' | 'produce_ghb_fail'
  | 'produce_ketamine_success' | 'produce_ketamine_fail'
  | 'produce_benzos_success' | 'produce_benzos_fail'
  | 'produce_steroids_success' | 'produce_steroids_fail'
  | 'travel' | 'survived_ripoff' | 'crew_hired' | 'hit_ordered';

export const XP_GRANTS: Record<ActionKey, Partial<Record<SkillName, number>>> = {
  buy_success:       { negotiation: 0.5, evasion: 0.2 },
  buy_bulk:          { negotiation: 1.0 },
  sell_success:      { distribution: 0.5, evasion: 0.2 },
  sell_high_volume:  { distribution: 1.0 },
  explore_success:   { streetwise: 0.8 },
  spot_discovered:   { streetwise: 1.5 },
  connection_formed: { streetwise: 2.0 },
  tier_up:           { negotiation: 3.0 },
  produce_success:   { chemistry: 2.0 },
  produce_fail:      { chemistry: 0.5 },
  produce_ghb_success:       { chemistry: 2.0 },
  produce_ghb_fail:          { chemistry: 0.5 },
  produce_ketamine_success:  { cooking: 2.0 },
  produce_ketamine_fail:     { cooking: 0.5 },
  produce_benzos_success:    { charm: 1.5 },
  produce_benzos_fail:       { charm: 0.3 },
  produce_steroids_success:  { chemistry: 2.0 },
  produce_steroids_fail:     { chemistry: 0.5 },
  travel:            { evasion: 0.3 },
  survived_ripoff:   { evasion: 1.0, streetwise: 0.5 },
  crew_hired:        { intimidation: 0.5 },
  hit_ordered:       { intimidation: 1.0 },
};

// ── Modifier Formulas ────────────────────────────────────
// All return 0 at level 0, scale linearly to max at level 100.

/** Buy price discount (0-12% at level 100) */
export function getBuyDiscount(level: number): number {
  return level / 833;
}

/** Sell price boost (0-10% at level 100) */
export function getSellBoost(level: number): number {
  return level / 1000;
}

/** Heat generation reduction (0-15% at level 100) */
export function getHeatReduction(level: number): number {
  return level / 667;
}

/** Ripoff chance reduction (0-60% at level 100) */
export function getRipoffReduction(level: number): number {
  return level / 167;
}

/** Flake chance reduction (0-50% at level 100) */
export function getFlakeReduction(level: number): number {
  return level / 200;
}

/** Spot discovery chance boost (0-30% at level 100) */
export function getDiscoveryBoost(level: number): number {
  return level / 333;
}

/** Production failure chance reduction (0-70% at level 100) */
export function getProductionFailureReduction(level: number): number {
  return level / 143;
}

/** Production yield bonus (0-20% at level 100) */
export function getProductionYieldBonus(level: number): number {
  return level / 500;
}

/** Crew loyalty bonus (0-15 at level 100) */
export function getCrewLoyaltyBonus(level: number): number {
  return level * 0.15;
}

/** Tier-up transaction requirement reduction (0-20% at level 100) */
export function getTierUpTxReduction(level: number): number {
  return level / 500;
}

// ── Production Gates ─────────────────────────────────────

/** Legacy flat gate format — use PRODUCTION_SKILL_GATES for drug-specific skill requirements */
export const PRODUCTION_GATES: Record<string, number> = {
  ghb: 10,
  ketamine: 25,
  benzos: 5,
  steroids: 15,
};

/** Drug-specific skill gates: each drug requires a different skill */
export const PRODUCTION_SKILL_GATES: Record<string, { skill: SkillName; level: number }> = {
  ghb:      { skill: 'chemistry', level: 10 },
  ketamine: { skill: 'cooking',   level: 25 },
  benzos:   { skill: 'charm',     level: 5 },
  steroids: { skill: 'chemistry', level: 15 },
};

// ── Skill Transfer Config ────────────────────────────────

export const SKILL_TRANSFER = {
  /** Rate: fraction of skill gap transferred per interaction */
  rate: 0.003,
  /** Minimum trust score to enable transfer */
  minTrust: 20,
  /** Maximum XP gained per single interaction */
  maxXpPerInteraction: 0.5,
};

/** Agent skill decay config — unused skills fade slowly */
export const SKILL_DECAY = {
  /** Ticks between decay checks (every ~100 ticks) */
  tickInterval: 100,
  /** Decay per check per unused skill point above threshold */
  decayRate: 0.1,
  /** Skills below this level don't decay (innate baseline) */
  decayFloor: 10,
};

/**
 * Crew learning rate multiplier based on tenure + loyalty.
 * Long-tenured, loyal crew learn faster from their boss.
 * Returns multiplier >= 1.0 (up to 3.0x for max tenure+loyalty).
 */
export function getCrewLearningMultiplier(loyalty: number, tenureTicks: number): number {
  // Loyalty boost: 1.0x at loyalty 0, up to 1.5x at loyalty 100
  const loyaltyBoost = 1.0 + (Math.min(loyalty, 100) / 100) * 0.5;
  // Tenure boost: 1.0x at 0 ticks, up to 2.0x at 1000+ ticks
  const tenureBoost = 1.0 + Math.min(tenureTicks / 1000, 1.0);
  return Math.min(3.0, loyaltyBoost * tenureBoost);
}

/** Which skills an agent archetype can teach */
export const AGENT_TEACHABLE_SKILLS: Record<string, SkillName[]> = {
  supplier:           ['negotiation', 'distribution'],
  crime_boss:         ['streetwise', 'intimidation', 'negotiation'],
  crew_member:        ['intimidation'],
  hitman:             ['intimidation'],
  companion:          ['streetwise'],
  girlfriend:         ['streetwise'],
  family:             ['streetwise'],
  chemical_supplier:  ['chemistry'],
  corrupt_vet:        ['cooking'],
  corrupt_doctor:     ['charm', 'chemistry'],
};

/** Which skills a player/AI dealer can teach to agents (reverse direction) */
export const PLAYER_TEACHABLE_SKILLS: SkillName[] = [
  'negotiation', 'distribution', 'evasion', 'streetwise', 'intimidation',
  'chemistry', 'cooking', 'charm',
];

/** Diminishing returns: transfer efficiency drops as learner level increases */
export function getTransferEfficiency(learnerLevel: number): number {
  return 1.0 / (1 + learnerLevel / 50); // halves at level 50
}

// ── Trait Nudges ─────────────────────────────────────────

/** Max XP from trait nudges (caps initial level at ~2) */
export const MAX_TRAIT_NUDGE_XP = 4;

/** Maps PersonaTraits to starting XP nudges per skill */
export function computeTraitNudges(traits: PersonaTraits): Partial<Record<SkillName, number>> {
  const nudges: Partial<Record<SkillName, number>> = {};

  // Sociability + ambition → negotiation
  const negNudge = ((traits.sociability + traits.ambitionLevel) / 200) * MAX_TRAIT_NUDGE_XP;
  if (negNudge > 0.5) nudges.negotiation = negNudge;

  // Fear factor + paranoia → evasion
  const evaNudge = ((traits.fearFactor + traits.paranoia) / 200) * MAX_TRAIT_NUDGE_XP;
  if (evaNudge > 0.5) nudges.evasion = evaNudge;

  // Ambition + bravery → distribution
  const distNudge = ((traits.ambitionLevel + traits.bravery) / 200) * MAX_TRAIT_NUDGE_XP;
  if (distNudge > 0.5) nudges.distribution = distNudge;

  // Curiosity → chemistry
  const chemNudge = (traits.curiosity / 100) * MAX_TRAIT_NUDGE_XP;
  if (chemNudge > 0.5) nudges.chemistry = chemNudge;

  // Curiosity → cooking
  const cookNudge = (traits.curiosity / 100) * MAX_TRAIT_NUDGE_XP;
  if (cookNudge > 0.5) nudges.cooking = cookNudge;

  // Sociability → charm
  const charmNudge = (traits.sociability / 100) * MAX_TRAIT_NUDGE_XP;
  if (charmNudge > 0.5) nudges.charm = charmNudge;

  // Curiosity + loveForTravel → streetwise
  const strNudge = ((traits.curiosity + traits.loveForTravel) / 200) * MAX_TRAIT_NUDGE_XP;
  if (strNudge > 0.5) nudges.streetwise = strNudge;

  // Bravery + hotHeadedness → intimidation
  const intNudge = ((traits.bravery + traits.hotHeadedness) / 200) * MAX_TRAIT_NUDGE_XP;
  if (intNudge > 0.5) nudges.intimidation = intNudge;

  return nudges;
}

// ── Agent Skill Seeding ──────────────────────────────────

/** Default skill levels for agent archetypes (used during migration/seeding) */
export const AGENT_ARCHETYPE_SKILLS: Record<string, Partial<Record<SkillName, [number, number]>>> = {
  supplier:           { negotiation: [40, 80], distribution: [30, 60] },
  cop:                { evasion: [50, 80], streetwise: [40, 70] },
  crime_boss:         { negotiation: [20, 50], distribution: [20, 50], evasion: [20, 50], streetwise: [20, 40] },
  hitman:             { intimidation: [60, 90], evasion: [30, 60] },
  crew_member:        { intimidation: [20, 40] },
  chemical_supplier:  { chemistry: [70, 95] },
  corrupt_vet:        { cooking: [70, 95] },
  corrupt_doctor:     { charm: [70, 95], chemistry: [40, 70] },
};

// ── Production Skill Modifiers ──────────────────────────

/** Cooking yield bonus (0-20% at level 100) */
export function getCookingYieldBonus(level: number): number {
  return level / 500;
}

/** Charm yield bonus (0-15% at level 100) */
export function getCharmYieldBonus(level: number): number {
  return level / 667;
}

/** Purity bonus from relevant production skill (0-30% at level 100) */
export function getPurityBonus(level: number): number {
  return level / 333;
}

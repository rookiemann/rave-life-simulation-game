/**
 * Agent Pool configuration — dynamic workforce for hire.
 *
 * Per-city pool of hirable agents (muscle, runner, lookout, money_handler, fixer)
 * with varying quality, dynamic spawning, and promotion potential.
 */

import type { City } from './cities.js';
import type { CrewRole } from './social.js';

// ════════════════════════════════════════════════════════════
// TYPES
// ════════════════════════════════════════════════════════════

export type AgentQuality = 'low' | 'mid' | 'high';

export interface PoolAgentAttributes {
  quality: AgentQuality;
  skill_level: number;
  loyalty_base: number;
  ambition: number;
  reliability: number;
  discretion: number;
  chemistry: number;
  cooking: number;
  charm: number;
  specialization?: string;
  hired_by?: string;
  available: boolean;
}

// ════════════════════════════════════════════════════════════
// POOL CONFIGURATION
// ════════════════════════════════════════════════════════════

export const AGENT_POOL = {
  /** Target pool size per city per role */
  per_city_target: {
    muscle: 8,
    runner: 6,
    lookout: 5,
    money_handler: 4,
    fixer: 3,
  } as Record<CrewRole, number>,

  /** Hours after hire before a replacement spawns (real hours) */
  respawn_delay_hours: [12, 48] as [number, number],

  /** Distribution of quality tiers in the pool */
  quality_distribution: { low: 0.40, mid: 0.40, high: 0.20 },

  /** Attribute ranges by quality tier */
  attributes: {
    low:  { skill: [15, 35] as [number, number], loyalty: [20, 50] as [number, number], wage_mult: 0.7 },
    mid:  { skill: [35, 60] as [number, number], loyalty: [40, 65] as [number, number], wage_mult: 1.0 },
    high: { skill: [60, 85] as [number, number], loyalty: [55, 80] as [number, number], wage_mult: 1.5 },
  },

  /** Common attribute ranges (not quality-dependent) */
  common_attributes: {
    ambition: [10, 90] as [number, number],
    reliability: [30, 90] as [number, number],
    discretion: [20, 85] as [number, number],
  },

  /** Promotion rules: when a boss AI dealer dies, qualifying crew can promote */
  promotion: {
    min_skill: 50,
    min_loyalty: 40,
    ambition_threshold: 60,
    promotion_chance: 0.35,
  },

  /** Pool replenishment: if available < threshold, start respawn timer */
  replenish_threshold_pct: 0.5, // respawn when pool drops below 50% of target

  /** Total pool size per city (~26 agents) */
  get total_per_city(): number {
    return Object.values(this.per_city_target).reduce((sum, n) => sum + n, 0);
  },
};

// ════════════════════════════════════════════════════════════
// NAME POOLS (90s street names, culturally appropriate)
// ════════════════════════════════════════════════════════════

export const POOL_NAME_POOLS: Record<string, string[]> = {
  default: [
    'Tank', 'Slim', 'Big Mike', 'Shorty', 'Red', 'D-Money', 'Trey',
    'Lil Man', 'Smoke', 'Quick', 'G', 'Pops', 'Youngblood', 'Black',
    'Rico', 'Paco', 'Angel', 'Julio', 'Marco', 'Tony', 'Junior',
    'Bones', 'Trigger', 'Eight Ball', 'Dime Bag', 'T-Bone', 'Smalls',
    'Biggie', 'Tito', 'Chino', 'Nino', 'Manny', 'Ray-Ray', 'Loc',
    'Lil Pete', 'Raul', 'Carlos', 'Hector', 'Santos', 'King',
    'Puppet', 'Joker', 'Speedy', 'Ghost', 'Spider', 'Casper',
    'Diablo', 'Psycho', 'Loco', 'Dreamer', 'Whisper', 'Snake',
  ],
  amsterdam: [
    'Bas', 'Daan', 'Ruud', 'Pieter', 'Willem', 'Henrik',
    'Joost', 'Bram', 'Niels', 'Stijn', 'Floris', 'Thijs',
  ],
  medellin: [
    'Pipe', 'Juancho', 'Mono', 'Gordo', 'Flaco', 'Chucho',
    'Pacho', 'Lucho', 'Nacho', 'Beto', 'Coco', 'Memo',
  ],
  tijuana: [
    'Chapo', 'Lobo', 'Chuy', 'Gato', 'Perro', 'Chavo',
    'Gordo', 'Flaco', 'Chato', 'Guero', 'Negro', 'Rata',
  ],
};

// ════════════════════════════════════════════════════════════
// HELPER FUNCTIONS
// ════════════════════════════════════════════════════════════

function rollRange(range: [number, number]): number {
  return Math.round(range[0] + Math.random() * (range[1] - range[0]));
}

/**
 * Roll a quality tier based on distribution.
 */
export function rollQuality(): AgentQuality {
  const roll = Math.random();
  if (roll < AGENT_POOL.quality_distribution.low) return 'low';
  if (roll < AGENT_POOL.quality_distribution.low + AGENT_POOL.quality_distribution.mid) return 'mid';
  return 'high';
}

/**
 * Generate attributes for a pool agent of the given quality.
 */
/**
 * Roll a production skill level.
 * 80% → 0-10, 15% → 10-30, 4% → 30-60, 1% → 60-80
 */
export function rollProductionSkill(): number {
  const roll = Math.random();
  if (roll < 0.80) return Math.round(Math.random() * 10);
  if (roll < 0.95) return 10 + Math.round(Math.random() * 20);
  if (roll < 0.99) return 30 + Math.round(Math.random() * 30);
  return 60 + Math.round(Math.random() * 20);
}

export function generatePoolAgentAttributes(quality?: AgentQuality): PoolAgentAttributes {
  const q = quality ?? rollQuality();
  const tier = AGENT_POOL.attributes[q];
  return {
    quality: q,
    skill_level: rollRange(tier.skill),
    loyalty_base: rollRange(tier.loyalty),
    ambition: rollRange(AGENT_POOL.common_attributes.ambition),
    reliability: rollRange(AGENT_POOL.common_attributes.reliability),
    discretion: rollRange(AGENT_POOL.common_attributes.discretion),
    chemistry: rollProductionSkill(),
    cooking: rollProductionSkill(),
    charm: rollProductionSkill(),
    available: true,
  };
}

/**
 * Get the wage multiplier for a given quality tier.
 */
export function getWageMultiplier(quality: AgentQuality): number {
  return AGENT_POOL.attributes[quality].wage_mult;
}

/**
 * Check if a crew member qualifies for promotion to AI dealer.
 */
export function isPromotionEligible(attrs: PoolAgentAttributes): boolean {
  const { promotion } = AGENT_POOL;
  return (
    attrs.skill_level >= promotion.min_skill &&
    attrs.loyalty_base >= promotion.min_loyalty &&
    attrs.ambition >= promotion.ambition_threshold
  );
}

/**
 * Attempt promotion roll. Returns true if promoted.
 */
export function rollPromotion(attrs: PoolAgentAttributes): boolean {
  if (!isPromotionEligible(attrs)) return false;
  return Math.random() < AGENT_POOL.promotion.promotion_chance;
}

/**
 * Get the name pool for a city.
 */
export function getPoolNamePool(city: City): string[] {
  return POOL_NAME_POOLS[city] ?? POOL_NAME_POOLS.default;
}

/**
 * Roles that are available in the hiring pool.
 */
export const POOL_ROLES: CrewRole[] = ['muscle', 'runner', 'lookout', 'money_handler', 'fixer'];

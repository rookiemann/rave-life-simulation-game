/**
 * Persona Engine — trait rolling, strategy mapping, paragraph generation,
 * and fallback parameter conversion.
 *
 * Role-agnostic: dealers, cops, suppliers, and other agent types can all
 * use this engine. The persona engine does not assume a dealer role.
 */

import type { City, Drug } from '../config/game.js';
import type {
  PersonaTraits, PersonaProfile, Ambition, AchievementTier,
} from './types.js';
import { TRAIT_KEYS, ALL_AMBITIONS } from './types.js';

// ════════════════════════════════════════════════════════════
// TRAIT ROLLING
// ════════════════════════════════════════════════════════════

export interface TraitConstraints {
  /** Pin specific traits to a value (e.g. dynasty inherits parent's bravery) */
  pinned?: Partial<PersonaTraits>;
  /** Maximum deviation from pinned values (default 20) */
  maxDeviation?: number;
  /** Minimum value for any trait (default 5) */
  minFloor?: number;
  /** Maximum value for any trait (default 95) */
  maxCeiling?: number;
}

/** Roll random 0-100 traits with optional constraints for dynasty spawns */
export function rollTraits(constraints?: TraitConstraints): PersonaTraits {
  const floor = constraints?.minFloor ?? 5;
  const ceiling = constraints?.maxCeiling ?? 95;
  const maxDev = constraints?.maxDeviation ?? 20;
  const pinned = constraints?.pinned ?? {};

  const traits: Record<string, number> = {};

  for (const key of TRAIT_KEYS) {
    if (key in pinned) {
      // Inherit with jitter
      const base = pinned[key]!;
      const jitter = (Math.random() * maxDev * 2) - maxDev;
      traits[key] = Math.round(Math.max(floor, Math.min(ceiling, base + jitter)));
    } else {
      traits[key] = Math.round(floor + Math.random() * (ceiling - floor));
    }
  }

  return traits as unknown as PersonaTraits;
}

// ════════════════════════════════════════════════════════════
// STRATEGY MAPPING
// ════════════════════════════════════════════════════════════

/**
 * Map persona traits to one of the existing strategy hint strings.
 * These strings are consumed by player-ai.ts and player-llm.ts.
 */
export function traitsToStrategyHint(traits: PersonaTraits): string {
  if (traits.loveForTravel > 70) return 'traveler';
  if (traits.bravery > 70 && traits.hotHeadedness > 60) return 'aggressive';
  if (traits.fearFactor > 70) return 'underground';
  if (traits.ambitionLevel < 40 && traits.fearFactor > 50) return 'cautious';
  if (traits.desireToDiversify > 60) return 'volume';
  return 'steady';
}

// ════════════════════════════════════════════════════════════
// AMBITION RANKING
// ════════════════════════════════════════════════════════════

/** Generate a ranked list of 3-4 ambitions weighted by traits */
export function rankAmbitions(traits: PersonaTraits): Ambition[] {
  const scores: Record<Ambition, number> = {
    money: traits.ambitionLevel * 0.6 + traits.bravery * 0.2 + Math.random() * 20,
    power: traits.ambitionLevel * 0.5 + traits.hotHeadedness * 0.3 + Math.random() * 20,
    territory: traits.bravery * 0.4 + traits.ambitionLevel * 0.3 + traits.hotHeadedness * 0.2 + Math.random() * 15,
    connections: traits.curiosity * 0.4 + traits.desireToDiversify * 0.3 + Math.random() * 20,
    reputation: traits.ambitionLevel * 0.4 + traits.bravery * 0.3 + Math.random() * 15,
    safety: traits.fearFactor * 0.6 + (100 - traits.bravery) * 0.3 + Math.random() * 15,
    revenge: traits.hotHeadedness * 0.5 + traits.bravery * 0.3 + Math.random() * 10,
    family_legacy: traits.fearFactor * 0.2 + traits.ambitionLevel * 0.3 + Math.random() * 25,
  };

  return ALL_AMBITIONS
    .sort((a, b) => scores[b] - scores[a])
    .slice(0, 3 + (Math.random() < 0.5 ? 1 : 0));
}

// ════════════════════════════════════════════════════════════
// PARAGRAPH GENERATION (template-based, no LLM needed)
// ════════════════════════════════════════════════════════════

const TRAIT_DESCRIPTORS: Record<keyof PersonaTraits, { low: string; mid: string; high: string }> = {
  bravery:           { low: 'cautious and risk-averse',  mid: 'reasonably bold',      high: 'fearless and audacious' },
  hotHeadedness:     { low: 'cool-headed and patient',   mid: 'occasionally impulsive', high: 'explosive and volatile' },
  spontaneity:       { low: 'methodical and calculated', mid: 'balanced planner',      high: 'wildly spontaneous' },
  fearFactor:        { low: 'reckless and carefree',     mid: 'measured in caution',   high: 'deeply paranoid' },
  curiosity:         { low: 'content in familiar ground', mid: 'open to new things',   high: 'insatiably curious' },
  loveForTravel:     { low: 'a homebody through and through', mid: 'willing to relocate', high: 'always on the move' },
  desireToDiversify: { low: 'a specialist who sticks to what works', mid: 'dabbles in variety', high: 'always diversifying' },
  ambitionLevel:     { low: 'content with a modest operation', mid: 'gradually climbing', high: 'driven to build an empire' },
  loyalty:           { low: 'unreliable and self-serving',    mid: 'loyal when convenient',  high: 'fiercely loyal to those who earn it' },
  sociability:       { low: 'a loner who avoids other dealers', mid: 'socially aware',       high: 'always building connections with other dealers' },
  paranoia:          { low: 'trusting and open',              mid: 'watchful but fair',      high: 'deeply suspicious of everyone' },
};

function descTrait(key: keyof PersonaTraits, value: number): string {
  if (value <= 30) return TRAIT_DESCRIPTORS[key].low;
  if (value <= 65) return TRAIT_DESCRIPTORS[key].mid;
  return TRAIT_DESCRIPTORS[key].high;
}

const CITY_LABELS: Record<string, string> = {
  new_york: 'New York', los_angeles: 'Los Angeles', miami: 'Miami',
  chicago: 'Chicago', houston: 'Houston', detroit: 'Detroit',
  amsterdam: 'Amsterdam', medellin: 'Medellin', tijuana: 'Tijuana',
};

const DRUG_LABELS: Record<string, string> = {
  cocaine: 'cocaine', ecstasy: 'ecstasy', marijuana: 'marijuana',
  ghb: 'GHB', ketamine: 'ketamine', benzos: 'benzos (Valium/Xanax)', steroids: 'anabolic steroids', rohypnol: 'rohypnol (roofies)',
};

const AMBITION_PHRASES: Record<Ambition, string> = {
  money: 'stacking cash above all else',
  power: 'gaining power and influence',
  territory: 'claiming and defending territory',
  connections: 'building a deep network of contacts',
  reputation: 'earning street respect and fear',
  safety: 'staying alive and free at any cost',
  revenge: 'settling old scores',
  family_legacy: 'continuing a family tradition in the game',
};

/**
 * Generate a natural-sounding backstory paragraph from trait values.
 * No LLM call needed — pure template composition.
 */
export function generatePersonaParagraph(
  traits: PersonaTraits,
  ambitions: Ambition[],
  name: string,
  drug: string,
  city: string,
): string {
  const cityLabel = CITY_LABELS[city] ?? city;
  const drugLabel = DRUG_LABELS[drug] ?? drug;
  const strategy = traitsToStrategyHint(traits);

  // Pick 2-3 dominant trait descriptions
  const traitEntries = TRAIT_KEYS
    .map(k => ({ key: k, val: traits[k] }))
    .sort((a, b) => Math.abs(b.val - 50) - Math.abs(a.val - 50)) // most extreme first
    .slice(0, 3);

  const traitPhrases = traitEntries.map(e => descTrait(e.key, e.val));
  const ambitionPhrases = ambitions.slice(0, 2).map(a => AMBITION_PHRASES[a]);

  const strategyLabel: Record<string, string> = {
    aggressive: 'an aggressive high-volume operator',
    traveler: 'a mobile dealer who follows the money across cities',
    underground: 'a shadow operator who values invisibility over profit',
    cautious: 'a cautious operator who plays the long game',
    volume: 'a volume dealer who moves product in bulk',
    steady: 'a steady, reliable dealer who avoids drama',
  };

  return `${name} operates out of ${cityLabel}, dealing ${drugLabel}. ` +
    `${traitPhrases[0].charAt(0).toUpperCase() + traitPhrases[0].slice(1)}, ` +
    `${traitPhrases[1]}, and ${traitPhrases[2]}. ` +
    `${name} is ${strategyLabel[strategy] ?? 'a dealer'}, ` +
    `focused on ${ambitionPhrases.join(' and ')}. ` +
    `In the game, ${name.toLowerCase() === name ? name : name} keeps an eye on the streets ` +
    `and trusts instinct over protocol.`;
}

// ════════════════════════════════════════════════════════════
// FALLBACK PARAMETER CONVERSION
// ════════════════════════════════════════════════════════════

export interface FallbackParams {
  buyBudgetPct: number;
  maxInventory: number;
  heatLayLow: number;
  heatTravelCool: number;
  travelCoolChance: number;
  travelInterval: number;
  addictionPanic: number;
  exploreThreshold: number;
  assetThreshold: number;
}

/**
 * Convert persona traits to STRATEGY_PARAMS shape for player-ai.ts fallback.
 * Same numeric traits that generate LLM prompt text also drive fallback behavior.
 */
export function traitsToFallbackParams(traits: PersonaTraits): FallbackParams {
  // bravery -> buyBudgetPct (braver = spends more), maxInventory, heatLayLow
  const buyBudgetPct = 0.15 + (traits.bravery / 100) * 0.40;  // 0.15–0.55
  const maxInventory = 100 + Math.round((traits.bravery / 100) * 350);  // 100–450
  const heatLayLow = 40 + Math.round((traits.bravery / 100) * 35);  // 40–75

  // fearFactor -> heatTravelCool (more paranoid = travels to cool off earlier)
  const heatTravelCool = 20 + Math.round(((100 - traits.fearFactor) / 100) * 35);  // 20–55

  // loveForTravel -> travelCoolChance, travelInterval
  const travelCoolChance = 0.15 + (traits.loveForTravel / 100) * 0.45;  // 0.15–0.60
  const travelInterval = 30 - Math.round((traits.loveForTravel / 100) * 22);  // 8–30

  // curiosity -> exploreThreshold
  const exploreThreshold = 1 + Math.round(((100 - traits.curiosity) / 100) * 4);  // 1–5

  // ambitionLevel -> assetThreshold, addictionPanic
  const assetThreshold = 20000 + Math.round(((100 - traits.ambitionLevel) / 100) * 40000);  // 20K–60K
  const addictionPanic = 25 + Math.round(((100 - traits.bravery) / 100) * 35);  // 25–60

  return {
    buyBudgetPct: Math.round(buyBudgetPct * 100) / 100,
    maxInventory,
    heatLayLow,
    heatTravelCool,
    travelCoolChance: Math.round(travelCoolChance * 100) / 100,
    travelInterval: Math.max(5, travelInterval),
    addictionPanic,
    exploreThreshold,
    assetThreshold,
  };
}

// ════════════════════════════════════════════════════════════
// FULL PIPELINE
// ════════════════════════════════════════════════════════════

/**
 * Build a complete AI dealer persona. Returns a PersonaProfile ready for
 * both LLM prompt injection and fallback parameter extraction.
 */
export function buildAIDealerPersona(
  name: string,
  drug: string,
  city: string,
  constraints?: TraitConstraints,
): PersonaProfile {
  const traits = rollTraits(constraints);
  const rankedAmbitions = rankAmbitions(traits);
  const strategyHint = traitsToStrategyHint(traits);
  const paragraph = generatePersonaParagraph(traits, rankedAmbitions, name, drug, city);

  return { traits, rankedAmbitions, paragraph, strategyHint };
}

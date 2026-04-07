/**
 * Unified Source City Configuration
 *
 * Provides a single interface to access source city configs regardless
 * of which city the player is in. Used by source-buy, smuggle-return,
 * visit-lab, and customs check routes.
 *
 * Amsterdam is wired directly. Medellin and Tijuana will self-register
 * via registerSourceCity() when their config modules are created and
 * imported — this file compiles standalone.
 */

import { AMSTERDAM } from './amsterdam.js';
import { MEDELLIN } from './medellin.js';
import { TIJUANA_SOURCE } from './tijuana.js';

// ════════════════════════════════════════════════════════════
// INTERFACE
// ════════════════════════════════════════════════════════════

export interface SourceCityLabVisit {
  type: string;               // 'ecstasy_lab', 'cocaine_lab', 'grow_farm', 'pharma_lab'
  drug: string;               // which drug it boosts
  cost: number;
  reliability_bonus: number;  // 0.0-1.0
  rep_bonus: number;
  ring_required?: string;     // optional extra ring gate
  description: string;
}

export interface SourceCityTribute {
  rate: number;                 // 0.10 = 10%
  skip_heat: number;            // heat added if you skip paying
  skip_violence_chance: number; // chance of violent retaliation (0.0-1.0)
}

export interface SourceCityConfig {
  city: string;
  label: string;
  min_ring: string;
  passport_required: boolean;
  passport_cost?: number;

  source_prices: Record<string, { min: number; max: number }>;

  smuggling: Record<string, { capacity: number; risk: number; cost: number }>;
  shipment_delivery_hours: Record<string, number>;

  // Body-carry method name (arrives with player, not shipped)
  body_carry_method?: string;   // 'body_strap' for Amsterdam, 'body_swallow' for Medellin, 'car_compartment' for Tijuana
  body_carry_stash_tag: string; // '__body_strap__' etc — used to tag inventory on arrival

  customs_check_chance: number;
  customs_heat_threshold: number;
  customs_carrying_heat: number;
  customs_clean_heat: number;

  lab_visits: SourceCityLabVisit[];

  // Cartel tribute (Medellin/Tijuana only)
  tribute?: SourceCityTribute;

  heat_multiplier: number;        // heat builds X slower in this city
  case_build_multiplier: number;  // cases build X slower

  min_buy_quantity: number;
  max_buy_quantity: number;

  // City-specific extras (e.g. Amsterdam passport_flag_chance, Tijuana border specifics)
  extras?: Record<string, any>;
}

// ════════════════════════════════════════════════════════════
// AMSTERDAM → SourceCityConfig ADAPTER
// ════════════════════════════════════════════════════════════

const AMSTERDAM_SOURCE: SourceCityConfig = {
  city: 'amsterdam',
  label: 'Amsterdam',
  min_ring: AMSTERDAM.min_ring,
  passport_required: true,
  passport_cost: AMSTERDAM.passport_cost,

  source_prices: AMSTERDAM.source_prices,

  smuggling: AMSTERDAM.smuggling,
  shipment_delivery_hours: AMSTERDAM.shipment_delivery_hours,

  body_carry_method: 'body_strap',
  body_carry_stash_tag: '__body_strap__',

  customs_check_chance: AMSTERDAM.customs_check_chance,
  customs_heat_threshold: AMSTERDAM.customs_heat_threshold,
  customs_carrying_heat: AMSTERDAM.customs_carrying_heat,
  customs_clean_heat: AMSTERDAM.customs_clean_heat,

  lab_visits: [{
    type: 'ecstasy_lab',
    drug: 'ecstasy',
    cost: AMSTERDAM.lab_visit_cost,
    reliability_bonus: AMSTERDAM.lab_visit_connection_bonus,
    rep_bonus: AMSTERDAM.lab_visit_rep_bonus,
    ring_required: 'source',
    description: 'Visit a Dutch MDMA production lab. See how the purest pills in the world are made.',
  }],

  heat_multiplier: AMSTERDAM.dutch_heat_multiplier,
  case_build_multiplier: AMSTERDAM.dutch_case_build_multiplier,

  min_buy_quantity: AMSTERDAM.min_buy_quantity,
  max_buy_quantity: AMSTERDAM.max_buy_quantity,

  extras: {
    passport_flag_chance: AMSTERDAM.passport_flag_chance,
  },
};

// ════════════════════════════════════════════════════════════
// REGISTRY
// ════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════
// MEDELLIN → SourceCityConfig ADAPTER
// ════════════════════════════════════════════════════════════

const MEDELLIN_SOURCE: SourceCityConfig = {
  city: 'medellin',
  label: 'Medellín',
  min_ring: MEDELLIN.min_ring,
  passport_required: true,
  passport_cost: MEDELLIN.passport_cost,

  source_prices: MEDELLIN.source_prices,

  smuggling: MEDELLIN.smuggling,
  shipment_delivery_hours: MEDELLIN.shipment_delivery_hours,

  body_carry_method: 'body_swallow',
  body_carry_stash_tag: '__body_swallow__',

  customs_check_chance: MEDELLIN.customs_check_chance,
  customs_heat_threshold: MEDELLIN.customs_heat_threshold,
  customs_carrying_heat: MEDELLIN.customs_carrying_heat,
  customs_clean_heat: MEDELLIN.customs_clean_heat,

  lab_visits: [{
    type: 'cocaine_lab',
    drug: 'cocaine',
    cost: MEDELLIN.lab_visit_cost,
    reliability_bonus: MEDELLIN.lab_visit_connection_bonus,
    rep_bonus: MEDELLIN.lab_visit_rep_bonus,
    description: 'Visit a jungle cocaine processing lab. Watch coca paste become pure cocaine HCl.',
  }],

  tribute: {
    rate: MEDELLIN.tribute_rate,
    skip_heat: MEDELLIN.tribute_skip_heat,
    skip_violence_chance: 0.40, // 40% chance cartel retaliates with violence
  },

  heat_multiplier: MEDELLIN.colombian_heat_multiplier,
  case_build_multiplier: MEDELLIN.colombian_case_build_multiplier,

  min_buy_quantity: MEDELLIN.min_buy_quantity,
  max_buy_quantity: MEDELLIN.max_buy_quantity,

  extras: {
    body_swallow_medical_risk: MEDELLIN.body_swallow_medical_risk,
  },
};

// ════════════════════════════════════════════════════════════
// TIJUANA → SourceCityConfig ADAPTER
// ════════════════════════════════════════════════════════════

const TIJUANA_CFG: SourceCityConfig = {
  city: 'tijuana',
  label: 'Tijuana',
  min_ring: TIJUANA_SOURCE.min_ring,
  passport_required: false,

  source_prices: TIJUANA_SOURCE.source_prices,

  smuggling: TIJUANA_SOURCE.smuggling,
  shipment_delivery_hours: TIJUANA_SOURCE.shipment_delivery_hours,

  body_carry_method: 'car_compartment',
  body_carry_stash_tag: '__car_compartment__',

  customs_check_chance: TIJUANA_SOURCE.border_check_chance,
  customs_heat_threshold: TIJUANA_SOURCE.border_heat_threshold,
  customs_carrying_heat: TIJUANA_SOURCE.border_carrying_heat,
  customs_clean_heat: TIJUANA_SOURCE.border_clean_heat,

  lab_visits: [
    {
      type: 'grow_farm',
      drug: 'marijuana',
      cost: TIJUANA_SOURCE.grow_farm_visit_cost,
      reliability_bonus: TIJUANA_SOURCE.grow_farm_connection_bonus,
      rep_bonus: TIJUANA_SOURCE.grow_farm_rep_bonus,
      description: 'Visit a Baja hills marijuana grow operation. Fields of green as far as you can see.',
    },
    {
      type: 'pharma_lab',
      drug: 'rohypnol',
      cost: TIJUANA_SOURCE.pharma_lab_visit_cost,
      reliability_bonus: TIJUANA_SOURCE.pharma_lab_connection_bonus,
      rep_bonus: TIJUANA_SOURCE.pharma_lab_rep_bonus,
      description: 'Visit a Mexican pharma diversion lab. Rohypnol straight off the Roche production line.',
    },
    {
      type: 'farmacia',
      drug: 'benzos',
      cost: TIJUANA_SOURCE.farmacia_visit_cost,
      reliability_bonus: TIJUANA_SOURCE.farmacia_connection_bonus,
      rep_bonus: TIJUANA_SOURCE.farmacia_rep_bonus,
      description: 'Visit a Zona Norte farmacia. Valium, Rohypnol, Sustanon — no script needed, cash on the counter.',
    },
  ],

  tribute: {
    rate: TIJUANA_SOURCE.plaza_rate,
    skip_heat: 20,
    skip_violence_chance: 0.60, // Arellano-Félix don't play — 60% violence if you skip
  },

  heat_multiplier: TIJUANA_SOURCE.mexican_heat_multiplier,
  case_build_multiplier: TIJUANA_SOURCE.mexican_case_build_multiplier,

  min_buy_quantity: TIJUANA_SOURCE.min_buy_quantity,
  max_buy_quantity: TIJUANA_SOURCE.max_buy_quantity,

  extras: {
    catapult_damage_chance: TIJUANA_SOURCE.catapult_damage_chance,
  },
};

// ════════════════════════════════════════════════════════════
// REGISTRY
// ════════════════════════════════════════════════════════════

const SOURCE_CITIES: Record<string, SourceCityConfig> = {
  amsterdam: AMSTERDAM_SOURCE,
  medellin: MEDELLIN_SOURCE,
  tijuana: TIJUANA_CFG,
};

// ════════════════════════════════════════════════════════════
// PUBLIC API
// ════════════════════════════════════════════════════════════

/**
 * Get source city config for a given city.
 * Returns null if the city is not a source city.
 */
export function getSourceCityConfig(city: string): SourceCityConfig | null {
  return SOURCE_CITIES[city] ?? null;
}

/**
 * Check if a city is a source city.
 */
export function isSourceCity(city: string): boolean {
  return city in SOURCE_CITIES;
}

/**
 * Get all registered source city names.
 */
export function getSourceCityNames(): string[] {
  return Object.keys(SOURCE_CITIES);
}

/**
 * Get all registered source city configs.
 */
export function getAllSourceCities(): SourceCityConfig[] {
  return Object.values(SOURCE_CITIES);
}

/**
 * Register a source city config.
 * Called by medellin.ts and tijuana.ts to self-register when they are created.
 *
 * Usage from medellin.ts:
 *   import { registerSourceCity } from './source-cities.js';
 *   registerSourceCity(MEDELLIN_SOURCE);
 */
export function registerSourceCity(config: SourceCityConfig): void {
  SOURCE_CITIES[config.city] = config;
}

/**
 * Get the body-carry smuggling method config for a source city.
 * This is the method where drugs travel with the player (not shipped separately).
 * Returns null if the city has no body-carry method.
 */
export function getBodyCarryConfig(city: string): { method: string; capacity: number; risk: number; cost: number; stash_tag: string } | null {
  const sc = SOURCE_CITIES[city];
  if (!sc || !sc.body_carry_method) return null;
  const smuggle = sc.smuggling[sc.body_carry_method];
  if (!smuggle) return null;
  return {
    method: sc.body_carry_method,
    capacity: smuggle.capacity,
    risk: smuggle.risk,
    cost: smuggle.cost,
    stash_tag: sc.body_carry_stash_tag,
  };
}

/**
 * Get source price for a drug in a source city.
 * Returns a random price between min and max, or null if not sold there.
 */
export function getSourcePrice(city: string, drug: string): { min: number; max: number } | null {
  const sc = SOURCE_CITIES[city];
  if (!sc) return null;
  return sc.source_prices[drug] ?? null;
}

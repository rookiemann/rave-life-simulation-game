/**
 * Prison Sim Configuration — facility profiles, time blocks, economy, skills.
 * All constants that drive the prison gameplay mechanics.
 * Reads from main game config where needed (PRISON.* constants) but adds
 * all prison-interior constants here.
 */

import { PRISON } from '../config/law.js';

// ════════════════════════════════════════════════════════════
// FACILITY TYPES — Config-driven behavior variation
// ════════════════════════════════════════════════════════════

export type FacilityType =
  | 'county_jail' | 'federal_detention' | 'state_prison' | 'federal_pen'
  | 'dutch_prison' | 'colombian_prison' | 'mexican_prison';

export interface FacilityProfile {
  type: FacilityType;
  choice_blocks_per_day: number;     // how many location choices per day
  shakedown_chance: number;          // 0-1, daily chance of cell shakedown
  violence_base: number;             // 0-1, base chance of violent incident
  contraband_price_mult: number;     // multiplier on contraband prices
  connection_quality: number;        // 0-1, quality of connections available
  guard_corruption_cost_mult: number;// multiplier on guard bribe costs
  visiting_frequency_days: number;   // days between allowed visits
  drug_testing: boolean;
  phone_smuggle_chance: number;      // 0-1, chance of finding smuggled phone for sale
  max_relationship_stage: number;    // max stage achievable (0-5, index into RELATIONSHIP_STAGES)
  sentence_reduction_possible: boolean;
  good_behavior_multiplier: number;  // how much good behavior matters
}

export const FACILITY_PROFILES: Record<FacilityType, FacilityProfile> = {
  county_jail: {
    type: 'county_jail',
    choice_blocks_per_day: 4,
    shakedown_chance: 0.10,
    violence_base: 0.08,
    contraband_price_mult: 1.5,     // expensive, hard to get in
    connection_quality: 0.3,         // mostly low-level, but rare gems
    guard_corruption_cost_mult: 0.8, // easier to bribe than state
    visiting_frequency_days: 3,      // frequent visits
    drug_testing: false,
    phone_smuggle_chance: 0.15,
    max_relationship_stage: 3,       // short stays limit depth (building)
    sentence_reduction_possible: false, // pre-trial, no sentence yet
    good_behavior_multiplier: 0.5,
  },
  federal_detention: {
    type: 'federal_detention',
    choice_blocks_per_day: 3,        // more restricted than county
    shakedown_chance: 0.15,
    violence_base: 0.05,             // lower violence, higher-profile inmates behave
    contraband_price_mult: 2.0,      // hard to smuggle into federal
    connection_quality: 0.7,         // high-value connections (MCC/MDC)
    guard_corruption_cost_mult: 1.5, // federal guards harder to bribe
    visiting_frequency_days: 7,
    drug_testing: true,
    phone_smuggle_chance: 0.08,
    max_relationship_stage: 4,       // bonding possible (longer pre-trial)
    sentence_reduction_possible: false,
    good_behavior_multiplier: 0.3,
  },
  state_prison: {
    type: 'state_prison',
    choice_blocks_per_day: 5,
    shakedown_chance: 0.08,
    violence_base: 0.12,
    contraband_price_mult: 1.0,      // baseline
    connection_quality: 0.5,
    guard_corruption_cost_mult: 1.0,
    visiting_frequency_days: 7,
    drug_testing: false,
    phone_smuggle_chance: 0.20,
    max_relationship_stage: 5,       // brothers possible with long sentences
    sentence_reduction_possible: true,
    good_behavior_multiplier: 1.0,
  },
  federal_pen: {
    type: 'federal_pen',
    choice_blocks_per_day: 4,
    shakedown_chance: 0.12,
    violence_base: 0.10,
    contraband_price_mult: 1.8,
    connection_quality: 0.8,         // best connections in the system
    guard_corruption_cost_mult: 1.8,
    visiting_frequency_days: 14,     // less frequent visits
    drug_testing: true,
    phone_smuggle_chance: 0.10,
    max_relationship_stage: 5,
    sentence_reduction_possible: false, // federal = no parole
    good_behavior_multiplier: 0.2,
  },
  dutch_prison: {
    type: 'dutch_prison',
    choice_blocks_per_day: 6,        // most freedom
    shakedown_chance: 0.05,
    violence_base: 0.03,             // lowest violence
    contraband_price_mult: 0.6,      // easier to get things
    connection_quality: 0.6,         // ecstasy network connections
    guard_corruption_cost_mult: 2.0, // harder to bribe (well-paid guards)
    visiting_frequency_days: 3,      // frequent visits
    drug_testing: true,
    phone_smuggle_chance: 0.25,      // more relaxed security
    max_relationship_stage: 5,
    sentence_reduction_possible: true,
    good_behavior_multiplier: 1.5,   // Netherlands rewards good behavior most
  },
  colombian_prison: {
    type: 'colombian_prison',
    choice_blocks_per_day: 5,
    shakedown_chance: 0.06,
    violence_base: 0.15,             // highest violence
    contraband_price_mult: 0.4,      // everything available for a price
    connection_quality: 0.9,         // cocaine source connections
    guard_corruption_cost_mult: 0.3, // cheapest to bribe
    visiting_frequency_days: 2,      // very frequent, conjugal visits
    drug_testing: false,
    phone_smuggle_chance: 0.40,      // phones everywhere
    max_relationship_stage: 5,
    sentence_reduction_possible: true,
    good_behavior_multiplier: 0.8,
  },
  mexican_prison: {
    type: 'mexican_prison',
    choice_blocks_per_day: 5,
    shakedown_chance: 0.07,
    violence_base: 0.18,             // very high violence
    contraband_price_mult: 0.5,
    connection_quality: 0.7,         // cartel connections
    guard_corruption_cost_mult: 0.4,
    visiting_frequency_days: 3,
    drug_testing: false,
    phone_smuggle_chance: 0.35,
    max_relationship_stage: 5,
    sentence_reduction_possible: true,
    good_behavior_multiplier: 0.6,
  },
};

// ════════════════════════════════════════════════════════════
// CITY → FACILITY MAPPING — Real facility names
// ════════════════════════════════════════════════════════════

export interface CityFacility {
  county: { name: string; type: FacilityType };
  state_or_federal: { name: string; type: FacilityType };
  federal_detention?: { name: string; type: FacilityType }; // MCC/MDC cities only
}

export const CITY_FACILITIES: Record<string, CityFacility> = {
  new_york: {
    county: { name: 'Rikers Island', type: 'county_jail' },
    state_or_federal: { name: 'Sing Sing Correctional', type: 'state_prison' },
    federal_detention: { name: 'MCC New York', type: 'federal_detention' },
  },
  chicago: {
    county: { name: 'Cook County Jail', type: 'county_jail' },
    state_or_federal: { name: 'Stateville Correctional', type: 'state_prison' },
    federal_detention: { name: 'MCC Chicago', type: 'federal_detention' },
  },
  los_angeles: {
    county: { name: 'Twin Towers / LA County Jail', type: 'county_jail' },
    state_or_federal: { name: 'San Quentin State Prison', type: 'state_prison' },
    federal_detention: { name: 'MDC Los Angeles', type: 'federal_detention' },
  },
  miami: {
    county: { name: 'Miami-Dade County Jail', type: 'county_jail' },
    state_or_federal: { name: 'Florida State Prison', type: 'state_prison' },
    federal_detention: { name: 'FDC Miami', type: 'federal_detention' },
  },
  houston: {
    county: { name: 'Harris County Jail', type: 'county_jail' },
    state_or_federal: { name: 'Huntsville Unit', type: 'state_prison' },
    // No federal detention center — contract beds at county
  },
  detroit: {
    county: { name: 'Wayne County Jail', type: 'county_jail' },
    state_or_federal: { name: 'Jackson State Prison', type: 'state_prison' },
    // No federal detention center — contract beds at county
  },
  amsterdam: {
    county: { name: 'Bijlmerbajes', type: 'dutch_prison' },
    state_or_federal: { name: 'Scheveningen Prison', type: 'dutch_prison' },
  },
  medellin: {
    county: { name: 'Bellavista Prison', type: 'colombian_prison' },
    state_or_federal: { name: 'La Catedral', type: 'colombian_prison' },
  },
  tijuana: {
    county: { name: 'La Mesa Prison', type: 'mexican_prison' },
    state_or_federal: { name: 'El Hongo Federal Prison', type: 'mexican_prison' },
  },
};

// ════════════════════════════════════════════════════════════
// TIME BLOCKS — Prison daily schedule
// ════════════════════════════════════════════════════════════

export type TimeBlock = 'early_morning' | 'morning' | 'midday' | 'afternoon' | 'evening' | 'night' | 'lights_out';

export interface TimeBlockDef {
  name: TimeBlock;
  label: string;
  startHour: number;     // game hour (0-23)
  endHour: number;
  isChoiceBlock: boolean; // can player choose location?
  defaultLocation: string;
  availableLocations: string[];
}

export const TIME_BLOCKS: TimeBlockDef[] = [
  {
    name: 'early_morning', label: '6:00 AM - Count & Breakfast',
    startHour: 6, endHour: 8,
    isChoiceBlock: false, defaultLocation: 'cell_block',
    availableLocations: ['cell_block'],
  },
  {
    name: 'morning', label: '8:00 AM - Morning Block',
    startHour: 8, endHour: 11,
    isChoiceBlock: true, defaultLocation: 'yard',
    availableLocations: ['yard', 'library', 'workshop', 'chapel', 'commissary'],
  },
  {
    name: 'midday', label: '11:00 AM - Lunch & Count',
    startHour: 11, endHour: 13,
    isChoiceBlock: false, defaultLocation: 'commissary',
    availableLocations: ['commissary'],
  },
  {
    name: 'afternoon', label: '1:00 PM - Afternoon Block',
    startHour: 13, endHour: 16,
    isChoiceBlock: true, defaultLocation: 'yard',
    availableLocations: ['yard', 'library', 'workshop', 'chapel', 'visiting_room', 'commissary'],
  },
  {
    name: 'evening', label: '4:00 PM - Dinner & Rec',
    startHour: 16, endHour: 19,
    isChoiceBlock: true, defaultLocation: 'yard',
    availableLocations: ['yard', 'cell_block', 'chapel', 'commissary'],
  },
  {
    name: 'night', label: '7:00 PM - Night Block',
    startHour: 19, endHour: 22,
    isChoiceBlock: true, defaultLocation: 'cell_block',
    availableLocations: ['cell_block', 'yard'],  // limited
  },
  {
    name: 'lights_out', label: '10:00 PM - Lights Out',
    startHour: 22, endHour: 6,
    isChoiceBlock: false, defaultLocation: 'cell_block',
    availableLocations: ['cell_block'],
  },
];

// ════════════════════════════════════════════════════════════
// LOCATIONS — XP and activity at each location
// ════════════════════════════════════════════════════════════

export type PrisonLocation = 'cell_block' | 'yard' | 'commissary' | 'visiting_room'
  | 'library' | 'workshop' | 'chapel' | 'court_bus' | 'infirmary';

export interface LocationConfig {
  socialLevel: number;        // 0-1, how much relationship building happens
  riskLevel: number;          // 0-1, chance of incidents
  xpGrants: Partial<Record<PrisonSkillName, number>>; // XP per block spent here
  maxAgentsPresent: number;   // how many NPCs can be here at once
}

export const LOCATION_CONFIG: Record<PrisonLocation, LocationConfig> = {
  cell_block: {
    socialLevel: 0.3, riskLevel: 0.2,
    xpGrants: { patience: 3, languages: 2 },
    maxAgentsPresent: 2,  // cellmate only
  },
  yard: {
    socialLevel: 0.8, riskLevel: 0.5,
    xpGrants: { fighting: 5, networking: 3, intimidation: 2 },
    maxAgentsPresent: 8,
  },
  commissary: {
    socialLevel: 0.6, riskLevel: 0.2,
    xpGrants: { hustle: 5, networking: 2 },
    maxAgentsPresent: 5,
  },
  visiting_room: {
    socialLevel: 0.2, riskLevel: 0.1,
    xpGrants: { networking: 3 },
    maxAgentsPresent: 1,  // visitor only
  },
  library: {
    socialLevel: 0.3, riskLevel: 0.05,
    xpGrants: { legal_knowledge: 6, languages: 4, patience: 2 },
    maxAgentsPresent: 3,
  },
  workshop: {
    socialLevel: 0.5, riskLevel: 0.15,
    xpGrants: { chemistry: 5, cooking: 4, hustle: 2 },
    maxAgentsPresent: 4,
  },
  chapel: {
    socialLevel: 0.5, riskLevel: 0.02,
    xpGrants: { patience: 4, networking: 3 },
    maxAgentsPresent: 4,
  },
  court_bus: {
    socialLevel: 0.4, riskLevel: 0.3,
    xpGrants: { networking: 5 },
    maxAgentsPresent: 6,  // random encounters
  },
  infirmary: {
    socialLevel: 0.2, riskLevel: 0.05,
    xpGrants: { patience: 2 },
    maxAgentsPresent: 2,
  },
};

// ════════════════════════════════════════════════════════════
// RELATIONSHIP STAGES
// ════════════════════════════════════════════════════════════

export const RELATIONSHIP_STAGES = [
  'awareness', 'testing', 'building', 'bonding', 'locked_in', 'brothers',
] as const;
export type RelationshipStage = typeof RELATIONSHIP_STAGES[number];

export interface RelationshipStageConfig {
  trustMin: number;          // min trust to enter this stage
  interactionsMin: number;   // min interactions required
  daysMin: number;           // min real days of knowing each other
  trustGainPerInteraction: [number, number]; // [min, max] trust gained
  unlocks: string[];         // what becomes available
}

export const RELATIONSHIP_STAGE_CONFIG: Record<RelationshipStage, RelationshipStageConfig> = {
  awareness: {
    trustMin: 0, interactionsMin: 0, daysMin: 0,
    trustGainPerInteraction: [1, 3],
    unlocks: ['basic_conversation'],
  },
  testing: {
    trustMin: 10, interactionsMin: 3, daysMin: 1,
    trustGainPerInteraction: [2, 5],
    unlocks: ['small_favors', 'trade'],
  },
  building: {
    trustMin: 25, interactionsMin: 8, daysMin: 3,
    trustGainPerInteraction: [3, 6],
    unlocks: ['skill_teaching', 'contraband_access', 'intel_sharing'],
  },
  bonding: {
    trustMin: 50, interactionsMin: 15, daysMin: 7,
    trustGainPerInteraction: [4, 8],
    unlocks: ['connection_intro', 'protection_offer', 'crew_potential'],
  },
  locked_in: {
    trustMin: 75, interactionsMin: 25, daysMin: 14,
    trustGainPerInteraction: [2, 4],
    unlocks: ['deep_intel', 'loyalty_bonus', 'outside_contact'],
  },
  brothers: {
    trustMin: 90, interactionsMin: 40, daysMin: 30,
    trustGainPerInteraction: [1, 2],
    unlocks: ['lifetime_connection', 'crew_loyalty_bonus', 'prison_rep_transfer'],
  },
};

// ════════════════════════════════════════════════════════════
// SKILLS — Prison-only progression
// ════════════════════════════════════════════════════════════

export type PrisonSkillName = 'fighting' | 'chemistry' | 'legal_knowledge' | 'networking'
  | 'languages' | 'hustle' | 'patience' | 'cooking' | 'intimidation';

export interface SkillLevelConfig {
  xpRequired: number;
  outsideBenefit: string;    // description of what this gives on release
}

export const SKILL_LEVELS: Record<number, SkillLevelConfig> = {
  1: { xpRequired: 100,  outsideBenefit: 'Minor bonus' },
  2: { xpRequired: 300,  outsideBenefit: 'Significant bonus' },
  3: { xpRequired: 700,  outsideBenefit: 'Expert-level advantage' },
};

export const SKILL_OUTSIDE_EFFECTS: Record<PrisonSkillName, Record<number, string>> = {
  fighting: {
    1: 'crew_respect_bonus_5pct',
    2: 'robbery_resistance_15pct',
    3: 'intimidation_factor_25pct',
  },
  chemistry: {
    1: 'ghb_purity_bonus_5pct',
    2: 'ketamine_production_unlock',
    3: 'all_production_purity_15pct',
  },
  legal_knowledge: {
    1: 'bail_reduction_10pct',
    2: 'sentence_reduction_15pct',
    3: 'arrest_evasion_chance_10pct',
  },
  networking: {
    1: 'connection_build_speed_10pct',
    2: 'connection_build_speed_20pct',
    3: 'tier_up_speed_30pct',
  },
  languages: {
    1: 'spanish_basic_price_discount_3pct',
    2: 'spanish_fluent_price_discount_8pct',
    3: 'dutch_spanish_bilingual_discount_12pct',
  },
  hustle: {
    1: 'buy_sell_margin_bonus_3pct',
    2: 'buy_sell_margin_bonus_6pct',
    3: 'negotiation_bonus_10pct',
  },
  patience: {
    1: 'heat_generation_reduced_5pct',
    2: 'heat_generation_reduced_10pct',
    3: 'heat_generation_reduced_15pct',
  },
  cooking: {
    1: 'production_speed_bonus_10pct',
    2: 'production_speed_bonus_20pct',
    3: 'production_cost_reduced_15pct',
  },
  intimidation: {
    1: 'spot_protection_bonus_5pct',
    2: 'rival_deterrence_15pct',
    3: 'crew_loyalty_bonus_10pct',
  },
};

// ════════════════════════════════════════════════════════════
// ECONOMY — Prison micro-economy constants
// ════════════════════════════════════════════════════════════

export const PRISON_ECONOMY = {
  // Starting commissary (in cigarette-equivalents)
  starting_commissary: 50,

  // Daily passive income (odd jobs, kitchen duty, etc.)
  daily_passive_income: 5,

  // Protection costs (weekly, in cigarettes)
  protection_cost: {
    basic: 50,      // don't get randomly targeted
    connected: 150,  // shot-caller protection, better cell assignment
    shot_caller: 0,  // you ARE the protection
  },

  // Commissary store prices
  store_prices: {
    ramen: 2,
    tuna: 5,
    coffee: 3,
    tobacco: 1,
    phone_time_block: 15,
    magazine: 4,
    candy: 1,
  },

  // Contraband base prices (modified by facility profile)
  contraband_prices: {
    smuggled_phone: 200,
    marijuana_joint: 30,
    pills: 50,
    alcohol: 40,
    weapon_shiv: 80,
    tattoo: 25,
  },

  // Earning activities
  earning: {
    favor_for_shotcaller: [5, 15],
    middleman_cut: 0.10,           // 10% cut for brokering deals
    protection_providing: [10, 30], // per-week income from running protection
    gambling_min_bet: 5,
    gambling_max_bet: 100,
  },

  // Outside money -> commissary conversion
  cash_to_commissary_rate: 0.01,   // $1 = 0.01 cigarettes (so $5000 = 50 cigs)

  // Phone tier costs & limits
  phone_tiers: {
    payphone: { sms_per_day: 3, cost: 0, risk: 0 },
    commissary: { sms_per_day: 12, cost: 15, risk: 0 },       // 15 cigs/day
    smuggled: { sms_per_day: 999, cost: 200, risk: 0.08 },    // one-time buy, daily shakedown risk
  },
};

// ════════════════════════════════════════════════════════════
// EVENTS — Probability weights for prison events
// ════════════════════════════════════════════════════════════

export const PRISON_EVENT_WEIGHTS = {
  // Per-day chances (modified by facility profile)
  shakedown: 0.08,
  fight_nearby: 0.10,
  fight_involved: 0.04,     // player directly in fight
  stabbing: 0.02,
  riot: 0.005,
  lockdown: 0.03,
  new_inmate: 0.15,
  inmate_release: 0.10,
  court_bus: 0.08,           // chance of going to court on a given day (county only)
  drug_test: 0.05,           // only in facilities with drug testing
  guard_change: 0.03,        // guard rotation, affects relationships
  shot_caller_challenge: 0.01,

  // Protection modifiers
  protection_prevents_fight: 0.70,  // 70% chance protection stops a fight
  protection_prevents_theft: 0.80,

  // Good behavior
  good_behavior_threshold: 5,       // days without incidents = good behavior day
  good_behavior_sentence_reduction_pct: 0.005, // 0.5% per good behavior day
};

// ════════════════════════════════════════════════════════════
// SHOT-CALLER SYSTEM
// ════════════════════════════════════════════════════════════

export const SHOT_CALLER = {
  respect_to_challenge: 70,          // need 70+ trust with enough inmates
  challenge_success_base: 0.30,      // base success chance
  fighting_skill_bonus: 0.10,        // per fighting level
  ally_count_bonus: 0.05,            // per allied inmate
  benefits: {
    commissary_income_per_day: 20,
    protection_free: true,
    contraband_price_discount: 0.30,
    relationship_speed_bonus: 1.5,
    phone_tier_free: 'commissary' as const,
  },
  obligations_on_release: {
    favor_chance: 0.60,              // 60% chance of post-release obligations
    favor_types: ['move_product', 'hire_contact', 'pay_tribute'],
  },
};

// ════════════════════════════════════════════════════════════
// OUTSIDE COSTS — What decays while imprisoned
// ════════════════════════════════════════════════════════════

export const OUTSIDE_COSTS = {
  // These match main game config but are re-stated for clarity
  connection_decay_mult: PRISON.imprisoned_conn_decay_mult, // 2.0x
  crew_decay_per_day: PRISON.imprisoned_crew_decay,          // 0.15/day
  heat_reduction_per_day: PRISON.release_heat_reduction_per_day, // 0.5/day
  territory_bleed_per_day: 0.02,     // 2% territory loss per day
  venue_decay_per_day: 0.01,         // venue quality drops
  stash_theft_chance_per_day: 0.03,  // 3% daily chance of stash being found/stolen
};

// ════════════════════════════════════════════════════════════
// SIMULATION — Tick mapping for prison
// ════════════════════════════════════════════════════════════

export const PRISON_SIM = {
  ticks_per_time_block: 411,   // 2880 / 7 ≈ 411 ticks per time block
  time_blocks_per_day: 7,
  ticks_per_day: 2880,         // matches main sim
  // In accelerated sim, process one full prison day per loop iteration
};

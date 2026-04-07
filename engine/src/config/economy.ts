/**
 * Economy configuration — tiers, rings, venues, assets, lifestyle, deal windows.
 */

import type { City } from './cities.js';

// ════════════════════════════════════════════════════════════
// INTRODUCTION REQUIREMENTS — trust-based progression to higher-tier suppliers
// ════════════════════════════════════════════════════════════
export const INTRODUCTION_REQUIREMENTS = {
  min_trust: 70,           // reliability_score >= 70 to trigger introduction
  rep_threshold: { 2: 20, 3: 40, 4: 60, 5: 80 } as Record<number, number>,
  initial_trust: 20,       // vouched introduction starts with trust 20
  max_heat: 50,            // too hot = supplier won't risk introducing you
};

// ════════════════════════════════════════════════════════════
// CONNECTION COOLDOWN — supplier unavailability after a deal
// ════════════════════════════════════════════════════════════
// After you buy from someone, they're unavailable for a while.
// They need to re-up, lay low, handle other customers.
// Higher tier = busier supplier = slightly shorter cooldown (they're more professional).
// This forces players to diversify connections rather than spam one supplier.

export const CONNECTION_COOLDOWN = {
  /** Base cooldown in minutes after a buy, by NPC world-tier.
   *  Higher-tier NPCs are bigger operations — restock faster.
   *  Trust reduces cooldown up to 30% (loyal customers get priority).
   *  Trust decay is separate — starts after 10 days of no contact. */
  base_minutes: {
    1: 60,    // 1 hour — street-level corner boy
    2: 45,    // 45 min — wholesaler, better supply chain
    3: 30,    // 30 min — importer, professional operation
    4: 20,    // 20 min — exporter, always stocked
    5: 10,    // 10 min — source-level, unlimited supply
  } as Record<number, number>,

  /** Bonus heat per repeated buy from same connection within 24h */
  pattern_heat_per_buy: 0.3, // reduced from 0.5

  /** After this many buys from same connection in 24h, cops get tipped */
  cop_tip_threshold: 6, // raised from 4 — more buys before suspicion
} as const;

// ════════════════════════════════════════════════════════════
// RINGS (progression levels)
// ════════════════════════════════════════════════════════════

export const RINGS: Record<string, { max_asset_value: number | null; label: string; color: string; threat: string }> = {
  street:        { max_asset_value: 50000,   label: 'Street Level',   color: '#888', threat: 'low' },
  city:          { max_asset_value: 250000,  label: 'City Level',     color: '#4a9', threat: 'medium' },
  faction:       { max_asset_value: 1000000, label: 'Faction Level',  color: '#fc0', threat: 'high' },
  cross_faction: { max_asset_value: 5000000, label: 'Cross-Faction',  color: '#f80', threat: 'very_high' },
  source:        { max_asset_value: null,    label: 'Source Level',   color: '#f44', threat: 'existential' },
};

// ════════════════════════════════════════════════════════════
// VENUES
// ════════════════════════════════════════════════════════════

export type VenueType =
  | 'bar' | 'rave_venue' | 'nightclub' | 'strip_joint' | 'escort_agency'
  // Venue expansion — world venue subtypes
  | 'mega_club' | 'mid_club' | 'after_hours' | 'after_after_hours'
  | 'coffee_shop' | 'barbershop' | 'bodega' | 'auto_shop' | 'pool_hall'
  | 'social_club' | 'car_wash' | 'pawn_shop' | 'recording_studio'
  | 'trap_house' | 'party_store' | 'pharmacy' | 'diner' | 'check_casher';

export interface VenueConfig {
  build_cost_min: number;
  build_cost_max: number;
  buy_cost_min: number;
  buy_cost_max: number;
  weekly_revenue: number;
  weekly_launder_cap: number;
  launder_rate: number;
  heat_risk: string;
}

export const VENUES: Partial<Record<VenueType, VenueConfig>> & Record<'bar' | 'rave_venue' | 'nightclub' | 'strip_joint' | 'escort_agency', VenueConfig> = {
  // Launder rates scale with capacity+risk: high-volume sketchy venues charge more, legit low-volume venues charge less
  bar:            { build_cost_min: 40000, build_cost_max: 80000, buy_cost_min: 80000, buy_cost_max: 150000, weekly_revenue: 2000, weekly_launder_cap: 15000, launder_rate: 0.08, heat_risk: 'low' },
  rave_venue:     { build_cost_min: 20000, build_cost_max: 60000, buy_cost_min: 50000, buy_cost_max: 120000, weekly_revenue: 4000, weekly_launder_cap: 30000, launder_rate: 0.12, heat_risk: 'medium' },
  nightclub:      { build_cost_min: 150000, build_cost_max: 400000, buy_cost_min: 300000, buy_cost_max: 800000, weekly_revenue: 8000, weekly_launder_cap: 80000, launder_rate: 0.15, heat_risk: 'medium' },
  strip_joint:    { build_cost_min: 100000, build_cost_max: 300000, buy_cost_min: 200000, buy_cost_max: 600000, weekly_revenue: 6000, weekly_launder_cap: 60000, launder_rate: 0.18, heat_risk: 'medium' },
  escort_agency:  { build_cost_min: 30000, build_cost_max: 80000, buy_cost_min: 60000, buy_cost_max: 150000, weekly_revenue: 3000, weekly_launder_cap: 120000, launder_rate: 0.25, heat_risk: 'high' },
  check_casher:   { build_cost_min: 8000, build_cost_max: 25000, buy_cost_min: 15000, buy_cost_max: 40000, weekly_revenue: 1500, weekly_launder_cap: 50000, launder_rate: 0.10, heat_risk: 'medium' },
};

export const VENUE_CONFIG = {
  event_types: {
    rave_party:  { revenue_mult: 3.0, heat: 5, prep_hours: 24 },
    fight_night: { revenue_mult: 2.0, heat: 8, prep_hours: 12 },
    vip_night:   { revenue_mult: 2.5, heat: 3, prep_hours: 24 },
  },
  harassment_types: {
    bribe_inspector: { harassment: 10, revenue_penalty: 0.10, heat: 2 },
    scare_customers: { harassment: 15, revenue_penalty: 0.20, heat: 0 },
    trash_venue:     { harassment: 25, revenue_penalty: 0.30, heat: 5 },
    poach_manager:   { harassment: 5, loyalty_hit: 15, heat: 0 },
  },
};

// ════════════════════════════════════════════════════════════
// ASSETS
// ════════════════════════════════════════════════════════════

export interface AssetDef {
  name: string;
  subtype: string;
  price?: number;
  price_min?: number;
  price_max?: number;
  status_tier?: string;
  // Extended fields — engines use defaults when absent
  visible?: boolean;         // shows on leaderboard (default true)
  seizable?: boolean;        // cops can seize (default true)
  heat_on_dirty_purchase?: number; // heat spike when buying with dirty cash (default: price/10000)
  weekly_maintenance?: number;     // ongoing weekly cost (dock fees, insurance, etc.)
  utility?: string;          // functional role: 'communication', 'transport', 'smuggling', 'storage', 'status', 'connection_unlock'
}

export const ASSETS = {
  communication: [
    { name: 'Beeper', subtype: 'beeper', price: 200, status_tier: 'entry', visible: true, seizable: false, utility: 'status' },
    { name: 'Brick Phone', subtype: 'communication', price_min: 1000, price_max: 3000, status_tier: 'mid', visible: false, seizable: true, utility: 'communication' },
    { name: 'Car Phone', subtype: 'communication', price_min: 2000, price_max: 5000, status_tier: 'high', visible: false, seizable: true, utility: 'communication' },
    { name: 'Burner Phones', subtype: 'communication', price: 500, status_tier: 'mid', visible: false, seizable: false, utility: 'communication' },
  ] as AssetDef[],
  vehicles: [
    { name: 'Used Car', subtype: 'car', price_min: 3000, price_max: 8000, status_tier: 'street', utility: 'transport' },
    { name: 'BMW 5 Series', subtype: 'car', price: 45000, status_tier: 'high', heat_on_dirty_purchase: 5, utility: 'transport' },
    { name: 'Mercedes S-Class', subtype: 'car', price: 65000, status_tier: 'high', heat_on_dirty_purchase: 7, utility: 'transport' },
    { name: 'Porsche 911 Turbo', subtype: 'car', price: 110000, status_tier: 'very_high', heat_on_dirty_purchase: 12, utility: 'transport' },
    { name: 'Ferrari 348', subtype: 'car', price: 130000, status_tier: 'very_high', heat_on_dirty_purchase: 15, utility: 'transport' },
    { name: 'Lamborghini Diablo', subtype: 'car', price: 240000, status_tier: 'very_high', heat_on_dirty_purchase: 25, utility: 'transport' },
    { name: 'Speedboat', subtype: 'boat', price_min: 50000, price_max: 150000, status_tier: 'high', weekly_maintenance: 200, utility: 'smuggling' },
    { name: 'Yacht', subtype: 'yacht', price: 500000, status_tier: 'elite', weekly_maintenance: 1500, heat_on_dirty_purchase: 40, utility: 'connection_unlock' },
  ] as AssetDef[],
  real_estate: [
    { name: 'Apartment', subtype: 'apartment', price_min: 80000, price_max: 300000, status_tier: 'mid', utility: 'storage' },
    { name: 'House', subtype: 'house', price_min: 150000, price_max: 500000, status_tier: 'high', utility: 'storage' },
    { name: 'Luxury Home', subtype: 'house', price_min: 500000, price_max: 2000000, status_tier: 'very_high', heat_on_dirty_purchase: 30, utility: 'storage' },
    { name: 'Waterfront Estate', subtype: 'house', price: 1500000, status_tier: 'elite', heat_on_dirty_purchase: 50, weekly_maintenance: 500, utility: 'connection_unlock' },
  ] as AssetDef[],
  status_items: [
    { name: 'Gold Chain', subtype: 'jewelry', price: 2500, status_tier: 'street', utility: 'status' },
    { name: 'Rolex Submariner', subtype: 'watch', price: 8000, status_tier: 'mid', utility: 'status' },
    { name: 'Designer Suit', subtype: 'clothing', price: 3000, status_tier: 'mid', seizable: false, utility: 'status' },
    { name: 'Diamond Pinky Ring', subtype: 'jewelry', price: 15000, status_tier: 'high', utility: 'status' },
    { name: 'Fur Coat', subtype: 'clothing', price: 25000, status_tier: 'high', utility: 'status' },
    { name: 'Art Collection', subtype: 'art', price_min: 50000, price_max: 500000, status_tier: 'very_high', utility: 'status' },
    { name: 'Rolex Day-Date', subtype: 'watch', price: 35000, status_tier: 'very_high', utility: 'status' },
  ] as AssetDef[],
};

// Asset economy constants
export const ASSET_HEAT = {
  visibility_heat_per_100k: 0.10,    // ongoing heat per $100K visible assets per tick (was 0.3 — too punishing)
  dirty_purchase_multiplier: 3.0,     // 3x heat when buying with dirty cash vs clean
  seizure_threshold_heat: 60,         // cops start eyeing assets above this heat
  dirty_purchase_base_per_10k: 1.0,   // 1 heat per $10K spent dirty (when no specific heat_on_dirty_purchase)
};

// Re-export the template-based asset catalog
export {
  ASSET_TEMPLATES,
  getAvailableAssets,
  resolveAssetPrice,
  findTemplate,
  meetsRingGate,
  DEPRECIATION_CONFIG,
  CITY_ASSET_MULTIPLIERS,
} from './asset-catalog.js';
export type { AssetTemplate, RingGate, AssetTemplateCategory } from './asset-catalog.js';

// ════════════════════════════════════════════════════════════
// LIFESTYLE
// ════════════════════════════════════════════════════════════

export type LifestyleTier = 'homeless' | 'crash_pad' | 'studio' | 'apartment' | 'condo' | 'penthouse';

export interface LifestyleTierConfig {
  label: string;
  weekly_cost: Record<City, number>;
}

export const LIFESTYLE: Record<LifestyleTier, LifestyleTierConfig> = {
  homeless: {
    label: 'Homeless',
    weekly_cost: { new_york: 0, miami: 0, chicago: 0, houston: 0, los_angeles: 0, detroit: 0, amsterdam: 0, medellin: 0, tijuana: 0 },
  },
  crash_pad: {
    label: 'Crash Pad',
    weekly_cost: { new_york: 50, miami: 35, chicago: 30, houston: 25, los_angeles: 40, detroit: 25, amsterdam: 35, medellin: 15, tijuana: 15 },
  },
  studio: {
    label: 'Studio',
    weekly_cost: { new_york: 175, miami: 125, chicago: 100, houston: 80, los_angeles: 150, detroit: 90, amsterdam: 100, medellin: 40, tijuana: 40 },
  },
  apartment: {
    label: 'Apartment',
    weekly_cost: { new_york: 350, miami: 250, chicago: 200, houston: 150, los_angeles: 300, detroit: 175, amsterdam: 200, medellin: 80, tijuana: 80 },
  },
  condo: {
    label: 'Condo',
    weekly_cost: { new_york: 600, miami: 450, chicago: 375, houston: 300, los_angeles: 525, detroit: 350, amsterdam: 400, medellin: 150, tijuana: 150 },
  },
  penthouse: {
    label: 'Penthouse',
    weekly_cost: { new_york: 1000, miami: 800, chicago: 650, houston: 500, los_angeles: 900, detroit: 600, amsterdam: 700, medellin: 300, tijuana: 300 },
  },
};

// ════════════════════════════════════════════════════════════
// LIVING EXPENSES — weekly food/transport/basics per city (90s-accurate)
// ════════════════════════════════════════════════════════════

export const LIVING_EXPENSES: Record<City, number> = {
  detroit: 35,       // Collapsed economy, cheapest US city — $5/day
  houston: 45,       // Low cost, sprawl
  chicago: 55,       // Moderate, south side is cheap
  miami: 60,         // Gotta look right in Miami
  los_angeles: 65,   // Car-dependent but 90s gas was $1/gal
  new_york: 80,      // Everything costs more but this is 1996
  amsterdam: 70,     // European but guilders were reasonable
  medellin: 15,      // Colombian cost of living was nothing in the 90s
  tijuana: 15,       // Mexico prices, peso crisis made everything dirt cheap
};

// ════════════════════════════════════════════════════════════
// SHELTER PROTECTION — offline vulnerability per tier
// ════════════════════════════════════════════════════════════

/** Chance per offline check of a random negative event (robbery, cop hassle, attack) */
export const SHELTER_PROTECTION: Record<LifestyleTier, number> = {
  homeless: 0.35,     // High risk — you're sleeping on the street
  crash_pad: 0.15,    // Rough neighborhood, door can get kicked in
  studio: 0.08,       // Basic lock, basic area
  apartment: 0.04,    // Decent security
  condo: 0.015,       // Doorman, gated
  penthouse: 0.005,   // Only warrants or serious hit squads
};

// ════════════════════════════════════════════════════════════
// DIRTY RENT HEAT — heat from paying rent with dirty cash at upper tiers
// ════════════════════════════════════════════════════════════

export const DIRTY_RENT_HEAT: Partial<Record<LifestyleTier, number>> = {
  condo: 1.5,       // Condo management notices large dirty cash
  penthouse: 3.0,   // Penthouse landlord is very suspicious
};

// ════════════════════════════════════════════════════════════
// EVICTION CONFIG
// ════════════════════════════════════════════════════════════

export const EVICTION_CONFIG = {
  warning_week: 1,        // First missed payment: warning SMS
  threat_week: 2,         // Second missed: threatening SMS
  evict_week: 3,          // Third missed: evicted → homeless
  homeless_hunger_mult: 1.5,  // Hunger builds 50% faster when homeless
  homeless_cred_loss: 2,      // Street cred loss per week when homeless
  homeless_heat_gain: 1,      // Heat per week from cops hassling you
};

// ════════════════════════════════════════════════════════════
// HUNGER THRESHOLDS
// ════════════════════════════════════════════════════════════

export const HUNGER = {
  growth_per_week: 10,          // Hunger increase when living expenses not paid
  recovery_per_week: 15,        // Hunger decrease when paid
  partial_payment_threshold: 0.5, // Paying >50% keeps hunger flat
  // Energy penalties removed — Business/Party mode replaces energy system
  cred_loss_threshold: 50,      // At 50+ hunger: -1 street cred/week
  visible_threshold: 40,        // At 40+: others can see you look rough
  death_threshold: 100,         // Death at 100
  death_chance_per_tick: 0.02,  // 2% per tick once at 100 (same pattern as addiction)
};

// ════════════════════════════════════════════════════════════
// OWNED PROPERTY PROTECTION — living in owned real estate
// ════════════════════════════════════════════════════════════

/** Map asset value to equivalent shelter tier when living in owned property */
export function getOwnedPropertyTier(assetValue: number): LifestyleTier {
  if (assetValue >= 500000) return 'penthouse';
  if (assetValue >= 200000) return 'condo';
  if (assetValue >= 75000) return 'apartment';
  if (assetValue >= 25000) return 'studio';
  return 'crash_pad';
}

// ════════════════════════════════════════════════════════════
// ECONOMIC GOVERNOR — Supply Injection Control (Fix 1)
// ════════════════════════════════════════════════════════════

export const ECONOMIC_GOVERNOR = {
  // Daily supply injection per city (units/game day = 2880 ticks)
  // Source cities: raw production — cheapest, highest quality, highest volume
  // US cities: syndicate distribution — the 90s drug economy was massive,
  //   players are a rounding error. Syndicates keep cities stocked via
  //   import pipelines. Quotas reflect each city's real drug prevalence.
  source_production: {
    // Source countries — LOCAL supplier restocking, NOT global production.
    // Global production fantasy is handled by source-buy routes & smuggling.
    // Quotas = ~80% of local DEMAND_POOLS (same ratio as US cities).
    amsterdam: { ecstasy: 2400, cocaine: 0, marijuana: 800 },
    medellin:  { ecstasy: 800, cocaine: 1600, marijuana: 1200 },
    tijuana:   { ecstasy: 0, cocaine: 800, marijuana: 1600 },
    // US cities — syndicate distribution. Quotas = ~80% of DEMAND_POOLS.
    // The 90s drug economy was so big players are a rounding error.
    // Syndicates fill most demand; players compete at the margins.
    // This creates opportunity: buy from syndicate at markup, sell where demand > supply.
    miami:       { ecstasy: 4000, cocaine: 9600, marijuana: 1200 },
    new_york:    { ecstasy: 6400, cocaine: 12000, marijuana: 2400 },
    chicago:     { ecstasy: 3200, cocaine: 6400, marijuana: 1600 },
    los_angeles: { ecstasy: 4800, cocaine: 8000, marijuana: 2800 },
    detroit:     { ecstasy: 1600, cocaine: 3200, marijuana: 1200 },
    houston:     { ecstasy: 2000, cocaine: 4000, marijuana: 2000 },
  } as Record<string, Record<string, number>>,

  // How much of daily production restocks per economy tick
  // Economy tick = every 3rd slow tick. Slow ticks = every 60 fast ticks (30s each).
  // Fast ticks/day = 2880. Slow ticks/day = 48. Economy ticks/day = 16.
  restock_fraction: 1 / 16,

  // AI dealer won't buy if inventory > this × daily sell capacity
  dealer_inventory_cap_mult: 2.0,

  // Estimated daily sell per territory slot per rank
  dealer_daily_sell_base: 30,
  dealer_daily_sell_rank_mult: 1.5,

  // Supplier max inventory = this × daily restock amount
  // Lowered from 5.0 — prevents multi-day supply accumulation that crashes markets
  supplier_max_inventory_mult: 2.0,

  // Per active human player in a city, reduce AI injection by this fraction
  human_displacement_pct: 0.15,
};

// ════════════════════════════════════════════════════════════
// PER-PLAYER SUPPLY LIMITS — prevents one player from draining a supplier
// ════════════════════════════════════════════════════════════

export const PLAYER_SUPPLY_LIMITS = {
  /** Max units a player can buy from a single supplier per day, by connection tier */
  daily_limit_by_tier: {
    1: 50,      // street-level: small quantities
    2: 150,     // trusted: moderate
    3: 400,     // professional: bulk
    4: 1000,    // partner: serious volume
    5: 2500,    // top-tier: major player
  } as Record<number, number>,

  /** Cooldown message */
  limit_message: "Your supplier can't move that much to you today. They got other customers too. Try again tomorrow or find another connect.",
};

// ════════════════════════════════════════════════════════════
// CONNECTION TRIBUTE — bringing something when you approach power
// ════════════════════════════════════════════════════════════

export const CONNECTION_TRIBUTE = {
  /** Cash tribute required to activate a drug connection, by tier */
  tribute_by_tier: {
    1: 0,        // street-level: no tribute needed
    2: 0,        // trusted: no tribute needed
    3: 7500,     // professional: $5K-10K range, use $7.5K
    4: 20000,    // partner: $15K-30K range, use $20K
    5: 75000,    // top-tier: $50K-100K range, use $75K
  } as Record<number, number>,

  /** City multiplier — source cities expect bigger tributes */
  city_multiplier: {
    amsterdam: 1.5,
    medellin: 1.3,
    tijuana: 1.2,
    new_york: 1.0,
    miami: 1.0,
    chicago: 0.9,
    houston: 0.9,
    los_angeles: 1.0,
    detroit: 0.8,
  } as Record<string, number>,

  /** Message when tribute is needed */
  pending_message: "I don't know you like that yet. Show me you're serious — bring something to the table first.",

  /** Message after tribute paid */
  paid_message: "Alright, we're good. You showed respect. Come see me when you need product.",
};

// ════════════════════════════════════════════════════════════
// SELL VOLUME LIMITS — caps daily retail throughput by ring level
// ════════════════════════════════════════════════════════════

export const SELL_VOLUME_LIMITS = {
  /** Max total units a player can sell per day across all spots, by ring */
  daily_cap_by_ring: {
    street: 100,        // street-level: hand-to-hand (was 50, bottlenecked economy — players hoarding 28K units)
    city: 200,          // city-level: crew moving weight
    faction: 500,       // faction: multi-spot operation
    cross_faction: 1000, // cross-faction: serious distribution
    source: 2000,       // source-level: empire-scale
  } as Record<string, number>,

  /** Crew members add this many units to daily cap each */
  crew_bonus_per_member: 15,

  /** Per-spot cooldown in minutes — can't sell at same spot back-to-back */
  spot_cooldown_minutes: 2,

  /** Max total sell price modifier (multiplicative cap) — prevents stacking exploits */
  max_price_modifier: 2.5,

  /** Message when daily cap hit */
  daily_cap_message: "You've moved enough product for today. The streets are watching — lay low until tomorrow.",

  /** Message when spot is on cooldown */
  spot_cooldown_message: "You just sold here. Don't burn the spot — come back in a few minutes.",
};

// ════════════════════════════════════════════════════════════
// DIRTY CASH RISK — robbery pressure, NOT heat (Fix 2 revised)
// The pressure on dirty cash is LOSING IT, not heat generation.
// ════════════════════════════════════════════════════════════

export const DIRTY_CASH_RISK = {
  // ── On-Person Robbery (street robbery scales with cash carried) ──
  // Chance bonus per $10K dirty cash ON PERSON (not stashed)
  robbery_per_10k: 0.01,
  robbery_cash_cap: 0.20,           // max +20% chance from cash alone

  // Loss % when robbed on the street — dirty cash on person is at risk
  loss_tiers: [
    { threshold: 0,      min: 0.15, max: 0.40 },  // under $10K: 15-40%
    { threshold: 10000,  min: 0.25, max: 0.55 },  // $10K-50K: 25-55%
    { threshold: 50000,  min: 0.35, max: 0.70 },  // $50K-200K: 35-70%
    { threshold: 200000, min: 0.50, max: 0.85 },  // $200K+: 50-85% — carrying this much is insane
  ],

  // ── Property Break-in (rare, much lower risk) ──
  property_breakin_base: 0.005,     // 0.5% per check — rare
  property_breakin_loss_min: 0.05,  // 5-20% of stashed cash at that property
  property_breakin_loss_max: 0.20,

  // ── Crew Protection Diminishing Returns ──
  // crew_effectiveness = base / (1 + cash_on_person / diminishing_threshold)
  // At $10K with 3 crew: 0.40 / (1 + 10000/100000) = 0.36 → 36% reduction
  // At $500K with 3 crew: 0.40 / (1 + 500000/100000) = 0.067 → 6.7% reduction
  crew_diminishing_threshold: 100000,  // $100K = half-effectiveness point

  // ── Arrest confiscation (on-person cash only) ──
  arrest_confiscation_pct: 0.40,
  arrest_confiscation_cap: 100000,
};

// ════════════════════════════════════════════════════════════
// LEADERBOARD PERKS — Incentives for climbing (Fix 5)
// ════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════
// HOTEL / MOTEL — temporary lodging for city-hopping
// ════════════════════════════════════════════════════════════

export const HOTEL_RATES: Record<string, number> = {
  new_york: 45,
  los_angeles: 40,
  miami: 35,
  chicago: 30,
  houston: 25,
  detroit: 20,
  amsterdam: 40,
  medellin: 8,
  tijuana: 8,
};

export const HOTEL_CONFIG = {
  min_prepaid_days: 1,
  offline_vulnerability: 0.12,
  companion_room_surcharge: 0.5,
};

// ════════════════════════════════════════════════════════════
// HOMELESS GATES — restrictions without shelter
// ════════════════════════════════════════════════════════════

export const HOMELESS_GATES = {
  max_spot_sell: 5,
  wholesale_blocked: true,
  max_connection_tier: 2,
};

// ════════════════════════════════════════════════════════════
// D13: STREET HUSTLE — emergency income for broke players
// ════════════════════════════════════════════════════════════

export const STREET_HUSTLE = {
  min_cash: 50,
  max_cash: 200,
  cooldown_ms: 3600_000,    // 1 hour cooldown
  heat_gain: 1,              // +1 heat in current city
};

export const LEADERBOARD_PERKS = {
  top_10: {
    supplier_discount: 0.05,
    crew_loyalty_tick: 0.02,
  },
  top_5: {
    supplier_discount: 0.10,
    crew_loyalty_tick: 0.05,
    connection_offer_chance: 0.03,
  },
  top_1: {
    supplier_discount: 0.15,
    crew_loyalty_tick: 0.10,
    connection_offer_chance: 0.08,
    heat_target_mult: 1.5,
  },
};

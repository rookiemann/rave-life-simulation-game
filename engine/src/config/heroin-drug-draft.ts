/**
 * Heroin Drug Definition — NOT YET WIRED IN.
 *
 * Standalone draft for adding heroin to DRUG_TYPES in drugs.ts.
 * Heroin in 1995 came in three regional variants, but for gameplay
 * simplicity this treats it as a single drug type with regional
 * pricing handled through CITY_BUY_COEFFICIENT (Frankfurt is cheap,
 * NYC/Detroit are expensive endpoint markets).
 *
 * Historical basis:
 *   - Colombian powder heroin dominated US East Coast (60-90% purity)
 *   - Mexican black tar dominated US West Coast (25-50% purity)
 *   - Afghan brown (#3) dominated European market via Balkan Route
 *   - Frankfurt was the cheapest Western European market (first on Balkan Route)
 *
 * Design decision: Single drug type, not three variants.
 * Regional flavor comes from city pricing and source coefficients.
 */

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — Add to DRUG_TYPES
// ════════════════════════════════════════════════════════════

// Add 'heroin' to: export const DRUG_TYPES = [..., 'heroin'] as const;

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — DRUGS entry
// ════════════════════════════════════════════════════════════

export const HEROIN_DRUG_DEF = {
  heroin: {
    label: 'Heroin',
    unit: 'bag',                         // 0.1g standardized dose
    unit_label: 'bags',

    // Buy prices per unit by tier
    buy_price: {
      1: { min: 12, max: 18 },          // Street-level buy
      2: { min: 8,  max: 14 },
      3: { min: 5,  max: 10 },
      4: { min: 3,  max: 7 },
      5: { min: 1,  max: 3 },           // Source-level (Frankfurt/Medellin)
    },

    // Sell price range (street level, before city/saturation modifiers)
    sell_price: { min: 15, max: 50 },

    // Min order quantities by tier
    min_order: {
      1: 5,
      2: 10,
      3: 25,
      4: 50,
      5: 100,
    },

    risk: 'highest' as const,           // Matches cocaine — heaviest enforcement

    // Source origins (for narrative flavor)
    sources: ['Afghanistan (via Turkey/Balkans)', 'Colombia', 'Mexico (Sinaloa/Guerrero)'],

    description: 'The most profitable and most dangerous drug in the game. High margins, reliable repeat customers, but extreme law enforcement attention and federal mandatory minimums. Overdose events generate massive heat spikes.',
  },
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — CITY_SELL_PRICES for heroin
// ════════════════════════════════════════════════════════════

// Per bag (0.1g) sell prices by city
export const HEROIN_CITY_SELL_PRICES: Record<string, [number, number]> = {
  // Source cities — low sell prices (plentiful supply)
  frankfurt:    [15, 40],    // European heroin capital — cheap
  medellin:     [8, 20],     // Colombian production — very cheap
  tijuana:      [10, 25],    // Mexican transit — cheap

  // US endpoint cities — high sell prices
  new_york:     [20, 50],    // Largest US market, premium pricing
  miami:        [18, 45],    // Entry point, competitive
  chicago:      [20, 48],    // Crossover market (powder + tar)
  detroit:      [22, 55],    // Endpoint — highest US prices
  los_angeles:  [15, 40],    // West Coast, Mexican tar dominant (cheaper)
  houston:      [15, 38],    // Border proximity = lower prices

  // Amsterdam — downstream from Frankfurt
  amsterdam:    [25, 50],    // European retail, not a source
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — CITY_BUY_COEFFICIENT for heroin
// ════════════════════════════════════════════════════════════

// How much cheaper/pricier wholesale heroin is in each city
export const HEROIN_CITY_BUY_COEFFICIENT: Record<string, number> = {
  frankfurt:    0.35,    // SOURCE — cheapest in Western Europe
  medellin:     0.40,    // SOURCE — Colombian powder production
  tijuana:      0.45,    // SOURCE — Mexican black tar transit
  amsterdam:    0.70,    // Downstream from Frankfurt, still European pricing
  miami:        0.65,    // Entry point, Colombian pipeline
  new_york:     0.85,    // High demand, competitive market
  houston:      0.70,    // Border proximity
  los_angeles:  0.75,    // West Coast, Mexican tar supply
  chicago:      0.80,    // Inland hub
  detroit:      0.90,    // Endpoint — most expensive wholesale
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — DEMAND_POOLS for heroin (all cities)
// ════════════════════════════════════════════════════════════

export const HEROIN_DEMAND_POOLS: Record<string, number> = {
  new_york:     12000,   // Largest US heroin market
  los_angeles:  9000,    // Largest West Coast market
  chicago:      8000,    // Major crossover market
  miami:        6000,    // Entry point, secondary to cocaine
  houston:      6000,    // Border proximity, distribution hub
  detroit:      5000,    // Endpoint, high per-capita demand
  frankfurt:    6000,    // European heroin capital
  amsterdam:    3500,    // Downstream European market
  medellin:     200,     // Minimal local demand
  tijuana:      500,     // Minimal, mainly transit
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — DRUG_SELL_HEAT_MULT
// ════════════════════════════════════════════════════════════

// Add: heroin: 3.0
// Heroin generates more heat per sale than cocaine (2.5).
// Historically, heroin dealing drew the most aggressive federal response
// after crack — mandatory minimums were brutal.

export const HEROIN_SELL_HEAT_MULT = 3.0;

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — SOURCE_CITY_HEAT_MULT
// ════════════════════════════════════════════════════════════

// Selling heroin in non-heroin source cities draws extra attention
export const HEROIN_SOURCE_CITY_HEAT_MULT: Record<string, number> = {
  amsterdam: 1.5,   // Heroin is secondary here, cops notice
  // frankfurt: 1.0 — default, it's the heroin hub
  // medellin: 1.0  — they produce it
  // tijuana: 1.0   — they transit it
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — TIME_MODIFIERS
// ════════════════════════════════════════════════════════════

// Heroin doesn't follow club drug time patterns. Addicts buy all day.
// No weekend/nighttime bonus. Slight early morning premium (withdrawal hits).
export const HEROIN_TIME_MODIFIERS = {
  weekend_night_party_drugs: 1.0,   // No weekend boost (it's not a party drug)
  after_hours_premium: 1.0,          // No after-hours boost
  dawn_withdrawal_premium: 1.15,     // 15% boost at dawn — withdrawal creates urgency
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — SATURATION_MODIFIERS
// ════════════════════════════════════════════════════════════

// Heroin market is less elastic than party drugs — addicts NEED it.
// Prices don't crash as hard when oversupplied.
export const HEROIN_SATURATION_MODIFIERS = {
  scarcity:      1.50,   // Higher than normal (1.30) — desperate addicts pay more
  undersupplied: 1.15,
  balanced:      1.00,
  oversupplied:  0.90,   // Less crash than normal (0.85) — addicts still buy
  flooded:       0.65,   // Less crash than normal (0.50)
  crashed:       0.45,   // Less crash than normal (0.30)
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — HEAT_SURCHARGE
// ════════════════════════════════════════════════════════════

// Same pattern as cocaine — heroin heat surcharges
export const HEROIN_HEAT_SURCHARGE = {
  // At heat 50: +20% price (higher than cocaine's +15%)
  // At heat 60: +35%
  // At heat 70: +55%
  // At heat 75+: Refused
  thresholds: [
    { heat: 50, surcharge: 0.20 },
    { heat: 60, surcharge: 0.35 },
    { heat: 70, surcharge: 0.55 },
    { heat: 75, refused: true },
  ],
};

// ════════════════════════════════════════════════════════════
// TARGET: config/law.ts — Heroin sentencing
// ════════════════════════════════════════════════════════════

export const HEROIN_SENTENCING = {
  // Federal mandatory minimums (1995 — Anti-Drug Abuse Act)
  // 100g heroin = 5 year mandatory minimum
  // 1kg heroin = 10 year mandatory minimum
  possession: {
    bail_range: [1000, 5000] as [number, number],
    sentence_range_days: [7, 30] as [number, number],    // Small amounts
  },
  distribution: {
    bail_range: [5000, 25000] as [number, number],
    sentence_range_days: [90, 365] as [number, number],  // Distribution
  },
  trafficking: {
    bail_range: [25000, 100000] as [number, number],
    sentence_range_days: [365, 1825] as [number, number], // 1-5 years
  },
  // Federal kingpin statute (if ring >= source)
  kingpin: {
    bail_range: [100000, 500000] as [number, number],
    sentence_range_days: [1825, 7300] as [number, number], // 5-20 years
  },

  // German sentencing (Frankfurt) — shorter than US
  german_modifier: 0.6,  // 60% of US sentence length
};

// ════════════════════════════════════════════════════════════
// HEROIN-SPECIFIC MECHANICS (for handlers)
// ════════════════════════════════════════════════════════════

export const HEROIN_MECHANICS = {
  // Overdose events — unique to heroin
  overdose: {
    // Base chance per sale (modified by purity)
    base_chance_per_sale: 0.005,        // 0.5% per transaction
    purity_multiplier: 1.5,             // High purity = 1.5x overdose chance
    heat_per_overdose: 15,              // Massive heat spike per OD
    death_chance_per_overdose: 0.25,    // 25% of ODs are fatal
    fatal_od_heat: 30,                  // Fatal OD = even more heat
    news_event: true,                   // Fatal ODs generate news events
  },

  // Customer addiction — heroin customers are the most loyal/desperate
  customer_loyalty: {
    repeat_buy_chance: 0.85,            // 85% of heroin customers come back
    desperation_robbery_chance: 0.02,   // 2% chance customer robs YOU
    snitch_when_arrested_chance: 0.40,  // 40% of arrested users flip on dealer
  },

  // Cutting — player can cut heroin to increase volume
  cutting: {
    enabled: true,
    max_cut_ratio: 3.0,                 // Can triple volume by cutting
    purity_per_cut: 0.33,               // Each 1:1 cut halves purity
    customer_satisfaction_threshold: 0.20, // Below 20% purity = customers leave
    overdose_risk_at_high_purity: 0.80,   // Above 80% purity = high OD risk
  },
};

// ════════════════════════════════════════════════════════════
// ECONOMIC_GOVERNOR — Heroin supply injection for all cities
// ════════════════════════════════════════════════════════════

// Daily NPC heroin supply injection per city
export const HEROIN_SUPPLY_INJECTION: Record<string, number> = {
  // Source cities produce/import the most
  frankfurt:    4800,    // Balkan Route inflow
  medellin:     1600,    // Colombian production
  tijuana:      2000,    // Mexican black tar production

  // US cities receive supply through existing pipelines
  miami:        4000,    // Colombian powder entry
  new_york:     5000,    // Largest market, multiple supply lines
  los_angeles:  3500,    // Mexican tar dominant
  houston:      3000,    // Border proximity
  chicago:      3200,    // Crossover market
  detroit:      2000,    // Endpoint

  // European
  amsterdam:    2500,    // Downstream from Frankfurt
};

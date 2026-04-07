/**
 * Drug configuration — 8 drugs, pricing, demand pools, production.
 */

import type { City } from './cities.js';

// ════════════════════════════════════════════════════════════
// DRUGS
// ════════════════════════════════════════════════════════════

export const DRUG_TYPES = ['ecstasy', 'cocaine', 'marijuana', 'ghb', 'ketamine', 'benzos', 'steroids', 'rohypnol'] as const;
export type Drug = typeof DRUG_TYPES[number];
export type RiskLevel = 'lowest' | 'low' | 'highest';

export interface DrugConfig {
  unit: string;
  buy_price: Record<number, number>;    // tier -> price per unit
  min_order: Record<number, number>;     // tier -> minimum order qty
  sell_price_min: number;
  sell_price_max: number;
  risk: RiskLevel;
  source: string;
}

export const DRUGS: Record<Drug, DrugConfig> = {
  ecstasy: {
    unit: 'pill',
    buy_price: { 1: 7.00, 2: 5.00, 3: 3.00, 4: 1.50, 5: 0.75 },
    min_order: { 1: 25, 2: 500, 3: 2000, 4: 5000, 5: 10000 },
    sell_price_min: 10.00, sell_price_max: 40.00,
    risk: 'low',
    source: 'Amsterdam/Netherlands',
  },
  cocaine: {
    unit: 'gram',
    buy_price: { 1: 27.00, 2: 16.00, 3: 8.50, 4: 4.00, 5: 1.50 },
    min_order: { 1: 25, 2: 250, 3: 1000, 4: 5000, 5: 10000 },
    sell_price_min: 60.00, sell_price_max: 150.00,  // Bumped max: was 120
    risk: 'highest',
    source: 'Colombia',
  },
  marijuana: {
    unit: 'ounce',
    buy_price: { 1: 87.50, 2: 56.25, 3: 31.25, 4: 17.20, 5: 7.20 },
    min_order: { 1: 16, 2: 32, 3: 160, 4: 800, 5: 1600 },
    sell_price_min: 100.00, sell_price_max: 280.00,  // Raised floor 25%: marijuana should be viable
    risk: 'lowest',
    source: 'Mexico/Northern California',
  },
  ghb: {
    unit: 'dose',
    buy_price: { 1: 3.50, 2: 3.00, 3: 2.50, 4: 2.00, 5: 1.50 },
    min_order: { 1: 10, 2: 25, 3: 50, 4: 100, 5: 250 },
    sell_price_min: 5.00, sell_price_max: 20.00,
    risk: 'low',
    source: 'Home-brewed',
  },
  ketamine: {
    unit: 'dose',
    buy_price: { 1: 12.00, 2: 10.00, 3: 8.00, 4: 6.00, 5: 4.00 },
    min_order: { 1: 10, 2: 25, 3: 50, 4: 100, 5: 250 },
    sell_price_min: 20.00, sell_price_max: 50.00,
    risk: 'low',
    source: 'Veterinary diversion',
  },
  benzos: {
    unit: 'pill',
    buy_price: { 1: 4.00, 2: 3.00, 3: 2.00, 4: 1.50, 5: 1.00 },
    min_order: { 1: 20, 2: 50, 3: 100, 4: 250, 5: 500 },
    sell_price_min: 5.00, sell_price_max: 20.00,   // Raised from 3/15 — Valium/Xanax street prices were $5-20 in 90s US
    risk: 'lowest',
    source: 'Tijuana pharmacies / script fraud',
  },
  steroids: {
    unit: 'vial',
    buy_price: { 1: 15.00, 2: 12.00, 3: 8.00, 4: 6.00, 5: 4.00 },
    min_order: { 1: 10, 2: 25, 3: 50, 4: 100, 5: 250 },
    sell_price_min: 30.00, sell_price_max: 100.00,  // Raised from 20/80 — gym-grade Sustanon/Deca fetched $30-100/vial in 90s gyms
    risk: 'low',
    source: 'Tijuana pharmacies / home synthesis',
  },
  rohypnol: {
    unit: 'pill',
    buy_price: { 1: 2.00, 2: 1.50, 3: 1.00, 4: 0.75, 5: 0.50 },
    min_order: { 1: 50, 2: 100, 3: 250, 4: 500, 5: 1000 },
    sell_price_min: 5.00, sell_price_max: 25.00,
    risk: 'low',
    source: 'Mexican/Colombian smuggling',
  },
};

export const PARTY_DRUGS: Drug[] = ['ecstasy', 'ghb', 'ketamine', 'rohypnol'];

// ════════════════════════════════════════════════════════════
// DEMAND POOLS (daily units per city)
// ════════════════════════════════════════════════════════════

export const DEMAND_POOLS: Record<City, Record<Drug, number>> = {
  new_york:    { ecstasy: 8000, cocaine: 15000, marijuana: 3000, ghb: 1500, ketamine: 800, benzos: 1500, steroids: 800, rohypnol: 600 },
  los_angeles: { ecstasy: 6000, cocaine: 10000, marijuana: 3500, ghb: 2000, ketamine: 1000, benzos: 1000, steroids: 1200, rohypnol: 500 },
  miami:       { ecstasy: 5000, cocaine: 12000, marijuana: 1500, ghb: 1200, ketamine: 600, benzos: 600, steroids: 800, rohypnol: 800 },
  chicago:     { ecstasy: 4000, cocaine: 8000, marijuana: 2000, ghb: 800, ketamine: 500, benzos: 900, steroids: 600, rohypnol: 400 },
  houston:     { ecstasy: 2500, cocaine: 5000, marijuana: 2500, ghb: 700, ketamine: 400, benzos: 500, steroids: 700, rohypnol: 300 },
  detroit:     { ecstasy: 2000, cocaine: 4000, marijuana: 1500, ghb: 600, ketamine: 300, benzos: 500, steroids: 400, rohypnol: 200 },
  amsterdam:   { ecstasy: 3000, cocaine: 1000, marijuana: 2000, ghb: 1500, ketamine: 500, benzos: 200, steroids: 200, rohypnol: 300 },
  medellin:    { ecstasy: 500, cocaine: 2000, marijuana: 1500, ghb: 200, ketamine: 100, benzos: 200, steroids: 300, rohypnol: 100 },
  tijuana:     { ecstasy: 300, cocaine: 1500, marijuana: 2000, ghb: 300, ketamine: 100, benzos: 300, steroids: 500, rohypnol: 100 },
};

// ════════════════════════════════════════════════════════════
// CITY SELL PRICE RANGES (per unit, retail)
// ════════════════════════════════════════════════════════════

// Research-based mid-1990s street prices (ONDCP/DEA/UNODC data, peso crisis factored)
// Source cities = LOW sell (oversupply, no consumer market)
// Demand cities = HIGH sell (club/rave scene, end of supply chain)
export const CITY_SELL_PRICES: Record<City, Record<Drug, [number, number]>> = {
  // SOURCE: Street-level sell in Amsterdam — ecstasy cheap from oversupply, but retail not lab-gate.
  // Source-buy prices handled separately in amsterdam.ts.
  amsterdam:   { ecstasy: [5, 15],  cocaine: [60, 100],  marijuana: [80, 140],  ghb: [3, 10],  ketamine: [10, 25], benzos: [2, 8],    steroids: [20, 50],  rohypnol: [2, 6] },
  // SOURCE: Street-level sell prices in Medellin — cheap from oversupply, but still retail.
  // Farm-gate/source-buy prices are handled separately in medellin.ts source routes.
  medellin:    { ecstasy: [30, 50], cocaine: [20, 45],   marijuana: [30, 60],   ghb: [5, 12],  ketamine: [10, 25], benzos: [1, 5],    steroids: [8, 25],   rohypnol: [1, 4] },
  // TRANSIT: Tijuana — pharma drugs dirt cheap (OTC), weed/cocaine normal border trade prices.
  tijuana:     { ecstasy: [25, 45], cocaine: [25, 50],   marijuana: [20, 50],   ghb: [4, 10],  ketamine: [8, 18],  benzos: [1, 4],    steroids: [5, 15],   rohypnol: [1, 3] },
  // ENTRY PORT: Caribbean cocaine route. Emerging rave scene. Spring Break party drugs. Rohypnol hotspot.
  miami:       { ecstasy: [15, 30], cocaine: [50, 100],  marijuana: [100, 180], ghb: [5, 15],  ketamine: [15, 30], benzos: [5, 15],   steroids: [35, 75],  rohypnol: [3, 8] },
  // SECONDARY HUB: I-10/I-35 corridor. Mexican weed entry. Gym culture = steroid demand.
  houston:     { ecstasy: [20, 35], cocaine: [50, 100],  marijuana: [60, 120],  ghb: [5, 15],  ketamine: [15, 30], benzos: [5, 12],   steroids: [30, 70],  rohypnol: [2, 6] },
  // RAVE CAPITAL 91-96: Huge ecstasy scene. Gold's Gym Venice = steroid central. Benzo party scene.
  los_angeles: { ecstasy: [15, 25], cocaine: [60, 120],  marijuana: [80, 180],  ghb: [5, 15],  ketamine: [15, 35], benzos: [5, 15],   steroids: [40, 90],  rohypnol: [3, 8] },
  // DEMAND: Highest retail. Wall Street benzo culture. Gym scene. Premium everything.
  new_york:    { ecstasy: [20, 40], cocaine: [80, 150],  marijuana: [150, 300], ghb: [8, 25],  ketamine: [20, 50], benzos: [8, 20],   steroids: [45, 100], rohypnol: [5, 15] },
  // DEMAND: Warehouse raves. Midwest distribution hub. Moderate-high prices.
  chicago:     { ecstasy: [20, 35], cocaine: [60, 130],  marijuana: [100, 200], ghb: [8, 20],  ketamine: [20, 40], benzos: [5, 15],   steroids: [35, 80],  rohypnol: [5, 12] },
  // DEMAND: Techno birthplace. Blue-collar gym culture. End of supply chain.
  detroit:     { ecstasy: [20, 35], cocaine: [70, 140],  marijuana: [120, 220], ghb: [10, 25], ketamine: [20, 45], benzos: [5, 15],   steroids: [40, 85],  rohypnol: [5, 15] },
};

// ════════════════════════════════════════════════════════════
// DYNAMIC PRICING
// ════════════════════════════════════════════════════════════

export const SATURATION_MODIFIERS: Record<string, { label: string; modifier: number }> = {
  'scarcity':      { label: 'Scarcity',      modifier: 1.30 },
  'undersupplied': { label: 'Undersupplied', modifier: 1.10 },
  'balanced':      { label: 'Balanced',      modifier: 1.00 },
  'oversupplied':  { label: 'Oversupplied',  modifier: 0.85 },
  'flooded':       { label: 'Flooded',       modifier: 0.50 },  // was 0.60 — real pressure to stop selling
  'crashed':       { label: 'Crashed',       modifier: 0.30 },  // new — extreme oversaturation, market collapse
};

export function getSaturationModifier(ratio: number): number {
  if (ratio < 0.5) return 1.30;   // scarcity: supply well below demand
  if (ratio < 0.8) return 1.10;   // undersupplied
  if (ratio < 1.2) return 1.00;   // balanced
  if (ratio < 1.5) return 0.85;   // oversupplied: mild warning
  if (ratio < 2.0) return 0.50;   // flooded: was 0.60, now hurts tier 1-2 players
  return 0.30;                     // crashed: 2x+ supply vs demand, market collapse
}

export const TIME_MODIFIERS = {
  weekend_night_party_drugs: 1.5,
  summer_bonus: 0.10,
  after_hours_premium: 1.2,
};

// ════════════════════════════════════════════════════════════
// TRANSACTION MODIFIERS
// ════════════════════════════════════════════════════════════

export const BULK_DISCOUNTS: Record<number, number> = { 2: 0.05, 5: 0.10 };
export const HEAT_SURCHARGE: Record<number, number | 'refused'> = { 50: 0.15, 60: 0.30, 70: 0.50, 75: 'refused' };

export const DRUG_RISK_HEAT: Record<Drug, number> = {
  cocaine: 0.005, ecstasy: 0.001, marijuana: 0.0005,
  ghb: 0.001, ketamine: 0.001, benzos: 0.0005, steroids: 0.001, rohypnol: 0.002,
};

export const SELL_HEAT_FACTOR = 0.005;  // Restored — 0.015 was too aggressive, arrests at Day 15 instead of Day 60
export const SELL_HEAT_BASE = 0.50;    // Restored — 1.50 made every sell a heat bomb

// Drug-specific sell heat multipliers (cocaine is most visible, benzos least)
export const DRUG_SELL_HEAT_MULT: Record<Drug, number> = {
  cocaine: 2.5,    // High-profile but reduced from 3.5 — let players deal before getting caught
  ecstasy: 1.0,    // Rave scene drug, lower profile
  marijuana: 0.5,  // Least visible, cops care less in the 90s
  ghb: 0.8,
  ketamine: 1.0,
  benzos: 1.2,     // Paper trails but not as aggressive as before
  steroids: 1.5,   // DEA targets but reduced from 2.0
  rohypnol: 1.2,
};

// ════════════════════════════════════════════════════════════
// SOURCE CITY HEAT AMPLIFIER — selling exotic drugs in source countries
// Selling ecstasy in Medellin = gringo moving pills in cartel territory.
// Selling cocaine in Amsterdam = foreigner dealing hard drugs in a weed city.
// Light touch: 1.0 = normal, higher = more heat. Only amplifies in source cities.
// ════════════════════════════════════════════════════════════

export const SOURCE_CITY_HEAT_MULT: Partial<Record<City, Partial<Record<Drug, number>>>> = {
  // Medellin: cocaine is normal (it's home), ecstasy/others stick out
  medellin:  { cocaine: 1.0, ecstasy: 2.5, marijuana: 1.2, ghb: 2.0, ketamine: 2.0, benzos: 1.5, steroids: 1.5, rohypnol: 1.5 },
  // Amsterdam: ecstasy/weed are normal, cocaine/hard drugs stick out
  amsterdam: { cocaine: 2.5, ecstasy: 1.0, marijuana: 1.0, ghb: 1.2, ketamine: 1.2, benzos: 1.5, steroids: 2.0, rohypnol: 2.0 },
  // Tijuana: weed/cocaine/pharma are normal (border trade), ecstasy/pills stick out
  tijuana:   { cocaine: 1.0, ecstasy: 2.5, marijuana: 1.0, ghb: 2.0, ketamine: 2.0, benzos: 0.8, steroids: 0.8, rohypnol: 1.2 },
};

// ════════════════════════════════════════════════════════════
// SIDE DRUG PRODUCTION (re-exported from production.ts)
// ════════════════════════════════════════════════════════════

export { PRODUCTION, type ProducibleDrug, type ProductionConfig } from './production.js';

// ════════════════════════════════════════════════════════════
// CITY DRUG MIX — proportion of each major drug's supply per city
// Used for seeding supplier agents and AI city selection
// ════════════════════════════════════════════════════════════

export const MAJOR_DRUGS = ['cocaine', 'ecstasy', 'marijuana', 'ghb', 'ketamine', 'benzos', 'steroids', 'rohypnol'] as const;
export type MajorDrug = typeof MAJOR_DRUGS[number];

// City drug mix — proportions must sum to 1.0 per city.
// Major 3 still dominate but the 5 niche drugs now have real market share.
export const CITY_DRUG_MIX: Record<City, Record<MajorDrug, number>> = {
  // SOURCE: Medellin — cocaine capital, minimal party drug scene
  medellin:    { cocaine: 0.60, ecstasy: 0.04, marijuana: 0.12, ghb: 0.02, ketamine: 0.02, benzos: 0.04, steroids: 0.08, rohypnol: 0.08 },
  // SOURCE: Amsterdam — ecstasy/rave capital, GHB/ketamine club scene
  amsterdam:   { cocaine: 0.08, ecstasy: 0.45, marijuana: 0.15, ghb: 0.12, ketamine: 0.08, benzos: 0.02, steroids: 0.02, rohypnol: 0.08 },
  // TRANSIT: Tijuana — pharma drugs OTC, weed corridor, steroids from farmacias
  tijuana:     { cocaine: 0.15, ecstasy: 0.04, marijuana: 0.40, ghb: 0.03, ketamine: 0.03, benzos: 0.12, steroids: 0.15, rohypnol: 0.08 },
  // ENTRY PORT: Miami — cocaine gateway, spring break party drugs, rohypnol hotspot
  miami:       { cocaine: 0.40, ecstasy: 0.20, marijuana: 0.10, ghb: 0.06, ketamine: 0.04, benzos: 0.04, steroids: 0.06, rohypnol: 0.10 },
  // SECONDARY HUB: Houston — I-10/I-35 corridor, gym culture steroids
  houston:     { cocaine: 0.22, ecstasy: 0.14, marijuana: 0.35, ghb: 0.04, ketamine: 0.03, benzos: 0.05, steroids: 0.12, rohypnol: 0.05 },
  // DEMAND: New York — Wall Street benzos, club drugs, premium everything
  new_york:    { cocaine: 0.32, ecstasy: 0.22, marijuana: 0.14, ghb: 0.06, ketamine: 0.06, benzos: 0.10, steroids: 0.06, rohypnol: 0.04 },
  // DEMAND: Chicago — warehouse raves, Midwest distribution hub
  chicago:     { cocaine: 0.26, ecstasy: 0.22, marijuana: 0.22, ghb: 0.06, ketamine: 0.06, benzos: 0.06, steroids: 0.06, rohypnol: 0.06 },
  // RAVE CAPITAL: LA — ecstasy/GHB scene, Gold's Gym steroids, benzo party culture
  los_angeles: { cocaine: 0.28, ecstasy: 0.20, marijuana: 0.18, ghb: 0.08, ketamine: 0.06, benzos: 0.06, steroids: 0.10, rohypnol: 0.04 },
  // DEMAND: Detroit — techno birthplace, blue-collar gym culture
  detroit:     { cocaine: 0.22, ecstasy: 0.28, marijuana: 0.20, ghb: 0.08, ketamine: 0.06, benzos: 0.04, steroids: 0.08, rohypnol: 0.04 },
};

// ════════════════════════════════════════════════════════════
// CITY BUY COEFFICIENTS — source cities are cheap, demand cities are expensive
// Multiplied against tier buy_price when purchasing in a given city
// ════════════════════════════════════════════════════════════

export const CITY_BUY_COEFFICIENT: Record<City, Record<MajorDrug, number>> = {
  // Source cities: their specialty is very cheap
  //                                 coc   ecs   mar   ghb   ket   ben   ste   roh
  medellin:    { cocaine: 0.40, ecstasy: 1.60, marijuana: 0.90, ghb: 1.20, ketamine: 1.20, benzos: 0.80, steroids: 0.70, rohypnol: 0.50 },
  amsterdam:   { cocaine: 1.40, ecstasy: 0.35, marijuana: 0.85, ghb: 0.50, ketamine: 0.60, benzos: 1.20, steroids: 1.30, rohypnol: 1.10 },
  tijuana:     { cocaine: 0.70, ecstasy: 1.50, marijuana: 0.40, ghb: 1.10, ketamine: 1.10, benzos: 0.35, steroids: 0.35, rohypnol: 0.45 },
  // Entry ports: moderate discount on imports
  miami:       { cocaine: 0.65, ecstasy: 0.80, marijuana: 1.10, ghb: 0.85, ketamine: 0.90, benzos: 0.90, steroids: 0.95, rohypnol: 0.60 },
  houston:     { cocaine: 0.80, ecstasy: 1.00, marijuana: 0.70, ghb: 0.95, ketamine: 0.95, benzos: 0.75, steroids: 0.65, rohypnol: 0.85 },
  los_angeles: { cocaine: 0.85, ecstasy: 0.90, marijuana: 0.65, ghb: 0.80, ketamine: 0.85, benzos: 0.85, steroids: 0.60, rohypnol: 0.90 },
  // Demand cities: full price or premium
  new_york:    { cocaine: 1.00, ecstasy: 0.85, marijuana: 1.30, ghb: 1.10, ketamine: 1.10, benzos: 1.00, steroids: 1.15, rohypnol: 1.10 },
  chicago:     { cocaine: 1.10, ecstasy: 1.00, marijuana: 1.00, ghb: 1.05, ketamine: 1.05, benzos: 1.00, steroids: 1.00, rohypnol: 1.00 },
  detroit:     { cocaine: 1.25, ecstasy: 1.10, marijuana: 1.20, ghb: 1.15, ketamine: 1.15, benzos: 1.10, steroids: 1.10, rohypnol: 1.10 },
};

// Source-price floors: connection buy prices must never undercut source-buy routes.
// Without this, tier 5 in Amsterdam gives ecstasy at $0.26 vs source-buy $0.50 minimum.
import { getSourcePrice } from './source-cities.js';

/**
 * Get the effective buy price for a drug in a city at a given tier.
 * Applies city coefficient with a floor at the source city's minimum price
 * so that high-tier connections never undercut the source-buy route.
 */
export function getCityAdjustedBuyPrice(
  city: string,
  drugType: string,
  tierPrice: number,
): number {
  const coeff = CITY_BUY_COEFFICIENT[city as City]?.[drugType as MajorDrug] ?? 1.0;
  let price = tierPrice * coeff;

  // Floor: never go below the source city's min source price
  const sourcePrice = getSourcePrice(city, drugType);
  if (sourcePrice) {
    price = Math.max(price, sourcePrice.min);
  }

  return price;
}

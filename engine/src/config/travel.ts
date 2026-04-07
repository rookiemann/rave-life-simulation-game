/**
 * Travel configuration — routes, costs, times, distances, risk.
 * Covers driving, Amtrak, Greyhound, flying, and border crossing.
 * All prices/times based on real 1996 data.
 */

import type { City } from './cities.js';

// ════════════════════════════════════════════════════════════
// TRAVEL METHODS
// ════════════════════════════════════════════════════════════

export type TravelMethod = 'drive' | 'amtrak' | 'greyhound' | 'fly' | 'border_crossing';

// ════════════════════════════════════════════════════════════
// DISTANCE MATRIX (miles between US cities)
// ════════════════════════════════════════════════════════════

export const DISTANCE_MILES: Record<string, number> = {
  'houston:new_york': 1630,
  'houston:chicago': 1090,
  'houston:miami': 1180,
  'houston:los_angeles': 1550,
  'houston:detroit': 1280,
  'miami:new_york': 1280,
  'miami:chicago': 1380,
  'miami:los_angeles': 2760,
  'miami:detroit': 1370,
  'new_york:chicago': 790,
  'new_york:los_angeles': 2800,
  'new_york:detroit': 620,
  'chicago:los_angeles': 2020,
  'chicago:detroit': 280,
  'los_angeles:detroit': 2300,
  // Tijuana is basically at the US-Mexico border near LA
  'tijuana:los_angeles': 120,
  'tijuana:houston': 1370,
  'tijuana:miami': 2680,
  'tijuana:new_york': 2750,
  'tijuana:chicago': 2070,
  'tijuana:detroit': 2350,
};

export function getDistance(from: City, to: City): number {
  if (from === to) return 0;
  const key1 = `${from}:${to}`;
  const key2 = `${to}:${from}`;
  return DISTANCE_MILES[key1] ?? DISTANCE_MILES[key2] ?? 1500; // default
}

// ════════════════════════════════════════════════════════════
// GAS COSTS (1996 average ~$1.10/gallon)
// ════════════════════════════════════════════════════════════

export const GAS_PRICE_PER_GALLON = 1.10;

/** Vehicle MPG ratings by asset subtype or name pattern */
export const VEHICLE_MPG: Record<string, number> = {
  // Beaters
  'Rusty Sedan': 15,
  'Beat-up Hatchback': 18,
  'Old Van': 12,
  'Used Pickup': 16,
  // Street ring
  'Used Car': 22,
  'Motorcycle': 45,
  'Pickup Truck': 18,
  // City ring
  'Honda Civic': 30,
  'BMW 3 Series': 22,
  'BMW 5 Series': 20,
  'Mercedes S-Class': 18,
  'Jeep Grand Cherokee': 16,
  'Lincoln Town Car': 18,
  // Faction ring
  'Porsche 911 Turbo': 16,
  'Ferrari 348': 14,
  'Corvette ZR-1': 17,
  'Range Rover': 14,
  // Cross-faction ring
  'Lamborghini Diablo': 10,
  'Porsche 959': 14,
  'Ferrari Testarossa': 12,
  'Custom Lowrider': 16,
  // Source ring
  'Armored SUV': 12,
};

/** Default MPG if vehicle not found in table */
export const DEFAULT_MPG = 20;

export function getVehicleMpg(vehicleName: string): number {
  return VEHICLE_MPG[vehicleName] ?? DEFAULT_MPG;
}

export function calculateGasCost(distanceMiles: number, mpg: number): number {
  return Math.round((distanceMiles / mpg) * GAS_PRICE_PER_GALLON);
}

// ════════════════════════════════════════════════════════════
// BEATER BREAKDOWN MECHANIC
// ════════════════════════════════════════════════════════════

export const BEATER_VEHICLES = ['Rusty Sedan', 'Beat-up Hatchback', 'Old Van', 'Used Pickup'] as const;

export const BEATER_BREAKDOWN: Record<string, { chance: number; repair_min: number; repair_max: number }> = {
  'Rusty Sedan':        { chance: 0.12, repair_min: 300, repair_max: 500 },
  'Beat-up Hatchback':  { chance: 0.08, repair_min: 200, repair_max: 400 },
  'Old Van':            { chance: 0.10, repair_min: 250, repair_max: 500 },
  'Used Pickup':        { chance: 0.06, repair_min: 200, repair_max: 350 },
};

export function rollBreakdown(vehicleName: string): { broke: boolean; repairCost: number; delayMult: number } {
  const cfg = BEATER_BREAKDOWN[vehicleName];
  if (!cfg) return { broke: false, repairCost: 0, delayMult: 1.0 };
  const broke = Math.random() < cfg.chance;
  if (!broke) return { broke: false, repairCost: 0, delayMult: 1.0 };
  const repairCost = cfg.repair_min + Math.round(Math.random() * (cfg.repair_max - cfg.repair_min));
  return { broke: true, repairCost, delayMult: 1.5 }; // 50% longer arrival
}

// ════════════════════════════════════════════════════════════
// AMTRAK ROUTES (Real 1990s routes)
// ════════════════════════════════════════════════════════════

export interface AmtrakRoute {
  name: string;
  from: City;
  to: City;
  coach_price: [number, number]; // [min, max]
  sleeper_price: number | null;  // null = no sleeper available
  hours: number;
  dea_multiplier: number;        // 1.0 = normal, 1.5 = known drug route
}

export const AMTRAK_ROUTES: AmtrakRoute[] = [
  { name: 'Wolverine',       from: 'detroit',      to: 'chicago',      coach_price: [35, 50],   sleeper_price: 120,  hours: 5.5,  dea_multiplier: 1.0 },
  { name: 'Lake Shore Ltd',  from: 'chicago',      to: 'new_york',     coach_price: [80, 120],  sleeper_price: 250,  hours: 19,   dea_multiplier: 1.0 },
  { name: 'Silver Meteor',   from: 'miami',        to: 'new_york',     coach_price: [100, 150], sleeper_price: 300,  hours: 27,   dea_multiplier: 1.3 },
  { name: 'Texas Eagle',     from: 'chicago',      to: 'houston',      coach_price: [120, 160], sleeper_price: 350,  hours: 28,   dea_multiplier: 1.0 },
  { name: 'Southwest Chief', from: 'los_angeles',  to: 'chicago',      coach_price: [140, 180], sleeper_price: 400,  hours: 43,   dea_multiplier: 1.5 },
  { name: 'Sunset Limited',  from: 'los_angeles',  to: 'houston',      coach_price: [100, 140], sleeper_price: 300,  hours: 24,   dea_multiplier: 1.5 },
  { name: 'Sunset Limited',  from: 'houston',      to: 'miami',        coach_price: [120, 160], sleeper_price: 350,  hours: 36,   dea_multiplier: 1.5 },
  { name: 'Sunset Limited',  from: 'los_angeles',  to: 'miami',        coach_price: [180, 220], sleeper_price: 500,  hours: 60,   dea_multiplier: 1.5 },
  { name: 'Pacific Surfliner', from: 'los_angeles', to: 'tijuana',     coach_price: [15, 30],   sleeper_price: null, hours: 3.5,  dea_multiplier: 1.0 },
];

/**
 * Find Amtrak route(s) between two cities.
 * Returns direct routes or multi-leg options via transfer cities.
 */
export function findAmtrakRoute(from: City, to: City): { legs: AmtrakRoute[]; totalHours: number; totalCostMin: number; totalCostMax: number; transferCity?: City } | null {
  // Direct route?
  const direct = AMTRAK_ROUTES.find(r =>
    (r.from === from && r.to === to) || (r.from === to && r.to === from)
  );
  if (direct) {
    return {
      legs: [direct],
      totalHours: direct.hours,
      totalCostMin: direct.coach_price[0],
      totalCostMax: direct.coach_price[1],
    };
  }

  // Try one transfer via Chicago (major hub), or other transfer cities
  const transferCities: City[] = ['chicago', 'new_york', 'houston', 'los_angeles', 'miami'];
  for (const transfer of transferCities) {
    if (transfer === from || transfer === to) continue;
    const leg1 = AMTRAK_ROUTES.find(r =>
      (r.from === from && r.to === transfer) || (r.from === transfer && r.to === from)
    );
    const leg2 = AMTRAK_ROUTES.find(r =>
      (r.from === transfer && r.to === to) || (r.from === to && r.to === transfer)
    );
    if (leg1 && leg2) {
      const layoverHours = 2 + Math.random() * 4; // 2-6h layover
      return {
        legs: [leg1, leg2],
        totalHours: leg1.hours + leg2.hours + layoverHours,
        totalCostMin: leg1.coach_price[0] + leg2.coach_price[0],
        totalCostMax: leg1.coach_price[1] + leg2.coach_price[1],
        transferCity: transfer,
      };
    }
  }

  // No Amtrak route available (international cities)
  return null;
}

// ════════════════════════════════════════════════════════════
// GREYHOUND (available between ALL US cities)
// ════════════════════════════════════════════════════════════

export const GREYHOUND_PRICING: Record<string, [number, number]> = {
  // Distance category -> [min, max] ticket price
  short: [10, 25],    // <300 mi
  medium: [25, 60],   // 300-800 mi
  long: [50, 90],     // 800-1500 mi
  cross: [80, 110],   // >1500 mi
};

export const GREYHOUND_TIME_MULTIPLIER = 1.4; // 40% slower than Amtrak equivalent
export const GREYHOUND_LAYOVER_ROBBERY_CHANCE = 0.03; // 3% per layover

// International cities where Greyhound doesn't go
const NO_GREYHOUND: City[] = ['amsterdam', 'medellin'];

export function getGreyhoundRoute(from: City, to: City): {
  available: boolean;
  ticketMin: number;
  ticketMax: number;
  hours: number;
  layovers: number;
} | null {
  if (NO_GREYHOUND.includes(from) || NO_GREYHOUND.includes(to)) return null;

  const dist = getDistance(from, to);
  let category: 'short' | 'medium' | 'long' | 'cross';
  let layovers = 0;

  if (dist < 300) {
    category = 'short';
    layovers = 0;
  } else if (dist < 800) {
    category = 'medium';
    layovers = 1;
  } else if (dist < 1500) {
    category = 'long';
    layovers = 2;
  } else {
    category = 'cross';
    layovers = 3;
  }

  const [min, max] = GREYHOUND_PRICING[category];

  // Time: based on driving hours * 1.4 (slower, more stops)
  const drivingHours = dist / 55; // ~55 mph average
  const hours = Math.round(drivingHours * GREYHOUND_TIME_MULTIPLIER * 10) / 10;

  return { available: true, ticketMin: min, ticketMax: max, hours, layovers };
}

// ════════════════════════════════════════════════════════════
// FLIGHT PRICING (1996 domestic/international)
// ════════════════════════════════════════════════════════════

export const FLIGHT_PRICES: Record<string, [number, number]> = {
  // Category -> [coach, last_minute]
  short_domestic: [150, 350],     // <500 mi
  medium_domestic: [200, 500],    // 500-1500 mi
  long_domestic: [300, 700],      // >1500 mi
  international_amsterdam: [600, 1200],
  international_medellin: [400, 900],
  international_tijuana: [200, 500],
};

export const FLIGHT_HOURS: Record<string, number> = {
  short_domestic: 2,
  medium_domestic: 3.5,
  long_domestic: 5,
  international_amsterdam: 9,
  international_medellin: 5,
  international_tijuana: 3,
};

const INTERNATIONAL_CITIES: City[] = ['amsterdam', 'medellin', 'tijuana'];

export function getFlightInfo(from: City, to: City): {
  priceMin: number;
  priceMax: number;
  hours: number;
  category: string;
} {
  // International routes
  if (from === 'amsterdam' || to === 'amsterdam') {
    return { priceMin: 600, priceMax: 1200, hours: 9, category: 'international_amsterdam' };
  }
  if (from === 'medellin' || to === 'medellin') {
    return { priceMin: 400, priceMax: 900, hours: 5, category: 'international_medellin' };
  }
  if ((from === 'tijuana' || to === 'tijuana') && !['los_angeles'].includes(from === 'tijuana' ? to : from)) {
    return { priceMin: 200, priceMax: 500, hours: 3, category: 'international_tijuana' };
  }

  // Domestic
  const dist = getDistance(from, to);
  if (dist < 500) {
    return { priceMin: 150, priceMax: 350, hours: 2, category: 'short_domestic' };
  } else if (dist < 1500) {
    return { priceMin: 200, priceMax: 500, hours: 3.5, category: 'medium_domestic' };
  } else {
    return { priceMin: 300, priceMax: 700, hours: 5, category: 'long_domestic' };
  }
}

// ════════════════════════════════════════════════════════════
// BORDER CROSSING (Tijuana special)
// ════════════════════════════════════════════════════════════

export const BORDER_CROSSING = {
  available_from: 'los_angeles' as City,
  available_to: 'tijuana' as City,
  cost: 25,                    // trolley + walk total
  hours_to_tj: 3.5,           // LA → TJ
  hours_return: 5,             // TJ → LA (border wait)
  entry_risk: 0.0,             // going INTO Mexico: basically zero
  return_risk: 0.15,           // US customs inspection on return
  frequency_flag_threshold: 3, // crossings per week before flagging
  frequency_risk_bonus: 0.10,  // +10% per flag
  cargo_limit_walk: 50,        // body carry only walking
  cargo_limit_drive: 200,      // trunk carry, but much higher inspection
  drive_inspection_risk: 0.25, // San Ysidro checkpoint
};

// ════════════════════════════════════════════════════════════
// DEA / TRANSIT RISK CONFIG
// ════════════════════════════════════════════════════════════

export const TRANSIT_RISK = {
  // Amtrak
  amtrak_base_dea_chance: 0.05,       // 5% base chance of DEA approach at station
  amtrak_cash_ticket_flag: 0.15,      // 15% chance if cash purchase
  amtrak_oneway_stack: 0.05,          // +5% for one-way ticket
  amtrak_sleeper_search_reduction: 0.5, // sleeper = half search chance
  amtrak_carrying_caught: 0.80,       // if searched and carrying: 80% detection
  amtrak_carrying_penalty_heat: 30,
  // Greyhound
  greyhound_base_dea_chance: 0.03,    // 3% — lower than Amtrak (volume = cover)
  greyhound_cash_normal: true,        // cash is expected on Greyhound, no flag
  greyhound_bag_sniff_chance: 0.02,   // 2% under-bus bag search
  greyhound_carrying_caught: 0.70,
  greyhound_carrying_penalty_heat: 30,
  // Driving
  drive_highway_interdiction: 0.04,   // 4% base highway stop per trip
  drive_carrying_search: 0.30,        // if stopped, 30% search
  drive_luxury_profile: 0.05,         // +5% stop if luxury vehicle
  drive_van_blend: -0.02,             // -2% stop for van (blends in)
  drive_carrying_penalty_heat: 25,
  // Flying
  fly_cannot_carry: true,             // ZERO cargo on flights
  fly_heat_block_threshold: 70,       // blocked at city heat 70+
  fly_id_required: true,
  fly_oneway_cash_flag: 0.20,         // 20% chance DEA approach at airport
};

// ════════════════════════════════════════════════════════════
// CARGO LIMITS BY TRAVEL METHOD
// ════════════════════════════════════════════════════════════

export const CARGO_LIMITS: Record<TravelMethod, { base: number; bulk_penalty: Record<string, number> }> = {
  drive: {
    base: 500,  // full trunk
    bulk_penalty: { marijuana: 0.3 }, // weed takes 3x space
  },
  amtrak: {
    base: 200,  // luggage only
    bulk_penalty: { marijuana: 0.2 },
  },
  greyhound: {
    base: 200,  // luggage only
    bulk_penalty: { marijuana: 0.2 },
  },
  fly: {
    base: 0,    // ZERO — cannot fly with drugs
    bulk_penalty: {},
  },
  border_crossing: {
    base: 50,   // body carry walking
    bulk_penalty: { marijuana: 0.1 },
  },
};

/** Van/truck cargo bonus (drive only) */
export const VAN_CARGO_BONUS = 300;  // +300 units for van/truck

// ════════════════════════════════════════════════════════════
// COMPANION TRAVEL NUDGES
// ════════════════════════════════════════════════════════════

export const COMPANION_TRAVEL_NUDGES = {
  no_vehicle: [
    "We walking everywhere like bums. Need wheels.",
    "Can't hustle on foot forever. Get us a ride.",
    "We need a car if we're gonna move product.",
  ],
  after_greyhound: [
    "That bus ride was miserable. Get us a car.",
    "19 hours on a Greyhound... never again. We need wheels.",
  ],
  after_breakdown: [
    "This hooptie ain't gonna make it. We need something reliable.",
    "Broke down again? Time to upgrade.",
    "We're sitting ducks out here with this piece of junk.",
  ],
  bought_beater: [
    "At least we got wheels now. It ain't pretty but it moves.",
    "Better than walking. But don't expect this thing to last.",
  ],
  bought_reliable: [
    "Now we're moving. This'll do the job.",
    "Solid ride. We can actually make runs now.",
  ],
  bought_luxury: [
    "Keep it low-key though, people notice rides like this.",
    "Nice, but every cop in the city gonna be watching us.",
  ],
  suggest_travel: [
    "There's money in other cities. Can't stay here forever.",
    "We should branch out. Different cities, different prices.",
  ],
  suggest_cheap_city: [
    "Maybe we should move somewhere cheaper. Detroit's got low rent.",
    "We're bleeding cash in this city. Somewhere cheaper might help.",
  ],
  suggest_stash_house: [
    "We should set up a stash house for these packages.",
    "We're shipping too much to one spot. Need more addresses.",
  ],
  suggest_amsterdam: [
    "Amsterdam's got source prices. Might be time to go international.",
    "The big money's overseas. Amsterdam, that's where the cheap pills are.",
  ],
};

// ════════════════════════════════════════════════════════════
// RENAMED SHIPPING SERVICES (no real brand names)
// ════════════════════════════════════════════════════════════

export type ShippingMethod = 'standard_post' | 'express_post' | 'private_courier' | 'freight';

export interface ShippingConfig {
  label: string;
  base_cost: [number, number];   // [min, max] base price — just regular shipping rates
  speed_days: [number, number];  // [min, max] transit days
  intercept_risk: number;        // base interception chance — THIS is the real cost
  capacity: string;              // 'medium' | 'large' | 'bulk'
  international: boolean;        // can ship internationally?
}

// Shipping is CHEAP — you're just sending a regular package through normal services.
// The real cost is interception risk: lose everything + heat + case building + pattern recognition.
export const SHIPPING_METHODS: Record<ShippingMethod, ShippingConfig> = {
  standard_post: {
    label: 'Standard Post',
    base_cost: [8, 20],          // regular USPS rates
    speed_days: [3, 5],
    intercept_risk: 0.03,
    capacity: 'medium',
    international: true,
  },
  express_post: {
    label: 'Express Post',
    base_cost: [15, 40],         // FedEx/UPS overnight
    speed_days: [1, 1],
    intercept_risk: 0.05,
    capacity: 'medium',
    international: true,
  },
  private_courier: {
    label: 'Private Courier',
    base_cost: [300, 500],       // hiring a person — actually expensive
    speed_days: [1, 1],
    intercept_risk: 0.02,
    capacity: 'large',
    international: false,
  },
  freight: {
    label: 'Freight Service',
    base_cost: [25, 60],         // regular freight rates
    speed_days: [3, 7],
    intercept_risk: 0.04,
    capacity: 'bulk',
    international: false,
  },
};

// Intercept risk modifiers
export const SHIPPING_RISK_MODIFIERS = {
  heavy_package: 0.02,              // heavy/large package
  international_origin: 0.05,       // from Amsterdam/Medellin
  frequency_flag: 0.08,             // 3+ packages/week to same address
  high_heat: 0.03,                  // player heat 50+
  stash_house_bonus: -0.01,         // purpose-built for receiving
  unique_address_bonus: -0.02,      // per unique address used
};

// Shipping cost scales with distance
export const SHIPPING_DISTANCE_MULTIPLIER = {
  short: 1.0,    // <500 mi
  long: 1.5,     // >1000 mi
  international: 2.0,
};

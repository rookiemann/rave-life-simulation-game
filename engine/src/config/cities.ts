/**
 * City configuration — 9 cities, travel times, shipping, source hierarchy.
 */

// ════════════════════════════════════════════════════════════
// CITIES
// ════════════════════════════════════════════════════════════

export const CITIES = ['amsterdam', 'medellin', 'tijuana', 'miami', 'houston', 'new_york', 'chicago', 'los_angeles', 'detroit'] as const;
export type City = typeof CITIES[number];

export type CityTier = 'source' | 'large' | 'medium' | 'small';

export interface CityConfig {
  label: string;
  tier: CityTier;
  role: string;
  timezone: string;
  cost_of_living_weekly: [number, number]; // [min, max]
  heat_multiplier: number; // <1.0 = corrupt (heat builds slower), 1.0 = clean
}

export const CITY_CONFIG: Record<City, CityConfig> = {
  amsterdam: {
    label: 'Amsterdam',
    tier: 'source',
    role: 'Global MDMA production center',
    timezone: 'Europe/Amsterdam',
    cost_of_living_weekly: [100, 150],
    heat_multiplier: 1.0,  // Source city multiplier handled by source-cities.ts
  },
  medellin: {
    label: 'Medell\u00edn',
    tier: 'source',
    role: 'Cocaine production capital, cartel heartland',
    timezone: 'America/Bogota',
    cost_of_living_weekly: [40, 75],
    heat_multiplier: 1.0,  // Source city multiplier handled by source-cities.ts
  },
  tijuana: {
    label: 'Tijuana',
    tier: 'source',
    role: 'Border transit city, marijuana gateway, pharma source',
    timezone: 'America/Tijuana',
    cost_of_living_weekly: [35, 65],
    heat_multiplier: 1.0,  // Source city multiplier handled by source-cities.ts
  },
  miami: {
    label: 'Miami',
    tier: 'large',
    role: '#1 cocaine entry point, ecstasy landing zone',
    timezone: 'America/New_York',
    cost_of_living_weekly: [100, 150],
    heat_multiplier: 0.80,  // Cocaine money corrupts, but feds are watching
  },
  houston: {
    label: 'Houston',
    tier: 'medium',
    role: '#1 inland distribution hub, port + border',
    timezone: 'America/Chicago',
    cost_of_living_weekly: [87, 112],
    heat_multiplier: 0.75,  // Border influence, HPD corruption, sprawl hides you
  },
  new_york: {
    label: 'New York',
    tier: 'large',
    role: 'Largest consumption market, premium prices',
    timezone: 'America/New_York',
    cost_of_living_weekly: [150, 225],
    heat_multiplier: 0.95,  // NYPD is everywhere, feds have field offices, hard to hide
  },
  chicago: {
    label: 'Chicago',
    tier: 'medium',
    role: 'Midwest clearinghouse',
    timezone: 'America/Chicago',
    cost_of_living_weekly: [100, 137],
    heat_multiplier: 0.85,  // CPD has corruption issues, but organized crime task force is real
  },
  los_angeles: {
    label: 'Los Angeles',
    tier: 'large',
    role: 'West Coast hub, massive rave scene',
    timezone: 'America/Los_Angeles',
    cost_of_living_weekly: [125, 187],
    heat_multiplier: 0.80,  // LAPD Rampart scandal era, corruption in narcotics division
  },
  detroit: {
    label: 'Detroit',
    tier: 'small',
    role: 'Endpoint market, highest prices, lowest COL',
    timezone: 'America/New_York',
    cost_of_living_weekly: [62, 100],
    heat_multiplier: 0.65,  // Understaffed PD, widespread corruption, city in crisis
  },
};

// ════════════════════════════════════════════════════════════
// TRAVEL
// ════════════════════════════════════════════════════════════

// Approximate real driving hours between US cities + Amsterdam flight times
export const TRAVEL_TIMES: Record<string, number> = {
  // Format: 'city1:city2' -> hours (driving unless noted)
  'houston:new_york': 24,
  'houston:chicago': 16,
  'houston:miami': 18,
  'houston:los_angeles': 22,
  'houston:detroit': 19,
  'miami:new_york': 19,
  'miami:chicago': 20,
  'miami:los_angeles': 40,
  'miami:detroit': 20,
  'new_york:chicago': 12,
  'new_york:los_angeles': 40,
  'new_york:detroit': 10,
  'chicago:los_angeles': 30,
  'chicago:detroit': 5,
  'los_angeles:detroit': 34,
  // Amsterdam flights (hours)
  'amsterdam:new_york': 8,
  'amsterdam:miami': 10,
  'amsterdam:houston': 11,
  'amsterdam:chicago': 9,
  'amsterdam:los_angeles': 11,
  'amsterdam:detroit': 9,
  'amsterdam:medellin': 12,
  'amsterdam:tijuana': 13,
  // Medell\u00edn flights (hours)
  'medellin:miami': 4,
  'medellin:houston': 5,
  'medellin:new_york': 6,
  'medellin:chicago': 7,
  'medellin:los_angeles': 8,
  'medellin:detroit': 7,
  'medellin:tijuana': 7,
  // Tijuana (driving to US West, flights elsewhere)
  'tijuana:los_angeles': 3,
  'tijuana:houston': 20,
  'tijuana:miami': 40,
  'tijuana:new_york': 40,
  'tijuana:chicago': 30,
  'tijuana:detroit': 34,
};

export function getTravelTime(from: City, to: City): number {
  if (from === to) return 0;
  const key1 = `${from}:${to}`;
  const key2 = `${to}:${from}`;
  return TRAVEL_TIMES[key1] ?? TRAVEL_TIMES[key2] ?? 24; // default 24h
}

// Shipping methods (renamed — no real brand names)
export const SHIPPING = {
  standard_post:   { capacity_lbs: 10, risk: 0.03, cost_range: [30, 80], days: [3, 5] },
  express_post:    { capacity_lbs: 10, risk: 0.05, cost_range: [100, 200], days: [1, 1] },
  private_courier: { risk: 0.02, cost_pct: 0.125, time: 'drive_time' },
  freight:         { capacity_lbs: 50, risk: 0.04, cost_range: [50, 120], days: [3, 7] },
};

// ════════════════════════════════════════════════════════════
// SOURCE HIERARCHY
// ════════════════════════════════════════════════════════════

export const SOURCE_HIERARCHY = {
  l1_intro_threshold: { min_buys: 20, min_reliability: 65 },
  l2_intro_threshold: { min_buys: 50, min_reliability: 80, max_heat: 30 },
  l1_cutoff_heat: 60,
  l2_cutoff_heat: 40,
  l3_cutoff_heat: 25,
  l2_discount: 0.10,
  l3_discount: 0.25,
};

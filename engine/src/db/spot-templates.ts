/**
 * Spot templates — city-specific spot names, distribution config,
 * and the pure generator function used by the seed script.
 */

import { createHash } from 'crypto';
import type { City, CityTier } from '../config/game.js';
import { CITY_CONFIG, DRUG_TYPES } from '../config/game.js';
import type { SpotTypeEnum } from './models.js';

// ════════════════════════════════════════════════════════════
// NEIGHBORHOODS (name pools per city)
// ════════════════════════════════════════════════════════════

export const SPOT_NEIGHBORHOODS: Record<City, string[]> = {
  new_york: [
    'Lower East Side', 'Harlem', 'Brooklyn', 'Washington Heights',
    'South Bronx', 'East Village', 'Chelsea', 'Alphabet City',
  ],
  los_angeles: [
    'Hollywood', 'South Central', 'Echo Park', 'Venice Beach',
    'Koreatown', 'Downtown', 'Inglewood', 'Silver Lake',
  ],
  miami: [
    'South Beach', 'Little Havana', 'Wynwood', 'Overtown',
    'Coconut Grove', 'Liberty City', 'Downtown', 'Hialeah',
  ],
  chicago: [
    'South Side', 'Wicker Park', 'Humboldt Park', 'West Loop',
    'Pilsen', 'Logan Square', 'Englewood', 'Bridgeport',
  ],
  houston: [
    'Third Ward', 'Montrose', 'Heights', 'Midtown',
    'East End', 'Acres Homes', 'Greenspoint', 'Fifth Ward',
  ],
  detroit: [
    'Corktown', 'Mexicantown', 'Greektown', 'Midtown',
    'Eastern Market', 'Brightmoor', 'Southwest', 'Hamtramck',
  ],
  amsterdam: [
    'Red Light District', 'Jordaan', 'De Pijp', 'Leidseplein',
    'Rembrandtplein', 'Oost', 'Noord', 'Bijlmer',
  ],
  medellin: [
    'El Poblado', 'La Candelaria', 'Laureles', 'Belén',
    'San Javier', 'Castilla', 'Aranjuez', 'Envigado',
  ],
  tijuana: [
    'Zona Norte', 'Zona Centro', 'Playas de Tijuana', 'Otay',
    'La Mesa', 'Zona Río', 'Colonia Libertad', 'Sánchez Taboada',
  ],
};

// ════════════════════════════════════════════════════════════
// SPOT TYPE DEFAULTS (multipliers & config per spot type)
// ════════════════════════════════════════════════════════════

export interface SpotTypeDefaults {
  demand_multiplier: number;
  price_multiplier: number;
  heat_multiplier: number;
  cop_presence: number;
  max_sell_per_visit: number;
  /** Per-drug sell limits — overrides max_sell_per_visit when drug type is known */
  drug_sell_limits: Record<string, number>;
  visibility: 'public' | 'known' | 'hidden';
  preferred_drugs: string[];
  discovery_rep_min: number;
}

export const SPOT_TYPE_DEFAULTS: Record<string, SpotTypeDefaults> = {
  street_corner: {
    demand_multiplier: 0.8, price_multiplier: 0.9, heat_multiplier: 1.2,
    cop_presence: 8, max_sell_per_visit: 15, visibility: 'public',
    drug_sell_limits: { ecstasy: 50, cocaine: 15, marijuana: 10, ghb: 25, ketamine: 20, benzos: 15, steroids: 10, rohypnol: 5 },
    preferred_drugs: ['cocaine', 'marijuana', 'benzos'], discovery_rep_min: 0,
  },
  park: {
    demand_multiplier: 0.7, price_multiplier: 0.85, heat_multiplier: 0.9,
    cop_presence: 5, max_sell_per_visit: 10, visibility: 'public',
    drug_sell_limits: { ecstasy: 30, cocaine: 8, marijuana: 8, ghb: 15, ketamine: 10, benzos: 10, steroids: 5, rohypnol: 5 },
    preferred_drugs: ['marijuana', 'benzos'], discovery_rep_min: 0,
  },
  diner: {
    demand_multiplier: 0.5, price_multiplier: 1.0, heat_multiplier: 0.6,
    cop_presence: 3, max_sell_per_visit: 8, visibility: 'public',
    drug_sell_limits: { ecstasy: 20, cocaine: 5, marijuana: 5, ghb: 10, ketamine: 8, benzos: 8, steroids: 4, rohypnol: 3 },
    preferred_drugs: ['benzos', 'marijuana'], discovery_rep_min: 0,
  },
  motel: {
    demand_multiplier: 0.9, price_multiplier: 1.0, heat_multiplier: 0.8,
    cop_presence: 4, max_sell_per_visit: 25, visibility: 'known',
    drug_sell_limits: { ecstasy: 80, cocaine: 25, marijuana: 15, ghb: 40, ketamine: 30, benzos: 20, steroids: 10, rohypnol: 10 },
    preferred_drugs: ['cocaine', 'ecstasy', 'ghb'], discovery_rep_min: 5,
  },
  bar: {
    demand_multiplier: 1.0, price_multiplier: 1.1, heat_multiplier: 0.7,
    cop_presence: 3, max_sell_per_visit: 20, visibility: 'known',
    drug_sell_limits: { ecstasy: 60, cocaine: 20, marijuana: 10, ghb: 30, ketamine: 25, benzos: 15, steroids: 8, rohypnol: 7 },
    preferred_drugs: ['cocaine', 'ecstasy', 'benzos'], discovery_rep_min: 5,
  },
  club: {
    demand_multiplier: 1.5, price_multiplier: 1.3, heat_multiplier: 0.5,
    cop_presence: 2, max_sell_per_visit: 40, visibility: 'known',
    drug_sell_limits: { ecstasy: 200, cocaine: 40, marijuana: 15, ghb: 100, ketamine: 50, benzos: 25, steroids: 10, rohypnol: 15 },
    preferred_drugs: ['ecstasy', 'cocaine', 'ghb', 'ketamine'], discovery_rep_min: 10,
  },
  rave: {
    demand_multiplier: 1.8, price_multiplier: 1.4, heat_multiplier: 0.3,
    cop_presence: 1, max_sell_per_visit: 50, visibility: 'hidden',
    drug_sell_limits: { ecstasy: 500, cocaine: 30, marijuana: 10, ghb: 200, ketamine: 100, benzos: 15, steroids: 5, rohypnol: 10 },
    preferred_drugs: ['ecstasy', 'ghb', 'ketamine'], discovery_rep_min: 15,
  },
  strip_club: {
    demand_multiplier: 1.3, price_multiplier: 1.2, heat_multiplier: 0.6,
    cop_presence: 2, max_sell_per_visit: 30, visibility: 'known',
    drug_sell_limits: { ecstasy: 100, cocaine: 30, marijuana: 10, ghb: 50, ketamine: 30, benzos: 20, steroids: 10, rohypnol: 10 },
    preferred_drugs: ['cocaine', 'ecstasy', 'ghb'], discovery_rep_min: 10,
  },
  // ── Venue Expansion Spot Types ──────────────────────────
  after_after_hours: {
    demand_multiplier: 1.4, price_multiplier: 1.5, heat_multiplier: 0.15,
    cop_presence: 0, max_sell_per_visit: 20, visibility: 'hidden',
    drug_sell_limits: { ecstasy: 80, cocaine: 15, marijuana: 5, ghb: 40, ketamine: 30, benzos: 5, steroids: 3, rohypnol: 2 },
    preferred_drugs: ['ecstasy', 'ketamine', 'ghb'], discovery_rep_min: 25,
  },
  barbershop: {
    demand_multiplier: 0.6, price_multiplier: 1.0, heat_multiplier: 0.3,
    cop_presence: 2, max_sell_per_visit: 10, visibility: 'known',
    drug_sell_limits: { ecstasy: 15, cocaine: 10, marijuana: 8, ghb: 5, ketamine: 5, benzos: 8, steroids: 4, rohypnol: 3 },
    preferred_drugs: ['cocaine', 'marijuana', 'benzos'], discovery_rep_min: 5,
  },
  bodega: {
    demand_multiplier: 0.7, price_multiplier: 0.95, heat_multiplier: 0.6,
    cop_presence: 4, max_sell_per_visit: 12, visibility: 'known',
    drug_sell_limits: { ecstasy: 20, cocaine: 10, marijuana: 10, ghb: 8, ketamine: 5, benzos: 10, steroids: 5, rohypnol: 5 },
    preferred_drugs: ['marijuana', 'benzos', 'cocaine'], discovery_rep_min: 3,
  },
  auto_shop: {
    demand_multiplier: 0.5, price_multiplier: 1.0, heat_multiplier: 0.2,
    cop_presence: 1, max_sell_per_visit: 15, visibility: 'known',
    drug_sell_limits: { ecstasy: 20, cocaine: 15, marijuana: 10, ghb: 5, ketamine: 5, benzos: 5, steroids: 3, rohypnol: 2 },
    preferred_drugs: ['cocaine', 'marijuana'], discovery_rep_min: 8,
  },
  pool_hall: {
    demand_multiplier: 0.8, price_multiplier: 1.05, heat_multiplier: 0.5,
    cop_presence: 3, max_sell_per_visit: 15, visibility: 'known',
    drug_sell_limits: { ecstasy: 30, cocaine: 15, marijuana: 10, ghb: 10, ketamine: 10, benzos: 8, steroids: 4, rohypnol: 3 },
    preferred_drugs: ['cocaine', 'marijuana'], discovery_rep_min: 5,
  },
  social_club: {
    demand_multiplier: 0.9, price_multiplier: 1.2, heat_multiplier: 0.1,
    cop_presence: 0, max_sell_per_visit: 25, visibility: 'hidden',
    drug_sell_limits: { ecstasy: 30, cocaine: 25, marijuana: 5, ghb: 10, ketamine: 5, benzos: 5, steroids: 3, rohypnol: 2 },
    preferred_drugs: ['cocaine'], discovery_rep_min: 20,
  },
  car_wash: {
    demand_multiplier: 0.4, price_multiplier: 1.0, heat_multiplier: 0.3,
    cop_presence: 2, max_sell_per_visit: 10, visibility: 'known',
    drug_sell_limits: { ecstasy: 10, cocaine: 10, marijuana: 8, ghb: 5, ketamine: 5, benzos: 4, steroids: 2, rohypnol: 2 },
    preferred_drugs: ['cocaine', 'marijuana'], discovery_rep_min: 5,
  },
  pawn_shop: {
    demand_multiplier: 0.5, price_multiplier: 1.0, heat_multiplier: 0.4,
    cop_presence: 3, max_sell_per_visit: 10, visibility: 'known',
    drug_sell_limits: { ecstasy: 15, cocaine: 10, marijuana: 5, ghb: 5, ketamine: 5, benzos: 8, steroids: 4, rohypnol: 3 },
    preferred_drugs: ['benzos', 'cocaine'], discovery_rep_min: 5,
  },
  recording_studio: {
    demand_multiplier: 0.7, price_multiplier: 1.1, heat_multiplier: 0.3,
    cop_presence: 1, max_sell_per_visit: 15, visibility: 'known',
    drug_sell_limits: { ecstasy: 20, cocaine: 15, marijuana: 15, ghb: 10, ketamine: 10, benzos: 10, steroids: 5, rohypnol: 5 },
    preferred_drugs: ['marijuana', 'cocaine', 'benzos'], discovery_rep_min: 10,
  },
  swap_meet: {
    demand_multiplier: 0.6, price_multiplier: 0.9, heat_multiplier: 1.0,
    cop_presence: 5, max_sell_per_visit: 10, visibility: 'public',
    drug_sell_limits: { ecstasy: 15, cocaine: 8, marijuana: 10, ghb: 5, ketamine: 5, benzos: 5, steroids: 3, rohypnol: 2 },
    preferred_drugs: ['marijuana', 'cocaine'], discovery_rep_min: 0,
  },
  trap_house: {
    demand_multiplier: 1.6, price_multiplier: 1.0, heat_multiplier: 1.5,
    cop_presence: 6, max_sell_per_visit: 50, visibility: 'hidden',
    drug_sell_limits: { ecstasy: 50, cocaine: 50, marijuana: 20, ghb: 20, ketamine: 15, benzos: 15, steroids: 8, rohypnol: 7 },
    preferred_drugs: ['cocaine', 'benzos'], discovery_rep_min: 15,
  },
  party_store: {
    demand_multiplier: 0.7, price_multiplier: 0.95, heat_multiplier: 0.8,
    cop_presence: 4, max_sell_per_visit: 12, visibility: 'known',
    drug_sell_limits: { ecstasy: 15, cocaine: 10, marijuana: 10, ghb: 5, ketamine: 5, benzos: 8, steroids: 4, rohypnol: 3 },
    preferred_drugs: ['marijuana', 'cocaine'], discovery_rep_min: 3,
  },
  coffee_shop: {
    demand_multiplier: 1.2, price_multiplier: 1.1, heat_multiplier: 0.05,
    cop_presence: 0, max_sell_per_visit: 20, visibility: 'public',
    drug_sell_limits: { ecstasy: 40, cocaine: 5, marijuana: 20, ghb: 15, ketamine: 10, benzos: 3, steroids: 1, rohypnol: 1 },
    preferred_drugs: ['marijuana', 'ecstasy'], discovery_rep_min: 0,
  },
  pharmacy: {
    demand_multiplier: 0.8, price_multiplier: 0.9, heat_multiplier: 0.3,
    cop_presence: 1, max_sell_per_visit: 15, visibility: 'public',
    drug_sell_limits: { ecstasy: 5, cocaine: 5, marijuana: 5, ghb: 5, ketamine: 10, benzos: 20, steroids: 10, rohypnol: 10 },
    preferred_drugs: ['benzos', 'ketamine', 'steroids'], discovery_rep_min: 0,
  },
  basketball_court: {
    demand_multiplier: 0.6, price_multiplier: 0.9, heat_multiplier: 0.7,
    cop_presence: 4, max_sell_per_visit: 10, visibility: 'public',
    drug_sell_limits: { ecstasy: 15, cocaine: 8, marijuana: 10, ghb: 5, ketamine: 5, benzos: 5, steroids: 3, rohypnol: 2 },
    preferred_drugs: ['marijuana', 'cocaine'], discovery_rep_min: 0,
  },
  check_casher: {
    demand_multiplier: 0.3, price_multiplier: 1.0, heat_multiplier: 0.4,
    cop_presence: 2, max_sell_per_visit: 5, visibility: 'known',
    drug_sell_limits: { ecstasy: 5, cocaine: 5, marijuana: 3, ghb: 3, ketamine: 3, benzos: 3, steroids: 1, rohypnol: 1 },
    preferred_drugs: ['benzos'], discovery_rep_min: 5,
  },
};

// ════════════════════════════════════════════════════════════
// SPOT DISTRIBUTION (counts per city tier)
// ════════════════════════════════════════════════════════════

export interface SpotDistribution {
  street_corner: number;
  park: number;
  diner: number;
  motel: number;
  bar: number;
  club: number;
  rave: number;
  strip_club: number;
}

const DIST_LARGE: SpotDistribution = {
  street_corner: 8, park: 4, diner: 3, motel: 3, bar: 4, club: 4, rave: 2, strip_club: 2,
};

const DIST_MEDIUM: SpotDistribution = {
  street_corner: 6, park: 3, diner: 2, motel: 2, bar: 4, club: 3, rave: 2, strip_club: 2,
};

const DIST_SMALL: SpotDistribution = {
  street_corner: 5, park: 2, diner: 2, motel: 2, bar: 3, club: 2, rave: 1, strip_club: 1,
};

const DIST_SOURCE: SpotDistribution = {
  street_corner: 4, park: 2, diner: 1, motel: 2, bar: 3, club: 2, rave: 1, strip_club: 1,
};

export const SPOT_DISTRIBUTION: Record<CityTier, SpotDistribution> = {
  large: DIST_LARGE,
  medium: DIST_MEDIUM,
  small: DIST_SMALL,
  source: DIST_SOURCE,
};

// ════════════════════════════════════════════════════════════
// SPOT NAME TEMPLATES
// ════════════════════════════════════════════════════════════

const CORNER_NAMES = ['& Main', '& 5th', '& Broadway', '& MLK', '& Park Ave', '& Elm', '& Division', '& Central'];
const PARK_NAMES = ['Memorial Park', 'City Park', 'River Park', 'Prospect Park'];
const DINER_NAMES = ["Joe's Diner", "The Silver Spoon", "All-Night Eats"];
const MOTEL_NAMES = ['Starlight Motel', 'The Palms', 'Route 66 Motel'];
const BAR_NAMES = ["Mickey's", 'The Dive', 'Neon Lounge', 'The Alibi'];
const CLUB_NAMES = ['Velvet', 'The Underground', 'Club Euphoria', 'Babylon'];
const RAVE_NAMES = ['The Warehouse', 'Sublevel'];
const STRIP_NAMES = ["Diamonds", "The Gold Room"];

// ════════════════════════════════════════════════════════════
// GENERATOR
// ════════════════════════════════════════════════════════════

function deterministicId(seed: string): string {
  const hash = createHash('sha256').update(seed).digest('hex');
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '4' + hash.slice(13, 16),
    ((parseInt(hash[16], 16) & 0x3) | 0x8).toString(16) + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-');
}

export interface SpotRow {
  id: string;
  city: string;
  name: string;
  spot_type: SpotTypeEnum;
  owner_type: 'world';
  owner_id: null;
  venue_id: null;
  visibility: string;
  discovery_rep_min: number;
  demand_multiplier: number;
  price_multiplier: number;
  heat_multiplier: number;
  max_sell_per_visit: number;
  preferred_drugs: string;
  cop_presence: number;
  rival_presence: number;
  security_level: number;
  status: 'active';
}

const NAME_POOLS: Record<string, string[]> = {
  street_corner: CORNER_NAMES,
  park: PARK_NAMES,
  diner: DINER_NAMES,
  motel: MOTEL_NAMES,
  bar: BAR_NAMES,
  club: CLUB_NAMES,
  rave: RAVE_NAMES,
  strip_club: STRIP_NAMES,
};

export function generateCitySpots(city: City): SpotRow[] {
  const tier = CITY_CONFIG[city].tier;
  const dist = SPOT_DISTRIBUTION[tier];
  const neighborhoods = SPOT_NEIGHBORHOODS[city];
  const spots: SpotRow[] = [];

  for (const [spotType, count] of Object.entries(dist)) {
    const defaults = SPOT_TYPE_DEFAULTS[spotType];
    const namePool = NAME_POOLS[spotType] ?? [];

    for (let i = 0; i < count; i++) {
      const hood = neighborhoods[i % neighborhoods.length];
      const baseName = namePool[i % namePool.length];
      const name = spotType === 'street_corner'
        ? `${hood} ${baseName}`
        : `${baseName} (${hood})`;

      const id = deterministicId(`spot:${city}:${spotType}:${i}`);

      spots.push({
        id,
        city,
        name,
        spot_type: spotType as SpotTypeEnum,
        owner_type: 'world',
        owner_id: null,
        venue_id: null,
        visibility: defaults.visibility,
        discovery_rep_min: defaults.discovery_rep_min,
        demand_multiplier: defaults.demand_multiplier,
        price_multiplier: defaults.price_multiplier,
        heat_multiplier: defaults.heat_multiplier,
        max_sell_per_visit: defaults.max_sell_per_visit,
        preferred_drugs: JSON.stringify(defaults.preferred_drugs),
        cop_presence: defaults.cop_presence,
        rival_presence: 5,
        security_level: spotType === 'club' || spotType === 'strip_club' ? 3 : spotType === 'rave' ? 1 : 0,
        status: 'active',
      });
    }
  }

  return spots;
}

/** Total expected spots per tier */
export function getExpectedSpotCount(tier: CityTier): number {
  const dist = SPOT_DISTRIBUTION[tier];
  return Object.values(dist).reduce((a, b) => a + b, 0);
}

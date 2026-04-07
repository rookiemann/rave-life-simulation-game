/**
 * Western Union Configuration — 24/7 money transfer locations.
 *
 * Every city has a WU. Players and agents physically go there to send/receive
 * cash. 10% flat fee. Transfers sit for 48h then expire back to sender.
 * Night visits carry robbery risk. Large transfers generate heat.
 *
 * Historical basis: In the 1990s, Western Union was THE way to move money
 * on the street. No bank account needed, cash-to-cash, available in every
 * neighborhood. Drug dealers used WU constantly for cross-city transfers.
 * The DEA tracked large transfers but enforcement was spotty.
 */

import type { City } from './cities.js';

// ════════════════════════════════════════════════════════════
// TRANSFER RULES
// ════════════════════════════════════════════════════════════

export const WU_CONFIG = {
  fee_rate: 0.10,              // 10% flat fee on all transfers
  min_send: 5,                 // minimum $5 transfer
  max_send: 50_000,            // max per transfer
  pickup_window_hours: 48,     // money held 48h, then returned to sender
  large_threshold: 5_000,      // transfers above this trigger heat
  heat_per_large_send: 0.5,    // heat added for large transfers (suspicious activity report)
};

// ════════════════════════════════════════════════════════════
// WU LAUNDERING — "smurfing" dirty cash through small transfers
// ════════════════════════════════════════════════════════════
// Historical basis: In the 90s, dealers would break large amounts into
// sub-$3K transfers sent to fake names or accomplices, then pick up
// as "clean" money orders. WU didn't report under $3K. The DEA called
// it "structuring" or "smurfing." It was slow, expensive, and risky
// but available to anyone with cash and a WU nearby.

export const WU_LAUNDER = {
  fee_rate: 0.18,              // 18% fee — expensive street-level laundering
  min_amount: 100,             // minimum $100 to launder
  max_per_visit: 2_500,        // max $2,500 per transaction (stay under reporting threshold)
  daily_limit: 5_000,          // max $5,000 per day per city (multiple visits)
  heat_per_launder: 0.3,       // small heat — structuring is suspicious
  heat_bonus_over_2k: 0.5,     // extra heat if single transaction > $2K
  cop_spot_chance: 0.05,       // 5% chance a cop notices you at WU (adds to case strength)
};

// ════════════════════════════════════════════════════════════
// PER-CITY WU LOCATIONS
// ════════════════════════════════════════════════════════════

export interface CityWUConfig {
  name: string;
  neighborhood: string;
  night_danger: number;    // robbery chance per visit at night (10pm-6am)
  cop_presence: number;    // cop spot-check chance per visit
  description: string;
}

export const CITY_WU: Record<City, CityWUConfig> = {
  new_york: {
    name: 'Western Union — 125th & Lex',
    neighborhood: 'Harlem',
    night_danger: 0.15,
    cop_presence: 0.10,
    description: 'Bulletproof glass and fluorescent lights. Open 24/7. Half the neighborhood comes through here.',
  },
  los_angeles: {
    name: 'Western Union — Vermont & Imperial',
    neighborhood: 'South Central',
    night_danger: 0.12,
    cop_presence: 0.08,
    description: 'Between the laundromat and the liquor store. Bars on the windows. Cash moves through here all day.',
  },
  miami: {
    name: 'Western Union — Calle Ocho',
    neighborhood: 'Little Havana',
    night_danger: 0.10,
    cop_presence: 0.05,
    description: 'Spanish on every sign. The abuela behind the counter has seen everything and says nothing.',
  },
  chicago: {
    name: 'Western Union — Pulaski & Madison',
    neighborhood: 'West Side',
    night_danger: 0.18,
    cop_presence: 0.08,
    description: 'Steel door, buzzer entry after dark. The West Side is no joke at night.',
  },
  houston: {
    name: 'Western Union — Airline Drive',
    neighborhood: 'Greenspoint',
    night_danger: 0.14,
    cop_presence: 0.06,
    description: 'Strip mall WU next to a tire shop. Gunspoint locals call it. Watch your back.',
  },
  detroit: {
    name: 'Western Union — Gratiot & Van Dyke',
    neighborhood: 'East Side',
    night_danger: 0.22,
    cop_presence: 0.04,
    description: 'The most dangerous WU in America. No security guard — he quit. But it is open 24/7.',
  },
  amsterdam: {
    name: 'Western Union — Bijlmerdreef',
    neighborhood: 'Bijlmer',
    night_danger: 0.08,
    cop_presence: 0.15,
    description: 'Surinamese neighborhood. Dutch police patrol more here. Clean, efficient, watched.',
  },
  medellin: {
    name: 'Western Union — Carrera 46 Centro',
    neighborhood: 'Centro',
    night_danger: 0.12,
    cop_presence: 0.03,
    description: 'Downtown Medellin. Armed guard at the door. Nobody robs this place — the cartels use it too.',
  },
  tijuana: {
    name: 'Western Union — Avenida Revolución',
    neighborhood: 'Zona Centro',
    night_danger: 0.18,
    cop_presence: 0.02,
    description: 'Tourist strip WU. Money flows north and south through here. The mordida keeps the cops away.',
  },
};

// ════════════════════════════════════════════════════════════
// HELP AMOUNTS — how much a connection might send when asked
// ════════════════════════════════════════════════════════════

export const WU_HELP_AMOUNTS: Record<string, [number, number]> = {
  girlfriend:  [100, 500],   // generous, emotional bond
  family:      [200, 1000],  // unconditional
  supplier:    [50, 200],    // business investment — keep the customer alive
  crew:        [50, 100],    // solidarity
  companion:   [50, 300],    // whatever the boss needs
  lawyer:      [0, 0],       // professional relationship, not charity
  cop:         [0, 0],       // definitely not
  hitman:      [0, 0],       // not that kind of relationship
  civilian:    [0, 0],       // strangers don't send money
};

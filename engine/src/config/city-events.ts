/**
 * City Events Configuration
 *
 * Dynamic world events that shake up drug prices, create surprise opportunities,
 * and make each city feel alive. Events are generated via LLM with 90s flavor,
 * then applied as price/heat/demand modifiers for their duration.
 *
 * Events surface through The Ear — players with connections discover them first.
 * Some events are public (everyone knows), others require intel networks.
 */

// ════════════════════════════════════════════════════════════
// EVENT TYPE DEFINITIONS
// ════════════════════════════════════════════════════════════

export type EventSeverity = 'minor' | 'moderate' | 'major' | 'crisis';

export interface CityEventTemplate {
  type: string;
  severity: EventSeverity;

  // Which drugs are affected (null = all drugs in city)
  affected_drugs: string[] | null;

  // Price multipliers (1.0 = no change)
  buy_price_modifier: [number, number];   // [min, max] range — randomized
  sell_price_modifier: [number, number];
  demand_modifier: [number, number];

  // Risk multipliers
  heat_modifier: [number, number];
  cop_activity_modifier: [number, number];

  // Duration in hours
  duration_hours: [number, number];

  // Discovery
  is_public: boolean;
  discovery_chance: number;  // 0.0-1.0 per ear tick

  // Probability weight (higher = more likely to be picked)
  weight: number;
}

// ════════════════════════════════════════════════════════════
// EVENT TEMPLATES — these define the mechanical effects
// LLM generates the title/description with 90s flavor
// ════════════════════════════════════════════════════════════

export const EVENT_TEMPLATES: Record<string, CityEventTemplate> = {

  // ── SUPPLY DISRUPTIONS (prices go UP, opportunity to sell high) ──

  dea_raid: {
    type: 'dea_raid',
    severity: 'major',
    affected_drugs: null, // all drugs
    buy_price_modifier: [1.20, 1.50],
    sell_price_modifier: [1.30, 1.60],
    demand_modifier: [0.80, 0.90],
    heat_modifier: [1.30, 1.60],
    cop_activity_modifier: [1.50, 2.00],
    duration_hours: [4, 12],
    is_public: true,
    discovery_chance: 1.0,
    weight: 8,
  },

  supply_drought: {
    type: 'supply_drought',
    severity: 'moderate',
    affected_drugs: null, // picked per-city from CITY_DRUG_MIX
    buy_price_modifier: [1.15, 1.40],
    sell_price_modifier: [1.20, 1.50],
    demand_modifier: [1.10, 1.20],
    heat_modifier: [1.00, 1.10],
    cop_activity_modifier: [1.00, 1.00],
    duration_hours: [6, 24],
    is_public: false,
    discovery_chance: 0.35,
    weight: 12,
  },

  border_crackdown: {
    type: 'border_crackdown',
    severity: 'major',
    affected_drugs: ['cocaine', 'marijuana', 'rohypnol'],
    buy_price_modifier: [1.25, 1.60],
    sell_price_modifier: [1.30, 1.70],
    demand_modifier: [0.90, 1.00],
    heat_modifier: [1.20, 1.40],
    cop_activity_modifier: [1.30, 1.50],
    duration_hours: [12, 48],
    is_public: true,
    discovery_chance: 1.0,
    weight: 5,
  },

  supplier_busted: {
    type: 'supplier_busted',
    severity: 'moderate',
    affected_drugs: null, // 1-2 drugs
    buy_price_modifier: [1.20, 1.45],
    sell_price_modifier: [1.15, 1.35],
    demand_modifier: [1.00, 1.10],
    heat_modifier: [1.10, 1.25],
    cop_activity_modifier: [1.20, 1.40],
    duration_hours: [6, 18],
    is_public: false,
    discovery_chance: 0.40,
    weight: 10,
  },

  // ── SUPPLY FLOODS (prices go DOWN, opportunity to buy cheap) ──

  shipment_landed: {
    type: 'shipment_landed',
    severity: 'moderate',
    affected_drugs: null,
    buy_price_modifier: [0.65, 0.85],
    sell_price_modifier: [0.70, 0.90],
    demand_modifier: [1.00, 1.10],
    heat_modifier: [0.90, 1.00],
    cop_activity_modifier: [1.00, 1.10],
    duration_hours: [4, 12],
    is_public: false,
    discovery_chance: 0.30,
    weight: 10,
  },

  market_flood: {
    type: 'market_flood',
    severity: 'major',
    affected_drugs: null,
    buy_price_modifier: [0.50, 0.70],
    sell_price_modifier: [0.55, 0.75],
    demand_modifier: [0.90, 1.00],
    heat_modifier: [0.80, 0.95],
    cop_activity_modifier: [0.90, 1.00],
    duration_hours: [6, 18],
    is_public: false,
    discovery_chance: 0.25,
    weight: 6,
  },

  // ── DEMAND SPIKES (sell prices go UP, good time to sell) ──

  rave_festival: {
    type: 'rave_festival',
    severity: 'moderate',
    affected_drugs: ['ecstasy', 'ghb', 'ketamine'],
    buy_price_modifier: [1.05, 1.15],
    sell_price_modifier: [1.30, 1.80],
    demand_modifier: [1.50, 2.00],
    heat_modifier: [0.80, 0.90], // cops busy with crowd control
    cop_activity_modifier: [0.70, 0.85],
    duration_hours: [6, 12],
    is_public: true,
    discovery_chance: 1.0,
    weight: 10,
  },

  gang_war: {
    type: 'gang_war',
    severity: 'major',
    affected_drugs: ['cocaine', 'marijuana'],
    buy_price_modifier: [1.10, 1.30],
    sell_price_modifier: [1.20, 1.40],
    demand_modifier: [0.70, 0.85],
    heat_modifier: [1.40, 1.80],
    cop_activity_modifier: [1.50, 2.00],
    duration_hours: [12, 48],
    is_public: true,
    discovery_chance: 1.0,
    weight: 6,
  },

  club_opening: {
    type: 'club_opening',
    severity: 'minor',
    affected_drugs: ['ecstasy', 'cocaine', 'ghb', 'ketamine'],
    buy_price_modifier: [1.00, 1.05],
    sell_price_modifier: [1.15, 1.35],
    demand_modifier: [1.20, 1.40],
    heat_modifier: [0.90, 1.00],
    cop_activity_modifier: [0.90, 1.00],
    duration_hours: [4, 8],
    is_public: true,
    discovery_chance: 1.0,
    weight: 12,
  },

  summer_heat_wave: {
    type: 'summer_heat_wave',
    severity: 'minor',
    affected_drugs: ['ghb', 'ecstasy', 'marijuana'],
    buy_price_modifier: [1.00, 1.05],
    sell_price_modifier: [1.10, 1.25],
    demand_modifier: [1.15, 1.30],
    heat_modifier: [0.90, 1.00],
    cop_activity_modifier: [0.85, 0.95],
    duration_hours: [12, 36],
    is_public: true,
    discovery_chance: 1.0,
    weight: 8,
  },

  // ── DEMAND CRASHES (sell prices DROP, bad time to sell) ──

  overdose_scare: {
    type: 'overdose_scare',
    severity: 'moderate',
    affected_drugs: null, // 1-2 drugs
    buy_price_modifier: [0.85, 0.95],
    sell_price_modifier: [0.60, 0.80],
    demand_modifier: [0.50, 0.70],
    heat_modifier: [1.20, 1.40],
    cop_activity_modifier: [1.30, 1.60],
    duration_hours: [6, 24],
    is_public: true,
    discovery_chance: 1.0,
    weight: 8,
  },

  snitch_wave: {
    type: 'snitch_wave',
    severity: 'moderate',
    affected_drugs: null,
    buy_price_modifier: [1.10, 1.20],
    sell_price_modifier: [0.80, 0.90],
    demand_modifier: [0.70, 0.85],
    heat_modifier: [1.30, 1.60],
    cop_activity_modifier: [1.40, 1.70],
    duration_hours: [6, 18],
    is_public: false,
    discovery_chance: 0.45,
    weight: 7,
  },

  // ── HEAT EVENTS (heat changes, may or may not affect prices) ──

  cop_shift_change: {
    type: 'cop_shift_change',
    severity: 'minor',
    affected_drugs: null,
    buy_price_modifier: [1.00, 1.00],
    sell_price_modifier: [1.00, 1.00],
    demand_modifier: [1.00, 1.00],
    heat_modifier: [0.50, 0.70], // way less heat
    cop_activity_modifier: [0.40, 0.60],
    duration_hours: [2, 4],
    is_public: false,
    discovery_chance: 0.20,
    weight: 10,
  },

  federal_sweep: {
    type: 'federal_sweep',
    severity: 'crisis',
    affected_drugs: null,
    buy_price_modifier: [1.30, 1.60],
    sell_price_modifier: [1.40, 1.80],
    demand_modifier: [0.50, 0.70],
    heat_modifier: [2.00, 3.00],
    cop_activity_modifier: [2.00, 3.00],
    duration_hours: [6, 24],
    is_public: true,
    discovery_chance: 1.0,
    weight: 3,
  },

  corruption_scandal: {
    type: 'corruption_scandal',
    severity: 'moderate',
    affected_drugs: null,
    buy_price_modifier: [0.90, 1.00],
    sell_price_modifier: [1.05, 1.15],
    demand_modifier: [1.05, 1.10],
    heat_modifier: [0.60, 0.80], // cops busy covering their own asses
    cop_activity_modifier: [0.50, 0.70],
    duration_hours: [12, 36],
    is_public: true,
    discovery_chance: 1.0,
    weight: 5,
  },
};

// ════════════════════════════════════════════════════════════
// CITY-SPECIFIC EVENT WEIGHTS — some events are more likely in certain cities
// ════════════════════════════════════════════════════════════

export const CITY_EVENT_WEIGHTS: Record<string, Record<string, number>> = {
  miami:       { shipment_landed: 2.0, border_crackdown: 1.5, club_opening: 1.5, rave_festival: 1.3 },
  new_york:    { gang_war: 1.5, federal_sweep: 1.5, club_opening: 1.5, snitch_wave: 1.3 },
  los_angeles: { rave_festival: 2.0, gang_war: 1.5, summer_heat_wave: 1.5, corruption_scandal: 1.3 },
  chicago:     { gang_war: 2.0, supply_drought: 1.5, snitch_wave: 1.3, federal_sweep: 1.3 },
  houston:     { border_crackdown: 2.0, shipment_landed: 1.5, supply_drought: 1.3 },
  detroit:     { supply_drought: 2.0, gang_war: 1.5, overdose_scare: 1.5, corruption_scandal: 1.3 },
  amsterdam:   { rave_festival: 2.0, club_opening: 2.0, shipment_landed: 1.5, corruption_scandal: 1.5 },
  medellin:    { shipment_landed: 2.0, gang_war: 1.5, corruption_scandal: 2.0, supplier_busted: 0.5 },
  tijuana:     { border_crackdown: 2.0, gang_war: 1.5, shipment_landed: 1.5, corruption_scandal: 1.5 },
};

// ════════════════════════════════════════════════════════════
// TIMING & LIMITS
// ════════════════════════════════════════════════════════════

export const CITY_EVENTS_CONFIG = {
  /** How often to check for new event generation (in lifecycle ticks) */
  generation_interval: 60,         // Every ~30 min

  /** Max concurrent active events per city */
  max_events_per_city: 2,

  /** Base chance of generating a new event per city per check */
  base_generation_chance: 0.25,    // 25% per city per 30 min

  /** Minimum gap between events in same city (hours) */
  min_gap_hours: 2,

  /** LLM prompt config */
  llm_max_tokens: 150,
  llm_temperature: 0.90,

  /** How often ear-tick checks for event discovery (uses ear_tick_interval) */
  ear_discovery_interval: 6,       // Same as ear tick — every ~3 min
};

// ════════════════════════════════════════════════════════════
// LLM PROMPT TEMPLATES — for generating 90s-flavored event text
// ════════════════════════════════════════════════════════════

export const EVENT_LLM_PROMPTS: Record<string, string> = {
  dea_raid:
    'DEA agents kicked in doors across {city}. Major busts, product seized, streets are hot.',
  supply_drought:
    '{drug} dried up in {city}. Nobody can get any. Prices through the roof.',
  border_crackdown:
    'Feds tightened the border. Import product stuck at the line. {city} feeling the squeeze.',
  supplier_busted:
    'Major {drug} supplier in {city} got pinched. Supply chain disrupted.',
  shipment_landed:
    'Fresh {drug} just hit {city}. Bulk at basement prices. Everyone trying to re-up.',
  market_flood:
    '{city} is swimming in {drug}. Too much product, prices dropping fast.',
  rave_festival:
    'Massive rave going down in {city}. Thousands of kids. Party drugs moving fast.',
  gang_war:
    'Two crews beefing hard in {city}. Bodies dropping. Streets are dangerous.',
  club_opening:
    'New club just opened in {city}. Grand opening weekend. VIP crowd spending big.',
  summer_heat_wave:
    'Heat wave in {city}. Everyone outside, parties everywhere. Demand is up.',
  overdose_scare:
    'Bad batch of {drug} in {city}. People dropping. Buyers scared, nobody touching it.',
  snitch_wave:
    'Snitches everywhere in {city}. Feds flipping people left and right. Trust nobody.',
  cop_shift_change:
    'Police shift change in {city}. New cops don\'t know the corners yet. Window is open.',
  federal_sweep:
    'FBI/DEA joint task force in {city}. Major operation. Stay off the streets.',
  corruption_scandal:
    'Dirty cops exposed in {city}. Internal affairs all over it. Cops too busy to patrol.',
};

// ════════════════════════════════════════════════════════════
// FALLBACK TITLES — used when LLM is unavailable
// ════════════════════════════════════════════════════════════

export const FALLBACK_TITLES: Record<string, string[]> = {
  dea_raid: [
    'Feds Kick Doors In {city}',
    'DEA Raid Rocks {city} Streets',
    'Task Force Hits {city} Hard',
  ],
  supply_drought: [
    '{drug} Drought Hits {city}',
    'Streets Run Dry — {drug} Scarce in {city}',
    'Nobody Got {drug} in {city}',
  ],
  border_crackdown: [
    'Border Locked Down — {city} Feels It',
    'Customs Crackdown Chokes {city} Supply',
    'Nothing Getting Through to {city}',
  ],
  supplier_busted: [
    'Major Connect Goes Down in {city}',
    '{drug} Supplier Pinched in {city}',
    'Big Fish Caught in {city}',
  ],
  shipment_landed: [
    'Fresh Product Hits {city}',
    'Boat Just Came In — {city} Stocked',
    '{drug} Flooding {city} Streets',
  ],
  market_flood: [
    '{city} Swimming in {drug}',
    'Too Much Product in {city}',
    '{drug} Prices Crash in {city}',
  ],
  rave_festival: [
    'Massive Rave in {city} This Weekend',
    'Underground Party Scene Explodes in {city}',
    '10,000 Kids at {city} Warehouse Party',
  ],
  gang_war: [
    'War On the Streets of {city}',
    'Two Crews Beefing in {city}',
    'Bodies Dropping in {city}',
  ],
  club_opening: [
    'New Club Opens in {city}',
    'Grand Opening Weekend in {city}',
    'VIP Crowd Hits New {city} Spot',
  ],
  summer_heat_wave: [
    'Heat Wave Hits {city}',
    '{city} Burning Up — Parties Everywhere',
    'Summer Nights in {city}',
  ],
  overdose_scare: [
    'Bad Batch Alert in {city}',
    'OD Scare Rocks {city}',
    '{drug} Killing People in {city}',
  ],
  snitch_wave: [
    'Snitches Running Wild in {city}',
    'Feds Flipping Everybody in {city}',
    'Trust Nobody in {city} Right Now',
  ],
  cop_shift_change: [
    'Cops Off Their Game in {city}',
    'Shift Change Opens Window in {city}',
    'New Beat Cops Don\'t Know {city} Yet',
  ],
  federal_sweep: [
    'FEDS EVERYWHERE in {city}',
    'Joint Task Force Hits {city}',
    'Operation Clean Sweep — {city}',
  ],
  corruption_scandal: [
    'Dirty Cops Exposed in {city}',
    'IA Investigation Rocks {city} PD',
    'Corruption Scandal in {city}',
  ],
};

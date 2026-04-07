/**
 * Frankfurt Integration Draft — NOT EXECUTABLE CODE.
 *
 * This file contains all the config values that need to be added to
 * existing files when Frankfurt is wired into the simulation. Each
 * section is labeled with the target file and the exact config object
 * to add the entry to.
 *
 * When ready to integrate:
 *   1. Add 'frankfurt' to the City type union
 *   2. Copy each section's values into the corresponding config file
 *   3. Add Frankfurt to ALL_NAMED_VENUES in venues.ts
 *   4. Add seedFrankfurt() call to the main seed pipeline
 *   5. Add heroin to DRUG_TYPES (see heroin-drug-draft.ts)
 *   6. Run fresh seed + test simulation
 */

// ════════════════════════════════════════════════════════════
// TARGET: config/world.ts — City type union
// ════════════════════════════════════════════════════════════

// Add 'frankfurt' to CITIES array:
// export const CITIES = ['amsterdam', 'medellin', 'tijuana', 'miami', 'houston',
//   'new_york', 'chicago', 'los_angeles', 'detroit', 'frankfurt'] as const;

// ════════════════════════════════════════════════════════════
// TARGET: config/cities.ts — CITY_CONFIG
// ════════════════════════════════════════════════════════════

export const FRANKFURT_CITY_CONFIG = {
  frankfurt: {
    label: 'Frankfurt',
    tier: 'source' as const,           // Source for heroin
    role: 'European heroin wholesale hub, financial center, low-risk transit point',
    timezone: 'Europe/Berlin',
    cost_of_living_weekly: [80, 130] as [number, number],
    heat_multiplier: 0.70,             // German harm reduction = less street heat
  },
};

// ════════════════════════════════════════════════════════════
// TARGET: config/cities.ts — TRAVEL_TIMES
// ════════════════════════════════════════════════════════════

// Format: 'city_a:city_b': hours (driving where possible, flight otherwise)
export const FRANKFURT_TRAVEL_TIMES: Record<string, number> = {
  // Frankfurt ↔ Amsterdam (Schengen, short corridor)
  'frankfurt:amsterdam': 4,           // 4h drive (autobahn, no border)
  'amsterdam:frankfurt': 4,

  // Frankfurt ↔ US cities (transatlantic flights from Rhein-Main)
  'frankfurt:new_york': 9,            // Direct flight
  'new_york:frankfurt': 9,
  'frankfurt:miami': 11,              // Direct flight
  'miami:frankfurt': 11,
  'frankfurt:houston': 12,            // 1-stop typical
  'houston:frankfurt': 12,
  'frankfurt:chicago': 10,            // Direct flight
  'chicago:frankfurt': 10,
  'frankfurt:los_angeles': 12,        // Direct flight
  'los_angeles:frankfurt': 12,
  'frankfurt:detroit': 10,            // 1-stop typical
  'detroit:frankfurt': 10,

  // Frankfurt ↔ Source cities (Latin America — long haul)
  'frankfurt:medellin': 14,           // Multi-stop
  'medellin:frankfurt': 14,
  'frankfurt:tijuana': 15,            // Multi-stop
  'tijuana:frankfurt': 15,
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — DEMAND_POOLS (daily units)
// ════════════════════════════════════════════════════════════

export const FRANKFURT_DEMAND_POOLS = {
  frankfurt: {
    ecstasy: 3500,     // Strong (techno capital, Dorian Gray, Omen)
    cocaine: 2000,     // Moderate (Westend banker crowd, nightlife)
    marijuana: 1800,   // Moderate (relaxed policy, hash culture)
    ghb: 800,          // Club scene
    ketamine: 600,     // Club scene
    benzos: 400,       // Lower — German prescription culture is tight
    steroids: 600,     // Gym culture
    rohypnol: 400,     // Lower
    heroin: 6000,      // HIGH — Frankfurt is the European heroin capital
  },
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — CITY_SELL_PRICES (per unit ranges)
// ════════════════════════════════════════════════════════════

export const FRANKFURT_CITY_SELL_PRICES = {
  frankfurt: {
    ecstasy: [18, 32] as [number, number],     // European premium
    cocaine: [70, 130] as [number, number],     // Premium — banker market
    marijuana: [120, 200] as [number, number],  // European pricing
    ghb: [8, 18] as [number, number],
    ketamine: [18, 40] as [number, number],
    benzos: [8, 18] as [number, number],
    steroids: [40, 85] as [number, number],
    rohypnol: [5, 12] as [number, number],
    heroin: [15, 40] as [number, number],       // Per bag (0.1g) — street level
  },
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — CITY_DRUG_MIX (supply proportions, sum to ~1.0)
// ════════════════════════════════════════════════════════════

export const FRANKFURT_CITY_DRUG_MIX = {
  frankfurt: {
    heroin: 0.35,      // Dominant — this is the heroin capital
    ecstasy: 0.22,     // Strong secondary (techno scene)
    cocaine: 0.15,     // Westend/nightlife
    marijuana: 0.14,   // Steady
    ghb: 0.04,
    ketamine: 0.03,
    benzos: 0.03,
    steroids: 0.02,
    rohypnol: 0.02,
  },
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — CITY_BUY_COEFFICIENT (wholesale multipliers)
// ════════════════════════════════════════════════════════════

export const FRANKFURT_CITY_BUY_COEFFICIENT = {
  frankfurt: {
    heroin: 0.35,       // SOURCE CITY PRICE — cheapest in Western Europe
    ecstasy: 0.75,      // Discount via Amsterdam pipeline proximity
    cocaine: 0.95,      // Near base — not a cocaine source
    marijuana: 0.70,    // Discount — Moroccan hash via Turkish networks
    ghb: 0.90,
    ketamine: 0.90,
    benzos: 1.10,       // Premium — German prescriptions are tight
    steroids: 0.85,
    rohypnol: 0.95,
  },
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — SOURCE_CITY_HEAT_MULT
// ════════════════════════════════════════════════════════════

// Selling non-heroin drugs in Frankfurt = extra heat (you're drawing
// attention in a city where the cops focus on trafficking)
export const FRANKFURT_SOURCE_CITY_HEAT_MULT = {
  frankfurt: {
    cocaine: 1.5,      // Not the local specialty — draws attention
    ecstasy: 1.2,      // Somewhat expected (techno scene) but still noticed
    // heroin: 1.0,    // Default — this is the local trade
  },
};

// ════════════════════════════════════════════════════════════
// TARGET: config/drugs.ts — Add heroin to all OTHER cities' demand/pricing
// ════════════════════════════════════════════════════════════

// When heroin is added as a drug, every existing city needs a heroin entry.
// See heroin-drug-draft.ts for the full heroin drug definition.
// Below are the heroin demand pools for existing cities:
export const HEROIN_DEMAND_ALL_CITIES = {
  // East Coast — Colombian powder heroin dominant
  new_york:    { heroin: 12000 },  // Largest US heroin market
  miami:       { heroin: 6000 },   // Cocaine entry, secondary heroin
  chicago:     { heroin: 8000 },   // Crossover market (both variants)
  detroit:     { heroin: 5000 },   // Endpoint, high demand

  // West Coast — Mexican black tar dominant
  los_angeles: { heroin: 9000 },   // Largest West Coast market
  houston:     { heroin: 6000 },   // Border proximity, distribution hub

  // Source cities
  amsterdam:   { heroin: 3500 },   // Downstream from Frankfurt, secondary market
  medellin:    { heroin: 200 },    // Minimal — cocaine country
  tijuana:     { heroin: 500 },    // Some local use, mainly transit

  // Frankfurt already defined above
};

// ════════════════════════════════════════════════════════════
// TARGET: config/law.ts — COP_ATTITUDES
// ════════════════════════════════════════════════════════════

export const FRANKFURT_COP_ATTITUDES = {
  frankfurt: {
    by_the_book: 55,     // German polizei: rule-bound, procedural
    ambitious: 25,       // BKA career officers chasing big busts
    corrupt: 10,         // Low — German oversight is strict, but Bahnhofsviertel grinds people
    sympathetic: 10,     // Harm reduction culture, some officers genuinely care
  },
};

// ════════════════════════════════════════════════════════════
// TARGET: config/economy.ts — LIFESTYLE weekly_cost (add to each tier)
// ════════════════════════════════════════════════════════════

export const FRANKFURT_LIFESTYLE_COSTS = {
  homeless:  0,
  crash_pad: 45,
  studio:    140,
  apartment: 280,
  condo:     500,
  penthouse: 900,
};

// ════════════════════════════════════════════════════════════
// TARGET: config/economy.ts — LIVING_EXPENSES
// ════════════════════════════════════════════════════════════

export const FRANKFURT_LIVING_EXPENSES = 85;  // Weekly food/transport — Western European

// ════════════════════════════════════════════════════════════
// TARGET: config/economy.ts — HOTEL_RATES
// ════════════════════════════════════════════════════════════

export const FRANKFURT_HOTEL_RATE = 55;  // Nightly — business city, moderate

// ════════════════════════════════════════════════════════════
// TARGET: config/economy.ts — ECONOMIC_GOVERNOR.source_production
// ════════════════════════════════════════════════════════════

// Daily supply injection — NPC-driven supply that keeps the market stocked
export const FRANKFURT_SUPPLY_INJECTION = {
  frankfurt: {
    heroin: 4800,       // Primary product — Balkan Route inflow
    ecstasy: 2800,      // Arrives from Amsterdam
    cocaine: 1600,      // Available but not dominant
    marijuana: 1440,    // Moroccan hash, local
  },
};

// ════════════════════════════════════════════════════════════
// TARGET: config/economy.ts — CONNECTION_TRIBUTE.city_multiplier
// ════════════════════════════════════════════════════════════

export const FRANKFURT_TRIBUTE_MULTIPLIER = 1.2;  // Between average and Amsterdam

// ════════════════════════════════════════════════════════════
// TARGET: config/agents.ts — CITY_POPULATIONS
// ════════════════════════════════════════════════════════════

export const FRANKFURT_CITY_POPULATIONS = {
  frankfurt: {
    supply_chain: 26,
    law_enforcement: 18,
    venue_nightlife: 22,
    ai_dealers: 24,
    social_support: 14,
    prison: 20,
    total: 124,
  },
};

// ════════════════════════════════════════════════════════════
// TARGET: config/agents.ts — source_agents (L1/L2/L3)
// ════════════════════════════════════════════════════════════

export const FRANKFURT_SOURCE_AGENTS = {
  frankfurt: [
    {
      name: 'Kemal',
      level: 1 as const,
      drug_focus: 'heroin',
      cash: 25000,
      personality: 'Young Turkish-German street supplier. Moves bags in the Bahnhofsviertel. Cautious, fast, knows the police schedules. Entry point to the wholesale network.',
    },
    {
      name: 'Osman',
      level: 2 as const,
      drug_focus: 'heroin',
      cash: 100000,
      personality: 'Mid-level Turkish wholesaler. Supplies established dealers across Hesse. Connected to the Balkan Route importers. Serious, no-nonsense, demands respect and reliability.',
    },
    {
      name: 'Mehmet Bey',
      level: 3 as const,
      drug_focus: 'heroin',
      cash: 750000,
      personality: 'Senior figure in Frankfurt\'s Turkish heroin trade. Two generations on the Balkan Route. Direct Istanbul connections. Operates from a kebab restaurant that serves as his office. Patriarch. You don\'t meet him — he meets you.',
    },
  ],
};

// ════════════════════════════════════════════════════════════
// TARGET: config/agents.ts — NPC NAME POOLS
// ════════════════════════════════════════════════════════════

export const FRANKFURT_NAME_POOLS = {
  // First/last names for random generation (seed-venues.ts uses these)
  first_names: [
    'Mehmet', 'Kemal', 'Osman', 'Fatih', 'Erkan', 'Hüseyin', 'Ali',     // Turkish
    'Dragan', 'Zoran', 'Arben', 'Miroslav', 'Bogdan',                     // Balkan
    'Klaus', 'Jürgen', 'Dieter', 'Thomas', 'Hans', 'Werner', 'Bernd',     // German
    'Mamadou', 'Said', 'Nkem', 'Pervez', 'Aleksei',                       // International
    'Nico', 'Torsten', 'Markus', 'Stefan', 'Axel',                        // German modern
  ],
  last_names: [
    'Yilmaz', 'Karagöz', 'Demir', 'Çelik', 'Güneş', 'Arslan', 'Polat',  // Turkish
    'Petrović', 'Nikolić', 'Hoxha', 'Ivanov', 'Tomić',                    // Balkan
    'Müller', 'Schmidt', 'Schneider', 'Fischer', 'Weber', 'Hoffmann',     // German
    'Braun', 'Richter', 'Schäfer', 'Bauer', 'Fuchs', 'Engel',            // German
    'Wolff', 'Neumann', 'Krug', 'Brandt', 'Hartmann',                     // German
  ],

  // Per-role name pools (characters.ts uses these)
  police_chiefs: 'Polizeipräsident Gerhard Müller',
  lead_detectives: ['Kriminalhauptkommissar Werner Hoffmann', 'Kriminaloberkommissarin Claudia Engel'],
  detective_names: ['Det. Braun', 'Det. Hoffmann', 'Det. Richter', 'Det. Weber', 'Det. Keller', 'Det. Lange'],
  beat_cop_names: ['Ofc. Schmidt', 'Ofc. Bauer', 'Ofc. Schneider', 'Ofc. Meyer', 'Ofc. Fischer', 'Ofc. König', 'Ofc. Hirsch', 'Ofc. Lange', 'Ofc. Pfeiffer', 'Ofc. Roth'],
  undercover_names: ['Agent Markus Richter'],
  snitch_names: ['Hauptbahnhof Hannah', 'Ratte Rainer', 'Stille Stefan'],

  lawyer_names: ['Rechtsanwalt Thomas Berger', 'Rechtsanwältin Dr. Petra Richter', 'Rechtsanwalt Klaus-Dieter Hoffmann', 'Prof. Dr. Hans-Joachim Steinberg'],
  girlfriend_names: ['Katja Lehmann', 'Elif Yıldırım', 'Charlotte von Hessen', 'Maren Engel', 'Ingrid Schäfer', 'Oksana Kovalchuk', 'Tanja Krüger', 'Sabine Wolff', 'Fatima El-Amin'],
  hitman_names: ['Miroslav Janković', 'Torsten Engel'],

  mob_boss_names: 'Mehmet "Bosporus" Yilmaz',
  mob_lieutenant_names: ['Osman Karagöz', 'Dragan Petrović', 'Arben Hoxha'],
  venue_manager_names: ['Andreas Beck', 'Monika Stein', 'Stefan Riedel', 'Claudia Wendt'],
  promoter_names: ['DJ Sven', 'Techno Tom', 'Rave Rainer', 'Club König Klaus', 'Digital Dave', 'Synth Sascha'],
  bartender_names: ['Felix', 'Petra', 'Ralf', 'Birgit', 'Jürgen', 'Katrin', 'Dirk', 'Heike'],

  kingpin_names: 'Mehmet "Bosporus" Yilmaz',
  established_dealer_names: ['Hassan "Taunusstraße" El-Amin', 'Fatih Çelik', 'Westend Walid'],
  mid_level_dealer_names: ['Mamadou Diallo', 'Nico "Kaiserstraße" Weber', 'Moroccan Mustafa', 'Bahnhof Bert'],
  street_dealer_names: ['Aleksei Volkov', 'Ismail Güneş', 'Somali Said', 'Taunusstraße Toni', 'Gallus Gerd', 'Nordend Niko', 'Bornheim Boris'],

  prison_boss_names: 'Murat "Der Pate" Aydın',
  prison_character_names: [
    'Albanian Agim', 'Bekir "B-Block" Çetin', 'Ronnie Roth', 'Dimitri Kazakov',
    'Stille Stefan', 'Günther "Gülle" Brandt', 'Yusuf Kara', 'Polish Pawel',
    'Axel Eisenberg', 'Enver Hoxha Jr.', 'Ratte Rainer', 'Mohammed Al-Rashid',
    'Dietmar Fuchs', 'Kosovar Kastriot', 'Nigerian Nkem', 'Sachsenhausen Sascha',
    'Gallus Georg', 'Griesheim Gregor',
  ],
  corrupt_guard_names: ['Justizvollzugsbeamter Heinz Krug', 'Justizvollzugsbeamtin Silke Braun'],
};

// ════════════════════════════════════════════════════════════
// TARGET: config/venues.ts — ALL_NAMED_VENUES
// ════════════════════════════════════════════════════════════

// Add: frankfurt: FRANKFURT_VENUES (import from frankfurt-venues.ts)
// See frankfurt-venues.ts for the full venue definitions.

// ════════════════════════════════════════════════════════════
// TARGET: config/venues.ts — ORGANIZATIONS (Frankfurt org)
// ════════════════════════════════════════════════════════════

export const FRANKFURT_ORGANIZATION = {
  short_name: 'turk_syndicate',
  name: 'Turkish Syndicate',
  city: 'frankfurt',
  org_type: 'syndicate' as const,
  drug_focus: ['heroin', 'marijuana'],
  hierarchy_style: 'vertical' as const,   // Patriarchal family structure
  territory: ['frankfurt'],
  rival_orgs: [],                          // No direct rival in Frankfurt — they control it
  tribute_rate: 0.12,
  heat_tolerance: 40,
  description: 'Turkish trafficking organization controlling the Frankfurt heroin wholesale market. Two generations on the Balkan Route. Family-run operation with direct Istanbul connections. Controls the Bahnhofsviertel through a network of wholesalers, street dealers, and legitimate businesses.',
};

// ════════════════════════════════════════════════════════════
// TARGET: config/travel.ts — SHIPPING config for Frankfurt
// ════════════════════════════════════════════════════════════

export const FRANKFURT_SHIPPING = {
  // Frankfurt has excellent shipping infrastructure (Rhein-Main cargo hub)
  // Lower interception rates than Amsterdam for international packages
  standard_post: { max_weight_lbs: 10, days_min: 4, days_max: 6, cost_min: 35, cost_max: 90 },
  express_post:  { max_weight_lbs: 5,  days_min: 1, days_max: 2, cost_min: 110, cost_max: 220 },
  private_courier: { cost_pct: 0.125 },  // 12.5% of shipment value
  freight:       { max_weight_lbs: 50, days_min: 4, days_max: 8, cost_min: 200, cost_max: 600 },
};

// ════════════════════════════════════════════════════════════
// INTEGRATION CHECKLIST
// ════════════════════════════════════════════════════════════
//
// Files to modify (in order):
//
// 1. config/world.ts
//    - Add 'frankfurt' to CITIES array
//
// 2. config/cities.ts
//    - Add FRANKFURT_CITY_CONFIG to CITY_CONFIG
//    - Add FRANKFURT_TRAVEL_TIMES entries to TRAVEL_TIMES
//    - Add FRANKFURT_SHIPPING to SHIPPING config
//
// 3. config/drugs.ts
//    - Add 'heroin' to DRUG_TYPES array
//    - Add heroin drug definition (see heroin-drug-draft.ts)
//    - Add FRANKFURT_DEMAND_POOLS to DEMAND_POOLS
//    - Add heroin demand to all existing cities (HEROIN_DEMAND_ALL_CITIES)
//    - Add FRANKFURT_CITY_SELL_PRICES to CITY_SELL_PRICES
//    - Add heroin sell prices to all existing cities
//    - Add FRANKFURT_CITY_DRUG_MIX to CITY_DRUG_MIX
//    - Add FRANKFURT_CITY_BUY_COEFFICIENT to CITY_BUY_COEFFICIENT
//    - Add FRANKFURT_SOURCE_CITY_HEAT_MULT to SOURCE_CITY_HEAT_MULT
//
// 4. config/law.ts
//    - Add FRANKFURT_COP_ATTITUDES to COP_ATTITUDES
//    - Add heroin mandatory minimum sentences
//
// 5. config/economy.ts
//    - Add frankfurt to each LIFESTYLE tier's weekly_cost
//    - Add FRANKFURT_LIVING_EXPENSES to LIVING_EXPENSES
//    - Add FRANKFURT_HOTEL_RATE to HOTEL_RATES
//    - Add FRANKFURT_SUPPLY_INJECTION to ECONOMIC_GOVERNOR.source_production
//    - Add FRANKFURT_TRIBUTE_MULTIPLIER to CONNECTION_TRIBUTE.city_multiplier
//
// 6. config/agents.ts
//    - Add FRANKFURT_CITY_POPULATIONS to CITY_POPULATIONS
//    - Add FRANKFURT_SOURCE_AGENTS to source_agents
//    - Add all FRANKFURT_NAME_POOLS entries to their respective pools
//
// 7. config/venues.ts
//    - Import FRANKFURT_VENUES from frankfurt-venues.ts
//    - Add to ALL_NAMED_VENUES: frankfurt: FRANKFURT_VENUES
//    - Add FRANKFURT_ORGANIZATION to ORGANIZATIONS array
//
// 8. db/seed.ts
//    - Import and call seedFrankfurt() after main seed
//
// 9. db/schema.sql
//    - Verify city CHECK constraints include 'frankfurt'
//    - Verify drug_type CHECK constraints include 'heroin'
//
// 10. sim/narrative-prompt.ts
//     - Add Frankfurt context to LLM prompts (Bahnhofsviertel, German law, etc.)
//

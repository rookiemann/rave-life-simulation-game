/**
 * Girlfriend system configuration — archetypes, attributes, benefits.
 *
 * Girlfriends are full agents rows (agent_type='girlfriend') with
 * mechanical benefits and a scarce pool (~10/city, ~90 total).
 */

import type { City } from './cities.js';

// ════════════════════════════════════════════════════════════
// TYPES
// ════════════════════════════════════════════════════════════

export type GirlfriendArchetype =
  | 'stripper' | 'socialite' | 'biz_daughter' | 'overseas' | 'scene_girl' | 'survivor'
  | 'party_girl' | 'waitress' | 'bartender' | 'club_promoter' | 'model' | 'boutique_owner' | 'heiress'
  | 'cops_daughter' | 'chiefs_daughter' | 'cartel_daughter' | 'narco_princess'
  | 'kingpin_daughter' | 'chemist_daughter' | 'vet_daughter' | 'doctor_daughter' | 'lawyer_daughter';

export interface GirlfriendAttributes {
  archetype: GirlfriendArchetype;
  looks: number;              // 40-95, affects social_rep gain
  style: number;              // 30-90, affects high-society access
  discretion: number;         // 20-90, low = heat risk, high = safe
  loyalty_base: number;       // 30-85, starting loyalty
  maintenance_cost: number;   // $200-$2000/week
  addiction_risk: number;     // 0-80, chance of developing addiction
  jealousy: number;           // 20-90, affects multi-GF penalty
  connections: string[];      // list of connection types she brings
  skills: string[];           // what she's good at
  city: City;
  available: boolean;         // false when dating a player
}

export interface GirlfriendBenefits {
  intel_discovery_bonus: number;     // % boost to intel discovery
  heat_reduction: number;            // flat heat reduction per tick
  launder_rate_bonus: number;        // % improvement to launder rate
  venue_discount: number;            // % discount on venue purchases
  spot_discovery_bonus: number;      // % boost to spot discovery chance
  social_rep_gain: number;           // flat social rep gain per tick
  heat_warning_ticks: number;        // early warning ticks for heat events
  connection_access_tier: number;    // highest connection tier she grants access to
}

// ════════════════════════════════════════════════════════════
// ARCHETYPE CONFIGURATIONS
// ════════════════════════════════════════════════════════════

export interface ArchetypeConfig {
  count_per_city: number;
  looks_range: [number, number];
  style_range: [number, number];
  discretion_range: [number, number];
  loyalty_base_range: [number, number];
  maintenance_range: [number, number];
  addiction_risk_range: [number, number];
  jealousy_range: [number, number];
  connections: string[];
  skills: string[];
  benefits: GirlfriendBenefits;
}

export const GIRLFRIEND_CONFIG: Record<GirlfriendArchetype, ArchetypeConfig> = {
  stripper: {
    count_per_city: 2,
    looks_range: [70, 95],
    style_range: [40, 70],
    discretion_range: [20, 50],
    loyalty_base_range: [35, 60],
    maintenance_range: [500, 1200],
    addiction_risk_range: [30, 70],
    jealousy_range: [60, 90],
    connections: ['club_owner', 'bouncer', 'vip_client'],
    skills: ['intel', 'manipulation', 'seduction'],
    benefits: {
      intel_discovery_bonus: 0.20,
      heat_reduction: 0.10,       // cops distracted
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0.10,
      social_rep_gain: 0,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },

  socialite: {
    count_per_city: 2,
    looks_range: [60, 85],
    style_range: [75, 90],
    discretion_range: [40, 70],
    loyalty_base_range: [35, 55],
    maintenance_range: [1000, 2000],
    addiction_risk_range: [10, 40],
    jealousy_range: [50, 80],
    connections: ['high_society', 'banker', 'politician'],
    skills: ['laundering', 'social_access', 'networking'],
    benefits: {
      intel_discovery_bonus: 0,
      heat_reduction: 0,
      launder_rate_bonus: 0.15,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 2.0,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },

  biz_daughter: {
    count_per_city: 2,
    looks_range: [50, 80],
    style_range: [55, 80],
    discretion_range: [45, 75],
    loyalty_base_range: [40, 65],
    maintenance_range: [600, 1500],
    addiction_risk_range: [5, 30],
    jealousy_range: [40, 70],
    connections: ['business_owner', 'accountant', 'supplier'],
    skills: ['business_intel', 'venue_access', 'accounting'],
    benefits: {
      intel_discovery_bonus: 0.10,
      heat_reduction: 0,
      launder_rate_bonus: 0.05,
      venue_discount: 0.20,
      spot_discovery_bonus: 0,
      social_rep_gain: 1.0,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },

  overseas: {
    count_per_city: 1,
    looks_range: [55, 85],
    style_range: [50, 75],
    discretion_range: [50, 80],
    loyalty_base_range: [30, 50],
    maintenance_range: [800, 1800],
    addiction_risk_range: [5, 25],
    jealousy_range: [60, 85],
    connections: ['source_supplier', 'cartel_associate', 'diplomat'],
    skills: ['source_access', 'import_connections', 'language'],
    benefits: {
      intel_discovery_bonus: 0,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 0,
      heat_warning_ticks: 0,
      connection_access_tier: 4, // direct tier 4-5 access
    },
  },

  scene_girl: {
    count_per_city: 2,
    looks_range: [65, 90],
    style_range: [60, 85],
    discretion_range: [25, 55],
    loyalty_base_range: [30, 50],
    maintenance_range: [400, 1000],
    addiction_risk_range: [40, 80],
    jealousy_range: [30, 60],
    connections: ['dj', 'promoter', 'rave_organizer'],
    skills: ['rave_intel', 'customer_connections', 'party_access'],
    benefits: {
      intel_discovery_bonus: 0.30,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0.20,
      social_rep_gain: 0.5,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },

  survivor: {
    count_per_city: 1,
    looks_range: [45, 70],
    style_range: [30, 55],
    discretion_range: [65, 90],
    loyalty_base_range: [65, 85],
    maintenance_range: [200, 600],
    addiction_risk_range: [0, 15],
    jealousy_range: [20, 45],
    connections: ['street_contact', 'safe_house'],
    skills: ['game_sense', 'loyalty', 'survival'],
    benefits: {
      intel_discovery_bonus: 0.05,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 0,
      heat_warning_ticks: 1, // early heat warning
      connection_access_tier: 0,
    },
  },

  party_girl: {
    count_per_city: 3,
    looks_range: [35, 70],
    style_range: [30, 60],
    discretion_range: [15, 40],
    loyalty_base_range: [30, 55],
    maintenance_range: [200, 400],
    addiction_risk_range: [25, 55],
    jealousy_range: [30, 60],
    connections: ['club_regular', 'dj', 'promoter'],
    skills: ['party_access', 'intel'],
    benefits: {
      intel_discovery_bonus: 0.10,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0.10,
      social_rep_gain: 0.3,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },
  waitress: {
    count_per_city: 1,
    looks_range: [30, 60],
    style_range: [20, 45],
    discretion_range: [35, 60],
    loyalty_base_range: [40, 70],
    maintenance_range: [150, 300],
    addiction_risk_range: [10, 35],
    jealousy_range: [25, 50],
    connections: ['regular_customers', 'neighborhood'],
    skills: ['loyalty', 'observation'],
    benefits: {
      intel_discovery_bonus: 0.05,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0.05,
      spot_discovery_bonus: 0,
      social_rep_gain: 0,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },
  bartender: {
    count_per_city: 2,
    looks_range: [45, 75],
    style_range: [40, 65],
    discretion_range: [30, 55],
    loyalty_base_range: [35, 60],
    maintenance_range: [350, 600],
    addiction_risk_range: [20, 50],
    jealousy_range: [30, 60],
    connections: ['club_regular', 'bouncer', 'vip_client'],
    skills: ['intel', 'venue_access', 'manipulation'],
    benefits: {
      intel_discovery_bonus: 0.15,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0.05,
      social_rep_gain: 0.5,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },
  club_promoter: {
    count_per_city: 1,
    looks_range: [55, 80],
    style_range: [60, 85],
    discretion_range: [20, 40],
    loyalty_base_range: [25, 50],
    maintenance_range: [400, 700],
    addiction_risk_range: [30, 65],
    jealousy_range: [40, 70],
    connections: ['promoter', 'dj', 'vip_client', 'club_owner'],
    skills: ['social_access', 'networking', 'manipulation'],
    benefits: {
      intel_discovery_bonus: 0.15,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0.10,
      social_rep_gain: 1.5,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },
  model: {
    count_per_city: 1,
    looks_range: [75, 95],
    style_range: [70, 90],
    discretion_range: [35, 60],
    loyalty_base_range: [30, 55],
    maintenance_range: [800, 1500],
    addiction_risk_range: [25, 60],
    jealousy_range: [50, 80],
    connections: ['photographer', 'designer', 'high_society'],
    skills: ['social_access', 'laundering', 'networking'],
    benefits: {
      intel_discovery_bonus: 0,
      heat_reduction: 0,
      launder_rate_bonus: 0.10,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 2.0,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },
  boutique_owner: {
    count_per_city: 1,
    looks_range: [55, 80],
    style_range: [65, 85],
    discretion_range: [50, 75],
    loyalty_base_range: [40, 65],
    maintenance_range: [600, 1200],
    addiction_risk_range: [5, 25],
    jealousy_range: [35, 60],
    connections: ['business_owner', 'accountant', 'high_society'],
    skills: ['business_intel', 'laundering', 'accounting'],
    benefits: {
      intel_discovery_bonus: 0.05,
      heat_reduction: 0,
      launder_rate_bonus: 0.12,
      venue_discount: 0.10,
      spot_discovery_bonus: 0,
      social_rep_gain: 1.0,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },
  heiress: {
    count_per_city: 1,
    looks_range: [65, 90],
    style_range: [80, 95],
    discretion_range: [60, 85],
    loyalty_base_range: [35, 60],
    maintenance_range: [2000, 3500],
    addiction_risk_range: [5, 20],
    jealousy_range: [40, 70],
    connections: ['politician', 'banker', 'diplomat', 'high_society'],
    skills: ['social_access', 'laundering', 'networking', 'political_connections'],
    benefits: {
      intel_discovery_bonus: 0,
      heat_reduction: 0,
      launder_rate_bonus: 0.20,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 2.5,
      heat_warning_ticks: 0,
      connection_access_tier: 4,
    },
  },

  // ── Power-structure archetypes (expansion) ──────────────────

  cops_daughter: {
    count_per_city: 1,
    looks_range: [45, 75],
    style_range: [40, 65],
    discretion_range: [55, 85],
    loyalty_base_range: [40, 65],
    maintenance_range: [400, 800],
    addiction_risk_range: [5, 20],
    jealousy_range: [35, 60],
    connections: ['cop_insider', 'detective', 'dispatch'],
    skills: ['law_intel', 'heat_warning', 'police_procedure'],
    benefits: {
      intel_discovery_bonus: 0.15,
      heat_reduction: 0.15,       // father's conflicted presence cools things
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 0,
      heat_warning_ticks: 2,      // 2 ticks early warning — she hears it at dinner
      connection_access_tier: 0,
    },
  },

  chiefs_daughter: {
    count_per_city: 0, // only spawns in federal-presence cities via CITY_GIRLFRIEND_SPAWNS
    looks_range: [60, 85],
    style_range: [70, 90],
    discretion_range: [70, 90],
    loyalty_base_range: [30, 50],
    maintenance_range: [1200, 2000],
    addiction_risk_range: [0, 10],
    jealousy_range: [40, 65],
    connections: ['police_chief', 'federal_agent', 'prosecutor', 'judge'],
    skills: ['federal_intel', 'warrant_intel', 'political_connections', 'law_intel'],
    benefits: {
      intel_discovery_bonus: 0.25,  // hears cross-city federal intel
      heat_reduction: 0.10,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 1.0,
      heat_warning_ticks: 3,        // 3 ticks early — federal-level awareness
      connection_access_tier: 0,
    },
  },

  cartel_daughter: {
    count_per_city: 0, // only Medellin via CITY_GIRLFRIEND_SPAWNS
    looks_range: [70, 95],
    style_range: [75, 95],
    discretion_range: [60, 85],
    loyalty_base_range: [35, 55],
    maintenance_range: [1500, 2500],
    addiction_risk_range: [0, 10],
    jealousy_range: [65, 90],
    connections: ['cartel_boss', 'cartel_lieutenant', 'courier_network', 'lab_manager'],
    skills: ['source_access', 'cartel_intel', 'import_connections'],
    benefits: {
      intel_discovery_bonus: 0.10,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 1.5,
      heat_warning_ticks: 0,
      connection_access_tier: 5,  // direct tier 5 source access
    },
  },

  narco_princess: {
    count_per_city: 0, // only Tijuana via CITY_GIRLFRIEND_SPAWNS
    looks_range: [65, 90],
    style_range: [70, 90],
    discretion_range: [55, 80],
    loyalty_base_range: [30, 50],
    maintenance_range: [1400, 2200],
    addiction_risk_range: [0, 15],
    jealousy_range: [60, 85],
    connections: ['corridor_boss', 'tunnel_operator', 'customs_contact', 'cartel_associate'],
    skills: ['smuggling_routes', 'border_intel', 'source_access'],
    benefits: {
      intel_discovery_bonus: 0.10,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 1.0,
      heat_warning_ticks: 0,
      connection_access_tier: 4,
    },
  },

  kingpin_daughter: {
    count_per_city: 0, // only major US cities via CITY_GIRLFRIEND_SPAWNS
    looks_range: [60, 85],
    style_range: [65, 85],
    discretion_range: [50, 75],
    loyalty_base_range: [35, 55],
    maintenance_range: [1800, 3000],
    addiction_risk_range: [5, 20],
    jealousy_range: [55, 80],
    connections: ['crime_boss', 'underboss', 'org_soldier', 'fence'],
    skills: ['org_intel', 'territory_intel', 'intimidation'],
    benefits: {
      intel_discovery_bonus: 0.15,
      heat_reduction: 0,
      launder_rate_bonus: 0.10,
      venue_discount: 0.15,        // org-owned venues discounted
      spot_discovery_bonus: 0.10,
      social_rep_gain: 1.5,
      heat_warning_ticks: 0,
      connection_access_tier: 3,
    },
  },

  chemist_daughter: {
    count_per_city: 1,
    looks_range: [40, 70],
    style_range: [35, 60],
    discretion_range: [55, 80],
    loyalty_base_range: [45, 70],
    maintenance_range: [350, 700],
    addiction_risk_range: [5, 25],
    jealousy_range: [25, 50],
    connections: ['chemistry_professor', 'lab_supplier', 'pharma_contact'],
    skills: ['chemistry_knowledge', 'precursor_access', 'production_intel'],
    benefits: {
      intel_discovery_bonus: 0.05,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 0,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },

  vet_daughter: {
    count_per_city: 1,
    looks_range: [40, 65],
    style_range: [30, 55],
    discretion_range: [50, 75],
    loyalty_base_range: [50, 75],
    maintenance_range: [250, 500],
    addiction_risk_range: [5, 20],
    jealousy_range: [20, 45],
    connections: ['veterinarian', 'animal_clinic', 'pharma_rep'],
    skills: ['ketamine_access', 'medical_knowledge', 'production_intel'],
    benefits: {
      intel_discovery_bonus: 0.05,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 0,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },

  doctor_daughter: {
    count_per_city: 1,
    looks_range: [50, 80],
    style_range: [50, 75],
    discretion_range: [55, 80],
    loyalty_base_range: [40, 65],
    maintenance_range: [500, 900],
    addiction_risk_range: [5, 20],
    jealousy_range: [30, 55],
    connections: ['hospital_admin', 'corrupt_doctor', 'pharma_rep', 'medical_examiner'],
    skills: ['script_access', 'medical_intel', 'healing'],
    benefits: {
      intel_discovery_bonus: 0.05,
      heat_reduction: 0,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 0.5,
      heat_warning_ticks: 0,
      connection_access_tier: 0,
    },
  },

  lawyer_daughter: {
    count_per_city: 1,
    looks_range: [50, 80],
    style_range: [55, 80],
    discretion_range: [60, 85],
    loyalty_base_range: [35, 60],
    maintenance_range: [600, 1100],
    addiction_risk_range: [5, 15],
    jealousy_range: [35, 60],
    connections: ['defense_attorney', 'prosecutor_contact', 'judge_clerk', 'bail_bondsman'],
    skills: ['legal_intel', 'case_knowledge', 'bail_connections'],
    benefits: {
      intel_discovery_bonus: 0.10,
      heat_reduction: 0.05,
      launder_rate_bonus: 0,
      venue_discount: 0,
      spot_discovery_bonus: 0,
      social_rep_gain: 0.5,
      heat_warning_ticks: 1,
      connection_access_tier: 0,
    },
  },
};

// ════════════════════════════════════════════════════════════
// RELATIONSHIP CONFIG
// ════════════════════════════════════════════════════════════

export const GIRLFRIEND_RELATIONSHIP = {
  /** Minimum street rep to pursue any girlfriend */
  min_rep_to_pursue: 15,
  /** Cash gift required to start courting */
  courting_gift_min: 500,
  courting_gift_max: 5000,
  /** Loyalty gain from courting */
  courting_loyalty_gain: 15,
  /** Max concurrent girlfriends per player — 1 only, break up first to date someone new */
  max_concurrent: 1,
  /** Jealousy penalty per extra girlfriend (applied to all GFs) */
  multi_gf_jealousy_penalty: 1.5, // extra loyalty decay multiplier

  // ── Jealousy reduction mechanics ──
  /** Jealousy reduced by this amount per gift (diminishing: sqrt(amount/500)) */
  gift_jealousy_reduction_factor: 500,  // $500 gift = -1 jealousy, $2000 = -2, $5000 = -3.2
  /** Minimum jealousy (can't go below archetype floor) */
  jealousy_floor: 10,
  /** Exclusive attention: if player has only 1 GF, jealousy decays per tick */
  exclusive_jealousy_decay_per_tick: 0.02,  // ~0.5/day — slow but steady reward for monogamy
  /** Multi-dating INCREASES jealousy per tick (she knows) */
  multi_gf_jealousy_growth_per_tick: 0.05,  // ~1.2/day — jealousy climbs when she's not the only one

  /** Maintenance is deducted weekly from clean cash first, then dirty */
  maintenance_deduction_period: 'weekly' as const,
  /** Pool replenishment: if available < threshold, spawn new ones */
  min_available_per_city: 4,
  /** Breakup snitch risk: loyalty < threshold → chance to snitch */
  snitch_loyalty_threshold: 20,
  snitch_chance: 0.05,

  // ── Anti-cycling: slow benefits, fast consequences ──

  /** Loyalty threshold before passive benefits kick in (trust-building period) */
  benefit_loyalty_gate: 50,  // raised from 30 — requires ongoing engagement, not just acquisition

  /** Hours of cooldown after a breakup before player can date again */
  breakup_cooldown_hours: 72,

  /** Grudge duration in days after breakup (safe archetypes) */
  grudge_duration_days_safe: 7,
  /** Grudge duration in days after breakup (dangerous archetypes: cartel, cops, etc.) */
  grudge_duration_days_dangerous: 21,

  /** Per-tick grudge effects (applied per active ex-grudge during girlfriend tick) */
  grudge_effects: {
    /** Chance per tick of gossip event → reputation damage */
    gossip_chance: 0.008,
    /** Street rep lost per gossip event */
    gossip_rep_loss: 0.5,
    /** Chance per tick of snitch tip → heat */
    snitch_tip_chance: 0.004,
    /** Heat per snitch tip */
    snitch_tip_heat: 0.3,
    /** Chance per tick of warning your current GF → her loyalty drops */
    warn_new_gf_chance: 0.006,
    /** Loyalty lost by current GF per warning */
    warn_new_gf_loyalty_loss: 1.5,
  },

  /** Ex count penalties — stacks per ex with active grudge */
  ex_penalties: {
    /** Extra courting gift cost per recent ex (multiplicative: 1.3 = +30% per ex) */
    courting_cost_mult_per_ex: 1.3,
    /** Loyalty gain rate penalty per recent ex (0.85 = -15% per ex) */
    loyalty_gain_mult_per_ex: 0.85,
    /** Extra street rep required per recent ex to pursue new GF */
    extra_rep_per_ex: 5,
  },

  /** Archetypes with dangerous breakup consequences (longer grudge, worse effects) */
  dangerous_archetypes: ['cartel_daughter', 'narco_princess', 'chiefs_daughter', 'cops_daughter', 'kingpin_daughter'] as string[],
};

// ════════════════════════════════════════════════════════════
// FONDNESS & INTEREST SYSTEM
// ════════════════════════════════════════════════════════════

export const GIRLFRIEND_FONDNESS = {
  /** Fondness gained per interaction type */
  gains: {
    conversation: 2,         // talked to her via phone/message
    gift: 5,                 // gave her a gift (cash or item)
    helped_mission: 8,       // helped with something she asked
    proximity: 0.5,          // per tick in same venue
    witnessed_status: 1,     // she sees you with crew/assets (per tick, capped)
  },
  /** Fondness decay when not interacting */
  decay_per_day: 0.5,       // slow decay to keep it meaningful
  /** Interest thresholds — triggers behavioral changes */
  thresholds: {
    cold: 0,               // default — neutral/professional responses
    warm: 20,              // remembers your name, friendlier
    interested: 40,        // flirty, asks about you, warmer messages
    eager: 60,             // drops hints, makes herself available
    devoted: 80,           // actively pursues, maximum tier gate discount
  },
  /** Tier gate discount per fondness level */
  tier_gate_discount: {
    cold: 0,               // no discount
    warm: 0,               // no discount yet
    interested: 0.10,      // 10% off attractiveness threshold
    eager: 0.25,           // 25% off
    devoted: 0.40,         // 40% off — significant but can't skip tiers entirely
  },
  /** Maximum fondness */
  max: 100,
  /** Minimum tier gap fondness can bridge (0 = can only bridge within same tier, 1 = one tier below) */
  max_tier_bridge: 1,      // eager/devoted can bridge ONE tier down, not more
};

// ════════════════════════════════════════════════════════════
// AUTHORITY SYSTEM — governs what the girlfriend can do
// ════════════════════════════════════════════════════════════

export type GirlfriendAuthority = 'observe' | 'assist' | 'act';

export interface GirlfriendAuthorityConfig {
  /** What actions she can take at each level */
  observe: string[];   // Can see player state, report intel, warn
  assist: string[];    // Can sell at spots, scout, gather intel, make connections
  act: string[];       // Can buy drugs, buy assets, travel, hire crew — same as player
}

export const GIRLFRIEND_AUTHORITY_ACTIONS: GirlfriendAuthorityConfig = {
  observe: ['warn', 'share_intel', 'scout_ahead', 'send_message'],
  assist: ['sell', 'explore', 'approach', 'scout_ahead', 'warn', 'share_intel', 'send_message'],
  act: ['buy', 'sell', 'explore', 'approach', 'buy_asset', 'travel', 'hire_crew', 'ship_drugs',
        'scout_ahead', 'warn', 'share_intel', 'send_message'],
};

/** Minimum loyalty required for each authority level */
export const GIRLFRIEND_AUTHORITY_LOYALTY: Record<GirlfriendAuthority, number> = {
  observe: 0,     // Always observes
  assist: 40,     // Needs decent loyalty to help actively
  act: 65,        // Needs high loyalty to act independently
};

// ════════════════════════════════════════════════════════════
// LEADERBOARD & STATUS VISIBILITY
// ════════════════════════════════════════════════════════════

/** Girlfriend's "status value" for leaderboard — based on looks, style, archetype */
export function getGirlfriendStatusValue(attrs: GirlfriendAttributes): number {
  // Status value: base from archetype + looks/style bonus
  const archetypeBase: Record<GirlfriendArchetype, number> = {
    stripper: 5000,
    scene_girl: 4000,
    socialite: 12000,
    biz_daughter: 8000,
    overseas: 15000,
    survivor: 3000,
    party_girl: 3500,
    waitress: 3000,
    bartender: 5500,
    club_promoter: 6000,
    model: 10000,
    boutique_owner: 8000,
    heiress: 18000,
    // Power-structure archetypes
    cops_daughter: 6000,
    chiefs_daughter: 16000,
    cartel_daughter: 20000,
    narco_princess: 18000,
    kingpin_daughter: 22000,
    chemist_daughter: 4500,
    vet_daughter: 3500,
    doctor_daughter: 7000,
    lawyer_daughter: 8000,
  };
  const base = archetypeBase[attrs.archetype] ?? 5000;
  const looksMult = 0.5 + (attrs.looks / 100) * 1.0;  // 0.5x at 0 looks, 1.5x at 100
  const styleMult = 0.7 + (attrs.style / 100) * 0.6;  // 0.7x at 0 style, 1.3x at 100
  return Math.round(base * looksMult * styleMult);
}

// ════════════════════════════════════════════════════════════
// GIRLFRIEND MISSIONS
// ════════════════════════════════════════════════════════════

export type GirlfriendMission = 'gather_intel' | 'make_connection' | 'scout_spot' | 'socialize';

export interface MissionConfig {
  description: string;
  min_authority: GirlfriendAuthority;
  duration_hours: number;       // game hours
  success_base: number;         // base success % (modified by skills)
  risk: string;                 // what can go wrong
  skill_bonus_key: string;      // which skill improves success
}

export const GIRLFRIEND_MISSIONS: Record<GirlfriendMission, MissionConfig> = {
  gather_intel: {
    description: 'Hit the scene and gather information about rivals, cops, or connections',
    min_authority: 'observe',
    duration_hours: 3,
    success_base: 0.60,
    risk: 'Draws attention, small heat increase',
    skill_bonus_key: 'intel',
  },
  make_connection: {
    description: 'Use social skills to introduce player to a new connection',
    min_authority: 'assist',
    duration_hours: 6,
    success_base: 0.35,
    risk: 'Failed approach burns social capital, loyalty loss',
    skill_bonus_key: 'networking',
  },
scout_spot: {
    description: 'Explore the city and discover new dealing spots',
    min_authority: 'observe',
    duration_hours: 4,
    success_base: 0.50,
    risk: 'Minor heat, possible harassment',
    skill_bonus_key: 'rave_intel',
  },
  socialize: {
    description: 'Go out, be seen, boost your public status and reputation',
    min_authority: 'observe',
    duration_hours: 4,
    success_base: 0.80,
    risk: 'Addiction risk if scene_girl, jealousy if seen with others',
    skill_bonus_key: 'social_access',
  },
};

// ════════════════════════════════════════════════════════════
// VULNERABILITY SYSTEM
// ════════════════════════════════════════════════════════════

export const GIRLFRIEND_VULNERABILITY = {
  /** Heat spillover: how much player heat affects girlfriend */
  heat_spillover: {
    rate: 0.30,               // 30% of player's city heat spills onto GF
    loyalty_decay_threshold: 30, // loyalty decays faster if spillover > this
    loyalty_decay_mult: 1.5,     // 1.5x loyalty decay when heat spills
    flee_threshold: 70,          // GF considers leaving if spillover > 70
    flee_check_chance: 0.10,     // 10% chance per tick of flee check at threshold
  },
  /** Protection assignment: muscle crew protects GF */
  protection: {
    kidnap_prevention: 0.60,     // 60% chance to prevent kidnapping
    intimidation_prevention: 0.40, // 40% chance to prevent intimidation
    cop_approach_prevention: 0.30, // 30% chance to block cop squeeze
  },
  /** Cop leverage: using GF against player */
  cop_leverage: {
    min_case_strength: 50,        // cops need 50+ case to squeeze GF
    low_loyalty_threshold: 40,    // GF cooperates if loyalty < 40
    high_fear_threshold: 60,      // GF cooperates if fear > 60
    case_strength_boost: 15,      // +15 case strength if GF cooperates
    heat_spike: 5,                // +5 heat from GF cooperation
    loyal_gf_loyalty_bonus: 5,    // +5 loyalty if she refuses cops
    loyal_gf_heat_penalty: 3,     // +3 heat on GF herself for refusing
  },
};

// ════════════════════════════════════════════════════════════
// NAME POOLS (90s culturally appropriate)
// ════════════════════════════════════════════════════════════

export const GF_NAME_POOLS: Record<string, string[]> = {
  // US cities share this pool
  default: [
    'Crystal', 'Destiny', 'Diamond', 'Jasmine', 'Tiffany', 'Amber',
    'Brandy', 'Candy', 'Nikki', 'Monique', 'Shante', 'Keisha',
    'Mercedes', 'Porsha', 'Aaliyah', 'Lena', 'Mia', 'Bianca',
    'Veronica', 'Carmen', 'Gina', 'Nina', 'Sasha', 'Natasha',
    'Monica', 'Alicia', 'Lisa', 'Maria', 'Rosa', 'Angie',
  ],
  amsterdam: [
    'Anouk', 'Daphne', 'Fleur', 'Lotte', 'Sanne', 'Esmee',
    'Roos', 'Femke', 'Lisanne', 'Noor',
  ],
  medellin: [
    'Valentina', 'Camila', 'Isabella', 'Daniela', 'Sofia', 'Catalina',
    'Juliana', 'Natalia', 'Andrea', 'Paola',
  ],
  tijuana: [
    'Guadalupe', 'Alejandra', 'Fernanda', 'Mariana', 'Patricia', 'Elena',
    'Claudia', 'Adriana', 'Lucia', 'Karla',
  ],
};

/**
 * Get the name pool for a city.
 */
export function getNamePool(city: City): string[] {
  return GF_NAME_POOLS[city] ?? GF_NAME_POOLS.default;
}

/**
 * Roll a random value within a range [min, max].
 */
export function rollRange(range: [number, number]): number {
  return Math.round(range[0] + Math.random() * (range[1] - range[0]));
}

/**
 * Generate attributes for a girlfriend of the given archetype.
 */
export function generateGirlfriendAttributes(archetype: GirlfriendArchetype, city: City): GirlfriendAttributes {
  const cfg = GIRLFRIEND_CONFIG[archetype];
  return {
    archetype,
    looks: rollRange(cfg.looks_range),
    style: rollRange(cfg.style_range),
    discretion: rollRange(cfg.discretion_range),
    loyalty_base: rollRange(cfg.loyalty_base_range),
    maintenance_cost: rollRange(cfg.maintenance_range),
    addiction_risk: rollRange(cfg.addiction_risk_range),
    jealousy: rollRange(cfg.jealousy_range),
    connections: [...cfg.connections],
    skills: [...cfg.skills],
    city,
    available: true,
  };
}

/**
 * Generate attributes for a tiered girlfriend — clamps to tier ranges.
 * Uses the archetype config as a base, then applies tier floor/ceiling.
 */
export function generateTieredGirlfriendAttributes(
  archetype: GirlfriendArchetype,
  city: City,
  tier: number,
): GirlfriendAttributes {
  const cfg = GIRLFRIEND_CONFIG[archetype];
  const tierRange = TIER_ATTRIBUTE_RANGES[tier];

  if (!tierRange) {
    // Fallback to untiered generation
    return generateGirlfriendAttributes(archetype, city);
  }

  // Clamp archetype ranges to tier ranges
  const clampedLooks: [number, number] = [
    Math.max(cfg.looks_range[0], tierRange.looks_floor),
    Math.min(cfg.looks_range[1], tierRange.looks_ceiling),
  ];
  const clampedStyle: [number, number] = [
    Math.max(cfg.style_range[0], tierRange.style_floor),
    Math.min(cfg.style_range[1], tierRange.style_ceiling),
  ];
  const clampedDiscretion: [number, number] = [
    Math.max(cfg.discretion_range[0], tierRange.discretion_floor),
    Math.min(cfg.discretion_range[1], tierRange.discretion_ceiling),
  ];

  // If floor > ceiling (archetype range outside tier), use tier range directly
  const fixRange = (r: [number, number]): [number, number] =>
    r[0] > r[1] ? [r[1], r[0]] : r;

  return {
    archetype,
    looks: rollRange(fixRange(clampedLooks)),
    style: rollRange(fixRange(clampedStyle)),
    discretion: rollRange(fixRange(clampedDiscretion)),
    loyalty_base: rollRange(cfg.loyalty_base_range),
    maintenance_cost: rollRange(cfg.maintenance_range),
    addiction_risk: rollRange(cfg.addiction_risk_range),
    jealousy: rollRange(cfg.jealousy_range),
    connections: [...cfg.connections],
    skills: [...cfg.skills],
    city,
    available: true,
  };
}

/**
 * Get the benefits for a specific archetype.
 */
export function getArchetypeBenefits(archetype: GirlfriendArchetype): GirlfriendBenefits {
  return { ...GIRLFRIEND_CONFIG[archetype].benefits };
}

// ════════════════════════════════════════════════════════════
// GIRLFRIEND TIERS
// ════════════════════════════════════════════════════════════

export const GIRLFRIEND_TIERS: Record<number, {
  label: string;
  min_attractiveness: number;
  ring_gate: string;
  status_value_range: [number, number];
  maintenance_range: [number, number];
  archetypes: GirlfriendArchetype[];
  availability_pct: number;
  npc_relationship_pct: number;
  skill_ceiling: number;
  respawn_delay_days: [number, number];
}> = {
  1: {
    label: 'Street',
    min_attractiveness: 15,
    ring_gate: 'street',
    status_value_range: [3000, 5000],
    maintenance_range: [150, 400],
    archetypes: ['party_girl', 'scene_girl', 'survivor', 'waitress', 'vet_daughter'],
    availability_pct: 0.60,
    npc_relationship_pct: 0.10,
    skill_ceiling: 40,
    respawn_delay_days: [1, 2],
  },
  2: {
    label: 'City',
    min_attractiveness: 50,
    ring_gate: 'city',
    status_value_range: [5000, 8000],
    maintenance_range: [350, 800],
    archetypes: ['stripper', 'bartender', 'club_promoter', 'cops_daughter', 'chemist_daughter'],
    availability_pct: 0.40,
    npc_relationship_pct: 0.25,
    skill_ceiling: 55,
    respawn_delay_days: [2, 4],
  },
  3: {
    label: 'Faction',
    min_attractiveness: 120,
    ring_gate: 'faction',
    status_value_range: [8000, 15000],
    maintenance_range: [600, 1500],
    archetypes: ['biz_daughter', 'model', 'boutique_owner', 'doctor_daughter', 'lawyer_daughter', 'kingpin_daughter'],
    availability_pct: 0.30,
    npc_relationship_pct: 0.30,
    skill_ceiling: 70,
    respawn_delay_days: [5, 7],
  },
  4: {
    label: 'Elite',
    min_attractiveness: 250,
    ring_gate: 'cross_faction',
    status_value_range: [12000, 25000],
    maintenance_range: [1500, 3500],
    archetypes: ['socialite', 'overseas', 'heiress', 'chiefs_daughter', 'cartel_daughter', 'narco_princess'],
    availability_pct: 0.20,
    npc_relationship_pct: 0.30,
    skill_ceiling: 85,
    respawn_delay_days: [7, 14],
  },
};

/**
 * Per-tier attribute ranges — override archetype defaults when spawning
 * at a specific tier. Higher tiers = better looks, more style, more discretion.
 */
export const TIER_ATTRIBUTE_RANGES: Record<number, {
  looks_floor: number;
  looks_ceiling: number;
  style_floor: number;
  style_ceiling: number;
  discretion_floor: number;
  discretion_ceiling: number;
  skill_ceiling: number;
}> = {
  1: { looks_floor: 30, looks_ceiling: 65, style_floor: 20, style_ceiling: 50, discretion_floor: 15, discretion_ceiling: 40, skill_ceiling: 40 },
  2: { looks_floor: 50, looks_ceiling: 85, style_floor: 40, style_ceiling: 70, discretion_floor: 30, discretion_ceiling: 55, skill_ceiling: 55 },
  3: { looks_floor: 60, looks_ceiling: 90, style_floor: 60, style_ceiling: 85, discretion_floor: 50, discretion_ceiling: 75, skill_ceiling: 70 },
  4: { looks_floor: 70, looks_ceiling: 95, style_floor: 75, style_ceiling: 95, discretion_floor: 60, discretion_ceiling: 90, skill_ceiling: 85 },
};

// ════════════════════════════════════════════════════════════
// VENUE → GIRLFRIEND SPAWN MAPPING
// ════════════════════════════════════════════════════════════

export interface VenueGirlfriendSpawn {
  archetype: GirlfriendArchetype;
  tier: number;
  count: number | [number, number]; // fixed or [min, max] range
  is_employee: boolean;
}

export const VENUE_GIRLFRIEND_SPAWNS: Record<string, VenueGirlfriendSpawn[]> = {
  strip_club_top: [
    { archetype: 'stripper', tier: 2, count: [12, 15], is_employee: true },
    { archetype: 'biz_daughter', tier: 3, count: 1, is_employee: false },
  ],
  strip_club_mid: [
    { archetype: 'stripper', tier: 2, count: [8, 10], is_employee: true },
  ],
  strip_club_low: [
    { archetype: 'stripper', tier: 1, count: [5, 8], is_employee: true },
  ],
  mega_club: [
    { archetype: 'party_girl', tier: 1, count: [8, 10], is_employee: false },
    { archetype: 'scene_girl', tier: 1, count: 2, is_employee: false },
    { archetype: 'cops_daughter', tier: 2, count: 1, is_employee: false },       // sneaking out to the club
    { archetype: 'kingpin_daughter', tier: 3, count: 1, is_employee: false },     // VIP section, daddy's table
    { archetype: 'doctor_daughter', tier: 3, count: 1, is_employee: false },      // letting loose on weekends
    { archetype: 'chemist_daughter', tier: 2, count: 1, is_employee: false },     // college night out
  ],
  mid_club: [
    { archetype: 'party_girl', tier: 1, count: [5, 6], is_employee: false },
    { archetype: 'cops_daughter', tier: 2, count: 1, is_employee: false },        // under the radar spot
    { archetype: 'vet_daughter', tier: 1, count: 1, is_employee: false },         // neighborhood girl out dancing
    { archetype: 'lawyer_daughter', tier: 3, count: 1, is_employee: false },      // blowing off steam
  ],
  after_hours: [
    { archetype: 'scene_girl', tier: 1, count: [3, 4], is_employee: false },
    { archetype: 'chemist_daughter', tier: 2, count: 1, is_employee: false },     // the smart girl at the weird party
    { archetype: 'cops_daughter', tier: 2, count: 1, is_employee: false },        // she definitely shouldn't be here
  ],
  after_after_hours: [
    { archetype: 'scene_girl', tier: 1, count: [2, 3], is_employee: false },
  ],
  bar_lounge: [
    { archetype: 'party_girl', tier: 1, count: 2, is_employee: false },
    { archetype: 'survivor', tier: 1, count: 1, is_employee: false },
    { archetype: 'vet_daughter', tier: 1, count: 1, is_employee: false },         // quiet drink after the clinic
    { archetype: 'lawyer_daughter', tier: 3, count: 1, is_employee: false },      // drinks after the courthouse
    { archetype: 'doctor_daughter', tier: 3, count: 1, is_employee: false },      // post-shift cocktail
  ],
  social_club: [
    { archetype: 'biz_daughter', tier: 3, count: [1, 2], is_employee: false },
    { archetype: 'kingpin_daughter', tier: 3, count: 1, is_employee: false },     // daddy's social club
    { archetype: 'lawyer_daughter', tier: 3, count: 1, is_employee: false },      // father's circle
    { archetype: 'chiefs_daughter', tier: 4, count: 1, is_employee: false },      // political fundraiser
  ],
  diner: [
    { archetype: 'waitress', tier: 1, count: 1, is_employee: true },
    { archetype: 'survivor', tier: 1, count: 1, is_employee: false },
    { archetype: 'vet_daughter', tier: 1, count: 1, is_employee: false },         // grabbing coffee before the clinic
    { archetype: 'cops_daughter', tier: 2, count: 1, is_employee: false },        // dad's favorite diner
  ],
  recording_studio: [
    { archetype: 'scene_girl', tier: 1, count: [1, 2], is_employee: false },
  ],
};

export const CITY_GIRLFRIEND_SPAWNS: Record<string, Array<{
  archetype: GirlfriendArchetype;
  tier: number;
  count: number;
}>> = {
  _default: [
    { archetype: 'socialite', tier: 4, count: 2 },
    { archetype: 'kingpin_daughter', tier: 3, count: 1 },
  ],
  miami: [
    { archetype: 'socialite', tier: 4, count: 2 },
    { archetype: 'chiefs_daughter', tier: 4, count: 1 },    // DEA regional HQ
    { archetype: 'kingpin_daughter', tier: 3, count: 1 },
    { archetype: 'lawyer_daughter', tier: 3, count: 1 },
  ],
  nyc: [
    { archetype: 'socialite', tier: 4, count: 2 },
    { archetype: 'chiefs_daughter', tier: 4, count: 1 },    // NYPD + federal courts
    { archetype: 'kingpin_daughter', tier: 3, count: 1 },
    { archetype: 'lawyer_daughter', tier: 3, count: 1 },
  ],
  houston: [
    { archetype: 'socialite', tier: 4, count: 2 },
    { archetype: 'chiefs_daughter', tier: 4, count: 1 },    // DEA border ops
    { archetype: 'kingpin_daughter', tier: 3, count: 1 },
  ],
  la: [
    { archetype: 'socialite', tier: 4, count: 2 },
    { archetype: 'chiefs_daughter', tier: 4, count: 1 },    // LAPD + DEA
    { archetype: 'kingpin_daughter', tier: 3, count: 1 },
  ],
  chicago: [
    { archetype: 'socialite', tier: 4, count: 2 },
    { archetype: 'kingpin_daughter', tier: 3, count: 1 },
  ],
  detroit: [
    { archetype: 'socialite', tier: 4, count: 1 },
    { archetype: 'kingpin_daughter', tier: 3, count: 1 },
  ],
  amsterdam: [
    { archetype: 'socialite', tier: 4, count: 2 },
    { archetype: 'overseas', tier: 4, count: 1 },
    { archetype: 'chemist_daughter', tier: 2, count: 1 },  // MDMA lab culture
  ],
  medellin: [
    { archetype: 'socialite', tier: 4, count: 1 },
    { archetype: 'overseas', tier: 4, count: 2 },
    { archetype: 'cartel_daughter', tier: 4, count: 2 },   // cartel families
  ],
  tijuana: [
    { archetype: 'socialite', tier: 4, count: 1 },
    { archetype: 'overseas', tier: 4, count: 1 },
    { archetype: 'narco_princess', tier: 4, count: 2 },    // corridor boss families
  ],
};

/**
 * Resolve count from a fixed number or [min, max] range.
 */
export function resolveSpawnCount(count: number | [number, number]): number {
  if (Array.isArray(count)) {
    return count[0] + Math.floor(Math.random() * (count[1] - count[0] + 1));
  }
  return count;
}

// ════════════════════════════════════════════════════════════
// SPECIAL ABILITIES — unique per-archetype powers checked by
// other game systems (cop tick, buy route, smuggling, etc.)
// ════════════════════════════════════════════════════════════

export type GirlfriendSpecialAbility =
  | 'case_building_slowdown'     // cops_daughter: father's case building slows
  | 'investigation_intel'        // cops_daughter: see active investigations early
  | 'federal_intel'              // chiefs_daughter: see cross-city DEA target lists
  | 'warrant_delay'              // chiefs_daughter: delay warrant execution 1 day
  | 'case_dismissal'             // chiefs_daughter: one-time case dismissal (burns connection)
  | 'source_pricing'             // cartel_daughter: cocaine buy prices reduced
  | 'courier_access'             // cartel_daughter: free courier access without hiring
  | 'lab_access_no_tribute'      // cartel_daughter: lab visit without cartel tribute
  | 'supplier_introduction'      // cartel_daughter: father introduces tier 5 supplier
  | 'smuggling_risk_reduction'   // narco_princess: border crossing risk halved
  | 'tunnel_route'               // narco_princess: hidden tunnel smuggling method
  | 'rohypnol_source_pricing'    // narco_princess: rohypnol at source prices
  | 'harassment_reduction'       // kingpin_daughter: venue harassment drops 60%
  | 'tribute_halved'             // kingpin_daughter: org tribute payments halved
  | 'temp_soldiers'              // kingpin_daughter: father's soldiers as temp crew
  | 'org_rank_boost'             // kingpin_daughter: father promotes you in org
  | 'purity_boost'               // chemist_daughter: +10 base purity on production
  | 'chemistry_xp_boost'         // chemist_daughter: 2x chemistry skill XP
  | 'precursor_discount'         // chemist_daughter: chemical supplier costs 0.5x
  | 'premium_recipe'             // chemist_daughter: unlock pure MDMA crystal recipe
  | 'ketamine_supply_doubled'    // vet_daughter: corrupt_vet supply cap 100 (was 50)
  | 'cooking_xp_boost'           // vet_daughter: cooking skill XP 1.5x
  | 'production_speed_boost'     // vet_daughter: ketamine production ticks -1
  | 'exclusive_supplier'         // vet_daughter: father becomes exclusive vet supplier
  | 'script_supply_doubled'      // doctor_daughter: benzos supply cap doubled
  | 'injury_healing_boost'       // doctor_daughter: robbery/hit recovery 2x faster
  | 'medical_sentence_reduction' // doctor_daughter: fake medical records, -20% sentence
  | 'pharma_grade_steroids'      // doctor_daughter: auto 95 purity steroids
  | 'lawyer_tier_boost'          // lawyer_daughter: effective lawyer tier +1
  | 'bail_reduction'             // lawyer_daughter: bail costs -25%
  | 'case_erosion_boost'         // lawyer_daughter: case strength erosion +50%
  | 'mistrial'                   // lawyer_daughter: one-time case dismissal (burns father)
  ;

export interface SpecialAbilityConfig {
  ability: GirlfriendSpecialAbility;
  min_loyalty: number;
  description: string;
  /** If true, ability can only be used once and permanently burns the connection */
  one_time_burn?: boolean;
}

/**
 * Special abilities per archetype, gated by loyalty thresholds.
 * These are checked by the relevant game systems (cop-tick, buy route, etc.).
 */
export const GIRLFRIEND_SPECIAL_ABILITIES: Partial<Record<GirlfriendArchetype, SpecialAbilityConfig[]>> = {
  cops_daughter: [
    { ability: 'investigation_intel', min_loyalty: 20,
      description: 'Hears about investigations targeting you at dinner' },
    { ability: 'case_building_slowdown', min_loyalty: 55,
      description: 'Father\'s case building on you drops to 0.5x (he\'s conflicted)' },
  ],
  chiefs_daughter: [
    { ability: 'federal_intel', min_loyalty: 20,
      description: 'See cross-city federal investigations and DEA target lists' },
    { ability: 'warrant_delay', min_loyalty: 65,
      description: 'Father pulls strings to delay warrant execution by 1 day' },
    { ability: 'case_dismissal', min_loyalty: 80, one_time_burn: true,
      description: 'Father buries the case — dismissed, but he transfers out permanently' },
  ],
  cartel_daughter: [
    { ability: 'source_pricing', min_loyalty: 20,
      description: 'Cocaine buy prices at 0.7x — family discount' },
    { ability: 'courier_access', min_loyalty: 55,
      description: 'Access cartel couriers without hiring cost' },
    { ability: 'lab_access_no_tribute', min_loyalty: 65,
      description: 'Visit cartel labs without paying tribute' },
    { ability: 'supplier_introduction', min_loyalty: 80,
      description: 'Father introduces you directly to tier 5 supplier' },
  ],
  narco_princess: [
    { ability: 'smuggling_risk_reduction', min_loyalty: 20,
      description: 'Border crossing interception risk at 0.5x' },
    { ability: 'tunnel_route', min_loyalty: 40,
      description: 'Access hidden tunnel route: 1% risk, 3000 capacity, $10K cost' },
    { ability: 'rohypnol_source_pricing', min_loyalty: 65,
      description: 'Rohypnol at source prices without smuggling prerequisites' },
  ],
  kingpin_daughter: [
    { ability: 'harassment_reduction', min_loyalty: 20,
      description: 'Venue harassment drops 60% — nobody messes with the boss\'s son-in-law' },
    { ability: 'tribute_halved', min_loyalty: 40,
      description: 'Org tribute payments halved — you\'re family' },
    { ability: 'temp_soldiers', min_loyalty: 55,
      description: 'Father lends 2 soldiers for 48h on request' },
    { ability: 'org_rank_boost', min_loyalty: 80,
      description: 'Father promotes you to underboss in his organization' },
  ],
  chemist_daughter: [
    { ability: 'purity_boost', min_loyalty: 20,
      description: '+10 base purity on all drug production' },
    { ability: 'chemistry_xp_boost', min_loyalty: 40,
      description: 'Chemistry skill XP gain 2x' },
    { ability: 'precursor_discount', min_loyalty: 65,
      description: 'Chemical supplier costs at 0.5x' },
    { ability: 'premium_recipe', min_loyalty: 80,
      description: 'Unlock pure MDMA crystal recipe — premium ecstasy at 2x sell price' },
  ],
  vet_daughter: [
    { ability: 'ketamine_supply_doubled', min_loyalty: 20,
      description: 'Corrupt vet supply cap doubled to 100 units' },
    { ability: 'cooking_xp_boost', min_loyalty: 40,
      description: 'Cooking skill XP gain 1.5x' },
    { ability: 'production_speed_boost', min_loyalty: 55,
      description: 'Ketamine production duration reduced by 1 tick' },
    { ability: 'exclusive_supplier', min_loyalty: 80,
      description: 'Father becomes exclusive vet supplier — better reliability, no disruption' },
  ],
  doctor_daughter: [
    { ability: 'script_supply_doubled', min_loyalty: 20,
      description: 'Benzos supply cap doubled to 60 units' },
    { ability: 'injury_healing_boost', min_loyalty: 40,
      description: 'Recovery from robbery/hit injuries 2x faster' },
    { ability: 'medical_sentence_reduction', min_loyalty: 65,
      description: 'Fake medical records reduce prison sentence 20%' },
    { ability: 'pharma_grade_steroids', min_loyalty: 80,
      description: 'Access pharmaceutical-grade steroids at automatic 95 purity' },
  ],
  lawyer_daughter: [
    { ability: 'lawyer_tier_boost', min_loyalty: 20,
      description: 'Effective lawyer tier +1 (tier 2 performs at tier 3 level)' },
    { ability: 'bail_reduction', min_loyalty: 40,
      description: 'Bail costs reduced 25%' },
    { ability: 'case_erosion_boost', min_loyalty: 55,
      description: 'Case strength erosion +50% — father finds procedural flaws' },
    { ability: 'mistrial', min_loyalty: 80, one_time_burn: true,
      description: 'Father forces a mistrial — case dismissed, but he\'s disbarred permanently' },
  ],
};

/**
 * Check if a player has access to a specific special ability through a girlfriend.
 * Returns the ability config if active, null if not available.
 */
export function getActiveSpecialAbility(
  archetype: GirlfriendArchetype,
  loyalty: number,
  ability: GirlfriendSpecialAbility,
): SpecialAbilityConfig | null {
  const abilities = GIRLFRIEND_SPECIAL_ABILITIES[archetype];
  if (!abilities) return null;
  const config = abilities.find(a => a.ability === ability);
  if (!config) return null;
  return loyalty >= config.min_loyalty ? config : null;
}

/**
 * Get all active special abilities for a girlfriend at a given loyalty level.
 */
export function getAllActiveSpecialAbilities(
  archetype: GirlfriendArchetype,
  loyalty: number,
): SpecialAbilityConfig[] {
  const abilities = GIRLFRIEND_SPECIAL_ABILITIES[archetype] ?? [];
  return abilities.filter(a => loyalty >= a.min_loyalty);
}

// ════════════════════════════════════════════════════════════
// DANGER PROFILES — archetype-specific danger events
// ════════════════════════════════════════════════════════════

/**
 * Additional danger events for power-structure archetypes.
 * These supplement the base 6 danger events in girlfriend-danger-tick.ts.
 */
export interface ArchetypeDangerEvent {
  event_type: string;
  chance_per_check: number;
  condition: string;
  default_effect: string;
  loyalty_loss: number;
  heat_gain: number;
}

export const ARCHETYPE_DANGER_EVENTS: Partial<Record<GirlfriendArchetype, ArchetypeDangerEvent[]>> = {
  cops_daughter: [
    {
      event_type: 'father_discovers',
      chance_per_check: 0.02,    // 2% per 60-tick check
      condition: 'discretion < 60 OR player heat > 50',
      default_effect: 'Father discovers relationship — investigation intensifies',
      loyalty_loss: 10,
      heat_gain: 15,
    },
  ],
  chiefs_daughter: [
    {
      event_type: 'father_discovers',
      chance_per_check: 0.015,   // lower chance (she's more discreet) but catastrophic
      condition: 'discretion < 70 OR player heat > 40',
      default_effect: 'Chief discovers — federal investigation, she\'s relocated',
      loyalty_loss: 0,           // relationship ends, not loyalty loss
      heat_gain: 30,
    },
  ],
  cartel_daughter: [
    {
      event_type: 'cartel_kidnap',
      chance_per_check: 0.05,    // 5% — rival cartels actively hunt her
      condition: 'always',
      default_effect: 'Rival cartel targets her for kidnapping',
      loyalty_loss: 15,
      heat_gain: 5,
    },
    {
      event_type: 'cartel_breakup_hit',
      chance_per_check: 1.0,     // guaranteed on breakup
      condition: 'breakup',
      default_effect: 'Cartel orders a hit on you — breakup is not an option',
      loyalty_loss: 0,
      heat_gain: 20,
    },
  ],
  narco_princess: [
    {
      event_type: 'dea_surveillance',
      chance_per_check: 0.03,    // 3% — DEA watches cartel families
      condition: 'in US city together',
      default_effect: 'DEA photographs you together — federal heat spike',
      loyalty_loss: 5,
      heat_gain: 8,
    },
    {
      event_type: 'cartel_war',
      chance_per_check: 0.02,
      condition: 'always',
      default_effect: 'Rival corridor boss makes a move — she\'s caught in the middle',
      loyalty_loss: 10,
      heat_gain: 5,
    },
  ],
  kingpin_daughter: [
    {
      event_type: 'father_demands',
      chance_per_check: 0.08,    // 8% — frequent, he's controlling
      condition: 'always',
      default_effect: 'Father demands a favor — refuse and lose standing',
      loyalty_loss: 5,
      heat_gain: 0,
    },
    {
      event_type: 'org_war_target',
      chance_per_check: 0.03,
      condition: 'rival org active',
      default_effect: 'Rival org targets you to get at her father',
      loyalty_loss: 8,
      heat_gain: 10,
    },
  ],
  chemist_daughter: [
    {
      event_type: 'dea_chemical_watch',
      chance_per_check: 0.025,   // 2.5%
      condition: 'active production job',
      default_effect: 'DEA flags precursor chemical purchases — production heat spike',
      loyalty_loss: 3,
      heat_gain: 8,
    },
  ],
  vet_daughter: [
    {
      event_type: 'animal_rights_investigation',
      chance_per_check: 0.02,    // 2%
      condition: 'active ketamine production',
      default_effect: 'Animal rights investigation exposes vet diversion',
      loyalty_loss: 5,
      heat_gain: 6,
    },
  ],
  doctor_daughter: [
    {
      event_type: 'medical_board_audit',
      chance_per_check: 0.025,   // 2.5%
      condition: 'active benzos/steroids production',
      default_effect: 'Medical board investigates father — script supply frozen 7 days',
      loyalty_loss: 5,
      heat_gain: 5,
    },
  ],
  lawyer_daughter: [
    {
      event_type: 'bar_association_scrutiny',
      chance_per_check: 0.02,    // 2%
      condition: 'player arrested while dating',
      default_effect: 'Bar association investigates conflict of interest',
      loyalty_loss: 5,
      heat_gain: 3,
    },
  ],
};

// ════════════════════════════════════════════════════════════
// BREAKUP CONSEQUENCES — special for dangerous archetypes
// ════════════════════════════════════════════════════════════

export interface BreakupConsequence {
  heat_gain: number;
  hit_ordered: boolean;
  hit_cost_range?: [number, number];
  snitch_chance: number;
  relationship_ends_permanently: boolean;
  description: string;
}

export const ARCHETYPE_BREAKUP_CONSEQUENCES: Partial<Record<GirlfriendArchetype, BreakupConsequence>> = {
  cartel_daughter: {
    heat_gain: 20,
    hit_ordered: true,
    hit_cost_range: [25000, 50000],
    snitch_chance: 0.0,            // cartel handles it themselves
    relationship_ends_permanently: true,
    description: 'You don\'t break up with a cartel princess. A hit is ordered.',
  },
  narco_princess: {
    heat_gain: 15,
    hit_ordered: true,
    hit_cost_range: [15000, 35000],
    snitch_chance: 0.0,
    relationship_ends_permanently: true,
    description: 'The corridor boss takes this personally. Sicarios are coming.',
  },
  kingpin_daughter: {
    heat_gain: 10,
    hit_ordered: false,
    snitch_chance: 0.0,
    relationship_ends_permanently: true,
    description: 'Father cuts all org ties. You\'re blacklisted from the organization.',
  },
  cops_daughter: {
    heat_gain: 8,
    hit_ordered: false,
    snitch_chance: 0.30,           // heartbroken daughter tells father everything
    relationship_ends_permanently: false,
    description: 'She tells her father everything. Case building accelerates.',
  },
  chiefs_daughter: {
    heat_gain: 15,
    hit_ordered: false,
    snitch_chance: 0.50,           // chief's daughter = high snitch risk
    relationship_ends_permanently: true,
    description: 'The chief\'s daughter doesn\'t get dumped quietly. Federal heat incoming.',
  },
};

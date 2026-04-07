/**
 * World configuration — starting state, spots, time, body needs, events, intel.
 */

// ════════════════════════════════════════════════════════════
// STARTING STATE
// ════════════════════════════════════════════════════════════

export const STARTING = {
  cash: 25000,
  starter_status_item: 'beeper', // status flex, not commo
  housing: 'crash_pad',
  connection_tier: 1,
  prepaid_rent_weeks: 4,  // New players get 4 weeks of rent prepaid
};

// ════════════════════════════════════════════════════════════
// STATUS
// ════════════════════════════════════════════════════════════

export const STATUS = {
  trust_tiers: {
    100000: 0.02, 500000: 0.04, 1000000: 0.06, 5000000: 0.08,
  } as Record<number, number>,
  max_trust_discount: 0.08,
};

// ════════════════════════════════════════════════════════════
// SPOTS
// ════════════════════════════════════════════════════════════

export type SpotType =
  | 'street_corner' | 'park' | 'diner' | 'motel' | 'bar' | 'club' | 'rave'
  | 'strip_club' | 'house_party' | 'after_party' | 'warehouse_rave'
  // Venue expansion types
  | 'after_after_hours' | 'barbershop' | 'bodega' | 'auto_shop' | 'pool_hall'
  | 'social_club' | 'car_wash' | 'pawn_shop' | 'recording_studio' | 'swap_meet'
  | 'trap_house' | 'party_store' | 'coffee_shop' | 'pharmacy' | 'basketball_court'
  | 'check_casher';

export const SPOTS = {
  // Energy costs removed — Business/Party mode replaces energy system.
  // Spot types retained for type safety and venue logic.
};

// ════════════════════════════════════════════════════════════
// 24-HOUR CYCLE
// ════════════════════════════════════════════════════════════

export const TIME_PERIODS = {
  the_dawn:        { start: 6, end: 10, label: 'The Dawn' },
  the_setup:       { start: 10, end: 14, label: 'The Setup' },
  the_ramp:        { start: 14, end: 18, label: 'The Ramp' },
  the_evening:     { start: 18, end: 22, label: 'The Evening' },
  the_peak:        { start: 22, end: 2, label: 'The Peak' },
  the_after_hours: { start: 2, end: 4, label: 'The After-Hours' },
  the_fade:        { start: 4, end: 6, label: 'The Fade' },
};

// ════════════════════════════════════════════════════════════
// BODY NEEDS (fatigue removed — Business/Party mode replaces it)
// ════════════════════════════════════════════════════════════

export const BODY_NEEDS = {
  eat_options: {
    cheap_meal:    { label: 'Coffee & Toast', cost: 3, hunger_reduction: 15 },
    standard_meal: { label: 'Diner Special', cost: 5, hunger_reduction: 25 },
    big_meal:      { label: 'Steak & Eggs', cost: 12, hunger_reduction: 50 },
  },
};

// ════════════════════════════════════════════════════════════
// EVENT CASCADE
// ════════════════════════════════════════════════════════════

export const CASCADE = {
  energy_decay: 0.6,          // Each cascade level retains 60% energy
  min_energy: 0.05,           // Stop cascading below this energy
  max_depth: 4,               // Maximum cascade chain depth
  processing_interval: 5,     // Process cascades every N ticks
  rule_based_threshold: 0.30, // Below this energy = rule-based only (no LLM)
};

// ════════════════════════════════════════════════════════════
// EVENT ENERGY
// ════════════════════════════════════════════════════════════

export const EVENT_ENERGY: Record<string, number> = {
  'snitch.flip': 1.0, 'arrest': 1.0, 'hit.ordered': 0.9, 'hit.resolved': 0.9,
  'business.takeover': 0.8, 'faction.war': 0.8, 'connection.cutoff': 0.7,
  'crew.arrested': 0.6, 'crew.delegation': 0.3, 'crew.heat_spill': 0.2, 'crew.flip': 0.8,
  'rival.territorial': 0.5, 'payment.late': 0.4, 'transaction.routine': 0.2, 'economy.tick': 0.1,
  'agent.tick': 0.5, 'agent.action.surveil': 0.4, 'agent.action.arrest': 1.0,
  'agent.action.territory': 0.5, 'agent.action.message': 0.2, 'agent.action.info_sold': 0.3,
  'agent.action.case_built': 0.4, 'agent.action.cut_off': 0.7, 'agent.action.flee': 0.6,
  'companion.tick': 0.5, 'addiction.tick': 0.1, 'girlfriend.tick': 0.3,
  'prison.trial': 0.9, 'prison.release': 0.7, 'prison.incident': 0.3, 'prison.bail_posted': 0.5,
  'faction.conflict': 0.6, 'faction.ambassador': 0.5,
  'venue.event': 0.7, 'venue.harassment': 0.4, 'venue.tick': 0.2,
  'sidedrug.tick': 0.1, 'spot.tick': 0.2, 'spot.meetup': 0.3, 'crew.spot_sell': 0.2,
  'lifestyle.tick': 0.1,
  'hitman.assigned': 0.8, 'hitman.resolved': 0.9,
  'crew_member.task': 0.3, 'crew_member.flip': 0.8,
  // Asset events
  'asset.purchase': 0.4, 'asset.sold': 0.3, 'asset.seized': 0.8,
  'lifestyle.upgrade': 0.3, 'lifestyle.downgrade': 0.4, 'lifestyle.eviction': 0.6,
  'housing.robbery': 0.5, 'housing.cop_hassle': 0.3, 'housing.attack': 0.7,
  'hunger.warning': 0.2, 'hunger.death': 1.0, 'drug.comedown': 0.3,
  // Cascade events
  'cascade.crew_panic': 0.5, 'cascade.connection_cooling': 0.4,
  'cascade.territory_vacuum': 0.6, 'cascade.cop_interest': 0.5,
  'cascade.rival_jealousy': 0.3, 'cascade.crew_morale_drop': 0.4,
  'cascade.reputation_hit': 0.3, 'cascade.intel_leak': 0.6,
  'cascade.retaliation': 0.7, 'cascade.heat_spike': 0.5,
  'cascade.patron_exposed': 0.7, 'cascade.girlfriend_reaction': 0.3,
  'shipment.arrival': 0.3, 'shipment.intercepted': 0.7,
  'travel.departure': 0.2, 'travel.arrival': 0.3,
  'connection.tier_up': 0.5, 'connection.bypassed': 0.7, 'connection.introduction': 0.6, 'connection.formed': 0.3,
  'prison.arraignment': 0.6,
  'player.death': 1.0,
  'crew.hired': 0.3, 'venue.acquired': 0.5,
};

// ════════════════════════════════════════════════════════════
// MEMORY IMPORTANCE
// ════════════════════════════════════════════════════════════

export const MEMORY_IMPORTANCE: Record<string, number> = {
  betrayal: 10, hit_ordered: 10, arrest: 9, major_disrespect: 8,
  late_payment: 6, significant_deal: 5, conflict_resolved: 5, routine_transaction: 2, small_talk: 1,
  conviction: 9, acquittal: 7, bail_posted: 5, plea_deal: 8, cooperation: 10,
  territory_gained: 4, territory_lost: 6, faction_conflict: 5, ambassador_earned: 7,
  hit_resolved: 10, player_death: 10, catastrophic_death: 10, asset_seized: 8,
  addiction_event: 3, girlfriend_left: 7, lawyer_leak: 6,
  production_success: 2, production_failure: 4,
  crew_hired: 3, crew_flipped: 9, crew_killed: 8,
  hitman_hired: 6, hitman_success: 9, hitman_failed: 7,
  asset_purchased: 4, asset_sold: 3, lifestyle_upgraded: 3,
  territory_vacuum: 6, retaliation_planned: 7, intel_leaked: 8,
  // Transaction memories (GAP 2)
  drug_sale_to_buyer: 4, drug_sale_milestone_first: 5, drug_sale_milestone_10th: 6,
  drug_sale_high_volume: 7, player_sold_at_venue: 3,
  // Bilateral memories (GAP 5)
  robbery_committed: 5, robbery_victim: 6,
  venue_harassment_committed: 4,
  cop_surveillance: 3, info_sold: 4, info_received_from_snitch: 4,
};

// The Ear — intel type definitions
export const INTEL_TYPES = {
  drug_market: {
    cheap_buy:        { weight: 0.40, duration_ticks: 96,  base_chance: 0.03 },
    hot_sell:         { weight: 0.35, duration_ticks: 48,  base_chance: 0.03 },
    bulk_opportunity: { weight: 0.25, duration_ticks: 48,  base_chance: 0.02 },
  },
  asset_opportunity: {
    property_available:   { weight: 0.40, duration_ticks: 144, base_chance: 0.02 },
    vehicle_deal:         { weight: 0.30, duration_ticks: 96,  base_chance: 0.02 },
    seized_asset_auction: { weight: 0.30, duration_ticks: 72,  base_chance: 0.01 },
  },
  people_movement: {
    rival_expansion: { weight: 0.30, duration_ticks: 96,  base_chance: 0.02 },
    crew_available:  { weight: 0.25, duration_ticks: 72,  base_chance: 0.03 },
    alliance_shift:  { weight: 0.25, duration_ticks: 48,  base_chance: 0.01 },
    snitch_rumor:    { weight: 0.20, duration_ticks: 48,  base_chance: 0.01 },
  },
  cop_activity: {
    patrol_increase:      { weight: 0.35, duration_ticks: 48,  base_chance: 0.03 },
    investigation_target: { weight: 0.30, duration_ticks: 72,  base_chance: 0.02 },
    warrant_rumor:        { weight: 0.20, duration_ticks: 48,  base_chance: 0.01 },
    raid_warning:         { weight: 0.15, duration_ticks: 24,  base_chance: 0.01 },
  },
  event_intel: {
    rave_upcoming: { weight: 0.40, duration_ticks: 96,  base_chance: 0.04 },
    deal_window:   { weight: 0.35, duration_ticks: 48,  base_chance: 0.02 },
    power_vacuum:  { weight: 0.25, duration_ticks: 72,  base_chance: 0.01 },
  },
} as const;

// The Ear — discovery mechanics
export const INTEL_DISCOVERY = {
  ring_multiplier: {
    street: 0.5,
    city: 1.0,
    faction: 1.5,
    cross_faction: 2.0,
    source: 3.0,
  } as Record<string, number>,
  standing_bonus_per_10: 0.01,
  crew_scout_bonus: 0.05,
  companion_bonus: 0.03,
  max_discovery_chance: 0.20,
  max_active_per_city: 4,
  max_active_total: 8,
  // Minimum ring to access each intel category
  category_unlock: {
    drug_market: 'street',
    event_intel: 'street',
    asset_opportunity: 'city',
    people_movement: 'city',
    cop_activity: 'faction',
  } as Record<string, string>,
};

/**
 * Social configuration — factions, crew, pitfalls, companions, girlfriends, replacements.
 */

// ════════════════════════════════════════════════════════════
// FACTION & TERRITORY
// ════════════════════════════════════════════════════════════

export const FACTION = {
  standing_per_buy: 0.5,
  standing_per_sell: 1.0,
  standing_arrest_penalty: 5.0,
  standing_snitch_penalty: 20.0,
  standing_decay_per_tick: 0.3,
  standing_decay_inactive_days: 7,
  ambassador_threshold: 60,
  ambassador_min_cities: 2,
  ambassador_price_discount: 0.10,
  territory_max: 100,
  conflict_territory_threshold: 30,
};

// ════════════════════════════════════════════════════════════
// CREW
// ════════════════════════════════════════════════════════════

export type CrewRole = 'muscle' | 'runner' | 'lookout' | 'money_handler' | 'fixer' | 'manager' | 'companion';

/**
 * Max crew size scales with player ring level.
 * street=4, city=6, faction=10, cross_faction=16, source=24
 */
export const CREW_SIZE_BY_RING: Record<string, number> = {
  street: 4,
  city: 6,
  faction: 10,
  cross_faction: 16,
  source: 24,
};

export function getMaxCrewSize(ring: string): number {
  return CREW_SIZE_BY_RING[ring] ?? 6;
}

export const CREW = {
  max_crew_size: 6, // legacy default — use getMaxCrewSize(ring) instead
  hiring_fee: 500,
  flip_loyalty_threshold: 15,     // was 25 — flip only when truly disloyal
  flip_heat_threshold: 60,        // was 40 — flip only when boss is dangerously hot
  flip_base_chance: 0.02,         // was 0.15 — checked 48x/day, old value = guaranteed flip in hours
  wage_ranges: {
    muscle: [300, 600],
    runner: [250, 500],
    lookout: [200, 400],
    money_handler: [400, 700],
    fixer: [350, 650],
    manager: [500, 900],
    companion: [0, 0],
  } as Record<CrewRole, [number, number]>,
  skill_range: [20, 55] as [number, number],
  sell_arrest_chance: 0.15,
  sell_qty_factor: 0.5,
  sell_price_factor: 0.85,
  skim_loyalty_threshold: 40,
  skim_rate_range: [0.05, 0.15] as [number, number],
};

// ════════════════════════════════════════════════════════════
// PITFALLS & SOCIAL
// ════════════════════════════════════════════════════════════

export const PITFALLS = {
  // Addiction is now driven by Business/Party mode — see src/config/mode.ts
  // Kept here for backward compatibility references:
  addiction_max: 100,
  flake_base_chance: 0.20,
  flake_reliability_div: 100,
  flake_heat: 1.0,
  ripoff_base_chance: 0.05,
  ripoff_max_chance: 0.15,
  ripoff_heat: 3.0,
  lawyer_loyalty_decay_per_tick: 0.5,
  lawyer_leak_loyalty_threshold: 30,
  lawyer_leak_chance: 0.10,
  girlfriend_loyalty_decay_per_tick: 0.3,
  girlfriend_jealousy_multiplier: 1.5,
  girlfriend_attention_loyalty_gain: 5.0,
  girlfriend_leave_threshold: 10,
  girlfriend_snitch_threshold: 20,
  girlfriend_snitch_chance: 0.05,
};

// ════════════════════════════════════════════════════════════
// COMPANION
// ════════════════════════════════════════════════════════════

export const COMPANION = {
  skill_growth_per_tick: 0.02,
  max_skill: 95,
  scout_heat_reduction: 2.0,
  errand_cash_range: [50, 250] as [number, number],
  errand_heat_chance: 0.15,
  ambiguity: {
    self_interest_chance: 0.08,
    loyalty_threshold: 40,
    autonomy_actions: ['pocket_cash', 'side_deal', 'withhold_info', 'personal_errand'],
  },
};

// ════════════════════════════════════════════════════════════
// COMPANION-AS-PLAYER SOCIAL CONFIG
// ════════════════════════════════════════════════════════════

export const COMPANION_SOCIAL = {
  // Trust decay per slow tick (slower than crew: 0.5)
  trust_decay_per_tick: 0.1,
  // Accelerated decay when heat > 50 and no boss contact
  trust_decay_stressed: 0.3,
  // Hours of no boss contact before decay kicks in
  neglect_hours: 48,

  // Authority delegation levels
  authority_levels: {
    0: { name: 'errand_boy' as const, label: 'Errand Boy', description: 'Only follows explicit SMS orders' },
    1: { name: 'operator' as const, label: 'Operator', description: 'Can buy/sell within parameters' },
    2: { name: 'manager' as const, label: 'Manager', description: 'Can hire/fire crew, manage pay' },
    3: { name: 'lieutenant' as const, label: 'Lieutenant', description: 'Can travel, negotiate, access intel' },
    4: { name: 'full_authority' as const, label: 'Full Authority', description: 'Runs everything while boss is away' },
  } as Record<number, { name: string; label: string; description: string }>,
  // Trust required for each authority level
  authority_trust_requirements: { 0: -100, 1: 10, 2: 30, 3: 50, 4: 70 } as Record<number, number>,

  // Proximity mechanics
  proximity: {
    same_city_heat_decay_bonus: 0.15,   // 15% faster heat decay when together
    same_city_negotiation_bonus: 0.05,  // 5% better buy/sell prices
    different_city_sms_delay_ticks: 2,  // 2-tick delay on SMS when apart
  },

  // Trust event deltas for companion-boss relationships
  events: {
    boss_funded:        { delta: 3,   importance: 4, traumatic: false },
    boss_neglected:     { delta: -2,  importance: 3, traumatic: false },
    successful_mission: { delta: 2,   importance: 3, traumatic: false },
    failed_mission:     { delta: -1,  importance: 5, traumatic: false },
    boss_bailed_out:    { delta: 8,   importance: 7, traumatic: false },
    left_in_jail:       { delta: -15, importance: 9, traumatic: true  },
    inventory_handoff:  { delta: 1,   importance: 2, traumatic: false },
    overworked:         { delta: -3,  importance: 5, traumatic: false },
    boss_paid_fair:     { delta: 4,   importance: 4, traumatic: false },
    boss_stiffed:       { delta: -5,  importance: 6, traumatic: false },
    boss_overpaid:      { delta: 6,   importance: 5, traumatic: false },
    boss_raised_cut:    { delta: 3,   importance: 4, traumatic: false },
    boss_lowered_cut:   { delta: -4,  importance: 5, traumatic: false },
    companion_invested: { delta: 2,   importance: 3, traumatic: false },
    boss_died:          { delta: 0,   importance: 10, traumatic: true  },
  } as Record<string, { delta: number; importance: number; traumatic: boolean }>,

  // Loyalty-gated behavior thresholds
  loyalty_tiers: {
    loyal_min: 60,        // 60-100: follows all directives, proactive
    professional_min: 30, // 30-59: follows directives reliably
    disgruntled_min: 10,  // 10-29: 20% chance to ignore non-urgent
    unreliable_min: -10,  // -10 to 9: skims cash, pockets inventory
    // < -10: hostile — stops following, NEVER flips (companions are erased on boss death, not turned)
  },

  // Crew management thresholds
  crew_hire_trust_min: 50,     // companion trust must be > 50 to hire crew
  crew_proactive_trust_min: 70, // companion proactively hires at trust > 70
  crew_max_size: 3,            // max crew companion manages proactively

  // Companion economy — boss-controlled cut & revenue split
  companion_economy: {
    seed_money: 0,           // companions start broke — boss must invest in them (that's the bond)
    default_cut: 0.30,          // boss starts at 30% cut for companion
    min_cut: 0.10,              // boss can go as low as 10%
    max_cut: 0.50,              // max 50% for companion
    tribute_rates: { happy: 0.80, content: 0.80, expecting: 0.60, annoyed: 0.30, resentful: 0.10 } as Record<string, number>,
    max_cash_ratio: 0.8,
    risk_bonus: 0.10,           // +10% cut when companion heat > 40
    stiffed_check_hours: 48,    // hours before companion evaluates if they're being stiffed
    hustle_multiplier: {        // how trust affects work ethic
      loyal: 1.3,               // +30% sell volume, shorter cooldowns
      professional: 1.0,        // standard
      disgruntled: 0.7,         // -30% effort
      unreliable: 0.4,          // barely trying
      hostile: 0.1,             // sabotage-level effort
    } as Record<string, number>,
  },
};

// ════════════════════════════════════════════════════════════
// GIRLFRIEND ARCHETYPES
// ════════════════════════════════════════════════════════════

export const GIRLFRIEND_ARCHETYPES = {
  stripper:     { count_per_city: 2, strengths: 'Intel, manipulation', weaknesses: 'High maintenance, jealousy' },
  socialite:    { count_per_city: 2, strengths: 'Money laundering access, high-society', weaknesses: 'Demanding, family interference' },
  biz_daughter: { count_per_city: 2, strengths: 'Business connections, venue access', weaknesses: 'Father interference' },
  overseas:     { count_per_city: 1, strengths: 'Direct high-tier connections', weaknesses: 'Extremely dangerous if soured' },
  scene_girl:   { count_per_city: 2, strengths: 'Rave intel, customer connections', weaknesses: 'Addiction risk, flaky' },
  survivor:     { count_per_city: 1, strengths: 'Deep loyalty, game understanding', weaknesses: 'Limited high-society access' },
};

// ════════════════════════════════════════════════════════════
// CHARACTER DEATH & REPLACEMENT
// ════════════════════════════════════════════════════════════

export const REPLACEMENT_TIMELINES: Record<string, { days: [number, number]; effect: string }> = {
  street_dealer:     { days: [1, 3], effect: 'Minimal' },
  mid_level_dealer:  { days: [3, 7], effect: 'Temporary opportunity' },
  established_dealer:{ days: [7, 14], effect: 'Players can fill vacuum' },
  kingpin:           { days: [14, 30], effect: 'City unstable, cops aggressive' },
  cop:               { days: [2, 5], effect: 'Investigations go cold' },
  supplier:          { days: [7, 21], effect: 'Chain breaks, prices spike' },
  mob_boss:          { days: [7, 30], effect: 'Venue access reshuffles' },
};

// ════════════════════════════════════════════════════════════
// PLAYER-TO-PLAYER SOCIAL SYSTEM
// ════════════════════════════════════════════════════════════

export const PLAYER_SOCIAL = {
  // Trust score range
  trust_min: -100,
  trust_max: 100,

  // Encounter cooldown (game-hours) — skip if last encounter was within this window
  encounter_cooldown_hours: 6,

  // Trust decay per slow tick
  positive_trust_decay: 0.003,   // good memories fade slowly (friendships last ~3x longer)
  negative_trust_decay: 0.008,   // grudges fade faster (forgiveness is possible)

  // Status thresholds
  status_thresholds: {
    stranger_max_encounters: 3,
    acquaintance_min_trust: -10,
    acquaintance_min_encounters: 3,
    associate_min_trust: 20,
    associate_min_encounters: 5,
    partner_min_trust: 50,
    partner_min_encounters: 10,
    rival_max_trust: -10,
    rival_min_trust: -40,
    enemy_max_trust: -40,
  },

  // Betrayal mechanics
  betrayal: {
    base_divisor: 2500,            // (100 - loyalty) / 2500 — reduced betrayal rate
    desperate_cash_threshold: 500, // +5% when cash < this
    desperate_bonus: 0.05,
    high_heat_threshold: 60,       // +3% when heat > this
    high_heat_bonus: 0.03,
    jealousy_ratio: 3,             // target 3x richer → +2%
    jealousy_bonus: 0.02,
    hot_headed_threshold: 70,      // +2% if hotHeadedness > this
    hot_headed_bonus: 0.02,
    cooldown_hours: 24,            // max 1 betrayal per pair per game day
    snitch_heat_gain: 10,          // target heat gain
    snitch_heat_reduction: 5,      // betrayer heat reduction
    undercut_trust_delta: -5,
    territory_steal_trust_delta: -4,
  },

  // Trust event deltas
  events: {
    first_meeting:      { delta: 0,   importance: 3,  traumatic: false },
    co_located:         { delta: 1,   importance: 2,  traumatic: false },
    shared_turf:        { delta: -2,  importance: 4,  traumatic: false }, // base; can be +2 if respectful
    good_business:      { delta: 3,   importance: 5,  traumatic: false },
    territory_respect:  { delta: 5,   importance: 6,  traumatic: false },
    price_undercut:     { delta: -5,  importance: 5,  traumatic: false },
    snitch_on_player:   { delta: -30, importance: 10, traumatic: true  },
    betrayal:           { delta: -40, importance: 10, traumatic: true  },
    witnessed_arrest:   { delta: -3,  importance: 6,  traumatic: false },
    helped_when_broke:  { delta: 10,  importance: 8,  traumatic: false },
    territory_steal:    { delta: -4,  importance: 5,  traumatic: false },
  } as Record<string, { delta: number; importance: number; traumatic: boolean }>,

  // Spot overlap detection — how far back to check for other sellers
  spot_overlap_hours: 6,

  // LLM prompt — max relationships to show
  prompt_max_relationships: 5,

  // Street intel & phone message thresholds
  intel_associate_trust: 20,
  intel_rival_trust: -10,
  intel_enemy_trust: -40,
  intel_partner_trust: 50,
  phone_message_trust_threshold: 30,   // |trust| >= 30 triggers messages
  phone_message_cooldown_hours: 24,    // max 1 per AI dealer per game day
};

// ════════════════════════════════════════════════════════════
// APPROACH / INTERACTION SYSTEM
// ════════════════════════════════════════════════════════════

export const APPROACH = {
  // Cooldown between approaches for the same pair (game-hours)
  cooldown_hours: 8,

  // Max approaches per player per game-day (prevents approach spam)
  max_per_day: 6,

  // Spot type → sociability bonus (makes interactions more natural)
  spot_sociability_bonus: {
    club: 15, rave: 20, bar: 10, strip_club: 10,
    after_party: 15, warehouse_rave: 10, park: 5,
    street_corner: -10, motel: -5,
    house_party: 10, diner: 0,
  } as Record<string, number>,

  // Outcome matrix: [intent][receptiveness] → { trustDelta, traumatic, venueBonus }
  outcomes: {
    friendly_receptive:  { trustDelta: 8,   venueBonus: 3, traumatic: false },
    friendly_guarded:    { trustDelta: 3,   venueBonus: 0, traumatic: false },
    friendly_hostile:    { trustDelta: -5,  venueBonus: 0, traumatic: false },
    cautious_receptive:  { trustDelta: 5,   venueBonus: 0, traumatic: false },
    cautious_guarded:    { trustDelta: 1,   venueBonus: 0, traumatic: false },
    cautious_hostile:    { trustDelta: -3,  venueBonus: 0, traumatic: false },
    hostile_receptive:   { trustDelta: -2,  venueBonus: 0, traumatic: false },
    hostile_guarded:     { trustDelta: -8,  venueBonus: 0, traumatic: false },
    hostile_hostile:     { trustDelta: -15, venueBonus: 0, traumatic: true  },
  } as Record<string, { trustDelta: number; venueBonus: number; traumatic: boolean }>,

  // Flavor text templates: [outcomeKey][spotContext] → narrative
  // spotContext: 'club', 'rave', 'bar', 'street', 'city'
  flavor: {
    friendly_receptive: {
      club:   '{a} slides up to {b} at {spot}. Nods. Buys a drink. They exchange numbers.',
      rave:   '{a} finds {b} in the crowd at {spot}. Handshake turns into conversation.',
      bar:    '{a} takes the stool next to {b} at {spot}. Quiet respect. Numbers traded.',
      street: '{a} approaches {b} near {spot}. Brief, but solid.',
      city:   '{a} catches up with {b} in {city}. Buys a drink. Exchange numbers.',
    },
    friendly_guarded: {
      club:   '{a} nods at {b} across {spot}. Short but respectful.',
      rave:   '{a} gives {b} a nod at {spot}. Brief eye contact. Kept it moving.',
      bar:    '{a} says what\'s up to {b} at {spot}. Polite. Nothing more.',
      street: '{a} says what\'s up to {b}. Short but respectful.',
      city:   '{a} and {b} cross paths in {city}. Short but respectful.',
    },
    friendly_hostile: {
      club:   '{a} tries to approach {b} at {spot}. Gets told to back off.',
      rave:   '{a} reaches out to {b} at {spot}. Stone cold rejection.',
      bar:    '{a} tries to sit with {b} at {spot}. Told to move.',
      street: '{a} approaches {b} near {spot}. Told to back off.',
      city:   '{a} tries to make contact with {b} in {city}. Gets shut down.',
    },
    cautious_receptive: {
      club:   '{a} and {b} make eye contact at {spot}. Quiet nods. No trouble.',
      rave:   '{a} and {b} notice each other at {spot}. Nods exchanged. All good.',
      bar:    '{a} and {b} share the bar at {spot}. Quiet nods.',
      street: '{a} and {b} pass by near {spot}. Quiet nods. No trouble.',
      city:   '{a} and {b} cross paths in {city}. Quiet nods. No trouble.',
    },
    cautious_guarded: {
      club:   '{a} and {b} clock each other at {spot}. Eye contact. Nothing more.',
      rave:   '{a} spots {b} at {spot}. Brief eye contact. Nothing more.',
      bar:    '{a} and {b} share the bar at {spot}. Eye contact. Nothing more.',
      street: '{a} and {b} pass near {spot}. Eye contact. Nothing more.',
      city:   '{a} and {b} cross paths in {city}. Eye contact. Nothing more.',
    },
    cautious_hostile: {
      club:   '{a} tries to read {b} at {spot}. Gets a cold stare back.',
      rave:   '{a} gets too close to {b} at {spot}. Brushed off.',
      bar:    '{a} and {b} at {spot}. {b} turns away. Not interested.',
      street: '{a} approaches {b} near {spot}. Not interested.',
      city:   '{a} tries to connect with {b} in {city}. Not interested.',
    },
    hostile_receptive: {
      club:   '{a} steps to {b} at {spot}. {b} stays calm, defuses the tension.',
      rave:   '{a} gets aggressive with {b} at {spot}. {b} talks them down.',
      bar:    '{a} gets in {b}\'s face at {spot}. {b} keeps cool.',
      street: '{a} confronts {b} near {spot}. {b} stays calm, defuses.',
      city:   '{a} confronts {b} in {city}. {b} stays calm, defuses the tension.',
    },
    hostile_guarded: {
      club:   '{a} and {b} exchange words at {spot}. Line drawn.',
      rave:   '{a} and {b} square up at {spot}. Bad blood.',
      bar:    'Heated exchange between {a} and {b} at {spot}. Everyone noticed.',
      street: '{a} and {b} exchange words near {spot}. Line drawn.',
      city:   '{a} and {b} have words in {city}. Line drawn.',
    },
    hostile_hostile: {
      club:   '{a} and {b} square off at {spot}. Full confrontation. Everyone noticed.',
      rave:   '{a} and {b} collide at {spot}. Shoving. Crowd parts. Heat on both.',
      bar:    'Things get ugly between {a} and {b} at {spot}. Whole bar saw it.',
      street: '{a} and {b} square off near {spot}. Bad blood. Everyone in earshot noticed.',
      city:   '{a} and {b} go at it in {city}. Full confrontation. Everyone noticed.',
    },
  } as Record<string, Record<string, string>>,

  // Hostile-hostile heat penalty (both players)
  hostile_hostile_heat: 2.0,
};

/** Fixed social traits for the 6 hardcoded personas */
// ════════════════════════════════════════════════════════════
// D13: EARLY GAME PROTECTION
// ════════════════════════════════════════════════════════════

export const EARLY_GAME_PROTECTION = {
  companion_trust_floor: 5,       // trust can't decay below 5 in first 72h
  protection_hours: 72,           // how long the trust floor lasts
  recovery_trust: 5,              // trust restored to on companion recovery
  recovery_wait_hours: 48,        // hours at hostile before auto-recovery triggers
};

export const PERSONA_SOCIAL_TRAITS: Record<string, { loyalty: number; sociability: number; paranoia: number }> = {
  Rico:  { loyalty: 75, sociability: 60, paranoia: 35 },  // Loyal to his crew, social, not paranoid
  Luna:  { loyalty: 55, sociability: 85, paranoia: 25 },  // Moderate loyalty, very social, trusting
  Slim:  { loyalty: 65, sociability: 40, paranoia: 45 },  // Reliable, keeps to himself, balanced
  Doc:   { loyalty: 70, sociability: 35, paranoia: 55 },  // Steady loyalty, loner, cautious
  Kat:   { loyalty: 45, sociability: 80, paranoia: 30 },  // Flaky loyalty, very social, trusting
  Ghost: { loyalty: 50, sociability: 20, paranoia: 90 },  // Neutral loyalty, loner, deeply paranoid
};

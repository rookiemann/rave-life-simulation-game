/**
 * Crime Network Configuration — org ranks, attention thresholds,
 * approach rules, tribute rates, wholesale pricing, SMS templates.
 *
 * Crime networks are the COUNTERBALANCE to the cop system.
 * Cops squeeze from above (heat → arrest). Syndicates squeeze from the side
 * (attention → offers → demands → threats).
 */

// ════════════════════════════════════════════════════════════
// ORG RANK SYSTEM
// ════════════════════════════════════════════════════════════

export type OrgRank = 'boss' | 'underboss' | 'lieutenant' | 'captain' | 'soldier' | 'associate';

export const ORG_RANK_HIERARCHY: Record<OrgRank, number> = {
  boss: 6,
  underboss: 5,
  lieutenant: 4,
  captain: 3,
  soldier: 2,
  associate: 1,
};

/** Tick intervals for rank-specific behavior trees */
export const RANK_ACTION_INTERVALS: Record<OrgRank, number> = {
  boss: 30,        // ~15 min — strategic
  underboss: 25,   // ~12.5 min
  lieutenant: 20,  // ~10 min
  captain: 15,     // ~7.5 min
  soldier: 10,     // ~5 min — street-level hustle
  associate: 20,   // ~10 min — venue-linked
};

/** Guaranteed scheduler slots for crime network bosses */
export const CRIME_NETWORK_BOSS_SLOTS = 5;
/** Priority boost for lieutenants/captains in scheduler */
export const CRIME_NETWORK_PRIORITY_BOOST = 3;

// ════════════════════════════════════════════════════════════
// SYNDICATE ATTENTION — parallel to cop heat
// ════════════════════════════════════════════════════════════

export const ATTENTION = {
  /** How attention grows */
  gain: {
    sell_in_territory: 2,       // per sell transaction in org territory
    ear_mention: 3,             // per Ear intel mention (crime networks have BEST Ear access)
    revenue_5k: 5,              // player crosses $5K revenue
    revenue_25k: 10,            // player crosses $25K
    revenue_100k: 15,           // player crosses $100K
    connect_with_member: 5,     // player forms connection with org member
    same_city_encroachment: 3,  // bonus when buying from org + selling retail same city
  },

  /** How attention decays */
  decay: {
    inactive_per_tick: -1,      // when player hasn't dealt in org territory
    left_city_per_tick: -3,     // when player leaves org's city
    paid_tribute_bonus: -0.5,   // slower decay when paying tribute (they remember you)
  },

  /** Threshold tiers — what attention level triggers */
  thresholds: {
    invisible: 0,               // 0-14: nobody cares
    street_approach: 15,        // 15-29: soldiers approach with entry-level offers
    captain_notice: 30,         // 30-49: captains notice, better offers + territory expectations
    lieutenant_reach: 50,       // 50-69: lieutenants reach out, tribute expected
    boss_attention: 70,         // 70-84: boss-level attention, great deal or else
    alignment_required: 85,     // 85+: with us or against us
  },

  /** Approach cooldowns (ticks between approaches per rank) */
  approach_cooldown: {
    soldier: 60,                // ~30 min between soldier approaches
    captain: 120,               // ~1 hour
    lieutenant: 240,            // ~2 hours
    boss: 480,                  // ~4 hours
  } as Record<string, number>,
} as const;

// ════════════════════════════════════════════════════════════
// APPROACH RULES — who gets approached and by whom
// ════════════════════════════════════════════════════════════

export const APPROACH_RULES = {
  /** Mode multipliers for approach chance */
  mode_multiplier: {
    party: 1.5,   // visible, socializing — easier to find
    business: 0.6, // serious, soldiers don't bother
  },

  /** High cop heat makes orgs cautious */
  high_heat_threshold: 60,     // above this, only desperate soldiers approach
  high_heat_approach_mult: 0.3, // 70% fewer approaches when hot

  /** Companion housing gate — homeless companions can't be approached */
  companion_housing_required: true,

  /** Connection offer quality by rank */
  offer_quality: {
    soldier: { quality_min: 60, quality_max: 75, volume_cap: 25, price_discount: 0, reliability_min: 50, reliability_max: 70 },
    captain: { quality_min: 70, quality_max: 85, volume_cap: 100, price_discount: 0.10, reliability_min: 65, reliability_max: 80 },
    lieutenant: { quality_min: 80, quality_max: 90, volume_cap: 500, price_discount: 0.20, reliability_min: 75, reliability_max: 90 },
    boss: { quality_min: 90, quality_max: 95, volume_cap: 2000, price_discount: 0.30, reliability_min: 85, reliability_max: 95 },
  } as Record<string, { quality_min: number; quality_max: number; volume_cap: number; price_discount: number; reliability_min: number; reliability_max: number }>,

  /** Starting companion connection rank (captain level) */
  companion_starting_rank: 'captain' as OrgRank,
  companion_offer: { quality_min: 75, quality_max: 85, volume_cap: 60, price_discount: 0.15, reliability: 70 },
} as const;

// ════════════════════════════════════════════════════════════
// TRIBUTE SYSTEM
// ════════════════════════════════════════════════════════════

export const TRIBUTE = {
  /** Base tribute rate comes from organizations.tribute_rate (5-15%) */
  /** Encroachment penalty: if buying from org + selling retail same city */
  encroachment_rate_bonus: 0.05, // +5% on top of base tribute
  /** Escalation timeline (ticks after demand before escalation) */
  escalation_timeline: {
    demand_to_warning: 120,     // ~1 hour before warning
    warning_to_cut: 240,        // ~2 hours before supply cut
    cut_to_threat: 480,         // ~4 hours before hit consideration
  },
  /** Benefits of paying tribute */
  protection: {
    robbery_reduction: 0.50,    // -50% robbery chance
    harassment_reduction: 0.40, // -40% rival harassment
    cop_intel_sharing: true,    // org shares cop intel proactively
    territory_access: true,     // sell at org spots without challenge
  },
} as const;

// ════════════════════════════════════════════════════════════
// WHOLESALE SELL-TO-CONNECTION (Round 6)
// ════════════════════════════════════════════════════════════

export const WHOLESALE = {
  /** Volume caps per connection rank when SELLING TO syndicate */
  sell_volume_cap: {
    soldier: 25,
    captain: 100,
    lieutenant: 500,
    boss: 2000,
  } as Record<string, number>,

  /** Wholesale discount range (what buyer pays, as fraction of city base price) */
  wholesale_discount: {
    min: 0.60,   // best case (high trust, high volume)
    max: 0.85,   // worst case (low trust, small volume)
  },

  /** Cop heat per wholesale deal (private = low heat) */
  heat_per_deal: { min: 1, max: 2 },

  /** Same-city sell penalty — no profit, they can get it themselves */
  same_city_penalty: 0.95, // price multiplier when selling in same city as connection
} as const;

// ════════════════════════════════════════════════════════════
// SAME-CITY PRESSURE MECHANICS (Round 6.2)
// ════════════════════════════════════════════════════════════

export const SAME_CITY_PRESSURE = {
  /** Extra attention gain when buying from org + selling retail same city */
  encroachment_attention_bonus: 3,
  /** Attention threshold to trigger captain confrontation */
  confrontation_threshold: 40,
  /** Attention threshold for supply cut threat */
  supply_cut_threshold: 60,
  /** Attention threshold for hit consideration */
  hit_threshold: 80,
} as const;

// ════════════════════════════════════════════════════════════
// DEATH & SUCCESSION (Round 4)
// ════════════════════════════════════════════════════════════

export const SUCCESSION = {
  /** Replacement delays by rank (in game-day ticks, ~48 ticks/day) */
  replacement_delay: {
    soldier: { min: 48, max: 96 },        // 1-2 days
    captain: { min: 144, max: 240 },      // 3-5 days
    lieutenant: { min: 240, max: 336 },   // 5-7 days
    underboss: { min: 336, max: 672 },    // 7-14 days
    boss: { min: 672, max: 1008 },        // 14-21 days
  } as Record<string, { min: number; max: number }>,

  /** Power vacuum effects when boss dies */
  boss_death: {
    supply_reliability_penalty: -20,       // all org supply links -20% for 7 days
    price_spike: 0.30,                     // org drug prices +30% for 7 days
    rival_territory_gain: 0.10,            // rival gains +10% territory
    internal_war_chance: 0.30,             // 30% chance of internal war
    internal_war_casualties: { min: 1, max: 2 }, // soldiers killed in war
    connected_player_trust_loss: -5,       // players lose 5 trust with org
    effect_duration_ticks: 336,            // ~7 days
  },

  /** Promotion requirements */
  promotion: {
    min_loyalty: 40,
    min_ambition: 50,
    chance: 0.40,
  },
} as const;

// ════════════════════════════════════════════════════════════
// CRIME NETWORK TICK CONFIG (Round 7)
// ════════════════════════════════════════════════════════════

export const CRIME_NETWORK_TICK = {
  /** How often the crime network tick runs (every N lifecycle ticks) */
  interval: 15,

  /** Inter-org rivalry — roll chance per tick per overlapping org pair */
  rivalry: {
    conflict_chance: 0.05,     // 5% per tick per rival pair
    outcomes: {
      price_war: 0.30,         // both drop prices temporarily
      territory_grab: 0.35,    // winner gains %, loser retreats
      assassination: 0.15,     // roll against boss protection
      truce: 0.20,             // temporary peace (50-100 ticks)
    },
    truce_duration: { min: 50, max: 100 },
  },

  /** Ear scan — how orgs use Ear intel */
  ear_scan: {
    attention_boost_per_intel: 3,  // +3 attention per Ear mention
    cop_warning_chance: 0.20,      // 20% chance org warns members about cop activity
  },
} as const;

// ════════════════════════════════════════════════════════════
// DISPOSITION — two-directional relationship system
// ════════════════════════════════════════════════════════════

export const DISPOSITION = {
  // Score thresholds map to disposition labels
  thresholds: {
    hostile_war: -80,      // war: active hits, supply cut, all-out aggression
    hostile: -50,          // hostile: targeted retaliation, price penalties
    suspicious: -20,       // suspicious: warnings, tribute demands escalate
    unknown: 0,            // unknown: default state
    noticed: 10,           // noticed: soldiers approach
    tolerated: 30,         // tolerated: regular business, no pressure
    respected: 60,         // respected: better prices, protection offers
    trusted: 85,           // trusted: best prices, cross-city intros, wholesale access
  },
  // What moves the score
  score_effects: {
    cross_city_sell: 5,         // selling org drugs in DIFFERENT city (valued distributor)
    same_city_sell_retail: -3,  // selling retail in org territory (encroachment)
    pay_tribute: 2,            // per tribute payment
    refuse_tribute: -10,       // refusing tribute demand
    buy_from_org: 1,           // buying from org members (customer)
    snitch_on_org_member: -30, // using snitch-on-player against org member
    hit_on_org_member: -50,    // ordering hit on org member
    poach_from_org: -15,       // poaching org crew
    complete_org_mission: 10,  // completing a task for the org
    time_decay_per_tick: -0.1, // slow drift toward 0 when inactive
  },
  // Benefits at each tier
  benefits: {
    tolerated: { price_discount: 0.05, robbery_reduction: 0.10 },
    respected: { price_discount: 0.15, robbery_reduction: 0.30, cop_intel: true },
    trusted:   { price_discount: 0.25, robbery_reduction: 0.50, cop_intel: true, cross_city_intros: true, wholesale_access: true },
  } as Record<string, { price_discount: number; robbery_reduction: number; cop_intel?: boolean; cross_city_intros?: boolean; wholesale_access?: boolean }>,
  // Penalties at hostile tiers
  penalties: {
    suspicious: { price_markup: 0.10, supply_cut_chance: 0.05 },
    hostile:    { price_markup: 0.30, supply_cut_chance: 0.20, retaliation_chance: 0.10 },
    war:        { price_markup: 0.50, supply_cut_chance: 0.80, hit_chance: 0.05 },
  } as Record<string, { price_markup: number; supply_cut_chance: number; retaliation_chance?: number; hit_chance?: number }>,
} as const;

// ════════════════════════════════════════════════════════════
// SYNDICATE OFFENSIVE — hostile org actions against players
// ════════════════════════════════════════════════════════════

export const SYNDICATE_OFFENSIVE = {
  actions: {
    warn:           { disposition_min: -20, cooldown_ticks: 120 },
    raise_prices:   { disposition_min: -30, price_mult: 1.30 },
    cut_supply:     { disposition_min: -50, burns_connections: true },
    send_muscle:    { disposition_min: -60, cash_loss_pct: 0.10, heat_gain: 5 },
    order_hit:      { disposition_min: -80, death_chance: 0.15, cost_to_org: 25000 },
  },
} as const;

// ════════════════════════════════════════════════════════════
// CONFLICT CONSEQUENCES — first blood, sympathy, retaliation
// ════════════════════════════════════════════════════════════

export const CONFLICT_CONSEQUENCES = {
  /** Sympathy duration — how long victim edges last */
  sympathy_duration_hours: 72,  // 3 real days

  /** Sympathy score granted to victim based on ring difference */
  sympathy_score: {
    weaker_victim: 30,     // aggressor is stronger → high sympathy
    equal_victim: 15,      // equal strength → moderate sympathy
    stronger_victim: 5,    // aggressor is weaker (bold move) → low sympathy
  },

  /** Aggressor penalties — scaled by ring difference */
  aggressor: {
    // Disposition hit with ALL orgs in the city
    disposition_hit_bully: -15,       // hitting weaker player
    disposition_hit_equal: -5,        // hitting equal player (first blood only)
    disposition_hit_underdog: -2,     // hitting stronger player (brave/foolish)
    // Street reputation cost
    rep_loss_bully: 8,                // bullying = bad look
    rep_loss_equal_first_blood: 3,    // starting it with an equal
    rep_loss_underdog: 0,             // no rep loss for punching up
    // Offensive heat multiplier for repeat aggression in same conflict
    repeat_aggression_mult: 1.5,      // 50% more offensive_heat per repeat
  },

  /** Victim benefits — what the attacked player gains */
  victim: {
    // Disposition boost with ALL orgs in attacker's city
    disposition_boost: 10,            // orgs sympathize with the victim
    // Source city connection chance — normally locked connections open up
    source_connection_chance: 0.25,   // 25% chance to unlock a higher-tier connection
    source_connection_tier_boost: 1,  // unlock one tier above normal access
    // Buy price discount from sympathy (suppliers help the underdog)
    buy_discount: 0.10,              // 10% discount while sympathy is active
    // Street reputation boost
    rep_gain: 3,                      // surviving an attack = street cred
    // Connection discovery boost
    connection_discovery_mult: 1.5,   // 50% more likely to discover new connections
  },

  /** Retaliation rules — hitting back carries reduced consequences */
  retaliation: {
    // Consequence reduction when retaliating (defender hitting aggressor)
    heat_multiplier: 0.5,            // half heat for retaliation
    offensive_heat_multiplier: 0.3,  // much less offensive_heat for hitting back
    rep_loss: 0,                      // no rep loss for fair retaliation
    disposition_penalty: 0,           // no org disposition hit for retaliation
    // Time window for retaliation to count as "justified"
    window_hours: 168,               // 7 real days to retaliate
  },

  /** Conflict cooldown — when a conflict becomes stale */
  cooling_period_hours: 336,  // 14 days without action → conflict cools
  resolved_after_hours: 672,  // 28 days → resolved

  /** Syndicate response to conflicts in their territory */
  syndicate_response: {
    // Org picks side based on disposition difference
    side_picking_threshold: 20,      // if disposition diff > 20, org picks the higher side
    // Benefits to the favored side
    favored_supply_boost: 1.15,      // 15% more supply
    // Penalties to the unfavored side
    unfavored_supply_cut: 0.15,      // 15% chance supply gets cut
    // Extended conflicts annoy the org — both sides lose standing
    extended_conflict_penalty: -2,    // per tick after 7 days, both sides lose disposition
    extended_conflict_threshold_hours: 168,
  },
} as const;

// ════════════════════════════════════════════════════════════
// BUYER DEMAND — org members seek product when supply is low
// ════════════════════════════════════════════════════════════

export const BUYER_DEMAND = {
  demand_check_interval: 30,  // ticks between demand checks
  supply_threshold: 40,       // org supply below this triggers buyer demand
  buyer_sms_chance: 0.15,     // chance per tick an org member reaches out to buy
  volume_by_rank: {
    soldier: { min: 5, max: 15 },
    captain: { min: 15, max: 50 },
    lieutenant: { min: 50, max: 200 },
    boss: { min: 200, max: 500 },
  } as Record<string, { min: number; max: number }>,
  // Price premium orgs pay (above base) when desperate
  premium_range: { min: 1.10, max: 1.40 },
} as const;

// ════════════════════════════════════════════════════════════
// ECONOMIC HELPER — org supply/demand dynamics
// ════════════════════════════════════════════════════════════

export const ECONOMIC_HELPER = {
  supply_injection_threshold: 30,  // org supply_level below this triggers injection
  injection_amount: { min: 50, max: 200 },
  price_floor_multiplier: 0.70,
  price_ceiling_multiplier: 1.50,
  supply_decay_per_tick: 0.5,
  demand_growth_per_tick: 0.3,
  transaction_supply_boost: 2.0,
  transaction_demand_reduce: 1.0,
} as const;

// ════════════════════════════════════════════════════════════
// SMS TEMPLATES — org communication
// ════════════════════════════════════════════════════════════

export const ORG_SMS = {
  /** Soldier cold approach */
  soldier_approach: [
    "Yo. You looking? I got that {drug}. Good price, no bullshit.",
    "I see you around here. You need something? I got {drug}. Hit me up.",
    "Heard you moving around {city}. I can get you right. {drug}, fair price.",
    "New face on the block. I got what you need — {drug}. Real talk.",
  ],

  /** Captain approach (better offer + expectations) */
  captain_approach: [
    "I been watching you work. You're smart. I can get you better product, better volume. Let's talk.",
    "You been earning. My people noticed. We can do better than street prices. What do you need?",
    "Word is you're solid. I got weight if you want it. Better quality than what these corner boys got.",
  ],

  /** Lieutenant approach (volume + tribute) */
  lieutenant_approach: [
    "You've been making moves in {city}. My boss noticed. We should talk about a real arrangement.",
    "I'm gonna be straight with you. You're moving product in our territory. That's fine — but we need to talk terms.",
    "You want the real connect? Volume, quality, protection. But nothing's free. Let's discuss.",
  ],

  /** Boss-level (offer you can't refuse) */
  boss_approach: [
    "I hear you're the one making noise in {city}. Good. Let's talk business — real business.",
    "You've gotten this far. That means you're either smart or lucky. Either way, we should talk.",
  ],

  /** Tribute demand */
  tribute_demand: [
    "You're making money on our blocks. {rate}% goes to us. That's the cost of doing business.",
    "We protect this territory. You deal here, you pay your share. {rate}%. Non-negotiable.",
    "Look — you can keep earning here. Just give us our {rate}% and nobody bothers you. Fair?",
  ],

  /** Tribute warning (escalation) */
  tribute_warning: [
    "You still haven't paid. This is your last friendly reminder.",
    "We gave you time. Don't make us come to you.",
    "Clock is ticking. Pay what you owe or things change real quick.",
  ],

  /** Supply cut */
  supply_cut: [
    "We're done. You know what you did.",
    "Nobody in this city is selling to you. You burned that bridge.",
    "Good luck finding product in {city}. You're cut off.",
  ],

  /** Protection active */
  protection_active: [
    "You're good. Nobody touches you in {city}. That's on us.",
    "You're under our umbrella now. Stay smart, keep paying, and you'll eat well.",
    "Protection's active. Any problems, you call us. We handle it.",
  ],

  /** Boss killed — city intel */
  boss_killed: [
    "Things are changing. Keep your head down for a while.",
    "There's been a change at the top. Lay low until the dust settles.",
    "The old boss is gone. Nobody knows who's running things yet. Be careful.",
  ],

  /** Promotion notification */
  promotion: [
    "There's been some changes. I'm running things now. Nothing changes for you.",
    "New management. Same arrangement. Keep earning.",
  ],

  /** Recruitment */
  recruitment: [
    "You've been earning. We could use someone like you. Come talk to {boss_name}.",
    "My people are impressed. There's a seat at the table if you want it.",
  ],

  /** Cop intel sharing (protection benefit) */
  cop_intel: [
    "Heads up — cops are sniffing around {area}. Lay low for a bit.",
    "Word is there's a case building. Watch yourself.",
    "DEA's been asking questions. Don't carry anything for a couple days.",
  ],

  /** Buyer demand outreach */
  buyer_request: [
    "We need {drug}. {quantity} units. You got it? Name your price.",
    "Supply's tight. I need {drug} — {quantity} minimum. Can you deliver?",
    "My people are asking for {drug}. You still moving weight?",
  ],

  /** Disposition warnings */
  disposition_warning: [
    "You're stepping on toes around here. Watch yourself.",
    "People are talking about you, and not in a good way. Cool it.",
    "Consider this a friendly warning. You don't want to be on our bad side.",
  ],

  /** Disposition hostile */
  disposition_hostile: [
    "You made your choice. Don't expect any favors from us.",
    "We tried to work with you. Now we work against you.",
  ],

  /** Respect acknowledgment */
  disposition_respect: [
    "You've been solid. We look out for our own. Welcome to the family.",
    "You keep doing right by us, we keep doing right by you. That's how it works.",
  ],

  /** Muscle sent */
  muscle_sent: [
    "You were warned. Consider this a lesson in respect.",
    "Nothing personal. But you don't cross us without consequences.",
  ],

  /** Hit ordered */
  hit_ordered: [
    "You brought this on yourself.",
    "End of the line.",
  ],
} as const;

// ════════════════════════════════════════════════════════════
// SUBORDINATE ORDER TYPES (Round 3)
// ════════════════════════════════════════════════════════════

export const ORG_ORDER_TYPES = [
  'collect_tribute',
  'cut_supply',
  'territory_tax',
  'recruit_player',
  'protect_member',
  'retaliate',
  'expand_territory',
  'price_war',
  'share_intel_down',
  'approach_prospect',
] as const;

export type OrgOrderType = typeof ORG_ORDER_TYPES[number];

/** Order risk weights for org chain orders */
export const ORG_ORDER_RISK: Record<string, number> = {
  collect_tribute: 0.25,
  cut_supply: 0.15,
  territory_tax: 0.20,
  recruit_player: 0.10,
  protect_member: 0.20,
  retaliate: 0.60,
  expand_territory: 0.35,
  price_war: 0.15,
  share_intel_down: 0.05,
  approach_prospect: 0.10,
};

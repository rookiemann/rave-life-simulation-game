/**
 * Endgame configuration — federal task forces, cartel tribute, bounties, cartel wars.
 */

export const FEDERAL_TASK_FORCE = {
  // Trigger thresholds (any one triggers creation)
  trigger_asset_value: 1_000_000,
  trigger_financial_heat: 60,
  trigger_rings: ['cross_faction', 'source'] as string[],

  // Case building
  case_build_rate: 2,             // 2x normal cop rate
  financial_heat_boost: 3,        // +3 case strength per check when financial_heat > 40
  financial_heat_threshold: 40,

  // Agent composition
  min_agents: 3,
  max_agents: 5,

  // Dissolution conditions
  dissolve_asset_threshold: 500_000,
  dissolve_heat_threshold: 30,
  dissolve_days: 30,

  // Lawyer detection
  lawyer_detection_tier: 3,       // tier 3+ lawyer can detect task force

  // Conviction
  conviction_case_strength: 85,   // case strength needed to convict
  conviction_sentence_multiplier: 2.0,  // 2x normal sentence
};

export const CARTEL_TRIBUTE = {
  // Trigger
  trigger_supplier_tiers: [4, 5],
  tribute_pct_min: 0.10,
  tribute_pct_max: 0.15,

  // Payment
  delinquent_days: 7,
  enforcer_delay_hours: 48,

  // Consequences
  enforcer_cash_seizure_pct: 0.20,
  enforcer_inventory_seizure_pct: 0.30,
  hostile_restore_multiplier: 2.0,   // pay 2x debt to restore
  blacklist_duration_days: 30,

  // Warning messages
  warning_sms: "You owe us. Don't make us come find you.",
  hostile_sms: "You're cut off. Pay double what you owe or find someone else.",
};

export const BOUNTY_CONFIG = {
  // Leaderboard bounties
  leaderboard_bounties: [
    { rank: 1, amount: 50_000 },
    { rank: 2, amount: 30_000 },
    { rank: 3, amount: 15_000 },
  ],
  leaderboard_refresh_days: 7,

  // Cartel bounties
  cartel_bounty_min: 20_000,
  cartel_bounty_max: 100_000,

  // Cop bounties (most wanted)
  cop_bounty_priority_boost: 2.0,   // all cops prioritize this player

  // Hitman acceptance
  hitman_accept_chance_per_day: 0.05,

  // Expiry
  default_expiry_days: 30,

  // Payoff
  payoff_multiplier: 2.0,        // pay 2x amount to remove bounty
};

export const CARTEL_WAR = {
  // Trigger
  base_chance: 0.02,              // 2% per check
  player_action_bonus: 0.05,     // +5% if player bought >5000 units in 7 days

  // Duration
  min_duration_days: 7,
  max_duration_days: 30,

  // Effects
  supply_disruption_min: 0.30,   // -30% supply
  supply_disruption_max: 0.60,   // -60% supply
  price_increase_min: 0.40,      // +40% price
  price_increase_max: 0.80,      // +80% price

  // Faction effects
  losing_dormant_chance: 0.20,
  winning_price_increase: 0.10,
  violence_heat_min: 5,
  violence_heat_max: 10,
  switch_trust_bonus: 5,

  // Loyalty
  neutral_trust_penalty: -10,

  // Recovery
  loser_recovery_days: 14,

  // Factions (cartel names mapped to source cities/drugs)
  factions: [
    { name: 'Medellin Cartel', city: 'medellin', drugs: ['cocaine'] },
    { name: 'Cali Cartel', city: 'medellin', drugs: ['cocaine'] },
    { name: 'Tijuana Cartel', city: 'tijuana', drugs: ['marijuana', 'rohypnol'] },
    { name: 'Sinaloa Cartel', city: 'tijuana', drugs: ['cocaine', 'marijuana'] },
    { name: 'Dutch Syndicate', city: 'amsterdam', drugs: ['ecstasy'] },
    { name: 'Amsterdam Outfit', city: 'amsterdam', drugs: ['ecstasy', 'marijuana'] },
  ] as { name: string; city: string; drugs: string[] }[],
};

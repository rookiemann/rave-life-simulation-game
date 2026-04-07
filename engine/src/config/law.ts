/**
 * Law enforcement configuration — cops, heat, prison, hits.
 * Phase 3: Attitudes, departments, intel sharing, IA.
 */

import type { City } from './game.js';
import type { CopAttitude, CopDepartment } from '../db/agent-state.js';

// ════════════════════════════════════════════════════════════
// PRISON
// ════════════════════════════════════════════════════════════

export type ChargeType = 'possession' | 'distribution' | 'conspiracy' | 'racketeering';

export const PRISON = {
  bail_ranges: {
    possession: [500, 3000], distribution: [3000, 15000],
    conspiracy: [15000, 60000], racketeering: [50000, 200000],
  } as Record<ChargeType, [number, number]>,
  sentence_ranges: {
    possession: [1, 7], distribution: [14, 90],
    conspiracy: [90, 365], racketeering: [180, 730],
  } as Record<ChargeType, [number, number]>,
  ring_sentence_multiplier: {
    street: 0.5, city: 1.0, faction: 1.5,
    cross_faction: 2.0, source: 3.0,
  } as Record<string, number>,
  cocaine_minimums: {
    possession: 30, distribution: 90, conspiracy: 180, racketeering: 365,
  } as Record<ChargeType, number>,
  cocaine_bail_multiplier: 1.5,
  arrest_cooldown_ticks: 96,   // 96 slow ticks (~48 game hours / 2 days) before re-arrest
  protection_cost: 50,   // cigarettes/week
  protection_gain: 20,
  incident_base_chance: 0.05,
  imprisoned_conn_decay_mult: 2.0,
  imprisoned_crew_decay: 0.15,
  release_heat_reduction_per_day: 0.5,
  // Prison currency equivalents
  currency: {
    cigarettes: 1,        // base unit
    tuna_pouches: 5,      // ~5 cigarettes
    ramen_packets: 2,     // ~2 cigarettes
    phone_time: 15,       // ~10-20 cigarettes
    protection_weekly: 50, // ~50 cigarettes
  },
};

// ════════════════════════════════════════════════════════════
// COPS & LAW ENFORCEMENT
// ════════════════════════════════════════════════════════════

// GDD cop heat thresholds:
//   0-20: Ignored. Street-level noise.
//   20-40: Occasional patrol attention. Beat cops notice.
//   40-60: Active surveillance begins. Detective assigned.
//   60-80: Full investigation. Multiple cops on the case.
//   80-100: Priority target. Chief personally directing.
//
// Investigations build over WEEKS, not hours. Each step takes multiple
// slow ticks. Players have time to notice heat and respond.
export const COPS = {
  heat_threshold_surveil: 25,     // cops notice at higher heat — give players room to operate
  heat_threshold_build: 45,       // cops start building cases — target: Day 45+ for active dealers
  heat_threshold_warrant: 70,     // full investigation — only the flashiest players
  heat_threshold_targeting: 40,   // cops start looking at you — was 30, still too early
  surveil_base_gain: [0.08, 0.25] as [number, number],  // halved — investigations take weeks not days
  build_base_gain: [0.15, 0.4] as [number, number],     // halved — target first arrests ~Day 60
  heat_multiplier_divisor: 60,    // raised from 40 — heat has less impact on case speed
  heat_multiplier_min: 0.2,
  heat_multiplier_max: 2.0,       // reduced cap
  case_decay_per_tick: 0.008,     // slightly faster decay — cases need active work to stick
  case_decay_inactive_mult: 2.5,  // cases erode faster when player lays low
  case_decay_low_heat_mult: 2.0,  // cases erode faster when heat is low
  case_decay_max_combined_mult: 4, // allow more decay stacking — reward defensive play
  warrant_threshold: 75,          // raised back — cops need solid evidence
  newbie_protection_days: 15,     // extended — let players find their feet (Chris: "start them off easier")
  newbie_case_build_mult: 0.25,   // 25% speed during protection — real breathing room
  warrant_expiry_seconds: 3600,
  snitch_heat_threshold: 20,
  // Drug-specific heat threshold modifiers — some drugs draw more cop attention
  drug_heat_threshold_modifier: {
    benzos: -10,    // script fraud = paper trails, cops notice earlier
    steroids: -5,   // DEA-scheduled, gym/club distribution draws attention
    rohypnol: 0,    // date-rape drug, serious charges but lower volume
    cocaine: -5,    // high-profile, federally targeted
    marijuana: 5,   // cops care less
    ecstasy: 0,
    ghb: 0,
    ketamine: 0,
  } as Record<string, number>,
};

// ════════════════════════════════════════════════════════════
// HEAT
// ════════════════════════════════════════════════════════════

export const HEAT = {
  decay_per_slow_tick: 0.06,   // 0.06 × 48 ticks/day = ~2.88/day base. Reduced from 0.08 — heat should be stickier.
  travel_decay_bonus: 0.01,    // extra decay/tick while traveling. Reduced from 0.05 — travel should NOT be a heat-erase button.
  absence_decay_multiplier: 1.3, // cities where player is NOT present decay 1.3× faster. Reduced from 2.0 — fleeing shouldn't clear you.
  lay_low_decay_multiplier: 2.0, // when player is "laying low" (no sales in 48h), heat decays 2× faster. Reduced from 3.0.
  crew_spillover_threshold: 40,
  crew_spillover_rate: 0.15,
  large_crew_ambient: 1.5,
  // Heat levels and their effects
  levels: {
    0:  'Ignored',
    20: 'Occasional patrol attention',
    40: 'Active surveillance, detective assigned',
    60: 'Full investigation, multiple cops',
    80: 'Priority target, DEA involved',
  } as Record<number, string>,
};

// ════════════════════════════════════════════════════════════
// TRAVEL SUSPICION — Interstate movement risk
// ════════════════════════════════════════════════════════════

export const TRAVEL_SUSPICION = {
  trip_tracking_window_days: 7,
  max_safe_trips: 2,             // reduced from 3 — frequent travel should draw attention faster
  heat_per_extra_trip: 5,        // +5 global heat per trip beyond 2/week. Up from 2 — real consequence for constant travel.
  fly_block_heat: 60,            // can't fly from city with heat 60+. Down from 70 — tighter flight restrictions.
  travel_block_heat: 80,         // 50% chance blocked at 80+. Down from 85.
  travel_block_chance: 0.50,
  case_erosion_on_travel: 0,     // REMOVED. Was -3. Travel should NOT erase cop cases. Cops don't forget because you left town.
};

// ════════════════════════════════════════════════════════════
// HIT SYSTEM
// ════════════════════════════════════════════════════════════

export const HIT = {
  min_ring: 'faction',
  min_standing: 50,
  min_cost: 50000,                    // raised from 25K — this is a nuclear option
  standing_cost: 20,                  // DEDUCTED on order, not just checked — spending a major favor
  cooldown_days: 7,                   // 7 real days between ordering hits
  max_concurrent: 1,                  // only 1 active hit at a time
  offensive_heat_cost: 20,            // massive offensive_heat — puts you deep into consequence scaling
  order_heat: 10,                     // +10 heat just for ordering (was +3)
  cost_tiers: {
    warning:  { pct_range: [0.05, 0.10], success_range: [0.05, 0.10] },
    cheap:    { pct_range: [0.10, 0.20], success_range: [0.10, 0.20] },
    standard: { pct_range: [0.20, 0.35], success_range: [0.20, 0.35] },
    serious:  { pct_range: [0.35, 0.50], success_range: [0.35, 0.50] },
    premium:  { pct_range: [0.50, 0.65], success_range: [0.50, 0.65] },
  },
  max_success_prob: 0.70,
  mod_target_muscle: -0.03,
  mod_target_lookout: -0.02,
  mod_target_heat: 0.001,
  mod_target_ring: {
    street: 0.10, city: 0.05, faction: 0.00,
    cross_faction: -0.05, source: -0.10,
  } as Record<string, number>,

  // ── Failure consequences (patron) ──
  fail_patron_heat: 30,               // massive heat on patron (was 0 — only target got heat)
  fail_target_heat: 15,               // target still gets some heat (reduced from 25)
  fail_standing_loss: 25,             // standing loss in target's city (raised from 15)
  fail_exposure_chance: 0.75,         // 75% patron revealed (was 60%)
  fail_retaliation_window_hours: 168, // 7 days of justified retaliation (was 72)
  fail_patron_rep_loss: 15,           // rep loss — you tried to kill someone and failed
  fail_connection_reliability_loss: 15, // connections hear about it, reliability drops

  // ── Success consequences (patron) ──
  success_heat: 35,                   // you killed someone — enormous heat (was 15)
  success_standing_boost: 5,          // minor standing from fear
  success_rep_boost: 5,               // reduced from 10 — killing isn't respected, it's feared
  success_connection_reliability_loss: 10, // even on success, connections get nervous
  success_crew_loyalty_loss: 5,       // crew gets nervous too — "am I next?"
};

// ════════════════════════════════════════════════════════════
// COP ATTITUDES — Per-City Corruption Profiles
// ════════════════════════════════════════════════════════════

export interface AttitudeProfile {
  by_the_book: number;
  ambitious: number;
  corrupt: number;
  sympathetic: number;
}

/** Weighted attitude distributions per city (must sum to 100) */
export const COP_ATTITUDES: Record<City, AttitudeProfile> = {
  amsterdam:   { by_the_book: 50, ambitious: 25, corrupt: 10, sympathetic: 15 },
  medellin:    { by_the_book: 10, ambitious: 15, corrupt: 55, sympathetic: 20 },
  tijuana:     { by_the_book: 10, ambitious: 10, corrupt: 60, sympathetic: 20 },
  miami:       { by_the_book: 30, ambitious: 35, corrupt: 20, sympathetic: 15 },
  houston:     { by_the_book: 35, ambitious: 25, corrupt: 25, sympathetic: 15 },
  new_york:    { by_the_book: 25, ambitious: 40, corrupt: 20, sympathetic: 15 },
  chicago:     { by_the_book: 20, ambitious: 25, corrupt: 35, sympathetic: 20 },
  los_angeles: { by_the_book: 25, ambitious: 35, corrupt: 25, sympathetic: 15 },
  detroit:     { by_the_book: 20, ambitious: 20, corrupt: 40, sympathetic: 20 },
};

/** Behavioral modifiers per attitude */
export const ATTITUDE_MODIFIERS: Record<CopAttitude, {
  bribe_resistance: number;       // 0-1, higher = harder to bribe
  case_build_speed: number;       // multiplier on case_strength gain
  arrest_threshold: number;       // multiplier on warrant_threshold
}> = {
  by_the_book:  { bribe_resistance: 0.95, case_build_speed: 1.0,  arrest_threshold: 1.0  },
  ambitious:    { bribe_resistance: 0.80, case_build_speed: 1.3,  arrest_threshold: 0.85 },
  corrupt:      { bribe_resistance: 0.20, case_build_speed: 0.6,  arrest_threshold: 1.3  },
  sympathetic:  { bribe_resistance: 0.60, case_build_speed: 0.8,  arrest_threshold: 1.2  },
};

// ════════════════════════════════════════════════════════════
// INTEL SHARING — Department-to-Department
// ════════════════════════════════════════════════════════════

export interface IntelSharingRule {
  probability: number;           // 0-1 chance per eligible tick
  strength_degradation: number;  // fraction of case_strength lost per relay hop
}

/** Sharing probabilities between departments */
export const INTEL_SHARING: Record<string, IntelSharingRule> = {
  'municipal->dea':        { probability: 0.30, strength_degradation: 0.30 },
  'dea->municipal':        { probability: 0.50, strength_degradation: 0.30 },
  'municipal->interpol':   { probability: 0.10, strength_degradation: 0.30 },
  'interpol->municipal':   { probability: 0.20, strength_degradation: 0.30 },
  'dea->interpol':         { probability: 0.25, strength_degradation: 0.30 },
  'interpol->dea':         { probability: 0.25, strength_degradation: 0.30 },
  'municipal->municipal_cross_city': { probability: 0.15, strength_degradation: 0.30 },
};

export const INTEL_SHARING_CONFIG = {
  min_case_strength_to_share: 30,  // don't share weak intel
  sharing_cooldown_ticks: 10,      // ticks between sharing attempts
  max_shares_per_tick: 3,          // limit sharing volume
};

// ════════════════════════════════════════════════════════════
// INTERNAL AFFAIRS
// ════════════════════════════════════════════════════════════

export const IA_CONFIG = {
  ia_heat_threshold: 60,           // IA starts investigating at this level
  ia_heat_per_corrupt_act: 8,      // heat gain per corrupt action
  ia_heat_decay_per_tick: 0.1,     // slow decay — investigations take time
  investigation_duration_ticks: 50, // ~25 minutes of investigation
  suspension_duration_ticks: 200,   // ~100 minutes suspended
  corruption_reduction_on_bust: 30, // how much corruption drops when caught
};

// ════════════════════════════════════════════════════════════
// HEAT DECAY TIERS — Phase 4: high heat = harder to shake
// ════════════════════════════════════════════════════════════

export const HEAT_DECAY_TIERS = {
  low:    { threshold: 0,  multiplier: 1.0 },  // low heat: normal decay
  medium: { threshold: 30, multiplier: 1.2 },  // moderate: slightly accelerated (incentivize laying low early)
  high:   { threshold: 60, multiplier: 1.0 },  // under investigation — normal (was 0.9, too sticky)
  max:    { threshold: 80, multiplier: 0.8 },  // priority target — sticky but not permanent (was 0.5, caused extinction)
};

// D10: Heat floor for cities where player was arrested
export const HEAT_FLOOR = {
  arrested_city_floor: 15,       // heat never decays below 15 in arrest cities
  /** Tier-gated bypass: tier 1-2 reduce floor to reduced_floor, tier 3-4 bypass fully */
  lawyer_bypass_min_tier: 3,     // only tier 3+ lawyers fully bypass the floor
  lawyer_reduced_floor: 8,       // tier 1-2 lawyers reduce floor from 15 to 8 (not 0)
};

// ════════════════════════════════════════════════════════════
// COURT SYSTEM — Phase 4: Federal vs Municipal
// ════════════════════════════════════════════════════════════

export type CourtType = 'municipal' | 'federal';
export type BailType = 'ror' | 'cash' | 'denied';
export type ArrestVisibility = 'quiet' | 'public';

export const COURT_SYSTEM = {
  federal_charge_types: ['conspiracy', 'racketeering'] as ChargeType[],
  municipal_charge_types: ['possession', 'distribution'] as ChargeType[],
  federal_sentence_multiplier: 1.5,       // federal sentences 50% longer
  federal_bail_multiplier: 2.0,           // federal bail 2x higher
  federal_no_parole: true,                // no early release in federal
  municipal_good_behavior_reduction: 0.15, // 15% off for good behavior
};

// ════════════════════════════════════════════════════════════
// LAWYER EFFECTIVENESS — Better lawyers = dramatically shorter sentences
// ════════════════════════════════════════════════════════════

export const LAWYER_TIERS = {
  /** Conviction chance multiplier by tier (multiplicative, not subtractive — lawyers can't overcome iron evidence) */
  conviction_reduction: {
    0: 0,       // no lawyer: no help (multiplier: 1.0)
    1: 0.08,    // public defender: conviction × 0.92
    2: 0.15,    // decent lawyer: conviction × 0.85
    3: 0.25,    // good lawyer: conviction × 0.75
    4: 0.35,    // elite lawyer: conviction × 0.65 (was 0.40 subtractive — too strong)
  } as Record<number, number>,
  /** Sentence reduction by tier (multiplied against sentence days) */
  sentence_reduction: {
    0: 0,       // no lawyer: full sentence
    1: 0.10,    // public defender: -10% sentence
    2: 0.25,    // decent lawyer: -25%
    3: 0.40,    // good lawyer: -40%
    4: 0.55,    // elite lawyer: -55% sentence (good lawyers get you out fast)
  } as Record<number, number>,
  /** Plea deal bonus reduction by tier (extra % off plea deal) */
  plea_bonus: {
    0: 0,
    1: 5,       // public defender: +5% plea reduction
    2: 10,      // decent: +10%
    3: 18,      // good: +18%
    4: 25,      // elite: +25% additional plea reduction
  } as Record<number, number>,
  /** Cost per tier (retainer fee) */
  cost: {
    1: 5000,    // public defender level
    2: 15000,   // decent
    3: 35000,   // good
    4: 75000,   // elite (Saul Goodman tier)
  } as Record<number, number>,
};

// ════════════════════════════════════════════════════════════
// FIRST-TIMER LENIENCY — Phase 4
// ════════════════════════════════════════════════════════════

export const FIRST_TIMER = {
  probation_chance: 0.60,                  // 60% probation for first offense (was 100% — too lenient)
  eligible_charges: ['possession', 'distribution'] as ChargeType[],
  probation_days: { possession: 30, distribution: 60 } as Record<string, number>,
  probation_heat_multiplier: 1.3,          // heat builds faster while on probation
  max_ring_for_probation: 'street' as string, // city ring+ = too big to walk, no probation
};

// ════════════════════════════════════════════════════════════
// BAIL SYSTEM — Phase 4: ROR / Cash / Denied
// ════════════════════════════════════════════════════════════

export const BAIL_SYSTEM = {
  ror_max_case_strength: 40,       // ROR only for weak cases
  ror_max_priors: 0,               // ROR only for first-timers
  bail_denied_min_case_strength: 85, // bail denied for airtight cases
  bail_denied_charges: ['conspiracy', 'racketeering'] as ChargeType[],
  flight_risk_factors: {
    has_travel_history: 10,         // +10% to bail if traveled recently
    multiple_cities: 15,            // +15% if operates in multiple cities
    high_ring: 20,                  // +20% if ring >= faction
  },
};

// ════════════════════════════════════════════════════════════
// SNITCH SYSTEM — Phase 4
// ════════════════════════════════════════════════════════════

export const SNITCH_SYSTEM = {
  min_transactions: 1,              // need at least 1 deal to snitch
  case_boost_low: [5, 15],          // 1-5 transactions
  case_boost_medium: [20, 35],      // 6-15 transactions
  case_boost_high: [40, 60],        // 16+ transactions
  heat_boost_medium: 10,
  heat_boost_high: 20,
  sentence_reduction_range: [0.20, 0.50],  // 20-50% reduction
  ear_rumor_chance: 0.30,           // 30% chance The Ear picks up a rumor
  transaction_thresholds: { low: 5, medium: 15 },
};

// ════════════════════════════════════════════════════════════
// DEPARTMENT RESOLUTION
// ════════════════════════════════════════════════════════════

/** Resolve department from rank */
export function getDepartmentFromRank(rank: string): CopDepartment {
  if (rank.startsWith('dea_')) return 'dea';
  if (rank.startsWith('interpol_')) return 'interpol';
  if (rank === 'ia_investigator') return 'internal_affairs';
  if (rank === 'parole_officer') return 'municipal'; // PO is municipal supervision
  return 'municipal';
}

/** Pick a random attitude using weighted distribution */
export function pickAttitude(city: City): CopAttitude {
  const profile = COP_ATTITUDES[city];
  const roll = Math.random() * 100;
  let cumulative = 0;
  for (const [attitude, weight] of Object.entries(profile)) {
    cumulative += weight;
    if (roll < cumulative) return attitude as CopAttitude;
  }
  return 'by_the_book'; // fallback
}

// ════════════════════════════════════════════════════════════
// MUNICIPAL EXPOSURE — Single-city heat acceleration (Fix 3)
// ════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════
// GOOD TIME CREDITS — Real federal/state sentence reduction
// ════════════════════════════════════════════════════════════

export const GOOD_TIME = {
  // Federal: 54 days per year of clean behavior (Sentencing Reform Act 1987)
  // This is what gets federal prisoners to the 85% minimum
  federal_days_per_year: 54,          // 54/365 ≈ 0.1479 days credit per clean day

  // Base rate per clean day = 54/365
  base_rate_per_day: 54 / 365,        // ~0.1479

  // Facility good_behavior_multiplier scales this:
  // federal_pen: 0.2 → very slow (already at 85% cap anyway)
  // state_prison: 1.0 → same as federal
  // dutch_prison: 1.5 → more generous

  // Federal minimum: must serve at least 85% of sentence
  federal_minimum_served_pct: 0.85,

  // State minimum: must serve at least 50% (day-for-day states)
  state_minimum_served_pct: 0.50,

  // Good time loss per incident type (days of credit lost)
  loss_per_incident: {
    fight_involved: 14,       // 2 weeks lost
    fight_nearby: 0,          // not your fault
    stabbing: 30,             // 1 month lost
    riot: 30,                 // 1 month lost
    contraband_found: 7,      // 1 week lost
    drug_test_fail: 14,       // 2 weeks lost
    shakedown_found: 7,       // found stuff in shakedown
    protection_failure: 0,    // not a conduct issue
  } as Record<string, number>,

  // Recalculate release date every prison day
  // New release = admitted_at + (original_sentence * (1 - good_time_pct))
  // Clamped to minimum_served_pct
};

// ════════════════════════════════════════════════════════════
// PAROLE OFFICER — Supervision after release
// ════════════════════════════════════════════════════════════

export const PAROLE_OFFICER_CONFIG = {
  // Check-in frequency (ticks between PO check-ins)
  check_in_interval_ticks: 30,        // every ~15 min

  // What PO auto-knows (no investigation needed)
  auto_knowledge: [
    'asset_purchases',                // new assets bought
    'new_connections',                // big new connections (tier 2+)
    'new_girlfriends',                // new romantic relationships
    'city_changes',                   // travel between cities
  ] as string[],

  // Ear hearsay — PO can pull from The Ear, but it's weaker
  ear_hearsay_chance: 0.20,           // 20% chance per check-in to pull hearsay
  hearsay_case_boost: 3,              // weak: +3 case strength from hearsay

  // Direct knowledge case boost (what PO auto-knows)
  asset_purchase_case_boost: 8,       // bought something flashy
  new_connection_case_boost: 5,       // networking with criminals
  girlfriend_case_boost: 3,           // new relationship (weak signal)
  travel_case_boost: 4,               // moving between cities

  // Heat contribution from PO reports
  heat_per_report: 2,                 // each PO report adds +2 heat

  // Corruption thresholds — derived from cop attitude
  // strict (by_the_book): corruption 0-10, can't be bribed
  // moderate (ambitious): corruption 10-40, expensive to bribe
  // loose (sympathetic): corruption 40-70, reasonable bribe
  // corrupt: corruption 70-100, cheap to bribe
  bribe_base_cost: 5000,              // base bribe cost
  bribe_cost_per_strictness: 200,     // +$200 per strictness point
  bribe_success_base: 0.70,           // 70% base success
  bribe_fail_heat: 10,                // +10 heat if bribe fails
  bribe_fail_case_boost: 15,          // +15 case strength if bribe fails

  // Fondness mechanics — PO can warm up to player over time
  fondness_gain_per_clean_checkin: 2, // +2 fondness per clean check-in
  fondness_loss_per_report: 5,        // -5 fondness when PO has to report
  fondness_threshold_lenient: 60,     // above 60: PO overlooks minor stuff
  fondness_threshold_friendly: 80,    // above 80: PO actively helps

  // Reporting reduction from fondness (multiplicative)
  // At fondness 60+: report 50% of findings
  // At fondness 80+: report 25% of findings
  fondness_report_reduction: {
    0: 1.0,                           // report everything
    60: 0.50,                         // report half
    80: 0.25,                         // report quarter
  } as Record<number, number>,

  // Supervision durations (game days)
  probation_supervision_days: 60,     // PO watches for 60 days on probation
  supervised_release_days: 180,       // 6 months after federal release

  // Federal supervised release: mandatory after serving 85%
  federal_supervised_release: true,
};

export const MUNICIPAL_EXPOSURE = {
  ramp_start_ticks: 100,
  ramp_per_100_ticks: 0.10,
  max_multiplier: 2.5,
  decay_per_tick_away: 5,
  reset_after_away_ticks: 200,
};

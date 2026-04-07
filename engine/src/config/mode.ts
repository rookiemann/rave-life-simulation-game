/**
 * Business Mode vs Party Mode — configuration.
 *
 * Two operating modes that affect connection discovery, risk, addiction, and social dynamics.
 * Replaces the old energy/fatigue system entirely.
 */

export type PlayerMode = 'business' | 'party';

// ════════════════════════════════════════════════════════════
// MODE TOGGLE
// ════════════════════════════════════════════════════════════

export const MODE_TOGGLE = {
  cooldown_ms: 12 * 3600_000,           // 12 hours between switches (D9 rebalance)
  transition_ms: 6 * 3600_000,          // 6 hours neutral transition period (D9)
  withdrawal_cooldown_ms: 6 * 3600_000, // 6 hours if addiction >= 76 switching party→business
  withdrawal_addiction_threshold: 76,    // addiction level that triggers withdrawal lock
};

// ════════════════════════════════════════════════════════════
// PARTY MODE
// ════════════════════════════════════════════════════════════

export const PARTY_MODE = {
  // Connection discovery — THIS is the reason to party
  discovery_multiplier: 2.5,           // 2.5x base discovery rate (bumped from 2x — this is the whole point)
  party_venue_multiplier: 1.5,         // additional multiplier at party venues (2.5x × 1.5 = 3.75x)
  night_bonus: 1.0,                    // full bonus at night (multiplier = 1.0, no reduction)
  day_penalty: 0.5,                    // half bonus during day (multiplier applied to discovery_multiplier)

  // Connection quality distribution — you meet lots of people but quality is mixed
  quality_mid: 0.60,                   // 60% chance: reliability 35-60 (most party contacts are sketchy)
  quality_decent: 0.30,               // 30% chance: reliability 60-75
  quality_great: 0.10,                // 10% chance: reliability 75+

  // Social bonuses — partying is social
  charisma_relationship_multiplier: 2.0,  // 2x girlfriend/social warmup
  venue_revenue_bonus: 0.10,              // +10% revenue when partying at own venue
  crew_recruitment_multiplier: 2.0,       // 2x crew candidates
  competitor_price_intel_chance: 0.10,    // 10%/tick at party venues
  party_wage_discount: 0.50,             // crew accepts 50% cash if they party with you

  // Danger modifiers — you're EXPOSED while partying
  robbery_chance_multiplier: 1.75,     // +75% robbery chance (bumped from 1.50 — you're a target)
  cop_case_multiplier: 1.40,          // +40% cop case building (bumped from 1.25 — you're visible)
  snitch_detection_penalty: 0.60,     // 60% of normal (40% worse — you're too fucked up to notice)
  robbery_loss_multiplier: 1.30,      // +30% losses when robbed (bumped from 1.20)
  sell_price_penalty: 0.80,           // 80% of normal sell price — you're sloppy, buyers lowball you
  buy_price_penalty: 1.15,            // 115% buy price — suppliers charge you more, you're not sharp

  // Recovery: after leaving party mode, you're hung over
  recovery_hours: 8,                  // 8 hours recovery period after switching to business
  recovery_sell_blocked: true,        // can't sell during recovery (too wrecked)
  recovery_buy_blocked: false,        // can still buy (re-up while recovering)
  recovery_discovery_mult: 0.5,       // 50% discovery during recovery (brain fog)

  // Party-only venues (spot types where party mode gets the venue multiplier)
  party_venue_types: new Set([
    'rave', 'club', 'bar', 'house_party', 'after_party',
    'warehouse_rave', 'after_after_hours', 'strip_club',
  ]),

  // Time periods considered "night" for party mode bonus
  night_periods: new Set([
    'the_peak', 'the_after_hours', 'the_fade',
  ]),

  // Time periods considered "day" (reduced party benefit)
  day_periods: new Set([
    'the_dawn', 'the_setup', 'the_ramp',
  ]),
};

// ════════════════════════════════════════════════════════════
// BUSINESS MODE
// ════════════════════════════════════════════════════════════

export const BUSINESS_MODE = {
  // Connection discovery — baseline rate, nothing special
  discovery_multiplier: 1.0,           // 1.0x = normal baseline (was 0.7x — business shouldn't penalize discovery)
  day_bonus: 1.0,                      // full rate during day
  night_penalty: 0.70,                // slightly reduced at night (was 0.50)

  // Connection quality distribution (must sum to 1.0)
  quality_mid: 0.30,                   // 30% chance: reliability 40-60
  quality_decent: 0.45,               // 45% chance: reliability 60-75
  quality_great: 0.25,                // 25% chance: reliability 75+

  // Trust bonus
  new_connection_trust_bonus: 5,       // +5 starting trust (was 10 — business is baseline, not a bonus)

  // Business is the baseline — no special buy/crew/safety bonuses
  // These were removed because business mode should be "normal", not "strictly better"
  negotiation_buy_discount: 0,         // no discount (was 0.10 — removed, this made business dominant)
  crew_efficiency_bonus: 0,            // no bonus (was 0.15 — removed)
  business_skill_xp_multiplier: 1.0,   // normal XP (was 1.50 — removed)

  // Safety modifiers — baseline (1.0 = normal)
  robbery_chance_multiplier: 1.0,      // normal (was 0.75 — removed defensive bonus)
  cop_case_multiplier: 1.0,           // normal (was 0.85 — removed)
  snitch_detection_bonus: 1.0,        // normal (was 1.20 — removed)

  // Business skills that get XP bonus
  boosted_skills: new Set(['negotiation', 'intimidation', 'street_smarts']),

  // Time periods considered "day" for business mode bonus
  day_periods: new Set([
    'the_setup', 'the_ramp', 'the_evening',
  ]),
};

// ════════════════════════════════════════════════════════════
// ADDICTION (dual source: party mode + inventory hoarding)
// ════════════════════════════════════════════════════════════

export const MODE_ADDICTION = {
  // Party mode growth (tuned for 2880 ticks/day real-time)
  // Avg drug (1.0x mult): 23/day → death (~95) in ~4 days
  // Cocaine (2.0x): 46/day → death in ~2 days
  // Ecstasy (0.8x): 18.4/day → death in ~5 days
  party_growth_per_tick: 0.008,
  // Recovery in business mode: 11.5/day → 90→51 takes ~3.5 days clean
  // Hoarding pressure fights decay — must dump inventory or recovery stalls/reverses
  business_decay_per_tick: 0.004,
  max: 100,

  // ── Inventory hoarding pressure ──────────────────────────
  // "Around your own product, you start sampling."
  // Grows in ANY mode. Scales with how far over threshold you are.
  // Stacks with party mode growth. In business mode, can overpower decay.
  //
  // Formula: base × drugMult × overflowScale
  //   overflowScale = (qty - threshold) / threshold  (capped at 5.0)
  //   At 1x threshold: scale=0 (no pressure). At 2x: scale=1.0. At 3x: scale=2.0.
  //
  // Tuned for ~2 weeks to "problem" (51+) at moderate hoarding:
  //   Cocaine at 2x (250→500): 0.0013 × 2.0 × 1.0 = 0.0026/tick = 7.5/day → problem in ~7 days
  //   Ecstasy at 2x (500→1000): 0.0013 × 0.8 × 1.0 = 0.00104/tick = 3.0/day → problem in ~17 days
  //   Marijuana at 2x (1000→2000): 0.0013 × 0.3 × 1.0 = 0.00039/tick = 1.1/day → barely matters
  //
  inventory_base_per_tick: 0.0013,     // base rate, scaled by overflow
  inventory_overflow_cap: 5.0,         // max overflow multiplier
  inventory_threshold: 500,            // default units before pressure kicks in
  inventory_threshold_override: {
    cocaine: 250, ghb: 400, benzos: 350, ketamine: 500,
    ecstasy: 500, rohypnol: 450, steroids: 800, marijuana: 1000,
  } as Record<string, number>,

  // Drug-specific multipliers (applied to BOTH party growth and inventory growth)
  drug_multiplier: {
    cocaine: 2.0, ghb: 1.5, benzos: 1.5, ketamine: 1.0,
    ecstasy: 0.8, rohypnol: 0.8, steroids: 0.3, marijuana: 0.3,
  } as Record<string, number>,

  // Thresholds and their penalties
  // sell_penalty: not used as graduated penalty — at 51+ (problem), selling is BLOCKED entirely.
  // The recovery time IS the lost time. Delegation to crew/companion is the only way to move product.
  // inventory_theft: % of total inventory stolen per day at this tier (you can't protect what you can't manage)
  thresholds: {
    buzz:       { min: 0,  max: 25, sell_blocked: false, inventory_theft_per_day: 0,    crew_loyalty_decay: 0, gf_loyalty_decay: 0 },
    habit:      { min: 26, max: 50, sell_blocked: false, inventory_theft_per_day: 0,    crew_loyalty_decay: 0, gf_loyalty_decay: 0 },
    problem:    { min: 51, max: 75, sell_blocked: true,  inventory_theft_per_day: 0.03, crew_loyalty_decay: 1, gf_loyalty_decay: 2 },
    dependent:  { min: 76, max: 90, sell_blocked: true,  inventory_theft_per_day: 0.06, crew_loyalty_decay: 2, gf_loyalty_decay: 3 },
    destroying: { min: 91, max: 100, sell_blocked: true, inventory_theft_per_day: 0.10, crew_loyalty_decay: 3, gf_loyalty_decay: 5 },
  },

  // Crew desertion from addiction
  crew_desert_addiction_threshold: 50,  // crew can desert if boss addiction > 50
  crew_desert_loyalty_threshold: 30,    // was 50 — only desert if truly disloyal
  crew_desert_chance_per_tick: 0.005,   // was 0.05 — checked 48x/day, 5% was instant desertion

  // Supplier cutoff
  supplier_cutoff_addiction: 50,       // tier 3+ suppliers may refuse at 50+
  supplier_cutoff_tier: 3,
  max_connection_tier_destroying: 2,   // can't hold connections above tier 2 at 91+
};

// ════════════════════════════════════════════════════════════
// REHAB
// ════════════════════════════════════════════════════════════

export const REHAB = {
  tiers: [
    { visit: 1, cost: 5000,  addiction_after: 25 },
    { visit: 2, cost: 8000,  addiction_after: 35 },
    { visit: 3, cost: 12000, addiction_after: 45 },
    { visit: 4, cost: 15000, addiction_after: 55 },  // 4+ visits use this tier
  ],
  cooldown_ms: 7 * 24 * 3600_000,     // 7 days between visits
  trust_loss: 5,                       // all connections lose 5 trust
  post_rehab_sell_penalty: 0.30,       // 30% revenue penalty after rehab
  post_rehab_penalty_ms: 48 * 3600_000, // penalty lasts 48 hours
  relapse_chance_per_week: 0.15,       // 15% weekly relapse chance
  relapse_addiction_threshold: 60,     // only relapse if pre-rehab addiction was 60+
  relapse_spike_min: 10,               // min addiction spike on relapse
  relapse_spike_max: 20,               // max addiction spike on relapse
};

// ════════════════════════════════════════════════════════════
// PARTY INTEL
// ════════════════════════════════════════════════════════════

export const PARTY_INTEL = {
  base_chance: 0.08,                   // 8% per tick while partying
  accuracy: 0.50,                      // 50% accuracy (unreliable gossip)
  crew_accuracy: 0.35,                 // 35% when crew is partying for you (70% of 50%)
  types: ['snitch_rumor', 'beef_intel', 'cop_gossip', 'price_leak', 'crew_available'] as const,
};

// ════════════════════════════════════════════════════════════
// HELPER: Get addiction tier label
// ════════════════════════════════════════════════════════════

export function getAddictionTier(level: number): 'buzz' | 'habit' | 'problem' | 'dependent' | 'destroying' {
  if (level >= 91) return 'destroying';
  if (level >= 76) return 'dependent';
  if (level >= 51) return 'problem';
  if (level >= 26) return 'habit';
  return 'buzz';
}

export function getAddictionPenalties(level: number) {
  const tier = getAddictionTier(level);
  return { tier, ...MODE_ADDICTION.thresholds[tier] };
}

/**
 * Roll connection reliability based on player mode quality distribution.
 */
export function rollConnectionReliability(mode: PlayerMode): number {
  const roll = Math.random();
  if (mode === 'party') {
    if (roll < PARTY_MODE.quality_mid) return 35 + Math.random() * 25;          // 35-60 (D9: lowered floor)
    if (roll < PARTY_MODE.quality_mid + PARTY_MODE.quality_decent) return 60 + Math.random() * 15; // 60-75
    return 75 + Math.random() * 20;                                                // 75-95
  } else {
    if (roll < BUSINESS_MODE.quality_mid) return 40 + Math.random() * 20;
    if (roll < BUSINESS_MODE.quality_mid + BUSINESS_MODE.quality_decent) return 60 + Math.random() * 15;
    return 75 + Math.random() * 20;
  }
}

/**
 * D9: Check if player is in mode transition period (neutral bonuses).
 */
export function isInTransition(player: { mode_transition_until?: Date | null }): boolean {
  if (!player.mode_transition_until) return false;
  return new Date(player.mode_transition_until).getTime() > Date.now();
}

/**
 * Get discovery multiplier for a player's current mode + time + venue.
 */
export function getDiscoveryMultiplier(
  mode: PlayerMode,
  timePeriod: string,
  spotType?: string,
): number {
  if (mode === 'party') {
    let mult = PARTY_MODE.discovery_multiplier;
    // Time-of-day modifier
    if (PARTY_MODE.day_periods.has(timePeriod)) {
      mult *= PARTY_MODE.day_penalty;
    }
    // Party venue bonus
    if (spotType && PARTY_MODE.party_venue_types.has(spotType)) {
      mult *= PARTY_MODE.party_venue_multiplier;
    }
    return mult;
  } else {
    let mult = BUSINESS_MODE.discovery_multiplier;
    // Night penalty for business mode
    if (PARTY_MODE.night_periods.has(timePeriod)) {
      mult *= BUSINESS_MODE.night_penalty;
    }
    return mult;
  }
}

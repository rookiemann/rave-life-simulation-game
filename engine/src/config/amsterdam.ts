/**
 * Amsterdam Source Country Configuration
 *
 * The endgame: players who reach cross_faction or source ring can travel
 * to Amsterdam to buy ecstasy at wholesale prices ($0.50-2.00/pill vs
 * $20-35 retail). This is where the real money is made — and the real
 * risk begins.
 *
 * Historical basis: In the 1990s, the Netherlands was the global epicenter
 * of MDMA production. Pills cost pennies to manufacture in Dutch labs.
 * Smuggling them back to the US was the bottleneck — and the danger.
 */

export const AMSTERDAM = {
  // ── Access Requirements ──────────────────────────────────
  min_ring: 'cross_faction' as const,  // Must be cross_faction or source ring
  passport_cost: 2000,                 // Clean cash only

  // ── Source Pricing (wholesale, per unit) ──────────────────
  // These are what you pay AT THE SOURCE. The margin is the game.
  source_prices: {
    ecstasy:   { min: 0.50,  max: 2.00 },   // vs $20-35 retail — 10-70x markup
    cocaine:   { min: 5.00,  max: 15.00 },   // Colombian routes through Amsterdam
    marijuana: { min: 0.10,  max: 0.50 },    // Dutch coffee shop grade
  } as Record<string, { min: number; max: number }>,

  // ── Smuggling Methods ────────────────────────────────────
  // capacity = max units per shipment
  // risk = base interception chance (0.0 - 1.0)
  // cost = flat fee per shipment
  smuggling: {
    body_strap:  { capacity: 200,  risk: 0.08, cost: 500 },     // Taped to your body — cheap, risky per pill
    courier:     { capacity: 500,  risk: 0.12, cost: 5000 },    // Hired mule — mid risk, mid cost
    mail_standard: { capacity: 2000, risk: 0.05, cost: 2000 },   // Standard Post international — high cap, delayed
    mail_express:  { capacity: 1000, risk: 0.07, cost: 3000 },   // Express Post — faster, slightly riskier
    diplomatic:  { capacity: 5000, risk: 0.02, cost: 25000 },   // Diplomatic pouch — tier 5 connection ONLY
  } as Record<string, { capacity: number; risk: number; cost: number }>,

  // ── Shipment Delivery Times (hours) ──────────────────────
  // body_strap arrives with the player (no separate shipment)
  // others are independent shipments
  shipment_delivery_hours: {
    courier:    48,   // 2 days
    mail_standard: 120,  // 5 days
    mail_express:  72,   // 3 days
    diplomatic: 24,   // 1 day — connections have connections
  } as Record<string, number>,

  // ── Customs ──────────────────────────────────────────────
  customs_check_chance: 0.15,       // 15% chance of customs check on return
  customs_heat_threshold: 50,       // Heat above this = automatically flagged
  passport_flag_chance: 0.05,       // 5% chance passport gets flagged per trip
  customs_carrying_heat: 30,        // Heat added if caught carrying at customs
  customs_clean_heat: 5,            // Heat added if checked but clean

  // ── Lab Visits ───────────────────────────────────────────
  lab_visit_cost: 10000,            // Cost to visit production lab
  lab_visit_connection_bonus: 0.20, // +20% reliability with ecstasy suppliers
  lab_visit_rep_bonus: 10,          // +10 street rep

  // ── Dutch Law Enforcement ────────────────────────────────
  // Amsterdam police are more tolerant — they care about violence, not pills
  dutch_heat_multiplier: 0.65,      // Heat builds 35% slower in Amsterdam
  dutch_case_build_multiplier: 0.3, // Cases build 70% slower

  // ── Source Buy Limits ────────────────────────────────────
  min_buy_quantity: 100,            // Minimum purchase (wholesale only)
  max_buy_quantity: 10000,          // Maximum per transaction

  // ── Carrying Capacity ──────────────────────────────────
  max_carry_quantity: 10000,        // Max pills on your person (body_strap, body_swallow, etc.)
};

// ════════════════════════════════════════════════════════════
// SMUGGLING PATTERN RECOGNITION — escalating risk per attempt
// ════════════════════════════════════════════════════════════
// First-time smuggler? Almost nobody gets caught. Do it again and
// again? Customs learns your face, your routes, your timing.
//
// Carrying (body methods): 1% → 10% → 20% → 40% → 60% → 75%
// Pattern breaks with time — decay rate scales with peak runs (30d base, +50% per additional run).

export const SMUGGLE_PATTERN = {
  // Carrying (body_strap, body_swallow, car_compartment)
  // Indexed by run number (0-based). After last entry, stays at max.
  carry_risk_by_run: [0.01, 0.10, 0.20, 0.40, 0.60, 0.75],

  // Shipping (mail_standard, mail_express, courier, diplomatic)
  // Base 15% to any new/rotated address. Same address escalates.
  ship_base_risk: 0.15,
  // Risk added per repeat to SAME destination property
  ship_same_address_escalation: [0.15, 0.25, 0.40, 0.55, 0.70, 0.80],

  // Stash house destination = anonymous. No heat on interception,
  // and does NOT count toward address pattern recognition.
  stash_house_anonymous: true,

  // If one package in a batch is caught, ALL packages in that batch are caught.
  // A "batch" = all packages sent in the same smuggle-return or ship-drugs call.
  batch_interception: true,

  // Pattern decay: graduated — higher peak runs = slower decay per level.
  // Formula: days_per_level = carry_decay_base_days * (1 + (peakRuns - 1) * carry_decay_run_scaling)
  // 1 run: 30d, 2 runs: 45d/level, 3: 60d/level, 4 (40% risk): 75d/level, 5: 90d/level
  carry_decay_base_days: 30,
  carry_decay_run_scaling: 0.5,  // each additional run adds 50% to decay time per level
  ship_decay_days: 14,
};

// ════════════════════════════════════════════════════════════
// D12: DIPLOMATIC POUCH SCRUTINY — escalating customs risk
// ════════════════════════════════════════════════════════════

export const DIPLOMATIC_SCRUTINY = {
  per_use_increase: 3.0,           // +3% scrutiny per diplomatic pouch use
  decay_per_7_days: 1.0,           // -1% scrutiny per 7 days of inactivity
  cap: 75.0,                       // max scrutiny percentage
  tipoff_run_threshold: 5,         // 5+ runs in 30d triggers tip-off risk
  tipoff_chance: 0.20,             // 20% chance of tip-off when threshold met
  tipoff_interception_rate: 0.80,  // 80% interception if tipped off
};

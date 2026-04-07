/**
 * Frankfurt Source City Configuration
 *
 * NOT YET WIRED IN — standalone file for future integration.
 *
 * Frankfurt is the European heroin hub. First major Western European city
 * on the Balkan Route (Afghanistan → Turkey → Balkans → Germany), it has
 * the cheapest heroin in Western Europe. The Bahnhofsviertel (train station
 * district) was one of Europe's most notorious open drug markets in the 90s.
 *
 * Frankfurt also serves as a lower-risk transit point for MDMA coming from
 * Amsterdam — Rhein-Main airport and postal services had far less drug-focused
 * screening than Amsterdam's Schiphol, making it valuable for onward shipping.
 *
 * Historical basis: Turkish trafficking organizations controlled the wholesale
 * heroin trade through Germany. Afghan heroin arrived via the Balkan Route
 * (Istanbul → Belgrade → Vienna → Frankfurt). Germany had the highest heroin
 * consumption in Western Europe throughout the 1990s.
 */

export const FRANKFURT = {
  // ── Access Requirements ──────────────────────────────────
  min_ring: 'cross_faction' as const,  // Must be cross_faction or source ring
  passport_cost: 2000,                 // Clean cash only

  // ── Source Pricing (wholesale, per bag = 0.1g) ───────────
  // Afghan brown heroin (#3) — smoked on foil ("chasing the dragon") or injected
  // Frankfurt is first major Western European market on Balkan Route = cheapest in W. Europe
  source_prices: {
    heroin:    { min: 1.00,  max: 5.00 },    // vs $20-50 retail in Amsterdam/London — 4-50x markup
    cocaine:   { min: 15.00, max: 40.00 },   // Available but expensive — European markup
    ecstasy:   { min: 3.00,  max: 8.00 },    // Arrives from Amsterdam, marked up
    marijuana: { min: 1.00,  max: 3.00 },    // Moroccan hash dominant, Turkish networks
  } as Record<string, { min: number; max: number }>,

  // ── Smuggling Methods ────────────────────────────────────
  // Frankfurt's advantage: Rhein-Main airport is a major business hub.
  // Drug-focused screening is much lower than Schiphol (Amsterdam).
  // Packages from Frankfurt look like business correspondence.
  smuggling: {
    body_strap:    { capacity: 150,  risk: 0.06, cost: 400 },     // Lower risk than Amsterdam
    courier:       { capacity: 400,  risk: 0.09, cost: 4000 },    // Business traveler cover
    mail_standard: { capacity: 1500, risk: 0.03, cost: 1500 },    // Significantly lower than Amsterdam's 0.05
    mail_express:  { capacity: 800,  risk: 0.05, cost: 2500 },    // Lower than Amsterdam's 0.07
    freight:       { capacity: 5000, risk: 0.04, cost: 8000 },    // Industrial cargo hub — blends in
  } as Record<string, { capacity: number; risk: number; cost: number }>,

  // ── Shipment Delivery Times (hours) ──────────────────────
  shipment_delivery_hours: {
    courier:       48,    // 2 days
    mail_standard: 120,   // 5 days
    mail_express:  72,    // 3 days
    freight:       168,   // 7 days — slow but massive capacity
  } as Record<string, number>,

  // ── Customs / Airport ────────────────────────────────────
  // Rhein-Main is a business airport. Less drug profiling than Schiphol.
  customs_check_chance: 0.08,        // 8% vs Amsterdam's 15% — half the scrutiny
  customs_heat_threshold: 55,        // Slightly more forgiving than Amsterdam's 50
  passport_flag_chance: 0.03,        // 3% vs Amsterdam's 5%
  customs_carrying_heat: 25,         // Lower than Amsterdam's 30
  customs_clean_heat: 3,             // Lower than Amsterdam's 5

  // ── Bahnhofsviertel Access ───────────────────────────────
  // The train station quarter is an open drug market — no introductions needed
  // for street-level buys. Higher tiers still require connections.
  open_market: true,                 // Street-level heroin available without connection
  open_market_max_tier: 2,           // Open market only goes to tier 2
  open_market_heat_per_visit: 3,     // Visible area — cops know it, you're seen

  // ── German Law Enforcement ───────────────────────────────
  // Germany focused on trafficking networks, not individual users.
  // Harm reduction culture (methadone, supervised injection) = less street enforcement.
  // BUT: BKA (federal police) and Zollkriminalamt (customs investigation) are serious.
  german_heat_multiplier: 0.70,      // Heat builds 30% slower for street-level activity
  german_case_build_multiplier: 0.5, // Cases build 50% slower (harm reduction approach)
  trafficking_escalation: 1.5,       // BUT trafficking cases escalate 50% faster once opened

  // ── Source Buy Limits ────────────────────────────────────
  min_buy_quantity: 50,              // Lower minimum than Amsterdam — street market access
  max_buy_quantity: 5000,            // Less volume than Amsterdam labs

  // ── Carrying Capacity ──────────────────────────────────
  max_carry_quantity: 5000,          // Bags (0.1g each = 500g max)

  // ── Frankfurt ↔ Amsterdam Corridor ──────────────────────
  // Schengen open borders = minimal checks on the drive
  corridor: {
    drive_hours: 4,
    flight_hours: 1,
    train_hours: 4,
    border_check_chance: 0.02,       // Schengen — almost never checked
    border_check_heat_threshold: 70, // Only flagged at extreme heat
  },
};

// ════════════════════════════════════════════════════════════
// FRANKFURT SMUGGLING PATTERN — lower escalation than Amsterdam
// ════════════════════════════════════════════════════════════
// Frankfurt's business hub status means repeat shipping draws
// less attention. Pattern recognition is slower.

export const FRANKFURT_SMUGGLE_PATTERN = {
  // Carrying (body methods) — lower escalation curve than Amsterdam
  carry_risk_by_run: [0.01, 0.06, 0.14, 0.28, 0.45, 0.65],

  // Shipping — base risk lower, same-address escalation slower
  ship_base_risk: 0.10,              // vs Amsterdam's 0.15
  ship_same_address_escalation: [0.10, 0.18, 0.30, 0.45, 0.60, 0.75],

  stash_house_anonymous: true,
  batch_interception: true,

  carry_decay_base_days: 25,         // Faster decay than Amsterdam's 30
  carry_decay_run_scaling: 0.4,
  ship_decay_days: 12,               // Faster than Amsterdam's 14
};

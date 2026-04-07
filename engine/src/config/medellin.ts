/**
 * Medellín Source Country Configuration
 *
 * The cocaine capital: players who reach cross_faction or source ring can
 * travel to Medellín to buy cocaine at farm-gate prices ($0.80-3.00/g vs
 * $80-120 retail). This is where fortunes are made — and where bodies
 * pile up fastest.
 *
 * Historical basis: By 1994, Pablo Escobar was dead (Dec 1993) and the
 * Medellín cartel had fragmented. The Cali cartel briefly dominated,
 * then the Norte del Valle cartel rose. Colombia produced 80%+ of the
 * world's cocaine throughout the 90s. The labs in Antioquia and the
 * jungle corridors to the coast made Medellín the nerve center of the
 * global cocaine trade. Violence was a business tool — sicarios could
 * be hired for $50.
 */

export const MEDELLIN = {
  // ── Access Requirements ──────────────────────────────────
  min_ring: 'cross_faction' as const,  // Must be cross_faction or source ring
  passport_cost: 2000,                 // International flight to Colombia

  // ── Source Pricing (wholesale, per gram) ──────────────────
  // These are what you pay AT THE SOURCE. The margin is the game.
  // Cocaine at the lab door costs pennies — coca paste even less.
  // Marijuana grows wild but Colombian Gold has export value.
  source_prices: {
    cocaine:   { min: 0.80,  max: 3.00 },    // vs $80-120 retail — 30-150x markup
    marijuana: { min: 0.20,  max: 0.80 },     // Colombian Gold, cheap at origin
    // ecstasy NOT available at source — Colombia doesn't produce MDMA
  } as Record<string, { min: number; max: number }>,

  // ── Smuggling Methods ────────────────────────────────────
  // capacity = max grams per shipment
  // risk = base interception chance (0.0 - 1.0)
  // cost = flat fee per shipment (USD)
  smuggling: {
    body_swallow:       { capacity: 50,    risk: 0.15, cost: 200 },      // Cocaine pellets swallowed — medical emergency risk
    go_fast_boat:       { capacity: 3000,  risk: 0.10, cost: 15000 },    // Speedboat to Miami — Coast Guard patrols
    fishing_trawler:    { capacity: 5000,  risk: 0.06, cost: 8000 },     // Slow, hidden in the catch — Caribbean route
    air_drop:           { capacity: 2000,  risk: 0.12, cost: 20000 },    // Cessna drop in the Everglades or Keys
    commercial_freight: { capacity: 10000, risk: 0.04, cost: 30000 },    // Hidden in legit cargo containers — tier 5 ONLY
  } as Record<string, { capacity: number; risk: number; cost: number }>,

  // ── Shipment Delivery Times (hours) ──────────────────────
  // body_swallow arrives with the player (no separate shipment)
  // others are independent shipments routed to player's home city
  shipment_delivery_hours: {
    go_fast_boat:       48,    // 2 days — straight shot to Miami
    fishing_trawler:    168,   // 7 days — slow Caribbean crawl
    air_drop:           24,    // 1 day — small plane, fast turnaround
    commercial_freight: 240,   // 10 days — container ship schedule
  } as Record<string, number>,

  // ── Customs ──────────────────────────────────────────────
  customs_check_chance: 0.12,       // 12% chance of customs check on return
  customs_heat_threshold: 40,       // Heat above this = automatically flagged
  customs_carrying_heat: 35,        // Heat added if caught carrying at customs
  customs_clean_heat: 3,            // Heat added if checked but clean

  // ── Lab Visits ───────────────────────────────────────────
  // Visit a jungle lab — see the coca paste processed into cocaine HCl.
  // Builds trust with suppliers and street cred.
  lab_visit_cost: 15000,             // Cost to visit cocaine processing lab
  lab_visit_connection_bonus: 0.25,  // +25% reliability with cocaine suppliers
  lab_visit_rep_bonus: 15,           // +15 street rep

  // ── Cartel Tribute ──────────────────────────────────────
  // Everyone who operates in Medellín pays the cartel their cut.
  // Skipping tribute is a death wish.
  tribute_rate: 0.10,               // 10% tax on all purchases
  tribute_skip_heat: 25,            // Heat for skipping tribute (cartel heat, not cop heat)

  // ── Colombian Law Enforcement ──────────────────────────
  // Colombian cops are underpaid and cartel-compromised.
  // "Plata o plomo" — silver or lead. Most choose silver.
  colombian_heat_multiplier: 0.70,       // Heat builds 30% slower — cops look away
  colombian_case_build_multiplier: 0.4,  // Cases build 60% slower — evidence disappears

  // ── Source Buy Limits ────────────────────────────────────
  min_buy_quantity: 50,              // Minimum purchase (you came all this way)
  max_buy_quantity: 5000,            // Maximum per transaction

  // ── Body Swallow Medical Risk ──────────────────────────
  // Pellet rupture = cocaine overdose = death.
  // This is how mules die.
  body_swallow_medical_risk: 0.05,   // 5% chance of pellet rupture = instant death
};

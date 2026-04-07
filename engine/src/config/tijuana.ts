/**
 * Tijuana Source City Configuration
 *
 * The accessible source: players who reach faction ring can cross the border
 * from LA to buy marijuana at dirt-cheap grow farm prices ($0.05-0.20/g vs
 * $5-15 retail) and rohypnol straight from Mexican pharma labs ($0.50-2.00/pill
 * vs $5-20 retail). Cocaine transits through but isn't sourced here.
 *
 * Historical basis: In the 1990s, Tijuana was the #1 US-Mexico drug transit
 * point. The Arellano-Félix brothers (Tijuana Cartel/CAF) controlled the
 * "plaza" — the right to move product across the border. Anyone trafficking
 * through TJ paid them a tax or faced extreme violence. Rohypnol was legally
 * manufactured by Roche in Mexico and diverted to the black market. Marijuana
 * grew in the Baja hills for pennies. The San Ysidro border crossing was
 * (and remains) the busiest land port in the Western Hemisphere.
 *
 * Unlike Amsterdam or Medellin, Tijuana doesn't require a passport — you
 * walk or drive across from LA. The border_crossing travel method handles this.
 */

export const TIJUANA_SOURCE = {
  // ── Access Requirements ──────────────────────────────────
  min_ring: 'faction' as const,    // Lower barrier — it's just across the border from LA
  passport_required: false,         // Walk or drive across, no passport needed in the 90s

  // ── Source Pricing (wholesale, per unit) ──────────────────
  // These are what you pay AT THE SOURCE. The margin is the game.
  source_prices: {
    marijuana: { min: 0.05, max: 0.20 },    // vs $5-15 retail — 25-300x markup
    rohypnol:  { min: 0.50, max: 2.00 },    // vs $5-20 retail — 2.5-40x markup
    cocaine:   { min: 5.00, max: 15.00 },   // transit pricing, not source — Colombian product passing through
    benzos:    { min: 0.25, max: 1.00 },    // OTC in Mexican pharmacies, diverted — vs $3-15 US retail
    steroids:  { min: 1.50, max: 4.00 },    // Sustanon/Deca literally OTC in TJ pharmacies — vs $30-80 US retail
  } as Record<string, { min: number; max: number }>,

  // ── Smuggling Methods (getting product BACK to US) ────────
  // capacity = max units per shipment
  // risk = base interception chance (0.0 - 1.0)
  // cost = flat fee per shipment
  smuggling: {
    tunnel:          { capacity: 2000, risk: 0.03, cost: 10000 },  // GATED: requires narco_princess girlfriend (tunnel_route ability). Late-game only.
    car_compartment: { capacity: 300,  risk: 0.20, cost: 2000 },   // Hidden compartment through San Ysidro checkpoint
    backpack_hike:   { capacity: 100,  risk: 0.10, cost: 500 },    // Desert crossing on foot, east of the wall
    mule_train:      { capacity: 1500, risk: 0.08, cost: 5000 },   // Organized convoy through desert with armed escorts
    catapult:        { capacity: 500,  risk: 0.08, cost: 1000 },   // Literally catapulted over the border wall (real 90s method!) — high capacity, fast, but product damage
  } as Record<string, { capacity: number; risk: number; cost: number }>,

  // ── Shipment Delivery Times (hours) ────────────────────────
  // car_compartment arrives with the player (like body_strap)
  // others are independent shipments
  shipment_delivery_hours: {
    tunnel:        6,    // Underground passage, quick
    backpack_hike: 12,   // Desert crossing takes time
    mule_train:    24,   // Full day, organized convoy
    catapult:      3,    // Fast — but risky for the product
  } as Record<string, number>,

  // ── Catapult Damage ────────────────────────────────────────
  // Product launched over a wall doesn't always land intact
  catapult_damage_chance: 0.20,    // 20% of product lost to impact

  // ── Border / Customs ───────────────────────────────────────
  // US side is stricter than Amsterdam customs — this is the Drug War front line
  border_check_chance: 0.20,       // 20% chance of inspection on return to US
  border_heat_threshold: 30,       // Heat above this = automatically flagged at border
  border_carrying_heat: 20,        // Heat added if caught carrying at border
  border_clean_heat: 2,            // Heat added if checked but clean

  // ── Lab / Farm Visits ──────────────────────────────────────
  grow_farm_visit_cost: 5000,                   // Visit Baja hills grow operation
  grow_farm_connection_bonus: 0.15,             // +15% reliability with marijuana suppliers
  grow_farm_rep_bonus: 5,                       // +5 street rep

  pharma_lab_visit_cost: 8000,                  // Visit rohypnol diversion lab
  pharma_lab_connection_bonus: 0.20,            // +20% reliability with rohypnol suppliers
  pharma_lab_rep_bonus: 8,                      // +8 street rep

  farmacia_visit_cost: 3000,                    // Visit a Tijuana farmacia — benzos & steroids OTC
  farmacia_connection_bonus: 0.15,              // +15% reliability with benzo/steroid suppliers
  farmacia_rep_bonus: 3,                        // +3 street rep (it's just a pharmacy, not a lab)

  // ── Plaza Fee (Arellano-Félix Cartel Tax) ──────────────────
  // You use THEIR border. You pay THEIR tax. Or else.
  plaza_rate: 0.15,                             // 15% of shipment value to the cartel
  plaza_skip_consequences: 'violence' as const, // They WILL find you — this isn't optional

  // ── Mexican Law Enforcement ────────────────────────────────
  // Mordida culture — corruption is the norm, not the exception
  mexican_heat_multiplier: 0.60,   // Heat builds 40% slower (everyone's on the take)
  mexican_case_build_multiplier: 0.3, // Cases build 70% slower

  // ── Source Buy Limits ──────────────────────────────────────
  // Lower minimums than Amsterdam — more accessible, just across the border
  min_buy_quantity: 25,
  max_buy_quantity: 3000,
};

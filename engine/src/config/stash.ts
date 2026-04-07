/**
 * Stash & Property Storage Config
 * Any property (rented or owned) can store drugs. "Stash house" is a protective
 * designation that reduces paper trail and cop discovery chance.
 */

export const STASH_CONFIG = {
  home_drug_case_multiplier: 1.5,   // drugs at non-stash home = 1.5x case strength
  stash_house_case_multiplier: 0.7, // drugs at stash house = 0.7x (no paper trail)
  max_stash_houses_by_ring: {
    street: 1, city: 2, faction: 3, cross_faction: 5, source: 10,
  } as Record<string, number>,
  seizure_protection_per_stash: [0.30, 0.15, 0.10, 0.05, 0.05], // diminishing
  home_search_chance: 0.80,         // 80% cops search your home on arrest
  stash_search_chance: 0.20,        // 20% cops find stash house
  rented_landlord_discovery: 0.05,  // 5%/week landlord finds drugs (non-stash)
  rented_stash_landlord_discovery: 0.01, // 1%/week if designated stash
};

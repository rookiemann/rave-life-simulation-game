/**
 * Daily food configuration — city-specific food costs and hunger mechanics.
 *
 * Food is now a DAILY auto-deduction (every 48 ticks) instead of passive
 * per-tick hunger growth. This makes hunger more event-driven and meaningful:
 *   - Players who can pay eat automatically (hunger decreases)
 *   - Players who can't pay get hungry fast (+8/day)
 *   - Companions who can't pay SMS their boss asking for money
 *   - Jailed/imprisoned players are fed for free
 *   - Homeless players scrounge (0.7x cost)
 *   - Death check at 100 hunger: 8% per daily tick
 */

/** Daily food cost per city (in 1996 dollars — bodega plate, corner store, dollar menu) */
export const DAILY_FOOD_COST: Record<string, number> = {
  detroit: 2,
  houston: 3,
  chicago: 3,
  miami: 3,
  los_angeles: 4,
  new_york: 5,
  amsterdam: 4,
  medellin: 1,
  tijuana: 1,
};

/** City food price multiplier — legacy, kept for /eat route compatibility but eat is auto-deducted */
export const CITY_FOOD_MULTIPLIER: Record<string, number> = {
  detroit: 0.6, houston: 0.8, chicago: 0.9, miami: 1.0, los_angeles: 1.1,
  new_york: 1.3, amsterdam: 1.1, medellin: 0.3, tijuana: 0.3,
};

export const FOOD_CONFIG = {
  daily_tick_interval: 48,      // every 48 ticks = 1 game day
  hunger_on_miss: 8,            // +8 hunger per missed day
  hunger_recovery_on_eat: 2,    // -2 hunger when auto-fed
  homeless_food_mult: 0.7,      // homeless eat cheaper (scrounging)
  jail_fed: true,               // jailed players don't pay
  death_threshold: 100,
  death_chance_per_daily: 0.08, // 8% per daily check at 100 hunger
  companion_boss_tab: false,    // companion asks boss for money, not auto-deducted
};

/**
 * Time-of-day utility — maps real-world hours to game time periods.
 *
 * Since 1 game day = 1 real day, we use the server's local time
 * (or city timezone) to determine the current period.
 *
 * Time periods from game config:
 *   the_dawn:        6-10   (wake up, restock, low activity)
 *   the_setup:       10-14  (dealers position, moderate activity)
 *   the_ramp:        14-18  (afternoon hustle, building energy)
 *   the_evening:     18-22  (prime selling time, parties start)
 *   the_peak:        22-2   (peak demand for party drugs, max prices)
 *   the_after_hours: 2-4    (after-parties, premium prices, high risk)
 *   the_fade:        4-6    (burnout, low everything)
 */

import { TIME_PERIODS, TIME_MODIFIERS, PARTY_DRUGS } from '../config/game.js';
import type { Drug } from '../config/game.js';
import { getHour, isWeekend as clockIsWeekend } from '../sim/sim-clock.js';

export type TimePeriod = keyof typeof TIME_PERIODS;

/**
 * Get the current time period based on hour (0-23).
 */
export function getTimePeriod(hour: number): TimePeriod {
  const h = ((hour % 24) + 24) % 24; // normalize

  if (h >= 6 && h < 10) return 'the_dawn';
  if (h >= 10 && h < 14) return 'the_setup';
  if (h >= 14 && h < 18) return 'the_ramp';
  if (h >= 18 && h < 22) return 'the_evening';
  if (h >= 22 || h < 2) return 'the_peak';
  if (h >= 2 && h < 4) return 'the_after_hours';
  return 'the_fade'; // 4-6
}

/**
 * Get current time period from city's local timezone (or server time if no city).
 */
export function getCurrentTimePeriod(city?: string): TimePeriod {
  return getTimePeriod(getHour(city));
}

/**
 * Get the label for a time period.
 */
export function getTimePeriodLabel(period: TimePeriod): string {
  return TIME_PERIODS[period].label;
}

/**
 * Check if it's a weekend in a city's local timezone (Friday evening through Sunday).
 */
export function isWeekend(cityOrDate?: string | Date): boolean {
  // If a Date object is passed, use legacy behavior
  if (cityOrDate instanceof Date) {
    const day = cityOrDate.getDay();
    if (day === 0 || day === 6) return true;
    if (day === 5 && cityOrDate.getHours() >= 18) return true;
    return false;
  }
  // Otherwise treat as city name and use timezone-aware clock
  return clockIsWeekend(cityOrDate);
}

/**
 * Get the sell price modifier for current time of day + drug type.
 *
 * Party drugs (ecstasy, GHB, ketamine) get boosted at night.
 * All drugs get a premium during after-hours.
 * Weekend nights get an extra multiplier for party drugs.
 */
export function getTimePriceModifier(drugType: string, period?: TimePeriod, weekend?: boolean, city?: string): number {
  const p = period ?? getCurrentTimePeriod(city);
  const isWknd = weekend ?? isWeekend(city);
  const isPartyDrug = PARTY_DRUGS.includes(drugType as Drug);

  let modifier = 1.0;

  switch (p) {
    case 'the_dawn':
      modifier = 0.80; // Low demand
      break;
    case 'the_setup':
      modifier = 0.90; // Building
      break;
    case 'the_ramp':
      modifier = 1.00; // Normal
      break;
    case 'the_evening':
      modifier = isPartyDrug ? 1.15 : 1.05; // Party starting
      break;
    case 'the_peak':
      modifier = isPartyDrug ? 1.35 : 1.10; // Peak hours
      if (isWknd && isPartyDrug) {
        modifier *= TIME_MODIFIERS.weekend_night_party_drugs; // 1.5x weekend party
      }
      break;
    case 'the_after_hours':
      modifier = isPartyDrug ? 1.25 : 1.05; // After-hours premium
      modifier *= TIME_MODIFIERS.after_hours_premium; // 1.2x
      break;
    case 'the_fade':
      modifier = 0.70; // Everything crashes
      break;
  }

  return Math.round(modifier * 100) / 100;
}

/**
 * Get the demand modifier for current time of day.
 * Affects how much demand exists at spots.
 */
export function getTimeDemandModifier(period?: TimePeriod, city?: string): number {
  const p = period ?? getCurrentTimePeriod(city);

  switch (p) {
    case 'the_dawn':     return 0.30;
    case 'the_setup':    return 0.50;
    case 'the_ramp':     return 0.75;
    case 'the_evening':  return 1.00;
    case 'the_peak':     return 1.50;
    case 'the_after_hours': return 1.20;
    case 'the_fade':     return 0.20;
    default:             return 1.00;
  }
}

/**
 * Get the cop activity modifier for current time of day.
 * Cops are more active during certain periods.
 */
export function getCopActivityModifier(period?: TimePeriod, city?: string): number {
  const p = period ?? getCurrentTimePeriod(city);

  switch (p) {
    case 'the_dawn':     return 0.60; // Shift change
    case 'the_setup':    return 0.80;
    case 'the_ramp':     return 1.00;
    case 'the_evening':  return 1.20; // Evening patrols
    case 'the_peak':     return 1.40; // Peak enforcement
    case 'the_after_hours': return 0.90; // Thinner coverage
    case 'the_fade':     return 0.50; // Skeleton crew
    default:             return 1.00;
  }
}

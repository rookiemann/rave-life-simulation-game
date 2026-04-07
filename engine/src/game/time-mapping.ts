/**
 * 90s Time Mapping — maps real wall-clock time to game display time.
 *
 * The game runs in real-time (1:1). The only difference is the era:
 * it's "the 90s." Same month, day, hour, minute — just the vibe.
 *
 * These functions delegate to sim-clock's unified real-time layer.
 */

import { getNow, formatTimeFull, formatTime } from '../sim/sim-clock.js';

/**
 * Get current timestamp. Game time IS real time.
 * @deprecated Use getNow() directly.
 */
export function mapTo90sTime(): number {
  return getNow();
}

/**
 * Format game time for internal logging (no year — it's "the 90s").
 */
export function format90sTime(ms?: number): string {
  if (ms !== undefined) {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, '0');
    // No year — just month-day hour:minute
    return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }
  return formatTimeFull();
}

/**
 * Format game time for player display (no year — just "the 90s").
 */
export function format90sDisplay(): string {
  return formatTime();
}

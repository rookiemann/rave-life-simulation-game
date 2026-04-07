/**
 * Game Clock — unified real-time system.
 *
 * The game runs 1:1 with the real world. Same month, day, hour, minute.
 * The only difference: the year is never shown — it's just "the 90s."
 *
 * Each city has its own timezone. When you're in Miami it's EST,
 * when you're in LA it's PST, Amsterdam is CET, etc.
 *
 * There is ONE clock: the real clock. Date.now() is always correct.
 * City-local times are derived via timezone conversion.
 */

import { CITY_CONFIG } from '../config/cities.js';
import type { City } from '../config/cities.js';

// ── City Timezone Map ────────────────────────────────────

/** Get the IANA timezone string for a city. Falls back to America/New_York. */
export function getCityTimezone(city: string): string {
  return CITY_CONFIG[city as City]?.timezone ?? 'America/New_York';
}

/**
 * Get the current local Date parts for a city using its timezone.
 * Returns { hour, minute, dayOfWeek, month, day } in local time.
 */
export function getCityLocalTime(city?: string): {
  hour: number; minute: number; dayOfWeek: number; month: number; day: number;
} {
  const tz = city ? getCityTimezone(city) : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const now = new Date();
  // Use Intl to get parts in the city's timezone
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric', minute: 'numeric', weekday: 'short',
    month: 'numeric', day: 'numeric',
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '0';
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

  return {
    hour: parseInt(get('hour')) % 24,  // hour12:false can return '24' for midnight in some locales
    minute: parseInt(get('minute')),
    dayOfWeek: weekdayMap[get('weekday')] ?? 0,
    month: parseInt(get('month')) - 1, // 0-indexed like JS Date
    day: parseInt(get('day')),
  };
}

// ── Core Time Functions ─────────────────────────────────

/** Current time in ms. The game clock IS the real clock. */
export function getNow(): number {
  return Date.now();
}

/** Current hour (0-23) in a city's local timezone. */
export function getHour(city?: string): number {
  return getCityLocalTime(city).hour;
}

/** Current day of week (0=Sun, 6=Sat) in a city's local timezone. */
export function getDayOfWeek(city?: string): number {
  return getCityLocalTime(city).dayOfWeek;
}

/** Is it a weekend in the given city? (Fri 18:00+ through Sun) */
export function isWeekend(city?: string): boolean {
  const { hour, dayOfWeek } = getCityLocalTime(city);
  if (dayOfWeek === 0 || dayOfWeek === 6) return true;
  if (dayOfWeek === 5 && hour >= 18) return true;
  return false;
}

// ── Display Formatting (never shows year) ────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** Format for player-facing display: "Mar 13, 02:45 PM" — no year. */
export function formatTime(city?: string): string {
  const t = getCityLocalTime(city);
  const ampm = t.hour >= 12 ? 'PM' : 'AM';
  const h12 = t.hour === 0 ? 12 : t.hour > 12 ? t.hour - 12 : t.hour;
  return `${MONTHS[t.month]} ${t.day}, ${pad(h12)}:${pad(t.minute)} ${ampm}`;
}

/** Format for internal logging: "03-13 14:45" — no year. */
export function formatTimeFull(city?: string): string {
  const t = getCityLocalTime(city);
  return `${pad(t.month + 1)}-${pad(t.day)} ${pad(t.hour)}:${pad(t.minute)}`;
}

/** Format for LLM prompts: "Thursday, March 13th, 2:45 PM" — no year, 90s flavor. */
export function formatTimeForPrompt(city?: string): string {
  const t = getCityLocalTime(city);
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const fullMonths = ['January', 'February', 'March', 'April', 'May', 'June',
                      'July', 'August', 'September', 'October', 'November', 'December'];
  const suffix = (d: number) => {
    if (d >= 11 && d <= 13) return 'th';
    switch (d % 10) { case 1: return 'st'; case 2: return 'nd'; case 3: return 'rd'; default: return 'th'; }
  };
  const ampm = t.hour >= 12 ? 'PM' : 'AM';
  const h12 = t.hour === 0 ? 12 : t.hour > 12 ? t.hour - 12 : t.hour;
  return `${days[t.dayOfWeek]}, ${fullMonths[t.month]} ${t.day}${suffix(t.day)}, ${h12}:${pad(t.minute)} ${ampm}`;
}

// ── Tick Constants ───────────────────────────────────────

export const TICK_DURATION_MS = 30_000;  // 30 seconds per tick
export const TICKS_PER_HOUR = 120;
export const TICKS_PER_DAY = 2880;

// ── Backward-Compatibility Aliases ──────────────────────
// Live server aliases — always use real time (Date.now()).
// These exist so the 100+ existing callers don't need to change.

/** @deprecated Use getHour(city) */
export function getGameHour(): number { return getHour(); }
/** @deprecated Use getDayOfWeek(city) */
export function getGameDayOfWeek(): number { return getDayOfWeek(); }
/** @deprecated Use isWeekend(city) */
export function isGameWeekend(): boolean { return isWeekend(); }
/** @deprecated Use formatTime(city) */
export function formatGameTime(): string { return formatTime(); }
/** @deprecated Use formatTimeFull(city) */
export function formatGameTimeFull(): string { return formatTimeFull(); }
/** @deprecated Use getNow() — game time IS real time */
export function getGameTime(): number { return Date.now(); }
/** @deprecated Use new Date() */
export function getGameDate(): Date { return new Date(); }

// ── Simulation Virtual Clock ─────────────────────────────
// When sim mode is active (patchClock called), time is managed internally
// and advances by TICK_DURATION_MS per tick. When inactive (live server),
// everything falls through to Date.now().

let _simMode = false;
let _simTimeMs = 0;

/** Enable sim mode. Virtual time starts at startMs (default: Date.now()). */
export function patchClock(startMs?: number): void {
  _simMode = true;
  _simTimeMs = startMs ?? Date.now();
}

/** Disable sim mode. All time functions return real time again. */
export function restoreClock(): void {
  _simMode = false;
}

/** Returns true if sim mode is active. */
export function isSimMode(): boolean {
  return _simMode;
}

/** Get current virtual time (sim mode) or real time (live mode). */
export function getVirtualNow(): number {
  return _simMode ? _simTimeMs : Date.now();
}

/** Get current virtual Date. */
export function getVirtualDate(): Date {
  return new Date(getVirtualNow());
}

/** Set virtual time to a specific ms value. Only works in sim mode. */
export function setVirtualTime(ms: number): void {
  if (_simMode) _simTimeMs = ms;
}
export const setSimTime = setVirtualTime;

/** Advance virtual time by one tick (30 seconds). */
export function advanceTick(): void {
  if (_simMode) _simTimeMs += TICK_DURATION_MS;
}
export const advanceSimTick = advanceTick;

/** Advance virtual time by n ticks. */
export function advanceTicks(n: number): void {
  if (_simMode) _simTimeMs += n * TICK_DURATION_MS;
}
export const advanceSimTicks = advanceTicks;

/** Fast-forward virtual time to a specific ms. */
export function fastForwardTo(targetMs: number): void {
  if (_simMode && targetMs > _simTimeMs) _simTimeMs = targetMs;
}
export const fastForwardSimTo = fastForwardTo;

/** Get virtual hour (0-23). Uses sim time in sim mode. */
export function getVirtualHour(): number {
  if (!_simMode) return getHour();
  return new Date(_simTimeMs).getUTCHours();
}

/** Is it a virtual weekend? Uses sim time in sim mode. */
export function isVirtualWeekend(): boolean {
  if (!_simMode) return isWeekend();
  const d = new Date(_simTimeMs).getUTCDay();
  const h = new Date(_simTimeMs).getUTCHours();
  if (d === 0 || d === 6) return true;
  if (d === 5 && h >= 18) return true;
  return false;
}

/** Format virtual time for display. */
export function formatVirtualTime(): string {
  if (!_simMode) return formatTimeFull();
  const d = new Date(_simTimeMs);
  return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export function getSimNow(): number { return getVirtualNow(); }
export function getSimDate(): Date { return getVirtualDate(); }
export function getSimHour(): number { return getVirtualHour(); }
export function isSimWeekend(): boolean { return isVirtualWeekend(); }
export function formatSimTime(): string { return formatVirtualTime(); }

export function simTicksSince(startMs: number): number {
  const now = getVirtualNow();
  return Math.max(0, Math.floor((now - startMs) / TICK_DURATION_MS));
}

export function simDayNumber(startMs: number): number {
  return Math.floor(simTicksSince(startMs) / TICKS_PER_DAY) + 1;
}

// Backward-compat aliases used by live server — these still use real time
export const getRealNow = getNow;

export const GAME_START_MS = Date.now();

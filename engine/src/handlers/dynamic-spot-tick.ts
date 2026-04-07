/**
 * Dynamic Spot Spawner — creates and expires temporary event spots.
 *
 * Temporary spots that appear/vanish based on time, day, and randomness:
 *   - Warehouse Rave: Friday 10PM-Saturday 6AM, ecstasy 2.0x
 *   - House Party: Any night 11PM-3AM, 1.3x mixed
 *   - Pop-Up Rave: Random weeknight, ecstasy 1.8x
 *   - After-Hours Opening: 2AM-10AM, cocaine 1.5x, ecstasy 1.3x
 *   - Fight Night: Venue-scheduled, cocaine 1.5x
 *
 * Called from lifecycle tick every 6 ticks (~3 min).
 */

import * as Q from '../db/queries.js';
import { query as rawQuery, execute } from '../db/sqlite.js';
import { SPOT_TYPE_DEFAULTS } from '../db/spot-templates.js';
import { SPOT_NEIGHBORHOODS } from '../db/spot-templates.js';
import { CITIES, type City } from '../config/game.js';
import { randomUUID } from 'crypto';
import { getHour, getDayOfWeek } from '../sim/sim-clock.js';

// ════════════════════════════════════════════════════════════
// DYNAMIC SPOT TEMPLATES
// ════════════════════════════════════════════════════════════

interface DynamicSpotTemplate {
  name_prefix: string;
  spot_type: string;
  /** Day of week (0=Sunday..6=Saturday), null = any */
  day_of_week: number | null;
  /** Hour range when this can spawn */
  spawn_hour_start: number;
  spawn_hour_end: number;
  /** How many hours the spot lasts */
  duration_hours: number;
  /** Spawn chance per eligible city per tick */
  spawn_chance: number;
  /** Max active per city */
  max_per_city: number;
  /** Multiplier overrides */
  demand_multiplier: number;
  price_multiplier: number;
  heat_multiplier: number;
  max_sell: number;
  preferred_drugs: string[];
  rep_gate: number;
  visibility: string;
  /** If set, only spawn in these cities. null = all cities */
  cities: string[] | null;
}

const DYNAMIC_TEMPLATES: DynamicSpotTemplate[] = [
  // ── US / Universal spots ──────────────────────────────────
  {
    name_prefix: 'Warehouse Rave',
    spot_type: 'warehouse_rave',
    day_of_week: 5,
    spawn_hour_start: 22,
    spawn_hour_end: 23,
    duration_hours: 8,
    spawn_chance: 0.40,
    max_per_city: 1,
    demand_multiplier: 2.0,
    price_multiplier: 1.4,
    heat_multiplier: 0.2,
    max_sell: 100,
    preferred_drugs: ['ecstasy', 'ghb', 'ketamine'],
    rep_gate: 15,
    visibility: 'hidden',
    cities: null,
  },
  {
    name_prefix: 'House Party',
    spot_type: 'house_party',
    day_of_week: null,
    spawn_hour_start: 23,
    spawn_hour_end: 0,
    duration_hours: 4,
    spawn_chance: 0.25,
    max_per_city: 2,
    demand_multiplier: 1.3,
    price_multiplier: 1.2,
    heat_multiplier: 0.4,
    max_sell: 30,
    preferred_drugs: ['ecstasy', 'cocaine', 'marijuana'],
    rep_gate: 5,
    visibility: 'known',
    cities: null,
  },
  {
    name_prefix: 'Pop-Up Rave',
    spot_type: 'rave',
    day_of_week: null,
    spawn_hour_start: 22,
    spawn_hour_end: 23,
    duration_hours: 6,
    spawn_chance: 0.10,
    max_per_city: 1,
    demand_multiplier: 1.8,
    price_multiplier: 1.3,
    heat_multiplier: 0.25,
    max_sell: 80,
    preferred_drugs: ['ecstasy', 'ghb', 'ketamine'],
    rep_gate: 12,
    visibility: 'hidden',
    cities: null,
  },
  {
    name_prefix: 'After-Hours Spot',
    spot_type: 'after_party',
    day_of_week: null,
    spawn_hour_start: 2,
    spawn_hour_end: 3,
    duration_hours: 7,
    spawn_chance: 0.20,
    max_per_city: 1,
    demand_multiplier: 1.5,
    price_multiplier: 1.4,
    heat_multiplier: 0.15,
    max_sell: 40,
    preferred_drugs: ['cocaine', 'ecstasy', 'ketamine'],
    rep_gate: 18,
    visibility: 'hidden',
    cities: null,
  },

  // ── Amsterdam spots ───────────────────────────────────────
  {
    name_prefix: 'Coffee Shop Special',
    spot_type: 'coffee_shop',
    day_of_week: null,
    spawn_hour_start: 10,
    spawn_hour_end: 18,
    duration_hours: 8,
    spawn_chance: 0.30,
    max_per_city: 1,
    demand_multiplier: 1.5,
    price_multiplier: 0.9,  // Cheap — it's Amsterdam
    heat_multiplier: 0.1,   // Basically legal
    max_sell: 50,
    preferred_drugs: ['marijuana'],
    rep_gate: 5,
    visibility: 'known',
    cities: ['amsterdam'],
  },
  {
    name_prefix: 'Red Light District Party',
    spot_type: 'rave',
    day_of_week: null,
    spawn_hour_start: 22,
    spawn_hour_end: 2,
    duration_hours: 6,
    spawn_chance: 0.25,
    max_per_city: 1,
    demand_multiplier: 1.8,
    price_multiplier: 1.3,
    heat_multiplier: 0.15,  // Dutch cops don't care about pills
    max_sell: 80,
    preferred_drugs: ['ecstasy', 'ghb'],
    rep_gate: 10,
    visibility: 'hidden',
    cities: ['amsterdam'],
  },

  // ── Medellín spots ────────────────────────────────────────
  {
    name_prefix: 'Finca Party',
    spot_type: 'house_party',
    day_of_week: null, // weekend filter in logic
    spawn_hour_start: 21,
    spawn_hour_end: 23,
    duration_hours: 8,
    spawn_chance: 0.15,
    max_per_city: 1,
    demand_multiplier: 2.0,
    price_multiplier: 1.5,
    heat_multiplier: 0.1,   // Private estate, no cops
    max_sell: 120,
    preferred_drugs: ['cocaine'],
    rep_gate: 25,
    visibility: 'hidden',
    cities: ['medellin'],
  },
  {
    name_prefix: 'Lab Open Day',
    spot_type: 'warehouse_rave', // reuse type for mechanics
    day_of_week: null, // weekday filter in logic
    spawn_hour_start: 8,
    spawn_hour_end: 16,
    duration_hours: 8,
    spawn_chance: 0.08,
    max_per_city: 1,
    demand_multiplier: 1.5,
    price_multiplier: 0.7,   // Wholesale direct from lab
    heat_multiplier: 0.2,
    max_sell: 200,
    preferred_drugs: ['cocaine'],
    rep_gate: 30,
    visibility: 'hidden',
    cities: ['medellin'],
  },

  // ── Tijuana spots ─────────────────────────────────────────
  {
    name_prefix: 'Border Window',
    spot_type: 'street_corner',
    day_of_week: null,
    spawn_hour_start: 4,
    spawn_hour_end: 8,
    duration_hours: 4,
    spawn_chance: 0.10,
    max_per_city: 1,
    demand_multiplier: 1.3,
    price_multiplier: 0.6,   // Fire sale, gotta move it before shift change
    heat_multiplier: 0.3,
    max_sell: 100,
    preferred_drugs: ['marijuana', 'rohypnol'],
    rep_gate: 15,
    visibility: 'hidden',
    cities: ['tijuana'],
  },
  {
    name_prefix: 'Plaza Cantina Night',
    spot_type: 'bar',
    day_of_week: null,
    spawn_hour_start: 21,
    spawn_hour_end: 23,
    duration_hours: 5,
    spawn_chance: 0.20,
    max_per_city: 1,
    demand_multiplier: 1.5,
    price_multiplier: 1.2,
    heat_multiplier: 0.15,  // Cartel-protected bar, cops stay away
    max_sell: 60,
    preferred_drugs: ['marijuana', 'rohypnol', 'cocaine'],
    rep_gate: 10,
    visibility: 'known',
    cities: ['tijuana'],
  },
];

// ════════════════════════════════════════════════════════════
// MAIN TICK
// ════════════════════════════════════════════════════════════

function getCurrentHour(city?: string): number {
  return getHour(city);
}

function getCurrentDayOfWeek(city?: string): number {
  return getDayOfWeek(city);
}

function isInHourRange(current: number, start: number, end: number): boolean {
  if (start <= end) return current >= start && current < end;
  // Wraps midnight
  return current >= start || current < end;
}

export async function processDynamicSpots(): Promise<void> {
  let spotsExpired = 0;
  let spotsCreated = 0;
  const citiesAffected = new Set<string>();

  // 1. Expire old dynamic spots
  const expireResult = await execute(
    `UPDATE spots SET status = 'closed' WHERE status = 'temporary'
     AND expires_at IS NOT NULL AND expires_at < datetime('now')`
  );
  spotsExpired = (expireResult as any)?.affectedRows ?? 0;

  // 2. Try spawning new dynamic spots (per-city timezone)
  for (const city of CITIES) {
    const hour = getCurrentHour(city);
    const dayOfWeek = getCurrentDayOfWeek(city);

    for (const template of DYNAMIC_TEMPLATES) {
      // City filter — skip templates restricted to other cities
      if (template.cities !== null && !template.cities.includes(city)) continue;

      // Check day of week
      if (template.day_of_week !== null && dayOfWeek !== template.day_of_week) continue;

      // Pop-up raves only on weeknights (Mon-Thu)
      if (template.name_prefix === 'Pop-Up Rave' && (dayOfWeek === 0 || dayOfWeek === 5 || dayOfWeek === 6)) continue;

      // Finca Party: weekends only (Fri-Sun)
      if (template.name_prefix === 'Finca Party' && dayOfWeek >= 1 && dayOfWeek <= 4) continue;

      // Lab Open Day: weekdays only (Mon-Fri)
      if (template.name_prefix === 'Lab Open Day' && (dayOfWeek === 0 || dayOfWeek === 6)) continue;

      // Check spawn hour
      if (!isInHourRange(hour, template.spawn_hour_start, template.spawn_hour_end)) continue;

      // Check max per city
      const active = await rawQuery<any>(
        `SELECT COUNT(*) as cnt FROM spots
         WHERE city = ? AND spot_type = ? AND status = 'temporary'`,
        [city, template.spot_type]
      );
      if ((active[0]?.cnt ?? 0) >= template.max_per_city) continue;

      // Roll spawn chance
      if (Math.random() > template.spawn_chance) continue;

      // Spawn!
      const neighborhoods = SPOT_NEIGHBORHOODS[city as City] ?? ['Downtown'];
      const hood = neighborhoods[Math.floor(Math.random() * neighborhoods.length)];
      const name = `${template.name_prefix} (${hood})`;
      const expiresAt = new Date(Date.now() + template.duration_hours * 3600 * 1000);

      await execute(
        `INSERT INTO spots (id, city, name, spot_type, owner_type, owner_id, venue_id,
          visibility, discovery_rep_min, demand_multiplier, price_multiplier, heat_multiplier,
          max_sell_per_visit, preferred_drugs, cop_presence, rival_presence, security_level,
          status, expires_at)
         VALUES (?, ?, ?, ?, 'world', NULL, NULL,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          'temporary', ?)`,
        [
          randomUUID(), city, name, template.spot_type,
          template.visibility, template.rep_gate,
          template.demand_multiplier, template.price_multiplier, template.heat_multiplier,
          template.max_sell, JSON.stringify(template.preferred_drugs),
          1, // low cop presence
          3, // some rival presence
          template.spot_type === 'warehouse_rave' ? 1 : 0,
          expiresAt,
        ]
      );

      spotsCreated++;
      citiesAffected.add(city);

      // Create intel about the new spot for players in this city
      const players = await rawQuery<any>(
        `SELECT id FROM players WHERE city = ? AND status = 'active' AND is_alive = 1 AND street_reputation >= ?`,
        [city, Math.max(0, template.rep_gate - 5)]
      );

      for (const p of players) {
        // 50% chance each qualifying player hears about it
        if (Math.random() > 0.50) continue;
        try {
          await Q.createIntel({
            player_id: p.id,
            intel_category: 'event_intel',
            intel_type: 'rave_upcoming',
            city,
            title: `${template.name_prefix} tonight`,
            detail: `Word is there's a ${template.name_prefix.toLowerCase()} happening in ${hood}. Good demand expected.`,
            data: JSON.stringify({ spot_type: template.spot_type, neighborhood: hood }),
            source_ring: 'street',
            accuracy: 0.8 + Math.random() * 0.15,
            modifier_value: null,
            expires_at: expiresAt,
          });
        } catch { /* intel is best-effort */ }
      }
    }
  }

  if (spotsCreated > 0 || spotsExpired > 0) {
    console.log(`[spots] created: ${spotsCreated}, expired: ${spotsExpired}, cities: ${[...citiesAffected].join(', ') || 'none'}`);
  }
}

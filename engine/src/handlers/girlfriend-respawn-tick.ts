/**
 * Girlfriend Respawn Tick — monitors and replenishes the girlfriend pool.
 *
 * Two-phase process:
 *   1. Scan: Check each venue's girlfriend population against targets.
 *      If below target, queue a respawn with tier-appropriate delay.
 *   2. Process: Spawn queued respawns whose delay has elapsed.
 *
 * Runs every 60 ticks (~30 min).
 */

import { randomUUID } from 'crypto';
import * as Q from '../db/queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { CITIES } from '../config/cities.js';
import type { City } from '../config/cities.js';
import {
  VENUE_GIRLFRIEND_SPAWNS, CITY_GIRLFRIEND_SPAWNS,
  GIRLFRIEND_TIERS, resolveSpawnCount,
} from '../config/girlfriend.js';
import type { GirlfriendArchetype } from '../config/girlfriend.js';
import { spawnSingleGirlfriend } from '../brain/girlfriend-spawner.js';

/**
 * Scan all venues for girlfriend shortfalls and queue respawns.
 */
export async function scanAndQueueRespawns(): Promise<number> {
  let queued = 0;

  // Get all open venues
  const venues = await rawQuery<any>(
    `SELECT id, city, venue_type, name, venue_subtype FROM venues WHERE status = 'open'`,
    []
  );

  // Map venue to hierarchy template
  let venueTemplateMap: Map<string, string>;
  try {
    const { ALL_NAMED_VENUES } = await import('../config/venues.js');
    venueTemplateMap = new Map<string, string>();
    for (const [, venueDefs] of Object.entries(ALL_NAMED_VENUES)) {
      for (const v of venueDefs as any[]) {
        venueTemplateMap.set(`${v.city}:${v.name}`, v.hierarchy_template);
      }
    }
  } catch {
    venueTemplateMap = new Map();
  }

  for (const venue of venues) {
    const templateKey = `${venue.city}:${venue.name}`;
    const template = venueTemplateMap.get(templateKey) ?? venue.venue_subtype ?? venue.venue_type;
    const targetSpawns = VENUE_GIRLFRIEND_SPAWNS[template];
    if (!targetSpawns || targetSpawns.length === 0) continue;

    // Count current alive girlfriends at this venue
    const currentGfs = await rawQuery<any>(
      `SELECT girlfriend_tier, COUNT(*) as cnt
       FROM agents
       WHERE venue_id = ? AND agent_type = 'girlfriend' AND status = 'active'
       GROUP BY girlfriend_tier`,
      [venue.id]
    );
    const currentByTier = new Map<number, number>();
    for (const row of currentGfs) {
      currentByTier.set(row.girlfriend_tier, row.cnt);
    }

    // Check pending respawns for this venue
    const pendingCount = await rawQuery<any>(
      `SELECT archetype, tier, COUNT(*) as cnt
       FROM girlfriend_respawn_queue
       WHERE venue_id = ? AND spawned = FALSE
       GROUP BY archetype, tier`,
      [venue.id]
    );
    const pendingByKey = new Map<string, number>();
    for (const row of pendingCount) {
      pendingByKey.set(`${row.archetype}:${row.tier}`, row.cnt);
    }

    for (const spawn of targetSpawns) {
      const targetCount = resolveSpawnCount(spawn.count);
      const current = currentByTier.get(spawn.tier) ?? 0;
      const pending = pendingByKey.get(`${spawn.archetype}:${spawn.tier}`) ?? 0;
      const deficit = targetCount - current - pending;

      if (deficit <= 0) continue;

      // Queue respawns with tier-appropriate delays
      const tierCfg = GIRLFRIEND_TIERS[spawn.tier];
      const delayRange = tierCfg?.respawn_delay_days ?? [1, 2];

      for (let i = 0; i < deficit; i++) {
        const delayDays = delayRange[0] + Math.random() * (delayRange[1] - delayRange[0]);
        const delayMs = delayDays * 24 * 60 * 60 * 1000;
        const scheduledAt = new Date(Date.now() + delayMs);

        await rawQuery(
          `INSERT INTO girlfriend_respawn_queue (id, venue_id, city, archetype, tier, scheduled_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [randomUUID(), venue.id, venue.city, spawn.archetype, spawn.tier,
           scheduledAt.toISOString().slice(0, 19).replace('T', ' ')]
        );
        queued++;
      }
    }
  }

  // Also check city-level spawns (socialites, overseas, heiress)
  for (const city of CITIES) {
    const citySpawns = CITY_GIRLFRIEND_SPAWNS[city] ?? CITY_GIRLFRIEND_SPAWNS._default ?? [];
    for (const spawn of citySpawns) {
      const currentCount = await rawQuery<any>(
        `SELECT COUNT(*) as cnt FROM agents
         WHERE city = ? AND agent_type = 'girlfriend' AND girlfriend_tier = ? AND status = 'active'
         AND venue_id IS NULL`,
        [city, spawn.tier]
      );
      const pending = await rawQuery<any>(
        `SELECT COUNT(*) as cnt FROM girlfriend_respawn_queue
         WHERE city = ? AND venue_id IS NULL AND tier = ? AND spawned = FALSE`,
        [city, spawn.tier]
      );

      const current = currentCount[0]?.cnt ?? 0;
      const pendingNum = pending[0]?.cnt ?? 0;
      const deficit = spawn.count - current - pendingNum;

      if (deficit <= 0) continue;

      const tierCfg = GIRLFRIEND_TIERS[spawn.tier];
      const delayRange = tierCfg?.respawn_delay_days ?? [7, 14];

      for (let i = 0; i < deficit; i++) {
        const delayDays = delayRange[0] + Math.random() * (delayRange[1] - delayRange[0]);
        const scheduledAt = new Date(Date.now() + delayDays * 24 * 60 * 60 * 1000);

        await rawQuery(
          `INSERT INTO girlfriend_respawn_queue (id, venue_id, city, archetype, tier, scheduled_at)
           VALUES (?, NULL, ?, ?, ?, ?)`,
          [randomUUID(), city, spawn.archetype, spawn.tier,
           scheduledAt.toISOString().slice(0, 19).replace('T', ' ')]
        );
        queued++;
      }
    }
  }

  return queued;
}

/**
 * Process the respawn queue — spawn girlfriends whose delay has elapsed.
 */
export async function processGirlfriendRespawnQueue(): Promise<number> {
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  const pending = await rawQuery<any>(
    `SELECT * FROM girlfriend_respawn_queue
     WHERE spawned = FALSE AND scheduled_at <= ?
     ORDER BY scheduled_at ASC LIMIT 10`,
    [now]
  );

  if (pending.length === 0) return 0;

  let spawned = 0;

  for (const entry of pending) {
    try {
      if (entry.venue_id) {
        // Get venue name for backstory generation
        const venues = await rawQuery<any>(
          `SELECT name FROM venues WHERE id = ?`, [entry.venue_id]
        );
        const venueName = venues[0]?.name ?? null;
        await spawnSingleGirlfriend(
          entry.archetype as GirlfriendArchetype,
          entry.tier,
          entry.city as City,
          entry.venue_id,
          venueName,
        );
      } else {
        // City-level spawn (no venue)
        await spawnSingleGirlfriend(
          entry.archetype as GirlfriendArchetype,
          entry.tier,
          entry.city as City,
        );
      }

      // Mark as spawned
      await rawQuery(
        `UPDATE girlfriend_respawn_queue SET spawned = TRUE WHERE id = ?`,
        [entry.id]
      );
      spawned++;
    } catch {
      // Spawn failed — will retry next tick
    }
  }

  return spawned;
}

/**
 * Main respawn tick — scan + process.
 */
export async function processGirlfriendRespawnTick(): Promise<void> {
  const queued = await scanAndQueueRespawns();
  const spawned = await processGirlfriendRespawnQueue();

  if (queued > 0 || spawned > 0) {
    console.log(`[girlfriend] respawn: ${queued} queued, ${spawned} spawned`);
  }
}

/**
 * Resolve Past-Due Events — called on game resume.
 *
 * When the game resumes at a later time than when it stopped,
 * anything with a deadline that has passed gets resolved immediately:
 * travel arrivals, shipping deliveries, prison releases, expired intel/spots.
 */

import { getPool } from '../db/sqlite.js';
import { format90sTime } from './time-mapping.js';
import { DRUGS, type Drug } from '../config/drugs.js';
import { randomUUID } from 'crypto';

export async function resolvePastDue(gameTimeMs: number): Promise<void> {
  const pool = getPool();
  const gameTime = new Date(gameTimeMs);
  const timeStr = format90sTime(gameTimeMs);

  console.log(`  [resolve] Resolving past-due events for ${timeStr}...`);

  // ── Travel: complete all in-transit trips past arrival time ──
  const [travelResult] = await pool.query(
    `UPDATE travel SET status = 'arrived'
     WHERE status = 'in_transit' AND arrives_at <= ?`,
    [gameTime]
  ) as any;
  if (travelResult.affectedRows > 0) {
    // Update players who were traveling — set them to their destination city
    const [travelers] = await pool.query(
      `SELECT t.player_id, t.to_city
       FROM travel t
       WHERE t.status = 'arrived'
         AND t.arrives_at <= ?`,
      [gameTime]
    ) as any;

    for (const t of travelers) {
      await pool.query(
        `UPDATE players SET city = ? WHERE id = ?`,
        [t.to_city, t.player_id]
      );
    }
    console.log(`    Travel: ${travelResult.affectedRows} trips completed, ${travelers.length} players arrived`);
  }

  // ── Shipping: deliver all in-transit shipments past arrival time ──
  const [shipResult] = await pool.query(
    `UPDATE shipping SET status = 'delivered'
     WHERE status = 'in_transit' AND arrives_at <= ?`,
    [gameTime]
  ) as any;
  if (shipResult.affectedRows > 0) {
    // Add shipped drugs to player inventory
    const [shipments] = await pool.query(
      `SELECT player_id, drug_type, quantity
       FROM shipping
       WHERE status = 'delivered' AND arrives_at <= ?`,
      [gameTime]
    ) as any;

    for (const s of shipments) {
      try {
        const drugConfig = DRUGS[s.drug_type as Drug];
        const unit = drugConfig?.unit ?? 'unit';
        // Insert new inventory row for delivered shipment
        await pool.query(
          `INSERT INTO player_inventory (id, player_id, drug_type, quantity, unit, buy_price_per_unit)
           VALUES (?, ?, ?, ?, ?, 0.00)`,
          [randomUUID(), s.player_id, s.drug_type, s.quantity, unit]
        );
      } catch { /* inventory insert may fail, non-critical */ }
    }
    console.log(`    Shipping: ${shipResult.affectedRows} deliveries completed`);
  }

  // ── Prison: release inmates whose sentence has ended ──
  const [prisonResult] = await pool.query(
    `UPDATE players SET status = 'active'
     WHERE status IN ('in_jail', 'in_prison')
       AND prison_sentence_ends IS NOT NULL
       AND prison_sentence_ends <= ?`,
    [gameTime]
  ) as any;
  if (prisonResult.affectedRows > 0) {
    console.log(`    Prison: ${prisonResult.affectedRows} players released`);
  }

  // Resolve prison cases too
  const [caseResult] = await pool.query(
    `UPDATE prison_cases SET stage = 'resolved', outcome = 'convicted'
     WHERE stage != 'resolved'
       AND sentence_end IS NOT NULL
       AND sentence_end <= ?`,
    [gameTime]
  ) as any;
  if (caseResult.affectedRows > 0) {
    console.log(`    Cases: ${caseResult.affectedRows} cases resolved`);
  }

  // ── Street Intel: clean expired entries ──
  const [intelResult] = await pool.query(
    `DELETE FROM street_intel WHERE expires_at <= ?`,
    [gameTime]
  ) as any;
  if (intelResult.affectedRows > 0) {
    console.log(`    Intel: ${intelResult.affectedRows} expired entries cleaned`);
  }

  // ── Spots: close expired temporary spots ──
  const [spotResult] = await pool.query(
    `UPDATE spots SET status = 'closed'
     WHERE status = 'temporary'
       AND expires_at IS NOT NULL
       AND expires_at <= ?`,
    [gameTime]
  ) as any;
  if (spotResult.affectedRows > 0) {
    console.log(`    Spots: ${spotResult.affectedRows} temporary spots closed`);
  }

  // ── City Events: expire old events ──
  try {
    const [eventResult] = await pool.query(
      `DELETE FROM city_events
       WHERE ends_at IS NOT NULL
         AND ends_at <= ?`,
      [gameTime]
    ) as any;
    if (eventResult.affectedRows > 0) {
      console.log(`    Events: ${eventResult.affectedRows} city events expired`);
    }
  } catch { /* city_events table may have different schema */ }

  console.log(`  [resolve] Past-due resolution complete`);
}

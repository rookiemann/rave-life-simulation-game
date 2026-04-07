/**
 * Spot Reputation Engine — D19: Community/Spot Reputation
 *
 * Per-spot, per-player reputation (0-100, starts 50).
 * Clean dealing builds rep, violence destroys it.
 * Reputation affects demand and cop tips.
 */

import { query, execute } from '../db/sqlite.js';
import { randomUUID } from 'crypto';
import { simLogger } from '../sim/sim-logger.js';

export const SPOT_REP = {
  clean_deal_gain: 1,          // +1 per sale
  clean_deal_daily_cap: 3,     // max +3/day per spot
  robbery_penalty: -10,
  hit_penalty: -20,
  loud_arrest_penalty: -15,
  drift_rate: 0.5,             // reputation drifts toward 50 at 0.5/day

  // Reputation effects
  thresholds: {
    high:   { min: 70, demand_mod: 1.10, cop_tip_chance: -0.20 },
    neutral: { min: 50, demand_mod: 1.00, cop_tip_chance: 0.00 },
    low:    { min: 30, demand_mod: 0.90, cop_tip_chance: 0.15 },
    hostile: { min: 0,  demand_mod: 0.75, cop_tip_chance: 0.30 },
  },
};

export async function getSpotReputation(spotId: string, playerId: string): Promise<number> {
  const rows = await query<{ reputation: number }>(
    'SELECT reputation FROM spot_reputation WHERE spot_id = ? AND player_id = ?',
    [spotId, playerId]
  );
  return rows[0]?.reputation ?? 50;
}

export async function adjustSpotReputation(spotId: string, playerId: string, delta: number): Promise<void> {
  simLogger.tickCounters.spotReputationChanges++;
  const id = randomUUID();
  await execute(
    `INSERT INTO spot_reputation (id, spot_id, player_id, reputation, last_updated)
     VALUES (?, ?, ?, MIN(100, MAX(0, 50 + ?)), datetime('now'))
     ON CONFLICT(spot_id, player_id) DO UPDATE SET
       reputation = MIN(100, MAX(0, reputation + ?)),
       last_updated = datetime('now')`,
    [id, spotId, playerId, delta, delta]
  );
}

export async function recordCleanDeal(spotId: string, playerId: string): Promise<void> {
  const id = randomUUID();
  // Check daily cap
  const today = await query<{ cnt: number }>(
    `SELECT clean_deals as cnt FROM spot_reputation WHERE spot_id = ? AND player_id = ? AND DATE(last_updated) = date('now')`,
    [spotId, playerId]
  );
  const todayCount = today[0]?.cnt ?? 0;
  if (todayCount >= SPOT_REP.clean_deal_daily_cap) return;

  await execute(
    `INSERT INTO spot_reputation (id, spot_id, player_id, reputation, clean_deals, last_updated)
     VALUES (?, ?, ?, 51, 1, datetime('now'))
     ON CONFLICT(spot_id, player_id) DO UPDATE SET
       reputation = MIN(100, reputation + ?),
       clean_deals = clean_deals + 1,
       last_updated = datetime('now')`,
    [id, spotId, playerId, SPOT_REP.clean_deal_gain]
  );
}

export function getReputationModifiers(reputation: number): { demand_mod: number; cop_tip_chance: number } {
  if (reputation >= 70) return SPOT_REP.thresholds.high;
  if (reputation >= 50) return SPOT_REP.thresholds.neutral;
  if (reputation >= 30) return SPOT_REP.thresholds.low;
  return SPOT_REP.thresholds.hostile;
}

/** Decay all spot reputations toward 50 (communities forget slowly) */
export async function decaySpotReputations(): Promise<void> {
  // Move reputations toward 50
  await execute(
    `UPDATE spot_reputation SET
       reputation = CASE
         WHEN reputation > 50 THEN MAX(50, reputation - ?)
         WHEN reputation < 50 THEN MIN(50, reputation + ?)
         ELSE reputation
       END,
       last_updated = datetime('now')
     WHERE reputation != 50`,
    [SPOT_REP.drift_rate, SPOT_REP.drift_rate]
  );
}

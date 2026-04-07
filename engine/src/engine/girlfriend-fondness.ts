/**
 * Girlfriend Fondness Engine — tracks per-player affinity with girlfriend agents.
 * Fondness builds through interactions and lowers tier gates.
 */
import * as Q from '../db/queries.js';
import { GIRLFRIEND_FONDNESS } from '../config/girlfriend.js';
import { query, execute } from '../db/sqlite.js';
import { randomUUID } from 'crypto';

export interface FondnessRecord {
  id: string;
  girlfriend_id: string;
  player_id: string;
  fondness: number;
  interaction_count: number;
  last_interaction_at: Date | null;
}

/**
 * Get fondness between a player and a girlfriend.
 */
export async function getFondness(girlfriendId: string, playerId: string): Promise<number> {
  const rows = await query<FondnessRecord>(
    'SELECT fondness FROM girlfriend_fondness WHERE girlfriend_id = ? AND player_id = ?',
    [girlfriendId, playerId]
  );
  return rows.length > 0 ? rows[0].fondness : 0;
}

/**
 * Get all fondness records for a girlfriend (shows who's interested in her).
 */
export async function getGirlfriendAdmirers(girlfriendId: string): Promise<FondnessRecord[]> {
  return query<FondnessRecord>(
    'SELECT * FROM girlfriend_fondness WHERE girlfriend_id = ? AND fondness > 0 ORDER BY fondness DESC',
    [girlfriendId]
  );
}

/**
 * Get all girls a player has fondness with (shows who he's been building with).
 */
export async function getPlayerFondnesses(playerId: string): Promise<FondnessRecord[]> {
  return query<FondnessRecord>(
    'SELECT * FROM girlfriend_fondness WHERE player_id = ? AND fondness > 0 ORDER BY fondness DESC',
    [playerId]
  );
}

/**
 * Increase fondness between a player and girlfriend.
 */
export async function addFondness(
  girlfriendId: string,
  playerId: string,
  amount: number,
  _interactionType?: string,
): Promise<number> {
  const existing = await query<FondnessRecord>(
    'SELECT * FROM girlfriend_fondness WHERE girlfriend_id = ? AND player_id = ?',
    [girlfriendId, playerId]
  );

  const max = GIRLFRIEND_FONDNESS.max;
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

  if (existing.length > 0) {
    const newFondness = Math.min(max, existing[0].fondness + amount);
    await execute(
      `UPDATE girlfriend_fondness
       SET fondness = ?, interaction_count = interaction_count + 1, last_interaction_at = ?
       WHERE girlfriend_id = ? AND player_id = ?`,
      [newFondness, now, girlfriendId, playerId]
    );
    return newFondness;
  } else {
    const id = randomUUID();
    await execute(
      `INSERT INTO girlfriend_fondness (id, girlfriend_id, player_id, fondness, interaction_count, last_interaction_at)
       VALUES (?, ?, ?, ?, 1, ?)`,
      [id, girlfriendId, playerId, Math.min(max, amount), now]
    );
    return Math.min(max, amount);
  }
}

/**
 * Get the fondness level label for a given fondness score.
 */
export function getFondnessLevel(fondness: number): 'cold' | 'warm' | 'interested' | 'eager' | 'devoted' {
  const t = GIRLFRIEND_FONDNESS.thresholds;
  if (fondness >= t.devoted) return 'devoted';
  if (fondness >= t.eager) return 'eager';
  if (fondness >= t.interested) return 'interested';
  if (fondness >= t.warm) return 'warm';
  return 'cold';
}

/**
 * Get tier gate discount based on fondness.
 * Returns a fraction (0-0.40) to reduce the attractiveness threshold.
 */
export function getTierGateDiscount(fondness: number): number {
  const level = getFondnessLevel(fondness);
  return GIRLFRIEND_FONDNESS.tier_gate_discount[level];
}

/**
 * Check if fondness can bridge a tier gap.
 * Returns true if the player is within max_tier_bridge tiers below required
 * AND has enough fondness to get a meaningful discount.
 */
export function canFondnessBridgeTier(
  playerMaxTier: number,
  requiredTier: number,
  fondness: number,
): boolean {
  const tierGap = requiredTier - playerMaxTier;
  if (tierGap <= 0) return true; // already qualifies
  if (tierGap > GIRLFRIEND_FONDNESS.max_tier_bridge) return false; // too far
  return fondness >= GIRLFRIEND_FONDNESS.thresholds.eager; // need eager+ to bridge
}

/**
 * Decay all fondness records that haven't had interaction recently.
 * Called from decay tick.
 */
export async function decayAllFondness(): Promise<number> {
  const decayRate = GIRLFRIEND_FONDNESS.decay_per_day / 48; // 48 ticks/day
  // Decay fondness that hasn't been interacted with in the last 24 hours
  await execute(
    `UPDATE girlfriend_fondness
     SET fondness = MAX(0, fondness - ?)
     WHERE fondness > 0
     AND (last_interaction_at IS NULL OR last_interaction_at < datetime('now', '-1 days'))`,
    [decayRate]
  );
  // Clean up zero-fondness records older than 7 days
  await execute(
    `DELETE FROM girlfriend_fondness WHERE fondness <= 0 AND created_at < datetime('now', '-7 days')`,
    []
  );
  return 0;
}

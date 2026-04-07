/**
 * Bounty Tick — D3 Part C: Bounty system.
 *
 * Runs every 60 ticks (~30 min). Manages leaderboard bounties,
 * hitman acceptance of contracts, and bounty expiry.
 */

import * as Q from '../db/queries.js';
import { query, execute } from '../db/sqlite.js';
import { randomUUID } from 'crypto';
import { BOUNTY_CONFIG } from '../config/endgame.js';

export async function processBountyTick(): Promise<void> {
  let placed = 0;
  let accepted = 0;
  let expired = 0;

  // Part 1: Leaderboard bounties — auto-refresh for top 3
  try {
    const leaderboard = await Q.getLeaderboard(3);

    for (const lb of BOUNTY_CONFIG.leaderboard_bounties) {
      const player = leaderboard[lb.rank - 1];
      if (!player || !player.is_alive) continue;

      // Check if there's already an active rival bounty on this player
      const existing = await query<any>(
        `SELECT * FROM bounties WHERE target_player_id = ? AND source_type = 'rival' AND status = 'active'`,
        [player.id]
      );

      if (existing.length === 0) {
        await execute(
          `INSERT INTO bounties (id, target_player_id, source_type, bounty_amount, status, expires_at)
           VALUES (?, ?, 'rival', ?, 'active', datetime('now', '+' || ? || ' days'))`,
          [randomUUID(), player.id, lb.amount, BOUNTY_CONFIG.default_expiry_days]
        );
        placed++;
      } else {
        // Check if expired and needs refresh
        const bounty = existing[0];
        const ageMs = Date.now() - new Date(bounty.created_at).getTime();
        const ageDays = ageMs / (24 * 3600_000);
        if (ageDays >= BOUNTY_CONFIG.leaderboard_refresh_days) {
          // Refresh bounty
          await execute(
            `UPDATE bounties SET bounty_amount = ?, created_at = datetime('now'),
             expires_at = datetime('now', '+' || ? || ' days') WHERE id = ?`,
            [lb.amount, BOUNTY_CONFIG.default_expiry_days, bounty.id]
          );
        }
      }
    }
  } catch { /* non-critical */ }

  // Part 2: Hitman acceptance — active bounties may attract hitmen
  try {
    const activeBounties = await query<any>(
      `SELECT * FROM bounties WHERE status = 'active'`
    );

    for (const bounty of activeBounties) {
      const target = await Q.getPlayer(bounty.target_player_id);
      if (!target || !target.is_alive || target.status === 'in_jail' || target.status === 'in_prison') continue;

      // Find hitmen in target's city
      const hitmen = await Q.getAgentsByArchetypeInCity('hitman', target.city ?? '');

      for (const hitman of hitmen) {
        if (hitman.status !== 'active') continue;

        // Check if hitman already has an active hit on this target
        const activeHit = await query<any>(
          `SELECT id FROM hits WHERE target_id = ? AND hitman_id = ? AND status IN ('pending','in_progress')`,
          [target.id, hitman.id]
        );
        if (activeHit.length > 0) continue;

        // Daily chance (scaled to tick frequency — 60 ticks = ~30 min, so ~48 checks/day)
        const perTickChance = BOUNTY_CONFIG.hitman_accept_chance_per_day / 48;
        if (Math.random() < perTickChance) {
          // Hitman accepts the bounty contract
          try {
            await execute(
              `INSERT INTO hits (id, orderer_id, target_id, hitman_id, cost, success_prob, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 'pending', datetime('now'))`,
              [randomUUID(), bounty.source_id ?? target.id, target.id, hitman.id, bounty.bounty_amount, 0.50]
            );
            accepted++;

            // Notify target via companion
            if (target.companion_id) {
              await Q.sendMessage(target.companion_id, 'agent', target.id, 'player',
                `Word on the street — there's a contract out on you. $${bounty.bounty_amount}. Watch your back.`);
            }
          } catch { /* non-critical — hit table might not have all columns */ }
          break; // only one hitman per bounty per tick
        }
      }
    }
  } catch { /* non-critical */ }

  // Part 3: Expire old bounties
  try {
    const result = await execute(
      `UPDATE bounties SET status = 'expired' WHERE status = 'active' AND expires_at < datetime('now')`
    );
    expired = (result as any)?.affectedRows ?? 0;
  } catch { /* non-critical */ }

  if (placed > 0 || accepted > 0 || expired > 0) {
    console.log(`[bounty] ${placed} placed, ${accepted} accepted by hitmen, ${expired} expired.`);
    try {
      const { simLogger } = await import('../sim/sim-logger.js');
      simLogger.tickCounters.bountiesPlaced += placed;
      simLogger.tickCounters.bountiesAccepted += accepted;
      simLogger.tickCounters.bountiesExpired += expired;
      simLogger.logBounty({ type: 'tick_summary', amount: placed + accepted + expired, source: `placed:${placed} accepted:${accepted} expired:${expired}` });
    } catch {}
  }
}

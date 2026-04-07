/**
 * Cartel Tribute Tick — D3 Part B: Cartel tribute demands.
 *
 * Runs every 120 ticks (~1 hour). Manages tribute obligations for
 * players buying from Tier 4-5 suppliers. Tracks debt, sends warnings,
 * and triggers enforcer events for delinquent players.
 */

import * as Q from '../db/queries.js';
import { query, execute } from '../db/sqlite.js';
import { randomUUID } from 'crypto';
import { CARTEL_TRIBUTE } from '../config/endgame.js';

export async function processCartelTributes(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let warnings = 0;
  let enforcements = 0;

  for (const p of players) {
    if (!p.is_alive || p.status === 'in_jail' || p.status === 'in_prison') continue;

    // Get active tributes
    const tributes = await query<any>(
      `SELECT * FROM cartel_tributes WHERE player_id = ? AND status != 'hostile'`,
      [p.id]
    );

    for (const trib of tributes) {
      const daysSincePayment = trib.last_paid
        ? (Date.now() - new Date(trib.last_paid).getTime()) / (24 * 3600_000)
        : (Date.now() - new Date(trib.created_at).getTime()) / (24 * 3600_000);

      if (Number(trib.debt) <= 0) continue;

      // Check delinquency
      if (daysSincePayment >= CARTEL_TRIBUTE.delinquent_days && trib.status === 'active') {
        // Mark delinquent
        await execute(
          `UPDATE cartel_tributes SET status = 'delinquent' WHERE id = ?`,
          [trib.id]
        );

        // Send warning
        if (p.companion_id) {
          try {
            await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
              CARTEL_TRIBUTE.warning_sms);
          } catch { /* non-critical */ }
        }
        warnings++;
      }

      // Enforcer event — 48h after delinquent
      if (trib.status === 'delinquent') {
        const hoursSinceDelinquent = daysSincePayment * 24 - CARTEL_TRIBUTE.delinquent_days * 24;

        if (hoursSinceDelinquent >= CARTEL_TRIBUTE.enforcer_delay_hours) {
          // Enforcer action — cash/inventory seizure
          const cashSeizure = Math.floor(p.cash_dirty * CARTEL_TRIBUTE.enforcer_cash_seizure_pct);
          if (cashSeizure > 0) {
            await execute(
              `UPDATE players SET cash_dirty = MAX(0, cash_dirty - ?) WHERE id = ?`,
              [cashSeizure, p.id]
            );
          }

          // Heat from enforcer visit
          await Q.adjustHeat(p.id, 5, p.city ?? undefined);

          // Notify
          if (p.companion_id) {
            try {
              await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
                `The cartel sent collectors. They took $${cashSeizure} and said next time it won't be just money. Pay what you owe.`);
            } catch { /* non-critical */ }
          }

          // Repeated delinquency → hostile
          if (hoursSinceDelinquent >= CARTEL_TRIBUTE.enforcer_delay_hours * 2) {
            await execute(
              `UPDATE cartel_tributes SET status = 'hostile' WHERE id = ?`,
              [trib.id]
            );

            if (p.companion_id) {
              try {
                await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
                  CARTEL_TRIBUTE.hostile_sms);
              } catch { /* non-critical */ }
            }

            // Place cartel bounty
            const bountyAmount = Math.min(
              100_000,
              Math.max(20_000, Math.floor(Number(trib.debt) * 2))
            );
            await execute(
              `INSERT INTO bounties (id, target_player_id, source_type, bounty_amount, status, expires_at)
               VALUES (?, ?, 'cartel', ?, 'active', datetime('now', '+30 days'))`,
              [randomUUID(), p.id, bountyAmount]
            );
          }

          enforcements++;
        }
      }
    }
  }

  if (warnings > 0 || enforcements > 0) {
    console.log(`[cartel-tribute] ${warnings} warnings, ${enforcements} enforcements.`);
    try {
      const { simLogger } = await import('../sim/sim-logger.js');
      simLogger.tickCounters.cartelTributesDemanded += warnings;
      simLogger.tickCounters.cartelEnforcerVisits += enforcements;
      simLogger.logCartelTribute({ type: 'tick_summary', status: `${warnings} warnings, ${enforcements} enforcements` });
    } catch {}
  }
}

/**
 * Create a tribute obligation when player buys from Tier 4-5 supplier.
 * Called from buy route.
 */
export async function checkTributeObligation(
  playerId: string,
  supplierTier: number,
  purchaseAmount: number,
  city: string,
): Promise<void> {
  if (!CARTEL_TRIBUTE.trigger_supplier_tiers.includes(supplierTier)) return;

  // Determine cartel based on city
  const cartelName = getCartelForCity(city);
  if (!cartelName) return;

  // Check if tribute already exists
  const existing = await query<any>(
    `SELECT * FROM cartel_tributes WHERE player_id = ? AND cartel = ? AND status != 'hostile'`,
    [playerId, cartelName]
  );

  const tributePct = CARTEL_TRIBUTE.tribute_pct_min +
    Math.random() * (CARTEL_TRIBUTE.tribute_pct_max - CARTEL_TRIBUTE.tribute_pct_min);

  if (existing.length === 0) {
    // Create new tribute
    const debt = Math.floor(purchaseAmount * tributePct);
    await execute(
      `INSERT INTO cartel_tributes (id, player_id, cartel, tribute_pct, debt, status)
       VALUES (?, ?, ?, ?, ?, 'active')`,
      [randomUUID(), playerId, cartelName, tributePct, debt]
    );
  } else {
    // Add to existing debt
    const debt = Math.floor(purchaseAmount * Number(existing[0].tribute_pct));
    await execute(
      `UPDATE cartel_tributes SET debt = debt + ? WHERE id = ?`,
      [debt, existing[0].id]
    );
  }
}

function getCartelForCity(city: string): string | null {
  const map: Record<string, string> = {
    medellin: 'Medellin Cartel',
    tijuana: 'Tijuana Cartel',
    amsterdam: 'Dutch Syndicate',
  };
  return map[city?.toLowerCase()] ?? null;
}

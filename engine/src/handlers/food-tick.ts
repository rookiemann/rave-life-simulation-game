/**
 * Food Tick — Daily auto-deduction handler.
 *
 * Runs every 48 ticks (1 game day). Replaces passive per-tick hunger growth
 * with a meaningful daily food cost based on city prices.
 *
 * Logic:
 *   1. Skip jailed/imprisoned players (they're fed)
 *   2. Calculate city-specific food cost (homeless = 0.7x)
 *   3. If player can pay: deduct (dirty first), hunger resets to 0 (fed = healthy)
 *   4. If companion can't pay: SMS boss asking for money (no auto-deduct)
 *   5. If can't pay at all: hunger += 8
 *   6. At hunger 100: 8% death chance per daily check
 */

import * as Q from '../db/queries.js';
import type { Player } from '../db/models.js';
import { DAILY_FOOD_COST, FOOD_CONFIG } from '../config/food.js';
import { killPlayer } from './death-tick.js';
import { simLogger } from '../sim/sim-logger.js';

// Cooldown tracking for companion food SMS (max 1 per 30 min per companion)
const companionFoodNudgeSent = new Map<string, number>();
const FOOD_NUDGE_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes
const FOOD_NUDGE_CLEANUP_MS = 2 * 60 * 60 * 1000; // Purge entries older than 2 hours

export async function processDailyFood(): Promise<void> {
  // Purge stale cooldown entries to prevent memory leak
  const now = Date.now();
  for (const [key, ts] of companionFoodNudgeSent) {
    if (now - ts > FOOD_NUDGE_CLEANUP_MS) companionFoodNudgeSent.delete(key);
  }

  const players = await Q.getAlivePlayers();
  let fed = 0;
  let hungry = 0;
  let deaths = 0;

  for (const p of players) {
    if (!p.is_alive) continue;

    // Skip incarcerated — they're fed in jail/prison
    if (p.status === 'in_jail' || p.status === 'in_prison') continue;

    // Skip dead/traveling/other non-active states (probation still needs food)
    if (p.status !== 'active' && p.status !== 'probation') continue;

    const city = p.city ?? '';
    const baseCost = DAILY_FOOD_COST[city] ?? 5;
    const isHomeless = (p.lifestyle_tier as string) === 'homeless' ||
                       (p.housing_source as string) === 'homeless';
    const cost = isHomeless
      ? Math.round(baseCost * FOOD_CONFIG.homeless_food_mult)
      : baseCost;

    const totalCash = p.cash_dirty + p.cash_clean;

    if (totalCash >= cost) {
      // Can afford — deduct (dirty first)
      const dirtyPay = Math.min(p.cash_dirty, cost);
      const cleanPay = cost - dirtyPay;
      await Q.adjustCash(p.id, -dirtyPay, -cleanPay);
      await Q.logCashFlow(p.id, 'food', -cost, `daily food${isHomeless ? ' (homeless)' : ''}`, city);

      // The day you can eat is the day you're back to normal — hunger resets to 0
      const currentHunger = p.hunger ?? 0;
      if (currentHunger > 0) {
        await Q.updatePlayer(p.id, { hunger: 0 } as any);

        // Companion instant forgiveness — the day-one bond means the moment they can eat,
        // all resentment evaporates. Trust snaps back to at least 50 (professional level).
        if (p.player_role === 'companion' && p.boss_player_id) {
          try {
            const rel = await Q.getRelationship(p.id, p.boss_player_id);
            if (rel && rel.trust_score < 50) {
              await Q.updateRelationshipTrust(rel.id, 50, 'partner');
            }
          } catch { /* non-critical */ }
        }
      }

      simLogger.tickCounters.foodPurchases++;
      fed++;
    } else {
      // Can't afford food

      // If this is a companion, SMS their boss asking for money
      if (p.boss_player_id && p.player_role === 'companion') {
        await sendCompanionFoodSMS(p, cost);
      }

      // If hungry (60+) and broke, SMS for WU money
      // Companions SMS their boss. Non-companions SMS highest-trust connection.
      const currentHungerForSMS = p.hunger ?? 0;
      if (currentHungerForSMS >= 60 && totalCash < 5) {
        if (p.boss_player_id && p.player_role === 'companion') {
          // Companion → boss (they already SMS'd for food, this is the WU escalation)
          const now = Date.now();
          const lastSent = hungrySMSSent.get(p.id) ?? 0;
          if (now - lastSent >= HUNGRY_SMS_COOLDOWN_MS) {
            try {
              const playerName = (p as any).street_name ?? 'Your companion';
              await Q.sendMessage(p.id, 'player', p.boss_player_id, 'player',
                `Boss I'm starving out here. Send me something via Western Union, I'm at $0. I can't work like this.`);
              hungrySMSSent.set(p.id, now);
            } catch {}
          }
        } else {
          await sendHungrySMSToConnection(p);
        }
      }

      // Hunger increases
      const currentHunger = p.hunger ?? 0;
      let newHunger = Math.min(100, currentHunger + FOOD_CONFIG.hunger_on_miss);

      // Soup kitchen — if truly desperate (hunger 80+, $0), the streets feed you just enough to survive
      // Reduces hunger by 10 per day. Not enough to recover, but slows the death spiral.
      if (newHunger >= 80 && totalCash < 1) {
        newHunger = Math.max(0, newHunger - 10);
      }

      await Q.updatePlayer(p.id, { hunger: newHunger } as any);

      hungry++;
    }

    // Death check at max hunger — use the already-calculated hunger, not stale p.hunger
    const finalHunger = (totalCash >= cost)
      ? 0  // Fed today = fully recovered
      : Math.min(100, (p.hunger ?? 0) + FOOD_CONFIG.hunger_on_miss);

    if (finalHunger >= FOOD_CONFIG.death_threshold) {
      if (Math.random() < FOOD_CONFIG.death_chance_per_daily) {
        console.log(`[food-tick] STARVATION DEATH: ${p.street_name} (hunger=${finalHunger}).`);
        await killPlayer(p.id, 'Starvation — couldn\'t keep body and soul together');
        deaths++;
      }
    }
  }

  console.log(`[food-tick] Daily food: ${fed} fed, ${hungry} hungry, ${deaths} deaths.`);
}

/**
 * Send companion food SMS to boss — only when companion can't afford food.
 * Uses cooldown to prevent spam (max 1 per 30 min).
 */
/**
 * When a player is starving and broke, SMS their highest-trust connection
 * asking for money via Western Union. The connection's LLM will decide
 * whether to help on their next narrative tick.
 */
const hungrySMSSent = new Map<string, number>(); // playerId -> last sent timestamp
const HUNGRY_SMS_COOLDOWN_MS = 24 * 60 * 60 * 1000; // once per day

async function sendHungrySMSToConnection(player: Player): Promise<void> {
  const now = Date.now();
  const lastSent = hungrySMSSent.get(player.id) ?? 0;
  if (now - lastSent < HUNGRY_SMS_COOLDOWN_MS) return;

  try {
    const { getConnectionsByEntity } = await import('../db/connection-queries.js');
    const connections = await getConnectionsByEntity(player.id, 'player', { status: 'active' });
    if (connections.length === 0) return;

    // Find the highest-trust connection that might help (skip cops, hitmen, etc.)
    const helpfulTypes = new Set(['supplier', 'girlfriend', 'family', 'crew', 'companion', 'buyer', 'civilian']);
    const eligible = connections
      .filter((c: any) => helpfulTypes.has(c.connection_type))
      .sort((a: any, b: any) => (b.trust_score ?? 0) - (a.trust_score ?? 0));

    if (eligible.length === 0) return;

    const bestConn = eligible[0];
    const targetId = bestConn.entity_a_id === player.id ? bestConn.entity_b_id : bestConn.entity_a_id;
    const targetType = bestConn.entity_a_id === player.id ? bestConn.entity_b_type : bestConn.entity_a_type;

    const playerName = (player as any).street_name ?? 'I';
    await Q.sendMessage(
      player.id, 'player',
      targetId, targetType as 'player' | 'agent',
      `Yo, it's ${playerName}. I'm in a bad spot — broke and starving. Can you send me something via Western Union? I'll make it right.`,
    );

    hungrySMSSent.set(player.id, now);
  } catch {
    // Non-critical
  }
}

async function sendCompanionFoodSMS(companion: Player, cost: number): Promise<void> {
  const bossId = companion.boss_player_id!;
  const now = Date.now();

  // Check cooldown
  const lastSent = companionFoodNudgeSent.get(companion.id) ?? 0;
  if (now - lastSent < FOOD_NUDGE_COOLDOWN_MS) return;

  try {
    const boss = await Q.getPlayer(bossId);
    if (!boss || !boss.is_alive) return;

    await Q.sendMessage(
      companion.id, 'player',
      bossId, 'player',
      `Boss I need $${cost} to eat today. I'm broke.`,
    );

    companionFoodNudgeSent.set(companion.id, now);
  } catch {
    // Non-critical — companion just goes hungry
  }
}

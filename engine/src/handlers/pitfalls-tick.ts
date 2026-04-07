/**
 * Pitfalls lifecycle — addiction effects, crew flips, crew desertion from addiction.
 *
 * Addiction GROWTH is now handled in decay-tick.ts (mode-based).
 * This file handles the CONSEQUENCES of addiction + crew flips.
 */

import * as Q from '../db/queries.js';
import { CREW } from '../config/social.js';
import { MODE_ADDICTION, getAddictionTier } from '../config/mode.js';

/**
 * Process addiction consequences for players in party mode or with high addiction.
 * - Inventory theft at problem+ (51+) — you can't protect what you can't manage
 * - Crew loyalty decay from boss addiction
 * - Crew desertion when boss is too addicted
 * - Girlfriend loyalty decay at problem+ (51+)
 * - Connection reliability decay at dependent+ (76+)
 * - Supplier refusal (reliability crush) at destroying (91+)
 */
export async function processAddictionEffects(): Promise<void> {
  const players = await Q.getAlivePlayers();
  const allCrew = await Q.getAllActiveCrew();
  let playersAffected = 0;
  let crewDeserted = 0;
  let connectionsCrushed = 0;
  let inventoryStolen = 0;
  const tierCounts: Record<string, number> = {};

  // Index crew by player
  const crewByPlayer = new Map<string, typeof allCrew>();
  for (const cm of allCrew) {
    const list = crewByPlayer.get(cm.player_id) ?? [];
    list.push(cm);
    crewByPlayer.set(cm.player_id, list);
  }

  for (const p of players) {
    if (p.addiction_level <= 25) continue; // buzz level — no effects
    const tier = getAddictionTier(p.addiction_level);
    const penalties = MODE_ADDICTION.thresholds[tier];
    playersAffected++;
    tierCounts[tier] = (tierCounts[tier] ?? 0) + 1;
    const crew = crewByPlayer.get(p.id) ?? [];

    // Inventory theft at problem+ (51+) — drugs get stolen, you can't protect them
    // Rate: inventory_theft_per_day converted to per-tick (2880 ticks/day)
    if (penalties.inventory_theft_per_day > 0) {
      try {
        const inventory = await Q.getInventory(p.id);
        const totalUnits = inventory.reduce((sum, item) => sum + item.quantity, 0);
        if (totalUnits > 0) {
          const theftPerTick = penalties.inventory_theft_per_day / 2880;
          const unitsToSteal = Math.max(1, Math.floor(totalUnits * theftPerTick));
          // Steal from largest stash first
          const sorted = [...inventory].sort((a, b) => b.quantity - a.quantity);
          let remaining = unitsToSteal;
          for (const item of sorted) {
            if (remaining <= 0) break;
            const take = Math.min(remaining, item.quantity);
            await Q.reduceInventory(item.id, take);
            remaining -= take;
            inventoryStolen += take;
          }
          // SMS about theft — rate-limited to once per 120 ticks (~1 hour)
          const theftKey = `theft_${p.id}`;
          if (!processAddictionEffects._theftNotified.has(theftKey)) {
            processAddictionEffects._theftNotified.add(theftKey);
            setTimeout(() => processAddictionEffects._theftNotified.delete(theftKey), 120 * 30_000);
            const msgs = [
              'Someone hit your stash. You were too out of it to stop them.',
              'Your product is walking. People know you can\'t protect it right now.',
              'Woke up short. Somebody helped themselves while you were gone.',
              'Word on the street is your stash is easy pickings.',
            ];
            const msg = msgs[Math.floor(Math.random() * msgs.length)];
            // Send from companion if available, otherwise system
            const fromId = p.companion_player_id ?? p.id;
            const fromType = p.companion_player_id ? 'player' : 'player';
            await Q.sendMessage(fromId, fromType as any, p.id, 'player', msg);
          }
        }
      } catch { /* inventory theft is best-effort */ }
    }

    // Crew loyalty decay from addiction
    if (penalties.crew_loyalty_decay > 0 && crew.length > 0) {
      for (const cm of crew) {
        const newLoyalty = Math.max(0, cm.loyalty - penalties.crew_loyalty_decay);
        if (newLoyalty !== cm.loyalty) {
          await Q.updateCrewMember(cm.id, { loyalty: newLoyalty } as any);
        }
      }
    }

    // Girlfriend loyalty decay at problem+ (addiction >= 51)
    if (penalties.gf_loyalty_decay > 0) {
      try {
        const girlfriends = await Q.getPlayerGirlfriends(p.id);
        for (const gf of girlfriends) {
          const newLoyalty = Math.max(0, gf.loyalty - penalties.gf_loyalty_decay);
          if (newLoyalty !== gf.loyalty) {
            await Q.updatePlayerGirlfriend(gf.id, { loyalty: newLoyalty });
          }
        }
      } catch { /* girlfriend system may not be available */ }
    }

    // Connection reliability decay at dependent+ (addiction >= 76)
    if (p.addiction_level >= 76) {
      connectionsCrushed++;
      try {
        const connections = await Q.getConnections(p.id);
        for (const conn of connections) {
          const newReliability = Math.max(10, conn.reliability_score - 1);
          if (newReliability !== conn.reliability_score) {
            await Q.updateConnection(conn.id, { reliability_score: newReliability } as any);
          }
        }
      } catch { /* best effort */ }
    }

    // Supplier refusal at destroying (addiction >= 91): crush connection reliability
    // and cap max tier to 2 (connections above tier 2 get downgraded)
    if (p.addiction_level >= 91) {
      try {
        const connections = await Q.getConnections(p.id);
        for (const conn of connections) {
          if (conn.tier > MODE_ADDICTION.max_connection_tier_destroying) {
            await Q.updateConnection(conn.id, { tier: MODE_ADDICTION.max_connection_tier_destroying } as any);
          }
          // Additional reliability crush — suppliers don't want to deal with a wreck
          const crushedReliability = Math.max(5, conn.reliability_score - 3);
          if (crushedReliability !== conn.reliability_score) {
            await Q.updateConnection(conn.id, { reliability_score: crushedReliability } as any);
          }
        }
      } catch { /* best effort */ }
    }

    // Crew desertion: addicted boss + low loyalty crew
    if (p.addiction_level > MODE_ADDICTION.crew_desert_addiction_threshold) {
      for (const cm of crew) {
        if (cm.loyalty < MODE_ADDICTION.crew_desert_loyalty_threshold) {
          if (Math.random() < MODE_ADDICTION.crew_desert_chance_per_tick) {
            await Q.updateCrewMember(cm.id, { status: 'quit' as any });
            crewDeserted++;
            await Q.dispatchEvent('crew.deserted', {
              crew_id: cm.id,
              player_id: cm.player_id,
              agent_id: cm.agent_id,
              reason: 'boss_addiction',
              addiction_level: p.addiction_level,
            }, {
              priority: 'high',
              targetPlayerId: cm.player_id,
              energy: 0.5,
            });
          }
        }
      }
    }
  }

  if (playersAffected > 0) {
    const tiers = Object.entries(tierCounts).map(([t, c]) => `${t}:${c}`).join(', ');
    console.log(`[pitfalls] addiction: ${playersAffected} players affected (${tiers}), ${crewDeserted} crew deserted, ${connectionsCrushed} connection pools decayed, ${inventoryStolen} units stolen`);
  }
}
// Rate-limit theft notifications (one per player per ~1 hour)
processAddictionEffects._theftNotified = new Set<string>();

/** Crew below loyalty threshold with high-heat boss: chance to flip */
export async function checkCrewFlips(): Promise<void> {
  const allCrew = await Q.getAllActiveCrew();
  let flipped = 0;
  let atRisk = 0;

  for (const cm of allCrew) {
    if (cm.loyalty >= CREW.flip_loyalty_threshold) continue;

    const player = await Q.getPlayer(cm.player_id);
    if (!player || player.heat <= CREW.flip_heat_threshold) continue;
    atRisk++;

    // Roll for flip
    if (Math.random() < CREW.flip_base_chance) {
      await Q.updateCrewMember(cm.id, { status: 'flipped' as any });
      flipped++;

      await Q.dispatchEvent('crew.flip', {
        crew_id: cm.id,
        player_id: cm.player_id,
        agent_id: cm.agent_id,
        loyalty_at_flip: cm.loyalty,
        player_heat: player.heat,
      }, {
        priority: 'high',
        targetPlayerId: cm.player_id,
        energy: 0.8,
      });
    }
  }

  if (atRisk > 0 || flipped > 0) {
    console.log(`[pitfalls] crew flips: ${atRisk} at risk, ${flipped} flipped`);
  }
}

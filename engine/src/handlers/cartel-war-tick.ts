/**
 * Cartel War Tick — D8: Cartel wars / supplier conflicts.
 *
 * Runs every 360 ticks (~3 hours). Checks for new war triggers,
 * manages active war effects (supply disruption, price changes),
 * and resolves ended wars.
 */

import * as Q from '../db/queries.js';
import { query, execute } from '../db/sqlite.js';
import { randomUUID } from 'crypto';
import { CARTEL_WAR } from '../config/endgame.js';

function randBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

export async function processCartelWars(): Promise<void> {
  let started = 0;
  let resolved = 0;

  // Part 1: Check for new war triggers
  const activeWars = await query<any>(
    `SELECT * FROM cartel_wars WHERE status = 'active'`
  );

  if (activeWars.length === 0) {
    // Chance to start a new war
    let warChance = CARTEL_WAR.base_chance;

    // Player activity bonus — check if any player bought heavily from source cities recently
    try {
      const recentBuys = await query<any>(
        `SELECT SUM(quantity) as total_qty FROM transaction_log
         WHERE action = 'buy' AND created_at > datetime('now', '-7 days')
         AND city IN ('medellin','tijuana','amsterdam')`
      );
      if (recentBuys.length > 0 && Number(recentBuys[0].total_qty) > 5000) {
        warChance += CARTEL_WAR.player_action_bonus;
      }
    } catch { /* non-critical — transactions table may not exist */ }

    if (Math.random() < warChance) {
      // Pick two opposing factions
      const factions = CARTEL_WAR.factions;
      const factionA = factions[Math.floor(Math.random() * factions.length)];
      let factionB = factions[Math.floor(Math.random() * factions.length)];
      // Ensure different factions, preferably from same region
      let attempts = 0;
      while (factionB.name === factionA.name && attempts < 10) {
        factionB = factions[Math.floor(Math.random() * factions.length)];
        attempts++;
      }
      if (factionB.name === factionA.name) return; // couldn't find different faction

      // Determine affected cities and drugs
      const affectedCities = new Set<string>();
      affectedCities.add(factionA.city);
      affectedCities.add(factionB.city);
      // Add US cities that consume these drugs
      const allCities = ['miami', 'houston', 'nyc', 'chicago', 'la', 'detroit'];
      // Add 2-3 random US cities as affected
      const shuffled = allCities.sort(() => Math.random() - 0.5);
      for (let i = 0; i < Math.min(3, shuffled.length); i++) {
        affectedCities.add(shuffled[i]);
      }

      // Build disruption/price effects
      const allDrugs = [...new Set([...factionA.drugs, ...factionB.drugs])];
      const supplyDisruption: Record<string, number> = {};
      const priceModifier: Record<string, number> = {};
      for (const drug of allDrugs) {
        supplyDisruption[drug] = randBetween(CARTEL_WAR.supply_disruption_min, CARTEL_WAR.supply_disruption_max);
        priceModifier[drug] = 1 + randBetween(CARTEL_WAR.price_increase_min, CARTEL_WAR.price_increase_max);
      }

      // Duration
      const durationDays = Math.floor(randBetween(CARTEL_WAR.min_duration_days, CARTEL_WAR.max_duration_days));
      const endsAt = new Date(Date.now() + durationDays * 24 * 3600_000);

      await execute(
        `INSERT INTO cartel_wars (id, faction_a, faction_b, affected_cities, supply_disruption, price_modifier, started_at, ends_at, status)
         VALUES (?, ?, ?, ?, ?, ?, datetime('now'), ?, 'active')`,
        [
          randomUUID(),
          factionA.name,
          factionB.name,
          JSON.stringify([...affectedCities]),
          JSON.stringify(supplyDisruption),
          JSON.stringify(priceModifier),
          endsAt,
        ]
      );

      started++;

      // Notify all active players
      try {
        const players = await Q.getAlivePlayers();
        for (const p of players) {
          if (!p.companion_id) continue;
          const pCity = p.city?.toLowerCase() ?? '';
          if (affectedCities.has(pCity)) {
            await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
              `Major heat — ${factionA.name} and ${factionB.name} are at war. Supply is getting tight, prices going up. Affected drugs: ${allDrugs.join(', ')}. This could last weeks.`);
          }
        }
      } catch { /* non-critical */ }

      // Generate city events for affected cities
      try {
        for (const city of affectedCities) {
          for (const drug of allDrugs) {
            await execute(
              `INSERT INTO city_events (id, city, event_type, title, description, affected_drugs, buy_price_modifier, heat_modifier, demand_modifier, starts_at, ends_at)
               VALUES (?, ?, 'cartel_war', ?, ?, ?, ?, 5, -0.3, datetime('now'), ?)`,
              [
                randomUUID(),
                city,
                `${factionA.name} vs ${factionB.name}`,
                `Cartel war disrupting ${drug} supply. Prices spiking, streets getting hot.`,
                JSON.stringify([drug]),
                priceModifier[drug] ?? 1.5,
                endsAt,
              ]
            );
          }
        }
      } catch { /* non-critical — city_events table structure may vary */ }
    }
  }

  // Part 2: Process active wars — apply violence heat
  for (const war of activeWars) {
    const affectedCities: string[] = war.affected_cities ? JSON.parse(war.affected_cities) : [];

    // Violence spillover — heat for connected players
    try {
      const players = await Q.getAlivePlayers();
      for (const p of players) {
        const pCity = p.city?.toLowerCase() ?? '';
        if (!affectedCities.includes(pCity)) continue;

        // Small random heat per tick from war violence
        const heatChance = 0.1; // 10% chance per check
        if (Math.random() < heatChance) {
          const heatGain = Math.floor(randBetween(
            CARTEL_WAR.violence_heat_min,
            CARTEL_WAR.violence_heat_max
          ));
          await Q.adjustHeat(p.id, heatGain, pCity);
        }
      }
    } catch { /* non-critical */ }

    // Check for war end
    if (new Date(war.ends_at).getTime() <= Date.now()) {
      // Determine winner (random)
      const winner = Math.random() < 0.5 ? war.faction_a : war.faction_b;
      const loser = winner === war.faction_a ? war.faction_b : war.faction_a;

      await execute(
        `UPDATE cartel_wars SET status = 'resolved', winner = ? WHERE id = ?`,
        [winner, war.id]
      );

      // Losing faction suppliers go dormant
      try {
        const loserFaction = CARTEL_WAR.factions.find(f => f.name === loser);
        if (loserFaction) {
          const suppliers = await Q.getAgentsByArchetypeInCity('supplier', loserFaction.city);
          for (const sup of suppliers) {
            if (Math.random() < CARTEL_WAR.losing_dormant_chance) {
              const state = sup.agent_state ? JSON.parse(sup.agent_state) : {};
              state.dormant_until = new Date(Date.now() + CARTEL_WAR.loser_recovery_days * 24 * 3600_000).toISOString();
              await Q.updateAgentState(sup.id, state);
            }
          }
        }
      } catch { /* non-critical */ }

      // Expire related city events
      try {
        await execute(
          `UPDATE city_events SET ends_at = datetime('now') WHERE event_type = 'cartel_war' AND ends_at > datetime('now')
           AND title LIKE ?`,
          [`%${war.faction_a}%${war.faction_b}%`]
        );
      } catch { /* non-critical */ }

      // Notify players
      try {
        const players = await Q.getAlivePlayers();
        for (const p of players) {
          if (!p.companion_id) continue;
          await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
            `The war between ${war.faction_a} and ${war.faction_b} is over. ${winner} came out on top. Supply lines are stabilizing.`);
        }
      } catch { /* non-critical */ }

      resolved++;
    }
  }

  if (started > 0 || resolved > 0) {
    console.log(`[cartel-war] ${started} wars started, ${resolved} resolved.`);
    try {
      const { simLogger } = await import('../sim/sim-logger.js');
      simLogger.tickCounters.cartelWarsStarted += started;
      simLogger.tickCounters.cartelWarsEnded += resolved;
      if (started > 0) simLogger.logCartelWar({ type: 'started' });
      if (resolved > 0) simLogger.logCartelWar({ type: 'ended' });
    } catch {}
  }
}

/**
 * Get active cartel war effects for a specific drug in a city.
 * Used by buy/sell routes to adjust prices.
 */
export async function getCartelWarPriceModifier(city: string, drug: string): Promise<number> {
  try {
    const wars = await query<any>(
      `SELECT * FROM cartel_wars WHERE status = 'active'`
    );

    for (const war of wars) {
      const affectedCities: string[] = war.affected_cities ? JSON.parse(war.affected_cities) : [];
      const priceModifiers: Record<string, number> = war.price_modifier ? JSON.parse(war.price_modifier) : {};

      if (affectedCities.includes(city.toLowerCase()) && priceModifiers[drug]) {
        return priceModifiers[drug];
      }
    }
  } catch { /* non-critical */ }
  return 1.0;
}

/**
 * Get active cartel war supply disruption for a specific drug.
 * Used by buy routes to check availability.
 */
export async function getCartelWarSupplyDisruption(city: string, drug: string): Promise<number> {
  try {
    const wars = await query<any>(
      `SELECT * FROM cartel_wars WHERE status = 'active'`
    );

    for (const war of wars) {
      const affectedCities: string[] = war.affected_cities ? JSON.parse(war.affected_cities) : [];
      const disruptions: Record<string, number> = war.supply_disruption ? JSON.parse(war.supply_disruption) : {};

      if (affectedCities.includes(city.toLowerCase()) && disruptions[drug]) {
        return disruptions[drug]; // 0.3-0.6 = 30%-60% supply reduction
      }
    }
  } catch { /* non-critical */ }
  return 0;
}

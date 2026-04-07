/**
 * Witness System — D5: Witnesses to crimes.
 *
 * Witness generation triggers on robberies, hits, venue harassment,
 * and arrests. Witnesses can be bribed, intimidated, or eliminated.
 * Unaddressed witnesses auto-testify after 48h.
 */

import { query, execute } from '../db/sqlite.js';
import { randomUUID } from 'crypto';

export const WITNESS_CONFIG = {
  auto_testimony_hours: 48,      // witnesses talk after 48h if courage > 60
  auto_testimony_courage: 60,    // minimum courage for auto-testimony
  bribe_base_cost: 1000,
  bribe_cost_multiplier: 50,     // cost = base + (100 - bribability) * multiplier
  intimidation_heat: 5,
  elimination_heat: 10,
};

interface WitnessSpec {
  courage: [number, number];      // min-max range
  count: [number, number];        // min-max witnesses
  testimony_strength: number;     // how much case strength they add
}

const EVENT_WITNESSES: Record<string, WitnessSpec> = {
  robbery:          { courage: [30, 70],  count: [1, 2], testimony_strength: 3 },
  hit:              { courage: [20, 60],  count: [1, 3], testimony_strength: 6 },
  venue_harassment: { courage: [40, 80],  count: [1, 2], testimony_strength: 4 },
  loud_arrest:      { courage: [50, 90],  count: [0, 1], testimony_strength: 2 },
  deal_hostile_spot: { courage: [60, 90], count: [0, 1], testimony_strength: 3 },
};

function randBetween(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

/**
 * Generate witnesses for a crime event.
 */
export async function generateWitnesses(
  eventType: string,
  eventId: string,
  playerId: string,
  city: string | null,
): Promise<number> {
  const spec = EVENT_WITNESSES[eventType];
  if (!spec) return 0;

  const count = randBetween(spec.count[0], spec.count[1]);
  if (count <= 0) return 0;

  let created = 0;
  for (let i = 0; i < count; i++) {
    const id = randomUUID();
    const courage = randBetween(spec.courage[0], spec.courage[1]);
    const bribability = randBetween(20, 80);
    const intimidation_threshold = randBetween(30, 70);
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600_000); // 7-day window

    await execute(
      `INSERT INTO witnesses (id, event_type, event_id, player_id, courage, bribability,
        intimidation_threshold, testimony_strength, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'alive', datetime('now'), ?)`,
      [id, eventType, eventId, playerId, courage, bribability,
        intimidation_threshold, spec.testimony_strength, expiresAt]
    );
    created++;
  }

  return created;
}

/**
 * Process auto-testimony for unaddressed witnesses.
 * Witnesses with courage > 60 who haven't been dealt with in 48h talk to cops.
 */
export async function processWitnessTestimony(): Promise<void> {
  const cutoff = new Date(Date.now() - WITNESS_CONFIG.auto_testimony_hours * 3600_000);

  const witnesses = await query<any>(
    `SELECT * FROM witnesses
     WHERE status = 'alive' AND courage >= ? AND created_at < ?`,
    [WITNESS_CONFIG.auto_testimony_courage, cutoff]
  );

  for (const w of witnesses) {
    // Witness testifies — add case strength
    try {
      const { getAgentsByArchetypeInCity } = await import('../db/queries.js');
      const player = await import('../db/queries.js').then(Q => Q.getPlayer(w.player_id));
      if (!player) continue;

      const cops = await getAgentsByArchetypeInCity('cop', player.city ?? '');
      for (const cop of cops) {
        const state = cop.agent_state ? JSON.parse(cop.agent_state) : {};
        if (state.active_case_target === w.player_id) {
          state.case_strength = Math.min(100, (state.case_strength ?? 0) + w.testimony_strength);
          const { updateAgentState } = await import('../db/queries.js');
          await updateAgentState(cop.id, state);
          break;
        }
      }
    } catch { /* non-critical */ }

    await execute(
      `UPDATE witnesses SET status = 'testified' WHERE id = ?`,
      [w.id]
    );
  }

  // Expire old witnesses
  await execute(
    `UPDATE witnesses SET status = 'testified' WHERE status = 'alive' AND expires_at < datetime('now')`
  );

  if (witnesses.length > 0) {
    console.log(`[witnesses] ${witnesses.length} witnesses auto-testified.`);
  }
}

/**
 * Get active witnesses for a player.
 */
export async function getActiveWitnesses(playerId: string): Promise<any[]> {
  return query<any>(
    `SELECT * FROM witnesses WHERE player_id = ? AND status = 'alive' ORDER BY created_at DESC`,
    [playerId]
  );
}

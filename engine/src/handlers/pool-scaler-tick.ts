/**
 * Pool Scaler — dynamically sizes the hireable workforce per city.
 *
 * Formula: target = base_per_role + (active_players_in_city * PLAYER_MULTIPLIER)
 * If pool < target: spawn new pool agents
 * If pool > target * 1.5: retire excess (mark inactive)
 *
 * Also handles side-drug skill seeding: pool agents are the ONLY source
 * of production skills (chemistry, cooking, charm) at meaningful levels.
 * ~15% of pool agents spawn with elevated production skills.
 *
 * Called from lifecycle tick every 60 ticks.
 */

import { query, execute } from '../db/sqlite.js';
import { CITIES } from '../config/cities.js';
import { simLogger } from '../sim/sim-logger.js';
import {
  AGENT_POOL, POOL_ROLES, rollQuality, generatePoolAgentAttributes,
  rollProductionSkill, getPoolNamePool,
} from '../config/agent-pool.js';
import { randomUUID } from 'crypto';

// Scaling constants
const PLAYER_MULTIPLIER = 3;         // 3 extra pool agents per active player in city
const SIDE_DRUG_SKILL_CHANCE = 0.15; // 15% of pool agents get elevated production skills
const MAX_SPAWN_PER_TICK = 5;        // Don't spam too many spawns at once

// Side drug skill assignments
const PRODUCTION_SKILL_SETS = [
  { skill: 'chemistry', drugs: ['ghb', 'steroids'], label: 'chemistry whiz' },
  { skill: 'cooking',   drugs: ['ketamine'],        label: 'kitchen chemist' },
  { skill: 'charm',     drugs: ['benzos'],           label: 'smooth talker' },
];

export async function processPoolScaling(): Promise<void> {
  const poolLog: { spawned: number; retired: number; byCityRole: string[] } = { spawned: 0, retired: 0, byCityRole: [] };

  for (const city of CITIES) {
    // Count active human players in this city
    const playerCount = await query<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM players
       WHERE city = ? AND status = 'active' AND is_alive = 1 AND is_ai_dealer = 0`,
      [city],
    );
    const humans = playerCount[0]?.cnt ?? 0;

    // Count active AI dealers in this city
    const aiDealerCount = await query<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM players
       WHERE city = ? AND status = 'active' AND is_alive = 1 AND is_ai_dealer = 1`,
      [city],
    );
    const aiDealers = aiDealerCount[0]?.cnt ?? 0;

    const totalDealers = humans + aiDealers;

    for (const role of POOL_ROLES) {
      const baseTarget = AGENT_POOL.per_city_target[role] ?? 5;
      const target = baseTarget + (totalDealers * PLAYER_MULTIPLIER);

      // Count current active pool agents of this role in this city
      const current = await query<{ cnt: number }>(
        `SELECT COUNT(*) as cnt FROM agents
         WHERE city = ? AND agent_type = 'crew_member' AND status = 'active'
         AND JSON_EXTRACT(agent_state, '$.pool_role') = ?`,
        [city, role],
      );
      const currentCount = current[0]?.cnt ?? 0;

      // Spawn if below target
      if (currentCount < target) {
        const toSpawn = Math.min(target - currentCount, MAX_SPAWN_PER_TICK);
        for (let i = 0; i < toSpawn; i++) {
          await spawnPoolAgent(city, role);
        }
        if (toSpawn > 0) {
          poolLog.spawned += toSpawn;
          simLogger.tickCounters.poolSpawns += toSpawn;
          poolLog.byCityRole.push(`${toSpawn} ${role} in ${city}`);
        }
      }

      // Retire if way above target (> 1.5x) — only retire unhired agents
      if (currentCount > target * 1.5) {
        const excess = currentCount - target;
        poolLog.retired += Math.min(excess, MAX_SPAWN_PER_TICK);
        await execute(
          `UPDATE agents SET status = 'inactive'
           WHERE city = ? AND agent_type = 'crew_member' AND status = 'active'
           AND primary_player_id IS NULL
           AND JSON_EXTRACT(agent_state, '$.pool_role') = ?
           ORDER BY created_at ASC
           LIMIT ?`,
          [city, role, Math.min(excess, MAX_SPAWN_PER_TICK)],
        );
      }
    }
  }

  // Summary log
  if (poolLog.spawned > 0 || poolLog.retired > 0) {
    const spawnDetail = poolLog.byCityRole.length > 0 ? `: ${poolLog.byCityRole.join(', ')}` : '';
    const retirePart = poolLog.retired > 0 ? `, retired ${poolLog.retired}` : '';
    console.log(`[pool] Spawned ${poolLog.spawned} agents${spawnDetail}${retirePart}`);
  } else {
    console.log(`[pool] All pools at target, no changes`);
  }
}

async function spawnPoolAgent(city: string, role: string): Promise<void> {
  const quality = rollQuality();
  const attrs = generatePoolAgentAttributes(quality);

  // Build agent state
  const agentState: Record<string, any> = {
    pool_role: role,
    pool_wage: AGENT_POOL.attributes[quality].wage_mult,
    quality,
    skill_level: attrs.skill_level,
    loyalty_base: attrs.loyalty_base,
    ambition: attrs.ambition,
    reliability: attrs.reliability,
    discretion: attrs.discretion,
    hired: false,
    available: true,
  };

  // 15% chance: seed with elevated production skill
  if (Math.random() < SIDE_DRUG_SKILL_CHANCE) {
    const skillSet = PRODUCTION_SKILL_SETS[Math.floor(Math.random() * PRODUCTION_SKILL_SETS.length)];
    const level = rollProductionSkill();
    if (level > 10) { // Only meaningful if above base
      agentState.production_skill = skillSet.skill;
      agentState.production_skill_level = level;
      agentState.production_drugs = skillSet.drugs;
      agentState.production_label = skillSet.label;
    }
  }

  // Pick a street name from the city pool
  const poolNames = getPoolNamePool(city as any);
  const name = poolNames[Math.floor(Math.random() * poolNames.length)]
    ?? `${role.charAt(0).toUpperCase() + role.slice(1)} #${Math.floor(Math.random() * 9999)}`;

  const id = randomUUID();
  await execute(
    `INSERT INTO agents
       (id, agent_type, name, city, faction, personality_summary, character_summary,
        backstory, motivation, status, heat, cash, loyalty_to_player, agent_state, created_at)
     VALUES (?, 'crew_member', ?, ?, NULL, NULL, NULL, ?, ?, 'active', 0, 2000, ?, ?, datetime('now'))`,
    [
      id,
      name,
      city,
      `${name} works the streets of ${city}. Looking for a boss who pays on time.`,
      `Earn, move up. Available ${role}.`,
      attrs.loyalty_base,
      JSON.stringify(agentState),
    ],
  );
}

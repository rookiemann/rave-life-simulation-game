/**
 * Agent Pool Spawner — creates and replenishes the hirable workforce.
 *
 * Per-city pool of crew_member agents with varying quality.
 * Called during world seed + on slow tick for replenishment.
 */

import { randomUUID } from 'crypto';
import * as Q from '../db/queries.js';
import { CITIES } from '../config/cities.js';
import type { City } from '../config/cities.js';
import type { CrewRole } from '../config/social.js';
import { CREW } from '../config/social.js';
import {
  AGENT_POOL, POOL_ROLES,
  generatePoolAgentAttributes, getWageMultiplier,
} from '../config/agent-pool.js';
import type { PoolAgentAttributes } from '../config/agent-pool.js';
import { rollTraits } from './persona-engine.js';
import { getTypeTraitConstraints } from './type-trait-overlays.js';
import { generateName } from './name-generator.js';

// ════════════════════════════════════════════════════════════
// SPAWN POOL
// ════════════════════════════════════════════════════════════

/**
 * Spawn the full agent pool for a city.
 * Creates agent rows with agent_type='crew_member' and stores
 * pool attributes in agent_state JSON.
 */
export async function spawnAgentPool(city: City): Promise<number> {
  const existing = await Q.getAgentsByTypeAndCity('crew_member', city);
  const usedNames = new Set(existing.map(a => a.name));
  let spawned = 0;

  for (const role of POOL_ROLES) {
    const count = AGENT_POOL.per_city_target[role] ?? 0;
    for (let i = 0; i < count; i++) {
      const attrs = generatePoolAgentAttributes();

      // Roll traits for LLM name generation context
      const constraints = getTypeTraitConstraints('crew_member');
      const traits = rollTraits(constraints);
      const name = await generateName('crew_member', city, traits, usedNames, {
        crewRole: role,
      });
      const id = randomUUID();

      // Wage based on role range × quality multiplier
      const [wageMin, wageMax] = CREW.wage_ranges[role] ?? [250, 500];
      const baseWage = Math.round(wageMin + Math.random() * (wageMax - wageMin));
      const wage = Math.round(baseWage * getWageMultiplier(attrs.quality));

      await Q.createAgent({
        id,
        agent_type: 'crew_member',
        name,
        city,
        faction: null,
        personality_summary: buildPoolPersonality(role, attrs),
        character_summary: null,
        backstory: `Street worker from ${city}. Looking for a boss who pays on time.`,
        motivation: 'Money, respect, moving up',
        status: 'active',
        heat: 0,
        cash: 1000 + Math.floor(Math.random() * 4000),
        loyalty_to_player: 50,
        agent_state: JSON.stringify({
          pool_role: role,
          pool_wage: wage,
          ...attrs,
        }),
      });

      usedNames.add(name);
      spawned++;
    }
  }

  return spawned;
}

/**
 * Check all cities and respawn agents if the available pool
 * has dropped below the replenishment threshold.
 */
export async function checkAndReplenishPool(): Promise<number> {
  let totalSpawned = 0;

  for (const city of CITIES) {
    for (const role of POOL_ROLES) {
      const target = AGENT_POOL.per_city_target[role] ?? 0;
      const threshold = Math.floor(target * AGENT_POOL.replenish_threshold_pct);
      const available = await Q.getAvailablePoolAgents(city, role);

      if (available.length >= threshold) continue;

      const toSpawn = target - available.length;
      const existing = await Q.getAgentsByTypeAndCity('crew_member', city);
      const usedNames = new Set(existing.map(a => a.name));

      for (let i = 0; i < toSpawn; i++) {
        const attrs = generatePoolAgentAttributes();

        // Roll traits for LLM name generation context
        const constraints = getTypeTraitConstraints('crew_member');
        const traits = rollTraits(constraints);
        const name = await generateName('crew_member', city, traits, usedNames, {
          crewRole: role,
        });
        const id = randomUUID();

        const [wageMin, wageMax] = CREW.wage_ranges[role] ?? [250, 500];
        const baseWage = Math.round(wageMin + Math.random() * (wageMax - wageMin));
        const wage = Math.round(baseWage * getWageMultiplier(attrs.quality));

        await Q.createAgent({
          id,
          agent_type: 'crew_member',
          name,
          city,
          faction: null,
          personality_summary: buildPoolPersonality(role, attrs),
          character_summary: null,
          backstory: `New face on the ${city} streets. Word got around there's work.`,
          motivation: 'Money, respect, moving up',
          status: 'active',
          heat: 0,
          cash: 1000 + Math.floor(Math.random() * 4000),
          loyalty_to_player: 50,
          agent_state: JSON.stringify({
            pool_role: role,
            pool_wage: wage,
            ...attrs,
          }),
        });

        usedNames.add(name);
        totalSpawned++;
      }
    }
  }

  return totalSpawned;
}

/**
 * Get available (unhired) pool agents in a city, optionally filtered by role.
 */
export async function getAvailableAgents(city: string, role?: string): Promise<any[]> {
  return Q.getAvailablePoolAgents(city, role);
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function buildPoolPersonality(role: CrewRole, attrs: PoolAgentAttributes): string {
  const qualityDesc: Record<string, string> = {
    low: 'Green, still learning the ropes',
    mid: 'Reliable, knows the game',
    high: 'Experienced, sharp, worth the extra pay',
  };
  const roleDesc: Record<string, string> = {
    muscle: 'Enforcer. Handles problems with his hands.',
    runner: 'Fast on his feet. Moves product without getting caught.',
    lookout: 'Eyes on the street. Sees trouble before it arrives.',
    money_handler: 'Good with numbers. Counts clean.',
    fixer: 'Connects the dots. Solves problems before they start.',
  };

  return `${qualityDesc[attrs.quality]}. ${roleDesc[role] ?? 'Street worker.'}`;
}

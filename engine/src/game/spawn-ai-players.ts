/**
 * Spawn 100 AI player characters for the live game.
 *
 * Uses the same pipeline as the simulation's AI dealer spawner:
 * rollTraits → pickDrug → pickCity → LLM name → initializeNewPlayer.
 *
 * Each AI player gets: companion, beeper, 2-3 spots, faction standing, skills.
 */

// Env must be loaded before this module is imported
import {
  spawnAIDealer,
  initializeAIDealerSlots,
  buildGlobalUsedNames,
} from '../brain/ai-dealer-spawner.js';
import type { City, Drug } from '../config/game.js';
import type { PersonaProfile } from '../brain/types.js';

export interface SpawnedPlayer {
  playerId: string;
  persona: PersonaProfile;
  city: City;
  drug: Drug;
  slotIndex: number;
}

/**
 * Spawn N AI player characters across all 9 cities.
 * Each gets the full player init pipeline (companion, beeper, spots, faction).
 *
 * @param count Number of AI players to spawn (default 100)
 * @returns Array of spawned player records
 */
export async function spawnLiveAIPlayers(count: number = 100): Promise<SpawnedPlayer[]> {
  console.log(`  Spawning ${count} AI players...`);

  // Initialize slot records
  await initializeAIDealerSlots(count);

  // Build shared name set to prevent collisions across all spawns
  const sharedUsedNames = await buildGlobalUsedNames();

  const results: SpawnedPlayer[] = [];

  for (let i = 0; i < count; i++) {
    try {
      const result = await spawnAIDealer(i, { _sharedUsedNames: sharedUsedNames });
      results.push({
        playerId: result.playerId,
        persona: result.persona,
        city: result.city,
        drug: result.drug,
        slotIndex: i,
      });

      // Progress logging
      if ((i + 1) % 10 === 0) {
        const cities: Record<string, number> = {};
        for (const r of results) {
          cities[r.city] = (cities[r.city] || 0) + 1;
        }
        const dist = Object.entries(cities).map(([c, n]) => `${c}:${n}`).join(' ');
        console.log(`  [${i + 1}/${count}] ${dist}`);
      }
    } catch (err: any) {
      console.error(`  [${i + 1}/${count}] FAILED: ${err.message}`);
      // Continue spawning — don't let one failure stop the batch
    }
  }

  console.log(`  Spawned ${results.length}/${count} AI players`);
  return results;
}

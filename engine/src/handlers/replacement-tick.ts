/**
 * Replacement lifecycle — spawn replacements for dead/arrested NPCs.
 *
 * Delegates to the universal respawn system which creates FRESH characters
 * instead of zombie-resetting old agent rows.
 */

import { processRespawns } from '../brain/respawn-system.js';
import { simLogger } from '../sim/sim-logger.js';

/**
 * Called every 60 ticks from lifecycle-tick.ts.
 * Replaces dead/arrested agents with fresh characters and replenishes pools.
 */
export async function spawnReplacements(): Promise<void> {
  let stats;
  try {
    stats = await processRespawns();
  } catch (err: any) {
    console.error('[replacement] respawn error:', err.message);
    return;
  }
  simLogger.tickCounters.replacementSpawns += stats.agentsReplaced + stats.agentsPromoted + stats.poolsReplenished;
  if (stats.agentsReplaced > 0 || stats.agentsPromoted > 0 || stats.poolsReplenished > 0) {
    const parts: string[] = [];
    if (stats.agentsReplaced > 0) parts.push(`${stats.agentsReplaced} replaced`);
    if (stats.agentsPromoted > 0) parts.push(`${stats.agentsPromoted} promoted`);
    if (stats.poolsReplenished > 0) parts.push(`${stats.poolsReplenished} pools replenished`);
    if (stats.errors.length > 0) parts.push(`${stats.errors.length} errors`);
    console.log(`[replacement] ${parts.join(', ')}`);
  } else {
    console.log(`[replacement] No replacements needed`);
  }
}

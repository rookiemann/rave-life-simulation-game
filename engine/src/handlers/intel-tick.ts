/**
 * Intel lifecycle — discovery of street intel for active players.
 */

import * as Q from '../db/queries.js';
import { calculatePlayerRing } from '../engine/ring.js';
import { attemptIntelDiscovery } from '../engine/intel.js';

/** Per-tick: roll intel discovery for each active player in their current city */
export async function processIntelDiscovery(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let playersChecked = 0;

  for (const p of players) {
    if (p.status !== 'active' || !p.city) continue;

    // Get player's ring
    const ringInfo = await calculatePlayerRing(p.id);

    // Check for companion and scout crew
    const crew = await Q.getCrew(p.id);
    const hasScoutCrew = crew.some(c => c.role === 'lookout' || c.role === 'runner');
    const hasCompanion = !!p.companion_id;

    // Get faction standing in this city
    const faction = await Q.getFactionStanding(p.id, p.city);
    const standing = faction?.standing ?? 0;

    await attemptIntelDiscovery({
      playerId: p.id,
      city: p.city,
      ring: ringInfo.ring,
      standing,
      hasScoutCrew,
      hasCompanion,
    });
    playersChecked++;
  }

  if (playersChecked > 0) {
    console.log(`[intel] legacy discovery: checked ${playersChecked} players`);
  }
}

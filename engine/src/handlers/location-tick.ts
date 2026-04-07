/**
 * Location Tick -- automatic location transitions.
 * Runs every 6 ticks (~3 min).
 * - Idle at venue/spot > 12 ticks -> back to street
 * - Idle > 6 hours -> offline
 */

import * as Q from '../db/queries.js';
import { LOCATION_CONFIG } from '../config/location.js';

export async function processLocationTick(): Promise<void> {
  const players = await Q.getAlivePlayers();
  const now = Date.now();
  let transitions = 0;

  for (const p of players) {
    if (!p.is_alive) continue;
    if (p.status === 'in_jail' || p.status === 'in_prison') continue;

    const locType = (p as any).current_location_type ?? 'street';
    const lastAction = p.last_action_at ? new Date(p.last_action_at).getTime() : 0;
    const idleMs = now - lastAction;

    // Idle > 6 hours -> offline (unless traveling)
    if (locType !== 'traveling' && locType !== 'offline' && idleMs > 6 * 60 * 60 * 1000) {
      await Q.updatePlayer(p.id, {
        current_location_type: 'offline',
        current_location_id: null,
      } as any);
      transitions++;
      continue;
    }

    // At venue/spot and idle > ~6 min (12 ticks x 30s) -> back to street
    if ((locType === 'venue' || locType === 'spot') && idleMs > LOCATION_CONFIG.auto_street_after_idle_ticks * 30 * 1000) {
      await Q.updatePlayer(p.id, {
        current_location_type: 'street',
        current_location_id: null,
      } as any);
      transitions++;
    }
  }

  if (transitions > 0) {
    console.log(`[location] Auto-transitions: ${transitions} players.`);
  }
}

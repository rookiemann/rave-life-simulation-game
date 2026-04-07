/**
 * Companion travel nudges — context-aware SMS about vehicles, travel, housing.
 * Runs every 30 ticks (~15 min). Companion sends a relevant nudge SMS
 * based on player's current state.
 */

import * as Q from '../db/queries.js';
import { COMPANION_TRAVEL_NUDGES } from '../config/travel.js';
import { BEATER_VEHICLES } from '../config/travel.js';

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export async function processCompanionTravelNudges(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let nudgesSent = 0;
  const nudgeTypes: string[] = [];

  for (const player of players) {
    if (!player.is_alive || player.status !== 'active') continue;

    // Find companion
    const companions = await Q.getAgentsByArchetypeInCity('companion', player.city!);
    // Companion follows the player — find one assigned to this player
    const companion = companions.find((c: any) => {
      try {
        const state = typeof c.agent_state === 'string' ? JSON.parse(c.agent_state) : c.agent_state;
        return state?.assigned_player === player.id;
      } catch { return false; }
    }) ?? companions[0]; // fallback to any companion in city

    if (!companion) continue;

    // Rate limit: max 1 nudge per ~30 min (60 ticks)
    const aiState = await Q.getPlayerAiState(player.id) ?? {};
    const lastNudge = aiState.lastTravelNudge ?? 0;
    if (Date.now() - lastNudge < 15 * 60 * 1000) continue; // 15 min cooldown

    // Get player assets
    const assets = await Q.getPlayerAssets(player.id);
    const vehicles = assets.filter(a => a.asset_category === 'vehicle' && a.status === 'owned');
    const properties = assets.filter(a => a.asset_category === 'real_estate' && a.status === 'owned');

    let nudgeMsg: string | null = null;

    // Priority 1: No vehicle at all
    if (vehicles.length === 0 && player.cash_dirty > 1500) {
      // Only nudge if they can afford a beater
      nudgeMsg = pick(COMPANION_TRAVEL_NUDGES.no_vehicle);
    }
    // Priority 2: Only has beater, has cash for upgrade
    else if (vehicles.length > 0 && vehicles.every(v => (BEATER_VEHICLES as readonly string[]).includes(v.asset_name))) {
      if (player.cash_dirty > 5000) {
        // 30% chance to nag about upgrade
        if (Math.random() < 0.3) {
          nudgeMsg = pick(COMPANION_TRAVEL_NUDGES.after_breakdown);
        }
      }
    }
    // Priority 3: Shipping frequently but no stash house
    else if (!properties.some(p => (p as any).operational_role === 'stash_house')) {
      // Check recent shipments
      if (Math.random() < 0.15) {
        nudgeMsg = pick(COMPANION_TRAVEL_NUDGES.suggest_stash_house);
      }
    }
    // Priority 4: Never traveled, suggest expansion
    else if (!(aiState.recentTrips?.length > 0) && player.cash_dirty > 3000) {
      if (Math.random() < 0.2) {
        nudgeMsg = pick(COMPANION_TRAVEL_NUDGES.suggest_travel);
      }
    }
    // Priority 5: High ring, suggest Amsterdam
    else if (player.cash_dirty > 10000 && !aiState.passportFlagged) {
      const { calculatePlayerRing } = await import('../engine/ring.js');
      const ringInfo = await calculatePlayerRing(player.id);
      if (ringInfo.ring === 'cross_faction' || ringInfo.ring === 'source') {
        if (Math.random() < 0.10) {
          nudgeMsg = pick(COMPANION_TRAVEL_NUDGES.suggest_amsterdam);
        }
      }
    }

    if (nudgeMsg) {
      await Q.sendMessage(companion.id, 'agent', player.id, 'player', nudgeMsg);
      aiState.lastTravelNudge = Date.now();
      await Q.setPlayerAiState(player.id, aiState);
      nudgesSent++;
      // Determine nudge type for logging
      if (vehicles.length === 0) nudgeTypes.push('no_vehicle');
      else if (vehicles.every(v => (BEATER_VEHICLES as readonly string[]).includes(v.asset_name))) nudgeTypes.push('upgrade_vehicle');
      else nudgeTypes.push('other');
    }
  }

  if (nudgesSent > 0) {
    console.log(`[companion] ${nudgesSent} travel nudges sent (${nudgeTypes.join(', ')})`);
  }
}

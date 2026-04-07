/**
 * Leaderboard perks tick — runs every 30 ticks (~15 min).
 * Applies benefits for top-ranked players and creates pressure for #1.
 */

import * as Q from '../db/queries.js';
import { LEADERBOARD_PERKS } from '../config/economy.js';

export async function processLeaderboardPerksTick(): Promise<void> {
  // Get leaderboard rankings
  const players = await Q.getAlivePlayers();
  if (players.length === 0) return;

  // Calculate visible asset value for ranking
  const ranked: Array<{ id: string; value: number; name: string }> = [];
  for (const p of players) {
    if ((p as any).role === 'ai_dealer') continue; // Only human players
    try {
      const assets = await Q.getPlayerAssets(p.id);
      const visibleValue = assets
        .filter((a: any) => a.ownership_status === 'owned' || a.status === 'owned')
        .reduce((sum: number, a: any) => sum + (a.current_value ?? a.purchase_price ?? 0), 0);
      ranked.push({ id: p.id, value: visibleValue + p.cash_clean, name: p.street_name ?? p.username ?? 'Unknown' });
    } catch {
      ranked.push({ id: p.id, value: p.cash_clean, name: p.street_name ?? p.username ?? 'Unknown' });
    }
  }

  ranked.sort((a, b) => b.value - a.value);
  if (ranked.length === 0) return;

  let perksApplied = 0;
  const perkRecipients: string[] = [];

  // Apply perks based on rank
  for (let i = 0; i < ranked.length; i++) {
    const rank = i + 1;
    const player = ranked[i];
    let perks: typeof LEADERBOARD_PERKS.top_10 | null = null;

    if (rank === 1) {
      perks = LEADERBOARD_PERKS.top_1;
    } else if (rank <= 5) {
      perks = LEADERBOARD_PERKS.top_5;
    } else if (rank <= 10) {
      perks = LEADERBOARD_PERKS.top_10;
    }

    if (!perks) continue;

    perksApplied++;
    perkRecipients.push(`#${rank}:${player.name}`);

    // Crew loyalty bonus
    if (perks.crew_loyalty_tick > 0) {
      try {
        const crew = await Q.getCrew(player.id);
        for (const c of crew) {
          const newLoyalty = Math.min(100, (c.loyalty ?? 50) + perks.crew_loyalty_tick);
          await Q.updateCrewMember(c.id, { loyalty: newLoyalty });
        }
      } catch {}
    }

    // Connection offer chance (top 5/1 only)
    const offerChance = (perks as any).connection_offer_chance;
    if (offerChance && Math.random() < offerChance) {
      try {
        const p = await Q.getPlayer(player.id);
        if (p?.city && p.companion_player_id) {
          await Q.sendMessage(p.companion_player_id, 'player', player.id, 'player',
            `Yo, word is you're moving up. Got a connect who wants to meet you. Say the word and I'll set it up.`);
        }
      } catch {}
    }

    // Heat target multiplier for #1 (more cop attention)
    if (rank === 1 && LEADERBOARD_PERKS.top_1.heat_target_mult > 1.0) {
      try {
        const p = await Q.getPlayer(player.id);
        if (p?.city && p.heat > 10 && p.status !== 'in_jail' && p.status !== 'in_prison') {
          // Extra heat pressure — being #1 draws attention (skip if jailed)
          const extraHeat = 0.3; // small per-tick, adds up
          await Q.adjustHeat(player.id, extraHeat, p.city);
        }
      } catch {}
    }
  }

  if (perksApplied > 0) {
    console.log(`[leaderboard] perks applied to ${perksApplied} players: ${perkRecipients.join(', ')}`);
  }
}

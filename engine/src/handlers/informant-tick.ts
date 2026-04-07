/**
 * Informant Tick — D7: Informant intel generation + discovery risk.
 *
 * Runs every 60 ticks. Active informants provide intel on rivals.
 * 10% weekly discovery chance.
 */

import * as Q from '../db/queries.js';
import { query, execute } from '../db/sqlite.js';

export async function processInformants(): Promise<void> {
  const informants = await query<any>(
    `SELECT * FROM informants WHERE status = 'active'`
  );

  let intelCount = 0;
  let discovered = 0;

  for (const inf of informants) {
    // Weekly discovery risk: 10%
    // Check based on created_at — roughly once per week
    const ageMs = Date.now() - new Date(inf.created_at).getTime();
    const weeksSinceCreation = Math.floor(ageMs / (7 * 24 * 3600_000));
    const lastCheckWeek = inf.last_intel_at
      ? Math.floor((Date.now() - new Date(inf.last_intel_at).getTime()) / (7 * 24 * 3600_000))
      : weeksSinceCreation;

    if (lastCheckWeek >= 1 && Math.random() < 0.10) {
      // Caught!
      await execute(`UPDATE informants SET status = 'discovered' WHERE id = ?`, [inf.id]);

      // Notify player
      try {
        const player = await Q.getPlayer(inf.player_id);
        if (player?.companion_id) {
          const informantAgent = await Q.getAgent(inf.informant_agent_id);
          await Q.sendMessage(player.companion_id, 'agent', inf.player_id, 'player',
            `Your inside man got burned. ${informantAgent?.name ?? 'The informant'} was caught snooping. The rival knows it was you.`);
        }
      } catch { /* non-critical */ }

      discovered++;
      continue;
    }

    // Generate intel (every 60 ticks = roughly every 30min, but limited to useful intervals)
    const sinceLastIntel = inf.last_intel_at
      ? Date.now() - new Date(inf.last_intel_at).getTime()
      : Infinity;
    if (sinceLastIntel < 3600_000) continue; // at most once per hour

    // Get rival info
    const targetId = inf.target_agent_id ?? inf.target_player_id;
    if (!targetId) continue;

    let intelMessage = '';
    try {
      if (inf.target_agent_id) {
        const rival = await Q.getAgent(inf.target_agent_id);
        if (rival) {
          const state = rival.agent_state ? JSON.parse(rival.agent_state) : {};
          const accuracy = inf.intel_quality;
          const fuzz = (val: number) => Math.round(val * (0.8 + Math.random() * 0.4 * accuracy));

          intelMessage = `Intel on ${rival.name}: `;
          if (state.cash !== undefined) intelMessage += `Estimated cash ~$${fuzz(state.cash)}. `;
          if (state.heat !== undefined) intelMessage += `Heat level ~${fuzz(state.heat)}. `;
          if (rival.city) intelMessage += `Operating in ${rival.city}. `;
        }
      }
    } catch { /* non-critical */ }

    if (intelMessage) {
      try {
        const player = await Q.getPlayer(inf.player_id);
        if (player?.companion_id) {
          await Q.sendMessage(player.companion_id, 'agent', inf.player_id, 'player', intelMessage);
        }
      } catch { /* non-critical */ }
      intelCount++;
    }

    await execute(
      `UPDATE informants SET last_intel_at = datetime('now') WHERE id = ?`,
      [inf.id]
    );
  }

  if (intelCount > 0 || discovered > 0) {
    console.log(`[informants] ${intelCount} intel reports, ${discovered} informants discovered.`);
    try {
      const { simLogger } = await import('../sim/sim-logger.js');
      simLogger.tickCounters.informantIntelGenerated += intelCount;
      simLogger.tickCounters.informantsBurned += discovered;
      simLogger.logInformant({ type: 'tick_summary', playerId: '', intelQuality: intelCount, discovered: discovered > 0 });
    } catch {}
  }
}

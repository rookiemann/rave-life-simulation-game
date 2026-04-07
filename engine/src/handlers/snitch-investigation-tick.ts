/**
 * Snitch Investigation Tick — resolves active snitch investigations.
 *
 * Runs every 30 ticks. Checks players with active investigations (24h+ old).
 * Phase 5: D1
 */

import * as Q from '../db/queries.js';
import { query as rawQuery } from '../db/sqlite.js';

export async function processSnitchInvestigations(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let resolved = 0;

  for (const p of players) {
    const snitchId = (p as any).investigating_snitch_id;
    const startedAt = (p as any).snitch_investigation_started_at;
    if (!snitchId || !startedAt) continue;

    // Check if 24h has passed
    const elapsed = Date.now() - new Date(startedAt).getTime();
    if (elapsed < 24 * 3600_000) continue;

    // Resolve investigation
    // Base success: 40% + crew intel bonus
    const crew = await Q.getCrew(p.id);
    const crewIntelBonus = Math.min(0.15, crew.length * 0.03); // up to 15% from crew
    const successChance = 0.40 + crewIntelBonus;

    // Check if this snitch actually exists and is active
    const snitch = await Q.getAgent(snitchId);
    const snitchExists = snitch && snitch.status === 'active' && snitch.agent_type === 'snitch';

    if (snitchExists && Math.random() < successChance) {
      // Success: reveal snitch identity
      if (p.companion_id) {
        try {
          await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
            `Boss, I found your rat. It's ${snitch!.name}. They've been feeding the cops. What do you want to do about it?`);
        } catch { /* non-critical */ }
      }

      // Create memory
      try {
        const { createMemory } = await import('../services/memory-service.js');
        await createMemory({
          entityId: p.id,
          entityType: 'player',
          targetId: snitchId,
          eventType: 'snitch_identified',
          content: `Investigation revealed ${snitch!.name} as a snitch feeding information to police.`,
          emotionalWeight: 'negative',
          importance: 8,
          city: p.city,
        });
      } catch { /* non-critical */ }

      console.log(`[snitch-investigation] Player ${p.id} identified snitch ${snitchId} (${snitch!.name})`);
    } else {
      // Failure or no snitch
      if (p.companion_id) {
        try {
          await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
            snitchExists
              ? `Investigation came up dry. If there's a rat, they're good at hiding.`
              : `Your people came up clean. Nobody's talking. Cost of doing business.`);
        } catch { /* non-critical */ }
      }
    }

    // Clear investigation
    await Q.updatePlayer(p.id, {
      investigating_snitch_id: null,
      snitch_investigation_started_at: null,
    } as any);
    resolved++;
  }

  if (resolved > 0) {
    console.log(`[snitch-investigation] ${resolved} investigations resolved.`);
    try {
      const { simLogger } = await import('../sim/sim-logger.js');
      simLogger.tickCounters.snitchInvestigationsResolved += resolved;
    } catch {}
  }
}

/**
 * Federal Task Force Tick — D3 Part A: Endgame escalation.
 *
 * Runs every 120 ticks (~1 hour). Creates federal task forces against
 * high-value players. Task forces build cases at 2x rate with cross-city
 * coordination and financial evidence integration.
 */

import * as Q from '../db/queries.js';
import { query, execute } from '../db/sqlite.js';
import { randomUUID } from 'crypto';
import { FEDERAL_TASK_FORCE } from '../config/endgame.js';
import { RINGS } from '../config/economy.js';
import { simLogger } from '../sim/sim-logger.js';
import { processArrestTriggers } from './prison-tick.js';

function getPlayerRing(totalValue: number): string {
  for (const [ring, cfg] of Object.entries(RINGS)) {
    if (cfg.max_asset_value === null || totalValue <= cfg.max_asset_value) return ring;
  }
  return 'source';
}

export async function processFederalTaskForces(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let created = 0;
  let built = 0;

  for (const p of players) {
    if (!p.is_alive || p.status === 'dead') continue;

    // Check if player already has an active task force
    const existing = await query<any>(
      `SELECT * FROM federal_task_forces WHERE target_player_id = ? AND status = 'active'`,
      [p.id]
    );

    // Get player total value for ring calculation
    const assets = await Q.getPlayerAssets(p.id);
    const visibleValue = assets
      .filter((a: any) => a.ownership_status === 'owned')
      .reduce((sum: number, a: any) => sum + (a.current_value ?? a.purchase_price ?? 0), 0);
    const totalValue = visibleValue + p.cash_clean;
    const ring = getPlayerRing(totalValue);

    if (existing.length === 0) {
      // Check trigger conditions
      const triggersTaskForce =
        totalValue >= FEDERAL_TASK_FORCE.trigger_asset_value ||
        p.heat >= FEDERAL_TASK_FORCE.trigger_financial_heat ||
        FEDERAL_TASK_FORCE.trigger_rings.includes(ring);

      if (!triggersTaskForce) continue;

      // Create federal task force
      const id = randomUUID();
      const agentCount = Math.floor(
        FEDERAL_TASK_FORCE.min_agents +
        Math.random() * (FEDERAL_TASK_FORCE.max_agents - FEDERAL_TASK_FORCE.min_agents + 1)
      );

      // Assign federal agents (DEA + IRS, maybe Interpol)
      const agentIds: string[] = [];
      try {
        // Find DEA agents
        const dea = await Q.getAgentsByArchetypeInCity('cop', p.city ?? '');
        const federalAgents = dea.filter((a: any) => {
          const st = a.agent_state ? JSON.parse(a.agent_state) : {};
          return st.rank?.includes('dea') || st.rank?.includes('federal') || st.department === 'dea';
        });

        for (const fa of federalAgents.slice(0, agentCount)) {
          agentIds.push(fa.id);
        }

        // If not enough federal agents, use regular cops
        if (agentIds.length < agentCount) {
          for (const cop of dea) {
            if (agentIds.length >= agentCount) break;
            if (!agentIds.includes(cop.id)) agentIds.push(cop.id);
          }
        }
      } catch { /* non-critical */ }

      await execute(
        `INSERT INTO federal_task_forces (id, target_player_id, agents, case_strength, financial_evidence, status)
         VALUES (?, ?, ?, 0, 0, 'active')`,
        [id, p.id, JSON.stringify(agentIds)]
      );

      // Notify player via companion if they have a tier 3+ lawyer
      try {
        if (p.companion_id) {
          const connections = await query<any>(
            `SELECT c.*, a.agent_type FROM connections c
             JOIN agents a ON c.entity_b_id = a.id
             WHERE c.entity_a_id = ? AND c.entity_a_type = 'player'
               AND a.agent_type = 'lawyer' AND c.trust_score >= 60
               AND c.status = 'active'`,
            [p.id]
          );
          if (connections.length > 0) {
            await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
              `Boss, my lawyer contact says the feds have opened a file on you. DEA, IRS — the whole alphabet. You need to cool down or lawyer up seriously.`);
          }
        }
      } catch { /* non-critical */ }

      created++;
      try {
        simLogger.logFederalTaskForce({ type: 'created', playerId: p.id, taskForceId: id, agents: agentIds.length, trigger: ring });
      } catch {}
    } else {
      // Build existing case
      const tf = existing[0];
      let caseBoost = FEDERAL_TASK_FORCE.case_build_rate;

      // Financial evidence integration
      try {
        const finRows = await query<any>(
          `SELECT financial_heat FROM financial_heat WHERE player_id = ?`,
          [p.id]
        );
        if (finRows.length > 0 && Number(finRows[0].financial_heat) > FEDERAL_TASK_FORCE.financial_heat_threshold) {
          caseBoost += FEDERAL_TASK_FORCE.financial_heat_boost;
          await execute(
            `UPDATE federal_task_forces SET financial_evidence = MIN(100, financial_evidence + ?) WHERE id = ?`,
            [FEDERAL_TASK_FORCE.financial_heat_boost, tf.id]
          );
        }
      } catch { /* non-critical */ }

      // Cross-city heat feeds the case (heat in ANY city)
      try {
        const cityHeats = await query<any>(
          `SELECT SUM(heat) as total_heat FROM player_city_heat WHERE player_id = ?`,
          [p.id]
        );
        if (cityHeats.length > 0 && Number(cityHeats[0].total_heat) > 50) {
          caseBoost += 1; // extra boost from multi-city heat
        }
      } catch { /* non-critical */ }

      const newStrength = Math.min(100, Number(tf.case_strength) + caseBoost);

      // Check for conviction
      if (newStrength >= FEDERAL_TASK_FORCE.conviction_case_strength) {
        await execute(
          `UPDATE federal_task_forces SET case_strength = ?, status = 'convicted' WHERE id = ?`,
          [newStrength, tf.id]
        );

        // Federal arrest — severe consequences
        try {
          // Set heat to 100 to trigger arrest
          await Q.adjustHeat(p.id, 100 - p.heat, p.city ?? undefined);
        } catch { /* non-critical */ }

        if (p.companion_id) {
          try {
            await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
              `It's over. The feds just kicked in the door. Federal task force — DEA, IRS, the works. This is RICO-level.`);
          } catch { /* non-critical */ }
        }
        continue;
      }

      // Check dissolution conditions
      if (totalValue < FEDERAL_TASK_FORCE.dissolve_asset_threshold &&
          p.heat < FEDERAL_TASK_FORCE.dissolve_heat_threshold) {
        const ageMs = Date.now() - new Date(tf.created_at).getTime();
        const ageDays = ageMs / (24 * 3600_000);
        if (ageDays > FEDERAL_TASK_FORCE.dissolve_days) {
          await execute(
            `UPDATE federal_task_forces SET status = 'dissolved' WHERE id = ?`,
            [tf.id]
          );
          if (p.companion_id) {
            try {
              await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
                `Good news — word is the feds pulled their task force off you. Guess you flew under the radar long enough.`);
            } catch { /* non-critical */ }
          }
          continue;
        }
      }

      await execute(
        `UPDATE federal_task_forces SET case_strength = ? WHERE id = ?`,
        [newStrength, tf.id]
      );
      built++;
    }
  }

  if (created > 0 || built > 0) {
    console.log(`[federal-task-force] ${created} new, ${built} cases advancing.`);
    try {
      const { simLogger } = await import('../sim/sim-logger.js');
      simLogger.tickCounters.federalTaskForcesCreated += created;
      simLogger.tickCounters.federalCaseBuilds += built;
    } catch {}
  }
}

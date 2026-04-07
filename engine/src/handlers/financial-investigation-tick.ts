/**
 * Financial Investigation Tick — D4: IRS/financial heat tracking.
 *
 * Runs every 120 ticks (~1 hour). Tracks unexplained wealth,
 * large dirty cash purchases, and lifestyle jumps.
 */

import * as Q from '../db/queries.js';
import { query, execute } from '../db/sqlite.js';
import { randomUUID } from 'crypto';

export const FINANCIAL_HEAT = {
  dirty_asset_threshold: 10000,   // dirty cash asset purchases >$10K
  dirty_asset_heat: 3,
  wealth_growth_threshold: 50000, // >$50K/week with no venue income
  wealth_growth_heat: 5,
  lifestyle_jump_heat: 8,
  large_laundering_per_5k: 1,
  multi_city_heat: 4,

  thresholds: {
    flagged: 20,        // IRS review
    investigation: 40,  // active IRS investigation
    coordination: 60,   // IRS + DEA coordination (+5 drug case strength)
    rico: 80,           // RICO eligible — all assets at risk
  },

  decay_base: 0.5,           // per day
  decay_venue_bonus: 1.0,    // additional per day if player has venue income
  lawyer_challenge_cost: 3000,
  lawyer_challenge_reduction: 5,
  lawyer_challenge_cooldown_ms: 7 * 24 * 3600_000,
};

export async function processFinancialInvestigation(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let assessed = 0;

  for (const p of players) {
    if (p.status === 'in_jail' || p.status === 'in_prison') continue;

    // Get or create financial heat record
    let finRows = await query<any>(
      'SELECT * FROM financial_heat WHERE player_id = ?',
      [p.id]
    );

    if (finRows.length === 0) {
      const id = randomUUID();
      await execute(
        'INSERT INTO financial_heat (id, player_id) VALUES (?, ?)',
        [id, p.id]
      );
      finRows = [{ id, player_id: p.id, financial_heat: 0, large_transactions: 0, unexplained_wealth_weeks: 0, irs_investigation_active: false, irs_case_strength: 0 }];
    }

    const fin = finRows[0];
    let heatDelta = 0;

    // Check total visible wealth
    const totalWealth = p.cash_dirty + p.cash_clean;

    // Unexplained wealth: high cash + no venue income
    let hasVenueIncome = false;
    try {
      const assets = await Q.getPlayerAssets(p.id);
      hasVenueIncome = assets.some((a: any) => a.category === 'venue' || a.operational_role === 'front_business');
    } catch { /* non-critical */ }

    if (totalWealth > FINANCIAL_HEAT.wealth_growth_threshold && !hasVenueIncome) {
      heatDelta += FINANCIAL_HEAT.wealth_growth_heat;
    }

    // Decay financial heat
    let decayRate = FINANCIAL_HEAT.decay_base;
    if (hasVenueIncome) decayRate += FINANCIAL_HEAT.decay_venue_bonus;

    const newHeat = Math.max(0, Math.min(100, Number(fin.financial_heat) + heatDelta - decayRate));

    // Check if investigation should activate
    const wasActive = fin.irs_investigation_active;
    const isActive = newHeat >= FINANCIAL_HEAT.thresholds.investigation;

    // IRS + DEA coordination: feed drug case
    if (newHeat >= FINANCIAL_HEAT.thresholds.coordination) {
      try {
        // Find any active cop case against this player
        const cops = await Q.getAgentsByArchetypeInCity('cop', p.city ?? '');
        for (const cop of cops) {
          const state = cop.agent_state ? JSON.parse(cop.agent_state) : {};
          if (state.active_case_target === p.id) {
            state.case_strength = Math.min(100, (state.case_strength ?? 0) + 2);
            await Q.updateAgentState(cop.id, state);
            break;
          }
        }
      } catch { /* non-critical */ }
    }

    await execute(
      `UPDATE financial_heat SET
        financial_heat = ?,
        irs_investigation_active = ?,
        last_assessed = datetime('now')
       WHERE player_id = ?`,
      [newHeat, isActive ? 1 : 0, p.id]
    );

    // Notifications
    if (!wasActive && isActive && p.companion_id) {
      try {
        await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
          'Boss, word is the IRS is looking into your finances. Maybe talk to a lawyer about cleaning up your paper trail.');
      } catch { /* non-critical */ }
    }

    if (newHeat >= FINANCIAL_HEAT.thresholds.flagged) assessed++;
  }

  if (assessed > 0) {
    console.log(`[financial-investigation] ${assessed} players with elevated financial heat.`);
    try {
      const { simLogger } = await import('../sim/sim-logger.js');
      simLogger.tickCounters.financialHeatGained += assessed;
      simLogger.logFinancialEvent({ type: 'tick_summary', playerId: '', financialHeat: assessed, trigger: `${assessed} players flagged` });
    } catch {}
  }
}

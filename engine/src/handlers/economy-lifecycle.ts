/**
 * Economy lifecycle — lifestyle payments and crew wages.
 */

import * as Q from '../db/queries.js';
import { LIFESTYLE } from '../config/economy.js';
import { CREW } from '../config/social.js';
import { PARTY_MODE } from '../config/mode.js';
import type { LifestyleTier } from '../config/economy.js';
import type { City } from '../config/cities.js';

/** Deduct lifestyle costs from player cash */
export async function processLifestylePayments(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let paidCount = 0;
  let totalCost = 0;

  for (const p of players) {
    if (p.status === 'in_jail' || p.status === 'in_prison') continue;
    const tier = p.lifestyle_tier as LifestyleTier;
    const city = p.city as City;
    if (!tier || !city) continue;

    const tierConfig = LIFESTYLE[tier];
    if (!tierConfig) continue;

    const cost = tierConfig.weekly_cost[city] ?? 0;
    if (cost <= 0) continue;

    // Pay from clean cash first, then dirty
    if (p.cash_clean >= cost) {
      await Q.adjustCash(p.id, 0, -cost);
    } else {
      const remainder = cost - p.cash_clean;
      await Q.adjustCash(p.id, -remainder, -p.cash_clean);
    }
    paidCount++;
    totalCost += cost;
  }

  console.log(`[economy] Lifestyle payments: ${paidCount} players paid $${Math.round(totalCost)} total.`);
}

/**
 * Calculate dynamic weekly wage based on crew member's skills.
 * Base wage + skill premium for any production skills above 20.
 */
function calculateDynamicWage(baseWage: number, agentState: Record<string, any>): number {
  const chemistry = agentState.chemistry ?? 0;
  const cooking = agentState.cooking ?? 0;
  const charm = agentState.charm ?? 0;
  const bestSkill = Math.max(chemistry, cooking, charm);

  if (bestSkill < 20) return baseWage;

  // Skill premium: +2% per skill point above 20, up to +160% at skill 100
  const premium = (bestSkill - 20) * 0.02;
  return Math.round(baseWage * (1 + premium));
}

/** Deduct crew wages (skill-adjusted); if player can't pay, crew loyalty drops sharply */
export async function processCrewWages(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let paidCount = 0;
  let failedCount = 0;
  let totalWages = 0;
  let skillAdjustedCount = 0;

  for (const p of players) {
    const crew = await Q.getCrew(p.id);
    // Refresh player cash before processing crew to avoid stale balance issues
    let currentDirty = p.cash_dirty;
    let currentClean = p.cash_clean;

    for (const cm of crew) {
      // Get agent state for dynamic wage calculation
      const agent = await Q.getAgent(cm.agent_id);
      let agentState: Record<string, any> = {};
      try {
        if (agent?.agent_state) agentState = JSON.parse(agent.agent_state);
      } catch (err: any) { console.warn('[economy-lifecycle] parse agent_state for wage calc failed:', err.message); }

      let effectiveWage = calculateDynamicWage(cm.weekly_wage, agentState);

      // Apply player's wage multiplier (0.5x to 2.0x)
      const wageMult = (p as any).wage_multiplier ?? 1.0;
      effectiveWage = Math.round(effectiveWage * wageMult);

      // Party mode discount — crew accepts 50% cash if they party with you
      const playerMode = (p as any).player_mode ?? 'business';
      if (playerMode === 'party') {
        effectiveWage = Math.round(effectiveWage * PARTY_MODE.party_wage_discount);
      }

      // Update stored wage if it drifted significantly (>10% difference)
      if (Math.abs(effectiveWage - cm.weekly_wage) > cm.weekly_wage * 0.1) {
        await Q.updateCrewMember(cm.id, { weekly_wage: effectiveWage } as any);
        skillAdjustedCount++;
      }

      const totalCash = currentDirty + currentClean;
      if (totalCash >= effectiveWage) {
        // Pay from dirty cash first
        if (currentDirty >= effectiveWage) {
          await Q.adjustCash(p.id, -effectiveWage, 0);
          currentDirty -= effectiveWage;
        } else {
          const remainder = effectiveWage - currentDirty;
          await Q.adjustCash(p.id, -currentDirty, -remainder);
          currentDirty = 0;
          currentClean -= remainder;
        }
        await Q.logCashFlow(p.id, 'crew_salary', -effectiveWage, `crew wage: ${cm.role} ${cm.id.slice(0, 8)}`, p.city ?? undefined);
        paidCount++;
        totalWages += effectiveWage;

        // Wage satisfaction → loyalty drift
        if (wageMult < 0.8) {
          // Underpaying: loyalty drops 2-5 per pay cycle
          const loyaltyPenalty = Math.round(2 + (0.8 - wageMult) * 10);
          const newLoyalty = Math.max(0, cm.loyalty - loyaltyPenalty);
          await Q.updateCrewMember(cm.id, { loyalty: newLoyalty, wage_satisfaction: Math.max(0, (cm as any).wage_satisfaction ?? 50) - 10 } as any);
        } else if (wageMult > 1.2) {
          // Overpaying: loyalty grows 2-4 per pay cycle
          const loyaltyBonus = Math.round(2 + (wageMult - 1.2) * 5);
          const newLoyalty = Math.min(100, cm.loyalty + loyaltyBonus);
          await Q.updateCrewMember(cm.id, { loyalty: newLoyalty, wage_satisfaction: Math.min(100, ((cm as any).wage_satisfaction ?? 50) + 5) } as any);
        } else {
          // Paying on time at fair rate: loyalty gain (+2 per cycle)
          // Getting paid builds trust. Reliability is earned.
          const newLoyalty = Math.min(100, cm.loyalty + 2);
          await Q.updateCrewMember(cm.id, { loyalty: newLoyalty, wage_satisfaction: Math.min(100, ((cm as any).wage_satisfaction ?? 50) + 3) } as any);
        }
      } else {
        // Can't pay — loyalty drops (reduced from -5 to -3 to give players time to recover)
        const newLoyalty = Math.max(0, cm.loyalty - 3);
        await Q.updateCrewMember(cm.id, { loyalty: newLoyalty });
        failedCount++;
      }
    }
  }

  console.log(
    `[economy] Crew wages: ${paidCount} paid ($${Math.round(totalWages)} total), ${failedCount} unpaid (loyalty penalized). ${skillAdjustedCount} wages skill-adjusted.`
  );
}

/**
 * D12: Decay diplomatic pouch customs scrutiny over time.
 * Players who stop using the diplomatic pouch gradually lose scrutiny.
 */
export async function decayCustomsScrutiny(): Promise<void> {
  const { DIPLOMATIC_SCRUTINY } = await import('../config/amsterdam.js');
  const players = await Q.getAlivePlayers();
  let decayedCount = 0;

  for (const p of players) {
    const scrutiny = (p as any).customs_scrutiny_pct ?? 0;
    if (scrutiny <= 0) continue;

    const lastShipment = (p as any).customs_last_shipment_at;
    if (!lastShipment) continue;

    const daysSince = (Date.now() - new Date(lastShipment).getTime()) / (24 * 3600_000);

    // Decay scrutiny by 1% per 7 days of inactivity
    if (daysSince >= 7) {
      const weeksInactive = Math.floor(daysSince / 7);
      const decayAmt = Math.min(scrutiny, weeksInactive * DIPLOMATIC_SCRUTINY.decay_per_7_days);
      const newScrutiny = Math.max(0, scrutiny - decayAmt);

      const updates: Record<string, any> = { customs_scrutiny_pct: newScrutiny };

      // Reset 30-day run counter if >30 days inactive
      if (daysSince >= 30) {
        updates.customs_runs_30d = 0;
      }

      await Q.updatePlayer(p.id, updates as any);
      decayedCount++;
    }
  }

  if (decayedCount > 0) {
    console.log(`[economy] Customs scrutiny decayed for ${decayedCount} players.`);
  }
}

/** Expire old place chat messages (called every 10 ticks) */
export async function cleanupPlaceMessages(): Promise<void> {
  try {
    const expired = await Q.expirePlaceMessages();
    if (expired > 0) {
      console.log(`[economy] Expired ${expired} place messages.`);
    }
  } catch { /* non-critical */ }
}

/**
 * Expire temporary soldiers (kingpin_daughter ability).
 * Checks all alive players for expired temp soldiers and marks them as 'quit'.
 */
export async function expireTempSoldiers(): Promise<void> {
  const players = await Q.getAlivePlayers();
  const now = Date.now();
  let expiredCount = 0;

  for (const p of players) {
    const aiState = await Q.getPlayerAiState(p.id);
    if (!aiState?.tempSoldiersUntil || !aiState.tempSoldierIds?.length) continue;
    if (now < aiState.tempSoldiersUntil) continue;

    // Soldiers expired — mark as quit
    for (const crewId of aiState.tempSoldierIds) {
      await Q.updateCrewMember(crewId, { status: 'quit' as any });
    }

    // Clean up ai_state
    delete aiState.tempSoldiersUntil;
    delete aiState.tempSoldierIds;
    // Keep tempSoldiersCooldown — it persists after expiry
    await Q.setPlayerAiState(p.id, aiState);
    expiredCount++;

    // Notify player
    if (p.companion_id) {
      await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
        'The kingpin\'s soldiers have been recalled. They served their 48 hours.');
    }
  }

  if (expiredCount > 0) {
    console.log(`[economy] Expired temp soldiers for ${expiredCount} players.`);
  }
}

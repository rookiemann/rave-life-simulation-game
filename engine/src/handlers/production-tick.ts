/**
 * Production Tick Handler — processes multi-tick production jobs.
 *
 * Called every tick from lifecycle:
 * 1. Decrement ticks_remaining for all active jobs
 * 2. Complete jobs that have finished (calculate purity, failure, inventory)
 * 3. Generate trickle heat for active jobs
 * 4. Raid check for high-heat players
 */

import * as Q from '../db/queries.js';
import { calculatePurity, PRODUCTION_HEAT_MODIFIERS } from '../config/production.js';
import { PRODUCTION } from '../config/production.js';
import type { ProducibleDrug } from '../config/production.js';
import { PRODUCTION_SKILL_GATES } from '../config/skills.js';
import { getProductionFailureReduction, getProductionYieldBonus, getCookingYieldBonus, getCharmYieldBonus } from '../config/skills.js';
import { getSkillLevels, grantActionXP } from '../engine/skills.js';
import { DRUGS } from '../config/drugs.js';
import { pushToPlayer } from '../stubs/ws-stubs.js';

/**
 * Process all active production jobs.
 * Called every slow tick.
 */
export async function processProductionTick(): Promise<void> {
  // 1. Decrement all active jobs
  await Q.tickProductionJobs();

  // 2. Process completed jobs
  const completed = await Q.getCompletedProductionJobs();
  const completedResults: Array<{ drug: string; purity: number; player: string; failed: boolean }> = [];
  let raidCount = 0;
  let activeJobCount = 0;
  let skillMarkedCount = 0;

  for (const job of completed) {
    completedResults.push({
      drug: job.drug_type,
      purity: 0, // filled in by processCompletedJob log
      player: job.player_id,
      failed: false,
    });
    await processCompletedJob(job);
  }

  // 3. Generate trickle heat for active jobs + mark skills as used
  const players = await Q.getAlivePlayers();
  for (const player of players) {
    const jobs = await Q.getActiveProductionJobs(player.id);
    activeJobCount += jobs.length;
    // Check player's production property for heat modifier
    let propertyHeatReduction = 0;
    try {
      const cityAssets = await Q.getPlayerAssetsByCity(player.id, player.city ?? '');
      const prodProperty = cityAssets.find((a: any) =>
        a.asset_category === 'real_estate' && ['stash_house', 'safe_house'].includes(a.operational_role ?? '')
      );
      if (prodProperty?.operational_role === 'safe_house') {
        propertyHeatReduction = PRODUCTION_HEAT_MODIFIERS.safe_house_reduction;
      }
    } catch { /* best-effort */ }

    for (const job of jobs) {
      // Trickle heat: total heat spread across total ticks, reduced by property
      const config = PRODUCTION[job.drug_type as ProducibleDrug];
      if (!config) continue;
      const rawTickHeat = (config.heat_per_unit * job.quantity) / job.ticks_total;
      const tickHeat = rawTickHeat * (1 - propertyHeatReduction);
      if (tickHeat > 0) {
        await Q.adjustHeat(player.id, tickHeat);
      }

      // Mark crew producer's skill as recently used while job is active
      if (job.producer_type === 'crew') {
        const skillGate = PRODUCTION_SKILL_GATES[job.drug_type];
        if (skillGate) {
          const agent = await Q.getAgent(job.producer_id);
          if (agent?.agent_state) {
            try {
              const st = JSON.parse(agent.agent_state);
              const used = new Set(st.recently_used_skills ?? []);
              used.add(skillGate.skill);
              st.recently_used_skills = [...used];
              await Q.updateAgent(agent.id, { agent_state: JSON.stringify(st) } as any);
              skillMarkedCount++;
            } catch { /* */ }
          }
        }
      }
    }

    // 4. Raid check: high-heat producing players (reuse jobs from step 3)
    if (player.heat > 80) {
      if (jobs.length > 0 && Math.random() < 0.05) {
        // Raid! Destroy a random active job
        const raidTarget = jobs[Math.floor(Math.random() * jobs.length)];
        await Q.completeProductionJob(raidTarget.id, 'raided');
        await Q.adjustHeat(player.id, 10);

        await Q.dispatchEvent('production.raided', {
          player_id: player.id,
          job_id: raidTarget.id,
          drug_type: raidTarget.drug_type,
          quantity_lost: raidTarget.quantity,
          city: raidTarget.city,
        }, { priority: 'high', energy: 0.8, targetPlayerId: player.id });

        pushToPlayer(player.id, {
          type: 'production.raided',
          data: { drug_type: raidTarget.drug_type, quantity_lost: raidTarget.quantity },
        });

        raidCount++;
        console.log(`[production] RAID: ${raidTarget.drug_type} lab raided, ${raidTarget.quantity} units lost (player heat=${Math.round(player.heat)})`);
      }
    }
  }

  // Summary log
  const completedStr = completed.length > 0
    ? completed.map(j => `${j.drug_type} qty=${j.quantity} player=${j.player_id.slice(0, 8)}`).join(', ')
    : 'none';
  console.log(
    `[production] ${activeJobCount} active jobs ticked. ${completed.length} completed: ${completedStr}. ${raidCount} raids. ${skillMarkedCount} skills marked used.`
  );
}

async function processCompletedJob(job: any): Promise<void> {
  const drugType = job.drug_type as ProducibleDrug;
  const config = PRODUCTION[drugType];
  if (!config) {
    await Q.completeProductionJob(job.id, 'failed');
    return;
  }

  // Determine producer's skill level
  const gate = PRODUCTION_SKILL_GATES[drugType];
  if (!gate) {
    await Q.completeProductionJob(job.id, 'failed');
    return;
  }

  // Get producer's skills (either player or crew agent)
  let producerSkillLevel = 0;
  if (job.producer_type === 'player') {
    const skills = await getSkillLevels(job.producer_id);
    producerSkillLevel = skills[gate.skill as keyof typeof skills] ?? 0;
  } else {
    // Crew member — get from agent_state
    const agent = await Q.getAgent(job.producer_id);
    if (agent?.agent_state) {
      try {
        const state = JSON.parse(agent.agent_state);
        producerSkillLevel = state[gate.skill] ?? state[`${gate.skill}_skill`] ?? 0;
      } catch { /* */ }
    }
  }

  // Calculate final purity
  let purity = calculatePurity(producerSkillLevel);

  // Girlfriend ability: purity_boost (chemist_daughter — +10 base purity)
  try {
    const { hasGirlfriendAbility } = await import('../engine/girlfriend.js');
    if (await hasGirlfriendAbility(job.player_id, 'purity_boost')) {
      purity = Math.min(100, purity + 10);
    }
    // Girlfriend ability: pharma_grade_steroids (doctor_daughter — auto 95 purity for steroids)
    if (drugType === 'steroids' && await hasGirlfriendAbility(job.player_id, 'pharma_grade_steroids')) {
      purity = Math.max(purity, 95);
    }
  } catch { /* non-critical */ }

  // Failure check (reduced by skill)
  const failureReduction = getProductionFailureReduction(producerSkillLevel);
  const adjustedFailure = config.failure_chance * (1 - failureReduction);

  let actualQuantity = job.quantity;
  let failed = false;

  if (Math.random() < adjustedFailure) {
    // Partial failure — lose 30-70%
    const lossRatio = 0.3 + Math.random() * 0.4;
    actualQuantity = Math.max(1, Math.round(job.quantity * (1 - lossRatio)));
    failed = true;
  }

  // Apply yield bonus on success
  if (!failed) {
    let yieldBonus = 0;
    if (gate.skill === 'chemistry') yieldBonus = getProductionYieldBonus(producerSkillLevel);
    else if (gate.skill === 'cooking') yieldBonus = getCookingYieldBonus(producerSkillLevel);
    else if (gate.skill === 'charm') yieldBonus = getCharmYieldBonus(producerSkillLevel);
    actualQuantity = Math.round(job.quantity * (1 + yieldBonus));
  }

  if (failed) {
    await Q.completeProductionJob(job.id, 'failed');
  } else {
    await Q.completeProductionJob(job.id, 'completed');
  }

  // Add inventory with purity
  if (actualQuantity > 0) {
    const drugUnit = DRUGS[drugType as keyof typeof DRUGS]?.unit ?? 'unit';
    await Q.addInventory({
      player_id: job.player_id,
      drug_type: drugType,
      quantity: actualQuantity,
      unit: drugUnit,
      buy_price_per_unit: job.total_cost / job.quantity,
      connection_tier: 0,
      stash_location: job.city,
      purity,
      producer_id: job.producer_id,
    });
  }

  // Completion heat burst — finishing a batch draws attention (packaging, movement, etc.)
  // Failed batches are worse (chemical spill, fire risk, emergency cleanup)
  const burstMult = failed ? PRODUCTION_HEAT_MODIFIERS.failure_burst_multiplier : 1.0;
  const completionHeat = PRODUCTION_HEAT_MODIFIERS.completion_burst * burstMult;
  if (completionHeat > 0) {
    // Check for safe_house reduction on completion burst too
    let burstReduction = 0;
    try {
      const cityAssets = await Q.getPlayerAssetsByCity(job.player_id, job.city ?? '');
      const prodProperty = cityAssets.find((a: any) =>
        a.asset_category === 'real_estate' && ['stash_house', 'safe_house'].includes(a.operational_role ?? '')
      );
      if (prodProperty?.operational_role === 'safe_house') {
        burstReduction = PRODUCTION_HEAT_MODIFIERS.safe_house_reduction;
      }
    } catch { /* best-effort */ }
    await Q.adjustHeat(job.player_id, completionHeat * (1 - burstReduction));
  }

  // Mark producer's skill as recently used (prevents skill decay)
  if (job.producer_type === 'crew' && gate) {
    const agent = await Q.getAgent(job.producer_id);
    if (agent?.agent_state) {
      try {
        const st = JSON.parse(agent.agent_state);
        const used = new Set(st.recently_used_skills ?? []);
        used.add(gate.skill);
        st.recently_used_skills = [...used];
        await Q.updateAgent(agent.id, { agent_state: JSON.stringify(st) } as any);
      } catch { /* non-critical */ }
    }
  }

  // Grant drug-specific XP to player
  const actionKey = failed
    ? `produce_${drugType}_fail` as const
    : `produce_${drugType}_success` as const;
  await grantActionXP(job.player_id, actionKey);

  // Girlfriend abilities: chemistry/cooking XP boosts (bonus XP grant)
  if (!failed) {
    try {
      const { hasGirlfriendAbility } = await import('../engine/girlfriend.js');
      // chemist_daughter: chemistry XP 2x (grant additional XP = 1 extra)
      if (gate.skill === 'chemistry' && await hasGirlfriendAbility(job.player_id, 'chemistry_xp_boost')) {
        await grantActionXP(job.player_id, actionKey); // double XP = 2nd grant
      }
      // vet_daughter: cooking XP 1.5x (grant 50% chance of extra XP)
      if (gate.skill === 'cooking' && await hasGirlfriendAbility(job.player_id, 'cooking_xp_boost')) {
        if (Math.random() < 0.5) {
          await grantActionXP(job.player_id, actionKey); // 50% chance = ~1.5x average
        }
      }
    } catch { /* non-critical */ }
  }

  // Dispatch event
  const eventType = failed ? 'production.failed' : 'production.completed';
  await Q.dispatchEvent(eventType, {
    player_id: job.player_id,
    job_id: job.id,
    drug_type: drugType,
    quantity_produced: actualQuantity,
    purity,
    failed,
    city: job.city,
  }, { targetPlayerId: job.player_id, energy: 0.4 });

  pushToPlayer(job.player_id, {
    type: eventType,
    data: { drug_type: drugType, quantity: actualQuantity, purity, failed },
  });

  if (!failed) {
    console.log(`[production] Completed: ${drugType} qty=${actualQuantity} purity=${purity}% player=${job.player_id.slice(0, 8)}`);
  } else {
    console.log(`[production] FAILED: ${drugType} qty=${actualQuantity}/${job.quantity} (partial loss) player=${job.player_id.slice(0, 8)}`);
  }
  try {
    const { simLogger } = await import('../sim/sim-logger.js');
    simLogger.logProduction({
      type: failed ? 'failed' : 'completed',
      playerId: job.player_id,
      drugType, quantity: actualQuantity, purity,
    });
  } catch {}
}

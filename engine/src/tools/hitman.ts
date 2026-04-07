/**
 * Hitman tools — contract killer agent actions.
 */

import type { ToolDefinition } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';
import { HIT } from '../config/game.js';
import { simLogger } from '../sim/sim-logger.js';

// ── surveil_hit_target ───────────────────────────────────

export const surveilHitTargetDef: ToolDefinition = {
  name: 'surveil_hit_target',
  description: 'Surveil the hit target to improve success probability.',
  parameters: [
    { name: 'target_id', type: 'string', description: 'Target to surveil', required: true },
  ],
  category: 'hitman',
};

export const surveilHitTargetExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_id as string;

  if (!targetId) return { success: false, error: 'target_id is required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Hitman agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  if (!state.active_contract) {
    return { success: false, error: 'No active contract' };
  }

  // Get target info for modifiers
  const targetPlayer = await Q.getPlayer(targetId);
  let muscleCount = 0;
  let lookoutCount = 0;
  let targetHeat = 0;

  if (targetPlayer) {
    targetHeat = targetPlayer.heat;
    const crew = await Q.getCrew(targetId);
    muscleCount = crew.filter(c => c.role === 'muscle').length;
    lookoutCount = crew.filter(c => c.role === 'lookout').length;
  }

  // Base increase: 5-15%
  const baseIncrease = 0.05 + Math.random() * 0.10;

  // Apply modifiers
  const muscleMod = muscleCount * HIT.mod_target_muscle; // -3% each
  const lookoutMod = lookoutCount * HIT.mod_target_lookout; // -2% each
  const heatMod = targetHeat * HIT.mod_target_heat; // +0.1% per heat point

  const totalIncrease = baseIncrease + muscleMod + lookoutMod + heatMod;
  const newRate = Math.min(HIT.max_success_prob, (state.success_rate ?? 0.1) + totalIncrease);
  state.success_rate = Math.round(newRate * 1000) / 1000;

  await Q.updateAgent(characterId, { agent_state: JSON.stringify(state) });

  return {
    success: true,
    result: `Surveillance complete. Success rate: ${(state.success_rate * 100).toFixed(1)}% (+${(totalIncrease * 100).toFixed(1)}%). Muscle: ${muscleCount}, Lookouts: ${lookoutCount}.`,
    sideEffects: [{
      type: 'hitman.assigned',
      source: characterId,
      target: targetId,
      data: { successRate: state.success_rate, muscleCount, lookoutCount, targetHeat },
      importance: 5,
      timestamp: Date.now(),
    }],
  };
};

// ── execute_hit ──────────────────────────────────────────

export const executeHitDef: ToolDefinition = {
  name: 'execute_hit',
  description: 'Execute the hit contract on the target.',
  parameters: [
    { name: 'target_id', type: 'string', description: 'Target to hit', required: true },
  ],
  category: 'hitman',
};

export const executeHitExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_id as string;

  if (!targetId) return { success: false, error: 'target_id is required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Hitman agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  if (!state.active_contract) {
    return { success: false, error: 'No active contract' };
  }

  const successRate = state.success_rate ?? 0.1;
  const roll = Math.random();
  const success = roll < successRate;

  const patronId = state.patron_id ?? null;
  const city = agent.city ?? '';

  if (success) {
    simLogger.tickCounters.hitsExecuted++;
    // Target killed
    const targetPlayer = await Q.getPlayer(targetId);
    if (targetPlayer) {
      await Q.updatePlayer(targetId, {
        is_alive: false,
        status: 'dead' as any,
        death_cause: 'hit',
        death_at: new Date(Date.now()) as any,
      });
    } else {
      // Target might be an agent
      await Q.updateAgent(targetId, { status: 'dead' });
    }

    // Hitman gets paid
    const payment = state.contract_payment ?? 0;
    await Q.updateAgent(characterId, { cash: agent.cash + payment });

    // ── Full consequence engine for the PATRON ──
    let resolutionConsequences: string[] = [];
    if (patronId) {
      try {
        const { processHitResolution } = await import('../engine/offensive-actions.js');
        const result = await processHitResolution(patronId, targetId, characterId, true, city);
        resolutionConsequences = result.consequences;
      } catch (err: any) {
        console.warn('[hitman] hit resolution processing error:', err.message);
        // Fallback: at minimum apply heat
        await Q.adjustHeat(patronId, HIT.success_heat);
      }
    }

    // Clear contract
    state.active_contract = null;
    state.contract_payment = 0;
    state.patron_id = null;
    state.success_rate = 0.1;
    await Q.updateAgent(characterId, { agent_state: JSON.stringify(state) });

    return {
      success: true,
      result: `Hit successful. Target eliminated. Payment: $${payment}. Consequences: ${resolutionConsequences.join(', ')}`,
      sideEffects: [{
        type: 'hit.resolved',
        source: characterId,
        target: targetId,
        data: { outcome: 'success', payment, patronId, consequences: resolutionConsequences },
        importance: 10,
        timestamp: Date.now(),
      }],
    };
  }

  // ── FAILED HIT — full consequence engine ──
  simLogger.tickCounters.hitsFailed++;

  let resolutionConsequences: string[] = [];
  if (patronId) {
    try {
      const { processHitResolution } = await import('../engine/offensive-actions.js');
      const result = await processHitResolution(patronId, targetId, characterId, false, city);
      resolutionConsequences = result.consequences;
    } catch (err: any) {
      console.warn('[hitman] hit resolution processing error:', err.message);
      // Fallback: apply basic consequences
      const targetPlayer = await Q.getPlayer(targetId);
      if (targetPlayer) await Q.adjustHeat(targetId, (HIT as any).fail_target_heat ?? 15);
    }
  }

  // Clear contract — hitman's rep takes a hit
  state.active_contract = null;
  state.contract_payment = 0;
  state.patron_id = null;
  state.success_rate = Math.max(0.05, (state.success_rate ?? 0.1) - 0.05);
  await Q.updateAgent(characterId, { agent_state: JSON.stringify(state) });

  return {
    success: true,
    result: `Hit FAILED. Target survives. Consequences: ${resolutionConsequences.join(', ')}`,
    sideEffects: [{
      type: 'hit.resolved',
      source: characterId,
      target: targetId,
      data: { outcome: 'failed', patronId, consequences: resolutionConsequences },
      importance: 10,
      timestamp: Date.now(),
    }],
  };
};

// ── abort_hit ────────────────────────────────────────────

export const abortHitDef: ToolDefinition = {
  name: 'abort_hit',
  description: 'Abort the hit contract. Returns partial payment.',
  parameters: [
    { name: 'reason', type: 'string', description: 'Why aborting', required: false },
  ],
  category: 'hitman',
};

export const abortHitExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const reason = args.reason as string ?? 'Too risky';

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Hitman agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  if (!state.active_contract) {
    return { success: false, error: 'No active contract to abort' };
  }

  const patronId = state.patron_id;
  const payment = state.contract_payment ?? 0;
  const refund = Math.round(payment * 0.30);

  // Return 30% to patron
  if (patronId && refund > 0) {
    const patron = await Q.getPlayer(patronId);
    if (patron) {
      await Q.adjustCash(patronId, refund, 0);
    }
  }

  // Reputation hit: success_rate base drops
  state.active_contract = null;
  state.contract_payment = 0;
  state.patron_id = null;
  state.success_rate = Math.max(0.05, (state.success_rate ?? 0.1) - 0.03);
  await Q.updateAgent(characterId, { agent_state: JSON.stringify(state) });

  return {
    success: true,
    result: `Contract aborted. Returned $${refund} (30%) to patron. Reason: ${reason}.`,
    sideEffects: [{
      type: 'hit.resolved',
      source: characterId,
      target: patronId,
      data: { outcome: 'aborted', refund, reason },
      importance: 5,
      timestamp: Date.now(),
    }],
  };
};

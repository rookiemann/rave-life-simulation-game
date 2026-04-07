/**
 * Lawyer tools — criminal defense attorney actions.
 */

import type { ToolDefinition } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';

// ── reduce_heat ──────────────────────────────────────────

export const reduceHeatDef: ToolDefinition = {
  name: 'reduce_heat',
  description: 'Use legal channels to reduce client heat by 3-8 points.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Client player ID', required: true },
  ],
  category: 'lawyer',
};

export const reduceHeatExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const characterId = context?.characterId ?? '';

  if (!targetId) return { success: false, error: 'target_player_id is required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Lawyer agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  const lawyerTier = state.lawyer_tier ?? 1;
  const activeClients = state.active_clients ?? 0;
  const maxClients = lawyerTier * 3;

  if (activeClients >= maxClients) {
    return { success: false, error: `At capacity. Max clients: ${maxClients}` };
  }

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Client not found' };

  // Heat reduction: 3-8 scaled by lawyer tier
  const reduction = 3 + Math.floor(Math.random() * 6) * (lawyerTier / 3);
  const roundedReduction = Math.round(reduction * 10) / 10;

  // Fee: $500-5000 based on tier
  const fee = 500 * lawyerTier + Math.floor(Math.random() * 1000) * lawyerTier;
  const totalCash = player.cash_dirty + player.cash_clean;
  if (totalCash < fee) {
    return { success: false, error: `Client can't afford fee: $${fee}` };
  }

  // Apply reduction
  await Q.adjustHeat(targetId, -roundedReduction);

  // Charge fee (dirty cash first)
  if (player.cash_dirty >= fee) {
    await Q.adjustCash(targetId, -fee, 0);
  } else {
    const remainder = fee - player.cash_dirty;
    await Q.adjustCash(targetId, -player.cash_dirty, -remainder);
  }
  await Q.logCashFlow(targetId, 'lawyer', -fee, 'heat reduction service', player.city ?? undefined);

  // Pay lawyer
  await Q.updateAgent(characterId, { cash: agent.cash + fee });

  return {
    success: true,
    result: `Reduced client heat by ${roundedReduction} points. Fee: $${fee}. Client heat: ${Math.max(0, player.heat - roundedReduction).toFixed(1)}.`,
    sideEffects: [{
      type: 'agent.action.legal_service',
      source: characterId,
      target: targetId,
      data: { service: 'reduce_heat', reduction: roundedReduction, fee, lawyerTier },
      importance: 3,
      timestamp: Date.now(),
    }],
  };
};

// ── interfere_case ───────────────────────────────────────

export const interfereCaseDef: ToolDefinition = {
  name: 'interfere_case',
  description: 'File procedural challenges to reduce active case strength by 10-20 points.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Client player ID', required: true },
  ],
  category: 'lawyer',
};

export const interfereCaseExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const characterId = context?.characterId ?? '';

  if (!targetId) return { success: false, error: 'target_player_id is required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Lawyer agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const lawyerTier = state.lawyer_tier ?? 1;

  const activeCase = await Q.getActiveCase(targetId);
  if (!activeCase) return { success: false, error: 'No active case for this client' };

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Client not found' };

  // Reduction: 10-20, higher tier = more reduction
  const baseReduction = 10 + Math.floor(Math.random() * 11);
  const reduction = Math.round(baseReduction * (1 + (lawyerTier - 1) * 0.3));

  // Fee: $1000-3000 per tier
  const fee = 1000 * lawyerTier + Math.floor(Math.random() * 2000);
  const totalCash = player.cash_dirty + player.cash_clean;
  if (totalCash < fee) {
    return { success: false, error: `Client can't afford fee: $${fee}` };
  }

  const newStrength = Math.max(0, activeCase.case_strength - reduction);
  await Q.updateCase(activeCase.id, { case_strength: newStrength });

  // Charge fee (dirty cash first)
  if (player.cash_dirty >= fee) {
    await Q.adjustCash(targetId, -fee, 0);
  } else {
    const remainder = fee - player.cash_dirty;
    await Q.adjustCash(targetId, -player.cash_dirty, -remainder);
  }
  await Q.logCashFlow(targetId, 'lawyer', -fee, 'case appeal', player.city ?? undefined);
  await Q.updateAgent(characterId, { cash: agent.cash + fee });

  // If case is weak enough, it may be dismissed
  let dismissed = false;
  if (newStrength < 30) {
    dismissed = Math.random() < 0.4;
    if (dismissed) {
      await Q.updateCase(activeCase.id, {
        stage: 'resolved' as any,
        outcome: 'dismissed' as any,
      });
      await Q.updatePlayer(targetId, {
        status: 'active' as any,
        active_case_id: null,
      });
    }
  }

  return {
    success: true,
    result: `Case strength reduced by ${reduction} to ${newStrength}/100. Fee: $${fee}.${dismissed ? ' CASE DISMISSED!' : ''}`,
    sideEffects: [{
      type: 'agent.action.legal_service',
      source: characterId,
      target: targetId,
      data: { service: 'interfere_case', reduction, newStrength, fee, dismissed },
      importance: dismissed ? 7 : 4,
      timestamp: Date.now(),
    }],
  };
};

// ── negotiate ────────────────────────────────────────────

export const negotiateDef: ToolDefinition = {
  name: 'negotiate',
  description: 'Negotiate a plea deal or reduced charges for the client.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Client player ID', required: true },
  ],
  category: 'lawyer',
};

export const negotiateExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const characterId = context?.characterId ?? '';

  if (!targetId) return { success: false, error: 'target_player_id is required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Lawyer agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const lawyerTier = state.lawyer_tier ?? 1;

  const activeCase = await Q.getActiveCase(targetId);
  if (!activeCase) return { success: false, error: 'No active case for this client' };

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Client not found' };

  // Fee based on tier
  const fee = 2000 * lawyerTier + Math.floor(Math.random() * 3000);
  const totalCash = player.cash_dirty + player.cash_clean;
  if (totalCash < fee) {
    return { success: false, error: `Client can't afford fee: $${fee}` };
  }

  // Roll for success based on tier and case strength
  const successChance = Math.max(0.05, 0.3 + (lawyerTier * 0.15) - (activeCase.case_strength / 200));
  const success = Math.random() < successChance;

  // Charge fee regardless (dirty cash first)
  if (player.cash_dirty >= fee) {
    await Q.adjustCash(targetId, -fee, 0);
  } else {
    const remainder = fee - player.cash_dirty;
    await Q.adjustCash(targetId, -player.cash_dirty, -remainder);
  }
  await Q.logCashFlow(targetId, 'lawyer', -fee, 'character witness', player.city ?? undefined);
  await Q.updateAgent(characterId, { cash: agent.cash + fee });

  if (success) {
    // Plea deal: reduce sentence by 30-60%
    const reductionPct = 0.30 + Math.random() * 0.30;
    const baseSentence = activeCase.base_sentence_days;
    const finalSentence = Math.max(1, Math.round(baseSentence * (1 - reductionPct)));

    await Q.updateCase(activeCase.id, {
      outcome: 'plea_deal' as any,
      stage: 'resolved' as any,
      final_sentence_days: finalSentence,
      plea_offered: true,
      plea_reduction_pct: Math.round(reductionPct * 100),
    });

    // Set sentence end
    const sentenceEnd = new Date(Date.now() + finalSentence * 24 * 60 * 60 * 1000);
    await Q.updatePlayer(targetId, {
      prison_sentence_ends: sentenceEnd as any,
      status: 'in_prison' as any,
    });

    await Q.dispatchEvent('prison.plea_deal', {
      player_id: targetId,
      lawyer_id: characterId,
      reduction_pct: Math.round(reductionPct * 100),
      final_sentence_days: finalSentence,
    }, { priority: 'high', targetPlayerId: targetId });

    return {
      success: true,
      result: `Plea deal accepted! Sentence reduced by ${Math.round(reductionPct * 100)}% to ${finalSentence} days. Fee: $${fee}.`,
      sideEffects: [{
        type: 'prison.plea_deal',
        source: characterId,
        target: targetId,
        data: { reductionPct: Math.round(reductionPct * 100), finalSentence, fee },
        importance: 7,
        timestamp: Date.now(),
      }],
    };
  }

  // Failed negotiation — goes to trial
  await Q.dispatchEvent('prison.trial', {
    player_id: targetId,
    lawyer_id: characterId,
    outcome: 'trial_pending',
  }, { priority: 'high', targetPlayerId: targetId });

  return {
    success: true,
    result: `Negotiation failed. Case goes to trial. Fee: $${fee}.`,
    sideEffects: [{
      type: 'prison.trial',
      source: characterId,
      target: targetId,
      data: { fee, negotiationFailed: true },
      importance: 6,
      timestamp: Date.now(),
    }],
  };
};

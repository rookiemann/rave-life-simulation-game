/**
 * Family tools — concerned family member agent actions.
 */

import type { ToolDefinition } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';

// ── confront ─────────────────────────────────────────────

export const confrontDef: ToolDefinition = {
  name: 'confront',
  description: 'Confront your family member about their dangerous lifestyle.',
  parameters: [
    { name: 'approach', type: 'string', description: 'Confrontation approach', required: false },
  ],
  category: 'family',
};

export const confrontExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const approach = args.approach as string ?? 'concern';

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Family agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  const partnerId = agent.primary_player_id;
  if (!partnerId) return { success: false, error: 'No family member assigned' };

  const player = await Q.getPlayer(partnerId);
  if (!player) return { success: false, error: 'Family member not found' };

  // Awareness increases based on player heat and lifestyle tier
  const heatFactor = Math.min(player.heat / 20, 3);
  const lifestyleFactor = player.lifestyle_tier === 'penthouse' ? 2 : player.lifestyle_tier === 'condo' ? 1.5 : 1;
  const awarenessGain = Math.round(5 * heatFactor * lifestyleFactor);

  state.awareness = Math.min(100, (state.awareness ?? 0) + awarenessGain);
  await Q.updateAgent(characterId, { agent_state: JSON.stringify(state) });

  // High awareness = intervention
  const isIntervention = state.awareness > 70;
  const importance = isIntervention ? 7 : 4;

  return {
    success: true,
    result: `${isIntervention ? 'INTERVENTION' : 'Confrontation'} (${approach}). Awareness: ${state.awareness}/100.`,
    sideEffects: [{
      type: 'family.concern',
      source: characterId,
      target: partnerId,
      data: { approach, awareness: state.awareness, isIntervention },
      importance,
      timestamp: Date.now(),
    }],
  };
};

// ── worry ────────────────────────────────────────────────

export const worryDef: ToolDefinition = {
  name: 'worry',
  description: 'Express worry and concern about the family member.',
  parameters: [
    { name: 'concern', type: 'string', description: 'What you are worried about', required: false },
  ],
  category: 'family',
};

export const worryExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const concern = args.concern as string ?? 'Something seems wrong';

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Family agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  const partnerId = agent.primary_player_id;
  if (!partnerId) return { success: false, error: 'No family member assigned' };

  // Concern level rises
  state.concern_level = Math.min(100, (state.concern_level ?? 0) + 5);
  await Q.updateAgent(characterId, { agent_state: JSON.stringify(state) });

  // If concern is very high, family may take drastic action
  let drasticAction = false;
  if (state.concern_level > 80) {
    drasticAction = Math.random() < 0.15;
    if (drasticAction) {
      // Family calls cops or stages intervention
      const cops = await Q.getAgentsByArchetypeInCity('cop', agent.city ?? '');
      if (cops.length > 0) {
        const cop = cops[0];
        const copState = cop.agent_state ? JSON.parse(cop.agent_state) : {};
        copState.case_strength = Math.min(100, (copState.case_strength ?? 0) + 5);
        copState.case_target = partnerId;
        await Q.updateAgent(cop.id, { agent_state: JSON.stringify(copState) });
      }
    }
  }

  return {
    success: true,
    result: `Family worry: "${concern.substring(0, 80)}". Concern: ${state.concern_level}/100.${drasticAction ? ' They called someone.' : ''}`,
    sideEffects: [{
      type: 'family.concern',
      source: characterId,
      target: partnerId,
      data: { concern, concernLevel: state.concern_level, drasticAction },
      importance: drasticAction ? 7 : 3,
      timestamp: Date.now(),
    }],
  };
};

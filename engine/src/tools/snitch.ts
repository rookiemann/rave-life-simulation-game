/**
 * Snitch tools — informant agent actions.
 */

import type { ToolDefinition } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';
import { COPS } from '../config/game.js';

// ── sell_info ────────────────────────────────────────────

export const sellInfoDef: ToolDefinition = {
  name: 'sell_info',
  description: 'Sell information about the target to law enforcement in exchange for protection or cash.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player to sell information about', required: true },
    { name: 'info_type', type: 'string', description: 'Type of information to sell', required: true },
  ],
  category: 'snitch',
};

export const sellInfoExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const infoType = args.info_type as string;
  const characterId = context?.characterId ?? '';

  if (!targetId) return { success: false, error: 'target_player_id is required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Snitch agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  if (!state.cover_intact) {
    return { success: false, error: 'Cover is blown. Cannot sell information.' };
  }

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Target player not found' };

  // Find a cop in the same city
  const cops = await Q.getAgentsByArchetypeInCity('cop', agent.city ?? '');
  if (cops.length === 0) {
    return { success: false, error: 'No cops available in this city' };
  }
  const targetCop = cops[Math.floor(Math.random() * cops.length)];

  // Calculate info value based on target heat
  const isHighValue = player.heat > COPS.snitch_heat_threshold;
  const caseStrengthGain = isHighValue
    ? 10 + Math.floor(Math.random() * 6) // 10-15
    : 5 + Math.floor(Math.random() * 6); // 5-10

  const payment = isHighValue
    ? 500 + Math.floor(Math.random() * 501) // $500-1000
    : 200 + Math.floor(Math.random() * 301); // $200-500

  // Increase cop's case strength
  const copState = targetCop.agent_state ? JSON.parse(targetCop.agent_state) : {};
  copState.case_strength = Math.min(100, (copState.case_strength ?? 0) + caseStrengthGain);
  copState.case_target = targetId;
  await Q.updateAgent(targetCop.id, { agent_state: JSON.stringify(copState) });

  // Pay the snitch
  await Q.updateAgent(characterId, { cash: agent.cash + payment });

  // Risk: 10% chance cover is blown
  let coverBlown = false;
  if (Math.random() < 0.10) {
    state.cover_intact = false;
    coverBlown = true;
    await Q.updateAgent(characterId, { agent_state: JSON.stringify(state) });
  }

  const resultParts = [
    `Sold ${infoType} info about target to ${targetCop.name}.`,
    `Case strength +${caseStrengthGain}. Payment: $${payment}.`,
  ];
  if (coverBlown) {
    resultParts.push('WARNING: Cover blown during exchange!');
  }

  const effects: Array<{ type: string; source: string; target: string; data: Record<string, any>; importance: number; timestamp: number }> = [{
    type: 'agent.action.info_sold',
    source: characterId,
    target: targetId,
    data: { copId: targetCop.id, caseStrengthGain, payment, coverBlown, infoType },
    importance: coverBlown ? 8 : 4,
    timestamp: Date.now(),
  }];

  if (coverBlown) {
    effects.push({
      type: 'snitch.flip',
      source: characterId,
      target: targetId,
      data: { coverBlown: true },
      importance: 8,
      timestamp: Date.now(),
    });
  }

  return {
    success: true,
    result: resultParts.join(' '),
    sideEffects: effects,
  };
};

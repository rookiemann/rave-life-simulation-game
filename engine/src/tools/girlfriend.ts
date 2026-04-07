/**
 * Girlfriend tools — romantic partner agent actions.
 */

import type { ToolDefinition } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';
import { PITFALLS, COPS } from '../config/game.js';

// ── complain ─────────────────────────────────────────────

export const complainDef: ToolDefinition = {
  name: 'complain',
  description: 'Complain to your partner about the dangers of the life.',
  parameters: [
    { name: 'complaint', type: 'string', description: 'What to complain about', required: false },
  ],
  category: 'girlfriend',
};

export const complainExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const complaint = args.complaint as string ?? 'The danger, the lifestyle, everything';

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Girlfriend agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  const partnerId = agent.primary_player_id;
  if (!partnerId) return { success: false, error: 'No partner assigned' };

  const player = await Q.getPlayer(partnerId);
  if (!player) return { success: false, error: 'Partner not found' };

  // Worry level increases based on player heat
  const worryIncrease = player.heat > 40 ? 10 : 5;
  state.worry_level = Math.min(100, (state.worry_level ?? 0) + worryIncrease);
  await Q.updateAgent(characterId, { agent_state: JSON.stringify(state) });

  const importance = state.worry_level > 50 ? 6 : 3;
  const archetype = state.girlfriend_archetype ?? 'survivor';

  return {
    success: true,
    result: `${archetype} girlfriend complains: "${complaint.substring(0, 80)}". Worry level: ${state.worry_level}/100.`,
    sideEffects: [{
      type: 'girlfriend.tick',
      source: characterId,
      target: partnerId,
      data: { complaint, worryLevel: state.worry_level, archetype },
      importance,
      timestamp: Date.now(),
    }],
  };
};

// ── leave ────────────────────────────────────────────────

export const leaveDef: ToolDefinition = {
  name: 'leave',
  description: 'Leave the relationship. Only when loyalty is critically low.',
  parameters: [
    { name: 'reason', type: 'string', description: 'Why you are leaving', required: false },
  ],
  category: 'girlfriend',
};

export const leaveExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const reason = args.reason as string ?? 'Too dangerous';

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Girlfriend agent not found' };

  if (agent.loyalty_to_player >= PITFALLS.girlfriend_leave_threshold) {
    return { success: false, error: `Loyalty too high to leave (${agent.loyalty_to_player}/${PITFALLS.girlfriend_leave_threshold})` };
  }

  const partnerId = agent.primary_player_id;
  if (!partnerId) return { success: false, error: 'No partner assigned' };

  // Remove girlfriend from player's active connections
  await Q.updateAgent(characterId, {
    status: 'inactive',
    primary_player_id: null,
  });

  const effects: any[] = [{
    type: 'girlfriend.left',
    source: characterId,
    target: partnerId,
    data: { reason, loyalty: agent.loyalty_to_player },
    importance: 7,
    timestamp: Date.now(),
  }];

  // If loyalty is very low, chance to snitch
  let snitched = false;
  if (agent.loyalty_to_player < PITFALLS.girlfriend_snitch_threshold) {
    if (Math.random() < PITFALLS.girlfriend_snitch_chance) {
      snitched = true;

      // Find a cop and boost their case
      const cops = await Q.getAgentsByArchetypeInCity('cop', agent.city ?? '');
      if (cops.length > 0) {
        const cop = cops[0];
        const copState = cop.agent_state ? JSON.parse(cop.agent_state) : {};
        copState.case_strength = Math.min(100, (copState.case_strength ?? 0) + 10);
        copState.case_target = partnerId;
        await Q.updateAgent(cop.id, { agent_state: JSON.stringify(copState) });
      }

      effects.push({
        type: 'snitch.flip',
        source: characterId,
        target: partnerId,
        data: { source: 'girlfriend', reason: 'revenge' },
        importance: 8,
        timestamp: Date.now(),
      });
    }
  }

  return {
    success: true,
    result: `Girlfriend left. Reason: ${reason}.${snitched ? ' She went to the cops!' : ''}`,
    sideEffects: effects,
  };
};

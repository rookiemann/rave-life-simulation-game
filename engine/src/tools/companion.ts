/**
 * Companion tools — player's right-hand agent actions.
 */

import type { ToolDefinition } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';
import { COMPANION } from '../config/game.js';

// ── scout_ahead ──────────────────────────────────────────

export const scoutAheadDef: ToolDefinition = {
  name: 'scout_ahead',
  description: 'Scout the area, reducing partner heat and gathering intel.',
  parameters: [
    { name: 'area', type: 'string', description: 'Area to scout', required: false },
  ],
  category: 'companion',
};

export const scoutAheadExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Companion agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  const partnerId = agent.primary_player_id;
  if (!partnerId) return { success: false, error: 'No partner assigned' };

  const player = await Q.getPlayer(partnerId);
  if (!player) return { success: false, error: 'Partner not found' };

  // Ambiguity: self_interest_chance to withhold info or pocket cash
  if (Math.random() < COMPANION.ambiguity.self_interest_chance) {
    const action = COMPANION.ambiguity.autonomy_actions[Math.floor(Math.random() * COMPANION.ambiguity.autonomy_actions.length)];
    return {
      success: true,
      result: `Scouted the area but got... distracted. (${action})`,
      sideEffects: [{
        type: 'companion.tick',
        source: characterId,
        target: partnerId,
        data: { selfInterest: true, action },
        importance: 3,
        timestamp: Date.now(),
      }],
    };
  }

  // Reduce partner heat
  await Q.adjustHeat(partnerId, -COMPANION.scout_heat_reduction);

  // Skill grows
  const newSkill = Math.min(COMPANION.max_skill, (state.skill_level ?? 30) + COMPANION.skill_growth_per_tick);
  state.skill_level = newSkill;
  await Q.updateAgent(characterId, { agent_state: JSON.stringify(state) });

  // Gather intel on nearby spots
  const spots = await Q.getSpotsByCity(agent.city ?? '');
  const intel = spots.slice(0, 5).map(s => ({
    name: s.name,
    type: s.spot_type,
    cop_presence: s.cop_presence,
    rival_presence: s.rival_presence,
    demand: s.demand_multiplier,
  }));

  return {
    success: true,
    result: `Scouted the area. Partner heat -${COMPANION.scout_heat_reduction}. Found ${intel.length} spots. Skill: ${newSkill.toFixed(1)}.`,
    sideEffects: [{
      type: 'companion.tick',
      source: characterId,
      target: partnerId,
      data: { heatReduction: COMPANION.scout_heat_reduction, intel, newSkill },
      importance: 3,
      timestamp: Date.now(),
    }],
  };
};

// ── run_errand ───────────────────────────────────────────

export const runErrandDef: ToolDefinition = {
  name: 'run_errand',
  description: 'Run an errand to earn dirty cash for the partner.',
  parameters: [
    { name: 'errand_type', type: 'string', description: 'Type of errand', required: false },
  ],
  category: 'companion',
};

export const runErrandExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Companion agent not found' };

  const partnerId = agent.primary_player_id;
  if (!partnerId) return { success: false, error: 'No partner assigned' };

  // Generate cash
  const [minCash, maxCash] = COMPANION.errand_cash_range;
  const cashEarned = minCash + Math.floor(Math.random() * (maxCash - minCash + 1));

  await Q.adjustCash(partnerId, cashEarned, 0);

  // Heat chance
  let heatGenerated = 0;
  if (Math.random() < COMPANION.errand_heat_chance) {
    heatGenerated = 1 + Math.floor(Math.random() * 3); // 1-3
    await Q.adjustHeat(partnerId, heatGenerated);
  }

  return {
    success: true,
    result: `Errand complete. Earned $${cashEarned} dirty cash.${heatGenerated > 0 ? ` Heat +${heatGenerated}.` : ''}`,
    sideEffects: [{
      type: 'companion.tick',
      source: characterId,
      target: partnerId,
      data: { cashEarned, heatGenerated },
      importance: 2,
      timestamp: Date.now(),
    }],
  };
};

// ── share_intel ──────────────────────────────────────────

export const shareIntelDef: ToolDefinition = {
  name: 'share_street_intel',
  description: 'Share intelligence about the streets, threats, or opportunities.',
  parameters: [
    { name: 'intel', type: 'string', description: 'The intel to share', required: true },
  ],
  category: 'companion',
};

export const shareIntelExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const intelMsg = args.intel as string;

  if (!intelMsg) return { success: false, error: 'Intel message is required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Companion agent not found' };

  const partnerId = agent.primary_player_id;
  if (!partnerId) return { success: false, error: 'No partner assigned' };

  // Gather spot intelligence for the partner's city
  const spots = await Q.getSpotsByCity(agent.city ?? '');
  const hotSpots = spots
    .filter(s => s.demand_multiplier > 1.0 || s.cop_presence > 3)
    .slice(0, 5)
    .map(s => ({
      name: s.name,
      type: s.spot_type,
      cop_presence: s.cop_presence,
      rival_presence: s.rival_presence,
      demand: s.demand_multiplier,
    }));

  return {
    success: true,
    result: `Intel shared: "${intelMsg.substring(0, 100)}". ${hotSpots.length} notable spots identified.`,
    sideEffects: [{
      type: 'companion.tick',
      source: characterId,
      target: partnerId,
      data: { intel: intelMsg, hotSpots },
      importance: 3,
      timestamp: Date.now(),
    }],
  };
};

// ── warn ─────────────────────────────────────────────────

export const warnDef: ToolDefinition = {
  name: 'warn',
  description: 'Warn the partner about an imminent threat.',
  parameters: [
    { name: 'threat', type: 'string', description: 'The threat to warn about', required: true },
  ],
  category: 'companion',
};

export const warnExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const threat = args.threat as string;

  if (!threat) return { success: false, error: 'Threat description is required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Companion agent not found' };

  const partnerId = agent.primary_player_id;
  if (!partnerId) return { success: false, error: 'No partner assigned' };

  await Q.dispatchEvent('companion.warning', {
    companion_id: characterId,
    player_id: partnerId,
    threat,
  }, {
    priority: 'high',
    targetPlayerId: partnerId,
    energy: 0.5,
  });

  return {
    success: true,
    result: `Warned partner: "${threat.substring(0, 100)}"`,
    sideEffects: [{
      type: 'companion.tick',
      source: characterId,
      target: partnerId,
      data: { threat, warning: true },
      importance: 7,
      timestamp: Date.now(),
    }],
  };
};

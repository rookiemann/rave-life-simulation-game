/**
 * Cop tools — law enforcement agent actions.
 * Phase 3: share_intel + coordinate_raid added.
 */

import type { ToolDefinition, ToolResult } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';
import { COPS, INTEL_SHARING, INTEL_SHARING_CONFIG, ATTITUDE_MODIFIERS } from '../config/law.js';
import { getAgentState, setAgentState } from '../db/agent-state.js';
import type { CopState } from '../db/agent-state.js';

// ── surveil_target ────────────────────────────────────────

export const surveilTargetDef: ToolDefinition = {
  name: 'surveil_target',
  description: 'Conduct surveillance on the target. Increases case strength by 3-8 points, scaled by target heat.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player ID to surveil', required: true },
  ],
  category: 'cop',
};

export const surveilTargetExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const characterId = context?.characterId ?? '';
  if (!targetId) return { success: false, error: 'target_player_id is required' };

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Target not found' };

  if (player.heat < COPS.heat_threshold_surveil) {
    return { success: false, error: 'Target heat too low for surveillance' };
  }

  const baseGain = COPS.surveil_base_gain[0] + Math.random() * (COPS.surveil_base_gain[1] - COPS.surveil_base_gain[0]);
  const heatMult = Math.min(COPS.heat_multiplier_max, Math.max(COPS.heat_multiplier_min, player.heat / COPS.heat_multiplier_divisor));
  const gain = Math.round(baseGain * heatMult * 100) / 100;

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Agent not found' };
  const state = getAgentState<CopState>(agent);
  const newStrength = Math.min(100, (state.case_strength ?? 0) + gain);
  state.case_strength = newStrength;
  await Q.updateAgent(characterId, { agent_state: setAgentState(state) });

  return {
    success: true,
    result: `Surveillance complete. Case strength: ${newStrength.toFixed(1)}/100 (+${gain.toFixed(1)})`,
    sideEffects: [{
      type: 'agent.action.surveil',
      source: characterId,
      target: targetId,
      data: { gain, newStrength },
      importance: 4,
      timestamp: Date.now(),
    }],
  };
};

// ── build_case ────────────────────────────────────────────

export const buildCaseDef: ToolDefinition = {
  name: 'build_case',
  description: 'Build evidence against the target. Slowly increases case strength (scaled by target heat). Requires target heat >= 10.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player ID to build case against', required: true },
  ],
  category: 'cop',
};

export const buildCaseExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const characterId = context?.characterId ?? '';
  if (!targetId) return { success: false, error: 'target_player_id is required' };

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Target not found' };

  if (player.heat < COPS.heat_threshold_build) {
    return { success: false, error: 'Target heat too low for case building' };
  }

  const baseGain = COPS.build_base_gain[0] + Math.random() * (COPS.build_base_gain[1] - COPS.build_base_gain[0]);
  const heatMult = Math.min(COPS.heat_multiplier_max, Math.max(COPS.heat_multiplier_min, player.heat / COPS.heat_multiplier_divisor));
  const gain = Math.round(baseGain * heatMult * 100) / 100;

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Agent not found' };
  const state = getAgentState<CopState>(agent);
  const newStrength = Math.min(100, (state.case_strength ?? 0) + gain);
  state.case_strength = newStrength;
  await Q.updateAgent(characterId, { agent_state: setAgentState(state) });

  return {
    success: true,
    result: `Case strengthened. Case strength: ${newStrength.toFixed(1)}/100 (+${gain.toFixed(1)})`,
    sideEffects: [{
      type: 'agent.action.case_built',
      source: characterId,
      target: targetId,
      data: { gain, newStrength },
      importance: 4,
      timestamp: Date.now(),
    }],
  };
};

// ── request_warrant ───────────────────────────────────────

export const requestWarrantDef: ToolDefinition = {
  name: 'request_warrant',
  description: 'Request an arrest warrant. Requires case strength >= 80.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player ID to get warrant for', required: true },
  ],
  category: 'cop',
};

export const requestWarrantExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const characterId = context?.characterId ?? '';
  if (!targetId) return { success: false, error: 'target_player_id is required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Agent not found' };
  const state = getAgentState<CopState>(agent);

  if ((state.case_strength ?? 0) < COPS.warrant_threshold) {
    return { success: false, error: `Case too weak (${state.case_strength ?? 0}/100). Need ${COPS.warrant_threshold}.` };
  }

  state.warrant_active = true;
  state.warrant_target = targetId;
  state.warrant_issued_at = Date.now();
  await Q.updateAgent(characterId, { agent_state: setAgentState(state) });

  return {
    success: true,
    result: `Warrant issued for target. Case strength: ${state.case_strength}/100.`,
    sideEffects: [{
      type: 'agent.action.case_built',
      source: characterId,
      target: targetId,
      data: { warrantIssued: true, caseStrength: state.case_strength },
      importance: 7,
      timestamp: Date.now(),
    }],
  };
};

// ── arrest ────────────────────────────────────────────────

export const arrestDef: ToolDefinition = {
  name: 'arrest',
  description: 'Arrest the target. Requires an active warrant. Sends target to jail and creates a prison case.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player ID to arrest', required: true },
    { name: 'charges', type: 'string', description: 'Charge type', required: true, enum: ['possession', 'distribution', 'conspiracy', 'racketeering'] },
  ],
  category: 'cop',
};

export const arrestExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const charges = args.charges as string;
  const characterId = context?.characterId ?? '';
  if (!targetId || !charges) return { success: false, error: 'target_player_id and charges are required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Agent not found' };
  const state = getAgentState<CopState>(agent);

  if (!state.warrant_active) {
    return { success: false, error: 'No active warrant. Build case and request warrant first.' };
  }

  const player = await Q.getPlayer(targetId);
  if (!player || !player.is_alive) return { success: false, error: 'Target not found or dead' };
  if (player.status === 'in_jail' || player.status === 'in_prison') {
    return { success: false, error: 'Target already imprisoned' };
  }

  const caseStrength = state.case_strength ?? 70;

  const caseId = await Q.createPrisonCaseBasic({
    player_id: targetId,
    arresting_agent_id: characterId,
    charges,
    charge_severity: 'felony',
    case_strength: caseStrength,
    base_sentence_days: 14,
  });

  await Q.updatePlayer(targetId, {
    status: 'in_jail' as any,
    active_case_id: caseId,
  });

  state.warrant_active = false;
  state.case_strength = 0;
  state.active_case_target = null;
  await Q.updateAgent(characterId, { agent_state: setAgentState(state) });

  // Reset ALL other cops targeting this player — their cases are moot now
  try {
    const { query: rawQ } = await import('../db/mysql.js');
    const otherCops = await rawQ<any>(
      `SELECT id, agent_state FROM agents WHERE agent_type = 'cop' AND status = 'active' AND id != ? AND agent_state LIKE ?`,
      [characterId, `%${targetId}%`]
    );
    for (const cop of (otherCops ?? [])) {
      const copState = cop.agent_state ? JSON.parse(cop.agent_state) : {};
      if (copState.active_case_target === targetId) {
        copState.active_case_target = null;
        copState.case_strength = 0;
        copState.warrant_active = false;
        await Q.updateAgent(cop.id, { agent_state: setAgentState(copState) });
      }
    }
  } catch { /* non-critical — they'll self-correct on next tick */ }

  return {
    success: true,
    result: `Arrested target on ${charges} charges. Case strength: ${caseStrength}/100.`,
    sideEffects: [{
      type: 'agent.action.arrest',
      source: characterId,
      target: targetId,
      data: { charges, caseStrength, caseId },
      importance: 9,
      timestamp: Date.now(),
    }],
  };
};

// ── share_intel ─────────────────────────────────────────

export const shareIntelCopDef: ToolDefinition = {
  name: 'share_intel',
  description: 'Share case intelligence with another law enforcement agent. Intel may degrade during transfer. Cross-department sharing has varying success rates.',
  parameters: [
    { name: 'target_agent_id', type: 'string', description: 'Agent ID of the cop to share intel with', required: true },
    { name: 'intel_type', type: 'string', description: 'Type of intel being shared', required: true, enum: ['case_evidence', 'suspect_location', 'network_connections', 'financial_records'] },
  ],
  category: 'cop',
};

export const shareIntelCopExec: ToolExecutorFn = async (args, context) => {
  const targetAgentId = args.target_agent_id as string;
  const intelType = args.intel_type as string;
  const characterId = context?.characterId ?? '';
  if (!targetAgentId || !intelType) return { success: false, error: 'target_agent_id and intel_type are required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Agent not found' };
  const state = getAgentState<CopState>(agent);

  if (agent.agent_type !== 'cop') return { success: false, error: 'Only cops can share intel' };
  if ((state.case_strength ?? 0) < INTEL_SHARING_CONFIG.min_case_strength_to_share) {
    return { success: false, error: `Case too weak to share (${state.case_strength ?? 0}/${INTEL_SHARING_CONFIG.min_case_strength_to_share})` };
  }

  const targetAgent = await Q.getAgent(targetAgentId);
  if (!targetAgent) return { success: false, error: 'Target agent not found' };
  if (targetAgent.agent_type !== 'cop') return { success: false, error: 'Can only share intel with law enforcement' };
  const targetState = getAgentState<CopState>(targetAgent);

  // Determine sharing rule
  const sourceDept = state.department ?? 'municipal';
  const targetDept = targetState.department ?? 'municipal';
  const crossCity = agent.city !== targetAgent.city;

  let ruleKey = `${sourceDept}->${targetDept}`;
  if (sourceDept === 'municipal' && targetDept === 'municipal' && crossCity) {
    ruleKey = 'municipal->municipal_cross_city';
  }

  const rule = INTEL_SHARING[ruleKey];
  if (!rule) return { success: false, error: `No intel sharing channel between ${sourceDept} and ${targetDept}` };

  // Roll probability
  if (Math.random() > rule.probability) {
    return { success: false, error: 'Intel sharing attempt failed — bureaucratic delays, lost in transit' };
  }

  // Corrupt cops may feed false intel
  const isCorrupt = state.attitude === 'corrupt' && (state.corruption_level ?? 0) > 30;
  let sharedStrength: number;

  if (isCorrupt && Math.random() < 0.4) {
    // Corrupt cop feeds false intel — reduces target's case strength
    const reduction = 5 + Math.random() * 10;
    targetState.case_strength = Math.max(0, (targetState.case_strength ?? 0) - reduction);
    await Q.updateAgent(targetAgentId, { agent_state: setAgentState(targetState) });

    return {
      success: true,
      result: `Shared "intel" with ${targetAgent.name}. (False intel planted — their case weakened by ${reduction.toFixed(1)})`,
      sideEffects: [{
        type: 'agent.action.intel_shared',
        source: characterId,
        target: targetAgentId,
        data: { intelType, falseIntel: true, reduction },
        importance: 6,
        timestamp: Date.now(),
      }],
    };
  }

  // Transfer case strength with degradation
  sharedStrength = (state.case_strength ?? 0) * (1 - rule.strength_degradation);
  targetState.case_strength = Math.min(100, (targetState.case_strength ?? 0) + sharedStrength);

  // Copy target if receiver has none
  if (!targetState.active_case_target && state.active_case_target) {
    targetState.active_case_target = state.active_case_target;
  }

  await Q.updateAgent(targetAgentId, { agent_state: setAgentState(targetState) });

  return {
    success: true,
    result: `Intel shared with ${targetAgent.name}. Transferred ${sharedStrength.toFixed(1)} case strength (${(rule.strength_degradation * 100).toFixed(0)}% degradation). Their case: ${targetState.case_strength!.toFixed(1)}/100.`,
    sideEffects: [{
      type: 'agent.action.intel_shared',
      source: characterId,
      target: targetAgentId,
      data: { intelType, sharedStrength, sourceDept, targetDept, crossCity },
      importance: 5,
      timestamp: Date.now(),
    }],
  };
};

// ── coordinate_raid ──────────────────────────────────────

export const coordinateRaidDef: ToolDefinition = {
  name: 'coordinate_raid',
  description: 'Coordinate a multi-officer raid against a target. Requires an active warrant. Combines case strength from all cops targeting the same player. Undercovers can execute sting operations.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player ID to raid', required: true },
    { name: 'raid_type', type: 'string', description: 'Type of raid operation', required: true, enum: ['standard_raid', 'sting_operation', 'sweep'] },
  ],
  category: 'cop',
};

export const coordinateRaidExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const raidType = args.raid_type as string;
  const characterId = context?.characterId ?? '';
  if (!targetId || !raidType) return { success: false, error: 'target_player_id and raid_type are required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Agent not found' };
  const state = getAgentState<CopState>(agent);

  // Sting operations only from undercovers
  const isUndercover = state.rank === 'undercover' || state.rank === 'dea_undercover' || state.rank === 'interpol_undercover';
  if (raidType === 'sting_operation' && !isUndercover) {
    return { success: false, error: 'Only undercover agents can execute sting operations' };
  }

  // Need warrant (except stings which produce their own airtight case)
  if (raidType !== 'sting_operation' && !state.warrant_active) {
    return { success: false, error: 'No active warrant. Build case and request warrant first.' };
  }

  const player = await Q.getPlayer(targetId);
  if (!player || !player.is_alive) return { success: false, error: 'Target not found or dead' };
  if (player.status === 'in_jail' || player.status === 'in_prison') {
    return { success: false, error: 'Target already imprisoned' };
  }

  // Find other cops in city targeting same player — combine strength
  const allCops = agent.city ? await Q.getAgentsByArchetypeInCity('cop', agent.city) : [];
  let combinedStrength = state.case_strength ?? 0;
  const participatingCops = [characterId];

  for (const cop of allCops) {
    if (cop.id === characterId) continue;
    const copState = getAgentState<CopState>(cop);
    if (copState.active_case_target === targetId && (copState.case_strength ?? 0) > 0) {
      combinedStrength += (copState.case_strength ?? 0) * 0.5; // Contributing cops add 50% of their strength
      participatingCops.push(cop.id);
    }
  }

  // Sting produces airtight case
  if (raidType === 'sting_operation') {
    combinedStrength = Math.max(combinedStrength, 95);
    // Cover is blown after a sting
    state.cover_intact = false;
  }

  combinedStrength = Math.min(100, combinedStrength);

  // Determine charges — enhanced if coordinated
  let charges = 'distribution';
  if (combinedStrength >= 90 || participatingCops.length >= 3) {
    charges = 'conspiracy'; // multi-officer raid = conspiracy eligible
  }
  if (raidType === 'sting_operation' && combinedStrength >= 95) {
    charges = 'racketeering'; // sting + airtight = RICO
  }

  const caseId = await Q.createPrisonCaseBasic({
    player_id: targetId,
    arresting_agent_id: characterId,
    charges,
    charge_severity: 'felony',
    case_strength: combinedStrength,
    base_sentence_days: charges === 'racketeering' ? 180 : charges === 'conspiracy' ? 90 : 30,
  });

  await Q.updatePlayer(targetId, {
    status: 'in_jail' as any,
    active_case_id: caseId,
  });

  // Clear ALL cops targeting this player (participating or not)
  try {
    const { query: rawQ } = await import('../db/mysql.js');
    const allTargetingCops = await rawQ<any>(
      `SELECT id, agent_state FROM agents WHERE agent_type = 'cop' AND status = 'active' AND agent_state LIKE ?`,
      [`%${targetId}%`]
    );
    for (const cop of (allTargetingCops ?? [])) {
      const cs = cop.agent_state ? JSON.parse(cop.agent_state) : {};
      if (cs.active_case_target === targetId) {
        cs.warrant_active = false;
        cs.case_strength = 0;
        cs.active_case_target = null;
        await Q.updateAgent(cop.id, { agent_state: setAgentState(cs) });
      }
    }
  } catch {
    // Fallback: just clear participating cops
    for (const copId of participatingCops) {
      const cop = await Q.getAgent(copId);
      if (cop) {
        const cs = getAgentState<CopState>(cop);
        cs.warrant_active = false;
        cs.case_strength = 0;
        cs.active_case_target = null;
        await Q.updateAgent(copId, { agent_state: setAgentState(cs) });
      }
    }
  }

  return {
    success: true,
    result: `Raid coordinated! ${participatingCops.length} officers involved. Combined case strength: ${combinedStrength.toFixed(1)}. Charges: ${charges}. Target arrested.`,
    sideEffects: [{
      type: 'agent.action.raid_coordinated',
      source: characterId,
      target: targetId,
      data: {
        raidType,
        charges,
        combinedStrength,
        participatingCops,
        caseId,
        isSting: raidType === 'sting_operation',
      },
      importance: raidType === 'sting_operation' ? 9 : 8,
      timestamp: Date.now(),
    }],
  };
};

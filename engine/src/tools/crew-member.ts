/**
 * Crew member tools — hired crew agent actions.
 */

import type { ToolDefinition } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';
import { CREW, CITY_SELL_PRICES } from '../config/game.js';
import type { Drug, City } from '../config/game.js';

// ── execute_task ─────────────────────────────────────────

export const executeTaskDef: ToolDefinition = {
  name: 'execute_task',
  description: 'Execute current assigned task (sell at spot, deliver, lookout, protect, launder).',
  parameters: [
    { name: 'task_type', type: 'string', description: 'Type of task: sell, deliver, lookout, protect, launder', required: false },
  ],
  category: 'crew_member',
};

export const executeTaskExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const taskType = (args.task_type as string) ?? 'sell';

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Crew member agent not found' };

  // Find the crew_member row for this agent
  const crewRows = await Q.getCrewByAgent(characterId);
  if (crewRows.length === 0) return { success: false, error: 'Not assigned as crew' };
  const crew = crewRows[0];

  const bossId = crew.player_id;
  const boss = await Q.getPlayer(bossId);
  if (!boss) return { success: false, error: 'Boss not found' };

  let result = '';
  const data: Record<string, any> = { taskType };

  switch (taskType) {
    case 'sell': {
      // Sell at assigned spot
      const territories = await Q.getTerritoryByAgent(characterId);
      if (territories.length === 0) {
        // Use boss territories
        // Find any spot in the city
        const spots = await Q.getSpotsByCity(agent.city ?? '');
        if (spots.length === 0) return { success: false, error: 'No spots available' };

        const spot = spots[Math.floor(Math.random() * spots.length)];
        const market = await Q.getMarketState(agent.city ?? '', boss.drug_focus ?? 'cocaine');
        const sellPriceRange = CITY_SELL_PRICES[agent.city as City]?.[boss.drug_focus as Drug ?? 'cocaine'];
        if (!sellPriceRange) return { success: false, error: 'No price data' };

        const qty = Math.round(CREW.sell_qty_factor * spot.max_sell_per_visit);
        const price = sellPriceRange[0] + (sellPriceRange[1] - sellPriceRange[0]) * CREW.sell_price_factor;
        const revenue = Math.round(qty * price);

        // Arrest chance
        if (Math.random() < CREW.sell_arrest_chance) {
          await Q.updateCrewMember(crew.id, { status: 'arrested' as any });
          await Q.updateAgent(characterId, { status: 'arrested' });
          result = `Crew member arrested while selling at ${spot.name}!`;
          data.arrested = true;
        } else {
          await Q.adjustCash(bossId, revenue, 0);
          result = `Sold ${qty} units at ${spot.name}. Revenue: $${revenue}.`;
          data.revenue = revenue;
          data.qty = qty;
        }
      }
      break;
    }
    case 'deliver': {
      result = 'Delivered product between spots.';
      data.delivered = true;
      break;
    }
    case 'lookout': {
      // Reduce spot cop_presence by 2
      const spots = await Q.getSpotsByCity(agent.city ?? '');
      if (spots.length > 0) {
        const spot = spots[0];
        const { execute } = await import('../db/mysql.js');
        await execute(
          'UPDATE spots SET cop_presence = MAX(0, cop_presence - 2) WHERE id = ?',
          [spot.id]
        );
        result = `Lookout at ${spot.name}. Cop presence reduced.`;
        data.spotId = spot.id;
      } else {
        result = 'On lookout duty.';
      }
      break;
    }
    case 'protect': {
      // Reduce player heat gain by 20% (applied as a 1-point reduction)
      await Q.adjustHeat(bossId, -1);
      result = 'Providing protection. Boss heat -1.';
      data.heatReduction = 1;
      break;
    }
    case 'launder': {
      // Process cash through venues
      const venues = await Q.getPlayerVenues(bossId);
      if (venues.length > 0 && boss.cash_dirty > 0) {
        const amount = Math.min(boss.cash_dirty, 1000);
        const fee = Math.round(amount * 0.15);
        await Q.adjustCash(bossId, -amount, amount - fee);
        result = `Laundered $${amount} through venue. Fee: $${fee}.`;
        data.laundered = amount;
        data.fee = fee;
      } else {
        result = 'No venues or dirty cash to launder.';
      }
      break;
    }
    default:
      return { success: false, error: 'Unknown task type. Use: sell, deliver, lookout, protect, launder.' };
  }

  return {
    success: true,
    result,
    sideEffects: [{
      type: 'crew_member.task',
      source: characterId,
      target: bossId,
      data,
      importance: data.arrested ? 7 : 3,
      timestamp: Date.now(),
    }],
  };
};

// ── report_status ────────────────────────────────────────

export const reportStatusDef: ToolDefinition = {
  name: 'report_status',
  description: 'Report current status and any issues to the boss.',
  parameters: [
    { name: 'report', type: 'string', description: 'Status report', required: true },
  ],
  category: 'crew_member',
};

export const reportStatusExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const report = args.report as string;

  if (!report) return { success: false, error: 'Report message is required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Crew member agent not found' };

  const crewRows = await Q.getCrewByAgent(characterId);
  if (crewRows.length === 0) return { success: false, error: 'Not assigned as crew' };
  const crew = crewRows[0];

  return {
    success: true,
    result: `Report sent to boss: "${report.substring(0, 100)}". Loyalty: ${crew.loyalty}/100.`,
    sideEffects: [{
      type: 'agent.action.message',
      source: characterId,
      target: crew.player_id,
      data: { report, loyalty: crew.loyalty, role: crew.role },
      importance: 2,
      timestamp: Date.now(),
    }],
  };
};

// ── request_raise ────────────────────────────────────────

export const requestRaiseDef: ToolDefinition = {
  name: 'request_raise',
  description: 'Request a raise in weekly wage from the boss.',
  parameters: [
    { name: 'amount', type: 'number', description: 'Requested wage increase', required: false },
  ],
  category: 'crew_member',
};

export const requestRaiseExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Crew member agent not found' };

  const crewRows = await Q.getCrewByAgent(characterId);
  if (crewRows.length === 0) return { success: false, error: 'Not assigned as crew' };
  const crew = crewRows[0];

  if (crew.loyalty < 60) {
    return {
      success: true,
      result: `Raise request seems unreasonable (loyalty: ${crew.loyalty}/100). Request denied.`,
      sideEffects: [{
        type: 'agent.action.message',
        source: characterId,
        target: crew.player_id,
        data: { raiseRequested: true, denied: true, loyalty: crew.loyalty },
        importance: 3,
        timestamp: Date.now(),
      }],
    };
  }

  // Calculate fair wage
  const role = crew.role as keyof typeof CREW.wage_ranges;
  const range = CREW.wage_ranges[role] ?? [250, 500];
  const fairWage = range[0] + Math.round((range[1] - range[0]) * (crew.skill_level / 100));
  const requestedAmount = Number(args.amount) || Math.round(fairWage * 1.1);

  return {
    success: true,
    result: `Requesting raise to $${requestedAmount}/week. Current: $${crew.weekly_wage}. Fair: $${fairWage}. Loyalty: ${crew.loyalty}/100.`,
    sideEffects: [{
      type: 'agent.action.message',
      source: characterId,
      target: crew.player_id,
      data: { raiseRequested: true, requestedAmount, currentWage: crew.weekly_wage, fairWage, loyalty: crew.loyalty },
      importance: 4,
      timestamp: Date.now(),
    }],
  };
};

// ── flip ─────────────────────────────────────────────────

export const flipDef: ToolDefinition = {
  name: 'flip',
  description: 'Flip to the authorities or a rival. Betray the boss.',
  parameters: [
    { name: 'target', type: 'string', description: 'Who to flip to: cops, rival, other_player', required: false },
  ],
  category: 'crew_member',
};

export const flipExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const flipTarget = (args.target as string) ?? 'cops';

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Crew member agent not found' };

  const crewRows = await Q.getCrewByAgent(characterId);
  if (crewRows.length === 0) return { success: false, error: 'Not assigned as crew' };
  const crew = crewRows[0];

  if (crew.loyalty >= CREW.flip_loyalty_threshold) {
    return { success: false, error: `Loyalty too high to flip (${crew.loyalty}/${CREW.flip_loyalty_threshold})` };
  }

  // Mark as flipped
  await Q.updateCrewMember(crew.id, { status: 'flipped' as any });
  await Q.updateAgent(characterId, { status: 'flipped' });

  // Transfer intel to target
  if (flipTarget === 'cops') {
    const cops = await Q.getAgentsByArchetypeInCity('cop', agent.city ?? '');
    if (cops.length > 0) {
      const cop = cops[0];
      const copState = cop.agent_state ? JSON.parse(cop.agent_state) : {};
      copState.case_strength = Math.min(100, (copState.case_strength ?? 0) + 15);
      copState.case_target = crew.player_id;
      await Q.updateAgent(cop.id, { agent_state: JSON.stringify(copState) });
    }
  }

  return {
    success: true,
    result: `Crew member flipped to ${flipTarget}! Boss operations compromised.`,
    sideEffects: [{
      type: 'crew.flip',
      source: characterId,
      target: crew.player_id,
      data: { flipTarget, loyalty: crew.loyalty, role: crew.role },
      importance: 9,
      timestamp: Date.now(),
    }],
  };
};

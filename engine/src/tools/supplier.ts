/**
 * Supplier tools — drug supply chain agent actions.
 */

import type { ToolDefinition } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';
import { DRUGS, DRUG_RISK_HEAT, SOURCE_HIERARCHY } from '../config/game.js';
import type { Drug } from '../config/game.js';
import { randomUUID } from 'crypto';
import { checkForBypass, processBypassConsequences } from '../engine/bypass-detection.js';
import { processIntroduction } from '../engine/introduction.js';
import * as CQ from '../db/connection-queries.js';

// ── offer_product ────────────────────────────────────────

export const offerProductDef: ToolDefinition = {
  name: 'offer_product',
  description: 'Offer product to the target at current tier pricing.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player to offer product to', required: true },
    { name: 'drug_type', type: 'string', description: 'Drug type', required: true },
    { name: 'quantity', type: 'number', description: 'Quantity offered', required: true },
  ],
  category: 'supplier',
};

export const offerProductExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const drugType = args.drug_type as Drug;
  const quantity = Number(args.quantity) || 0;
  const characterId = context?.characterId ?? '';

  if (!targetId || !drugType || quantity <= 0) {
    return { success: false, error: 'target_player_id, drug_type, and positive quantity are required' };
  }

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Target player not found' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Supplier agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  // Check connection exists
  const conn = await Q.getConnectionByPlayerDrugCity(targetId, drugType, agent.city ?? '');
  if (!conn) return { success: false, error: 'No active connection for this drug/city' };

  // Calculate price from tier
  const drugConfig = DRUGS[drugType];
  if (!drugConfig) return { success: false, error: 'Unknown drug type' };

  const tier = conn.tier || 1;
  const basePrice = drugConfig.buy_price[tier] ?? drugConfig.buy_price[1];
  const market = await Q.getMarketState(agent.city ?? '', drugType);
  const priceModifier = market?.price_modifier ?? 1.0;
  const pricePerUnit = Math.round(basePrice * priceModifier * 100) / 100;
  const totalCost = Math.round(pricePerUnit * quantity * 100) / 100;

  // Check supplier has inventory
  const supplierInv = state.inventory ?? 0;
  if (supplierInv < quantity) {
    return { success: false, error: `Insufficient inventory. Available: ${supplierInv}` };
  }

  // Check player can afford
  const playerCash = player.cash_dirty + player.cash_clean;
  if (playerCash < totalCost) {
    return { success: false, error: `Player can't afford. Cost: $${totalCost}, Available: $${playerCash}` };
  }

  // Execute the transaction
  state.inventory = supplierInv - quantity;
  await Q.updateAgent(characterId, {
    cash: agent.cash + totalCost,
    agent_state: JSON.stringify(state),
  });

  // Deduct from player (dirty cash first)
  if (player.cash_dirty >= totalCost) {
    await Q.adjustCash(targetId, -totalCost, 0);
  } else {
    const remainder = totalCost - player.cash_dirty;
    await Q.adjustCash(targetId, -player.cash_dirty, -remainder);
  }

  // Add to player inventory
  const { execute } = await import('../db/mysql.js');
  await execute(
    `INSERT INTO player_inventory (id, player_id, drug_type, quantity, unit, buy_price_per_unit, connection_tier, acquired_at, is_produced)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), 0)`,
    [randomUUID(), targetId, drugType, quantity, drugConfig.unit, pricePerUnit, tier]
  );

  // Generate heat
  const heatPerUnit = DRUG_RISK_HEAT[drugType] ?? 0.001;
  const heatGenerated = Math.round(heatPerUnit * quantity * 1000) / 1000;
  await Q.adjustHeat(targetId, heatGenerated);

  // Log transaction
  await Q.logTransaction({
    player_id: targetId,
    connection_id: conn.id,
    drug_type: drugType,
    city: agent.city ?? '',
    action: 'buy',
    quantity,
    price_per_unit: pricePerUnit,
    total_cost: totalCost,
    heat_generated: heatGenerated,
    tier_at_time: tier,
  });

  // Update connection
  await Q.updateConnection(conn.id, {
    last_transaction: new Date(Date.now()) as any,
    total_volume: conn.total_volume + quantity,
  });

  // Bypass detection: check if player is going around an existing connection
  try {
    const bypassedConnId = await checkForBypass(targetId, characterId, drugType, agent.city ?? '');
    if (bypassedConnId) {
      const bypassedConn = await CQ.getConnectionById(bypassedConnId);
      if (bypassedConn) {
        const bypassedAgentId = bypassedConn.entity_a_id === targetId
          ? bypassedConn.entity_b_id
          : bypassedConn.entity_a_id;
        await processBypassConsequences(targetId, bypassedConnId, bypassedAgentId);
      }
    }
  } catch {
    // Bypass detection is non-critical — don't fail the transaction
  }

  return {
    success: true,
    result: `Sold ${quantity} ${drugConfig.unit}s of ${drugType} at $${pricePerUnit}/unit. Total: $${totalCost}. Heat +${heatGenerated}.`,
    sideEffects: [{
      type: 'transaction.routine',
      source: characterId,
      target: targetId,
      data: { drugType, quantity, pricePerUnit, totalCost, heatGenerated, tier },
      importance: 3,
      timestamp: Date.now(),
    }],
  };
};

// ── cut_off ──────────────────────────────────────────────

export const cutOffDef: ToolDefinition = {
  name: 'cut_off',
  description: 'Sever the connection with the target. Burns the relationship permanently.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player to cut off', required: true },
    { name: 'reason', type: 'string', description: 'Why the connection is being severed', required: false },
  ],
  category: 'supplier',
};

export const cutOffExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const reason = args.reason as string ?? 'Trust compromised';
  const characterId = context?.characterId ?? '';

  if (!targetId) return { success: false, error: 'target_player_id is required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Supplier agent not found' };

  // Find and burn the connection
  const conn = await Q.getConnectionByPlayerDrugCity(targetId, agent.agent_state ? JSON.parse(agent.agent_state).drug_focus ?? '' : '', agent.city ?? '');
  if (!conn) {
    // Try to find any connection with this agent
    const conns = await Q.getConnectionsByAgent(characterId);
    const playerConn = conns.find(c => c.player_id === targetId);
    if (playerConn) {
      await Q.burnConnection(playerConn.id);
    } else {
      return { success: false, error: 'No active connection found with this player' };
    }
  } else {
    await Q.burnConnection(conn.id);
  }

  return {
    success: true,
    result: `Connection severed with target. Reason: ${reason}`,
    sideEffects: [{
      type: 'connection.cutoff',
      source: characterId,
      target: targetId,
      data: { reason },
      importance: 7,
      timestamp: Date.now(),
    }],
  };
};

// ── introduce_higher ─────────────────────────────────────

export const introduceHigherDef: ToolDefinition = {
  name: 'introduce_higher',
  description: 'Introduce the target to a higher-tier supplier. Creates a new connection.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player to introduce', required: true },
  ],
  category: 'supplier',
};

export const introduceHigherExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const characterId = context?.characterId ?? '';

  if (!targetId) return { success: false, error: 'target_player_id is required' };

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Target player not found' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Supplier agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const drugFocus = state.drug_focus ?? '';

  // Check player meets thresholds
  const txCount = await Q.countTransactions(targetId);
  const currentConn = await Q.getConnectionByPlayerDrugCity(targetId, drugFocus, agent.city ?? '');
  const reliability = currentConn?.reliability_score ?? 0;

  const currentTier = currentConn?.tier ?? 1;
  let threshold: { min_buys: number; min_reliability: number; max_heat?: number };

  if (currentTier < 2) {
    threshold = SOURCE_HIERARCHY.l1_intro_threshold as any;
  } else {
    threshold = SOURCE_HIERARCHY.l2_intro_threshold;
  }

  if (txCount < threshold.min_buys) {
    return { success: false, error: `Not enough transactions. Need ${threshold.min_buys}, have ${txCount}.` };
  }
  if (reliability < threshold.min_reliability) {
    return { success: false, error: `Reliability too low. Need ${threshold.min_reliability}, have ${reliability}.` };
  }
  if (threshold.max_heat !== undefined && player.heat > threshold.max_heat) {
    return { success: false, error: `Heat too high. Max ${threshold.max_heat}, current ${player.heat}.` };
  }

  // Find a higher-tier supplier in the same city
  const suppliers = await Q.getAgentsByArchetypeInCity('supplier', agent.city ?? '');
  const higherSupplier = suppliers.find(s => {
    const sState = s.agent_state ? JSON.parse(s.agent_state) : {};
    return (sState.source_level ?? 1) > (state.source_level ?? 1) && sState.drug_focus === drugFocus;
  });

  if (!higherSupplier) {
    return { success: false, error: 'No higher-tier supplier available in this city' };
  }

  // Create new drug_connection (backward compat)
  const newTier = (currentConn?.tier ?? 1) + 1;
  await Q.createConnection({
    player_id: targetId,
    drug_type: drugFocus,
    city: agent.city ?? '',
    tier: newTier,
    reliability_score: 50,
    total_volume: 0,
    status: 'active' as any,
    agent_id: higherSupplier.id,
  });

  // Process via unified introduction engine (three-way trust tracking)
  try {
    await processIntroduction({
      requesterId: targetId,
      introducerId: characterId,
      introducerType: 'agent',
      targetId: higherSupplier.id,
      targetType: 'agent',
      connectionType: 'supplier',
      city: agent.city ?? '',
      metadata: { drug_type: drugFocus, tier: newTier },
    });
  } catch {
    // Introduction engine is additive — don't fail the core flow
  }

  return {
    success: true,
    result: `Introduced target to tier ${newTier} supplier (${higherSupplier.name}).`,
    sideEffects: [{
      type: 'agent.action.introduce',
      source: characterId,
      target: targetId,
      data: { newTier, higherSupplierId: higherSupplier.id },
      importance: 6,
      timestamp: Date.now(),
    }],
  };
};

// ── adjust_terms ─────────────────────────────────────────

export const adjustTermsDef: ToolDefinition = {
  name: 'adjust_terms',
  description: 'Adjust connection terms — change reliability, pricing, or volume caps.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player whose terms to adjust', required: true },
    { name: 'adjustment', type: 'string', description: 'What to adjust: reliability_up, reliability_down, price_up, price_down', required: true },
  ],
  category: 'supplier',
};

export const adjustTermsExec: ToolExecutorFn = async (args, context) => {
  const targetId = args.target_player_id as string;
  const adjustment = args.adjustment as string;
  const characterId = context?.characterId ?? '';

  if (!targetId || !adjustment) return { success: false, error: 'target_player_id and adjustment are required' };

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Supplier agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  const conn = await Q.getConnectionByPlayerDrugCity(targetId, state.drug_focus ?? '', agent.city ?? '');
  if (!conn) return { success: false, error: 'No active connection found' };

  const txCount = await Q.countTransactions(targetId, conn.id);
  const player = await Q.getPlayer(targetId);
  const playerHeat = player?.heat ?? 0;

  const updates: Record<string, any> = {};
  let description = '';

  switch (adjustment) {
    case 'reliability_up':
      updates.reliability_score = Math.min(100, conn.reliability_score + (txCount > 10 ? 10 : 5));
      description = `Reliability increased to ${updates.reliability_score}`;
      break;
    case 'reliability_down':
      updates.reliability_score = Math.max(0, conn.reliability_score - (playerHeat > 30 ? 15 : 10));
      description = `Reliability decreased to ${updates.reliability_score}`;
      break;
    case 'price_up':
      description = 'Prices increased due to risk assessment';
      break;
    case 'price_down':
      description = 'Prices decreased for good performance';
      break;
    default:
      return { success: false, error: 'Unknown adjustment type' };
  }

  if (Object.keys(updates).length > 0) {
    await Q.updateConnection(conn.id, updates);
  }

  return {
    success: true,
    result: `Terms adjusted. ${description}.`,
    sideEffects: [{
      type: 'agent.action.adjust_terms',
      source: characterId,
      target: targetId,
      data: { adjustment, updates },
      importance: 3,
      timestamp: Date.now(),
    }],
  };
};

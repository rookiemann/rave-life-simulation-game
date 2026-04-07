/**
 * Production Supplier tools — chemical_supplier, corrupt_vet, corrupt_doctor.
 *
 * These are fully autonomous AI agents who sell raw materials for side drug production.
 * - chemical_supplier → sells precursors for GHB
 * - corrupt_vet       → sells ketamine vials
 * - corrupt_doctor    → writes scripts for benzos/steroids
 *
 * Each sale:
 *   1. Checks trust/connection between agent and player
 *   2. Checks agent stock vs weekly cap
 *   3. Prices based on agent state (fear, disruption, trust)
 *   4. Deducts player cash, creates production job
 *   5. Grants small skill XP as learning-by-doing
 *   6. Creates bilateral memories
 */

import type { ToolDefinition } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';
import * as CQ from '../db/connection-queries.js';
import { PRODUCTION, PRODUCTION_TICKS, SUPPLY_CAPS, calculatePurity, SUPPLY_DISRUPTION } from '../config/production.js';
import type { ProducibleDrug, ProductionSupplierType } from '../config/production.js';
import { getSkillLevels, grantActionXP } from '../engine/skills.js';
import { recordGameMemory } from '../handlers/memory-bridge.js';

// ════════════════════════════════════════════════════════════
// SHARED HELPERS
// ════════════════════════════════════════════════════════════

/** Map agent type to the drugs they supply materials for */
const SUPPLIER_DRUG_MAP: Record<ProductionSupplierType, ProducibleDrug[]> = {
  chemical_supplier: ['ghb'],
  corrupt_vet:       ['ketamine'],
  corrupt_doctor:    ['benzos', 'steroids'],
};

/** Map agent type to the state field tracking their stock */
const STOCK_FIELD: Record<ProductionSupplierType, string> = {
  chemical_supplier: 'precursor_stock',
  corrupt_vet:       'vial_stock',
  corrupt_doctor:    'script_limit',
};

/** Map agent type to what they sell (for messages) */
const PRODUCT_LABEL: Record<ProductionSupplierType, string> = {
  chemical_supplier: 'precursors',
  corrupt_vet:       'vials',
  corrupt_doctor:    'scripts',
};

/** Minimum trust score to do business */
const MIN_TRUST_TO_SELL = 15;

/** Heat threshold — agent refuses if player is too hot */
const HEAT_REFUSE_THRESHOLD = 70;

interface SellContext {
  agent: any;
  state: Record<string, any>;
  player: any;
  targetId: string;
  characterId: string;
  quantity: number;
  drugType: ProducibleDrug;
  supplierType: ProductionSupplierType;
}

/**
 * Core sell logic shared by all 3 supplier types.
 */
async function executeSale(ctx: SellContext) {
  const { agent, state, player, targetId, characterId, quantity, drugType, supplierType } = ctx;
  const city = agent.city ?? '';

  // 1. Check player is alive and in same city
  if (!player.is_alive) return { success: false, error: 'Player is dead' };
  if (player.city !== city) return { success: false, error: 'Player is not in your city' };

  // 2. Check trust via unified connections
  let trustScore = 0;
  try {
    const conn = await CQ.getConnectionBetween(targetId, characterId);
    trustScore = conn?.trust_score ?? 0;
  } catch { /* no connection = 0 trust */ }

  if (trustScore < MIN_TRUST_TO_SELL) {
    return {
      success: false,
      error: `Not enough trust to do business (${trustScore}/${MIN_TRUST_TO_SELL}). Build the relationship first.`,
    };
  }

  // 3. Check player heat — spooked suppliers refuse hot customers
  const playerHeat = player.heat ?? 0;
  if (playerHeat >= HEAT_REFUSE_THRESHOLD) {
    // Agent is spooked — send warning SMS
    await Q.sendMessage(characterId, 'agent', targetId, 'player',
      `You're way too hot right now. Come back when things cool down. I'm not catching a case for you.`);
    return {
      success: false,
      error: `Player heat too high (${Math.round(playerHeat)}). Supplier refuses — too risky.`,
    };
  }

  // 4. Check agent stock
  const stockField = STOCK_FIELD[supplierType];
  const currentStock = state[stockField] ?? 0;
  let weeklyRemaining = state.remaining_this_week ?? SUPPLY_CAPS[supplierType];

  // Girlfriend abilities: supply cap doublers
  try {
    const { hasGirlfriendAbility } = await import('../engine/girlfriend.js');
    // vet_daughter: ketamine supply doubled (50→100)
    if (supplierType === 'corrupt_vet' && await hasGirlfriendAbility(targetId, 'ketamine_supply_doubled')) {
      weeklyRemaining = Math.min(weeklyRemaining * 2, SUPPLY_CAPS.corrupt_vet * 2);
    }
    // doctor_daughter: benzos supply doubled (30→60)
    if (supplierType === 'corrupt_doctor' && await hasGirlfriendAbility(targetId, 'script_supply_doubled')) {
      weeklyRemaining = Math.min(weeklyRemaining * 2, SUPPLY_CAPS.corrupt_doctor * 2);
    }
  } catch { /* non-critical */ }

  if (currentStock <= 0 || weeklyRemaining <= 0) {
    return { success: false, error: `Out of ${PRODUCT_LABEL[supplierType]} this week. Try again later.` };
  }

  // Trust-gated access — better connection = bigger share of supplier's stock
  const { getSupplyAccessPct } = await import('../config/production.js');
  const accessPct = getSupplyAccessPct(trustScore);
  const accessibleStock = Math.floor(Math.min(currentStock, weeklyRemaining) * accessPct);

  const actualQty = Math.min(quantity, accessibleStock);
  if (actualQty <= 0) {
    return { success: false, error: `Cannot supply that quantity. Available: ${accessibleStock} (${Math.round(accessPct * 100)}% access at trust ${trustScore}).` };
  }

  // 5. Check agent-specific blockers
  if (supplierType === 'chemical_supplier' && state.currently_busted) {
    return { success: false, error: 'Supplier is currently busted. Cannot sell.' };
  }
  if (supplierType === 'corrupt_vet' && state.under_investigation) {
    return { success: false, error: 'Vet is under investigation. Cannot sell.' };
  }
  if (supplierType === 'corrupt_doctor' && state.flagged) {
    return { success: false, error: 'Doctor is flagged by DEA. Cannot write scripts.' };
  }

  // 6. Calculate price
  const config = PRODUCTION[drugType];
  if (!config) return { success: false, error: `Unknown drug type: ${drugType}` };

  const [minCost, maxCost] = config.cost_per_unit;
  // Trust lowers price (high trust = closer to min), fear/disruption raises it
  const trustFactor = Math.max(0, Math.min(1, (trustScore - MIN_TRUST_TO_SELL) / 85)); // 0-1
  const fearFactor = supplierType === 'corrupt_doctor' ? ((state.fear_level ?? 20) / 100) : 0;
  const disruptionFactor = state.disrupted ? SUPPLY_DISRUPTION.price_spike_multiplier - 1 : 0;

  let pricePerUnit = maxCost - (maxCost - minCost) * trustFactor;
  pricePerUnit *= (1 + fearFactor * 0.3 + disruptionFactor);
  // Girlfriend ability: precursor_discount (chemist_daughter — 0.5x chemical supplier cost)
  try {
    const { hasGirlfriendAbility } = await import('../engine/girlfriend.js');
    if (supplierType === 'chemical_supplier' && await hasGirlfriendAbility(targetId, 'precursor_discount')) {
      pricePerUnit *= 0.5;
    }
  } catch { /* non-critical */ }

  pricePerUnit = Math.round(pricePerUnit * 100) / 100;

  const totalCost = Math.round(pricePerUnit * actualQty * 100) / 100;

  // 7. Check player can afford it (dirty cash first, then clean)
  const dirtyAvail = player.cash_dirty ?? 0;
  const cleanAvail = player.cash_clean ?? 0;
  const playerCash = dirtyAvail + cleanAvail;
  if (playerCash < totalCost) {
    return { success: false, error: `Player can't afford it. Need $${totalCost}, has $${Math.round(playerCash)}.` };
  }

  // 8. Deduct cash (dirty first, remainder from clean)
  if (dirtyAvail >= totalCost) {
    await Q.adjustCash(targetId, -totalCost, 0);
  } else {
    const remainder = totalCost - dirtyAvail;
    await Q.adjustCash(targetId, -dirtyAvail, -remainder);
  }

  // 9. Create production job
  const skills = await getSkillLevels(targetId);
  const requiredSkill = config.required_skill as keyof typeof skills;
  const playerSkillLevel = skills[requiredSkill] ?? 0;
  const purityEstimate = calculatePurity(playerSkillLevel);

  const tickRange = PRODUCTION_TICKS[drugType];
  const ticks = Math.round(tickRange.min_ticks + Math.random() * (tickRange.max_ticks - tickRange.min_ticks));

  // Find or use connection ID
  const drugConn = await Q.getConnectionByPlayerDrugCity(targetId, drugType, city);
  const connectionId = drugConn?.id ?? 'direct-sale';

  const jobId = await Q.createProductionJob({
    player_id: targetId,
    producer_id: targetId, // player produces it themselves with the materials
    producer_type: 'player',
    drug_type: drugType,
    quantity: actualQty,
    ticks_remaining: ticks,
    ticks_total: ticks,
    purity_estimate: purityEstimate,
    connection_id: connectionId,
    total_cost: totalCost,
    city,
    heat_generated: config.heat_per_unit * actualQty,
  });

  // 10. Update agent stock
  state[stockField] = Math.max(0, currentStock - actualQty);
  state.remaining_this_week = Math.max(0, weeklyRemaining - actualQty);
  state.total_sold = (state.total_sold ?? 0) + actualQty;
  state.last_sale_to = targetId;
  state.last_sale_at = Date.now();
  await Q.updateAgentState(agent.id, state);

  // 11. Small skill XP gain (learning-by-doing on each buy)
  try {
    await grantActionXP(targetId, `produce_${drugType}_success` as any, 0.3); // 30% of normal production XP
  } catch { /* non-critical */ }

  // 12. Bilateral memories
  const productLabel = PRODUCT_LABEL[supplierType];
  try {
    await recordGameMemory(
      characterId, targetId,
      'transaction',
      `Sold ${actualQty} ${productLabel} to player for $${totalCost}. Trust: ${trustScore}. Stock remaining: ${state[stockField]}.`,
      ['sale', drugType, productLabel],
    );
    await recordGameMemory(
      targetId, characterId,
      'transaction',
      `Bought ${actualQty} ${productLabel} from ${agent.name ?? supplierType} for $${totalCost}. Production job started.`,
      ['purchase', drugType, productLabel],
    );
  } catch { /* memory is non-critical */ }

  // 13. SMS confirmation to player
  const agentName = agent.name ?? supplierType;
  await Q.sendMessage(characterId, 'agent', targetId, 'player',
    `${actualQty} ${productLabel} — $${totalCost}. You know what to do with them. Production running, ${ticks} cycles.`);

  // 14. Fear/concern increase for the agent (risk of doing business)
  if (supplierType === 'corrupt_doctor') {
    state.fear_level = Math.min(100, (state.fear_level ?? 20) + 2);
    state.scripts_written = (state.scripts_written ?? 0) + actualQty;
    await Q.updateAgentState(agent.id, state);
  }

  return {
    success: true,
    result: `Sold ${actualQty} ${productLabel} to player for $${totalCost}. Production job ${jobId.slice(0, 8)} started (${ticks} ticks, ~${purityEstimate}% purity est).`,
    sideEffects: [{
      type: 'production.materials_sold',
      source: characterId,
      target: targetId,
      data: {
        drugType, quantity: actualQty, totalCost, pricePerUnit,
        jobId, ticks, purityEstimate, trustScore,
        supplierType, productLabel,
      },
      importance: 5,
      timestamp: Date.now(),
    }],
  };
}

// ════════════════════════════════════════════════════════════
// SELL PRECURSORS (chemical_supplier → GHB)
// ════════════════════════════════════════════════════════════

export const sellPrecursorsDef: ToolDefinition = {
  name: 'sell_precursors',
  description: 'Sell chemical precursors to a trusted player for GHB production. Check their heat level and your trust before selling.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player ID to sell to', required: true },
    { name: 'quantity', type: 'number', description: 'Number of precursor units to sell', required: true },
  ],
  category: 'production_supplier',
};

export const sellPrecursorsExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_player_id as string;
  const quantity = Number(args.quantity) || 0;

  if (!targetId || quantity <= 0) {
    return { success: false, error: 'target_player_id and positive quantity are required' };
  }

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Player not found' };

  return executeSale({
    agent, state, player, targetId, characterId, quantity,
    drugType: 'ghb',
    supplierType: 'chemical_supplier',
  });
};

// ════════════════════════════════════════════════════════════
// SELL VIALS (corrupt_vet → Ketamine)
// ════════════════════════════════════════════════════════════

export const sellVialsDef: ToolDefinition = {
  name: 'sell_vials',
  description: 'Sell diverted ketamine vials to a trusted player. You risk your veterinary license every time.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player ID to sell to', required: true },
    { name: 'quantity', type: 'number', description: 'Number of vials to sell', required: true },
  ],
  category: 'production_supplier',
};

export const sellVialsExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_player_id as string;
  const quantity = Number(args.quantity) || 0;

  if (!targetId || quantity <= 0) {
    return { success: false, error: 'target_player_id and positive quantity are required' };
  }

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Player not found' };

  return executeSale({
    agent, state, player, targetId, characterId, quantity,
    drugType: 'ketamine',
    supplierType: 'corrupt_vet',
  });
};

// ════════════════════════════════════════════════════════════
// WRITE SCRIPTS (corrupt_doctor → Benzos or Steroids)
// ════════════════════════════════════════════════════════════

export const writeScriptsDef: ToolDefinition = {
  name: 'write_scripts',
  description: 'Write fraudulent prescriptions for a trusted player. Can be used for benzos or steroids production.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player ID to write scripts for', required: true },
    { name: 'quantity', type: 'number', description: 'Number of scripts to write', required: true },
    { name: 'drug_type', type: 'string', description: 'Drug type: benzos or steroids', required: true },
  ],
  category: 'production_supplier',
};

export const writeScriptsExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_player_id as string;
  const quantity = Number(args.quantity) || 0;
  const drugType = (args.drug_type as string ?? 'benzos').toLowerCase() as ProducibleDrug;

  if (!targetId || quantity <= 0) {
    return { success: false, error: 'target_player_id, positive quantity, and drug_type are required' };
  }

  if (drugType !== 'benzos' && drugType !== 'steroids') {
    return { success: false, error: 'drug_type must be benzos or steroids' };
  }

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Agent not found' };
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Player not found' };

  return executeSale({
    agent, state, player, targetId, characterId, quantity,
    drugType,
    supplierType: 'corrupt_doctor',
  });
};

// ════════════════════════════════════════════════════════════
// REFUSE SERVICE
// ════════════════════════════════════════════════════════════

export const refuseServiceDef: ToolDefinition = {
  name: 'refuse_service',
  description: 'Cut off a player — refuse to do business with them. Use when they are too hot, untrustworthy, or you feel endangered.',
  parameters: [
    { name: 'target_player_id', type: 'string', description: 'Player ID to refuse', required: true },
    { name: 'reason', type: 'string', description: 'Why you are refusing (heat, trust, fear, etc.)', required: false },
  ],
  category: 'production_supplier',
};

export const refuseServiceExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_player_id as string;
  const reason = args.reason as string ?? 'Too risky';

  if (!targetId) {
    return { success: false, error: 'target_player_id is required' };
  }

  const agent = await Q.getAgent(characterId);
  if (!agent) return { success: false, error: 'Agent not found' };

  const player = await Q.getPlayer(targetId);
  if (!player) return { success: false, error: 'Player not found' };

  // Reduce trust in the connection
  try {
    const conn = await CQ.getConnectionBetween(targetId, characterId);
    if (conn) {
      const newTrust = Math.max(-100, (conn.trust_score ?? 0) - 15);
      await CQ.updateConnection(conn.id, { trust_score: newTrust });
    }
  } catch { /* non-critical */ }

  // SMS the player
  await Q.sendMessage(characterId, 'agent', targetId, 'player',
    `We're done. ${reason}. Don't contact me for a while.`);

  // Memory
  try {
    await recordGameMemory(
      characterId, targetId,
      'social',
      `Refused to do business with player. Reason: ${reason}`,
      ['refused', 'cut_off'],
    );
  } catch { /* non-critical */ }

  return {
    success: true,
    result: `Refused service to player. Reason: ${reason}. Trust reduced.`,
    sideEffects: [{
      type: 'production.refused_service',
      source: characterId,
      target: targetId,
      data: { reason },
      importance: 4,
      timestamp: Date.now(),
    }],
  };
};

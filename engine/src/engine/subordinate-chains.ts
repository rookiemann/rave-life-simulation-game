/**
 * Subordinate Tool Chains — Orders flow down hierarchies, subordinates think and respond.
 *
 * When a boss (player, AI dealer, mob boss, senior cop) issues an order to a subordinate,
 * the subordinate evaluates compliance based on loyalty, risk, ambition, and context.
 *
 * Responses: comply, negotiate, refuse, comply_reluctantly, ghost
 * Refusal dynamics: can ghost messages, refuse outright, counter-propose, work poorly
 * Fix path: address grievance → subordinate becomes responsive again
 *
 * Supported chains:
 *   Player → Crew, Player → Companion
 *   AI Dealer → Crew
 *   Mob Boss → Lieutenant → Venue Manager
 *   Senior Cop → Junior Cop
 *   Supplier → Runner
 */

import * as Q from '../db/queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { randomUUID } from 'crypto';
import { CREW, COMPANION_SOCIAL } from '../config/social.js';

// ════════════════════════════════════════════════════════════
// ORDER & RESPONSE TYPES
// ════════════════════════════════════════════════════════════

export type OrderResponse = 'comply' | 'negotiate' | 'refuse' | 'comply_reluctantly' | 'ghost';

export interface OrderEvaluation {
  response: OrderResponse;
  complianceChance: number;
  reason: string;
  counterProposal?: string;
  workQuality: number; // 0.0 - 1.0, affects execution quality
  loyaltyDelta: number; // how this order affects future loyalty
}

export interface OrderContext {
  orderId?: string;
  orderType: string; // 'sell', 'deliver', 'lookout', 'protect', 'travel', 'approach', 'intimidate', 'scout', 'buy', 'recruit',
                     // Crime network: 'collect_tribute', 'cut_supply', 'territory_tax', 'recruit_player',
                     // 'protect_member', 'retaliate', 'expand_territory', 'price_war', 'share_intel_down', 'approach_prospect'
  issuerType: 'player' | 'agent';
  issuerId: string;
  subordinateId: string;
  subordinateType: 'crew' | 'companion' | 'lieutenant' | 'junior_cop' | 'runner' | 'venue_manager' | 'org_member';
  city?: string;
  riskLevel?: number; // 0-100, perceived danger of the order
  params?: Record<string, any>;
}

// ════════════════════════════════════════════════════════════
// COMPLIANCE CONFIG
// ════════════════════════════════════════════════════════════

const COMPLIANCE_CONFIG = {
  // Base compliance by subordinate type (before modifiers)
  base_compliance: {
    crew: 0.70,
    companion: 0.75,
    lieutenant: 0.65,
    junior_cop: 0.80,
    runner: 0.60,
    venue_manager: 0.70,
    org_member: 0.75, // org members follow chain of command
  } as Record<string, number>,

  // Order risk weights — higher risk orders are harder to get compliance on
  order_risk: {
    sell: 0.15,
    deliver: 0.10,
    lookout: 0.05,
    protect: 0.10,
    travel: 0.20,
    approach: 0.15,
    intimidate: 0.40,
    scout: 0.10,
    buy: 0.25,
    recruit: 0.15,
    hit: 0.80,
    snitch: 0.60,
    raid: 0.50,
    share_intel: 0.10,
    surveil: 0.15,
    // Crime network order types
    collect_tribute: 0.25,
    cut_supply: 0.15,
    territory_tax: 0.20,
    recruit_player: 0.10,
    protect_member: 0.20,
    retaliate: 0.60,
    expand_territory: 0.35,
    price_war: 0.15,
    share_intel_down: 0.05,
    approach_prospect: 0.10,
    stash_cash: 0.10,       // Move cash to property — low risk errand
  } as Record<string, number>,

  // Loyalty thresholds for response types
  loyalty_thresholds: {
    auto_comply: 80,       // loyalty >= 80: always complies
    likely_comply: 50,     // loyalty 50-79: high compliance
    mixed: 25,             // loyalty 25-49: may negotiate or reluctantly comply
    resistant: 10,         // loyalty 10-24: likely to refuse or ghost
    hostile: -10,          // loyalty < -10: will ghost or refuse
  },

  // Grievance categories that can be addressed
  grievance_types: [
    'underpaid', 'overworked', 'disrespected', 'endangered',
    'neglected', 'passed_over', 'unpaid_debt', 'broken_promise',
  ],

  // Max consecutive refusals before subordinate considers leaving
  max_refusals_before_quit: 5,

  // Skim rate when comply_reluctantly
  reluctant_skim_rate: 0.10,
};

// ════════════════════════════════════════════════════════════
// EVALUATE ORDER — Core compliance check
// ════════════════════════════════════════════════════════════

export function evaluateOrder(
  order: OrderContext,
  loyalty: number,
  skillLevel: number,
  agentState: Record<string, any> | null,
): OrderEvaluation {
  const baseCompliance = COMPLIANCE_CONFIG.base_compliance[order.subordinateType] ?? 0.65;
  const orderRisk = COMPLIANCE_CONFIG.order_risk[order.orderType] ?? 0.15;
  const externalRisk = (order.riskLevel ?? 0) / 100;

  // Loyalty modifier: -0.3 at loyalty 0, +0.3 at loyalty 100
  const loyaltyMod = (loyalty - 50) / 166;

  // Skill confidence: skilled subordinates are less afraid of risky orders
  const skillConfidence = (skillLevel / 100) * 0.15;

  // Risk aversion: compound risk from order type + external risk
  const totalRisk = Math.min(1.0, orderRisk + externalRisk * 0.5);
  const riskPenalty = totalRisk * 0.4;

  // Grievance check — unresolved grievances reduce compliance
  const grievanceCount = (agentState?.grievances?.length ?? 0);
  const grievancePenalty = grievanceCount * 0.08;

  // Consecutive refusal fatigue — after many refusals, they may just leave
  const refusalCount = agentState?.consecutive_refusals ?? 0;

  // Final compliance probability
  let complianceChance = Math.max(0.05, Math.min(0.98,
    baseCompliance + loyaltyMod + skillConfidence - riskPenalty - grievancePenalty
  ));

  // Hard overrides
  if (loyalty >= COMPLIANCE_CONFIG.loyalty_thresholds.auto_comply) {
    complianceChance = Math.max(complianceChance, 0.95);
  }
  if (loyalty <= COMPLIANCE_CONFIG.loyalty_thresholds.hostile) {
    complianceChance = Math.min(complianceChance, 0.10);
  }

  // Determine response
  const roll = Math.random();
  let response: OrderResponse;
  let reason: string;
  let workQuality = 1.0;
  let loyaltyDelta = 0;
  let counterProposal: string | undefined;

  if (roll < complianceChance) {
    // Complies — but how willingly?
    if (loyalty >= COMPLIANCE_CONFIG.loyalty_thresholds.likely_comply) {
      response = 'comply';
      reason = 'Loyal and willing';
      workQuality = 0.85 + (loyalty / 100) * 0.15;
      loyaltyDelta = totalRisk > 0.3 ? -1 : 1; // risky orders cost loyalty even when complied
    } else {
      response = 'comply_reluctantly';
      reason = generateReluctantReason(order, loyalty, grievanceCount);
      workQuality = 0.50 + (loyalty / 100) * 0.30;
      loyaltyDelta = -2;
    }
  } else {
    // Doesn't comply — negotiate, refuse, or ghost?
    const negotiateChance = loyalty > COMPLIANCE_CONFIG.loyalty_thresholds.mixed ? 0.50 : 0.20;

    if (loyalty <= COMPLIANCE_CONFIG.loyalty_thresholds.hostile || refusalCount >= 3) {
      response = 'ghost';
      reason = 'Too far gone — not responding';
      workQuality = 0;
      loyaltyDelta = -1;
    } else if (Math.random() < negotiateChance) {
      response = 'negotiate';
      counterProposal = generateCounterProposal(order, loyalty, totalRisk);
      reason = `Wants better terms: ${counterProposal}`;
      workQuality = 0;
      loyaltyDelta = 0; // neutral — they're communicating
    } else {
      response = 'refuse';
      reason = generateRefusalReason(order, loyalty, totalRisk, grievanceCount);
      workQuality = 0;
      loyaltyDelta = -3;
    }
  }

  return { response, complianceChance, reason, counterProposal, workQuality, loyaltyDelta };
}

// ════════════════════════════════════════════════════════════
// EXECUTE ORDER — Apply compliance result to game state
// ════════════════════════════════════════════════════════════

export async function executeOrder(
  order: OrderContext,
  evaluation: OrderEvaluation,
): Promise<{ success: boolean; message: string; data?: Record<string, any> }> {
  // Record the order attempt
  try {
    await rawQuery(
      `INSERT INTO subordinate_orders (id, issuer_type, issuer_id, subordinate_id, subordinate_type, order_type, response, work_quality, reason, city, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      [randomUUID(), order.issuerType, order.issuerId, order.subordinateId, order.subordinateType,
       order.orderType, evaluation.response, evaluation.workQuality, evaluation.reason, order.city ?? null]
    );
  } catch { /* best effort logging */ }

  // Apply loyalty delta
  if (evaluation.loyaltyDelta !== 0) {
    await applyLoyaltyDelta(order, evaluation.loyaltyDelta);
  }

  // Track consecutive refusals
  if (evaluation.response === 'refuse' || evaluation.response === 'ghost') {
    await incrementRefusalCount(order.subordinateId, order.subordinateType);
  } else if (evaluation.response === 'comply' || evaluation.response === 'comply_reluctantly') {
    await resetRefusalCount(order.subordinateId, order.subordinateType);
  }

  switch (evaluation.response) {
    case 'comply':
    case 'comply_reluctantly': {
      // Execute the order with quality modifier
      const result = await executeOrderAction(order, evaluation.workQuality);

      // Reluctant compliance may involve skimming
      if (evaluation.response === 'comply_reluctantly' && result.cashEarned) {
        const skimmed = Math.round(result.cashEarned * COMPLIANCE_CONFIG.reluctant_skim_rate);
        result.cashEarned -= skimmed;
        result.data = { ...result.data, skimmed };
      }

      // Send SMS response
      await sendSubordinateResponse(order, evaluation);

      return {
        success: true,
        message: evaluation.response === 'comply'
          ? `${evaluation.reason}. Order executed.`
          : `Complied reluctantly: ${evaluation.reason}`,
        data: result.data,
      };
    }

    case 'negotiate': {
      await sendSubordinateResponse(order, evaluation);
      return {
        success: false,
        message: `Wants to negotiate: ${evaluation.counterProposal}`,
        data: { counter_proposal: evaluation.counterProposal },
      };
    }

    case 'refuse': {
      await sendSubordinateResponse(order, evaluation);
      return {
        success: false,
        message: `Refused: ${evaluation.reason}`,
      };
    }

    case 'ghost': {
      // No response sent — they just don't answer
      return {
        success: false,
        message: 'No response. They ghosted.',
      };
    }

    default:
      return { success: false, message: 'Unknown response type' };
  }
}

// ════════════════════════════════════════════════════════════
// ORDER EXECUTION — Actual game state changes
// ════════════════════════════════════════════════════════════

async function executeOrderAction(
  order: OrderContext,
  workQuality: number,
): Promise<{ cashEarned?: number; data?: Record<string, any> }> {
  const qualityMod = workQuality;

  switch (order.orderType) {
    case 'sell': {
      const baseRevenue = 15 + Math.round(Math.random() * 45 * qualityMod);
      const arrestChance = CREW.sell_arrest_chance * (2 - qualityMod); // poor work = higher arrest
      if (order.issuerType === 'player') {
        await Q.adjustCash(order.issuerId, baseRevenue, 0);
        if (Math.random() < arrestChance) {
          await Q.adjustHeat(order.issuerId, 2);
          return { cashEarned: baseRevenue, data: { arrested: true, revenue: baseRevenue } };
        }
      }
      return { cashEarned: baseRevenue, data: { revenue: baseRevenue } };
    }

    case 'lookout': {
      const heatReduction = -0.3 * qualityMod;
      if (order.issuerType === 'player') {
        await Q.adjustHeat(order.issuerId, heatReduction);
      }
      return { data: { heat_reduced: Math.abs(heatReduction) } };
    }

    case 'protect': {
      const heatReduction = -0.2 * qualityMod;
      if (order.issuerType === 'player') {
        await Q.adjustHeat(order.issuerId, heatReduction);
      }
      return { data: { heat_reduced: Math.abs(heatReduction) } };
    }

    case 'deliver': {
      const earnings = Math.round((5 + Math.random() * 20) * qualityMod);
      if (order.issuerType === 'player') {
        await Q.adjustCash(order.issuerId, earnings, 0);
      }
      return { cashEarned: earnings, data: { earnings } };
    }

    case 'scout': {
      // Subordinate scouts a location — may discover a spot or gather intel
      const discoveryChance = 0.20 * qualityMod;
      const discovered = Math.random() < discoveryChance;
      return { data: { scouted: true, discovered_something: discovered } };
    }

    case 'intimidate': {
      // Risk of blowback
      const success = Math.random() < (0.5 + qualityMod * 0.3);
      if (!success && order.issuerType === 'player') {
        await Q.adjustHeat(order.issuerId, 3);
      }
      return { data: { success, heat_gained: success ? 0 : 3 } };
    }

    case 'recruit': {
      // Subordinate tries to recruit someone
      const successChance = 0.30 * qualityMod;
      return { data: { success: Math.random() < successChance } };
    }

    default:
      return { data: { executed: true } };
  }
}

// ════════════════════════════════════════════════════════════
// GRIEVANCE SYSTEM
// ════════════════════════════════════════════════════════════

export interface Grievance {
  type: string;
  severity: number; // 1-10
  created_at: number; // timestamp
  resolved: boolean;
}

export async function addGrievance(
  subordinateId: string,
  subordinateType: string,
  grievanceType: string,
  severity: number,
): Promise<void> {
  const agent = await Q.getAgent(subordinateId);
  if (!agent) return;

  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const grievances: Grievance[] = state.grievances ?? [];

  grievances.push({
    type: grievanceType,
    severity: Math.min(10, Math.max(1, severity)),
    created_at: Date.now(),
    resolved: false,
  });

  // Cap at 10 active grievances
  const active = grievances.filter(g => !g.resolved).slice(-10);
  const resolved = grievances.filter(g => g.resolved);
  state.grievances = [...resolved.slice(-5), ...active];

  await Q.updateAgent(subordinateId, { agent_state: JSON.stringify(state) });
}

export async function resolveGrievance(
  subordinateId: string,
  grievanceType: string,
): Promise<{ resolved: boolean; loyaltyGain: number }> {
  const agent = await Q.getAgent(subordinateId);
  if (!agent) return { resolved: false, loyaltyGain: 0 };

  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const grievances: Grievance[] = state.grievances ?? [];

  let loyaltyGain = 0;
  let found = false;

  for (const g of grievances) {
    if (g.type === grievanceType && !g.resolved) {
      g.resolved = true;
      loyaltyGain = Math.round(g.severity * 1.5); // resolving gives back more than it cost
      found = true;
      break;
    }
  }

  if (found) {
    state.grievances = grievances;
    state.consecutive_refusals = Math.max(0, (state.consecutive_refusals ?? 0) - 2);
    await Q.updateAgent(subordinateId, { agent_state: JSON.stringify(state) });
  }

  return { resolved: found, loyaltyGain };
}

// ════════════════════════════════════════════════════════════
// CHAIN DELEGATION — Boss → Lieutenant → Crew
// ════════════════════════════════════════════════════════════

export async function processChainDelegation(
  topBossId: string,
  topBossType: 'player' | 'agent',
  orderType: string,
  targetCity: string,
): Promise<{ chain: string[]; finalResponse: OrderResponse; message: string }> {
  // Find lieutenants/managers under this boss
  const subordinates = await rawQuery<any>(
    `SELECT * FROM agents WHERE primary_player_id = ? AND status = 'active' AND agent_type IN ('crew_member', 'companion')
     ORDER BY loyalty_to_player DESC`,
    [topBossId]
  );

  if (subordinates.length === 0) {
    return { chain: [], finalResponse: 'refuse', message: 'No subordinates available' };
  }

  // Pick highest-loyalty subordinate as lieutenant
  const lt = subordinates[0];
  const ltState = lt.agent_state ? JSON.parse(lt.agent_state) : {};

  const order: OrderContext = {
    orderType,
    issuerType: topBossType,
    issuerId: topBossId,
    subordinateId: lt.id,
    subordinateType: lt.agent_type === 'companion' ? 'companion' : 'crew',
    city: targetCity,
  };

  const eval1 = evaluateOrder(order, lt.loyalty_to_player, ltState.skill_level ?? 40, ltState);
  const chain = [lt.id];

  if (eval1.response === 'comply' || eval1.response === 'comply_reluctantly') {
    // Lieutenant complied — now they may sub-delegate to their own crew
    const subCrew = subordinates.filter(s => s.id !== lt.id).slice(0, 2);

    for (const crew of subCrew) {
      const crewState = crew.agent_state ? JSON.parse(crew.agent_state) : {};
      const subOrder: OrderContext = {
        orderType,
        issuerType: 'agent',
        issuerId: lt.id,
        subordinateId: crew.id,
        subordinateType: 'crew',
        city: targetCity,
      };

      const eval2 = evaluateOrder(subOrder, crew.loyalty_to_player, crewState.skill_level ?? 30, crewState);
      chain.push(crew.id);

      if (eval2.response !== 'comply' && eval2.response !== 'comply_reluctantly') {
        // Sub-delegation failed at this crew member — lieutenant handles it themselves
        continue;
      }
    }
  }

  return {
    chain,
    finalResponse: eval1.response,
    message: eval1.reason,
  };
}

// ════════════════════════════════════════════════════════════
// COP CHAIN — Senior → Junior
// ════════════════════════════════════════════════════════════

export async function processCopChainOrder(
  seniorCopId: string,
  orderType: string,
  targetPlayerId: string,
  city: string,
): Promise<OrderEvaluation> {
  // Find junior cops in same city
  const juniors = await Q.getAgentsByTypeAndCity('cop', city);
  const senior = await Q.getAgent(seniorCopId);
  if (!senior || juniors.length === 0) {
    return { response: 'refuse', complianceChance: 0, reason: 'No available units', workQuality: 0, loyaltyDelta: 0 };
  }

  // Pick a junior (not the senior themselves)
  const junior = juniors.find(j => j.id !== seniorCopId);
  if (!junior) {
    return { response: 'refuse', complianceChance: 0, reason: 'No junior officers available', workQuality: 0, loyaltyDelta: 0 };
  }

  const jState = junior.agent_state ? JSON.parse(junior.agent_state) : {};

  // Cops have higher base compliance but corrupt cops may resist
  const corruption = jState.corruption_level ?? 0;
  const effectiveLoyalty = Math.max(0, 80 - corruption * 2); // corruption reduces compliance

  const order: OrderContext = {
    orderType,
    issuerType: 'agent',
    issuerId: seniorCopId,
    subordinateId: junior.id,
    subordinateType: 'junior_cop',
    city,
    params: { target_player_id: targetPlayerId },
  };

  return evaluateOrder(order, effectiveLoyalty, jState.skill_level ?? 50, jState);
}

// ════════════════════════════════════════════════════════════
// SUPPLIER → RUNNER
// ════════════════════════════════════════════════════════════

export async function processSupplierRunnerOrder(
  supplierId: string,
  orderType: string,
  city: string,
): Promise<OrderEvaluation> {
  // Find runners (crew-type agents) associated with supplier
  const runners = await rawQuery<any>(
    `SELECT a.* FROM agents a
     JOIN connections c ON (c.entity_b_id = a.id OR c.entity_a_id = a.id)
     WHERE (c.entity_a_id = ? OR c.entity_b_id = ?)
     AND a.agent_type = 'crew_member' AND a.status = 'active' AND a.city = ?
     LIMIT 3`,
    [supplierId, supplierId, city]
  );

  if (runners.length === 0) {
    return { response: 'refuse', complianceChance: 0, reason: 'No runners available', workQuality: 0, loyaltyDelta: 0 };
  }

  const runner = runners[Math.floor(Math.random() * runners.length)];
  const rState = runner.agent_state ? JSON.parse(runner.agent_state) : {};

  const order: OrderContext = {
    orderType,
    issuerType: 'agent',
    issuerId: supplierId,
    subordinateId: runner.id,
    subordinateType: 'runner',
    city,
  };

  return evaluateOrder(order, runner.loyalty_to_player ?? 50, rState.skill_level ?? 35, rState);
}

// ════════════════════════════════════════════════════════════
// SMS RESPONSES — Subordinates communicate back
// ════════════════════════════════════════════════════════════

const COMPLY_MESSAGES = [
  "On it, boss.",
  "Done. No problems.",
  "Handled.",
  "Say less. I got you.",
  "Already moving.",
];

const RELUCTANT_MESSAGES = [
  "Aight... I'll do it. But I ain't happy about it.",
  "This better be worth it.",
  "Fine. But we need to talk after.",
  "I'm doing this one. Don't push it.",
  "Last time. For real.",
];

const NEGOTIATE_MESSAGES = [
  "Hold up — I'll do it, but I need more for this one.",
  "That's a big ask. What's in it for me?",
  "I hear you, but the risk is too high at this rate.",
  "Let's talk terms first.",
  "I can do that, but not for what you're paying.",
];

const REFUSE_MESSAGES = [
  "Nah. I'm not doing that.",
  "That's suicide. Find someone else.",
  "You're tripping. No way.",
  "Not happening. We need to talk.",
  "I said no. You know why.",
];

async function sendSubordinateResponse(order: OrderContext, evaluation: OrderEvaluation): Promise<void> {
  if (evaluation.response === 'ghost') return; // ghosts don't respond

  let messages: string[];
  switch (evaluation.response) {
    case 'comply': messages = COMPLY_MESSAGES; break;
    case 'comply_reluctantly': messages = RELUCTANT_MESSAGES; break;
    case 'negotiate': messages = NEGOTIATE_MESSAGES; break;
    case 'refuse': messages = REFUSE_MESSAGES; break;
    default: return;
  }

  const msg = messages[Math.floor(Math.random() * messages.length)];

  try {
    await Q.sendMessage(
      order.subordinateId, 'agent',
      order.issuerId, order.issuerType,
      msg
    );
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function generateReluctantReason(order: OrderContext, loyalty: number, grievanceCount: number): string {
  if (grievanceCount > 0) return 'Has unresolved issues but complied anyway';
  if (loyalty < 30) return 'Low loyalty — doing it grudgingly';
  return 'Complied but wasn\'t enthusiastic';
}

function generateRefusalReason(order: OrderContext, loyalty: number, risk: number, grievanceCount: number): string {
  if (grievanceCount >= 3) return 'Too many unresolved grievances';
  if (risk > 0.5) return 'Order is too dangerous';
  if (loyalty < 15) return 'Loyalty too low — doesn\'t trust the boss';
  return 'Doesn\'t want to do it right now';
}

function generateCounterProposal(order: OrderContext, loyalty: number, risk: number): string {
  if (risk > 0.4) return 'Wants backup or lower-risk alternative';
  if (order.orderType === 'sell') return 'Wants a bigger cut of the profits';
  if (order.orderType === 'intimidate') return 'Wants someone else to go with them';
  return 'Wants better compensation';
}

async function applyLoyaltyDelta(order: OrderContext, delta: number): Promise<void> {
  if (order.subordinateType === 'crew') {
    try {
      const crew = await rawQuery<any>(
        `SELECT * FROM crew_members WHERE agent_id = ? LIMIT 1`,
        [order.subordinateId]
      );
      if (crew.length > 0) {
        const newLoyalty = Math.max(-100, Math.min(100, (crew[0].loyalty ?? 50) + delta));
        await Q.updateCrewMember(crew[0].id, { loyalty: newLoyalty });
      }
    } catch { /* best effort */ }
  } else {
    try {
      const agent = await Q.getAgent(order.subordinateId);
      if (agent) {
        const newLoyalty = Math.max(-100, Math.min(100, agent.loyalty_to_player + delta));
        await Q.updateAgent(order.subordinateId, { loyalty_to_player: newLoyalty });
      }
    } catch { /* best effort */ }
  }
}

async function incrementRefusalCount(subordinateId: string, subordinateType: string): Promise<void> {
  try {
    const agent = await Q.getAgent(subordinateId);
    if (!agent) return;
    const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
    state.consecutive_refusals = (state.consecutive_refusals ?? 0) + 1;
    await Q.updateAgent(subordinateId, { agent_state: JSON.stringify(state) });
  } catch { /* best effort */ }
}

async function resetRefusalCount(subordinateId: string, subordinateType: string): Promise<void> {
  try {
    const agent = await Q.getAgent(subordinateId);
    if (!agent) return;
    const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
    if (state.consecutive_refusals) {
      state.consecutive_refusals = 0;
      await Q.updateAgent(subordinateId, { agent_state: JSON.stringify(state) });
    }
  } catch { /* best effort */ }
}

export async function getAgentsByTypeAndCity(type: string, city: string) {
  return Q.getAgentsByTypeAndCity(type, city);
}

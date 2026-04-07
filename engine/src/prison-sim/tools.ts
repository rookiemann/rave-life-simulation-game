/**
 * Prison Agent Tools — LLM-callable actions for prison NPCs.
 *
 * Each tool follows the same pattern as main game tools:
 *   - ToolDefinition (name, description, parameters, category)
 *   - ToolExecutorFn (args, context) => ToolResult
 *
 * Prison agents use these tools to make plays based on who they are,
 * their attributes, current situation, risk, and goals.
 */

import type { ToolDefinition, ToolResult } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as PQ from './queries.js';
import { PRISON_ECONOMY, RELATIONSHIP_STAGE_CONFIG, RELATIONSHIP_STAGES, FACILITY_PROFILES, PRISON_EVENT_WEIGHTS } from './config.js';
import type { PrisonAgentRole } from './models.js';

// ════════════════════════════════════════════════════════════
// UNIVERSAL TOOLS (all prison agents)
// ════════════════════════════════════════════════════════════

// ── do_nothing ──────────────────────────────────────────────

export const prisonDoNothingDef: ToolDefinition = {
  name: 'prison_do_nothing',
  description: 'Observe and wait. Keep your head down. Sometimes the smartest move is no move.',
  parameters: [],
  category: 'prison_universal',
};

export const prisonDoNothingExec: ToolExecutorFn = async (_args, _context) => {
  return { success: true, result: 'Kept quiet. Watched the room.' };
};

// ── send_kite ──────────────────────────────────────────────

export const sendKiteDef: ToolDefinition = {
  name: 'send_kite',
  description: 'Send a kite (written note/message) to another inmate or to someone on the outside via the network. Prison communication.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Prison inmate or agent ID to send message to', required: true },
    { name: 'message', type: 'string', description: 'Content of the kite', required: true },
  ],
  category: 'prison_universal',
};

export const sendKiteExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const message = args.message as string;
  if (!targetId || !message) return { success: false, error: 'target and message required' };

  return {
    success: true,
    result: `Kite sent: "${message.substring(0, 80)}"`,
    sideEffects: [{
      type: 'prison.kite_sent',
      source: characterId,
      target: targetId,
      data: { message: message.substring(0, 200) },
      importance: 2,
      timestamp: Date.now(),
    }],
  };
};

// ════════════════════════════════════════════════════════════
// INMATE TOOLS (regular inmates, connected inmates, enforcers)
// ════════════════════════════════════════════════════════════

// ── approach_inmate ─────────────────────────────────────────

export const approachInmateDef: ToolDefinition = {
  name: 'approach_inmate',
  description: 'Approach another inmate to build a relationship. Social interaction — talk, share a smoke, sit together at meals. Risk of rejection or confrontation depending on who.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'The inmate to approach (prison_inmates.id or prison_agents.id)', required: true },
    { name: 'approach_style', type: 'string', description: 'How to approach: friendly, cautious, respectful, business', required: false },
  ],
  category: 'prison_inmate',
};

export const approachInmateExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const style = (args.approach_style as string) || 'cautious';
  if (!targetId) return { success: false, error: 'target_inmate_id required' };

  const agent = await PQ.getPrisonAgent(characterId);
  const target = await PQ.getPrisonAgent(targetId);
  if (!agent) return { success: false, error: 'Agent not found' };

  // Check relationship
  // For agent-to-player interactions, we need the player's inmate record
  // This tool handles agent-to-agent or agent-initiated-toward-player
  const styleMod = style === 'respectful' ? 1.2 : style === 'business' ? 1.0 : style === 'friendly' ? 1.1 : 0.9;
  const trustGain = Math.round((2 + Math.random() * 4) * styleMod);

  return {
    success: true,
    result: `Approached ${target?.name ?? 'inmate'} with a ${style} demeanor. Connection building (+${trustGain} trust).`,
    sideEffects: [{
      type: 'prison.social_interaction',
      source: characterId,
      target: targetId,
      data: { style, trustGain },
      importance: 3,
      timestamp: Date.now(),
    }],
  };
};

// ── offer_favor ─────────────────────────────────────────────

export const offerFavorDef: ToolDefinition = {
  name: 'offer_favor',
  description: 'Offer to do a favor for another inmate. Builds trust faster but costs time/resources. Favors include: protection, commissary share, contraband delivery, information.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Who to offer the favor to', required: true },
    { name: 'favor_type', type: 'string', description: 'Type: share_food, watch_back, deliver_item, share_intel, stand_up_for', required: true },
    { name: 'cost', type: 'number', description: 'Commissary cost of the favor (0 if free)', required: false },
  ],
  category: 'prison_inmate',
};

export const offerFavorExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const favorType = args.favor_type as string;
  const cost = Number(args.cost) || 0;
  if (!targetId || !favorType) return { success: false, error: 'target and favor_type required' };

  const trustGain = favorType === 'stand_up_for' ? 8 : favorType === 'share_intel' ? 6 : 4;

  return {
    success: true,
    result: `Offered favor (${favorType}) to inmate. Trust +${trustGain}. Cost: ${cost} cigs.`,
    sideEffects: [{
      type: 'prison.favor_offered',
      source: characterId,
      target: targetId,
      data: { favorType, cost, trustGain },
      importance: 4,
      timestamp: Date.now(),
    }],
  };
};

// ── trade_commissary ────────────────────────────────────────

export const tradeCommissaryDef: ToolDefinition = {
  name: 'trade_commissary',
  description: 'Trade commissary items with another inmate. The prison economy runs on cigarettes, ramen, and favors.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Who to trade with', required: true },
    { name: 'offer_item', type: 'string', description: 'What you are offering', required: true },
    { name: 'offer_amount', type: 'number', description: 'Amount in cigarette-equivalents', required: true },
    { name: 'request_item', type: 'string', description: 'What you want in return', required: true },
  ],
  category: 'prison_inmate',
};

export const tradeCommissaryExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const offerAmount = Number(args.offer_amount) || 0;
  const offerItem = args.offer_item as string;
  const requestItem = args.request_item as string;

  if (!targetId || !offerItem || !requestItem) return { success: false, error: 'All trade parameters required' };

  // Success depends on relationship
  const success = Math.random() < 0.7; // 70% base success

  return {
    success,
    result: success
      ? `Trade complete: ${offerAmount} ${offerItem} for ${requestItem}.`
      : `Trade rejected. Not enough trust or bad deal.`,
    sideEffects: success ? [{
      type: 'prison.trade',
      source: characterId,
      target: targetId,
      data: { offerItem, offerAmount, requestItem, success },
      importance: 2,
      timestamp: Date.now(),
    }] : [],
  };
};

// ── intimidate ──────────────────────────────────────────────

export const intimidateDef: ToolDefinition = {
  name: 'intimidate',
  description: 'Intimidate another inmate. Establishes dominance but burns bridges. Risk of retaliation if they are connected.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Who to intimidate', required: true },
    { name: 'intensity', type: 'string', description: 'Level: subtle, direct, threatening, physical', required: false },
  ],
  category: 'prison_inmate',
};

export const intimidateExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const intensity = (args.intensity as string) || 'direct';
  if (!targetId) return { success: false, error: 'target required' };

  const backfireChance = intensity === 'physical' ? 0.30 : intensity === 'threatening' ? 0.15 : 0.05;
  const backfired = Math.random() < backfireChance;

  return {
    success: !backfired,
    result: backfired
      ? `Intimidation backfired! Target stood up to you. Respect lost.`
      : `Intimidation (${intensity}) worked. Target backed down.`,
    sideEffects: [{
      type: backfired ? 'prison.intimidation_failed' : 'prison.intimidation_success',
      source: characterId,
      target: targetId,
      data: { intensity, backfired },
      importance: backfired ? 6 : 4,
      timestamp: Date.now(),
    }],
  };
};

// ════════════════════════════════════════════════════════════
// SHOT-CALLER TOOLS
// ════════════════════════════════════════════════════════════

// ── order_protection ────────────────────────────────────────

export const orderProtectionDef: ToolDefinition = {
  name: 'order_protection',
  description: 'As shot-caller, order protection for an inmate. Costs nothing for you but earns loyalty and obligation.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Inmate to protect', required: true },
    { name: 'protection_level', type: 'string', description: 'Level: basic, full, crew', required: false },
  ],
  category: 'prison_shot_caller',
};

export const orderProtectionExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const level = (args.protection_level as string) || 'basic';
  if (!targetId) return { success: false, error: 'target required' };

  return {
    success: true,
    result: `Ordered ${level} protection for inmate. They owe you now.`,
    sideEffects: [{
      type: 'prison.protection_ordered',
      source: characterId,
      target: targetId,
      data: { level },
      importance: 5,
      timestamp: Date.now(),
    }],
  };
};

// ── collect_tribute ─────────────────────────────────────────

export const collectTributeDef: ToolDefinition = {
  name: 'collect_tribute',
  description: 'Collect weekly tribute from inmates under your protection. Shot-callers tax the block.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Inmate to collect from', required: true },
    { name: 'amount', type: 'number', description: 'Cigarettes to collect', required: false },
  ],
  category: 'prison_shot_caller',
};

export const collectTributeExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const amount = Number(args.amount) || 50;

  return {
    success: true,
    result: `Collected ${amount} cigs tribute. Block is in order.`,
    sideEffects: [{
      type: 'prison.tribute_collected',
      source: characterId,
      target: targetId,
      data: { amount },
      importance: 3,
      timestamp: Date.now(),
    }],
  };
};

// ── call_hit ────────────────────────────────────────────────

export const callHitDef: ToolDefinition = {
  name: 'call_hit',
  description: 'Order violence against another inmate. Extreme measure. High risk — if caught, lockdown and added time.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Target of violence', required: true },
    { name: 'severity', type: 'string', description: 'Level: warning_beating, serious, shanking', required: true },
  ],
  category: 'prison_shot_caller',
};

export const callHitExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const severity = args.severity as string;
  if (!targetId || !severity) return { success: false, error: 'target and severity required' };

  const caught = Math.random() < (severity === 'shanking' ? 0.40 : severity === 'serious' ? 0.25 : 0.10);

  return {
    success: !caught,
    result: caught
      ? `Hit ordered but traced back to you. Lockdown. Incident on record.`
      : `Hit executed. ${severity === 'warning_beating' ? 'Message sent.' : 'Target hospitalized.'}`,
    sideEffects: [{
      type: caught ? 'prison.hit_caught' : 'prison.hit_success',
      source: characterId,
      target: targetId,
      data: { severity, caught },
      importance: caught ? 9 : 7,
      timestamp: Date.now(),
    }],
  };
};

// ════════════════════════════════════════════════════════════
// GUARD TOOLS
// ════════════════════════════════════════════════════════════

// ── shakedown_cell ──────────────────────────────────────────

export const shakedownCellDef: ToolDefinition = {
  name: 'shakedown_cell',
  description: 'Search an inmate\'s cell for contraband. Straight guards do this by duty. Corrupt guards use it as leverage.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Inmate to search', required: true },
    { name: 'thoroughness', type: 'string', description: 'How thorough: cursory, standard, tear_apart', required: false },
  ],
  category: 'prison_guard',
};

export const shakedownCellExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const thoroughness = (args.thoroughness as string) || 'standard';
  if (!targetId) return { success: false, error: 'target required' };

  const findChance = thoroughness === 'tear_apart' ? 0.60 : thoroughness === 'standard' ? 0.35 : 0.15;
  const found = Math.random() < findChance;

  return {
    success: true,
    result: found
      ? `Shakedown found contraband! Confiscated. Incident report filed.`
      : `Shakedown complete. Cell clean.`,
    sideEffects: [{
      type: found ? 'prison.contraband_found' : 'prison.shakedown_clean',
      source: characterId,
      target: targetId,
      data: { thoroughness, found },
      importance: found ? 5 : 2,
      timestamp: Date.now(),
    }],
  };
};

// ── accept_bribe ────────────────────────────────────────────

export const acceptBribeDef: ToolDefinition = {
  name: 'accept_bribe',
  description: 'Accept a bribe from an inmate. Look the other way, smuggle something in, or provide information. Corrupt guards only — straight guards reject.',
  parameters: [
    { name: 'inmate_id', type: 'string', description: 'Inmate offering the bribe', required: true },
    { name: 'service', type: 'string', description: 'What you provide: look_away, smuggle_phone, smuggle_contraband, tip_off_shakedown, move_cell', required: true },
    { name: 'price', type: 'number', description: 'Price in cigarette-equivalents', required: false },
  ],
  category: 'prison_guard',
};

export const acceptBribeExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const inmateId = args.inmate_id as string;
  const service = args.service as string;
  const price = Number(args.price) || 30;

  if (!inmateId || !service) return { success: false, error: 'inmate_id and service required' };

  const agent = await PQ.getPrisonAgent(characterId);
  if (!agent || !agent.is_corrupt) {
    return { success: false, error: 'Guard is not corrupt. Bribe refused.' };
  }

  // Risk of IA detection
  const iaRisk = service === 'smuggle_phone' ? 0.10 : service === 'smuggle_contraband' ? 0.08 : 0.03;
  const caught = Math.random() < iaRisk;

  return {
    success: !caught,
    result: caught
      ? `Internal Affairs flagged suspicious activity. Under investigation.`
      : `Accepted ${price} cigs. Service: ${service}. Handled.`,
    sideEffects: [{
      type: caught ? 'prison.guard_ia_flagged' : 'prison.bribe_accepted',
      source: characterId,
      target: inmateId,
      data: { service, price, caught },
      importance: caught ? 8 : 4,
      timestamp: Date.now(),
    }],
  };
};

// ── report_incident ─────────────────────────────────────────

export const reportIncidentDef: ToolDefinition = {
  name: 'report_incident',
  description: 'Report an incident to administration. Write up an inmate. Adds to their record, can extend sentence.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Inmate to report', required: true },
    { name: 'incident_type', type: 'string', description: 'Type: fighting, contraband, insubordination, gang_activity', required: true },
  ],
  category: 'prison_guard',
};

export const reportIncidentExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const incidentType = args.incident_type as string;
  if (!targetId || !incidentType) return { success: false, error: 'target and incident_type required' };

  return {
    success: true,
    result: `Incident report filed: ${incidentType}. Inmate's record updated.`,
    sideEffects: [{
      type: 'prison.incident_reported',
      source: characterId,
      target: targetId,
      data: { incidentType },
      importance: 5,
      timestamp: Date.now(),
    }],
  };
};

// ════════════════════════════════════════════════════════════
// SMUGGLER TOOLS
// ════════════════════════════════════════════════════════════

// ── smuggle_in ──────────────────────────────────────────────

export const smuggleInDef: ToolDefinition = {
  name: 'smuggle_in',
  description: 'Smuggle contraband into the facility. Phones, drugs, weapons, tobacco. Requires a corrupt guard or visitor pipeline.',
  parameters: [
    { name: 'item', type: 'string', description: 'What to smuggle: phone, marijuana, pills, tobacco, weapon', required: true },
    { name: 'method', type: 'string', description: 'Method: guard_pipeline, visitor_drop, kitchen_delivery, laundry', required: true },
    { name: 'buyer_inmate_id', type: 'string', description: 'Pre-arranged buyer (optional)', required: false },
  ],
  category: 'prison_smuggler',
};

export const smuggleInExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const item = args.item as string;
  const method = args.method as string;
  if (!item || !method) return { success: false, error: 'item and method required' };

  const interceptChance = method === 'guard_pipeline' ? 0.05 : method === 'visitor_drop' ? 0.15 : 0.10;
  const intercepted = Math.random() < interceptChance;

  return {
    success: !intercepted,
    result: intercepted
      ? `Smuggle attempt intercepted! ${item} confiscated. Heat on you.`
      : `${item} smuggled in via ${method}. Ready for sale or use.`,
    sideEffects: [{
      type: intercepted ? 'prison.smuggle_intercepted' : 'prison.smuggle_success',
      source: characterId,
      target: args.buyer_inmate_id as string ?? 'stockpile',
      data: { item, method, intercepted },
      importance: intercepted ? 7 : 4,
      timestamp: Date.now(),
    }],
  };
};

// ── sell_contraband ─────────────────────────────────────────

export const sellContrabandDef: ToolDefinition = {
  name: 'sell_contraband',
  description: 'Sell smuggled contraband to an inmate. Profit in cigarettes or favors.',
  parameters: [
    { name: 'buyer_inmate_id', type: 'string', description: 'Who is buying', required: true },
    { name: 'item', type: 'string', description: 'What you are selling', required: true },
    { name: 'price', type: 'number', description: 'Price in cigarette-equivalents', required: true },
  ],
  category: 'prison_smuggler',
};

export const sellContrabandExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const buyerId = args.buyer_inmate_id as string;
  const item = args.item as string;
  const price = Number(args.price) || 30;

  if (!buyerId || !item) return { success: false, error: 'buyer and item required' };

  return {
    success: true,
    result: `Sold ${item} for ${price} cigs. Business is business.`,
    sideEffects: [{
      type: 'prison.contraband_sold',
      source: characterId,
      target: buyerId,
      data: { item, price },
      importance: 3,
      timestamp: Date.now(),
    }],
  };
};

// ════════════════════════════════════════════════════════════
// JAILHOUSE LAWYER TOOLS
// ════════════════════════════════════════════════════════════

// ── advise_legal ────────────────────────────────────────────

export const adviseLegalDef: ToolDefinition = {
  name: 'advise_legal',
  description: 'Give legal advice to an inmate about their case, appeal options, sentence reduction, or how to handle guards/incidents.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Inmate seeking advice', required: true },
    { name: 'topic', type: 'string', description: 'Topic: appeal, sentence_reduction, plea_deal, incident_defense, guard_rights', required: true },
  ],
  category: 'prison_lawyer',
};

export const adviseLegalExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const topic = args.topic as string;
  if (!targetId || !topic) return { success: false, error: 'target and topic required' };

  const xpGrant = topic === 'appeal' ? 8 : topic === 'sentence_reduction' ? 6 : 4;

  return {
    success: true,
    result: `Advised on ${topic}. Legal knowledge shared (+${xpGrant} legal_knowledge XP).`,
    sideEffects: [{
      type: 'prison.legal_advice',
      source: characterId,
      target: targetId,
      data: { topic, xpGrant },
      importance: 3,
      timestamp: Date.now(),
    }],
  };
};

// ── file_grievance ──────────────────────────────────────────

export const fileGrievanceDef: ToolDefinition = {
  name: 'file_grievance',
  description: 'File an official grievance against a guard or facility condition. Can improve conditions or trigger retaliation.',
  parameters: [
    { name: 'target', type: 'string', description: 'Who/what the grievance is about', required: true },
    { name: 'grounds', type: 'string', description: 'Legal basis for the grievance', required: true },
  ],
  category: 'prison_lawyer',
};

export const fileGrievanceExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const target = args.target as string;
  const grounds = args.grounds as string;
  if (!target || !grounds) return { success: false, error: 'target and grounds required' };

  const accepted = Math.random() < 0.40;

  return {
    success: true,
    result: accepted
      ? `Grievance filed and accepted for review. Pressure on ${target}.`
      : `Grievance filed but likely to be dismissed. Noted in records anyway.`,
    sideEffects: [{
      type: 'prison.grievance_filed',
      source: characterId,
      target,
      data: { grounds, accepted },
      importance: accepted ? 5 : 2,
      timestamp: Date.now(),
    }],
  };
};

// ════════════════════════════════════════════════════════════
// COOK TOOLS
// ════════════════════════════════════════════════════════════

// ── teach_skill ─────────────────────────────────────────────

export const teachSkillDef: ToolDefinition = {
  name: 'teach_skill',
  description: 'Teach a prison skill to another inmate. Chemistry, cooking, fighting techniques. Requires building stage or higher relationship.',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Inmate to teach', required: true },
    { name: 'skill', type: 'string', description: 'Skill to teach: chemistry, cooking, fighting, languages, hustle', required: true },
  ],
  category: 'prison_cook',
};

export const teachSkillExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const skill = args.skill as string;
  if (!targetId || !skill) return { success: false, error: 'target and skill required' };

  const xpGrant = 10 + Math.floor(Math.random() * 10);

  return {
    success: true,
    result: `Teaching ${skill}. Student gains +${xpGrant} XP.`,
    sideEffects: [{
      type: 'prison.skill_taught',
      source: characterId,
      target: targetId,
      data: { skill, xpGrant },
      importance: 4,
      timestamp: Date.now(),
    }],
  };
};

// ════════════════════════════════════════════════════════════
// CONNECTED INMATE TOOLS
// ════════════════════════════════════════════════════════════

// ── offer_introduction ──────────────────────────────────────

export const offerIntroductionDef: ToolDefinition = {
  name: 'offer_introduction',
  description: 'Offer to introduce an inmate to your outside connections when they release. High-value play — only for trusted relationships (bonding+).',
  parameters: [
    { name: 'target_inmate_id', type: 'string', description: 'Inmate to offer intro to', required: true },
    { name: 'connection_city', type: 'string', description: 'City where connection is', required: true },
    { name: 'connection_type', type: 'string', description: 'Type: supplier, buyer, distribution, crew', required: true },
  ],
  category: 'prison_connected',
};

export const offerIntroductionExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? '';
  const targetId = args.target_inmate_id as string;
  const city = args.connection_city as string;
  const connType = args.connection_type as string;
  if (!targetId || !city) return { success: false, error: 'target and city required' };

  return {
    success: true,
    result: `Offered introduction to ${connType} connection in ${city}. Available on release.`,
    sideEffects: [{
      type: 'prison.introduction_offered',
      source: characterId,
      target: targetId,
      data: { city, connType },
      importance: 7,
      timestamp: Date.now(),
    }],
  };
};

// ════════════════════════════════════════════════════════════
// TOOL REGISTRY — Maps roles to available tools
// ════════════════════════════════════════════════════════════

export interface PrisonToolEntry {
  definition: ToolDefinition;
  executor: ToolExecutorFn;
}

export function getPrisonTools(): PrisonToolEntry[] {
  return [
    // Universal
    { definition: prisonDoNothingDef, executor: prisonDoNothingExec },
    { definition: sendKiteDef, executor: sendKiteExec },
    // Inmate
    { definition: approachInmateDef, executor: approachInmateExec },
    { definition: offerFavorDef, executor: offerFavorExec },
    { definition: tradeCommissaryDef, executor: tradeCommissaryExec },
    { definition: intimidateDef, executor: intimidateExec },
    // Shot-caller
    { definition: orderProtectionDef, executor: orderProtectionExec },
    { definition: collectTributeDef, executor: collectTributeExec },
    { definition: callHitDef, executor: callHitExec },
    // Guard
    { definition: shakedownCellDef, executor: shakedownCellExec },
    { definition: acceptBribeDef, executor: acceptBribeExec },
    { definition: reportIncidentDef, executor: reportIncidentExec },
    // Smuggler
    { definition: smuggleInDef, executor: smuggleInExec },
    { definition: sellContrabandDef, executor: sellContrabandExec },
    // Jailhouse Lawyer
    { definition: adviseLegalDef, executor: adviseLegalExec },
    { definition: fileGrievanceDef, executor: fileGrievanceExec },
    // Cook
    { definition: teachSkillDef, executor: teachSkillExec },
    // Connected Inmate
    { definition: offerIntroductionDef, executor: offerIntroductionExec },
  ];
}

/** Get tool names available to a specific prison agent role */
export function getToolsForRole(role: PrisonAgentRole): string[] {
  const universal = ['prison_do_nothing', 'send_kite'];

  switch (role) {
    case 'shot_caller':
      return [...universal, 'approach_inmate', 'offer_favor', 'trade_commissary', 'intimidate',
              'order_protection', 'collect_tribute', 'call_hit'];
    case 'enforcer':
      return [...universal, 'approach_inmate', 'offer_favor', 'intimidate', 'trade_commissary'];
    case 'guard':
      return ['prison_do_nothing', 'shakedown_cell', 'accept_bribe', 'report_incident'];
    case 'smuggler':
      return [...universal, 'approach_inmate', 'trade_commissary', 'smuggle_in', 'sell_contraband'];
    case 'jailhouse_lawyer':
      return [...universal, 'approach_inmate', 'advise_legal', 'file_grievance'];
    case 'cook':
      return [...universal, 'approach_inmate', 'teach_skill', 'trade_commissary'];
    case 'connected_inmate':
      return [...universal, 'approach_inmate', 'offer_favor', 'trade_commissary', 'offer_introduction'];
    case 'inmate':
    default:
      return [...universal, 'approach_inmate', 'offer_favor', 'trade_commissary'];
  }
}

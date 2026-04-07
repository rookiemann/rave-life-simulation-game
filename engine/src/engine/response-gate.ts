/**
 * Universal Response Gate — determines if, when, and how any entity responds to messages.
 *
 * Called before message generation. Gates ALL communication:
 * - Agent responding to player SMS
 * - AI dealer player responding to another player's SMS
 * - Companion responding to boss (always responds — override)
 *
 * Returns: { shouldRespond, delayTicks, tone, tonePrompt }
 */

import * as Q from '../db/queries.js';
import * as CQ from '../db/connection-queries.js';
import { RESPONSE_GATE, RING_POWER, AGENT_POWER } from '../config/responsiveness.js';
import { calculatePlayerRing } from './ring.js';

export interface ResponseGateResult {
  shouldRespond: boolean;
  delayTicks: number;
  tone: string;
  tonePrompt: string;
  reason?: string;
}

// ── Power Level Resolution ──

async function getEntityPower(entityId: string, entityType: 'player' | 'agent'): Promise<number> {
  if (entityType === 'player') {
    const ringInfo = await calculatePlayerRing(entityId);
    return RING_POWER[ringInfo.ring] ?? 1;
  }

  const agent = await Q.getAgent(entityId);
  if (!agent) return 1;

  // Check agent_state for supplier role (middleman/distributor/importer)
  try {
    const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
    if (state?.role) return AGENT_POWER[state.role] ?? AGENT_POWER[agent.agent_type] ?? 1;
  } catch { /* no state */ }

  return AGENT_POWER[agent.agent_type] ?? 1;
}

// ── Relationship Resolution ──

interface RelationshipInfo {
  trust: number;
  status: string;
}

async function getRelationshipInfo(
  senderId: string, senderType: 'player' | 'agent',
  receiverId: string, receiverType: 'player' | 'agent',
): Promise<RelationshipInfo> {
  // Player ↔ Player: use player_relationships table
  if (senderType === 'player' && receiverType === 'player') {
    const rel = await Q.getRelationship(senderId, receiverId);
    return { trust: rel?.trust_score ?? 0, status: rel?.status ?? 'stranger' };
  }

  // Player ↔ Agent: use unified connections table
  if (senderType === 'player' && receiverType === 'agent') {
    try {
      const conn = await CQ.getConnectionBetween(senderId, receiverId);
      if (conn) {
        const trust = conn.trust_score ?? 0;
        const status = trustToStatus(trust);
        return { trust, status };
      }
    } catch { /* no connection */ }

    // Fallback: check drug_connections for tier-based trust
    try {
      const conns = await Q.getConnections(senderId);
      const dc = conns.find(c => c.agent_id === receiverId && c.status === 'active');
      if (dc) {
        // Map tier to approximate trust: T1=10, T2=30, T3=50, T4=70
        const tierTrust = (dc.tier ?? 1) * 20 - 10;
        return { trust: tierTrust, status: trustToStatus(tierTrust) };
      }
    } catch { /* */ }
  }

  // Agent ↔ Player: reverse lookup
  if (senderType === 'agent' && receiverType === 'player') {
    return getRelationshipInfo(receiverId, 'player', senderId, 'agent');
  }

  return { trust: 0, status: 'stranger' };
}

function trustToStatus(trust: number): string {
  if (trust >= 50) return 'partner';
  if (trust >= 20) return 'associate';
  if (trust >= 0) return 'acquaintance';
  if (trust >= -20) return 'rival';
  return 'enemy';
}

// ── Business Interest Detection ──

async function hasBusinessInterest(
  senderId: string, senderType: 'player' | 'agent',
  receiverId: string, receiverType: 'player' | 'agent',
): Promise<boolean> {
  // Suppliers always want business from active buyers
  if (receiverType === 'agent') {
    const agent = await Q.getAgent(receiverId);
    if (agent?.agent_type === 'supplier') return true;
    if (agent?.agent_type === 'chemical_supplier') return true;
    if (agent?.agent_type === 'corrupt_vet') return true;
    if (agent?.agent_type === 'corrupt_doctor') return true;
  }

  // AI dealers want business from other players they supply
  if (receiverType === 'player' && senderType === 'player') {
    const conns = await Q.getConnections(senderId);
    if (conns.some(c => c.source_player_id === receiverId && c.status === 'active')) return true;
  }

  // Lawyers want business from anyone with active cases
  if (receiverType === 'agent') {
    const agent = await Q.getAgent(receiverId);
    if (agent?.agent_type === 'lawyer') return true;
  }

  return false;
}

// ── Tone Calculation ──

function calculateTone(gap: number, trust: number, _status: string): string {
  // gap = receiver_power - sender_power
  // positive = receiver is more powerful

  if (gap <= -2) {
    // Receiver is well below sender — eager to please
    return trust >= 20 ? 'eager' : trust >= 0 ? 'friendly' : 'businesslike';
  }
  if (gap === -1) {
    return trust >= 30 ? 'eager' : trust >= 0 ? 'friendly' : 'neutral';
  }
  if (gap === 0) {
    if (trust >= 50) return 'friendly';
    if (trust >= 20) return 'businesslike';
    if (trust >= 0) return 'neutral';
    if (trust >= -20) return 'cold';
    return 'threatening';
  }
  if (gap === 1) {
    if (trust >= 50) return 'friendly';
    if (trust >= 20) return 'businesslike';
    if (trust >= 0) return 'cold';
    return 'dismissive';
  }
  // gap >= 2: receiver is well above sender
  if (trust >= 50) return 'businesslike';
  if (trust >= 20) return 'cold';
  return 'dismissive';
}

// ── Main Gate ──

export async function evaluateResponseGate(
  senderId: string,
  senderType: 'player' | 'agent',
  receiverId: string,
  receiverType: 'player' | 'agent',
): Promise<ResponseGateResult> {
  const cfg = RESPONSE_GATE;

  // ── Always-respond overrides ──

  // Companion always responds to boss
  if (receiverType === 'player') {
    const receiver = await Q.getPlayer(receiverId);
    if (receiver?.player_role === 'companion' && receiver.boss_player_id === senderId) {
      return {
        shouldRespond: true,
        delayTicks: 1,
        tone: 'eager',
        tonePrompt: cfg.tones.eager,
        reason: 'companion_to_boss',
      };
    }
  }

  // Cops never respond via SMS
  if (receiverType === 'agent') {
    const agent = await Q.getAgent(receiverId);
    if (agent && cfg.never_respond_types.includes(agent.agent_type)) {
      return {
        shouldRespond: false,
        delayTicks: 0,
        tone: 'cold',
        tonePrompt: '',
        reason: 'never_respond_type',
      };
    }
  }

  // ── Get power levels ──
  const senderPower = await getEntityPower(senderId, senderType);
  const receiverPower = await getEntityPower(receiverId, receiverType);
  const gap = receiverPower - senderPower;
  const clampedGap = Math.max(-4, Math.min(4, gap));

  // ── Get relationship ──
  const rel = await getRelationshipInfo(senderId, senderType, receiverId, receiverType);

  // ── Calculate response chance ──
  let chance = cfg.base_chance_by_gap[String(clampedGap)] ?? 0.50;
  chance += cfg.relationship_modifier[rel.status] ?? 0;
  chance += rel.trust / cfg.trust_divisor;

  // Business interest override
  const biz = await hasBusinessInterest(senderId, senderType, receiverId, receiverType);
  if (biz) chance += cfg.business_interest_bonus;

  // Clamp to [0, 1]
  chance = Math.max(0, Math.min(1, chance));

  const shouldRespond = Math.random() < chance;

  // ── Calculate delay ──
  let delayTicks = cfg.delay_by_gap[String(clampedGap)] ?? 4;
  const delayMult = cfg.delay_relationship_mult[rel.status] ?? 1.0;
  delayTicks = Math.round(delayTicks * delayMult);
  delayTicks = Math.max(cfg.min_delay_ticks, Math.min(cfg.max_delay_ticks, delayTicks));

  // ── Calculate tone ──
  const tone = calculateTone(clampedGap, rel.trust, rel.status);
  const tonePrompt = cfg.tones[tone] ?? cfg.tones.neutral;

  return {
    shouldRespond,
    delayTicks,
    tone,
    tonePrompt,
    reason: shouldRespond
      ? `chance=${chance.toFixed(2)} gap=${gap} status=${rel.status} trust=${rel.trust}`
      : `no_response: chance=${chance.toFixed(2)} gap=${gap} status=${rel.status} trust=${rel.trust}`,
  };
}

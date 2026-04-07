/**
 * Information Propagation Engine — The Ear, Reimagined.
 *
 * The old Ear: random dice rolls per tick → generic template intel.
 * The new Ear: real game events generate information objects that flow
 * through the connection graph with degradation.
 *
 * How it works:
 * 1. Game events (arrests, deals, territory shifts, raids) create InfoObjects
 * 2. InfoObjects start at the source (firsthand knowledge)
 * 3. Each tick, info propagates outward through connections
 * 4. Quality degrades per hop: firsthand → secondhand → hearsay → rumor
 * 5. Propagation speed depends on: connection trust, agent type, city proximity
 * 6. Some agents are "pipes" (snitches, crew scouts) — info flows faster through them
 * 7. False information can be injected by snitches feeding bad intel
 *
 * The old discovery system (intel.ts) still runs for generic market intel.
 * This system adds EVENT-DRIVEN intel on top — the interesting stuff.
 *
 * Players experience this as The Ear: a feed of street intel that gets
 * richer and more accurate as their connection network grows.
 */

import { randomUUID } from 'crypto';
import * as Q from '../db/queries.js';
import { formatCity } from '../utils/format.js';
import { getConnectionsByEntity } from '../db/connection-queries.js';
import type { Connection, IntelCategory, Agent } from '../db/models.js';

// ════════════════════════════════════════════════════════════
// INFORMATION QUALITY / FIDELITY
// ════════════════════════════════════════════════════════════

/**
 * How many hops from the source.
 * firsthand: You were there / directly involved → 95-100% accuracy
 * secondhand: Your direct connection told you → 75-90% accuracy
 * hearsay: Friend of a friend → 50-70% accuracy
 * rumor: Street talk, unverified → 25-45% accuracy
 */
export type InfoFidelity = 'firsthand' | 'secondhand' | 'hearsay' | 'rumor';

const FIDELITY_ORDER: InfoFidelity[] = ['firsthand', 'secondhand', 'hearsay', 'rumor'];

const FIDELITY_ACCURACY: Record<InfoFidelity, { min: number; max: number }> = {
  firsthand:  { min: 0.90, max: 1.00 },
  secondhand: { min: 0.70, max: 0.90 },
  hearsay:    { min: 0.45, max: 0.70 },
  rumor:      { min: 0.20, max: 0.45 },
};

/** Max hops info can travel before dying */
const MAX_HOPS = 4;

/** How fast info propagates through different agent types */
const AGENT_PIPE_SPEED: Partial<Record<string, number>> = {
  snitch: 3.0,         // Snitches are high-bandwidth pipes
  crew_member: 2.0,    // Crew relays fast to their boss
  companion: 2.5,      // Companions report everything
  cop: 1.5,            // Cops share through departments
  crime_boss: 1.0,     // Crime bosses spread turf info
  supplier: 0.8,       // Suppliers are cautious
  girlfriend: 1.8,     // Girlfriends talk
  family: 1.2,         // Family hears things
  lawyer: 0.5,         // Lawyers are tight-lipped
  hitman: 0.3,         // Hitmen don't talk
};

// ════════════════════════════════════════════════════════════
// INFORMATION OBJECT
// ════════════════════════════════════════════════════════════

export interface InfoObject {
  id: string;
  /** What category of intel this maps to */
  category: IntelCategory;
  /** Specific intel subtype (arrest_made, deal_completed, territory_shift, etc.) */
  subtype: string;
  /** City where the event happened */
  originCity: string;
  /** Who/what this info is about (player or agent ID) */
  subjectId: string | null;
  /** The actual information content */
  content: string;
  /** Title for The Ear display */
  title: string;
  /** Gameplay modifier if applicable */
  modifierValue: number | null;
  /** Is this information actually true? (false intel from snitches) */
  isTruthful: boolean;
  /** When this info was created */
  createdAt: number;
  /** TTL in milliseconds (info expires) */
  ttlMs: number;
}

/** Tracks who has received an InfoObject and at what fidelity */
interface InfoRecipient {
  entityId: string;
  entityType: 'player' | 'agent';
  fidelity: InfoFidelity;
  hopCount: number;
  receivedAt: number;
  /** The connection through which they received it */
  sourceConnectionId: string | null;
  /** Has this been surfaced to The Ear display? */
  surfaced: boolean;
}

/** In-memory propagation state for an InfoObject */
interface PropagationState {
  info: InfoObject;
  recipients: Map<string, InfoRecipient>; // entityId → recipient
  /** How many ticks this info has been propagating */
  ticksAlive: number;
  /** Is this info still propagating? */
  active: boolean;
}

// ════════════════════════════════════════════════════════════
// IN-MEMORY PROPAGATION POOL
// ════════════════════════════════════════════════════════════

const propagationPool: Map<string, PropagationState> = new Map();

/** Stats for monitoring */
let propStats = {
  totalInfoCreated: 0,
  totalPropagated: 0,
  totalSurfaced: 0,
  totalExpired: 0,
  activeInfoObjects: 0,
};

export function getPropagationStats() {
  return { ...propStats, activeInfoObjects: propagationPool.size };
}

// ════════════════════════════════════════════════════════════
// CREATE INFORMATION (called when game events happen)
// ════════════════════════════════════════════════════════════

/**
 * Create a new InfoObject from a game event.
 * The source entity gets firsthand knowledge immediately.
 * Info then propagates outward through connections each tick.
 */
export function createInfoFromEvent(
  category: IntelCategory,
  subtype: string,
  originCity: string,
  title: string,
  content: string,
  sourceEntityId: string,
  sourceEntityType: 'player' | 'agent',
  opts?: {
    subjectId?: string;
    modifierValue?: number;
    isTruthful?: boolean;
    ttlMs?: number;
  },
): string {
  const id = randomUUID();
  const info: InfoObject = {
    id,
    category,
    subtype,
    originCity,
    subjectId: opts?.subjectId ?? null,
    content,
    title,
    modifierValue: opts?.modifierValue ?? null,
    isTruthful: opts?.isTruthful ?? true,
    createdAt: Date.now(),
    ttlMs: opts?.ttlMs ?? 30 * 60 * 1000, // 30 minutes default
  };

  const state: PropagationState = {
    info,
    recipients: new Map(),
    ticksAlive: 0,
    active: true,
  };

  // Source gets firsthand knowledge immediately
  state.recipients.set(sourceEntityId, {
    entityId: sourceEntityId,
    entityType: sourceEntityType,
    fidelity: 'firsthand',
    hopCount: 0,
    receivedAt: Date.now(),
    sourceConnectionId: null,
    surfaced: false,
  });

  propagationPool.set(id, state);
  propStats.totalInfoCreated++;

  return id;
}

// ════════════════════════════════════════════════════════════
// PROPAGATION TICK (called from intel-tick.ts)
// ════════════════════════════════════════════════════════════

/**
 * Process one tick of information propagation.
 * For each active InfoObject, spread to connected entities.
 */
export async function processInfoPropagation(): Promise<number> {
  const now = Date.now();
  let totalNewRecipients = 0;

  for (const [infoId, state] of propagationPool) {
    // Expire old info
    if (now - state.info.createdAt > state.info.ttlMs) {
      state.active = false;
      propStats.totalExpired++;
      propagationPool.delete(infoId);
      continue;
    }

    if (!state.active) continue;
    state.ticksAlive++;

    // Get current frontier — entities who received info last tick
    // and haven't propagated yet
    const frontier: InfoRecipient[] = [];
    for (const recipient of state.recipients.values()) {
      if (recipient.hopCount < MAX_HOPS) {
        frontier.push(recipient);
      }
    }

    if (frontier.length === 0) {
      // No more propagation possible
      state.active = false;
      continue;
    }

    // For each frontier entity, propagate to their connections
    // Limit to prevent explosion: max 10 frontier entities per tick
    const frontierBatch = frontier.slice(0, 10);

    for (const source of frontierBatch) {
      const newRecipients = await propagateFromEntity(state, source);
      totalNewRecipients += newRecipients;
    }
  }

  propStats.totalPropagated += totalNewRecipients;
  return totalNewRecipients;
}

/**
 * Propagate info from one entity to their connections.
 */
async function propagateFromEntity(
  state: PropagationState,
  source: InfoRecipient,
): Promise<number> {
  // Get connections for this entity
  const connections = await getConnectionsByEntity(
    source.entityId,
    source.entityType,
    { status: 'active' },
  );

  if (connections.length === 0) return 0;

  let newCount = 0;
  const nextHop = source.hopCount + 1;
  const nextFidelity = degradeFidelity(source.fidelity);
  if (!nextFidelity) return 0; // Beyond rumor, info dies

  for (const conn of connections) {
    // Determine the other end of the connection
    const otherId = conn.entity_a_id === source.entityId
      ? conn.entity_b_id
      : conn.entity_a_id;
    const otherType = conn.entity_a_id === source.entityId
      ? conn.entity_b_type
      : conn.entity_a_type;

    // Skip if already received
    if (state.recipients.has(otherId)) continue;

    // Propagation chance based on trust, agent type, and proximity
    const chance = calculatePropagationChance(conn, source, state.info, otherType, otherId);
    if (Math.random() > chance) continue;

    // Info reaches this entity
    state.recipients.set(otherId, {
      entityId: otherId,
      entityType: otherType as 'player' | 'agent',
      fidelity: nextFidelity,
      hopCount: nextHop,
      receivedAt: Date.now(),
      sourceConnectionId: conn.id,
      surfaced: false,
    });

    newCount++;
  }

  return newCount;
}

/**
 * Calculate probability of info flowing through a connection.
 * Factors: trust score, agent pipe speed, same city, connection type.
 */
function calculatePropagationChance(
  conn: Connection,
  source: InfoRecipient,
  info: InfoObject,
  recipientType: string,
  recipientId: string,
): number {
  let chance = 0.15; // Base 15% per tick

  // Trust score (0-100) → 0-30% bonus
  chance += (conn.trust_score / 100) * 0.30;

  // Agent pipe speed multiplier
  // Look up the source entity's pipe speed (agents who are "talkers" propagate faster)
  const pipeSpeed = AGENT_PIPE_SPEED[conn.connection_type] ?? 1.0;
  chance *= pipeSpeed;

  // Same city bonus — info flows faster locally
  if (conn.city === info.originCity) {
    chance *= 1.5;
  }

  // High interaction count = stronger relationship = faster flow
  if (conn.total_interactions > 10) chance *= 1.2;
  if (conn.total_interactions > 50) chance *= 1.3;

  // Cop activity intel flows faster through snitch/cop connections
  if (info.category === 'cop_activity' && (conn.connection_type === 'snitch' || conn.connection_type === 'cop')) {
    chance *= 2.0;
  }

  // Drug market intel flows faster through supplier/buyer connections
  if (info.category === 'drug_market' && (conn.connection_type === 'supplier' || conn.connection_type === 'buyer')) {
    chance *= 1.8;
  }

  // People movement flows through crew and companion connections
  if (info.category === 'people_movement' && (conn.connection_type === 'crew' || conn.connection_type === 'companion')) {
    chance *= 1.5;
  }

  return Math.min(chance, 0.80); // Cap at 80%
}

/**
 * Degrade fidelity by one step. Returns null if beyond rumor (info dies).
 */
function degradeFidelity(current: InfoFidelity): InfoFidelity | null {
  const idx = FIDELITY_ORDER.indexOf(current);
  if (idx >= FIDELITY_ORDER.length - 1) return null; // rumor can't degrade further
  return FIDELITY_ORDER[idx + 1];
}

// ════════════════════════════════════════════════════════════
// SURFACE TO PLAYERS (The Ear Feed)
// ════════════════════════════════════════════════════════════

/**
 * Surface propagated information as street_intel for players.
 * Called each tick. Finds player recipients who haven't been surfaced yet
 * and creates street_intel entries.
 */
export async function surfaceInfoToPlayers(): Promise<number> {
  let surfaced = 0;

  for (const [, state] of propagationPool) {
    for (const [entityId, recipient] of state.recipients) {
      if (recipient.surfaced) continue;
      if (recipient.entityType !== 'player') continue;

      // Check limits
      const [totalActive, cityActive] = await Promise.all([
        Q.getActiveIntelCount(entityId),
        Q.getActiveIntelCount(entityId, state.info.originCity),
      ]);

      if (totalActive >= 30 || cityActive >= 15) {
        // Raised from 12/6 — ear-tick creates intel via multiple uncapped paths,
        // so propagation-sourced intel needs headroom to surface alongside direct intel
        continue;
      }

      // Calculate accuracy based on fidelity + truthfulness
      const fidelityRange = FIDELITY_ACCURACY[recipient.fidelity];
      let accuracy = fidelityRange.min + Math.random() * (fidelityRange.max - fidelityRange.min);
      if (!state.info.isTruthful) {
        // False info still looks accurate to the player (they don't know it's false)
        // But the actual effect may be misleading
        accuracy = Math.min(accuracy, 0.60);
      }

      // Build title with fidelity indicator
      const fidelityPrefix = getFidelityPrefix(recipient.fidelity);
      const title = `${fidelityPrefix}${state.info.title}`;

      // Build detail with source attribution
      const detail = buildIntelDetail(state.info, recipient);

      // Modifier degrades with fidelity
      let modifier = state.info.modifierValue;
      if (modifier !== null) {
        const fidelityMultiplier = { firsthand: 1.0, secondhand: 0.8, hearsay: 0.5, rumor: 0.3 };
        modifier *= fidelityMultiplier[recipient.fidelity];
      }

      // Create street_intel entry
      const ttlRemaining = state.info.ttlMs - (Date.now() - state.info.createdAt);
      const expiresAt = new Date(Date.now() + Math.max(ttlRemaining, 60_000)); // min 1 minute

      try {
        await Q.createIntel({
          player_id: entityId,
          intel_category: state.info.category,
          intel_type: state.info.subtype,
          city: state.info.originCity,
          title,
          detail,
          data: JSON.stringify({
            fidelity: recipient.fidelity,
            hops: recipient.hopCount,
            truthful: state.info.isTruthful,
            info_id: state.info.id,
            subject_id: state.info.subjectId,
          }),
          source_ring: 'network', // New source type: from connection network
          accuracy,
          modifier_value: modifier,
          expires_at: expiresAt,
        });

        recipient.surfaced = true;
        surfaced++;
      } catch (err: any) {
        // UNIQUE constraint may fire if same player+city+category exists
        recipient.surfaced = true; // Don't retry
      }
    }
  }

  propStats.totalSurfaced += surfaced;
  return surfaced;
}

function getFidelityPrefix(fidelity: InfoFidelity): string {
  switch (fidelity) {
    case 'firsthand': return '';
    case 'secondhand': return '[From a contact] ';
    case 'hearsay': return '[Word on the street] ';
    case 'rumor': return '[Rumor] ';
  }
}

function buildIntelDetail(info: InfoObject, recipient: InfoRecipient): string {
  const base = info.content;

  switch (recipient.fidelity) {
    case 'firsthand':
      return base;
    case 'secondhand':
      return `Someone you trust told you: ${base}`;
    case 'hearsay':
      // Hearsay may be slightly garbled
      return `Word going around: ${base} (unverified)`;
    case 'rumor':
      // Rumors are vague
      return `Street rumor: ${vagueify(base)}`;
  }
}

/**
 * Make content vague for rumor-grade intel.
 * Removes specific numbers, names, etc.
 */
function vagueify(content: string): string {
  return content
    .replace(/\$[\d,]+/g, 'a lot of cash')
    .replace(/\d+%/g, 'a significant amount')
    .replace(/\d+ (units?|kilos?|grams?|ounces?)/gi, 'some quantity')
    .replace(/\b(arrested|busted|raided)\b/gi, 'got in trouble');
}

// ════════════════════════════════════════════════════════════
// EVENT → INFO GENERATORS
// ════════════════════════════════════════════════════════════

/**
 * Called from event processor / cascade handlers to create info objects
 * from game events. This is the bridge between the event system and
 * the information propagation network.
 */

export function infoFromArrest(
  copId: string, targetId: string, city: string, targetName?: string,
): string {
  return createInfoFromEvent(
    'cop_activity', 'arrest_made', city,
    `Arrest in ${formatCity(city)}`,
    `${targetName ?? 'Someone'} got picked up by the cops in ${formatCity(city)}. Heat is real.`,
    copId, 'agent',
    { subjectId: targetId, ttlMs: 60 * 60 * 1000 }, // 1 hour
  );
}

export function infoFromRaid(
  copId: string, spotId: string, city: string,
): string {
  return createInfoFromEvent(
    'cop_activity', 'raid_executed', city,
    `Raid in ${formatCity(city)}`,
    `Cops hit a spot in ${formatCity(city)}. Everyone scatter.`,
    copId, 'agent',
    { subjectId: spotId, ttlMs: 45 * 60 * 1000 },
  );
}

export function infoFromDeal(
  dealerId: string, dealerType: 'player' | 'agent', city: string,
  drugType: string, quantity: number,
): string {
  return createInfoFromEvent(
    'drug_market', 'deal_activity', city,
    `${drugType} moving in ${formatCity(city)}`,
    `${drugType} is moving in ${formatCity(city)}. Quantities being traded.`,
    dealerId, dealerType,
    { ttlMs: 20 * 60 * 1000, modifierValue: quantity > 50 ? -0.05 : undefined },
  );
}

export function infoFromTerritoryShift(
  agentId: string, city: string, action: string,
): string {
  return createInfoFromEvent(
    'people_movement', 'territory_shift', city,
    `Territory shifting in ${formatCity(city)}`,
    `Power dynamics changing in ${formatCity(city)}. Someone ${action}.`,
    agentId, 'agent',
    { ttlMs: 45 * 60 * 1000 },
  );
}

export function infoFromPriceChange(
  sourceId: string, sourceType: 'player' | 'agent', city: string,
  drugType: string, direction: 'up' | 'down', magnitude: number,
): string {
  const dirLabel = direction === 'up' ? 'rising' : 'dropping';
  const modifier = direction === 'up' ? magnitude / 100 : -(magnitude / 100);
  return createInfoFromEvent(
    'drug_market', direction === 'up' ? 'hot_sell' : 'cheap_buy', city,
    `${drugType} prices ${dirLabel} in ${formatCity(city)}`,
    `${drugType} prices are ${dirLabel} in ${formatCity(city)}. ${direction === 'up' ? 'Demand outpacing supply.' : 'Market is flooded.'}`,
    sourceId, sourceType,
    { modifierValue: modifier, ttlMs: 40 * 60 * 1000 },
  );
}

export function infoFromSnitchActivity(
  snitchId: string, city: string, targetId?: string,
): string {
  return createInfoFromEvent(
    'people_movement', 'snitch_rumor', city,
    `Someone talking in ${formatCity(city)}`,
    `Word is someone in ${formatCity(city)} is feeding info to the cops. Watch your back.`,
    snitchId, 'agent',
    { subjectId: targetId, ttlMs: 60 * 60 * 1000 },
  );
}

export function infoFromPowerVacuum(
  sourceId: string, city: string, reason: string,
): string {
  return createInfoFromEvent(
    'event_intel', 'power_vacuum', city,
    `Power vacuum in ${formatCity(city)}`,
    `${reason} in ${formatCity(city)}. Territory up for grabs.`,
    sourceId, 'agent',
    { ttlMs: 90 * 60 * 1000 },
  );
}

export function infoFromRaveEvent(
  sourceId: string, sourceType: 'player' | 'agent', city: string,
): string {
  return createInfoFromEvent(
    'event_intel', 'rave_upcoming', city,
    `Rave event in ${formatCity(city)}`,
    `Big party being organized in ${formatCity(city)}. Party drug demand will spike.`,
    sourceId, sourceType,
    { modifierValue: 0.30, ttlMs: 120 * 60 * 1000 },
  );
}

export function infoFromBetrayalPlanned(
  agentId: string, city: string,
): string {
  return createInfoFromEvent(
    'people_movement', 'alliance_shift', city,
    `Loyalties shifting in ${formatCity(city)}`,
    `Someone in ${formatCity(city)} is planning to flip. Alliances are breaking.`,
    agentId, 'agent',
    { ttlMs: 30 * 60 * 1000 },
  );
}

export function infoFromFalseIntel(
  snitchId: string, city: string, falseContent: string, falseTitle: string,
  category: IntelCategory,
): string {
  return createInfoFromEvent(
    category, 'false_intel', city,
    falseTitle,
    falseContent,
    snitchId, 'agent',
    { isTruthful: false, ttlMs: 45 * 60 * 1000 },
  );
}

export function infoFromProximity(
  observerId: string, observerType: 'player' | 'agent',
  city: string, category: IntelCategory, subtype: string,
  title: string, content: string,
  opts?: { subjectId?: string; modifierValue?: number; ttlMs?: number },
): string {
  return createInfoFromEvent(
    category, subtype, city, title, content,
    observerId, observerType,
    { ...opts, ttlMs: opts?.ttlMs ?? 30 * 60 * 1000 },
  );
}

// ════════════════════════════════════════════════════════════
// UTILITY
// ════════════════════════════════════════════════════════════


/**
 * Get all info that has reached a specific entity (for proprioception/debugging).
 */
export function getInfoReceivedBy(entityId: string): Array<{
  info: InfoObject;
  fidelity: InfoFidelity;
  hopCount: number;
}> {
  const results: Array<{ info: InfoObject; fidelity: InfoFidelity; hopCount: number }> = [];

  for (const [, state] of propagationPool) {
    const recipient = state.recipients.get(entityId);
    if (recipient) {
      results.push({
        info: state.info,
        fidelity: recipient.fidelity,
        hopCount: recipient.hopCount,
      });
    }
  }

  return results;
}

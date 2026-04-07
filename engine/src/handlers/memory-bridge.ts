/**
 * Memory Bridge — connects game events to ai-character-engine's memory system.
 *
 * When events fire in the game world (arrests, deals, betrayals, etc.),
 * this module records them as episodic memories on the relevant agents
 * so they can remember what happened and act on it later.
 *
 * Traumatic events (arrests, betrayals, near-death) become permanent
 * memories that never decay. Routine events (transactions, small talk)
 * fade over time based on importance scoring from MEMORY_IMPORTANCE.
 */

import type { Engine, GameEvent } from '../engine-shim/index.js';
import { MEMORY_IMPORTANCE } from '../config/game.js';
import { createMemory } from '../services/memory-service.js';
import type { EntityType } from '../services/memory-service.js';
import * as Q from '../db/queries.js';

let engineRef: Engine | null = null;

// Cache of known player IDs to avoid repeated DB lookups
const knownPlayerIds = new Set<string>();
const knownAgentIds = new Set<string>();

async function resolveEntityType(id: string): Promise<EntityType> {
  if (knownPlayerIds.has(id)) return 'player';
  if (knownAgentIds.has(id)) return 'agent';
  // Check if it's a player
  const player = await Q.getPlayer(id);
  if (player) { knownPlayerIds.add(id); return 'player'; }
  knownAgentIds.add(id);
  return 'agent';
}

export function setEngine(engine: Engine): void {
  engineRef = engine;
}

export function getEngine(): Engine | null {
  return engineRef;
}

/**
 * Record a game event as an episodic memory on a character.
 * Uses the engine's memory system so memories are retrievable
 * during proprioception and decision-making.
 */
export async function recordGameMemory(
  characterId: string,
  playerId: string,
  eventType: string,
  content: string,
  tags: string[],
): Promise<void> {
  const importance = MEMORY_IMPORTANCE[eventType] ?? 2;

  // Write to MySQL with embedding (universal memory system)
  try {
    const entityType = await resolveEntityType(characterId);
    console.log(`[memory] BRIDGE_RECORD: char=${characterId} type=${entityType} event=${eventType} importance=${importance} target=${playerId} tags=[${tags.join(',')}]`);
    await createMemory({
      entityId: characterId,
      entityType,
      targetId: playerId !== 'system' ? playerId : null,
      eventType,
      content,
      emotionalWeight: inferEmotionalWeight(eventType, tags),
      importance,
      isTraumatic: false,
    });
  } catch (err: any) {
    console.warn(`[memory] BRIDGE_RECORD_FAILED: char=${characterId} event=${eventType} err=${err.message}`);
  }

  // Also write to engine's SQLite memory (existing behavior)
  if (!engineRef) return;

  const event: GameEvent = {
    type: eventType,
    source: characterId,
    target: playerId,
    data: { content },
    importance,
    timestamp: Date.now(),
  };

  try {
    engineRef.memory.recordEvent(
      characterId,
      playerId,
      event,
      content,
      summarize(content),
      tags,
    );
  } catch (err: any) {
    console.warn(`[memory] BRIDGE_ENGINE_FAILED: char=${characterId} event=${eventType} err=${err.message}`);
  }
}

/**
 * Record a traumatic event — permanent memory that never decays.
 * Used for arrests, betrayals, near-death experiences, crew flipping.
 */
export async function recordTrauma(
  characterId: string,
  playerId: string,
  content: string,
  tags: string[],
): Promise<void> {
  const importance = 9;

  // Write to MySQL with embedding (permanent memory)
  try {
    const entityType = await resolveEntityType(characterId);
    console.log(`[memory] BRIDGE_TRAUMA: char=${characterId} type=${entityType} importance=${importance} target=${playerId} tags=[${tags.join(',')}]`);
    await createMemory({
      entityId: characterId,
      entityType,
      targetId: playerId !== 'system' ? playerId : null,
      eventType: tags[0] ?? 'trauma',
      content,
      emotionalWeight: inferEmotionalWeight('trauma', tags),
      importance,
      isTraumatic: true,
    });
  } catch (err: any) {
    console.warn(`[memory] BRIDGE_TRAUMA_FAILED: char=${characterId} err=${err.message}`);
  }

  // Also write to engine's SQLite memory
  if (!engineRef) return;

  try {
    engineRef.memory.recordTrauma(
      characterId,
      playerId,
      content,
      summarize(content),
      tags,
    );
  } catch (err: any) {
    console.warn(`[memory] BRIDGE_ENGINE_TRAUMA_FAILED: char=${characterId} err=${err.message}`);
  }
}

/**
 * Process a dispatched game event and create memories for involved agents.
 * Called from the event processor after an event is handled.
 */
export async function recordEventMemories(
  eventType: string,
  payload: Record<string, any>,
): Promise<void> {
  if (!engineRef) return;

  const importance = MEMORY_IMPORTANCE[eventType] ?? 1;
  const isTraumatic = importance >= 9;

  switch (eventType) {
    case 'connection.cutoff': {
      const { supplier_id, player_id, drug_type, reason } = payload;
      if (supplier_id && player_id) {
        const content = `I cut off my connection to a dealer because their ${reason === 'heat_too_high' ? 'heat was too high' : reason}. Drug: ${drug_type}.`;
        const tags = ['connection', 'cutoff', 'trust_broken', drug_type];
        if (isTraumatic) await recordTrauma(supplier_id, player_id, content, tags);
        else await recordGameMemory(supplier_id, player_id, eventType, content, tags);
      }
      break;
    }

    case 'connection.introduction': {
      const { introducer_id, introduced_id, player_id, connection_type } = payload;
      if (introducer_id && player_id) {
        await recordGameMemory(introducer_id, player_id, eventType,
          `I introduced someone to a new ${connection_type ?? 'contact'}. My reputation is on the line.`,
          ['introduction', 'trust', 'vouch']);
      }
      if (introduced_id && player_id) {
        await recordGameMemory(introduced_id, player_id, eventType,
          `I was introduced to a new contact through a vouched introduction.`,
          ['introduction', 'trust', 'new_contact']);
      }
      break;
    }

    case 'connection.bypassed': {
      const { bypassed_id, player_id, original_introducer_id } = payload;
      if (bypassed_id && player_id) {
        await recordTrauma(bypassed_id, player_id,
          'Someone I vouched for went around me and dealt directly. My trust was violated.',
          ['trauma', 'betrayal', 'bypass']);
      }
      if (original_introducer_id && player_id) {
        await recordTrauma(original_introducer_id, player_id,
          'My introduction was bypassed. The person I vouched for went direct. This disrespects me.',
          ['trauma', 'betrayal', 'bypass', 'vouch_broken']);
      }
      break;
    }

    case 'connection.formed': {
      const { entity_a_id, entity_b_id, connection_type, formation_type } = payload;
      if (entity_a_id && entity_b_id) {
        await recordGameMemory(entity_a_id, entity_b_id, eventType,
          `A new ${connection_type ?? 'connection'} was formed (${formation_type ?? 'direct'}).`,
          ['connection', 'formed', connection_type ?? 'unknown']);
      }
      break;
    }

    case 'hit.resolved': {
      const { hitman_id, target_id, orderer_id, success } = payload;
      if (hitman_id) {
        const content = success ? 'I completed a contract. Target eliminated.' : 'Contract failed. Target survived.';
        const tags = ['hit', success ? 'success' : 'failure'];
        await recordTrauma(hitman_id, orderer_id ?? 'system', content, tags);
      }
      break;
    }

    case 'crew.flip':
    case 'crew_flipped': {
      const { crew_id, player_id } = payload;
      if (crew_id && player_id) {
        await recordTrauma(crew_id, player_id,
          'I flipped on my boss. I betrayed their trust.',
          ['trauma', 'crew', 'betrayal', 'flip']);
      }
      break;
    }

    case 'arrest.executed': {
      const { cop_id, target_id, player_id } = payload;
      const pid = target_id ?? player_id;
      if (cop_id && pid) {
        await recordTrauma(cop_id, pid,
          'I arrested a dealer. Case closed successfully.',
          ['trauma', 'arrest', 'success', 'legal', 'law_enforcement']);
      }
      break;
    }

    case 'rival.territorial': {
      const { agent_id, target_id, action } = payload;
      if (agent_id && target_id) {
        await recordGameMemory(agent_id, target_id, eventType,
          `I ${action ?? 'intimidated'} a competitor on my turf.`,
          ['territory', 'rivalry', action ?? 'intimidate']);
      }
      break;
    }

    case 'agent.action.case_built': {
      const { cop_id, target_id, case_strength } = payload;
      if (cop_id && target_id) {
        await recordGameMemory(cop_id, target_id, eventType,
          `My case is getting stronger. Evidence at ${case_strength}/100.`,
          ['case', 'investigation', 'progress']);
      }
      break;
    }

    case 'agent.action.info_sold': {
      const { snitch_id, cop_id, target_id, info_value } = payload;
      if (snitch_id) {
        await recordGameMemory(snitch_id, target_id ?? 'system', eventType,
          `I sold information to a cop. Got paid for the tip.`,
          ['snitch', 'info_sold']);
      }
      break;
    }

    case 'snitch.flip': {
      const { snitch_id, target_player_id } = payload;
      if (snitch_id) {
        await recordTrauma(snitch_id, target_player_id ?? 'system',
          'My cover was blown. They know I am an informant.',
          ['trauma', 'snitch', 'betrayal', 'cover_blown']);
      }
      break;
    }

    case 'snitched_on': {
      const { snitch_id, target_id, player_id } = payload;
      const victim = target_id ?? player_id;
      if (snitch_id && victim) {
        await recordTrauma(snitch_id, victim,
          'I snitched on someone. Gave information to the cops about their operations.',
          ['trauma', 'snitch', 'betrayal', 'informant']);
      }
      break;
    }

    case 'cascade.crew_panic': {
      const { player_id } = payload;
      if (player_id) {
        await recordGameMemory('system', player_id, eventType,
          'The boss got arrested. Crew is panicking.',
          ['crew', 'panic', 'arrest']);
      }
      break;
    }

    case 'agent.action.message': {
      // Dialogue memories are handled in message-responder directly
      break;
    }

    default: {
      // For any other event with an agent involved, record a generic memory
      const agentId = payload.agent_id ?? payload.cop_id ?? payload.hitman_id ?? payload.snitch_id;
      const playerId = payload.player_id ?? payload.target_id ?? payload.target_player_id;
      if (agentId && playerId && importance >= 3) {
        await recordGameMemory(agentId, playerId, eventType,
          `Event occurred: ${eventType}`,
          [eventType]);
      }
      break;
    }
  }
}

/**
 * Create a short summary from memory content (first sentence or truncated).
 */
function summarize(content: string): string {
  const firstSentence = content.split(/[.!?]/)[0];
  if (firstSentence.length <= 80) return firstSentence;
  return firstSentence.slice(0, 77) + '...';
}

/**
 * Infer emotional weight from event type and tags.
 */
function inferEmotionalWeight(
  eventType: string,
  tags: string[],
): 'positive' | 'negative' | 'neutral' {
  const negativeSignals = ['trauma', 'betrayal', 'arrest', 'cutoff', 'flip', 'bypass', 'panic', 'death', 'failure', 'cover_blown'];
  const positiveSignals = ['success', 'formed', 'introduction', 'vouch', 'progress'];

  const allSignals = [eventType, ...tags];
  for (const signal of allSignals) {
    if (negativeSignals.some(neg => signal.includes(neg))) return 'negative';
    if (positiveSignals.some(pos => signal.includes(pos))) return 'positive';
  }
  return 'neutral';
}

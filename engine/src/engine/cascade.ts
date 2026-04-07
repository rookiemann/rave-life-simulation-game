/**
 * Event Cascade Engine
 *
 * When events complete, they can trigger follow-up events that ripple
 * through the game world. Each cascade level applies energy decay (60%),
 * creating a natural falloff. Below 0.30 energy = rule-based only (no LLM).
 *
 * The cascade rules are data-driven: each source event type maps to
 * possible follow-up events with probability, energy inheritance, and
 * payload transformation.
 */

import * as Q from '../db/queries.js';
import { CASCADE, EVENT_ENERGY } from '../config/world.js';
import type { EventQueue } from '../db/models.js';

// ── Cascade Rule Types ──────────────────────────────────

interface CascadeEffect {
  eventType: string;
  chance: number;           // 0-1 probability of triggering
  priority: 'urgent' | 'high' | 'normal' | 'background';
  delayMs: number;          // delay before cascade fires (0 = immediate)
  targetType: 'same_player' | 'same_agent' | 'city_agents' | 'city_cops';
  payloadKeys?: string[];   // which source payload keys to carry forward
}

interface CascadeRule {
  sourceEvent: string;
  condition?: (payload: Record<string, any>, outcome: Record<string, any>) => boolean;
  effects: CascadeEffect[];
}

// ── Cascade Rules ───────────────────────────────────────

const CASCADE_RULES: CascadeRule[] = [
  // ─── Arrest cascades ────────────────────────────────
  {
    sourceEvent: 'arrest',
    effects: [
      {
        eventType: 'cascade.crew_panic',
        chance: 0.60,
        priority: 'high',
        delayMs: 0,
        targetType: 'same_player',
        payloadKeys: ['player_id', 'city'],
      },
      {
        eventType: 'cascade.connection_cooling',
        chance: 0.45,
        priority: 'normal',
        delayMs: 30000, // 30s delay — connections hear about it
        targetType: 'same_player',
        payloadKeys: ['player_id', 'city'],
      },
      {
        eventType: 'cascade.girlfriend_reaction',
        chance: 0.70,
        priority: 'normal',
        delayMs: 60000,
        targetType: 'same_player',
        payloadKeys: ['player_id'],
      },
    ],
  },

  // ─── Successful hit cascades ────────────────────────
  {
    sourceEvent: 'hit.resolved',
    condition: (payload) => payload.success === true,
    effects: [
      {
        eventType: 'cascade.territory_vacuum',
        chance: 0.80,
        priority: 'high',
        delayMs: 0,
        targetType: 'city_agents',
        payloadKeys: ['target_id', 'city'],
      },
      {
        eventType: 'cascade.heat_spike',
        chance: 0.90,
        priority: 'high',
        delayMs: 0,
        targetType: 'same_player',
        payloadKeys: ['orderer_id', 'city'],
      },
      {
        eventType: 'cascade.cop_interest',
        chance: 0.50,
        priority: 'normal',
        delayMs: 120000, // 2 min — investigation begins
        targetType: 'city_cops',
        payloadKeys: ['city', 'target_id'],
      },
    ],
  },

  // ─── Failed hit cascades ────────────────────────────
  {
    sourceEvent: 'hit.resolved',
    condition: (payload) => payload.success === false,
    effects: [
      {
        eventType: 'cascade.retaliation',
        chance: 0.60,
        priority: 'urgent',
        delayMs: 0,
        targetType: 'same_player',
        payloadKeys: ['target_id', 'orderer_id', 'city'],
      },
      {
        eventType: 'cascade.patron_exposed',
        chance: 0.60, // matches HIT.fail_exposure_chance
        priority: 'high',
        delayMs: 30000,
        targetType: 'same_player',
        payloadKeys: ['orderer_id', 'target_id', 'city'],
      },
    ],
  },

  // ─── Crew flip cascades ─────────────────────────────
  {
    sourceEvent: 'crew.flip',
    effects: [
      {
        eventType: 'cascade.intel_leak',
        chance: 0.75,
        priority: 'high',
        delayMs: 0,
        targetType: 'city_cops',
        payloadKeys: ['player_id', 'agent_id', 'city'],
      },
      {
        eventType: 'cascade.crew_morale_drop',
        chance: 0.50,
        priority: 'normal',
        delayMs: 60000,
        targetType: 'same_player',
        payloadKeys: ['player_id'],
      },
    ],
  },

  // ─── Big asset purchase cascades ────────────────────
  {
    sourceEvent: 'asset.purchase',
    condition: (payload) => (payload.price ?? 0) >= 50000,
    effects: [
      {
        eventType: 'cascade.cop_interest',
        chance: 0.40,
        priority: 'normal',
        delayMs: 300000, // 5 min — cops notice the flashy purchase
        targetType: 'city_cops',
        payloadKeys: ['player_id', 'city', 'assetName', 'price', 'paidWith'],
      },
      {
        eventType: 'cascade.rival_jealousy',
        chance: 0.30,
        priority: 'background',
        delayMs: 120000,
        targetType: 'city_agents',
        payloadKeys: ['player_id', 'city', 'assetName'],
      },
    ],
  },

  // ─── Dirty cash big purchase = extra cop heat ───────
  {
    sourceEvent: 'asset.purchase',
    condition: (payload) => payload.paidWith === 'dirty' && (payload.price ?? 0) >= 25000,
    effects: [
      {
        eventType: 'cascade.cop_interest',
        chance: 0.60,
        priority: 'high',
        delayMs: 60000,
        targetType: 'city_cops',
        payloadKeys: ['player_id', 'city', 'price', 'paidWith'],
      },
    ],
  },

  // ─── Asset seizure cascades ─────────────────────────
  {
    sourceEvent: 'asset.seized',
    effects: [
      {
        eventType: 'cascade.crew_morale_drop',
        chance: 0.55,
        priority: 'normal',
        delayMs: 0,
        targetType: 'same_player',
        payloadKeys: ['player_id'],
      },
      {
        eventType: 'cascade.reputation_hit',
        chance: 0.40,
        priority: 'normal',
        delayMs: 60000,
        targetType: 'same_player',
        payloadKeys: ['player_id', 'city'],
      },
    ],
  },

  // ─── Connection cutoff cascades ─────────────────────
  {
    sourceEvent: 'connection.cutoff',
    effects: [
      {
        eventType: 'cascade.reputation_hit',
        chance: 0.35,
        priority: 'normal',
        delayMs: 30000,
        targetType: 'same_player',
        payloadKeys: ['player_id', 'city'],
      },
    ],
  },

  // ─── Snitch flip cascades ──────────────────────────
  {
    sourceEvent: 'snitch.flip',
    effects: [
      {
        eventType: 'cascade.intel_leak',
        chance: 0.80,
        priority: 'urgent',
        delayMs: 0,
        targetType: 'city_cops',
        payloadKeys: ['target_player_id', 'city'],
      },
      {
        eventType: 'cascade.cop_interest',
        chance: 0.70,
        priority: 'high',
        delayMs: 60000,
        targetType: 'city_cops',
        payloadKeys: ['target_player_id', 'city'],
      },
    ],
  },

  // ─── Lifestyle upgrade cascades ────────────────────
  {
    sourceEvent: 'lifestyle.upgrade',
    condition: (payload) => payload.newTier === 'penthouse' || payload.newTier === 'condo',
    effects: [
      {
        eventType: 'cascade.girlfriend_reaction',
        chance: 0.50,
        priority: 'background',
        delayMs: 120000,
        targetType: 'same_player',
        payloadKeys: ['player_id', 'newTier', 'city'],
      },
    ],
  },

  // ─── Prison release cascades ───────────────────────
  {
    sourceEvent: 'prison.release',
    effects: [
      {
        eventType: 'cascade.connection_cooling',
        chance: 0.40,
        priority: 'normal',
        delayMs: 0,
        targetType: 'same_player',
        payloadKeys: ['player_id'],
      },
    ],
  },

  // ─── Connection bypass cascades ──────────────────────
  {
    sourceEvent: 'connection.bypassed',
    effects: [
      {
        eventType: 'cascade.retaliation',
        chance: 0.40,
        priority: 'high',
        delayMs: 0,
        targetType: 'same_agent',
        payloadKeys: ['player_id', 'bypassed_agent_id', 'city'],
      },
      {
        eventType: 'cascade.cop_interest',
        chance: 0.20,
        priority: 'normal',
        delayMs: 60000,
        targetType: 'city_cops',
        payloadKeys: ['player_id', 'city'],
      },
    ],
  },

  // ─── Connection introduction cascades ────────────────
  {
    sourceEvent: 'connection.introduction',
    effects: [
      {
        eventType: 'cascade.reputation_hit',
        chance: 0.60,
        priority: 'background',
        delayMs: 30000,
        targetType: 'same_player',
        payloadKeys: ['player_id', 'city', 'connection_type'],
      },
    ],
  },
];

// ── Cascade Processing ──────────────────────────────────

/**
 * Get the cascade depth of an event by tracing source_event_id chain.
 */
async function getCascadeDepth(eventId: string | null, maxLookback: number = CASCADE.max_depth): Promise<number> {
  if (!eventId) return 0;
  let depth = 0;
  let currentId: string | null = eventId;

  while (currentId && depth < maxLookback) {
    const sourceId = await Q.getEventSourceChain(currentId);
    if (!sourceId) break;
    currentId = sourceId;
    depth++;
  }

  return depth;
}

/**
 * Process a single completed event and generate cascade effects.
 * Returns the number of cascade events spawned.
 */
async function processSingleCascade(event: EventQueue): Promise<number> {
  const payload = event.payload ? JSON.parse(event.payload) : {};
  const outcome = event.outcome ? JSON.parse(event.outcome) : {};

  // Check cascade depth — stop if too deep
  const depth = await getCascadeDepth(event.id);
  if (depth >= CASCADE.max_depth) return 0;

  // Calculate cascaded energy
  const sourceEnergy = event.energy ?? 1.0;
  const cascadedEnergy = sourceEnergy * CASCADE.energy_decay;
  if (cascadedEnergy < CASCADE.min_energy) return 0;

  // Find matching rules
  const matchingRules = CASCADE_RULES.filter(rule => {
    if (rule.sourceEvent !== event.event_type) return false;
    if (rule.condition && !rule.condition(payload, outcome)) return false;
    return true;
  });

  let spawned = 0;

  for (const rule of matchingRules) {
    for (const effect of rule.effects) {
      // Roll probability
      if (Math.random() > effect.chance) continue;

      // Build cascade payload from source
      const cascadePayload: Record<string, any> = {
        cascade_source_event: event.event_type,
        cascade_depth: depth + 1,
      };
      if (effect.payloadKeys) {
        for (const key of effect.payloadKeys) {
          if (payload[key] !== undefined) cascadePayload[key] = payload[key];
        }
      }

      // Determine target
      let targetPlayerId = event.target_player_id;
      let targetAgentId = event.target_agent_id;

      if (effect.targetType === 'same_player') {
        targetPlayerId = payload.player_id ?? event.target_player_id;
        targetAgentId = null;
      } else if (effect.targetType === 'same_agent') {
        targetAgentId = payload.agent_id ?? event.target_agent_id;
        targetPlayerId = null;
      } else if (effect.targetType === 'city_cops' || effect.targetType === 'city_agents') {
        // These target the city broadly — no specific target
        targetPlayerId = null;
        targetAgentId = null;
      }

      // Determine the event energy
      const effectEnergy = EVENT_ENERGY[effect.eventType] ?? cascadedEnergy;
      const finalEnergy = Math.min(effectEnergy, cascadedEnergy);

      // Calculate scheduled_at with delay
      const scheduledAt = effect.delayMs > 0
        ? new Date(Date.now() + effect.delayMs)
        : undefined;

      await Q.dispatchEvent(effect.eventType, cascadePayload, {
        trigger: 'reactive',
        priority: effect.priority,
        energy: finalEnergy,
        targetPlayerId: targetPlayerId ?? undefined,
        targetAgentId: targetAgentId ?? undefined,
        sourceEventId: event.id,
        scheduledAt,
      });

      spawned++;
    }
  }

  return spawned;
}

// ── Public API ──────────────────────────────────────────

/**
 * Process all recently completed events and generate cascade effects.
 * Called by the tick handler. Returns total cascades spawned.
 */
export async function processEventCascades(): Promise<number> {
  const completedEvents = await Q.getRecentlyCompletedEvents(50);

  let totalSpawned = 0;

  for (const event of completedEvents) {
    const spawned = await processSingleCascade(event);
    totalSpawned += spawned;

    // Mark as cascaded so we don't process it again
    const currentOutcome = event.outcome ? JSON.parse(event.outcome) : {};
    currentOutcome.cascaded = true;
    currentOutcome.cascades_spawned = spawned;
    await Q.completeEvent(event.id, currentOutcome);
  }

  return totalSpawned;
}

/**
 * Get all cascade rules (for testing and inspection).
 */
export function getCascadeRules(): CascadeRule[] {
  return CASCADE_RULES;
}

/**
 * Count cascade rules for a given event type.
 */
export function countCascadeRulesFor(eventType: string): number {
  return CASCADE_RULES.filter(r => r.sourceEvent === eventType).length;
}

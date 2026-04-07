/**
 * Lineage System — dynasty vs fresh spawn logic, legacy awareness, achievement tiers.
 *
 * Trigger rules:
 *   Kingpin death -> dynasty spawn (younger relative)
 *   Established death -> 50% dynasty / 50% fresh
 *   Mid-level or street death -> fresh spawn
 */

import { randomUUID } from 'crypto';
import * as Q from '../db/queries.js';
import type { AchievementTier, LineageRecord, LineageRelationship } from './types.js';
import { AI_DEALER_DEFAULTS } from '../config/agents.js';
import { spawnAIDealer } from './ai-dealer-spawner.js';
import type { SpawnOptions } from './ai-dealer-spawner.js';
import type { TraitConstraints } from './persona-engine.js';

// ════════════════════════════════════════════════════════════
// ACHIEVEMENT TIER EVALUATION
// ════════════════════════════════════════════════════════════

/**
 * Evaluate a player's achievement tier based on lifetime stats.
 */
export async function evaluateAchievementTier(playerId: string): Promise<AchievementTier> {
  const stats = await Q.getPlayerLifetimeStats(playerId);

  if (stats.totalRevenue >= 500_000 && stats.connectionCount >= 10 && stats.citiesActive >= 3) {
    return 'kingpin';
  }
  if (stats.totalRevenue >= 200_000 && stats.connectionCount >= 6) {
    return 'established';
  }
  if (stats.totalRevenue >= 50_000 && stats.connectionCount >= 3) {
    return 'mid_level';
  }
  return 'street';
}

// ════════════════════════════════════════════════════════════
// DYNASTY SPAWN
// ════════════════════════════════════════════════════════════

/** Possible dynasty relationships weighted by tier */
const DYNASTY_RELATIONSHIPS: Record<AchievementTier, LineageRelationship[]> = {
  kingpin: ['child', 'younger_sibling', 'protege'],
  established: ['cousin', 'younger_sibling', 'protege'],
  mid_level: ['cousin', 'protege'],
  street: ['fresh'], // shouldn't get here, but fallback
};

/**
 * Create a dynasty spawn — new persona inheriting from a predecessor.
 * Shares 2-3 traits, inherits city (80%), gets half connections, higher cash.
 */
export async function createDynastySpawn(
  predecessorPlayerId: string,
  slotIndex: number,
  sharedUsedNames?: Set<string>,
): Promise<{ playerId: string; lineageId: string } | null> {
  const predecessor = await Q.getPlayer(predecessorPlayerId);
  if (!predecessor) return null;

  const tier = await evaluateAchievementTier(predecessorPlayerId);
  const predecessorAiState = await Q.getPlayerAiState(predecessorPlayerId);
  const predecessorPersona = predecessorAiState?.persona;

  // Build trait constraints from predecessor
  const constraints: TraitConstraints = { pinned: {}, maxDeviation: 20 };
  if (predecessorPersona?.traits) {
    const traits = predecessorPersona.traits;
    // Inherit 2-3 dominant traits (most extreme values)
    const traitEntries = Object.entries(traits)
      .map(([k, v]) => ({ key: k, val: v as number }))
      .sort((a, b) => Math.abs(b.val - 50) - Math.abs(a.val - 50))
      .slice(0, 2 + (Math.random() < 0.5 ? 1 : 0));

    for (const e of traitEntries) {
      (constraints.pinned as any)[e.key] = e.val;
    }
  }

  // Pick relationship
  const relationships = DYNASTY_RELATIONSHIPS[tier];
  const relationship = relationships[Math.floor(Math.random() * relationships.length)];

  // Inherit city (80% chance)
  const inheritCity = Math.random() < AI_DEALER_DEFAULTS.cityInheritChance
    ? predecessor.city ?? undefined
    : undefined;

  // Generate legacy awareness prose
  const legacyAwareness = generateLegacyAwareness(
    predecessor.street_name ?? 'Unknown',
    tier,
    relationship,
    predecessor.city ?? 'unknown',
    predecessor.death_cause ?? 'unknown causes',
  );

  // Create dynasty ID (or continue existing one)
  const existingLineage = await Q.getLineageByPlayer(predecessorPlayerId);
  const dynastyId = existingLineage?.dynasty_id ?? randomUUID();
  const generation = (existingLineage?.generation ?? 0) + 1;

  // Spawn the new dealer
  const spawnOptions: SpawnOptions = {
    city: inheritCity,
    traitConstraints: constraints,
    lineageId: dynastyId,
    _sharedUsedNames: sharedUsedNames,
  };

  const result = await spawnAIDealer(slotIndex, spawnOptions);

  // Create lineage record
  const lineageId = await Q.createLineageRecord({
    dynasty_id: dynastyId,
    generation,
    player_id: result.playerId,
    predecessor_player_id: predecessorPlayerId,
    predecessor_name: predecessor.street_name,
    death_cause: predecessor.death_cause,
    relationship,
    inherited_city: inheritCity ?? null,
    inherited_connections: Math.floor((await Q.getConnections(predecessorPlayerId)).length / 2),
    legacy_awareness: legacyAwareness,
    achievement_tier: 'street', // starts fresh, will be re-evaluated
  });

  // Update the player's ai_state with legacy awareness
  const aiState = await Q.getPlayerAiState(result.playerId);
  if (aiState) {
    aiState.legacyAwareness = legacyAwareness;
    aiState.dynastyId = dynastyId;
    aiState.generation = generation;
    await Q.setPlayerAiState(result.playerId, aiState);
  }

  // Update player's lineage_id
  await Q.updatePlayer(result.playerId, { lineage_id: lineageId } as any);

  // Update slot with lineage
  await Q.updateAIDealerSlot(slotIndex, {
    lineage_id: dynastyId,
    achievement_tier: 'street',
  });

  return { playerId: result.playerId, lineageId };
}

// ════════════════════════════════════════════════════════════
// FRESH SPAWN
// ════════════════════════════════════════════════════════════

/**
 * Create a completely random fresh spawn — no dynasty ties.
 */
export async function createFreshSpawn(
  slotIndex: number,
  sharedUsedNames?: Set<string>,
): Promise<{ playerId: string; lineageId: string }> {
  const dynastyId = randomUUID();

  const result = await spawnAIDealer(slotIndex, sharedUsedNames ? { _sharedUsedNames: sharedUsedNames } : undefined);

  const lineageId = await Q.createLineageRecord({
    dynasty_id: dynastyId,
    generation: 1,
    player_id: result.playerId,
    relationship: 'fresh',
    achievement_tier: 'street',
  });

  await Q.updatePlayer(result.playerId, { lineage_id: lineageId } as any);
  await Q.updateAIDealerSlot(slotIndex, { lineage_id: dynastyId });

  return { playerId: result.playerId, lineageId };
}

// ════════════════════════════════════════════════════════════
// LEGACY AWARENESS GENERATION
// ════════════════════════════════════════════════════════════

/**
 * Generate prose describing the new character's awareness of their predecessor.
 * This goes into the LLM prompt to give the new character a sense of history.
 */
export function generateLegacyAwareness(
  predecessorName: string,
  tier: AchievementTier,
  relationship: LineageRelationship,
  city: string,
  deathCause: string,
): string {
  const CITY_LABELS: Record<string, string> = {
    new_york: 'New York', los_angeles: 'Los Angeles', miami: 'Miami',
    chicago: 'Chicago', houston: 'Houston', detroit: 'Detroit',
    amsterdam: 'Amsterdam', medellin: 'Medellin', tijuana: 'Tijuana',
  };

  const cityLabel = CITY_LABELS[city] ?? city;

  const relationDesc: Record<LineageRelationship, string> = {
    child: `You are the child of ${predecessorName}`,
    younger_sibling: `You are ${predecessorName}'s younger sibling`,
    cousin: `You are ${predecessorName}'s cousin`,
    protege: `You were ${predecessorName}'s protege`,
    fresh: `You've heard stories about ${predecessorName}`,
  };

  const tierDesc: Record<AchievementTier, string> = {
    kingpin: `a kingpin who controlled the ${cityLabel} trade`,
    established: `an established dealer with deep roots in ${cityLabel}`,
    mid_level: `a mid-level dealer who worked the streets of ${cityLabel}`,
    street: `a street hustler in ${cityLabel}`,
  };

  const deathDesc = deathCause === 'unknown causes'
    ? 'disappeared under mysterious circumstances'
    : `met their end from ${deathCause}`;

  const inheritanceHints: string[] = [];
  if (tier === 'kingpin' || tier === 'established') {
    inheritanceHints.push('You inherited some connections and reputation');
    inheritanceHints.push('some respect you for the name, others see fresh prey');
  } else {
    inheritanceHints.push('You have a name to live up to, but no empire to inherit');
  }

  return `${relationDesc[relationship]}, ${tierDesc[tier]}, who ${deathDesc}. ${inheritanceHints.join(' — ')}.`;
}

// ════════════════════════════════════════════════════════════
// SPAWN DECISION LOGIC
// ════════════════════════════════════════════════════════════

/**
 * Decide whether to create a dynasty spawn or fresh spawn for a dead slot.
 * Called by the respawn system in the harness.
 */
export async function decideAndSpawn(
  slotIndex: number,
  deadPlayerId: string | null,
  sharedUsedNames?: Set<string>,
): Promise<{ playerId: string; lineageId: string; isDynasty: boolean }> {
  if (!deadPlayerId) {
    // No predecessor — fresh spawn
    const result = await createFreshSpawn(slotIndex, sharedUsedNames);
    return { ...result, isDynasty: false };
  }

  const tier = await evaluateAchievementTier(deadPlayerId);

  // Kingpin death -> always dynasty
  if (tier === 'kingpin') {
    const result = await createDynastySpawn(deadPlayerId, slotIndex, sharedUsedNames);
    if (result) return { ...result, isDynasty: true };
  }

  // Established death -> 50% dynasty / 50% fresh
  if (tier === 'established' && Math.random() < AI_DEALER_DEFAULTS.establishedDynastyChance) {
    const result = await createDynastySpawn(deadPlayerId, slotIndex, sharedUsedNames);
    if (result) return { ...result, isDynasty: true };
  }

  // Mid-level or street -> fresh spawn
  const result = await createFreshSpawn(slotIndex, sharedUsedNames);
  return { ...result, isDynasty: false };
}

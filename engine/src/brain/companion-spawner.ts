/**
 * Companion Player Spawner — creates a companion as a full player row.
 *
 * Mirrors ai-dealer-spawner.ts but specialized for companions:
 * - Biased traits (higher loyalty, sociability, moderate paranoia)
 * - Starts with NO cash (boss must front)
 * - Uses initializeNewPlayer with skipCompanion option
 * - Links to boss via boss_player_id
 */

import * as Q from '../db/queries.js';
import type { City, Drug } from '../config/game.js';
import { initializeNewPlayer } from '../game/player-init.js';
import { buildAIDealerPersona, traitsToFallbackParams, rollTraits } from './persona-engine.js';
import { buildCharacterPersonaFromTraits } from './spawn-factory.js';
import { generateName } from './name-generator.js';
import { buildGlobalUsedNames } from './ai-dealer-spawner.js';
import type { PersonaProfile } from './types.js';
import type { TraitConstraints } from './persona-engine.js';
import { createMemory } from '../services/memory-service.js';

// ════════════════════════════════════════════════════════════
// COMPANION PERSONA — biased traits for a loyal right-hand
// ════════════════════════════════════════════════════════════

function buildCompanionTraitConstraints(): TraitConstraints {
  return {
    pinned: {
      loyalty: 60 + Math.floor(Math.random() * 30),         // 60-90: high loyalty
      sociability: 50 + Math.floor(Math.random() * 30),     // 50-80: social
      paranoia: 30 + Math.floor(Math.random() * 30),        // 30-60: moderate paranoia
      bravery: 40 + Math.floor(Math.random() * 40),         // 40-80: decent courage
      ambitionLevel: 30 + Math.floor(Math.random() * 30),   // 30-60: not too ambitious (follower)
    },
    maxDeviation: 10,
    minFloor: 10,
    maxCeiling: 90,
  };
}

export function buildCompanionPersona(
  name: string,
  drug: Drug,
  city: City,
): PersonaProfile {
  return buildAIDealerPersona(name, drug, city, buildCompanionTraitConstraints());
}

// ════════════════════════════════════════════════════════════
// SPAWN PIPELINE
// ════════════════════════════════════════════════════════════

export interface CompanionSpawnResult {
  playerId: string;
  persona: PersonaProfile;
  name: string;
}

/**
 * Full spawn pipeline for a companion player:
 * 1. Pick unique name
 * 2. Roll companion-biased persona
 * 3. Create player record (NO cash)
 * 4. Mark as companion with boss link
 * 5. Run initializeNewPlayer (skipCompanion=true)
 * 6. Store persona + empty directives in ai_state
 * 7. Create initial boss↔companion relationship
 */
export async function spawnCompanionPlayer(
  bossPlayerId: string,
  city: string,
  drugFocus: string,
  sharedUsedNames?: Set<string>,
): Promise<CompanionSpawnResult> {
  // Roll companion-biased traits FIRST — name gen needs traits for context
  const constraints = buildCompanionTraitConstraints();
  const traits = rollTraits(constraints);

  // Use shared set if provided (parallel spawning), otherwise build fresh
  const usedNames = sharedUsedNames ?? await buildGlobalUsedNames();

  // Generate name via LLM (traits + city + role inform the name)
  const name = await generateName('companion', city, traits, usedNames, { drugFocus });
  // Add to shared set so parallel spawns see this name
  usedNames.add(name);

  // Build persona from traits + name
  const persona = buildCharacterPersonaFromTraits(name, traits, city, drugFocus);

  // Create player record — companion moves in with boss (with_boss housing).
  // Boss must decide to give them their own place to unlock connection discovery + crew hiring.
  const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const boss = await Q.getPlayer(bossPlayerId);
  const bossLifestyle = boss?.lifestyle_tier ?? 'crash_pad';
  const playerId = await Q.createPlayer({
    username: `comp_${name.toLowerCase()}_${runId}`,
    street_name: name,
    city,
    drug_focus: drugFocus,
    cash_dirty: 0,
    lifestyle_tier: bossLifestyle,  // matches boss — living with them
  });

  // Mark as companion with boss link
  await Q.updatePlayer(playerId, {
    is_ai_dealer: 1,
    player_role: 'companion',
    boss_player_id: bossPlayerId,
  } as any);

  // Run the same init pipeline but skip companion + housing (companion lives with boss initially)
  await initializeNewPlayer(playerId, city, drugFocus, { skipCompanion: true, skipHousing: true });

  // Store persona + empty directives in ai_state (with companion financials)
  const { defaultFinancials } = await import('../sim/companion-ai.js');
  const aiState = {
    persona,
    notebook: [],
    fallbackParams: traitsToFallbackParams(persona.traits),
    lastPlanAt: null,
    bossDirectives: [],   // populated by companion-directives.ts
    isCompanion: true,
    spawnedAtMs: Date.now(),
    bossPlayerId,
    authorityLevel: 1,    // Operator — can buy/sell immediately
    housing_source: 'with_boss',  // lives with boss — prevents homeless trust decay
    companionFinancials: { ...defaultFinancials(), mood: 'expecting' as const },
  };
  await Q.setPlayerAiState(playerId, aiState);

  // Create initial boss↔companion relationship (trust: 60 = partner level, bidirectional)
  const { getVirtualDate } = await import('../sim/sim-clock.js');
  await Q.upsertRelationship(bossPlayerId, playerId, 60, getVirtualDate(), 'partner');
  await Q.upsertRelationship(playerId, bossPlayerId, 60, getVirtualDate(), 'partner');

  // Founding memories — permanent bond narrative (both sides)
  const bossName = boss?.street_name ?? 'your boss';

  await createMemory({
    entityId: playerId, entityType: 'player', targetId: bossPlayerId,
    eventType: 'founding_bond',
    content: `${bossName} pulled you off the street when you had nothing. You owe everything to them. Day one.`,
    emotionalWeight: 'positive', importance: 10, isTraumatic: true, city,
  });
  await createMemory({
    entityId: bossPlayerId, entityType: 'player', targetId: playerId,
    eventType: 'founding_bond',
    content: `${name} is your day one. Vouched for by someone you trust. Brought the connect that started everything.`,
    emotionalWeight: 'positive', importance: 10, isTraumatic: true, city,
  });

  // Companion starts with $0 cash, $0 inventory. They're the advisor who brought
  // the NPC supplier connection (shared via org connection sharing), not the stash.
  // Cash flows boss → NPC supplier through the shared connection.

  // Verify companion persisted to DB
  const verify = await Q.getPlayer(playerId);
  if (!verify) throw new Error(`Companion "${name}" failed to persist (id: ${playerId})`);

  return { playerId, persona, name };
}

/**
 * AI Dealer Spawner — manages 10 AI dealer slots.
 *
 * AI dealers go through the same init sequence as human players.
 * Same drug choice, city choice, connections, spots. The difference
 * is that persona traits make the choices instead of human clicks.
 *
 * AI dealers are players, not agents. They use the `players` table
 * because they need the full player pipeline: inventory, connections,
 * spots, travel, bail, assets.
 */

import { randomUUID } from 'crypto';
import * as Q from '../db/queries.js';
import { CITIES, STARTING } from '../config/game.js';
import type { City, Drug } from '../config/game.js';
import { DEMAND_POOLS } from '../config/drugs.js';
import { AI_DEALER_DEFAULTS } from '../config/agents.js';
import { initializeNewPlayer } from '../game/player-init.js';
import { buildAIDealerPersona, traitsToFallbackParams, rollTraits } from './persona-engine.js';
import type { PersonaProfile } from './types.js';
import type { TraitConstraints } from './persona-engine.js';
import { buildCharacterPersonaFromTraits } from './spawn-factory.js';
import { generateName } from './name-generator.js';
import { decideAndSpawn } from './lineage-system.js';
import { rollPromotion } from '../config/agent-pool.js';
import type { PoolAgentAttributes } from '../config/agent-pool.js';
import { RESERVED_PLAYER_NAMES } from '../config/agents.js';

// ════════════════════════════════════════════════════════════
// DRUG SELECTION — traits-informed, all 8 drugs available
// ════════════════════════════════════════════════════════════

// All 8 drugs available as a focus. The major 3 remain the most popular
// via risk/profit weighting, but niche drugs now have real players.
const STARTER_DRUGS: Drug[] = ['ecstasy', 'cocaine', 'marijuana', 'ghb', 'ketamine', 'benzos', 'steroids', 'rohypnol'];

// Risk/reward profiles that inform the AI's choice:
//   Marijuana:  lowest risk, low per-unit profit, high volume
//   Ecstasy:    low risk, high margin, THE rave drug
//   Cocaine:    highest risk (federal), highest $$
//   GHB:        low risk, cheap, niche club scene
//   Ketamine:   low risk, moderate margin, vet diversion supply
//   Benzos:     lowest risk, pharma supply, steady demand
//   Steroids:   low risk, gym culture, good margins
//   Rohypnol:   low risk, cheap, club scene
const DRUG_RISK: Record<string, number> = {
  marijuana: 10, ecstasy: 30, cocaine: 90,
  ghb: 20, ketamine: 25, benzos: 15, steroids: 20, rohypnol: 25,
};
const DRUG_PROFIT: Record<string, number> = {
  marijuana: 30, ecstasy: 80, cocaine: 95,
  ghb: 40, ketamine: 55, benzos: 45, steroids: 60, rohypnol: 50,
};

/**
 * Pick a starter drug based on persona traits — the same decision a human
 * makes at registration, but driven by bravery/ambition instead of clicks.
 *
 * Brave + ambitious → cocaine (high risk, high reward)
 * Cautious + fearful → marijuana (low risk, volume play)
 * Balanced → ecstasy (best risk/reward ratio in the 90s rave scene)
 */
export function pickDrug(traits: { bravery: number; fearFactor: number; ambitionLevel: number }): Drug {
  const riskAppetite = (traits.bravery * 0.5 + traits.ambitionLevel * 0.3 + (100 - traits.fearFactor) * 0.2);

  // Score each drug: how well does its risk/reward match this persona?
  const scores: Record<string, number> = {};
  let totalScore = 0;

  for (const drug of STARTER_DRUGS) {
    const risk = DRUG_RISK[drug];
    const profit = DRUG_PROFIT[drug];
    // High risk-appetite personas prefer high-risk/high-profit drugs
    // Low risk-appetite personas prefer low-risk drugs
    const riskFit = 100 - Math.abs(riskAppetite - risk);
    const score = riskFit + profit * 0.3 + Math.random() * 20; // some randomness
    scores[drug] = Math.max(1, score);
    totalScore += scores[drug];
  }

  // Weighted random pick
  let roll = Math.random() * totalScore;
  for (const drug of STARTER_DRUGS) {
    roll -= scores[drug];
    if (roll <= 0) return drug as Drug;
  }
  return 'ecstasy';
}

// ════════════════════════════════════════════════════════════
// CITY SELECTION (vacancy-weighted)
// ════════════════════════════════════════════════════════════

// Map source cities to their specialty drug — only send matching dealers there
const SOURCE_SPECIALTY: Record<string, string> = {
  amsterdam: 'ecstasy',
  medellin: 'cocaine',
  tijuana: 'marijuana',
};
const SOURCE_CITY_SET = new Set(Object.keys(SOURCE_SPECIALTY));

async function pickCity(preferredCity?: string, drug?: string): Promise<City> {
  if (preferredCity && Math.random() < AI_DEALER_DEFAULTS.cityInheritChance) {
    return preferredCity as City;
  }

  // Weight by vacancy: cities with fewer AI dealers get more weight
  const weights: Record<string, number> = {};
  let totalWeight = 0;

  for (const city of CITIES) {
    const count = await Q.getAIDealerCountInCity(city);
    let weight = Math.max(1, 10 - count); // more vacant = higher weight

    // Source cities require a passport — AI dealers CANNOT start there.
    // They must start in a US city and travel internationally later.
    if (SOURCE_CITY_SET.has(city)) {
      weight = 0;
      continue;
    }

    weights[city] = weight;
    totalWeight += weight;
  }

  let roll = Math.random() * totalWeight;
  for (const city of CITIES) {
    if (!weights[city]) continue; // skip source cities (weight = 0 or undefined)
    roll -= weights[city];
    if (roll <= 0) return city as City;
  }
  // Fallback to first US city, never a source city
  return 'miami' as City;
}

// ════════════════════════════════════════════════════════════
// SLOT INITIALIZATION
// ════════════════════════════════════════════════════════════

/** Create empty slot records in the ai_dealer_slots table */
export async function initializeAIDealerSlots(count?: number): Promise<void> {
  const slotCount = count ?? AI_DEALER_DEFAULTS.slotCount;
  for (let i = 0; i < slotCount; i++) {
    await Q.upsertAIDealerSlot({ slot_index: i });
  }
}

// ════════════════════════════════════════════════════════════
// GLOBAL NAME REGISTRY — prevents ALL name collisions
// ════════════════════════════════════════════════════════════

/**
 * Build a comprehensive set of used names:
 * 1. All player street_names in DB (alive + dead) — prevents reuse of dead names
 * 2. Hardcoded SIM_PLAYER_NAMES — prevents AI dealers from getting sim persona names
 * 3. All agent names — prevents player/agent name collisions
 */
export async function buildGlobalUsedNames(): Promise<Set<string>> {
  const allNames = await Q.getAllPlayerStreetNames();
  const usedNames = new Set(allNames);

  // Always include hardcoded sim persona names
  for (const name of RESERVED_PLAYER_NAMES) {
    usedNames.add(name);
  }

  // Include all existing agent names to prevent player/agent collisions
  try {
    const { query } = await import('../db/sqlite.js');
    const agents = await query<{ name: string }>('SELECT name FROM agents WHERE name IS NOT NULL');
    for (const a of agents) {
      usedNames.add(a.name);
    }
  } catch { /* non-critical */ }

  return usedNames;
}

// ════════════════════════════════════════════════════════════
// SPAWN PIPELINE
// ════════════════════════════════════════════════════════════

export interface SpawnOptions {
  /** Specific city to spawn in (overrides vacancy weighting) */
  city?: string;
  /** Specific drug to deal */
  drug?: string;
  /** Trait constraints (for dynasty spawns) */
  traitConstraints?: TraitConstraints;
  /** Starting cash override */
  startingCash?: number;
  /** Lineage ID for dynasty spawns */
  lineageId?: string;
  /** Shared name set for batch spawning — prevents intra-batch duplicates */
  _sharedUsedNames?: Set<string>;
}

/**
 * Full spawn pipeline for an AI dealer:
 * 1. Roll persona traits
 * 2. Pick drug focus
 * 3. Pick city
 * 4. Generate persona paragraph
 * 5. Create player record
 * 6. Run initializeNewPlayer with mid-level options
 * 7. Store persona + empty notebook in ai_state
 * 8. Register the slot
 */
export async function spawnAIDealer(
  slotIndex: number,
  options?: SpawnOptions,
): Promise<{ playerId: string; persona: PersonaProfile; city: City; drug: Drug }> {
  // Roll traits FIRST — name generation needs traits for context
  const traits = rollTraits(options?.traitConstraints ?? {});

  // Pick drug FIRST — city selection depends on drug (source cities specialize)
  const drug = options?.drug
    ? options.drug as Drug
    : pickDrug(traits);

  // Pick city (vacancy-weighted, drug-aware — won't send ecstasy dealer to Medellin)
  const city = options?.city
    ? options.city as City
    : await pickCity(undefined, drug);

  // Generate name via LLM — check ALL player names (alive + dead) to avoid dupes.
  // Also includes hardcoded sim persona names so AI dealers never collide with them.
  // If a shared usedNames set was passed (batch spawning), use it to prevent intra-batch dupes.
  const usedNames = options?._sharedUsedNames ?? await buildGlobalUsedNames();
  const name = await generateName('ai_dealer', city, traits, usedNames, { drugFocus: drug });
  // Add to shared set so subsequent spawns in the same batch see this name
  usedNames.add(name);

  // Build persona with real name, traits, city, drug
  const finalPersona = buildCharacterPersonaFromTraits(name, traits, city, drug);

  // Starting cash — same as human players ($25K) for fresh spawns.
  // Dynasty spawns get a boost (inherited money).
  const startingCash = options?.startingCash
    ?? (options?.lineageId
      ? Math.round(AI_DEALER_DEFAULTS.dynastyCashRange[0] + Math.random() * (AI_DEALER_DEFAULTS.dynastyCashRange[1] - AI_DEALER_DEFAULTS.dynastyCashRange[0]))
      : STARTING.cash); // $25,000 — same as human players

  // Create player record — same starting state as a human registration
  // Use real wall clock + random suffix to avoid dupes (Date.now() returns virtual time, same within a tick)
  const { getRealNow } = await import('../sim/sim-clock.js');
  const runId = `${getRealNow()}_${Math.random().toString(36).slice(2, 8)}`;
  const playerId = await Q.createPlayer({
    username: `ai_${name.toLowerCase().replace(/\s+/g, '_')}_${runId}`,
    street_name: name,
    city,
    drug_focus: drug,
    cash_dirty: startingCash,
    lifestyle_tier: 'crash_pad', // same as human players
  });

  // Mark as AI dealer
  await Q.updatePlayer(playerId, {
    is_ai_dealer: 1 as any,
    lineage_id: options?.lineageId ?? null,
  } as any);

  // Run the SAME init pipeline as human players.
  // Fresh spawns: identical to human registration (1 connection, 2-3 spots).
  // Dynasty spawns: get extras from inherited connections/reputation.
  const isDynasty = !!options?.lineageId;
  await initializeNewPlayer(playerId, city, drug, isDynasty ? {
    extraConnections: AI_DEALER_DEFAULTS.extraConnections,
    extraSpots: AI_DEALER_DEFAULTS.extraSpots,
  } : undefined);

  // Seed starter production skills on ~30% of dealers
  // Creates natural diversity: some can produce side drugs, most can't
  if (Math.random() < 0.30) {
    const prodSkills = ['chemistry', 'cooking', 'charm'] as const;
    const skill = prodSkills[Math.floor(Math.random() * prodSkills.length)];
    const level = 5 + Math.floor(Math.random() * 11); // 5-15
    const xp = level * level; // level = sqrt(xp)
    try { await Q.grantSkillXP(playerId, skill, xp); } catch {}
  }

  // Store persona + empty notebook in ai_state
  const aiState = {
    persona: finalPersona,
    notebook: [],
    fallbackParams: traitsToFallbackParams(finalPersona.traits),
    lastPlanAt: null,
  };
  await Q.setPlayerAiState(playerId, aiState);

  // Register the slot
  await Q.upsertAIDealerSlot({
    slot_index: slotIndex,
    player_id: playerId,
    persona_hash: `${name}-${drug}-${city}`,
    lineage_id: options?.lineageId ?? null,
    spawned_at: new Date(Date.now()),
    died_at: null,
    death_cause: null,
    respawn_at: null,
    achievement_tier: 'street',
  });

  return { playerId, persona: finalPersona, city, drug };
}

// ════════════════════════════════════════════════════════════
// RESPAWN MANAGEMENT
// ════════════════════════════════════════════════════════════

/**
 * Check all slots and respawn dead/empty dealers.
 * Called periodically from the harness (e.g. daily).
 */
export async function checkAndRespawnDealers(virtualNow: number): Promise<number> {
  const slots = await Q.getAIDealerSlots();
  let spawned = 0;

  // Build a shared name set (alive + dead + hardcoded sim names) so spawns never collide
  const sharedUsedNames = await buildGlobalUsedNames();

  for (const slot of slots) {
    // Empty slot — fresh spawn via lineage system
    if (!slot.player_id) {
      await decideAndSpawn(slot.slot_index, null, sharedUsedNames);
      spawned++;
      continue;
    }

    // Check if the player is dead
    const player = await Q.getPlayer(slot.player_id);
    if (!player || !player.is_alive) {
      // Check respawn delay
      if (slot.respawn_at) {
        const respawnTime = new Date(slot.respawn_at).getTime();
        if (virtualNow < respawnTime) continue; // not yet
      }

      // Mark slot as dead if not already
      if (!slot.died_at) {
        const [delayMin, delayMax] = AI_DEALER_DEFAULTS.respawnDelayHours;
        const delayMs = (delayMin + Math.random() * (delayMax - delayMin)) * 3_600_000;
        await Q.updateAIDealerSlot(slot.slot_index, {
          died_at: new Date(Date.now()),
          death_cause: player?.death_cause ?? 'unknown',
          respawn_at: new Date(virtualNow + delayMs),
        });
        continue;
      }

      // Check for crew promotion before standard respawn
      const promoted = await tryCrewPromotion(slot, slot.player_id, sharedUsedNames);
      if (promoted) {
        spawned++;
        continue;
      }

      // Respawn via lineage system (evaluates dynasty vs fresh)
      await decideAndSpawn(slot.slot_index, slot.player_id, sharedUsedNames);
      spawned++;
    }
  }

  return spawned;
}

// ════════════════════════════════════════════════════════════
// PERSONA → PlayerPersona CONVERSION
// ════════════════════════════════════════════════════════════

/**
 * Convert a PersonaProfile to the existing PlayerPersona interface
 * used by makeLLMDecision(). This bridges the brain system with
 * the existing LLM decision engine.
 */
// ════════════════════════════════════════════════════════════
// CREW PROMOTION — qualifying crew member becomes new AI dealer
// ════════════════════════════════════════════════════════════

/**
 * When a boss AI dealer dies, check if any of their crew members
 * qualify for promotion to AI dealer status.
 *
 * Qualification: skill >= 50, ambition >= 60, loyalty >= 40, passes 35% roll.
 * Promoted dealer inherits 50-75% of starting cash, same city.
 */
async function tryCrewPromotion(slot: any, deadPlayerId: string, sharedUsedNames?: Set<string>): Promise<boolean> {
  const crew = await Q.getCrewByDeadDealer(deadPlayerId);
  if (crew.length === 0) return false;

  // Find the best qualifying crew member
  let bestCrew = null;
  let bestAgent = null;
  let bestAttrs: PoolAgentAttributes | null = null;

  for (const cm of crew) {
    const agent = await Q.getAgent(cm.agent_id);
    if (!agent || agent.status !== 'active') continue;

    const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
    const attrs: PoolAgentAttributes = {
      quality: state.quality ?? 'mid',
      skill_level: state.skill_level ?? cm.skill_level ?? 30,
      loyalty_base: state.loyalty_base ?? cm.loyalty ?? 30,
      ambition: state.ambition ?? 40,
      reliability: state.reliability ?? 50,
      discretion: state.discretion ?? 50,
      chemistry: state.chemistry ?? 0,
      cooking: state.cooking ?? 0,
      charm: state.charm ?? 0,
      available: false,
    };

    if (rollPromotion(attrs)) {
      if (!bestAttrs || attrs.skill_level > bestAttrs.skill_level) {
        bestCrew = cm;
        bestAgent = agent;
        bestAttrs = attrs;
      }
    }
  }

  if (!bestCrew || !bestAgent || !bestAttrs) return false;

  // Promote! Create new AI dealer from this crew member's attributes
  const deadPlayer = await Q.getPlayer(deadPlayerId);
  const city = (bestAgent.city ?? deadPlayer?.city ?? 'new_york') as City;
  const inheritCashPct = 0.50 + Math.random() * 0.25; // 50-75%
  const startingCash = Math.round(STARTING.cash * inheritCashPct);

  // Spawn via the normal pipeline but with name from the crew member
  const result = await spawnAIDealer(slot.slot_index, {
    city,
    startingCash,
    traitConstraints: {
      pinned: {
        ambitionLevel: Math.min(95, bestAttrs.ambition + 5),
        bravery: 50,
      },
      maxDeviation: 15,
    },
    _sharedUsedNames: sharedUsedNames,
  });

  // Update the slot to note this was a promotion
  await Q.updateAIDealerSlot(slot.slot_index, {
    achievement_tier: 'promoted',
  });

  // Remove the crew member from their old crew
  await Q.updateAgent(bestAgent.id, { status: 'inactive' } as any);

  console.log(`[promotion] Crew member "${bestAgent.name}" promoted to AI dealer in ${city}`);
  return true;
}

export function convertPersonaToPlayerLLMPersona(
  profile: PersonaProfile,
  name: string,
  drug: string,
  city: string,
): {
  name: string;
  drug: Drug;
  homeCity: City;
  strategy: string;
  backstory: string;
  decisionStyle: string;
} {
  return {
    name,
    drug: drug as Drug,
    homeCity: city as City,
    strategy: profile.strategyHint,
    backstory: profile.paragraph,
    decisionStyle: `Traits-driven AI dealer. Strategy: ${profile.strategyHint}. ` +
      `Ambitions: ${profile.rankedAmbitions.join(', ')}. ` +
      `Bravery: ${profile.traits.bravery}, Fear: ${profile.traits.fearFactor}, ` +
      `Travel: ${profile.traits.loveForTravel}, Ambition: ${profile.traits.ambitionLevel}.`,
  };
}

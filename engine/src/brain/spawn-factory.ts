/**
 * Universal Spawn Factory — single entry point for creating ANY character.
 *
 * Every character in the game (AI dealer, companion, cop, girlfriend, supplier,
 * crew member, hitman, snitch, family, production suppliers) flows through here.
 *
 * The factory:
 *   1. Rolls PersonaTraits with type-specific constraints
 *   2. Builds a full PersonaProfile (paragraph, ambitions, strategy)
 *   3. Derives type-specific attributes from core traits
 *   4. Creates the DB row (player table for dealers/companions, agent table for rest)
 *   5. Stores persona in ai_state / agent_state
 *   6. Returns the created entity with all metadata
 *
 * Existing spawners (ai-dealer-spawner, companion-spawner, girlfriend-spawner,
 * agent-pool-spawner, production-supplier-spawner) can be refactored to thin
 * wrappers around this factory.
 */

import { randomUUID } from 'crypto';
import * as Q from '../db/queries.js';
import type { City, Drug } from '../config/game.js';
import type { AgentType } from '../config/agents.js';
import type { PersonaProfile, PersonaTraits } from './types.js';
import type { TraitConstraints } from './persona-engine.js';
import {
  rollTraits, rankAmbitions, generatePersonaParagraph,
  traitsToStrategyHint, traitsToFallbackParams,
} from './persona-engine.js';
import { getTypeTraitConstraints, deriveAttributes } from './type-trait-overlays.js';
import { pickUniqueName } from './spawn-name-pools.js';
import { generateName } from './name-generator.js';

// ════════════════════════════════════════════════════════════
// SPAWN OPTIONS
// ════════════════════════════════════════════════════════════

export interface SpawnCharacterOptions {
  /** Override the city (otherwise random/vacancy-weighted) */
  city?: string;
  /** Drug focus (for dealer-class characters) */
  drugFocus?: string;
  /** Override trait constraints (merges with type defaults) */
  traitConstraints?: TraitConstraints;
  /** Override specific trait values directly */
  traitOverrides?: Partial<PersonaTraits>;
  /** Starting cash override */
  startingCash?: number;
  /** For companions: link to boss player */
  bossPlayerId?: string;
  /** For agents: link to a primary player */
  primaryPlayerId?: string;
  /** For crew: the role (muscle, runner, lookout, etc.) */
  crewRole?: string;
  /** For suppliers: the source level (1, 2, 3) */
  sourceLevel?: number;
  /** For AI dealers: lineage ID */
  lineageId?: string;
  /** For AI dealers: slot index */
  slotIndex?: number;
  /** For girlfriends: archetype */
  girlfriendArchetype?: string;
  /** For production suppliers: type-specific state overrides */
  typeState?: Record<string, any>;
  /** Faction affiliation */
  faction?: string | null;
  /** Force a specific name (skip name pool) */
  forceName?: string;
  /** Skip initialization pipeline (for agents that don't need connections/spots) */
  skipInit?: boolean;
}

// ════════════════════════════════════════════════════════════
// SPAWN RESULT
// ════════════════════════════════════════════════════════════

export interface SpawnResult {
  /** The created entity's ID (player_id or agent_id) */
  id: string;
  /** Which table the entity lives in */
  table: 'players' | 'agents';
  /** The agent/character type */
  type: AgentType | 'ai_dealer';
  /** The character's name */
  name: string;
  /** The city they're in */
  city: string;
  /** Full persona profile with traits, ambitions, paragraph */
  persona: PersonaProfile;
  /** Type-specific derived attributes */
  derivedAttributes: Record<string, any>;
}

// ════════════════════════════════════════════════════════════
// CHARACTER TABLES — which types go in which DB table
// ════════════════════════════════════════════════════════════

/** Types that live in the `players` table (dealer-class characters) */
const PLAYER_TABLE_TYPES = new Set(['ai_dealer', 'companion']);

/** Types that live in the `agents` table */
const AGENT_TABLE_TYPES = new Set<AgentType>([
  'cop', 'snitch', 'girlfriend', 'lawyer',
  'supplier', 'family', 'crew_member', 'hitman',
  'chemical_supplier', 'corrupt_vet', 'corrupt_doctor', 'crime_boss',
]);

// ════════════════════════════════════════════════════════════
// DEFAULT CASH BY TYPE
// ════════════════════════════════════════════════════════════

const DEFAULT_CASH: Record<string, number> = {
  ai_dealer: 25000,
  companion: 5000,
  cop: 0,
  snitch: 2000,
  crime_boss: 50000,
  girlfriend: 3000,
  lawyer: 50000,
  supplier: 100000,
  family: 5000,
  crew_member: 2000,
  hitman: 20000,
  chemical_supplier: 20000,
  corrupt_vet: 30000,
  corrupt_doctor: 50000,
};

// ════════════════════════════════════════════════════════════
// PERSONA BUILDER
// ════════════════════════════════════════════════════════════

/**
 * Build a full PersonaProfile for any character type.
 * This is the universal version of buildAIDealerPersona().
 */
export function buildCharacterPersona(
  name: string,
  agentType: AgentType | 'ai_dealer',
  city: string,
  drugFocus: string,
  constraints?: TraitConstraints,
  traitOverrides?: Partial<PersonaTraits>,
): PersonaProfile {
  // Get type-specific default constraints
  const typeConstraints = agentType === 'ai_dealer'
    ? {} // AI dealers use unconstrained or dynasty constraints
    : getTypeTraitConstraints(agentType as AgentType);

  // Merge: type defaults < explicit constraints < direct overrides
  const mergedConstraints: TraitConstraints = {
    ...typeConstraints,
    ...constraints,
    pinned: {
      ...(typeConstraints.pinned ?? {}),
      ...(constraints?.pinned ?? {}),
      ...(traitOverrides ?? {}),
    },
  };

  const traits = rollTraits(mergedConstraints);
  return buildCharacterPersonaFromTraits(name, traits, city, drugFocus);
}

/**
 * Build a PersonaProfile from pre-rolled traits.
 * Used when traits are rolled before naming (so the LLM can see traits when generating names).
 */
export function buildCharacterPersonaFromTraits(
  name: string,
  traits: PersonaTraits,
  city: string,
  drugFocus: string,
): PersonaProfile {
  const rankedAmbitions = rankAmbitions(traits);
  const strategyHint = traitsToStrategyHint(traits);
  const paragraph = generatePersonaParagraph(traits, rankedAmbitions, name, drugFocus, city);
  return { traits, rankedAmbitions, paragraph, strategyHint };
}

// ════════════════════════════════════════════════════════════
// SPAWN FACTORY — THE MAIN ENTRY POINT
// ════════════════════════════════════════════════════════════

/**
 * Universal character spawn pipeline.
 *
 * Creates any character type with:
 * - Full PersonaTraits (11 core traits)
 * - Type-specific derived attributes
 * - Proper DB row (player or agent table)
 * - Stored persona in state JSON
 *
 * @param characterType - 'ai_dealer' | any AgentType
 * @param city - City to spawn in
 * @param options - Additional spawn options
 */
export async function spawnCharacter(
  characterType: AgentType | 'ai_dealer',
  city: string,
  options: SpawnCharacterOptions = {},
): Promise<SpawnResult> {
  const drugFocus = options.drugFocus ?? 'ecstasy';

  // 1. Roll traits FIRST (name generation needs traits for context)
  const typeConstraints = characterType === 'ai_dealer'
    ? {} : getTypeTraitConstraints(characterType as AgentType);
  const mergedConstraints: TraitConstraints = {
    ...typeConstraints,
    ...(options.traitConstraints ?? {}),
    pinned: {
      ...(typeConstraints.pinned ?? {}),
      ...(options.traitConstraints?.pinned ?? {}),
      ...(options.traitOverrides ?? {}),
    },
  };
  const traits = rollTraits(mergedConstraints);

  // 2. Generate name via LLM (traits + city + role inform the name)
  const usedNames = await collectUsedNames(characterType);
  const name = options.forceName ?? await generateName(
    characterType, city, traits, usedNames, {
      drugFocus,
      girlfriendArchetype: options.girlfriendArchetype,
      crewRole: options.crewRole,
      sourceLevel: options.sourceLevel,
    },
  );

  // 3. Build persona (now has both traits and name)
  const persona = buildCharacterPersonaFromTraits(
    name, traits, city, drugFocus,
  );

  // 4. Derive type-specific attributes
  const agentType = characterType === 'ai_dealer' ? 'supplier' : characterType; // AI dealers use supplier-like derived attributes
  const derived = deriveAttributes(agentType as AgentType, persona.traits);

  // 5. Create DB row
  let id: string;
  let table: 'players' | 'agents';

  if (PLAYER_TABLE_TYPES.has(characterType)) {
    // Player table (AI dealer or companion)
    id = await spawnToPlayerTable(name, city, drugFocus, persona, characterType, options);
    table = 'players';
  } else {
    // Agent table
    id = await spawnToAgentTable(name, city, drugFocus, persona, characterType as AgentType, derived.attrs, options);
    table = 'agents';
  }

  return {
    id,
    table,
    type: characterType,
    name,
    city,
    persona,
    derivedAttributes: derived.attrs,
  };
}

// ════════════════════════════════════════════════════════════
// PLAYER TABLE SPAWNER (AI dealers + companions)
// ════════════════════════════════════════════════════════════

async function spawnToPlayerTable(
  name: string,
  city: string,
  drugFocus: string,
  persona: PersonaProfile,
  characterType: string,
  options: SpawnCharacterOptions,
): Promise<string> {
  const runId = Date.now();
  const prefix = characterType === 'companion' ? 'comp' : 'ai';
  const cash = options.startingCash ?? DEFAULT_CASH[characterType] ?? 5000;

  const playerId = await Q.createPlayer({
    username: `${prefix}_${name.toLowerCase().replace(/\s+/g, '_')}_${runId}`,
    street_name: name,
    city,
    drug_focus: drugFocus,
    cash_dirty: cash,
    lifestyle_tier: 'crash_pad',
  });

  // Mark as AI
  const updateFields: Record<string, any> = {
    is_ai_dealer: 1,
  };

  if (characterType === 'companion') {
    updateFields.player_role = 'companion';
    if (options.bossPlayerId) {
      updateFields.boss_player_id = options.bossPlayerId;
    }
  }

  if (options.lineageId) {
    updateFields.lineage_id = options.lineageId;
  }

  await Q.updatePlayer(playerId, updateFields as any);

  // Build ai_state
  const aiState: Record<string, any> = {
    persona,
    notebook: [],
    fallbackParams: traitsToFallbackParams(persona.traits),
    lastPlanAt: null,
  };

  if (characterType === 'companion') {
    const { defaultFinancials } = await import('../sim/companion-ai.js');
    aiState.bossDirectives = [];
    aiState.isCompanion = true;
    aiState.bossPlayerId = options.bossPlayerId;
    aiState.authorityLevel = 1;
    aiState.companionFinancials = defaultFinancials();
  }

  await Q.setPlayerAiState(playerId, aiState);

  return playerId;
}

// ════════════════════════════════════════════════════════════
// AGENT TABLE SPAWNER (all other types)
// ════════════════════════════════════════════════════════════

async function spawnToAgentTable(
  name: string,
  city: string,
  drugFocus: string,
  persona: PersonaProfile,
  agentType: AgentType,
  derivedAttrs: Record<string, any>,
  options: SpawnCharacterOptions,
): Promise<string> {
  const id = randomUUID();
  const cash = options.startingCash ?? DEFAULT_CASH[agentType] ?? 5000;

  // Build agent_state: persona + derived + type-specific state
  const agentState: Record<string, any> = {
    persona,
    derived: derivedAttrs,
    ...(options.typeState ?? {}),
    ...buildTypeSpecificState(agentType, persona.traits, options),
  };

  // Build personality summary from persona paragraph (truncated)
  const personalitySummary = persona.paragraph.length > 200
    ? persona.paragraph.slice(0, 197) + '...'
    : persona.paragraph;

  await Q.createAgent({
    id,
    agent_type: agentType,
    name,
    city,
    faction: options.faction ?? null,
    personality_summary: personalitySummary,
    character_summary: null,
    backstory: buildTypeBackstory(agentType, name, city),
    motivation: buildTypeMotivation(agentType, persona),
    status: 'active',
    heat: 0,
    cash,
    loyalty_to_player: persona.traits.loyalty,
    agent_state: JSON.stringify(agentState),
  });

  // original_traits now saved automatically by Q.createAgent()

  // Link to primary player if specified
  if (options.primaryPlayerId) {
    await Q.updateAgent(id, { primary_player_id: options.primaryPlayerId } as any);
  }

  // Assign org_id + org_rank for supplier agents
  if (agentType === 'supplier') {
    try {
      await assignOrgToSupplier(id, city, agentState, options);
    } catch { /* org assignment is non-critical */ }
  }

  return id;
}

// ════════════════════════════════════════════════════════════
// TYPE-SPECIFIC STATE BUILDERS
// ════════════════════════════════════════════════════════════

function buildTypeSpecificState(
  agentType: AgentType,
  traits: PersonaTraits,
  options: SpawnCharacterOptions,
): Record<string, any> {
  switch (agentType) {
    case 'crew_member':
      return {
        pool_role: options.crewRole ?? 'runner',
        pool_wage: 300 + Math.round(traits.ambitionLevel * 3),
        skill_level: Math.round(traits.bravery * 0.3 + traits.ambitionLevel * 0.3 + Math.random() * 20),
        quality: traits.ambitionLevel >= 65 ? 'high' : traits.ambitionLevel >= 40 ? 'mid' : 'low',
        ambition: traits.ambitionLevel,
        reliability: Math.round(100 - traits.spontaneity * 0.5 - traits.hotHeadedness * 0.3),
        discretion: Math.round(traits.paranoia * 0.5 + (100 - traits.sociability) * 0.3),
        loyalty_base: traits.loyalty,
      };

    case 'chemical_supplier':
      return {
        chemistry_skill: 70 + Math.floor(traits.curiosity * 0.25),
        precursor_stock: 50,
        weekly_cap: 50,
        remaining_this_week: 50,
        currently_busted: false,
        bust_cooldown_ticks: 0,
      };

    case 'corrupt_vet':
      return {
        cooking_skill: 70 + Math.floor(traits.curiosity * 0.25),
        vial_stock: 30,
        weekly_cap: 30,
        remaining_this_week: 30,
        under_investigation: false,
        investigation_cooldown: 0,
      };

    case 'corrupt_doctor':
      return {
        charm_skill: 70 + Math.floor(traits.sociability * 0.25),
        scripts_written: 0,
        script_limit: 25,
        fear_level: Math.round(traits.fearFactor * 0.5),
        flagged: false,
        flagged_cooldown: 0,
      };

    case 'girlfriend':
      return {
        girlfriend_archetype: options.girlfriendArchetype ?? 'scene_girl',
        looks: 30 + Math.floor(Math.random() * 65),
        discretion: Math.max(10, 100 - traits.sociability),
        jealousy: traits.paranoia,
        worry: traits.fearFactor,
        loyalty_base: traits.loyalty,
      };

    case 'hitman':
      return {
        contract_status: 'available',
        current_target: null,
        payment: 0,
        kills: 0,
      };

    case 'snitch':
      return {
        cover_intact: true,
        info_sold_count: 0,
        handler_agent_id: null,
      };

    case 'cop':
      return {
        rank: 'detective',
        department: 'narcotics',
        cases_active: 0,
        discipline: traits.loyalty,
        corruption: Math.max(0, 100 - traits.loyalty),
      };

    default:
      return {};
  }
}

// ════════════════════════════════════════════════════════════
// BACKSTORY & MOTIVATION GENERATORS
// ════════════════════════════════════════════════════════════

function buildTypeBackstory(agentType: AgentType, name: string, city: string): string {
  const backstories: Record<string, string> = {
    cop: `${name} has been working the streets of ${city} for years. Every case shapes the next.`,
    snitch: `${name} plays both sides in ${city}. Survival is the only loyalty.`,
    crime_boss: `${name} built an empire from nothing in ${city}. Controls the territory, collects tribute.`,
    girlfriend: `${name} lives in ${city}. She sees things, hears things, knows things.`,
    lawyer: `${name} practices criminal defense in ${city}. Expensive but effective.`,
    supplier: `${name} runs product through ${city}. Strictly business.`,
    family: `${name} is family. Lives in ${city}. Worries about their loved one in the game.`,
    companion: `${name} is in the game. Right hand, day one. ${city} is home base.`,
    crew_member: `${name} works the streets of ${city}. Looking for a boss who pays on time.`,
    hitman: `${name} operates out of ${city}. Professional. No questions, no loyalty, just contracts.`,
    chemical_supplier: `${name} runs a chemical supply business in ${city} as a front.`,
    corrupt_vet: `${name} is a vet in ${city} with a gambling problem. Diverts ketamine from the clinic.`,
    corrupt_doctor: `${name} runs a pain clinic in ${city}. Started writing extra scripts, now in too deep.`,
  };
  return backstories[agentType] ?? `${name} operates in ${city}.`;
}

function buildTypeMotivation(agentType: AgentType, persona: PersonaProfile): string {
  const top2 = persona.rankedAmbitions.slice(0, 2).join(', ');
  const motivations: Record<string, string> = {
    cop: `Enforce the law. Career: ${top2}`,
    snitch: `Survive. Keep cover. ${top2}`,
    crime_boss: `Control the territory, enforce tribute. ${top2}`,
    girlfriend: `Love, security. ${top2}`,
    lawyer: `Win cases, get paid. ${top2}`,
    supplier: `Move product, stay invisible. ${top2}`,
    family: `Protect loved ones. ${top2}`,
    companion: `Watch the boss's back. ${top2}`,
    crew_member: `Earn, move up. ${top2}`,
    hitman: `Execute contracts cleanly. ${top2}`,
    chemical_supplier: `Sell precursors, low profile. ${top2}`,
    corrupt_vet: `Pay debts, keep license. ${top2}`,
    corrupt_doctor: `Maintain lifestyle, avoid DEA. ${top2}`,
  };
  return motivations[agentType] ?? top2;
}

// ════════════════════════════════════════════════════════════
// NAME COLLECTION HELPERS
// ════════════════════════════════════════════════════════════

async function collectUsedNames(characterType: AgentType | 'ai_dealer'): Promise<Set<string>> {
  const usedNames = new Set<string>();

  if (PLAYER_TABLE_TYPES.has(characterType)) {
    // Check player table names
    const players = await Q.getAlivePlayers();
    for (const p of players) {
      if (p.street_name) usedNames.add(p.street_name);
    }
  } else {
    // Check agent table names for this type
    try {
      const agents = await Q.getAgentsByType(characterType as string);
      for (const a of agents) {
        if (a.name) usedNames.add(a.name);
      }
    } catch {
      // getAgentsByType may not exist; fallback to empty set
    }
  }

  return usedNames;
}

// ════════════════════════════════════════════════════════════
// BATCH SPAWN — seed a full city's worth of a type
// ════════════════════════════════════════════════════════════

/**
 * Spawn multiple characters of the same type in a city.
 * Used during world seed and pool replenishment.
 */
export async function spawnBatch(
  characterType: AgentType | 'ai_dealer',
  city: string,
  count: number,
  baseOptions: SpawnCharacterOptions = {},
): Promise<SpawnResult[]> {
  const results: SpawnResult[] = [];

  for (let i = 0; i < count; i++) {
    const result = await spawnCharacter(characterType, city, baseOptions);
    results.push(result);
  }

  return results;
}

// ════════════════════════════════════════════════════════════
// RESPAWN — replace a dead/inactive character
// ════════════════════════════════════════════════════════════

/**
 * Respawn a character to replace a dead/arrested one.
 * Creates a brand new character (not a zombie reset of the old row).
 *
 * @param deadEntityId - The ID of the dead character (player or agent)
 * @param characterType - The type to respawn
 * @param city - City to spawn in (defaults to dead character's city)
 */
export async function respawnCharacter(
  deadEntityId: string,
  characterType: AgentType | 'ai_dealer',
  city?: string,
  options: SpawnCharacterOptions = {},
): Promise<SpawnResult> {
  // Try to get the dead character's city if not provided
  if (!city) {
    if (PLAYER_TABLE_TYPES.has(characterType)) {
      const player = await Q.getPlayer(deadEntityId);
      city = player?.city ?? 'new_york';
    } else {
      const agent = await Q.getAgent(deadEntityId);
      city = agent?.city ?? 'new_york';
    }
  }

  // Mark old entity as permanently dead (not just reset)
  if (PLAYER_TABLE_TYPES.has(characterType)) {
    // Players are already marked dead by game systems
  } else {
    await Q.updateAgent(deadEntityId, { status: 'dead' } as any);
  }

  // Spawn fresh replacement
  return spawnCharacter(characterType, city, options);
}

// ════════════════════════════════════════════════════════════
// ORG ASSIGNMENT FOR SUPPLIER SPAWNS
// ════════════════════════════════════════════════════════════

import { query as rawQuery } from '../db/sqlite.js';

async function assignOrgToSupplier(
  agentId: string,
  city: string,
  agentState: Record<string, any>,
  options: SpawnCharacterOptions,
): Promise<void> {
  // Find an org in this city that matches the supplier's drug_focus
  const drugFocus = options.drugFocus ?? agentState.drug_focus ?? 'ecstasy';
  const orgs = await rawQuery<{ id: string; drug_focus: string }>(
    `SELECT id, drug_focus FROM organizations WHERE city = ? AND status = 'active' LIMIT 5`,
    [city]
  );

  if (orgs.length === 0) return;

  // Prefer org matching drug_focus, fallback to any org in city
  const matchingOrg = orgs.find(o => o.drug_focus === drugFocus) ?? orgs[0];

  // Determine rank based on source_level / role
  const sourceLevel = options.sourceLevel ?? agentState.source_level ?? 1;
  const role = agentState.role ?? 'middleman';
  let orgRank: string;
  if (role === 'importer' || sourceLevel >= 3) orgRank = 'lieutenant';
  else if (role === 'distributor' || sourceLevel >= 2) orgRank = 'captain';
  else orgRank = 'soldier';

  // Update agent with org_id and org_rank in state
  const currentState = { ...agentState, org_rank: orgRank };
  await Q.updateAgent(agentId, {
    org_id: matchingOrg.id,
    agent_state: JSON.stringify(currentState),
  } as any);
}

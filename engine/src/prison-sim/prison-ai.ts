/**
 * Prison AI — Rule-based decision engine for simulated inmates.
 *
 * Each AI player makes location choices based on their personality,
 * current needs, and relationship state. No LLM needed — pure rules.
 */

import {
  TIME_BLOCKS, LOCATION_CONFIG, RELATIONSHIP_STAGES,
  FACILITY_PROFILES, PRISON_ECONOMY,
  type PrisonLocation, type TimeBlock, type FacilityType,
} from './config.js';
import type { PrisonInmate, PrisonAgent, PrisonRelationship, PrisonFacility } from './models.js';
import * as PQ from './queries.js';

// ── AI Personality Types ────────────────────────────────────

export type PrisonPersonality = 'hustler' | 'fighter' | 'scholar' | 'socialite' | 'survivor' | 'ghost';

export interface PrisonAIState {
  personality: PrisonPersonality;
  priorities: string[];        // ordered list: 'money', 'connections', 'skills', 'safety', 'phone'
  targetAgentId?: string;      // agent they're focusing on building relationship with
  seekingPhone: boolean;
  seekingProtection: boolean;
  daysSinceIncident: number;
}

const DEFAULT_AI_STATE: PrisonAIState = {
  personality: 'survivor',
  priorities: ['safety', 'connections', 'skills', 'money'],
  seekingPhone: false,
  seekingProtection: false,
  daysSinceIncident: 0,
};

// ── Personality → Location Weights ──────────────────────────

const PERSONALITY_WEIGHTS: Record<PrisonPersonality, Record<PrisonLocation, number>> = {
  hustler: {
    cell_block: 1, yard: 4, commissary: 8, visiting_room: 2,
    library: 1, workshop: 3, chapel: 2, court_bus: 1, infirmary: 0,
  },
  fighter: {
    cell_block: 2, yard: 8, commissary: 2, visiting_room: 1,
    library: 0, workshop: 3, chapel: 0, court_bus: 1, infirmary: 0,
  },
  scholar: {
    cell_block: 3, yard: 1, commissary: 1, visiting_room: 2,
    library: 8, workshop: 5, chapel: 3, court_bus: 1, infirmary: 0,
  },
  socialite: {
    cell_block: 1, yard: 6, commissary: 4, visiting_room: 3,
    library: 2, workshop: 2, chapel: 5, court_bus: 1, infirmary: 0,
  },
  survivor: {
    cell_block: 4, yard: 3, commissary: 3, visiting_room: 2,
    library: 3, workshop: 3, chapel: 3, court_bus: 1, infirmary: 0,
  },
  ghost: {
    cell_block: 8, yard: 1, commissary: 1, visiting_room: 1,
    library: 4, workshop: 2, chapel: 3, court_bus: 1, infirmary: 0,
  },
};

// ── Decision Engine ─────────────────────────────────────────

/**
 * Choose a location for the given time block.
 * Returns the location the AI inmate decides to go to.
 */
export function chooseLocation(
  inmate: PrisonInmate,
  aiState: PrisonAIState,
  timeBlock: TimeBlock,
  facility: PrisonFacility,
  relationships: PrisonRelationship[],
  agents: PrisonAgent[],
): PrisonLocation {
  const blockDef = TIME_BLOCKS.find(b => b.name === timeBlock);
  if (!blockDef || !blockDef.isChoiceBlock) {
    return blockDef?.defaultLocation as PrisonLocation || 'cell_block';
  }

  const available = blockDef.availableLocations as PrisonLocation[];
  const weights = { ...PERSONALITY_WEIGHTS[aiState.personality] };

  // Boost based on needs
  if (aiState.seekingPhone && inmate.phone_tier === 'payphone') {
    weights.commissary += 3; // look for phone deals
  }
  if (aiState.seekingProtection && inmate.protection_level === 0) {
    weights.yard += 3; // find shot-caller in yard
  }
  if (inmate.commissary_balance < 20) {
    weights.commissary += 4; // need money
    weights.workshop += 2;
  }

  // Boost location where target agent might be
  if (aiState.targetAgentId) {
    const targetAgent = agents.find(a => a.id === aiState.targetAgentId);
    if (targetAgent) {
      // Guards are in yard/commissary/cell_block, inmates everywhere
      if (targetAgent.role === 'guard') {
        weights.yard += 2;
        weights.commissary += 2;
      } else if (targetAgent.skill_teaches === 'legal_knowledge') {
        weights.library += 4;
      } else if (targetAgent.skill_teaches === 'chemistry' || targetAgent.skill_teaches === 'cooking') {
        weights.workshop += 4;
      } else {
        weights.yard += 3;
      }
    }
  }

  // Safety: avoid yard if recently in a fight and no protection
  if (aiState.daysSinceIncident < 2 && inmate.protection_level === 0) {
    weights.yard = Math.max(0, weights.yard - 5);
    weights.cell_block += 3;
    weights.library += 2;
    weights.chapel += 2;
  }

  // Filter to available locations and pick weighted random
  const filtered = available.map(loc => ({
    location: loc,
    weight: Math.max(0, weights[loc] || 0),
  })).filter(x => x.weight > 0);

  if (filtered.length === 0) return blockDef.defaultLocation as PrisonLocation;

  const totalWeight = filtered.reduce((sum, x) => sum + x.weight, 0);
  let roll = Math.random() * totalWeight;
  for (const { location, weight } of filtered) {
    roll -= weight;
    if (roll <= 0) return location;
  }

  return filtered[0].location;
}

/**
 * Assign a random personality to a new AI inmate.
 */
export function rollPersonality(): PrisonPersonality {
  const personalities: PrisonPersonality[] = ['hustler', 'fighter', 'scholar', 'socialite', 'survivor', 'ghost'];
  const weights = [25, 15, 15, 20, 20, 5]; // survivors and hustlers most common
  const total = weights.reduce((s, w) => s + w, 0);
  let roll = Math.random() * total;
  for (let i = 0; i < personalities.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return personalities[i];
  }
  return 'survivor';
}

/**
 * Update AI state based on current conditions.
 * Called once per game day before time block decisions.
 */
export async function updateAIState(
  inmate: PrisonInmate,
  state: PrisonAIState,
  relationships: PrisonRelationship[],
  agents: PrisonAgent[],
): Promise<PrisonAIState> {
  const updated = { ...state };

  // Should we seek a phone? Try commissary phone at 20 cigs, smuggled at 250+
  updated.seekingPhone = inmate.phone_tier === 'payphone' && inmate.commissary_balance >= 15;

  // Should we seek protection?
  updated.seekingProtection = inmate.protection_level === 0 && inmate.incident_count > 0;

  // Pick target agent — prioritize connected inmates we haven't maxed out with
  const unlockedIntros = relationships.filter(r => r.intro_unlocked).length;
  const connectedAgents = agents.filter(a =>
    a.connection_tier > 0 && a.role !== 'guard' && a.status === 'active'
  );

  // Find the best agent we haven't fully bonded with yet
  const targetCandidates = connectedAgents
    .map(a => ({
      agent: a,
      rel: relationships.find(r => r.agent_id === a.id),
    }))
    .filter(({ rel }) => !rel || RELATIONSHIP_STAGES.indexOf(rel.stage) < 4) // not yet locked_in
    .sort((a, b) => (b.agent.connection_tier || 0) - (a.agent.connection_tier || 0));

  if (targetCandidates.length > 0) {
    updated.targetAgentId = targetCandidates[0].agent.id;
  }

  // Update days since incident
  updated.daysSinceIncident = state.daysSinceIncident + 1;

  return updated;
}

/**
 * Economy decisions — daily spending/earning logic.
 */
export async function makeEconomyDecisions(
  inmate: PrisonInmate,
  facility: PrisonFacility,
  state: PrisonAIState,
): Promise<string[]> {
  const actions: string[] = [];
  const profile = FACILITY_PROFILES[facility.facility_type];

  // Buy phone upgrade if seeking and can afford
  if (state.seekingPhone && inmate.phone_tier === 'payphone') {
    const { upgradePhoneTier } = await import('./engines.js');
    const smuggledCost = 200 * profile.contraband_price_mult;
    if (inmate.commissary_balance >= smuggledCost) {
      // Try smuggled phone if rich enough
      const result = await upgradePhoneTier(inmate, 'smuggled', facility);
      if (result.success) actions.push('Bought smuggled phone');
    } else if (inmate.commissary_balance >= 15) {
      // Commissary phone time (daily rental)
      const result2 = await upgradePhoneTier(inmate, 'commissary', facility);
      if (result2.success) actions.push('Bought commissary phone time');
    }
  } else if (state.seekingPhone && inmate.phone_tier === 'commissary') {
    const { upgradePhoneTier } = await import('./engines.js');
    const smuggledCost = 200 * profile.contraband_price_mult;
    if (inmate.commissary_balance >= smuggledCost) {
      const result = await upgradePhoneTier(inmate, 'smuggled', facility);
      if (result.success) actions.push('Upgraded to smuggled phone');
    }
  }

  // Buy protection if needed and can afford
  if (state.seekingProtection && inmate.commissary_balance >= PRISON_ECONOMY.protection_cost.basic) {
    await PQ.updateInmate(inmate.id, {
      protection_level: 1,
      commissary_balance: inmate.commissary_balance - PRISON_ECONOMY.protection_cost.basic,
    });
    await PQ.recordTransaction({
      inmate_id: inmate.id, transaction_type: 'protection_payment',
      amount: PRISON_ECONOMY.protection_cost.basic, item: 'protection_basic',
    });
    actions.push('Bought basic protection');
  }

  return actions;
}

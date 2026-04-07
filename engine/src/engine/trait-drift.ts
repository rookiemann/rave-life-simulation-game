/**
 * Trait Drift Engine — characters influence each other's personality over time.
 *
 * When two entities interact, their traits drift slightly toward each other.
 * Drift is bounded: no trait can move more than +/-15 from its original spawn value.
 * Each interaction produces tiny drift (0.1-0.5 points), making it meaningful
 * only after 50+ interactions — gradual, realistic personality evolution.
 */

import { query as rawQuery, execute } from '../db/sqlite.js';

// The 11 PersonaTraits
const ALL_TRAITS = [
  'bravery', 'hotHeadedness', 'spontaneity', 'fearFactor', 'curiosity',
  'loveForTravel', 'desireToDiversify', 'ambitionLevel', 'loyalty',
  'sociability', 'paranoia',
] as const;

type TraitName = typeof ALL_TRAITS[number];

/** Maximum drift from original value in either direction */
const MAX_DRIFT = 15;

/** Base drift rate per interaction */
const BASE_DRIFT_RATE = 0.003;

/**
 * D17: Interaction intensity levels — different interactions drift traits at different speeds.
 * - casual: passing social encounters, routine business (0.003 — unchanged)
 * - significant: deals, arguments, missions together (0.015 — 5x casual)
 * - traumatic: betrayal, arrest, partner killed, near-death (instant 3-5 point shift)
 */
export type DriftIntensity = 'casual' | 'significant' | 'traumatic';

const INTENSITY_RATES: Record<DriftIntensity, number> = {
  casual: 0.003,
  significant: 0.015,
  traumatic: 0.05, // used as multiplier but traumatic has its own function
};

/** Which traits are relevant in each interaction context */
const CONTEXT_TRAITS: Record<string, TraitName[]> = {
  // Dangerous encounters shift bravery and fear
  dangerous_encounter: ['bravery', 'fearFactor', 'paranoia'],
  robbery_committed: ['bravery', 'fearFactor', 'paranoia'],
  robbery_victim: ['fearFactor', 'paranoia', 'bravery'],
  // Cop encounters make you more paranoid
  cop_encounter: ['paranoia', 'fearFactor'],
  cop_snitch_intel: ['paranoia', 'loyalty'],
  // Social interactions shift sociability and loyalty
  social_interaction: ['sociability', 'loyalty'],
  supplier_negotiation: ['ambitionLevel', 'paranoia'],
  supplier_deal: ['ambitionLevel', 'paranoia'],
  // Business deals shift ambition
  business_deal: ['ambitionLevel', 'desireToDiversify'],
  drug_sale_to_buyer: ['ambitionLevel', 'paranoia'],
  // Betrayal shifts trust and paranoia
  betrayal: ['loyalty', 'paranoia'],
  // Travel and exploration
  travel: ['loveForTravel', 'curiosity'],
  // Territory and conflict
  rival_clash: ['hotHeadedness', 'bravery', 'fearFactor'],
  rival_territory: ['hotHeadedness', 'bravery', 'fearFactor'],
  territory: ['ambitionLevel', 'hotHeadedness'],
  // Crew interactions
  crew_report: ['loyalty', 'ambitionLevel'],
  // Snitch interactions
  snitch_tip: ['paranoia', 'loyalty'],
  // Girlfriend worry
  girlfriend_worry: ['loyalty', 'fearFactor', 'sociability'],
  // Generic encounter
  generic_encounter: ['sociability', 'curiosity'],
  // General fallback
  general: ['sociability', 'loyalty', 'paranoia'],
};

export interface TraitDriftResult {
  trait: string;
  oldValue: number;
  newValue: number;
  delta: number;
}

/**
 * Apply trait drift to an agent based on interaction with another entity.
 *
 * @param agentId - The agent whose traits may drift
 * @param influencerTraits - The traits of the entity they interacted with (0-100 values)
 * @param context - What kind of interaction happened (maps to relevant traits)
 * @param interactionStrength - 0.0 to 1.0, how impactful was this interaction
 * @param intensity - D17: casual/significant/traumatic — overrides BASE_DRIFT_RATE
 * @returns Array of trait changes applied (empty if no drift)
 */
export async function applyTraitDrift(
  agentId: string,
  influencerTraits: Record<string, number>,
  context: string,
  interactionStrength: number = 0.5,
  intensity: DriftIntensity = 'casual',
): Promise<TraitDriftResult[]> {
  if (interactionStrength <= 0) return [];

  // 1. Load agent's current state and original traits
  const rows = await rawQuery<any>(
    'SELECT agent_state, original_traits FROM agents WHERE id = ?',
    [agentId]
  );
  if (rows.length === 0) return [];

  const agentState = rows[0].agent_state ? JSON.parse(rows[0].agent_state) : {};
  const currentTraits = agentState?.persona?.traits ?? agentState?.traits;
  if (!currentTraits) return [];

  let originalTraits = rows[0].original_traits
    ? (typeof rows[0].original_traits === 'string' ? JSON.parse(rows[0].original_traits) : rows[0].original_traits)
    : null;

  // If no original_traits saved yet, save current as original
  if (!originalTraits) {
    originalTraits = { ...currentTraits };
    await execute(
      'UPDATE agents SET original_traits = ? WHERE id = ?',
      [JSON.stringify(originalTraits), agentId]
    );
  }

  // 2. Determine which traits are relevant to this context
  const relevantTraits = CONTEXT_TRAITS[context] ?? CONTEXT_TRAITS.general;

  // 3. Apply drift for each relevant trait
  const results: TraitDriftResult[] = [];

  for (const trait of relevantTraits) {
    const myValue = currentTraits[trait];
    const theirValue = influencerTraits[trait];
    const originalValue = originalTraits[trait];

    if (myValue === undefined || theirValue === undefined || originalValue === undefined) continue;

    // D17: Drift toward influencer's value — rate scales with intensity
    const driftRate = INTENSITY_RATES[intensity] ?? BASE_DRIFT_RATE;
    const rawDrift = (theirValue - myValue) * interactionStrength * driftRate;

    if (Math.abs(rawDrift) < 0.01) continue; // negligible

    // Clamp: can't drift more than MAX_DRIFT from original
    let newValue = myValue + rawDrift;
    newValue = Math.max(originalValue - MAX_DRIFT, Math.min(originalValue + MAX_DRIFT, newValue));
    newValue = Math.max(0, Math.min(100, newValue)); // absolute bounds
    newValue = Math.round(newValue * 100) / 100; // 2 decimal precision

    if (newValue === myValue) continue;

    currentTraits[trait] = newValue;
    results.push({
      trait,
      oldValue: myValue,
      newValue,
      delta: newValue - myValue,
    });
  }

  // 4. Persist updated traits
  if (results.length > 0) {
    if (agentState.persona?.traits) {
      agentState.persona.traits = currentTraits;
    } else if (agentState.traits) {
      agentState.traits = currentTraits;
    }
    await execute(
      'UPDATE agents SET agent_state = ? WHERE id = ?',
      [JSON.stringify(agentState), agentId]
    );
  }

  return results;
}

/**
 * Apply trait drift to a player (AI dealer) based on interaction.
 */
export async function applyPlayerTraitDrift(
  playerId: string,
  influencerTraits: Record<string, number>,
  context: string,
  interactionStrength: number = 0.5,
  intensity: DriftIntensity = 'casual',
): Promise<TraitDriftResult[]> {
  if (interactionStrength <= 0) return [];

  const rows = await rawQuery<any>(
    'SELECT ai_state FROM players WHERE id = ?',
    [playerId]
  );
  if (rows.length === 0) return [];

  const aiState = rows[0].ai_state ? JSON.parse(rows[0].ai_state) : {};
  const currentTraits = aiState?.persona?.traits;
  if (!currentTraits) return [];

  // Players store original traits in ai_state.originalTraits
  let originalTraits = aiState.originalTraits;
  if (!originalTraits) {
    originalTraits = { ...currentTraits };
    aiState.originalTraits = originalTraits;
  }

  const relevantTraits = CONTEXT_TRAITS[context] ?? CONTEXT_TRAITS.general;
  const results: TraitDriftResult[] = [];
  const driftRate = INTENSITY_RATES[intensity] ?? BASE_DRIFT_RATE;

  for (const trait of relevantTraits) {
    const myValue = currentTraits[trait];
    const theirValue = influencerTraits[trait];
    const originalValue = originalTraits[trait];

    if (myValue === undefined || theirValue === undefined || originalValue === undefined) continue;

    const rawDrift = (theirValue - myValue) * interactionStrength * driftRate;
    if (Math.abs(rawDrift) < 0.01) continue;

    let newValue = myValue + rawDrift;
    newValue = Math.max(originalValue - MAX_DRIFT, Math.min(originalValue + MAX_DRIFT, newValue));
    newValue = Math.max(0, Math.min(100, newValue));
    newValue = Math.round(newValue * 100) / 100;

    if (newValue === myValue) continue;

    currentTraits[trait] = newValue;
    results.push({ trait, oldValue: myValue, newValue, delta: newValue - myValue });
  }

  if (results.length > 0) {
    await execute(
      'UPDATE players SET ai_state = ? WHERE id = ?',
      [JSON.stringify(aiState), playerId]
    );
  }

  return results;
}

/**
 * D17: Traumatic drift — instant 3-5 point shift for extreme events.
 * Bypasses gradual per-interaction rate. Respects ±15 bound from original.
 *
 * @param agentId - The agent whose traits shift traumatically
 * @param context - What happened (maps to relevant traits)
 * @param direction - 'toward_extreme' pushes traits further from 50, 'toward_center' pulls toward 50
 */
export async function traumaticDrift(
  agentId: string,
  context: string,
  direction: 'toward_extreme' | 'toward_center' = 'toward_extreme',
): Promise<TraitDriftResult[]> {
  const rows = await rawQuery<any>(
    'SELECT agent_state, original_traits FROM agents WHERE id = ?',
    [agentId]
  );
  if (rows.length === 0) return [];

  const agentState = rows[0].agent_state ? JSON.parse(rows[0].agent_state) : {};
  const currentTraits = agentState?.persona?.traits ?? agentState?.traits;
  if (!currentTraits) return [];

  let originalTraits = rows[0].original_traits
    ? (typeof rows[0].original_traits === 'string' ? JSON.parse(rows[0].original_traits) : rows[0].original_traits)
    : null;

  if (!originalTraits) {
    originalTraits = { ...currentTraits };
    await execute('UPDATE agents SET original_traits = ? WHERE id = ?', [JSON.stringify(originalTraits), agentId]);
  }

  const relevantTraits = CONTEXT_TRAITS[context] ?? CONTEXT_TRAITS.general;
  const results: TraitDriftResult[] = [];
  const shift = 3 + Math.floor(Math.random() * 3); // 3-5 points

  for (const trait of relevantTraits) {
    const myValue = currentTraits[trait];
    const originalValue = originalTraits[trait];
    if (myValue === undefined || originalValue === undefined) continue;

    // Direction: push away from center (50) or pull toward it
    let delta: number;
    if (direction === 'toward_extreme') {
      delta = myValue >= 50 ? shift : -shift;
    } else {
      delta = myValue >= 50 ? -shift : shift;
    }

    let newValue = myValue + delta;
    newValue = Math.max(originalValue - MAX_DRIFT, Math.min(originalValue + MAX_DRIFT, newValue));
    newValue = Math.max(0, Math.min(100, newValue));
    newValue = Math.round(newValue * 100) / 100;

    if (newValue === myValue) continue;

    currentTraits[trait] = newValue;
    results.push({ trait, oldValue: myValue, newValue, delta: newValue - myValue });
  }

  if (results.length > 0) {
    if (agentState.persona?.traits) {
      agentState.persona.traits = currentTraits;
    } else if (agentState.traits) {
      agentState.traits = currentTraits;
    }
    await execute('UPDATE agents SET agent_state = ? WHERE id = ?', [JSON.stringify(agentState), agentId]);
  }

  return results;
}

/**
 * Brain system shared types — persona traits, notebooks, AI dealer slots, lineage.
 *
 * These types are role-agnostic. Cops, suppliers, and other agents can use
 * the same persona/planning infrastructure. The src/brain/ directory is not
 * dealer-specific.
 */

// ════════════════════════════════════════════════════════════
// PERSONA TRAITS
// ════════════════════════════════════════════════════════════

export interface PersonaTraits {
  bravery: number;           // 0-100: cowardly -> fearless
  hotHeadedness: number;     // 0-100: calm -> explosive
  spontaneity: number;       // 0-100: methodical -> impulsive
  fearFactor: number;        // 0-100: reckless -> paranoid
  curiosity: number;         // 0-100: stay-put -> explorer
  loveForTravel: number;     // 0-100: homebody -> nomadic
  desireToDiversify: number; // 0-100: specialist -> generalist
  ambitionLevel: number;     // 0-100: content -> ruthless climber
  loyalty: number;           // 0-100: "baked-in trouble" -> fiercely loyal
  sociability: number;       // 0-100: loner -> seeks connections
  paranoia: number;          // 0-100: trusting -> deeply suspicious
}

export const TRAIT_KEYS: (keyof PersonaTraits)[] = [
  'bravery', 'hotHeadedness', 'spontaneity', 'fearFactor',
  'curiosity', 'loveForTravel', 'desireToDiversify', 'ambitionLevel',
  'loyalty', 'sociability', 'paranoia',
];

// ════════════════════════════════════════════════════════════
// AMBITIONS
// ════════════════════════════════════════════════════════════

export type Ambition = 'money' | 'power' | 'territory' | 'connections'
  | 'reputation' | 'safety' | 'revenge' | 'family_legacy';

export const ALL_AMBITIONS: Ambition[] = [
  'money', 'power', 'territory', 'connections',
  'reputation', 'safety', 'revenge', 'family_legacy',
];

// ════════════════════════════════════════════════════════════
// PERSONA PROFILE
// ════════════════════════════════════════════════════════════

export interface PersonaProfile {
  traits: PersonaTraits;
  rankedAmbitions: Ambition[];
  paragraph: string;         // Generated prose for LLM prompts
  strategyHint: string;      // Maps to existing player-ai.ts strategies
}

// ════════════════════════════════════════════════════════════
// NOTEBOOK / PLANNING
// ════════════════════════════════════════════════════════════

/** @deprecated Use StrategicNotebook instead. Kept for migration compat. */
export interface NotebookEntry {
  id: string;
  createdAt: number;         // virtual timestamp
  expiresAt: number;
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  plan: string;              // "Buy 200 ecstasy in Amsterdam, fly to NYC to sell"
  steps: string[];
  currentStep: number;
  stepStuckTicks?: number;   // ticks current step has been stuck; auto-skip at 100
  status: 'active' | 'stale' | 'completed' | 'abandoned';
  contextHash: string;       // detect staleness when world changes
}

// ════════════════════════════════════════════════════════════
// STRATEGIC NOTEBOOK (v2) — observations + intents, not steps
// ════════════════════════════════════════════════════════════

export type ObservationCategory = 'market' | 'threat' | 'opportunity' | 'social' | 'survival' | 'territorial';
export type ObservationSource = 'robbery' | 'intel' | 'price_check' | 'arrest' | 'sale' | 'buy' | 'reflection'
  | 'crew_loss' | 'connection_burned' | 'city_arrival' | 'addiction' | 'death_risk' | 'production' | 'event';

export interface StrategicObservation {
  id: string;
  createdAt: number;
  category: ObservationCategory;
  text: string;              // "Cocaine $12 in Medellin, $55 in Detroit. Huge margin."
  relevantCity?: string;
  relevantDrug?: string;
  importance: number;        // 1-10, decays over time
  sourceEvent?: ObservationSource;
  expiresAt: number;
}

export interface StrategicIntent {
  id: string;
  createdAt: number;
  text: string;              // "Build muscle crew before next buy run"
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  status: 'active' | 'superseded' | 'achieved';
  relatedObservations: string[];
  expiresAt: number;
}

export interface StrategicNotebook {
  observations: StrategicObservation[];  // max 8
  intents: StrategicIntent[];            // max 3
}

export const MAX_OBSERVATIONS = 8;
export const MAX_INTENTS = 3;

// ════════════════════════════════════════════════════════════
// AI DEALER SLOTS
// ════════════════════════════════════════════════════════════

export type AchievementTier = 'street' | 'mid_level' | 'established' | 'kingpin';

export interface AIDealerSlot {
  slotIndex: number;         // 0-9
  playerId: string | null;
  personaProfile: PersonaProfile | null;
  lineageId: string | null;
  spawnedAt: number | null;
  diedAt: number | null;
  deathCause: string | null;
  respawnAt: number | null;
  achievementTier: AchievementTier;
}

// ════════════════════════════════════════════════════════════
// LINEAGE
// ════════════════════════════════════════════════════════════

export type LineageRelationship = 'fresh' | 'younger_sibling' | 'cousin' | 'protege' | 'child';

export interface LineageRecord {
  id: string;
  dynastyId: string;
  generation: number;
  predecessorPlayerId: string | null;
  predecessorName: string | null;
  relationship: LineageRelationship;
  inheritedCity: string | null;
  inheritedConnections: number;
  legacyAwareness: string;   // prose for LLM prompt
}

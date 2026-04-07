/**
 * Type-Trait Overlays — maps PersonaTraits to type-specific attributes.
 *
 * Every character in the game gets the same 11 core PersonaTraits.
 * This module defines:
 *   1. Trait constraints per type (cops are brave, companions are loyal, etc.)
 *   2. Derived attributes per type (cop.discipline = loyalty, girlfriend.jealousy = paranoia, etc.)
 *
 * The core traits ARE the character. Derived attributes are just
 * convenient lenses for type-specific code to read.
 */

import type { PersonaTraits } from './types.js';
import type { TraitConstraints } from './persona-engine.js';
import type { AgentType } from '../config/agents.js';

// ════════════════════════════════════════════════════════════
// TYPE-SPECIFIC TRAIT CONSTRAINTS
// ════════════════════════════════════════════════════════════

/**
 * Default trait constraints per agent type.
 * These bias the trait roll so cops feel like cops, etc.
 * All values are still random within the constraint range.
 */
export function getTypeTraitConstraints(agentType: AgentType): TraitConstraints {
  switch (agentType) {
    case 'cop':
      return {
        pinned: {
          loyalty: 55 + Math.floor(Math.random() * 35),        // 55-90: discipline
          bravery: 50 + Math.floor(Math.random() * 40),         // 50-90: will confront
          paranoia: 40 + Math.floor(Math.random() * 40),        // 40-80: suspicious
          ambitionLevel: 30 + Math.floor(Math.random() * 50),   // 30-80: career drive
          hotHeadedness: 10 + Math.floor(Math.random() * 50),   // 10-60: varies
        },
        maxDeviation: 15,
        minFloor: 10,
        maxCeiling: 95,
      };

    case 'snitch':
      return {
        pinned: {
          loyalty: 10 + Math.floor(Math.random() * 30),         // 10-40: unreliable
          fearFactor: 50 + Math.floor(Math.random() * 40),      // 50-90: scared
          paranoia: 60 + Math.floor(Math.random() * 30),        // 60-90: always watching
          sociability: 50 + Math.floor(Math.random() * 30),     // 50-80: needs contacts
          ambitionLevel: 20 + Math.floor(Math.random() * 30),   // 20-50: survival focus
        },
        maxDeviation: 15,
        minFloor: 5,
        maxCeiling: 95,
      };

    case 'crime_boss':
      return {
        pinned: {
          bravery: 50 + Math.floor(Math.random() * 40),         // 50-90: commands respect
          ambitionLevel: 60 + Math.floor(Math.random() * 30),   // 60-90: power-driven
          hotHeadedness: 20 + Math.floor(Math.random() * 40),   // 20-60: calculated
          paranoia: 40 + Math.floor(Math.random() * 30),        // 40-70: always watching
          loyalty: 30 + Math.floor(Math.random() * 30),         // 30-60: to their own org
        },
        maxDeviation: 15,
        minFloor: 10,
        maxCeiling: 95,
      };

    case 'girlfriend':
      return {
        pinned: {
          sociability: 50 + Math.floor(Math.random() * 40),     // 50-90: social
          loyalty: 30 + Math.floor(Math.random() * 50),         // 30-80: varies widely
          fearFactor: 30 + Math.floor(Math.random() * 50),      // 30-80: worry factor
          paranoia: 20 + Math.floor(Math.random() * 50),        // 20-70: jealousy base
        },
        maxDeviation: 20,
        minFloor: 10,
        maxCeiling: 95,
      };

    // Per-tier girlfriend constraints (used by venue-based spawner)
    case 'girlfriend_tier_1' as any:
      return {
        pinned: {
          sociability: 45 + Math.floor(Math.random() * 35),     // 45-80
          loyalty: 25 + Math.floor(Math.random() * 30),          // 25-55
          fearFactor: 35 + Math.floor(Math.random() * 40),       // 35-75
          paranoia: 15 + Math.floor(Math.random() * 35),         // 15-50
        },
        maxDeviation: 20,
        minFloor: 10,
        maxCeiling: 80,
      };

    case 'girlfriend_tier_2' as any:
      return {
        pinned: {
          sociability: 50 + Math.floor(Math.random() * 35),     // 50-85
          loyalty: 30 + Math.floor(Math.random() * 30),          // 30-60
          fearFactor: 30 + Math.floor(Math.random() * 40),       // 30-70
          paranoia: 20 + Math.floor(Math.random() * 40),         // 20-60
        },
        maxDeviation: 18,
        minFloor: 15,
        maxCeiling: 85,
      };

    case 'girlfriend_tier_3' as any:
      return {
        pinned: {
          sociability: 40 + Math.floor(Math.random() * 35),     // 40-75
          loyalty: 35 + Math.floor(Math.random() * 30),          // 35-65
          fearFactor: 25 + Math.floor(Math.random() * 35),       // 25-60
          paranoia: 25 + Math.floor(Math.random() * 40),         // 25-65
        },
        maxDeviation: 15,
        minFloor: 20,
        maxCeiling: 90,
      };

    case 'girlfriend_tier_4' as any:
      return {
        pinned: {
          sociability: 35 + Math.floor(Math.random() * 35),     // 35-70
          loyalty: 40 + Math.floor(Math.random() * 30),          // 40-70
          fearFactor: 20 + Math.floor(Math.random() * 30),       // 20-50
          paranoia: 30 + Math.floor(Math.random() * 40),         // 30-70
        },
        maxDeviation: 12,
        minFloor: 25,
        maxCeiling: 95,
      };

    case 'lawyer':
      return {
        pinned: {
          ambitionLevel: 50 + Math.floor(Math.random() * 40),   // 50-90: career driven
          loyalty: 30 + Math.floor(Math.random() * 30),         // 30-60: professional, not personal
          fearFactor: 20 + Math.floor(Math.random() * 30),      // 20-50: composed
          sociability: 40 + Math.floor(Math.random() * 40),     // 40-80: networking
          paranoia: 40 + Math.floor(Math.random() * 30),        // 40-70: careful
        },
        maxDeviation: 15,
        minFloor: 15,
        maxCeiling: 90,
      };

    case 'supplier':
      return {
        pinned: {
          paranoia: 50 + Math.floor(Math.random() * 40),        // 50-90: cautious
          ambitionLevel: 40 + Math.floor(Math.random() * 40),   // 40-80: business minded
          loyalty: 30 + Math.floor(Math.random() * 30),         // 30-60: business, not friendship
          fearFactor: 30 + Math.floor(Math.random() * 40),      // 30-70: risk aware
          sociability: 20 + Math.floor(Math.random() * 30),     // 20-50: selective
        },
        maxDeviation: 15,
        minFloor: 10,
        maxCeiling: 95,
      };

    case 'family':
      return {
        pinned: {
          loyalty: 60 + Math.floor(Math.random() * 30),         // 60-90: family bond
          fearFactor: 50 + Math.floor(Math.random() * 40),      // 50-90: worry about loved one
          sociability: 40 + Math.floor(Math.random() * 30),     // 40-70: family circle
          ambitionLevel: 10 + Math.floor(Math.random() * 30),   // 10-40: wants normalcy
          paranoia: 30 + Math.floor(Math.random() * 40),        // 30-70: senses danger
        },
        maxDeviation: 15,
        minFloor: 5,
        maxCeiling: 95,
      };

    case 'companion':
      return {
        pinned: {
          loyalty: 60 + Math.floor(Math.random() * 30),         // 60-90: right-hand
          sociability: 50 + Math.floor(Math.random() * 30),     // 50-80: social
          paranoia: 30 + Math.floor(Math.random() * 30),        // 30-60: moderate
          bravery: 40 + Math.floor(Math.random() * 40),         // 40-80: decent courage
          ambitionLevel: 30 + Math.floor(Math.random() * 30),   // 30-60: follower, not leader
        },
        maxDeviation: 10,
        minFloor: 10,
        maxCeiling: 90,
      };

    case 'crew_member':
      return {
        pinned: {
          loyalty: 30 + Math.floor(Math.random() * 40),         // 30-70: earnable
          bravery: 30 + Math.floor(Math.random() * 40),         // 30-70: varies
          ambitionLevel: 20 + Math.floor(Math.random() * 50),   // 20-70: some want to rise
        },
        maxDeviation: 20,
        minFloor: 10,
        maxCeiling: 90,
      };

    case 'hitman':
      return {
        pinned: {
          bravery: 70 + Math.floor(Math.random() * 25),         // 70-95: ice cold
          loyalty: 15 + Math.floor(Math.random() * 25),         // 15-40: mercenary
          hotHeadedness: 5 + Math.floor(Math.random() * 25),    // 5-30: patient
          paranoia: 50 + Math.floor(Math.random() * 30),        // 50-80: professional paranoia
          fearFactor: 5 + Math.floor(Math.random() * 20),       // 5-25: nerves of steel
          ambitionLevel: 30 + Math.floor(Math.random() * 30),   // 30-60: does the job
        },
        maxDeviation: 10,
        minFloor: 5,
        maxCeiling: 95,
      };

    case 'chemical_supplier':
      return {
        pinned: {
          paranoia: 50 + Math.floor(Math.random() * 35),        // 50-85: very careful
          curiosity: 60 + Math.floor(Math.random() * 30),       // 60-90: scientific mind
          loyalty: 30 + Math.floor(Math.random() * 30),         // 30-60: business
          ambitionLevel: 30 + Math.floor(Math.random() * 30),   // 30-60: moderate
          fearFactor: 40 + Math.floor(Math.random() * 30),      // 40-70: risk aware
        },
        maxDeviation: 15,
        minFloor: 10,
        maxCeiling: 95,
      };

    case 'corrupt_vet':
      return {
        pinned: {
          fearFactor: 55 + Math.floor(Math.random() * 35),      // 55-90: nervous
          loyalty: 30 + Math.floor(Math.random() * 30),         // 30-60: needs money
          curiosity: 50 + Math.floor(Math.random() * 30),       // 50-80: medical knowledge
          paranoia: 50 + Math.floor(Math.random() * 30),        // 50-80: scared of license loss
          spontaneity: 20 + Math.floor(Math.random() * 30),     // 20-50: methodical
        },
        maxDeviation: 15,
        minFloor: 10,
        maxCeiling: 95,
      };

    case 'corrupt_doctor':
      return {
        pinned: {
          sociability: 55 + Math.floor(Math.random() * 35),     // 55-90: charming
          fearFactor: 40 + Math.floor(Math.random() * 40),      // 40-80: DEA fear
          ambitionLevel: 50 + Math.floor(Math.random() * 30),   // 50-80: lifestyle driven
          loyalty: 20 + Math.floor(Math.random() * 30),         // 20-50: self-serving
          paranoia: 40 + Math.floor(Math.random() * 30),        // 40-70: watching for flags
        },
        maxDeviation: 15,
        minFloor: 10,
        maxCeiling: 95,
      };

    default:
      return {}; // unconstrained random traits
  }
}

// ════════════════════════════════════════════════════════════
// DERIVED ATTRIBUTES — type-specific lenses on core traits
// ════════════════════════════════════════════════════════════

/**
 * Cop-specific attributes derived from PersonaTraits.
 * These are convenience values — the traits themselves drive LLM decisions.
 */
export interface CopDerivedAttributes {
  discipline: number;       // loyalty: follows rules vs corrupt
  corruption: number;       // 100 - loyalty: willingness to bend
  aggression: number;       // hotHeadedness: force escalation
  thoroughness: number;     // paranoia: investigation depth
  careerDrive: number;      // ambitionLevel: promotion hunger
}

export function deriveCopAttributes(traits: PersonaTraits): CopDerivedAttributes {
  return {
    discipline: traits.loyalty,
    corruption: Math.max(0, 100 - traits.loyalty),
    aggression: traits.hotHeadedness,
    thoroughness: traits.paranoia,
    careerDrive: traits.ambitionLevel,
  };
}

/**
 * Girlfriend-specific attributes derived from PersonaTraits.
 */
export interface GirlfriendDerivedAttributes {
  jealousy: number;         // paranoia: possessiveness
  discretion: number;       // 100 - sociability: keeps secrets
  worry: number;            // fearFactor: concern about partner
  looks: number;            // standalone roll, not trait-derived
  loyalty_base: number;     // loyalty: ride-or-die factor
}

export function deriveGirlfriendAttributes(traits: PersonaTraits): GirlfriendDerivedAttributes {
  return {
    jealousy: traits.paranoia,
    discretion: Math.max(10, 100 - traits.sociability),
    worry: traits.fearFactor,
    looks: 30 + Math.floor(Math.random() * 65), // 30-95: standalone
    loyalty_base: traits.loyalty,
  };
}

/**
 * Crew member attributes derived from PersonaTraits.
 */
export interface CrewDerivedAttributes {
  quality: 'low' | 'mid' | 'high';
  skill_level: number;
  loyalty_base: number;
  ambition: number;
  reliability: number;
  discretion: number;
}

export function deriveCrewAttributes(traits: PersonaTraits): CrewDerivedAttributes {
  // Quality derived from overall trait strength
  const avgTraitStr = (traits.bravery + traits.loyalty + traits.ambitionLevel) / 3;
  const quality = avgTraitStr >= 65 ? 'high' : avgTraitStr >= 40 ? 'mid' : 'low';

  return {
    quality,
    skill_level: Math.round(traits.bravery * 0.3 + traits.ambitionLevel * 0.3 + traits.curiosity * 0.2 + Math.random() * 20),
    loyalty_base: traits.loyalty,
    ambition: traits.ambitionLevel,
    reliability: Math.round(100 - traits.spontaneity * 0.5 - traits.hotHeadedness * 0.3 + traits.loyalty * 0.2),
    discretion: Math.round(traits.paranoia * 0.5 + (100 - traits.sociability) * 0.3 + traits.fearFactor * 0.2),
  };
}

/**
 * Supplier attributes derived from PersonaTraits.
 */
export interface SupplierDerivedAttributes {
  reliability: number;
  strictness: number;       // paranoia: how strict on heat cutoffs
  generosity: number;       // 100 - ambitionLevel: willingness to give discounts
  businessSavvy: number;
}

export function deriveSupplierAttributes(traits: PersonaTraits): SupplierDerivedAttributes {
  return {
    reliability: Math.round(traits.loyalty * 0.4 + (100 - traits.spontaneity) * 0.3 + (100 - traits.hotHeadedness) * 0.3),
    strictness: traits.paranoia,
    generosity: Math.max(10, Math.round(100 - traits.ambitionLevel * 0.6 - traits.paranoia * 0.2)),
    businessSavvy: Math.round(traits.ambitionLevel * 0.4 + traits.curiosity * 0.3 + traits.paranoia * 0.3),
  };
}

/**
 * Hitman attributes derived from PersonaTraits.
 */
export interface HitmanDerivedAttributes {
  precision: number;        // paranoia: planning thoroughness
  patience: number;         // 100 - hotHeadedness: wait for the shot
  professionalism: number;  // composite
  priceFloor: number;       // ambitionLevel-based minimum fee
}

export function deriveHitmanAttributes(traits: PersonaTraits): HitmanDerivedAttributes {
  return {
    precision: Math.round(traits.paranoia * 0.5 + (100 - traits.spontaneity) * 0.3 + traits.bravery * 0.2),
    patience: Math.max(10, 100 - traits.hotHeadedness),
    professionalism: Math.round(traits.bravery * 0.3 + traits.paranoia * 0.3 + (100 - traits.hotHeadedness) * 0.2 + (100 - traits.sociability) * 0.2),
    priceFloor: 5000 + Math.round(traits.ambitionLevel * 100),
  };
}

/**
 * Production supplier attributes derived from PersonaTraits.
 * Used for chemical_supplier, corrupt_vet, corrupt_doctor.
 */
export interface ProductionDerivedAttributes {
  skillLevel: number;       // curiosity + ambition composite
  nervousness: number;      // fearFactor: affects availability
  greed: number;            // ambitionLevel: pricing
  discretion: number;       // paranoia: security level
}

export function deriveProductionAttributes(traits: PersonaTraits): ProductionDerivedAttributes {
  return {
    skillLevel: Math.round(70 + traits.curiosity * 0.15 + traits.ambitionLevel * 0.1),
    nervousness: traits.fearFactor,
    greed: traits.ambitionLevel,
    discretion: Math.round(traits.paranoia * 0.6 + (100 - traits.sociability) * 0.4),
  };
}

/**
 * Snitch attributes derived from PersonaTraits.
 */
export interface SnitchDerivedAttributes {
  selfPreservation: number; // fearFactor: how easily scared into talking
  coverSkill: number;       // paranoia: how well they hide snitching
  infoQuality: number;      // sociability + curiosity: how much they know
  flipThreshold: number;    // loyalty: how much pressure before they flip
}

export function deriveSnitchAttributes(traits: PersonaTraits): SnitchDerivedAttributes {
  return {
    selfPreservation: traits.fearFactor,
    coverSkill: traits.paranoia,
    infoQuality: Math.round(traits.sociability * 0.5 + traits.curiosity * 0.5),
    flipThreshold: traits.loyalty,
  };
}

/**
 * Family member attributes derived from PersonaTraits.
 */
export interface FamilyDerivedAttributes {
  worryLevel: number;       // fearFactor: how much they stress
  confrontChance: number;   // bravery + hotHeadedness: will they confront
  reportThreshold: number;  // loyalty inverted: when they go to authorities
}

export function deriveFamilyAttributes(traits: PersonaTraits): FamilyDerivedAttributes {
  return {
    worryLevel: traits.fearFactor,
    confrontChance: Math.round(traits.bravery * 0.5 + traits.hotHeadedness * 0.3 + traits.loyalty * 0.2),
    reportThreshold: Math.max(10, Math.round(100 - traits.loyalty * 0.7 - traits.fearFactor * 0.2)),
  };
}

// ════════════════════════════════════════════════════════════
// MASTER DERIVE FUNCTION
// ════════════════════════════════════════════════════════════

export type DerivedAttributes =
  | { type: 'cop'; attrs: CopDerivedAttributes }
  | { type: 'snitch'; attrs: SnitchDerivedAttributes }
  | { type: 'crime_boss'; attrs: SupplierDerivedAttributes }
  | { type: 'girlfriend'; attrs: GirlfriendDerivedAttributes }
  | { type: 'lawyer'; attrs: Record<string, number> }
  | { type: 'supplier'; attrs: SupplierDerivedAttributes }
  | { type: 'family'; attrs: FamilyDerivedAttributes }
  | { type: 'companion'; attrs: CrewDerivedAttributes }
  | { type: 'crew_member'; attrs: CrewDerivedAttributes }
  | { type: 'hitman'; attrs: HitmanDerivedAttributes }
  | { type: 'chemical_supplier'; attrs: ProductionDerivedAttributes }
  | { type: 'corrupt_vet'; attrs: ProductionDerivedAttributes }
  | { type: 'corrupt_doctor'; attrs: ProductionDerivedAttributes };

/**
 * Derive type-specific attributes from core PersonaTraits.
 */
export function deriveAttributes(agentType: AgentType, traits: PersonaTraits): DerivedAttributes {
  switch (agentType) {
    case 'cop': return { type: 'cop', attrs: deriveCopAttributes(traits) };
    case 'snitch': return { type: 'snitch', attrs: deriveSnitchAttributes(traits) };
    case 'crime_boss': return { type: 'crime_boss', attrs: deriveSupplierAttributes(traits) };
    case 'girlfriend': return { type: 'girlfriend', attrs: deriveGirlfriendAttributes(traits) };
    case 'lawyer': return { type: 'lawyer', attrs: {
      feeRate: 1000 + Math.round(traits.ambitionLevel * 40),
      successRate: Math.round(50 + traits.ambitionLevel * 0.3 + traits.paranoia * 0.2),
    }};
    case 'supplier': return { type: 'supplier', attrs: deriveSupplierAttributes(traits) };
    case 'family': return { type: 'family', attrs: deriveFamilyAttributes(traits) };
    case 'companion': return { type: 'companion', attrs: deriveCrewAttributes(traits) };
    case 'crew_member': return { type: 'crew_member', attrs: deriveCrewAttributes(traits) };
    case 'hitman': return { type: 'hitman', attrs: deriveHitmanAttributes(traits) };
    case 'chemical_supplier': return { type: 'chemical_supplier', attrs: deriveProductionAttributes(traits) };
    case 'corrupt_vet': return { type: 'corrupt_vet', attrs: deriveProductionAttributes(traits) };
    case 'corrupt_doctor': return { type: 'corrupt_doctor', attrs: deriveProductionAttributes(traits) };
    default: return { type: agentType, attrs: deriveCrewAttributes(traits) };
  }
}

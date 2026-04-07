/**
 * Connection System Configuration
 * Trust thresholds, formation rules, and penalty settings
 * for the unified connection layer.
 */

import type { ConnectionType } from '../db/models.js';

// ── Trust Thresholds Per Connection Type ───────────────────

export interface TrustThresholds {
  burn_at: number;      // connection burns below this
  cold_at: number;      // goes cold below this
  warm_at: number;      // considered warm above this
  loyal_at: number;     // fully loyal above this
  initial: number;      // starting trust score
}

export const TRUST_THRESHOLDS: Record<ConnectionType, TrustThresholds> = {
  supplier:        { burn_at: -50, cold_at: -20, warm_at: 20, loyal_at: 60, initial: 10 },
  buyer:           { burn_at: -40, cold_at: -15, warm_at: 15, loyal_at: 50, initial: 5 },
  crew:            { burn_at: -30, cold_at: -10, warm_at: 25, loyal_at: 60, initial: 10 },
  lawyer:          { burn_at: -60, cold_at: -30, warm_at: 10, loyal_at: 40, initial: -5 },
  cop:             { burn_at: -80, cold_at: -50, warm_at: -20, loyal_at: 0, initial: -40 },
  corrupt_cop:     { burn_at: -40, cold_at: -15, warm_at: 20, loyal_at: 50, initial: -10 },
  girlfriend:      { burn_at: -30, cold_at: -10, warm_at: 30, loyal_at: 70, initial: 15 },
  hitman:          { burn_at: -50, cold_at: -25, warm_at: 15, loyal_at: 45, initial: -5 },
  snitch:          { burn_at: -20, cold_at: -5, warm_at: 10, loyal_at: 30, initial: 0 },
  family:          { burn_at: -70, cold_at: -40, warm_at: 20, loyal_at: 60, initial: 30 },
  companion:       { burn_at: -30, cold_at: -10, warm_at: 25, loyal_at: 60, initial: 15 },
  parole_officer:  { burn_at: -60, cold_at: -30, warm_at: 10, loyal_at: 40, initial: -20 },
  public_defender: { burn_at: -50, cold_at: -25, warm_at: 10, loyal_at: 35, initial: -10 },
  informant:       { burn_at: -30, cold_at: -10, warm_at: 15, loyal_at: 40, initial: 0 },
  civilian:          { burn_at: -40, cold_at: -15, warm_at: 10, loyal_at: 30, initial: 0 },
  chemical_supplier: { burn_at: -50, cold_at: -20, warm_at: 20, loyal_at: 55, initial: -5 },
  corrupt_vet:       { burn_at: -40, cold_at: -15, warm_at: 15, loyal_at: 50, initial: -5 },
  corrupt_doctor:    { burn_at: -40, cold_at: -15, warm_at: 20, loyal_at: 50, initial: 0 },
};

// ── Introduction System ───────────────────────────────────

export const INTRODUCTION = {
  /** Minimum trust the introducer must have with the target */
  min_introducer_trust: 30,
  /** Initial trust granted to the introduced person */
  introduced_initial_trust: 10,
  /** Trust bonus the introducer gets for vouching */
  vouch_bonus: 5,
  /** Trust penalty on introducer when introduced person burns the target */
  vouch_broken_penalty: -15,
  /** Chance the target retaliates against introducer when vouch broken */
  retaliation_chance: 0.30,
  /** Chance the burned party snitches when vouch broken */
  snitch_chance: 0.15,
} as const;

// ── Bypass Detection ──────────────────────────────────────

export const BYPASS = {
  /** Trust penalty on the bypassed connection */
  trust_penalty: -20,
  /** Memory importance for bypass events */
  memory_importance: 8,
  /** Chance bypassed party retaliates (cascade) */
  retaliation_chance: 0.40,
  /** Chance bypassed party snitches to cops */
  snitch_chance: 0.20,
} as const;

// ── Connection Formation ──────────────────────────────────

/** Chance of encountering a new connection per tick, by ring level */
export const FORMATION_CHANCE_BY_RING: Record<string, number> = {
  'street':        0.02,
  'city':          0.03,
  'faction':       0.05,
  'cross_faction': 0.07,
  'source':        0.10,
};

/** Connection types that can form via reputation attraction, by ring */
export const REPUTATION_ATTRACTION: Record<string, ConnectionType[]> = {
  'street':        ['civilian', 'girlfriend'],
  'city':          ['civilian', 'buyer', 'corrupt_doctor', 'chemical_supplier', 'girlfriend'],
  'faction':       ['lawyer', 'corrupt_cop', 'girlfriend', 'chemical_supplier', 'corrupt_vet'],
  'cross_faction': ['lawyer', 'corrupt_cop', 'hitman', 'girlfriend', 'corrupt_vet'],
  'source':        ['lawyer', 'corrupt_cop', 'hitman', 'girlfriend', 'informant', 'chemical_supplier', 'corrupt_vet', 'corrupt_doctor'],
};

// ── Trust Decay ───────────────────────────────────────────

export const TRUST_DECAY = {
  /** Per-tick decay for positive trust (moves toward 0) — only after grace period */
  positive_rate: 0.002,   // Reduced from 0.005 — connections last longer
  /** Per-tick decay for negative trust (moves toward 0) */
  negative_rate: 0.002,   // Reduced from 0.003
  /** Trust below which a connection goes dormant from inactivity */
  dormant_threshold: -15,
  /** Ticks without interaction before decay starts (grace period) */
  dormant_inactivity_ticks: 28800,  // ~10 days of 30s ticks (was 672 = 1 week). Chris: "shouldn't start cooling down until about 10 days"
} as const;

// ── Trust Score Bounds ────────────────────────────────────

export const TRUST_MIN = -100;
export const TRUST_MAX = 100;

/** Clamp trust to valid range */
export function clampTrust(value: number): number {
  return Math.max(TRUST_MIN, Math.min(TRUST_MAX, value));
}

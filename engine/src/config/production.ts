/**
 * Production System Configuration — locks, ticks, purity, supply, disruption.
 *
 * Side drugs (GHB, ketamine, benzos, steroids) are player-manufactured only.
 * Each requires a specific connection type + specific skill.
 */

import type { City } from './cities.js';

// ════════════════════════════════════════════════════════════
// PRODUCTION LOCKS
// ════════════════════════════════════════════════════════════

export type ProducibleDrug = 'ghb' | 'ketamine' | 'benzos' | 'steroids';
export type ProductionSupplierType = 'chemical_supplier' | 'corrupt_vet' | 'corrupt_doctor';

export interface ProductionLock {
  connection_type: ProductionSupplierType;
  required_skill: string;
  skill_gate_level: number;
}

export const PRODUCTION_LOCKS: Record<ProducibleDrug, ProductionLock> = {
  ghb:      { connection_type: 'chemical_supplier', required_skill: 'chemistry', skill_gate_level: 10 },
  ketamine: { connection_type: 'corrupt_vet',       required_skill: 'cooking',   skill_gate_level: 25 },
  benzos:   { connection_type: 'corrupt_doctor',    required_skill: 'charm',     skill_gate_level: 5 },
  steroids: { connection_type: 'corrupt_doctor',    required_skill: 'chemistry', skill_gate_level: 15 },
};

// ════════════════════════════════════════════════════════════
// PRODUCTION TICKS (multi-tick duration)
// ════════════════════════════════════════════════════════════

export interface ProductionTickConfig {
  min_ticks: number;
  max_ticks: number;
}

export const PRODUCTION_TICKS: Record<ProducibleDrug, ProductionTickConfig> = {
  ghb:      { min_ticks: 2, max_ticks: 6 },
  ketamine: { min_ticks: 3, max_ticks: 8 },
  benzos:   { min_ticks: 1, max_ticks: 4 },
  steroids: { min_ticks: 2, max_ticks: 6 },
};

// ════════════════════════════════════════════════════════════
// PURITY
// ════════════════════════════════════════════════════════════

export const PURITY_CONFIG = {
  /** Base purity at skill level 0 */
  base: 20,
  /** Purity gain per skill level (diminishing) */
  scaling_per_level: 0.75,
  /** Hard cap on purity */
  cap: 98,
};

/** Calculate purity from producer's relevant skill level */
export function calculatePurity(skillLevel: number): number {
  const raw = PURITY_CONFIG.base + skillLevel * PURITY_CONFIG.scaling_per_level;
  return Math.min(PURITY_CONFIG.cap, Math.round(raw * 100) / 100);
}

/** Get sell price multiplier based on purity bracket */
export function getPurityPriceMultiplier(purity: number): number {
  if (purity >= 95) return 1.40;
  if (purity >= 85) return 1.25;
  if (purity >= 70) return 1.10;
  if (purity >= 50) return 1.00;
  if (purity >= 30) return 0.80;
  return 0.60;
}

// ════════════════════════════════════════════════════════════
// PRODUCTION SUPPLIER COUNTS PER CITY
// ════════════════════════════════════════════════════════════

export interface CitySupplierCounts {
  chemical_supplier: number;
  corrupt_vet: number;
  corrupt_doctor: number;
}

export const PRODUCTION_SUPPLIER_COUNTS: Record<City, CitySupplierCounts> = {
  amsterdam:   { chemical_supplier: 4, corrupt_vet: 1, corrupt_doctor: 2 },
  new_york:    { chemical_supplier: 3, corrupt_vet: 2, corrupt_doctor: 3 },
  los_angeles: { chemical_supplier: 3, corrupt_vet: 2, corrupt_doctor: 2 },
  miami:       { chemical_supplier: 2, corrupt_vet: 2, corrupt_doctor: 2 },
  chicago:     { chemical_supplier: 2, corrupt_vet: 1, corrupt_doctor: 2 },
  houston:     { chemical_supplier: 2, corrupt_vet: 1, corrupt_doctor: 1 },
  detroit:     { chemical_supplier: 1, corrupt_vet: 1, corrupt_doctor: 2 },
  medellin:    { chemical_supplier: 2, corrupt_vet: 1, corrupt_doctor: 2 },
  tijuana:     { chemical_supplier: 2, corrupt_vet: 1, corrupt_doctor: 2 },
};

// ════════════════════════════════════════════════════════════
// SUPPLY CAPS (weekly limits per supplier)
// ════════════════════════════════════════════════════════════

export const SUPPLY_CAPS: Record<ProductionSupplierType, number> = {
  chemical_supplier: 200,  // precursor units per week
  corrupt_vet: 50,         // vials per week
  corrupt_doctor: 30,      // scripts per week
};

// ════════════════════════════════════════════════════════════
// SUPPLY DISRUPTION
// ════════════════════════════════════════════════════════════

export const SUPPLY_DISRUPTION = {
  /** Base chance per check (every ~120 ticks) */
  base_chance: 0.03,
  /** Cooldown in ticks before supplier resumes */
  cooldown_ticks: 336,  // ~1 week of 30s ticks
  /** Price spike multiplier during disruption */
  price_spike_multiplier: 1.5,
};

// ════════════════════════════════════════════════════════════
// COMPANION SCOUT CONFIG
// ════════════════════════════════════════════════════════════

export const COMPANION_SCOUT = {
  energy_cost: 10,
  max_results: 3,
  cooldown_ticks: 20,
};

// ════════════════════════════════════════════════════════════
// LEGACY-COMPATIBLE PRODUCTION CONFIG
// (replaces the old PRODUCTION from drugs.ts)
// ════════════════════════════════════════════════════════════

export interface ProductionConfig {
  method: string;
  cost_per_unit: [number, number];
  max_per_batch: number;
  min_per_batch: number;
  heat_per_unit: number;
  failure_chance: number;
  required_connection: ProductionSupplierType;
  required_skill: string;
  ticks_to_produce: [number, number];
}

export const PRODUCTION: Record<ProducibleDrug, ProductionConfig> = {
  ghb: {
    method: 'home_brew',
    cost_per_unit: [2.00, 5.00],
    max_per_batch: 50,
    min_per_batch: 5,
    heat_per_unit: 0.02,       // was 0.0005 — 50-unit batch = 1.0 heat (chemical fumes, traffic, supplies)
    failure_chance: 0.05,
    required_connection: 'chemical_supplier',
    required_skill: 'chemistry',
    ticks_to_produce: [2, 6],
  },
  ketamine: {
    method: 'vet_diversion',
    cost_per_unit: [8.00, 15.00],
    max_per_batch: 25,
    min_per_batch: 5,
    heat_per_unit: 0.04,       // was 0.001 — 25-unit batch = 1.0 heat (vet visits draw attention)
    failure_chance: 0.08,
    required_connection: 'corrupt_vet',
    required_skill: 'cooking',
    ticks_to_produce: [3, 8],
  },
  benzos: {
    method: 'script_fraud',
    cost_per_unit: [1.50, 5.00],   // slight raise — doctor wants more per script
    max_per_batch: 30,              // reduced from 40 — pharmacies flag bulk fills
    min_per_batch: 10,
    heat_per_unit: 0.02,            // doubled from 0.01 — DEA tracks script patterns, pharmacy audits
    failure_chance: 0.05,           // raised from 0.03 — pharmacists getting suspicious
    required_connection: 'corrupt_doctor',
    required_skill: 'charm',
    ticks_to_produce: [1, 4],
  },
  steroids: {
    method: 'home_synthesis',
    cost_per_unit: [12.00, 22.00],  // raised from [5,12] — raw materials + doctor kickback + lab equipment
    max_per_batch: 20,              // reduced from 30 — harder to scale home synthesis
    min_per_batch: 5,
    heat_per_unit: 0.06,            // doubled from 0.03 — chemical waste, gym distribution draws DEA
    failure_chance: 0.10,           // raised from 0.06 — home synthesis is tricky
    required_connection: 'corrupt_doctor',
    required_skill: 'chemistry',
    ticks_to_produce: [3, 7],       // slower — [2,6] → [3,7]
  },
};

// ════════════════════════════════════════════════════════════
// TRUST-GATED SUPPLY ACCESS — better connection = bigger share of stock
// ════════════════════════════════════════════════════════════

export const TRUST_SUPPLY_ACCESS = {
  /** What fraction of supplier's remaining stock you can access, by trust bracket */
  brackets: [
    { minTrust: 15, maxTrust: 30,  accessPct: 0.15 },  // new relationship: 15% of stock
    { minTrust: 31, maxTrust: 50,  accessPct: 0.30 },  // building trust: 30%
    { minTrust: 51, maxTrust: 70,  accessPct: 0.50 },  // solid: 50%
    { minTrust: 71, maxTrust: 90,  accessPct: 0.75 },  // loyal: 75%
    { minTrust: 91, maxTrust: 100, accessPct: 1.00 },  // inner circle: full access
  ],
};

/** Get the fraction of supplier stock a player can access based on trust */
export function getSupplyAccessPct(trustScore: number): number {
  for (const b of TRUST_SUPPLY_ACCESS.brackets) {
    if (trustScore >= b.minTrust && trustScore <= b.maxTrust) return b.accessPct;
  }
  return trustScore > 100 ? 1.0 : 0;
}

// ════════════════════════════════════════════════════════════
// PRODUCTION HEAT MODIFIERS — property + completion burst
// ════════════════════════════════════════════════════════════

export const PRODUCTION_HEAT_MODIFIERS = {
  /** safe_house reduces production heat by 30% (hidden lab, soundproofed, no neighbors) */
  safe_house_reduction: 0.30,

  /** stash_house gives NO heat reduction (it's for storage speed, not stealth) */
  stash_house_reduction: 0.0,

  /** Heat burst when a batch completes (packaging, moving product, traffic spike) */
  completion_burst: 0.5,

  /** Completion burst multiplier for failed batches (chemical spill, fire, attention) */
  failure_burst_multiplier: 2.0,
};

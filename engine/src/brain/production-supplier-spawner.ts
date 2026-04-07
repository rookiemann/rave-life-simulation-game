/**
 * Production Supplier Spawner — creates chemical_supplier, corrupt_vet, corrupt_doctor agents.
 *
 * Called during world seed + periodically on slow tick to maintain pools.
 * Follows girlfriend-spawner.ts pattern.
 */

import { randomUUID } from 'crypto';
import * as Q from '../db/queries.js';
import { CITIES } from '../config/cities.js';
import type { City } from '../config/cities.js';
import {
  PRODUCTION_SUPPLIER_COUNTS, SUPPLY_CAPS,
  type ProductionSupplierType, type CitySupplierCounts,
} from '../config/production.js';
import { rollTraits } from './persona-engine.js';
import { getTypeTraitConstraints } from './type-trait-overlays.js';
import { generateName } from './name-generator.js';

// ════════════════════════════════════════════════════════════
// AGENT STATE BUILDERS
// ════════════════════════════════════════════════════════════

function buildChemicalSupplierState(): Record<string, any> {
  return {
    chemistry_skill: 70 + Math.floor(Math.random() * 25),
    precursor_stock: SUPPLY_CAPS.chemical_supplier,
    weekly_cap: SUPPLY_CAPS.chemical_supplier,
    remaining_this_week: SUPPLY_CAPS.chemical_supplier,
    currently_busted: false,
    bust_cooldown_ticks: 0,
  };
}

function buildCorruptVetState(): Record<string, any> {
  return {
    cooking_skill: 70 + Math.floor(Math.random() * 25),
    vial_stock: SUPPLY_CAPS.corrupt_vet,
    weekly_cap: SUPPLY_CAPS.corrupt_vet,
    remaining_this_week: SUPPLY_CAPS.corrupt_vet,
    under_investigation: false,
    investigation_cooldown: 0,
  };
}

function buildCorruptDoctorState(): Record<string, any> {
  return {
    charm_skill: 70 + Math.floor(Math.random() * 25),
    scripts_written: 0,
    script_limit: SUPPLY_CAPS.corrupt_doctor,
    fear_level: 10 + Math.floor(Math.random() * 30),
    flagged: false,
    flagged_cooldown: 0,
  };
}

const STATE_BUILDERS: Record<ProductionSupplierType, () => Record<string, any>> = {
  chemical_supplier: buildChemicalSupplierState,
  corrupt_vet: buildCorruptVetState,
  corrupt_doctor: buildCorruptDoctorState,
};

const PERSONALITY_MAP: Record<ProductionSupplierType, string> = {
  chemical_supplier: 'Careful, scientific, clinical. Screens buyers meticulously.',
  corrupt_vet: 'Nervous but competent. Gambling debts keep him in the game.',
  corrupt_doctor: 'Charming, well-connected, living in constant fear of losing his license.',
};

const BACKSTORY_MAP: Record<ProductionSupplierType, (city: string) => string> = {
  chemical_supplier: (city) => `Runs a chemical supply business in ${city} as a front. Knows every precursor formula by heart.`,
  corrupt_vet: (city) => `Licensed veterinarian in ${city} with a gambling problem. Diverts ketamine from the clinic.`,
  corrupt_doctor: (city) => `Pain clinic doctor in ${city}. Started writing extra scripts to pay off debts, now in too deep.`,
};

const MOTIVATION_MAP: Record<ProductionSupplierType, string> = {
  chemical_supplier: 'Profit from precursor sales; maintain low profile; expand client base',
  corrupt_vet: 'Pay off gambling debts; keep license; stay out of prison',
  corrupt_doctor: 'Maintain lifestyle; avoid DEA attention; keep patients/buyers quiet',
};

// ════════════════════════════════════════════════════════════
// SPAWNER
// ════════════════════════════════════════════════════════════

/**
 * Spawn all production suppliers for a city.
 * Returns total number spawned.
 */
export async function spawnProductionSuppliers(city: City): Promise<number> {
  const counts = PRODUCTION_SUPPLIER_COUNTS[city];
  let totalSpawned = 0;

  for (const type of ['chemical_supplier', 'corrupt_vet', 'corrupt_doctor'] as ProductionSupplierType[]) {
    const target = counts[type];
    const existing = await Q.getAgentsByTypeAndCity(type, city);
    const usedNames = new Set(existing.map(a => a.name));
    const toSpawn = Math.max(0, target - existing.length);

    for (let i = 0; i < toSpawn; i++) {
      // Roll traits for LLM name generation context
      const constraints = getTypeTraitConstraints(type);
      const traits = rollTraits(constraints);
      const name = await generateName(type, city, traits, usedNames);

      const state = STATE_BUILDERS[type]();
      const id = randomUUID();

      await Q.createAgent({
        id,
        agent_type: type,
        name,
        city,
        faction: null,
        personality_summary: PERSONALITY_MAP[type],
        character_summary: null,
        backstory: BACKSTORY_MAP[type](city),
        motivation: MOTIVATION_MAP[type],
        status: 'active',
        heat: 0,
        cash: type === 'corrupt_doctor' ? 50000 : type === 'corrupt_vet' ? 30000 : 20000,
        loyalty_to_player: 50,
        agent_state: JSON.stringify(state),
      });

      usedNames.add(name);
      totalSpawned++;
    }
  }

  return totalSpawned;
}

/**
 * Check all cities and replenish production suppliers if below target.
 */
export async function checkAndReplenishProductionSuppliers(): Promise<number> {
  let total = 0;
  for (const city of CITIES) {
    total += await spawnProductionSuppliers(city as City);
  }
  return total;
}

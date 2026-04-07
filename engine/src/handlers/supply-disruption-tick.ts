/**
 * Supply Disruption Tick — periodically disrupts production suppliers.
 *
 * Every ~120 ticks, each production supplier rolls for disruption.
 * Disrupted suppliers block new production, spike prices, and notify players.
 */

import * as Q from '../db/queries.js';
import { SUPPLY_DISRUPTION, SUPPLY_CAPS, PRODUCTION_LOCKS } from '../config/production.js';
import type { ProductionSupplierType } from '../config/production.js';

const SUPPLIER_TYPES: ProductionSupplierType[] = ['chemical_supplier', 'corrupt_vet', 'corrupt_doctor'];

/**
 * Process supply disruptions across all production suppliers.
 * Called every ~120 ticks.
 */
export async function processSupplyDisruptions(): Promise<void> {
  const allAgents = await Q.getAllActiveAgents();
  const suppliers = allAgents.filter(a =>
    SUPPLIER_TYPES.includes(a.agent_type as ProductionSupplierType)
  );

  let activeDisruptions = 0;
  let newDisruptions = 0;
  let resolutions = 0;
  let cooldownTicks = 0;

  for (const supplier of suppliers) {
    const state = supplier.agent_state ? JSON.parse(supplier.agent_state) : {};
    const type = supplier.agent_type as ProductionSupplierType;

    // Skip disruption for exclusive suppliers (vet_daughter ability)
    if (state.disruption_immune) continue;

    // Decrement cooldowns
    if (type === 'chemical_supplier' && state.bust_cooldown_ticks > 0) {
      state.bust_cooldown_ticks--;
      activeDisruptions++;
      if (state.bust_cooldown_ticks <= 0) {
        state.currently_busted = false;
        state.remaining_this_week = SUPPLY_CAPS[type];
        await Q.updateAgentState(supplier.id, state);
        await Q.dispatchEvent('supply.restored', {
          supplier_id: supplier.id,
          supplier_type: type,
          city: supplier.city,
        }, { energy: 0.3 });
        resolutions++;
        activeDisruptions--; // no longer active
        console.log(`[supply] Resolved: ${type} in ${supplier.city} back online.`);
        continue;
      }
      await Q.updateAgentState(supplier.id, state);
      cooldownTicks++;
      continue;
    }

    if (type === 'corrupt_vet' && state.investigation_cooldown > 0) {
      state.investigation_cooldown--;
      activeDisruptions++;
      if (state.investigation_cooldown <= 0) {
        state.under_investigation = false;
        state.remaining_this_week = SUPPLY_CAPS[type];
        await Q.updateAgentState(supplier.id, state);
        await Q.dispatchEvent('supply.restored', {
          supplier_id: supplier.id,
          supplier_type: type,
          city: supplier.city,
        }, { energy: 0.3 });
        resolutions++;
        activeDisruptions--;
        console.log(`[supply] Resolved: ${type} in ${supplier.city} investigation cleared.`);
        continue;
      }
      await Q.updateAgentState(supplier.id, state);
      cooldownTicks++;
      continue;
    }

    if (type === 'corrupt_doctor' && state.flagged_cooldown > 0) {
      state.flagged_cooldown--;
      activeDisruptions++;
      if (state.flagged_cooldown <= 0) {
        state.flagged = false;
        state.scripts_written = 0;
        await Q.updateAgentState(supplier.id, state);
        await Q.dispatchEvent('supply.restored', {
          supplier_id: supplier.id,
          supplier_type: type,
          city: supplier.city,
        }, { energy: 0.3 });
        resolutions++;
        activeDisruptions--;
        console.log(`[supply] Resolved: ${type} in ${supplier.city} flag cleared.`);
        continue;
      }
      await Q.updateAgentState(supplier.id, state);
      cooldownTicks++;
      continue;
    }

    // Skip already disrupted
    if (state.currently_busted || state.under_investigation || state.flagged) {
      activeDisruptions++;
      continue;
    }

    // Roll disruption
    const chance = SUPPLY_DISRUPTION.base_chance + (supplier.heat / 200);
    if (Math.random() >= chance) continue;

    // Disrupt!
    if (type === 'chemical_supplier') {
      state.currently_busted = true;
      state.bust_cooldown_ticks = SUPPLY_DISRUPTION.cooldown_ticks;
    } else if (type === 'corrupt_vet') {
      state.under_investigation = true;
      state.investigation_cooldown = SUPPLY_DISRUPTION.cooldown_ticks;
    } else if (type === 'corrupt_doctor') {
      state.flagged = true;
      state.flagged_cooldown = SUPPLY_DISRUPTION.cooldown_ticks;
    }

    await Q.updateAgentState(supplier.id, state);

    // Supply disruption → market scarcity for affected drug types
    const affectedDrugs = Object.entries(PRODUCTION_LOCKS)
      .filter(([, lock]) => lock.connection_type === type)
      .map(([drug]) => drug);

    if (supplier.city) {
      for (const drugType of affectedDrugs) {
        try {
          const market = await Q.getMarketState(supplier.city, drugType);
          if (market) {
            const newSupply = Math.max(0, (market.daily_supply ?? 100) * 0.7);
            const newSaturation = Math.max(0, (market.saturation ?? 0.5) - 0.1);
            await Q.updateMarketState(supplier.city, drugType, {
              daily_supply: newSupply,
              saturation: newSaturation,
            });
          }
        } catch { /* non-critical — market row may not exist for side drugs */ }
      }
    }

    await Q.dispatchEvent('supply.disrupted', {
      supplier_id: supplier.id,
      supplier_type: type,
      city: supplier.city,
    }, { priority: 'high', energy: 0.6 });

    newDisruptions++;
    activeDisruptions++;
    console.log(`[supply] NEW DISRUPTION: ${type} in ${supplier.city} — ${affectedDrugs.join(', ')} supply cut.`);
  }

  console.log(
    `[supply] ${suppliers.length} suppliers checked. Active disruptions: ${activeDisruptions}. New: ${newDisruptions}. Resolved: ${resolutions}.`
  );
}

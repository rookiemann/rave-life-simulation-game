/**
 * Economy tick — runs every 10th slow tick (~5 min).
 * Simulates NPC economy: supplier restocking, market recalculation,
 * NPC trading (with economic governor caps), shipment processing.
 */

import * as Q from '../db/queries.js';
import {
  CITIES, DRUG_TYPES, DEMAND_POOLS, getSaturationModifier,
  CITY_SELL_PRICES,
} from '../config/game.js';
import type { City, Drug } from '../config/game.js';
import type { Agent, SupplyChainLink, EventQueue } from '../db/models.js';
import { getAgentState, setAgentState } from '../db/agent-state.js';
import type { DealerState } from '../db/agent-state.js';
import { ECONOMIC_GOVERNOR } from '../config/economy.js';
import { query as rawQuery } from '../db/sqlite.js';

export async function runEconomyTick(): Promise<void> {
  const t0 = Date.now();
  const restockStats = await restockSuppliers();
  const marketStats = await recalculateMarkets();
  const tradingStats = await simulateNpcTrading();
  const shipmentStats = await processShipments();
  const elapsed = Date.now() - t0;

  console.log(
    `[economy] Market update: ${marketStats.citiesUpdated} cities, ${marketStats.rowsAdjusted} drug-market rows adjusted. Avg saturation: ${marketStats.avgSaturation.toFixed(2)}. ` +
    `Restocked ${restockStats.totalUnits} units across ${restockStats.suppliersRestocked} suppliers (${restockStats.quotasExhausted} quotas exhausted). ` +
    `NPC trading: ${tradingStats.dealersTraded} dealers traded, bought ${tradingStats.totalBought} / sold ${tradingStats.totalSold} units, revenue $${Math.round(tradingStats.totalRevenue)}. ` +
    `Shipments delivered: ${shipmentStats.delivered}. (${elapsed}ms)`
  );
}

// ── Supplier Restocking (Economic Governor) ──────────────

/**
 * For each source city with production quotas, restock supplier agents
 * with fresh inventory proportional to their reliability.
 * Respects daily production caps and resets counters at midnight.
 */
async function restockSuppliers(): Promise<{ totalUnits: number; suppliersRestocked: number; quotasExhausted: number }> {
  const stats = { totalUnits: 0, suppliersRestocked: 0, quotasExhausted: 0 };
  const { source_production, restock_fraction, supplier_max_inventory_mult } = ECONOMIC_GOVERNOR;

  for (const [city, drugQuotas] of Object.entries(source_production)) {
    for (const [drug, dailyQuota] of Object.entries(drugQuotas)) {
      if (dailyQuota <= 0) continue;

      // Check / reset daily production counter
      let prodRecord = await Q.getSourceProduction(city, drug);
      if (prodRecord) {
        const today = new Date();
        const lastReset = new Date(prodRecord.last_reset_at);
        if (
          lastReset.getUTCFullYear() !== today.getUTCFullYear() ||
          lastReset.getUTCMonth() !== today.getUTCMonth() ||
          lastReset.getUTCDate() !== today.getUTCDate()
        ) {
          // New day — reset counter
          await Q.upsertSourceProduction(city, drug, dailyQuota, 0);
          prodRecord = { daily_quota: dailyQuota, produced_today: 0, last_reset_at: today };
        }
      } else {
        // First time — initialize
        await Q.upsertSourceProduction(city, drug, dailyQuota, 0);
        prodRecord = { daily_quota: dailyQuota, produced_today: 0, last_reset_at: new Date() };
      }

      // Calculate how much to restock this tick
      let restockAmount = Math.round(dailyQuota * restock_fraction);
      const headroom = dailyQuota - prodRecord.produced_today;
      if (headroom <= 0) { stats.quotasExhausted++; continue; } // Daily quota exhausted
      restockAmount = Math.min(restockAmount, headroom);
      if (restockAmount <= 0) continue;

      // Find supplier agents in this city that deal this drug
      const suppliers = await Q.getAgentsByArchetypeInCity('supplier', city);
      const matchingSuppliers = suppliers.filter(s => {
        const st = getAgentState<any>(s);
        return st.drug_focus === drug;
      });
      if (matchingSuppliers.length === 0) continue;

      // Distribute proportionally by reliability (from supply chain or flat)
      const totalReliability = matchingSuppliers.reduce((sum, s) => {
        const st = getAgentState<any>(s);
        return sum + (st.reliability ?? 50);
      }, 0);

      const maxPerSupplier = Math.round(supplier_max_inventory_mult * dailyQuota * restock_fraction);
      let totalDistributed = 0;

      for (const supplier of matchingSuppliers) {
        const st = getAgentState<any>(supplier);
        const reliability = st.reliability ?? 50;
        const share = totalReliability > 0 ? reliability / totalReliability : 1 / matchingSuppliers.length;
        const portion = Math.round(restockAmount * share);

        const currentInv = supplier.drug_inventory ?? 0;
        const capped = Math.min(portion, maxPerSupplier - currentInv);
        if (capped <= 0) continue;

        const newInv = currentInv + capped;
        await Q.updateAgent(supplier.id, {
          drug_inventory: newInv,
          drug_inventory_type: drug,
        });
        totalDistributed += capped;
      }

      // Update produced_today
      if (totalDistributed > 0) {
        stats.totalUnits += totalDistributed;
        stats.suppliersRestocked += matchingSuppliers.length;
        await Q.upsertSourceProduction(
          city, drug, dailyQuota,
          prodRecord.produced_today + totalDistributed,
        );
      }
    }
  }

  return stats;
}

/**
 * For each city×drug: recalculate market saturation from ACTUAL supplier inventory.
 *
 * The 90s drug economy was massive — syndicates are the static engines that
 * bring drugs into the economy. Market saturation reflects what's actually
 * sitting in supplier hands in each city, compared to daily demand.
 *
 * When supply > demand: prices drop (saturated market, glut)
 * When supply < demand: prices rise (scarce, premium)
 * Players are a small piece of this — the syndicates dominate.
 */
async function recalculateMarkets(): Promise<{ citiesUpdated: number; rowsAdjusted: number; avgSaturation: number }> {
  let rowsAdjusted = 0;
  let totalSaturation = 0;

  // Economy tick runs ~16 times/day. Each tick, end-users consume a fraction of supply.
  // This prevents infinite accumulation when players/NPC dealers don't buy fast enough.
  const CONSUMPTION_FRACTION = 1 / 16; // ~6.25% per tick = ~100% of daily demand consumed/day

  for (const city of CITIES) {
    // Get actual supplier inventory in this city, grouped by drug
    const suppliers = await Q.getAgentsByArchetypeInCity('supplier', city);
    const suppliersByDrug = new Map<string, typeof suppliers>();
    const supplyByDrug = new Map<string, number>();
    for (const s of suppliers) {
      const st = getAgentState<any>(s);
      const drugFocus = st.drug_focus;
      if (drugFocus && s.drug_inventory > 0) {
        supplyByDrug.set(drugFocus, (supplyByDrug.get(drugFocus) ?? 0) + s.drug_inventory);
        if (!suppliersByDrug.has(drugFocus)) suppliersByDrug.set(drugFocus, []);
        suppliersByDrug.get(drugFocus)!.push(s);
      }
    }

    for (const drug of DRUG_TYPES) {
      const demand = DEMAND_POOLS[city][drug];
      if (demand <= 0) {
        rowsAdjusted++;
        continue;
      }

      let actualSupply = supplyByDrug.get(drug) ?? 0;

      // End-user consumption: drain a fraction of demand from supplier inventory each tick.
      // This simulates the background economy of end-users buying from dealers/street.
      // Only triggers when supply exceeds balanced levels (saturation > 1.0).
      if (actualSupply > demand) {
        const consumption = Math.round(demand * CONSUMPTION_FRACTION);
        const toConsume = Math.min(consumption, actualSupply - demand); // don't drain below 1.0 saturation
        if (toConsume > 0) {
          // Distribute consumption proportionally across suppliers
          const drugSuppliers = suppliersByDrug.get(drug) ?? [];
          let remaining = toConsume;
          for (const s of drugSuppliers) {
            if (remaining <= 0) break;
            const share = Math.min(remaining, Math.ceil(toConsume * ((s.drug_inventory ?? 0) / actualSupply)));
            const newInv = Math.max(0, (s.drug_inventory ?? 0) - share);
            await Q.updateAgent(s.id, { drug_inventory: newInv });
            remaining -= share;
          }
          actualSupply = Math.max(0, actualSupply - toConsume);
        }
      }

      // Saturation: supply-on-hand as fraction of daily demand
      const saturation = actualSupply / demand;
      const priceModifier = getSaturationModifier(saturation);

      await Q.updateMarketState(city, drug, {
        daily_supply: actualSupply,
        saturation: Math.round(saturation * 100) / 100,
        price_modifier: priceModifier,
      });

      rowsAdjusted++;
      totalSaturation += saturation;
    }
  }

  return {
    citiesUpdated: CITIES.length,
    rowsAdjusted,
    avgSaturation: rowsAdjusted > 0 ? totalSaturation / rowsAdjusted : 0,
  };
}

/**
 * NPC dealers buy from their supply chain and sell at spots they control.
 * Updates market supply and agent cash/inventory.
 * Applies economic governor: inventory caps, supplier deduction,
 * human displacement.
 */
async function simulateNpcTrading(): Promise<{ dealersTraded: number; totalBought: number; totalSold: number; totalRevenue: number }> {
  const tradingStats = { dealersTraded: 0, totalBought: 0, totalSold: 0, totalRevenue: 0 };
  // Pre-fetch human player counts per city for displacement calc
  const humanCountMap = await Q.countActiveHumanPlayersByCity();

  for (const city of CITIES) {
    const dealers = await Q.getAgentsByArchetypeInCity('crime_boss', city);

    // Human displacement factor for this city
    const humanCount = humanCountMap.get(city) ?? 0;
    const humanDisplacement = 1 - (humanCount * ECONOMIC_GOVERNOR.human_displacement_pct);

    for (const dealer of dealers) {
      const state = getAgentState<DealerState>(dealer);
      const drugFocus = state.drug_focus as Drug | undefined;
      if (!drugFocus) continue;

      // Buy phase: get supply from linked supplier
      const supplierLinks = await Q.getSuppliers(dealer.id);
      const activeLink = supplierLinks.find(l => l.drug_type === drugFocus);
      if (!activeLink) continue;

      const dealerRank = state.dealer_rank ?? 1;

      // Economic governor: inventory cap based on daily sell capacity
      const territories = await Q.getTerritoryByAgent(dealer.id);
      const dailySellCapacity = ECONOMIC_GOVERNOR.dealer_daily_sell_base
        * dealerRank
        * ECONOMIC_GOVERNOR.dealer_daily_sell_rank_mult
        * Math.max(1, territories.length);
      const inventoryCap = Math.round(dailySellCapacity * ECONOMIC_GOVERNOR.dealer_inventory_cap_mult);
      const currentInv = state.inventory ?? 0;

      if (currentInv >= inventoryCap) {
        // Skip buying — hoarding cap reached, proceed to sell phase
      } else {
        let buyQty = Math.round(50 * dealerRank * (activeLink.reliability / 100));

        // Apply human displacement
        buyQty = Math.round(buyQty * Math.max(0.2, humanDisplacement));

        const market = await Q.getMarketState(city, drugFocus);
        const sellPriceRange = CITY_SELL_PRICES[city]?.[drugFocus];
        if (!sellPriceRange || !market) continue;

        // Check supplier's actual inventory
        const supplier = await Q.getAgent(activeLink.supplier_id);
        const supplierInv = supplier?.drug_inventory ?? 0;
        const maxBuyFromSupplier = Math.min(buyQty, supplierInv, inventoryCap - currentInv);

        if (maxBuyFromSupplier > 0) {
          const buyPrice = sellPriceRange[0] * 0.5; // NPC buys at ~50% of low retail
          const buyCost = maxBuyFromSupplier * buyPrice;

          if (dealer.cash >= buyCost) {
            // Deduct cash, add to inventory
            state.inventory = currentInv + maxBuyFromSupplier;
            const newCash = dealer.cash - buyCost;
            await Q.updateAgent(dealer.id, {
              cash: newCash,
              agent_state: setAgentState(state),
            });

            // Deduct from supplier's drug_inventory
            if (supplier) {
              await Q.updateAgent(supplier.id, {
                drug_inventory: Math.max(0, (supplier.drug_inventory ?? 0) - maxBuyFromSupplier),
              });
            }

            tradingStats.totalBought += maxBuyFromSupplier;
          }
        }
      }

      // Sell phase: sell at controlled spots
      const sellTerritories = await Q.getTerritoryByAgent(dealer.id);
      const inv = state.inventory ?? 0;
      if (inv <= 0 || sellTerritories.length === 0) continue;

      const market = await Q.getMarketState(city, drugFocus);
      const sellPriceRange = CITY_SELL_PRICES[city]?.[drugFocus];
      if (!sellPriceRange || !market) continue;

      const sellPerSpot = Math.round(inv / sellTerritories.length);
      let totalSold = 0;
      let totalRevenue = 0;

      for (const tc of sellTerritories) {
        if (totalSold >= inv) break;
        const spot = await Q.getSpot(tc.spot_id);
        if (!spot) continue;

        const sellQty = Math.min(sellPerSpot, inv - totalSold, spot.max_sell_per_visit);
        const sellPrice = sellPriceRange[0] + Math.random() * (sellPriceRange[1] - sellPriceRange[0]);
        const revenue = sellQty * sellPrice * spot.demand_multiplier;

        totalSold += sellQty;
        totalRevenue += revenue;
      }

      if (totalSold > 0) {
        state.inventory = Math.max(0, (state.inventory ?? 0) - totalSold);
        // Re-read current cash to avoid stale value after buy phase
        const freshDealer = await Q.getAgent(dealer.id);
        const currentCash = freshDealer?.cash ?? dealer.cash;
        await Q.updateAgent(dealer.id, {
          cash: currentCash + totalRevenue,
          agent_state: setAgentState(state),
        });

        // Update market supply
        await Q.updateMarketState(city, drugFocus, {
          daily_supply: Math.max(0, (market.daily_supply ?? 0) - totalSold),
        });

        tradingStats.dealersTraded++;
        tradingStats.totalSold += totalSold;
        tradingStats.totalRevenue += totalRevenue;
      }
    }
  }

  // ── Org soldiers as economic actors ──────────────────────
  // Soldiers buy from captains (inventory transfer) and sell at spots
  // This integrates crime network agents into the real economy
  try {
    for (const city of CITIES) {
      const humanCount = humanCountMap.get(city) ?? 0;
      const humanDisplacement = 1 - (humanCount * ECONOMIC_GOVERNOR.human_displacement_pct);

      // Find org soldiers in this city
      const soldiers = await rawQuery<any>(
        `SELECT a.* FROM agents a
         WHERE a.city = ? AND a.agent_type = 'supplier' AND a.status = 'active'
         AND JSON_EXTRACT(a.agent_state, '$.org_rank') = 'soldier'
         LIMIT 20`,
        [city]
      );

      for (const soldier of soldiers) {
        // 30% chance per tick to trade (soldiers are active but not every tick)
        if (Math.random() > 0.30) continue;

        const drugType = soldier.drug_inventory_type as Drug | undefined;
        if (!drugType) continue;

        const currentInv = soldier.drug_inventory ?? 0;

        // Buy phase: buy from captain in same org
        if (currentInv < 50) {
          const captains = await rawQuery<any>(
            `SELECT a.* FROM agents a
             WHERE a.org_id = ? AND a.city = ? AND a.status = 'active'
             AND JSON_EXTRACT(a.agent_state, '$.org_rank') IN ('captain', 'lieutenant')
             AND a.drug_inventory > 10
             LIMIT 1`,
            [soldier.org_id, city]
          );

          if (captains.length > 0) {
            const captain = captains[0];
            let buyQty = Math.min(30, captain.drug_inventory ?? 0);
            buyQty = Math.round(buyQty * Math.max(0.2, humanDisplacement));
            if (buyQty > 0) {
              // Transfer inventory from captain to soldier
              await Q.updateAgent(captain.id, {
                drug_inventory: Math.max(0, (captain.drug_inventory ?? 0) - buyQty),
              });
              await Q.updateAgent(soldier.id, {
                drug_inventory: (currentInv) + buyQty,
                drug_inventory_type: drugType,
              });
              tradingStats.totalBought += buyQty;
            }
          }
        }

        // Sell phase: sell at spots in territory
        const inv = soldier.drug_inventory ?? 0;
        if (inv <= 0) continue;

        const sellPriceRange = CITY_SELL_PRICES[city]?.[drugType];
        const market = await Q.getMarketState(city, drugType);
        if (!sellPriceRange || !market) continue;

        // Soldiers sell smaller quantities than crime bosses
        const sellQty = Math.min(inv, Math.round(15 * Math.max(0.2, humanDisplacement)));
        if (sellQty <= 0) continue;

        const sellPrice = sellPriceRange[0] + Math.random() * (sellPriceRange[1] - sellPriceRange[0]);
        const revenue = sellQty * sellPrice;

        // Update soldier inventory and cash
        await Q.updateAgent(soldier.id, {
          drug_inventory: Math.max(0, inv - sellQty),
          cash: (soldier.cash ?? 0) + revenue,
        });

        // Update market supply
        await Q.updateMarketState(city, drugType, {
          daily_supply: Math.max(0, (market.daily_supply ?? 0) - sellQty),
        });

        tradingStats.dealersTraded++;
        tradingStats.totalSold += sellQty;
        tradingStats.totalRevenue += revenue;
      }
    }
  } catch (err: any) {
    console.error('[economy] Org soldier trading error:', err.message);
  }

  return tradingStats;
}

/**
 * Process pending shipment.arrival events whose scheduled_at <= NOW().
 * Deliver inventory to the buyer agent.
 */
async function processShipments(): Promise<{ delivered: number }> {
  let delivered = 0;
  const events = await Q.getPendingEventsByType('shipment.arrival');

  for (const event of events) {
    const payload = event.payload ? JSON.parse(event.payload) : {};
    const { buyer_id, drug_type, quantity } = payload;

    if (buyer_id && drug_type && quantity) {
      // Try delivering to an agent first
      const agent = await Q.getAgent(buyer_id);
      if (agent) {
        const state = getAgentState(agent);
        state.inventory = (state.inventory ?? 0) + quantity;
        await Q.updateAgent(buyer_id, { agent_state: setAgentState(state) });
      } else {
        // Try as a player — add to player_inventory
        const player = await Q.getPlayer(buyer_id);
        if (player) {
          await Q.addInventory({
            player_id: buyer_id,
            drug_type,
            quantity,
            unit: 'unit',
            buy_price_per_unit: 0,
            connection_tier: 1,
          });
        }
      }
    }

    await Q.completeEvent(event.id, { delivered: true });
    delivered++;
  }

  return { delivered };
}

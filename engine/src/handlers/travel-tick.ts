/**
 * Travel lifecycle — player arrivals and shipment deliveries.
 * Includes DEA profiling for Amtrak/Greyhound, highway interdiction,
 * and shipment interception with renamed methods.
 */

import * as Q from '../db/queries.js';
import { DRUGS } from '../config/drugs.js';
import { TRAVEL_SUSPICION } from '../config/law.js';
import { AMSTERDAM } from '../config/amsterdam.js';
import { isSimMode, getVirtualDate } from '../sim/sim-clock.js';
import { getSourceCityConfig, isSourceCity } from '../config/source-cities.js';
import { TRANSIT_RISK, SHIPPING_METHODS, SHIPPING_RISK_MODIFIERS } from '../config/travel.js';
import type { ShippingMethod } from '../config/travel.js';
import { getAgentState, setAgentState } from '../db/agent-state.js';
import type { CopState } from '../db/agent-state.js';
import { HOTEL_RATES, HOTEL_CONFIG } from '../config/economy.js';
import { randomUUID as uuidv4 } from 'crypto';
import { generateArrivalIntel } from './ear-tick.js';
import { simLogger } from '../sim/sim-logger.js';
import { SMUGGLE_PATTERN } from '../config/amsterdam.js';
import { query as rawQuery } from '../db/sqlite.js';
import { getActiveEventsForCity } from './city-events-tick.js';
import { findAmtrakRoute } from '../config/travel.js';

/** Process travel arrivals — players who have arrived at their destination */
export async function processTravelArrivals(): Promise<void> {
  const arrivals = await Q.getArrivedTravels(isSimMode() ? getVirtualDate() : undefined);
  if (arrivals.length === 0) return;

  // Accumulators for summary log
  const arrivedPlayers: string[] = [];
  let totalSpotsDiscovered = 0;
  let totalCaseErosions = 0;
  let totalCasesEroded = 0;
  let totalSuspicionFlags = 0;

  for (const travel of arrivals) {
    await Q.completeTravel(travel.id);
    await Q.updatePlayer(travel.player_id, {
      city: travel.to_city as any,
      current_location_type: 'street',
      current_location_id: null,
    } as any);

    // Per-city heat: NO instant heat drop on arrival — heat stays in each city
    // Reduced case erosion for cops in the old city (-3 instead of -10)
    let casesErodedThisPlayer = 0;
    if (travel.from_city !== travel.to_city) {
      const oldCityCops = await Q.getAgentsByArchetypeInCity('cop', travel.from_city);
      for (const cop of oldCityCops) {
        const copState = getAgentState<CopState>(cop);
        if (copState.active_case_target === travel.player_id && (copState.case_strength ?? 0) > 0) {
          copState.case_strength = Math.max(0, (copState.case_strength ?? 0) - TRAVEL_SUSPICION.case_erosion_on_travel);
          await Q.updateAgent(cop.id, { agent_state: setAgentState(copState) });
          casesErodedThisPlayer++;
          totalCasesEroded++;
        }
      }

      // Track travel suspicion — >3 trips in 7 days draws federal attention
      const suspicionResult = await trackTravelSuspicion(travel.player_id);
      if (suspicionResult.flagged) totalSuspicionFlags++;
    }

    // Auto-discover 2-3 public spots in the new city
    const publicSpots = await Q.getPublicSpotsInCity(travel.to_city, 3);
    let spotsDiscovered = 0;
    for (const spot of publicSpots) {
      const alreadyKnown = await Q.hasDiscoveredSpot(travel.player_id, spot.id);
      if (!alreadyKnown) {
        await Q.discoverSpot(travel.player_id, spot.id);
        spotsDiscovered++;
      }
    }
    totalSpotsDiscovered += spotsDiscovered;

    // Initialize faction standing in new city if not exists
    await Q.upsertFactionStanding(travel.player_id, travel.to_city, 0);

    // Per-player log for significant arrivals
    const player = await Q.getPlayer(travel.player_id);
    const pName = player?.street_name ?? travel.player_id.slice(0, 8);
    arrivedPlayers.push(pName);
    console.log(`[travel] ARRIVED: ${pName} ${travel.from_city}->${travel.to_city} via ${travel.method}. Discovered ${spotsDiscovered} spots.${casesErodedThisPlayer > 0 ? ` Case erosion: -${TRAVEL_SUSPICION.case_erosion_on_travel} on ${casesErodedThisPlayer} cases.` : ''}`);

    await Q.dispatchEvent('travel.arrival', {
      player_id: travel.player_id,
      from_city: travel.from_city,
      to_city: travel.to_city,
      method: travel.method,
      spots_discovered: spotsDiscovered,
    }, { targetPlayerId: travel.player_id });

    // The Ear — generate ambient intel on arrival in new city
    try {
      
      await generateArrivalIntel(travel.player_id, 'player', travel.to_city);
    } catch { /* non-fatal */ }

    // ── Companion deployment arrival logic ──
    try {
      // Check if this traveler IS a companion being deployed
      const traveler = await Q.getPlayer(travel.player_id);
      if (traveler?.player_role === 'companion' && traveler.boss_player_id) {
        const boss = await Q.getPlayer(traveler.boss_player_id);
        if (boss && (boss as any).companion_status === 'traveling') {
          const deployedCity = (boss as any).companion_deployed_city;
          if (travel.to_city === boss.city) {
            // Returning to boss → companion back with boss
            await Q.updatePlayer(boss.id, {
              companion_status: 'with_boss' as any,
              companion_deployed_city: null,
              companion_mission: null,
              companion_deployed_at: null,
            } as any);
            try {
              await Q.sendMessage(travel.player_id, 'player', boss.id, 'player',
                'I\'m back. What do you need?');
            } catch {}
          } else if (deployedCity && travel.to_city === deployedCity) {
            // Arriving at deployed city → mark as deployed
            await Q.updatePlayer(boss.id, {
              companion_status: 'deployed' as any,
            } as any);
            // Auto check-in to hotel if companion has cash
            try {
              const rate = HOTEL_RATES[travel.to_city] ?? 30;
              const minCash = rate * HOTEL_CONFIG.min_prepaid_days;
              const companionCash = traveler.cash_dirty + traveler.cash_clean;
              if (companionCash >= minCash) {
                const randomUUID = uuidv4;
                const prepaidDays = Math.min(7, Math.floor(companionCash / rate));
                const totalCost = rate * prepaidDays;
                const dirtyPortion = Math.min(traveler.cash_dirty, totalCost);
                const cleanPortion = totalCost - dirtyPortion;
                await Q.adjustCash(traveler.id, -dirtyPortion, -cleanPortion);
                await Q.createHotelStay({
                  id: randomUUID(),
                  player_id: traveler.id,
                  city: travel.to_city,
                  daily_rate: rate,
                  balance_prepaid: totalCost,
                });
              }
            } catch { /* hotel check-in is best-effort */ }

            try {
              await Q.sendMessage(travel.player_id, 'player', boss.id, 'player',
                `Landed in ${travel.to_city.split('_').map((w: string) => w[0].toUpperCase() + w.slice(1)).join(' ')}. I'm set up. Starting ${(boss as any).companion_mission ?? 'work'}.`);
            } catch {}
          }
        }
      }
    } catch { /* companion logic is non-critical */ }

    // ── Transit Risk Processing (DEA / Highway Interdiction) ──
    await processTransitRisk(travel.player_id, travel.method, travel.from_city, travel.to_city);

    // ── Source City Customs Check ──────────────────────────
    // When arriving FROM any source city to a non-source city, customs may check
    if (isSourceCity(travel.from_city) && !isSourceCity(travel.to_city)) {
      await processCustomsCheck(travel.player_id, travel.to_city, travel.from_city);
    }
  }

  // Summary log
  console.log(`[travel] Tick summary: ${arrivals.length} arrivals. ${totalSpotsDiscovered} spots discovered. ${totalCasesEroded} cases eroded. ${totalSuspicionFlags} suspicion flags.`);
  try {
    
    simLogger.tickCounters.travelArrivals += arrivals.length;
  } catch {}
}

/** Process shipment arrivals — deliver or intercept */
export async function processShipmentArrivals(): Promise<void> {
  const arrivals = await Q.getArrivedShipments(isSimMode() ? getVirtualDate() : undefined);
  if (arrivals.length === 0) return;

  let delivered = 0;
  let intercepted = 0;

  for (const shipment of arrivals) {
    const player = await Q.getPlayer(shipment.player_id);
    if (!player || !player.is_alive) {
      await Q.completeShipment(shipment.id, 'intercepted');
      continue;
    }

    // ── Pattern Recognition Interception Check ──
    // Stash house = anonymous (base risk only, no heat on catch)
    // Named property = escalating risk per repeat to same address
    

    let destIsStash = false;
    try {
      const destAssets = await Q.getPlayerAssetsByCity(shipment.player_id, shipment.to_city);
      destIsStash = destAssets.some(a =>
        a.asset_category === 'real_estate' && (a as any).operational_role === 'stash_house'
      );
    } catch { /* best-effort */ }

    let interceptChance: number;

    if (destIsStash && SMUGGLE_PATTERN.stash_house_anonymous) {
      // Anonymous — base risk only, no escalation
      interceptChance = SMUGGLE_PATTERN.ship_base_risk;
    } else {
      // Same-address pattern recognition
      interceptChance = SMUGGLE_PATTERN.ship_base_risk;
      try {
        const addrRows = await rawQuery<any>(
          `SELECT COUNT(*) as cnt FROM shipping
           WHERE player_id = ? AND to_city = ? AND status IN ('in_transit','delivered','intercepted')
           AND departs_at >= datetime('now', '-30 days') AND id != ?`,
          [shipment.player_id, shipment.to_city, shipment.id]
        );
        const priorShips = addrRows[0]?.cnt ?? 0;
        if (priorShips > 0) {
          const escTable = SMUGGLE_PATTERN.ship_same_address_escalation;
          const escIndex = Math.min(priorShips - 1, escTable.length - 1);
          interceptChance = escTable[escIndex];
        }
      } catch { /* best-effort */ }
    }

    // Heat still adds marginal risk
    if (player.heat >= 50) interceptChance += SHIPPING_RISK_MODIFIERS.high_heat;
    interceptChance += player.heat * 0.001;

    // Heavy package (large quantity)
    if (shipment.quantity >= 100) interceptChance += SHIPPING_RISK_MODIFIERS.heavy_package;

    // International origin
    const intlCities = ['amsterdam', 'medellin', 'tijuana'];
    if (intlCities.includes(shipment.from_city)) {
      interceptChance += SHIPPING_RISK_MODIFIERS.international_origin;
    }

    // City event at destination (DEA raid = +5%)
    try {

      const destEvents = await getActiveEventsForCity(shipment.to_city);
      if (destEvents.some(e => e.event_type === 'dea_raid' || e.event_type === 'federal_sweep')) {
        interceptChance += 0.05;
      }
    } catch { /* best-effort */ }

    // Floor
    interceptChance = Math.max(0.01, interceptChance);

    if (Math.random() < interceptChance) {
      // Intercepted — drugs lost
      await Q.completeShipment(shipment.id, 'intercepted');

      // Stash house = anonymous, no heat. Named property = heat.
      const interceptHeat = (destIsStash && SMUGGLE_PATTERN.stash_house_anonymous) ? 0 : 10;
      if (interceptHeat > 0) await Q.adjustHeat(shipment.player_id, interceptHeat);
      intercepted++;
      console.log(`[travel] SHIPMENT INTERCEPTED: ${shipment.quantity} ${shipment.drug_type} via ${shipment.method} ${shipment.from_city}->${shipment.to_city} (chance: ${(interceptChance * 100).toFixed(1)}%)`);

      await Q.dispatchEvent('shipment.intercepted', {
        player_id: shipment.player_id,
        shipment_id: shipment.id,
        drug_type: shipment.drug_type,
        quantity: shipment.quantity,
        method: shipment.method,
        city: shipment.to_city,
      }, { priority: 'high', targetPlayerId: shipment.player_id, energy: 0.7 });
    } else {
      // Delivered — add inventory in destination city
      await Q.completeShipment(shipment.id, 'delivered');
      delivered++;

      const drugConfig = DRUGS[shipment.drug_type as keyof typeof DRUGS];
      await Q.addInventory({
        player_id: shipment.player_id,
        drug_type: shipment.drug_type,
        quantity: shipment.quantity,
        unit: drugConfig?.unit ?? 'unit',
        buy_price_per_unit: 0, // Already paid; this is a transfer
        connection_tier: 0,
        stash_location: shipment.to_city,
      });

      await Q.dispatchEvent('shipment.arrival', {
        player_id: shipment.player_id,
        shipment_id: shipment.id,
        drug_type: shipment.drug_type,
        quantity: shipment.quantity,
        to_city: shipment.to_city,
        delivered: true,
      }, { targetPlayerId: shipment.player_id });
    }
  }

  console.log(`[travel] Shipments: ${delivered} delivered, ${intercepted} intercepted (${arrivals.length} total).`);
  try {
    
    simLogger.tickCounters.shipmentsDelivered += delivered;
    simLogger.tickCounters.shipmentsIntercepted += intercepted;
  } catch {}
}

/**
 * Customs check when arriving from any source city.
 * Base chance varies by source city. If carrying body-strapped/swallowed/compartmented inventory,
 * everything is confiscated + massive heat. If clean, minor heat + passport flag risk.
 */
async function processCustomsCheck(playerId: string, arrivalCity: string, sourceCity: string): Promise<void> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return;

  const sourceCfg = getSourceCityConfig(sourceCity);
  if (!sourceCfg) return; // not a source city

  // Higher heat = higher customs attention
  let checkChance = sourceCfg.customs_check_chance;
  if (player.heat > sourceCfg.customs_heat_threshold) {
    checkChance += 0.20;
  }

  // Check for passport flag (accumulates over trips)
  const aiState = await Q.getPlayerAiState(playerId) ?? {};
  if (aiState.passportFlagged) {
    checkChance += 0.30;
  }

  const isChecked = Math.random() < checkChance;

  if (!isChecked) {
    await deliverBodyStrappedInventory(playerId, arrivalCity);
    return;
  }

  // Customs is checking...
  // Check for ALL body-carry stash tags (any source city's tag)
  const inventory = await Q.getInventory(playerId);
  const bodyCarryTags = ['__body_strap__', '__body_swallow__', '__car_compartment__'];
  const bodyCarried = inventory.filter(i => bodyCarryTags.includes(i.stash_location ?? '') && i.quantity > 0);

  if (bodyCarried.length > 0) {
    // CAUGHT — confiscate everything, massive heat
    for (const inv of bodyCarried) {
      await Q.reduceInventory(inv.id, inv.quantity);
    }

    await Q.adjustHeat(playerId, sourceCfg.customs_carrying_heat, arrivalCity);

    // Seize passport if they have one
    const assets = await Q.getPlayerAssets(playerId);
    const passport = assets.find(a => a.asset_category === 'document' && a.asset_name === 'Passport' && a.status === 'owned');
    if (passport) {
      await Q.updatePlayerAsset(passport.id, { status: 'seized' } as any);
    }

    const custPlayer = await Q.getPlayer(playerId);
    const custName = custPlayer?.street_name ?? playerId.slice(0, 8);
    const confSummary = bodyCarried.map(i => `${i.quantity} ${i.drug_type}`).join(', ');
    console.log(`[travel] CUSTOMS BUST: ${custName} arriving from ${sourceCity}. Confiscated: ${confSummary}. Heat +${sourceCfg.customs_carrying_heat}.${passport ? ' Passport seized.' : ''}`);

    await Q.dispatchEvent('source_city.customs_busted', {
      player_id: playerId,
      source_city: sourceCity,
      arrival_city: arrivalCity,
      items_confiscated: bodyCarried.map(i => ({ drug: i.drug_type, quantity: i.quantity })),
      heat_added: sourceCfg.customs_carrying_heat,
      passport_seized: !!passport,
    }, { priority: 'high', targetPlayerId: playerId, energy: 0.9 });

  } else {
    // Checked but clean — minor heat, possible passport flag
    await Q.adjustHeat(playerId, sourceCfg.customs_clean_heat, arrivalCity);

    // Roll passport flag (Amsterdam-specific but applies to all passport cities)
    const flagChance = sourceCfg.extras?.passport_flag_chance ?? 0.05;
    if (!aiState.passportFlagged && Math.random() < flagChance) {
      aiState.passportFlagged = true;
      await Q.setPlayerAiState(playerId, aiState);
    }

    await deliverBodyStrappedInventory(playerId, arrivalCity);

    await Q.dispatchEvent('source_city.customs_clean', {
      player_id: playerId,
      source_city: sourceCity,
      arrival_city: arrivalCity,
      heat_added: sourceCfg.customs_clean_heat,
      passport_flagged: aiState.passportFlagged ?? false,
    }, { targetPlayerId: playerId });
  }
}

/** Move body-carried inventory (any source city stash tag) to the arrival city */
async function deliverBodyStrappedInventory(playerId: string, city: string): Promise<void> {
  const inventory = await Q.getInventory(playerId);
  const bodyCarryTags = ['__body_strap__', '__body_swallow__', '__car_compartment__'];
  const bodyStrapped = inventory.filter(i => bodyCarryTags.includes(i.stash_location!) && i.quantity > 0);

  for (const inv of bodyStrapped) {
    // Remove from body strap
    await Q.reduceInventory(inv.id, inv.quantity);

    // Re-add to destination city
    const drugConfig = DRUGS[inv.drug_type as keyof typeof DRUGS];
    await Q.addInventory({
      player_id: playerId,
      drug_type: inv.drug_type,
      quantity: inv.quantity,
      unit: drugConfig?.unit ?? 'unit',
      buy_price_per_unit: inv.buy_price_per_unit,
      connection_tier: inv.connection_tier,
      stash_location: city,
    });
  }
}

/** Track travel frequency — penalize frequent interstate movement */
async function trackTravelSuspicion(playerId: string): Promise<{ flagged: boolean }> {
  const aiState = await Q.getPlayerAiState(playerId) ?? {};
  const now = Date.now();
  const windowMs = TRAVEL_SUSPICION.trip_tracking_window_days * 24 * 3_600_000;

  // Filter to recent trips within window
  const recentTrips: number[] = (aiState.recentTrips ?? []).filter(
    (t: number) => now - t < windowMs
  );
  recentTrips.push(now);
  aiState.recentTrips = recentTrips;
  await Q.setPlayerAiState(playerId, aiState);

  // If over safe threshold, add heat to ALL cities (federal attention)
  const extraTrips = recentTrips.length - TRAVEL_SUSPICION.max_safe_trips;
  if (extraTrips > 0) {
    const penalty = TRAVEL_SUSPICION.heat_per_extra_trip;
    const cityHeats = await Q.getAllCityHeats(playerId);
    for (const ch of cityHeats) {
      await Q.adjustCityHeat(playerId, ch.city, penalty);
    }
    // Also apply to player's current city if not in the list
    const player = await Q.getPlayer(playerId);
    if (player?.city && !cityHeats.find(ch => ch.city === player.city)) {
      await Q.adjustCityHeat(playerId, player.city, penalty);
    }
    return { flagged: true };
  }
  return { flagged: false };
}

/**
 * Process transit-specific risk on arrival.
 * DEA profiling (Amtrak/Greyhound), highway interdiction (driving).
 * If player is carrying inventory and gets searched → arrest cascade.
 */
async function processTransitRisk(playerId: string, method: string, fromCity: string, toCity: string): Promise<void> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return;

  // Check if player is carrying any inventory
  const inventory = await Q.getInventory(playerId);
  const carrying = inventory.filter(i => i.quantity > 0);
  const isCarrying = carrying.length > 0;
  const totalUnits = carrying.reduce((sum, i) => sum + i.quantity, 0);

  let searchChance = 0;
  let detectionRate = 0;
  let heatPenalty = 0;

  if (method === 'amtrak') {
    // DEA profiles passengers at major stations
    searchChance = TRANSIT_RISK.amtrak_base_dea_chance;
    // Cash purchase flag (assume cash — most drug dealers pay cash)
    searchChance += TRANSIT_RISK.amtrak_cash_ticket_flag * 0.5; // 50% chance they paid cash
    searchChance += TRANSIT_RISK.amtrak_oneway_stack * 0.5;      // 50% chance one-way
    detectionRate = TRANSIT_RISK.amtrak_carrying_caught;
    heatPenalty = TRANSIT_RISK.amtrak_carrying_penalty_heat;

    // Known drug routes have higher DEA presence
    // Import route config to check dea_multiplier

    const route = findAmtrakRoute(fromCity as any, toCity as any);
    if (route) {
      const maxDeaMult = route.legs.length > 0 ? Math.max(...route.legs.map(l => l.dea_multiplier)) : 1.0;
      if (maxDeaMult > 1.0) {
        searchChance *= maxDeaMult;
      }
    }
  } else if (method === 'greyhound') {
    // DEA works buses but volume provides cover; cash is normal
    searchChance = TRANSIT_RISK.greyhound_base_dea_chance;
    // Bag sniff chance
    searchChance += TRANSIT_RISK.greyhound_bag_sniff_chance;
    detectionRate = TRANSIT_RISK.greyhound_carrying_caught;
    heatPenalty = TRANSIT_RISK.greyhound_carrying_penalty_heat;
  } else if (method === 'drive') {
    // Highway interdiction
    searchChance = TRANSIT_RISK.drive_highway_interdiction;

    // Vehicle modifiers
    const assets = await Q.getPlayerAssets(playerId);
    const vehicle = assets.find(a => a.asset_category === 'vehicle' && a.status === 'owned');
    if (vehicle) {
      if (vehicle.current_value > 50000) searchChance += TRANSIT_RISK.drive_luxury_profile;
      if (vehicle.asset_subtype === 'van' || vehicle.asset_subtype === 'truck') {
        searchChance += TRANSIT_RISK.drive_van_blend; // negative = reduces chance
      }
    }

    // If stopped, only 30% chance of actual search
    const stopped = Math.random() < searchChance;
    if (stopped) {
      searchChance = TRANSIT_RISK.drive_carrying_search;
    } else {
      return; // Not stopped, no risk
    }
    detectionRate = 0.80;
    heatPenalty = TRANSIT_RISK.drive_carrying_penalty_heat;
  } else {
    // Flying = no carry possible (enforced at purchase), border_crossing handled by customs
    return;
  }

  // Player heat increases profiling chance
  searchChance += player.heat * 0.002;

  // Roll for search
  if (Math.random() >= searchChance) return; // Not searched

  // Searched! If not carrying, just a scare
  if (!isCarrying) {
    await Q.adjustHeat(playerId, 2, toCity);
    await Q.dispatchEvent('transit.searched_clean', {
      player_id: playerId,
      method,
      city: toCity,
    }, { targetPlayerId: playerId });
    return;
  }

  // Carrying + searched — roll detection
  if (Math.random() >= detectionRate) {
    // Lucky — searched but drugs not found
    await Q.adjustHeat(playerId, 5, toCity);
    await Q.dispatchEvent('transit.searched_missed', {
      player_id: playerId,
      method,
      city: toCity,
      units_carried: totalUnits,
    }, { targetPlayerId: playerId });
    return;
  }

  // BUSTED — product seized, massive heat, arrest cascade
  for (const inv of carrying) {
    await Q.reduceInventory(inv.id, inv.quantity);
  }

  await Q.adjustHeat(playerId, heatPenalty, toCity);

  const player2 = await Q.getPlayer(playerId);
  const pName2 = player2?.street_name ?? playerId.slice(0, 8);
  const seizedSummary = carrying.map(i => `${i.quantity} ${i.drug_type}`).join(', ');
  console.log(`[travel] TRANSIT BUST: ${pName2} on ${method} ${fromCity}->${toCity}. Seized: ${seizedSummary}. Heat +${heatPenalty}.`);

  await Q.dispatchEvent('transit.busted', {
    player_id: playerId,
    method,
    city: toCity,
    items_seized: carrying.map(i => ({ drug: i.drug_type, quantity: i.quantity })),
    heat_added: heatPenalty,
  }, { priority: 'high', targetPlayerId: playerId, energy: 0.9 });
}

/**
 * Asset lifecycle — heat from visible assets, weekly maintenance, venue revenue.
 */

import * as Q from '../db/queries.js';
import { VENUES, ASSETS, LIFESTYLE } from '../config/economy.js';
import type { AssetDef, VenueType, LifestyleTier } from '../config/economy.js';
import type { City } from '../config/cities.js';
import { calculateAssetHeat } from '../engine/ring.js';
import { findTemplate, DEPRECIATION_CONFIG } from '../config/asset-catalog.js';
import { processGirlfriendMaintenance } from '../engine/girlfriend.js';
import { PARTY_MODE } from '../config/mode.js';

/** Visible assets generate ongoing heat — high-profile lifestyle draws attention */
export async function processAssetHeat(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let playersAffected = 0;
  let totalHeatAdded = 0;

  for (const p of players) {
    if (p.status === 'in_jail' || p.status === 'in_prison') continue;

    const visibleValue = await Q.getVisibleAssetValue(p.id);
    if (visibleValue <= 0) continue;

    const heatGain = calculateAssetHeat(visibleValue);
    if (heatGain > 0) {
      await Q.adjustHeat(p.id, heatGain);
      playersAffected++;
      totalHeatAdded += heatGain;
    }
  }

  if (playersAffected > 0) {
    console.log(`[assets] heat: ${playersAffected} players gained ${totalHeatAdded.toFixed(1)} total heat from visible assets`);
  }
}

/** Weekly: deduct maintenance costs for assets that have them (yacht dock fees, etc.) */
export async function processAssetMaintenance(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let totalMaintenancePaid = 0;
  let playersPaying = 0;

  for (const p of players) {
    const assets = await Q.getPlayerAssets(p.id);
    let totalMaintenance = 0;

    // Build flat list of legacy asset definitions for maintenance lookup
    const allDefs: AssetDef[] = [
      ...ASSETS.communication,
      ...ASSETS.vehicles,
      ...ASSETS.real_estate,
      ...ASSETS.status_items,
    ];

    for (const asset of assets) {
      // Try template catalog first, then legacy
      const template = findTemplate(asset.asset_name);
      if (template?.weekly_maintenance) {
        totalMaintenance += template.weekly_maintenance;
      } else {
        const def = allDefs.find(d => d.name === asset.asset_name);
        if (def?.weekly_maintenance) {
          totalMaintenance += def.weekly_maintenance;
        }
      }
    }

    if (totalMaintenance > 0) {
      // Pay from clean cash first, then dirty
      // Maintenance always deducts (GREATEST(0,...) prevents negative), even if underfunded
      if (p.cash_clean >= totalMaintenance) {
        await Q.adjustCash(p.id, 0, -totalMaintenance);
      } else {
        const remainder = totalMaintenance - p.cash_clean;
        await Q.adjustCash(p.id, -remainder, -p.cash_clean);
      }
      await Q.logCashFlow(p.id, 'maintenance', -totalMaintenance, 'asset maintenance', p.city ?? undefined);
      totalMaintenancePaid += totalMaintenance;
      playersPaying++;
    }
  }

  if (playersPaying > 0) {
    console.log(`[assets] maintenance: ${playersPaying} players paid $${totalMaintenancePaid} total`);
  }
}

/** Weekly: apply depreciation/appreciation to assets based on template config */
export async function processAssetValueChanges(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let appreciated = 0;
  let depreciated = 0;

  for (const p of players) {
    const assets = await Q.getPlayerAssets(p.id);

    for (const asset of assets) {
      const template = findTemplate(asset.asset_name);
      if (!template) continue;

      let valueChange = 0;

      // Appreciation (real estate, art, investments)
      if (template.appreciation_rate && template.appreciation_rate > 0) {
        valueChange += asset.current_value * template.appreciation_rate;
      }

      // Depreciation (vehicles, electronics)
      if (template.depreciation_rate && template.depreciation_rate > 0) {
        valueChange -= asset.current_value * template.depreciation_rate;
      }

      // Condition decay (all assets)
      const newCondition = Math.max(
        DEPRECIATION_CONFIG.min_condition,
        asset.condition_pct - DEPRECIATION_CONFIG.condition_decay_per_week
      );

      if (valueChange !== 0 || newCondition !== asset.condition_pct) {
        const newValue = Math.max(1, Math.round(asset.current_value + valueChange));
        await Q.updatePlayerAsset(asset.id, {
          current_value: newValue,
          condition_pct: newCondition,
        } as any);
        if (valueChange > 0) appreciated++;
        else if (valueChange < 0) depreciated++;
      }
    }
  }

  if (appreciated > 0 || depreciated > 0) {
    console.log(`[assets] values: ${appreciated} appreciated, ${depreciated} depreciated`);
  }
}

/** Weekly: deduct girlfriend maintenance costs */
export async function processGirlfriendMaintenanceTick(): Promise<void> {
  const players = await Q.getAlivePlayers();
  for (const p of players) {
    await processGirlfriendMaintenance(p.id);
  }
}

/** Each venue earns weekly revenue, launders up to cap */
export async function processVenueRevenue(): Promise<void> {
  const venues = await Q.getAllActiveVenues();
  let revenueVenues = 0;
  let totalRevenue = 0;
  let totalLaundered = 0;

  for (const venue of venues) {
    const venueType = venue.venue_type as VenueType;
    const config = VENUES[venueType];

    // Player-owned venues use economy config
    if (venue.player_id && config) {
      let revenue = config.weekly_revenue;

      // Harassment penalty — high harassment reduces revenue
      if (venue.harassment_level > 0) {
        // harassment_level 0-100, linear revenue penalty up to 50% at max harassment
        const harassmentPenalty = Math.min(0.50, venue.harassment_level / 200);
        revenue = Math.round(revenue * (1 - harassmentPenalty));
      }

      const launderCap = config.weekly_launder_cap;
      const launderRate = config.launder_rate;

      // Party mode venue revenue bonus — +10% when partying at own venue
      const venueOwner = await Q.getPlayer(venue.player_id);
      if (!venueOwner?.is_alive) continue; // Skip dead player venues
      const ownerMode = (venueOwner as any)?.player_mode ?? 'business';
      if (ownerMode === 'party') {
        revenue = Math.round(revenue * (1 + PARTY_MODE.venue_revenue_bonus));
      }

      // Mob tribute — if player venue is under an org, skim tribute off revenue
      const tributeRate = (venue as any).mob_tribute_rate ?? 0;
      const netRevenue = Math.round(revenue * (1 - tributeRate));

      // Add clean revenue (after tribute)
      await Q.adjustCash(venue.player_id, 0, netRevenue);
      revenueVenues++;
      totalRevenue += netRevenue;

      // Launder dirty cash — capped by BOTH the venue's launder cap AND its actual revenue
      const player = await Q.getPlayer(venue.player_id);
      if (player && player.is_alive && player.cash_dirty > 0) {
        const toLaunder = Math.min(player.cash_dirty, launderCap, netRevenue);
        const launderFee = toLaunder * launderRate;
        const cleanGain = toLaunder - launderFee;
        await Q.adjustCash(venue.player_id, -toLaunder, cleanGain);
        await Q.logCashFlow(venue.player_id, 'launder_fee', -launderFee, `venue launder (${venue.name})`, venue.city ?? undefined);
        totalLaundered += toLaunder;
      }
    }

    // World venues (NPC-owned) — no player payout, but track for VIP bonus later
  }

  if (revenueVenues > 0) {
    console.log(`[assets] venues: ${revenueVenues} earned $${totalRevenue} revenue, $${totalLaundered} laundered`);
  }
}

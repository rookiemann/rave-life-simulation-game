/**
 * Ring Engine — calculates player progression ring from asset values.
 *
 * Ring level is determined by total asset value (owned assets + venue value).
 * Visible assets contribute ongoing heat. The ring level feeds into:
 *   - Supplier trust (higher ring = eligible for tier upgrades)
 *   - The Ear quality (higher ring = better intel discovery)
 *   - Leaderboard position
 *   - Threat level (cops, rivals)
 */

import { RINGS, ASSET_HEAT, VENUES } from '../config/game.js';
import * as Q from '../db/queries.js';

export type RingLevel = 'street' | 'city' | 'faction' | 'cross_faction' | 'source';

const RING_ORDER: RingLevel[] = ['street', 'city', 'faction', 'cross_faction', 'source'];

export interface PlayerRingInfo {
  ring: RingLevel;
  label: string;
  totalAssetValue: number;
  visibleAssetValue: number;
  venueValue: number;
  assetCount: number;
  threat: string;
  nextRing: RingLevel | null;
  nextRingThreshold: number | null;
}

/**
 * Determine ring level from a total asset value.
 */
export function getRingFromValue(totalValue: number): RingLevel {
  for (const ring of RING_ORDER) {
    const threshold = RINGS[ring].max_asset_value;
    if (threshold !== null && totalValue <= threshold) {
      return ring;
    }
  }
  return 'source';
}

/**
 * Compare two rings. Returns negative if a < b, 0 if equal, positive if a > b.
 */
export function compareRings(a: RingLevel, b: RingLevel): number {
  return RING_ORDER.indexOf(a) - RING_ORDER.indexOf(b);
}

/**
 * Check if a player's ring meets a minimum requirement.
 */
export function meetsRingRequirement(playerRing: RingLevel, required: string): boolean {
  const reqIdx = RING_ORDER.indexOf(required as RingLevel);
  if (reqIdx === -1) return true; // unknown ring = no restriction
  return RING_ORDER.indexOf(playerRing) >= reqIdx;
}

/**
 * Calculate estimated venue value for a player.
 * Uses midpoint of buy_cost range for each venue type.
 */
async function getVenueValue(playerId: string): Promise<number> {
  const venues = await Q.getPlayerVenues(playerId);
  let total = 0;
  for (const v of venues) {
    const config = VENUES[v.venue_type as keyof typeof VENUES];
    if (config) {
      total += (config.buy_cost_min + config.buy_cost_max) / 2;
    }
  }
  return total;
}

/**
 * Full ring calculation for a player. Queries assets + venues.
 */
export async function calculatePlayerRing(playerId: string): Promise<PlayerRingInfo> {
  const [totalAssetValue, visibleAssetValue, assets, venueValue] = await Promise.all([
    Q.getTotalAssetValue(playerId),
    Q.getVisibleAssetValue(playerId),
    Q.getPlayerAssets(playerId),
    getVenueValue(playerId),
  ]);

  const combinedValue = totalAssetValue + venueValue;
  const ring = getRingFromValue(combinedValue);
  const ringIdx = RING_ORDER.indexOf(ring);
  const nextRing = ringIdx < RING_ORDER.length - 1 ? RING_ORDER[ringIdx + 1] : null;
  const nextRingThreshold = nextRing ? RINGS[nextRing].max_asset_value : null;

  return {
    ring,
    label: RINGS[ring].label,
    totalAssetValue: combinedValue,
    visibleAssetValue,
    venueValue,
    assetCount: assets.length,
    threat: RINGS[ring].threat,
    nextRing,
    nextRingThreshold,
  };
}

/**
 * Calculate the heat contribution from visible assets.
 * Called by tick handlers to add ongoing heat from lifestyle display.
 */
export function calculateAssetHeat(visibleAssetValue: number): number {
  return (visibleAssetValue / 100000) * ASSET_HEAT.visibility_heat_per_100k;
}

/**
 * Calculate heat spike from purchasing an asset with dirty cash.
 */
export function calculatePurchaseHeat(purchasePrice: number, paidWith: 'dirty' | 'clean' | 'mixed', assetHeatOverride?: number): number {
  if (paidWith === 'clean') return 0;

  const baseHeat = assetHeatOverride ?? (purchasePrice / 10000) * ASSET_HEAT.dirty_purchase_base_per_10k;
  const multiplier = paidWith === 'dirty' ? ASSET_HEAT.dirty_purchase_multiplier : ASSET_HEAT.dirty_purchase_multiplier * 0.5;
  return baseHeat * multiplier;
}

/**
 * Property Operations — owned real estate serves functional purposes.
 *
 * Roles a property can be assigned:
 *   stash_house: Hide inventory from seizure (cops find 30% less on arrest)
 *   safe_house: 2x heat decay when actively hiding at property
 *   none: Default decorative (leaderboard value only)
 */

import * as Q from '../db/queries.js';
import { STASH_CONFIG } from '../config/stash.js';
import { calculatePlayerRing } from './ring.js';

export type PropertyRole = 'none' | 'stash_house' | 'safe_house';

const VALID_ROLES: PropertyRole[] = ['none', 'stash_house', 'safe_house'];

export const PROPERTY_BONUSES = {
  stash_protection: 0.30,      // 30% fewer assets seized
  safe_house_heat_mult: 2.0,   // 2x heat decay
};

/**
 * Set a functional role on a player-owned real estate asset.
 * Only one property per role — setting a new stash_house removes the role from the previous one.
 */
export async function setPropertyRole(
  playerId: string,
  assetId: string,
  role: PropertyRole,
): Promise<{ success: boolean; message: string }> {
  if (!VALID_ROLES.includes(role)) {
    return { success: false, message: `Invalid role. Must be one of: ${VALID_ROLES.join(', ')}` };
  }

  const asset = await Q.getPlayerAsset(assetId);
  if (!asset) {
    return { success: false, message: 'Asset not found' };
  }
  if (asset.player_id !== playerId) {
    return { success: false, message: 'You do not own this asset' };
  }
  if (asset.status !== 'owned') {
    return { success: false, message: 'Asset is not currently owned' };
  }
  if (asset.asset_category !== 'real_estate') {
    return { success: false, message: 'Only real estate can be assigned a property role' };
  }

  // If assigning a functional role (not 'none'), enforce limits
  if (role !== 'none') {
    const allAssets = await Q.getPlayerAssets(playerId);

    if (role === 'stash_house') {
      // Stash houses: allow multiple up to ring-based limit
      const ringInfo = await calculatePlayerRing(playerId);
      const maxStash = STASH_CONFIG.max_stash_houses_by_ring[ringInfo.ring] ?? 1;
      const currentStashCount = allAssets.filter(
        a => a.asset_category === 'real_estate' && a.id !== assetId && a.operational_role === 'stash_house'
      ).length;
      if (currentStashCount >= maxStash) {
        return {
          success: false,
          message: `At ${ringInfo.ring} ring you can have max ${maxStash} stash houses. You have ${currentStashCount}.`,
        };
      }
    } else {
      // safe_house: one-per-type limit (clear previous)
      for (const a of allAssets) {
        if (a.asset_category === 'real_estate' && a.id !== assetId && a.operational_role === role) {
          await Q.updatePlayerAsset(a.id, { operational_role: 'none' } as any);
        }
      }
    }
  }

  await Q.updatePlayerAsset(assetId, { operational_role: role } as any);

  const roleLabels: Record<PropertyRole, string> = {
    none: 'decorative (leaderboard only)',
    stash_house: 'stash house — 30% seizure protection',
    safe_house: 'safe house — 2x heat decay',
  };

  return {
    success: true,
    message: `Property set to ${roleLabels[role]}.`,
  };
}

/**
 * Get aggregate property bonuses for a player based on their assigned property roles.
 */
export async function getPropertyBonuses(playerId: string): Promise<{
  stashProtection: number;
  heatDecayMultiplier: number;
}> {
  const assets = await Q.getPlayerAssets(playerId);

  let heatDecayMultiplier = 1.0;

  // Count ALL stash_house properties for diminishing returns
  let stashCount = 0;
  for (const a of assets) {
    if (a.asset_category !== 'real_estate' || a.status !== 'owned') continue;

    switch (a.operational_role) {
      case 'stash_house':
        stashCount++;
        break;
      case 'safe_house':
        heatDecayMultiplier = PROPERTY_BONUSES.safe_house_heat_mult;
        break;
    }
  }

  // Apply diminishing seizure protection per stash house
  let stashProtection = 0;
  const protectionPerStash = STASH_CONFIG.seizure_protection_per_stash;
  for (let i = 0; i < stashCount && i < protectionPerStash.length; i++) {
    stashProtection += protectionPerStash[i];
  }

  return { stashProtection, heatDecayMultiplier };
}

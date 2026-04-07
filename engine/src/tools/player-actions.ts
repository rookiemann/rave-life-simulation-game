/**
 * Player action tools — buy/sell assets, upgrade lifestyle.
 * These are player-facing actions (category: 'player'), not AI agent tools.
 * Called by the game server when a player takes an action.
 */

import type { ToolDefinition } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';
import { ASSETS, ASSET_HEAT, LIFESTYLE, RINGS } from '../config/game.js';
import type { AssetDef, LifestyleTier, City } from '../config/game.js';
import type { AssetCategory, PaidWith } from '../db/models.js';
import { calculatePurchaseHeat, getRingFromValue } from '../engine/ring.js';
import { findTemplate, resolveAssetPrice, meetsRingGate } from '../config/asset-catalog.js';
import type { AssetTemplate } from '../config/asset-catalog.js';

// ── Helpers ─────────────────────────────────────────────

/** Flatten all legacy asset catalog entries into one array with their category. */
function getAllAssetDefs(): Array<AssetDef & { category: AssetCategory }> {
  const result: Array<AssetDef & { category: AssetCategory }> = [];
  for (const [cat, defs] of Object.entries(ASSETS)) {
    for (const def of defs) {
      result.push({ ...def, category: cat as AssetCategory });
    }
  }
  return result;
}

/** Get the price for a legacy asset (fixed or random within range). */
function resolvePrice(def: AssetDef): number {
  if (def.price != null) return def.price;
  if (def.price_min != null && def.price_max != null) {
    return Math.round(def.price_min + Math.random() * (def.price_max - def.price_min));
  }
  return 0;
}

/** Depreciation rate when selling — assets sell at 60-80% of current value. */
const SELL_DEPRECIATION = 0.70; // 70% of current value

// ════════════════════════════════════════════════════════════
// BUY ASSET
// ════════════════════════════════════════════════════════════

export const buyAssetDef: ToolDefinition = {
  name: 'buy_asset',
  description: 'Purchase an asset (vehicle, property, communication device, status item). Generates heat when buying with dirty cash.',
  parameters: [
    { name: 'player_id', type: 'string', description: 'Player purchasing the asset', required: true },
    { name: 'asset_name', type: 'string', description: 'Name of the asset from the catalog', required: true },
    { name: 'city', type: 'string', description: 'City where the asset is registered/located', required: true },
    { name: 'paid_with', type: 'string', description: 'Payment method: dirty, clean, or mixed', required: true },
    { name: 'operational_role', type: 'string', description: 'Optional role: daily_driver, smuggling, stash, safe_house', required: false },
  ],
  category: 'player',
};

export const buyAssetExec: ToolExecutorFn = async (args) => {
  const playerId = args.player_id as string;
  const assetName = args.asset_name as string;
  const city = args.city as string;
  const paidWith = args.paid_with as PaidWith;
  const operationalRole = (args.operational_role as string) || null;

  // Validate required fields
  if (!playerId || !assetName || !city || !paidWith) {
    return { success: false, error: 'player_id, asset_name, city, and paid_with are required' };
  }
  if (!['dirty', 'clean', 'mixed'].includes(paidWith)) {
    return { success: false, error: 'paid_with must be dirty, clean, or mixed' };
  }

  // Validate asset exists in template catalog, legacy catalog, or create synthetic for LLM-generated names
  let template = findTemplate(assetName);
  const allDefs = template ? null : getAllAssetDefs();
  const legacyDef = template ? null : allDefs!.find(d => d.name === assetName);

  if (!template && !legacyDef) {
    // LLM-generated asset name — create a synthetic template so it can still be purchased
    const { getOrCreateTemplate } = await import('../brain/asset-generator.js');
    const totalVal = await Q.getTotalAssetValue(playerId);
    const ring = getRingFromValue(totalVal);
    // Infer category from name heuristics
    const nameLower = assetName.toLowerCase();
    const inferredCategory = /car|truck|bike|motor|bmw|honda|chevy|ford|jeep|boat|ride/i.test(nameLower) ? 'vehicle'
      : /chain|watch|ring|gold|diamond|grill|jacket|shoe|jordan|fur|coat|versace|gucci|beeper|pager|skytel|motorola/i.test(nameLower) ? 'status_item'
      : /house|condo|apartment|warehouse|property/i.test(nameLower) ? 'real_estate'
      : /phone|radio|encrypted/i.test(nameLower) ? 'communication'
      : 'status_item';
    // Price range based on ring
    const priceRanges: Record<string, [number, number]> = {
      street: [200, 12000], city: [5000, 75000], faction: [20000, 200000],
      cross_faction: [50000, 500000], source: [200000, 2000000],
    };
    template = getOrCreateTemplate(assetName, inferredCategory, ring, priceRanges[ring] ?? [200, 12000]);
  }

  // Get player — need city and ring for template catalog
  const player = await Q.getPlayer(playerId);
  if (!player) return { success: false, error: 'Player not found' };
  if (!player.is_alive) return { success: false, error: 'Player is dead' };
  if (player.status === 'in_jail' || player.status === 'in_prison') {
    return { success: false, error: 'Cannot purchase assets while incarcerated' };
  }

  const playerCity = (city || player.city) as City;

  let def: (AssetDef & { category: AssetCategory }) | undefined;
  let price: number;

  if (template) {
    // Ring gate check
    const totalAssetValue = await Q.getTotalAssetValue(playerId);
    const playerRing = getRingFromValue(totalAssetValue);
    if (!meetsRingGate(playerRing, template.ring_gate)) {
      return { success: false, error: `You need ${template.ring_gate} ring level to purchase ${assetName}. Current: ${playerRing}` };
    }
    // City filter check
    if (template.city_filter && !template.city_filter.includes(playerCity)) {
      return { success: false, error: `${assetName} is not available in ${playerCity}` };
    }
    // Resolve price with city multiplier
    price = resolveAssetPrice(template, playerCity);
    def = {
      name: template.base_name,
      subtype: template.subtype,
      category: template.category as AssetCategory,
      visible: template.visible,
      seizable: template.seizable,
      utility: template.utility,
      heat_on_dirty_purchase: template.heat_on_dirty_purchase,
      weekly_maintenance: template.weekly_maintenance,
    };
  } else {
    def = legacyDef!;
    price = resolvePrice(def);
  }

  if (price <= 0) return { success: false, error: 'Asset has no valid price' };

  // Dirty cash surcharge — seller charges a "don't ask" premium.
  // Scales with price: 10% on cheap stuff, up to 40% on big purchases.
  let finalPrice = price;
  const usesDirty = paidWith === 'dirty' || paidWith === 'mixed';
  if (usesDirty) {
    const surchargeRate = Math.min(0.40, 0.10 + (price / 100000) * 0.30);
    finalPrice = Math.round(price * (1 + surchargeRate));
  }

  // Check funds based on payment method
  const totalCash = player.cash_dirty + player.cash_clean;
  if (paidWith === 'dirty' && player.cash_dirty < finalPrice) {
    return { success: false, error: `Insufficient dirty cash. Need $${finalPrice.toLocaleString()} (includes cash surcharge), have $${player.cash_dirty.toLocaleString()}` };
  }
  if (paidWith === 'clean' && player.cash_clean < finalPrice) {
    return { success: false, error: `Insufficient clean cash. Need $${finalPrice.toLocaleString()}, have $${player.cash_clean.toLocaleString()}` };
  }
  if (paidWith === 'mixed' && totalCash < finalPrice) {
    return { success: false, error: `Insufficient total cash. Need $${finalPrice.toLocaleString()}, have $${totalCash.toLocaleString()}` };
  }

  // Deduct cash
  if (paidWith === 'dirty') {
    await Q.adjustCash(playerId, -finalPrice, 0);
  } else if (paidWith === 'clean') {
    await Q.adjustCash(playerId, 0, -finalPrice);
  } else {
    // Mixed: use dirty first, then clean
    const dirtyPortion = Math.min(player.cash_dirty, finalPrice);
    const cleanPortion = finalPrice - dirtyPortion;
    await Q.adjustCash(playerId, -dirtyPortion, -cleanPortion);
  }
  await Q.logCashFlow(playerId, 'asset_purchase', -finalPrice, `${def.name} (${paidWith})`, player.city ?? undefined);

  // Calculate heat from purchase
  const heatFromPurchase = calculatePurchaseHeat(price, paidWith, def.heat_on_dirty_purchase);
  if (heatFromPurchase > 0) {
    await Q.adjustHeat(playerId, heatFromPurchase);
  }

  // Determine visibility and seizability (use defaults if not specified)
  const assetVisible = def.visible !== false; // default true
  const isSeizable = def.seizable !== false; // default true

  // Create asset ownership record
  const assetId = await Q.createPlayerAsset({
    player_id: playerId,
    asset_category: def.category,
    asset_name: assetName,
    asset_subtype: def.subtype,
    city,
    purchase_price: finalPrice,
    current_value: price,
    paid_with: paidWith,
    condition_pct: 100,
    is_visible: assetVisible,
    is_seizable: isSeizable,
    status: 'owned',
    operational_role: operationalRole,
    seized_by_case_id: null,
    heat_generated: heatFromPurchase,
  });

  // Check if this changes the player's ring level
  const totalAssetValue = await Q.getTotalAssetValue(playerId);
  const newRing = getRingFromValue(totalAssetValue);
  const ringLabel = RINGS[newRing]?.label ?? newRing;

  const result = [
    `Purchased ${assetName} for $${price.toLocaleString()} (${paidWith} cash).`,
    heatFromPurchase > 0 ? `Heat generated: +${heatFromPurchase.toFixed(1)}` : null,
    `Total asset value: $${totalAssetValue.toLocaleString()} — ${ringLabel}`,
    def.utility === 'connection_unlock' ? `This asset may attract higher-tier connections.` : null,
  ].filter(Boolean).join(' ');

  return {
    success: true,
    result,
    sideEffects: [{
      type: 'asset.purchase',
      source: playerId,
      target: playerId,
      data: {
        assetId,
        assetName,
        category: def.category,
        subtype: def.subtype,
        price,
        paidWith,
        heatGenerated: heatFromPurchase,
        city,
        utility: def.utility,
        newRing,
        totalAssetValue,
      },
      importance: price >= 100000 ? 6 : price >= 25000 ? 4 : 2,
      timestamp: Date.now(),
    }],
  };
};

// ════════════════════════════════════════════════════════════
// SELL ASSET
// ════════════════════════════════════════════════════════════

export const sellAssetDef: ToolDefinition = {
  name: 'sell_asset',
  description: 'Sell an owned asset at depreciated market value. Proceeds are clean cash.',
  parameters: [
    { name: 'player_id', type: 'string', description: 'Player selling the asset', required: true },
    { name: 'asset_id', type: 'string', description: 'ID of the player_assets row to sell', required: true },
  ],
  category: 'player',
};

export const sellAssetExec: ToolExecutorFn = async (args) => {
  const playerId = args.player_id as string;
  const assetId = args.asset_id as string;

  if (!playerId || !assetId) {
    return { success: false, error: 'player_id and asset_id are required' };
  }

  const player = await Q.getPlayer(playerId);
  if (!player) return { success: false, error: 'Player not found' };
  if (!player.is_alive) return { success: false, error: 'Player is dead' };

  const asset = await Q.getPlayerAsset(assetId);
  if (!asset) return { success: false, error: 'Asset not found' };
  if (asset.player_id !== playerId) return { success: false, error: 'You do not own this asset' };
  if (asset.status !== 'owned') return { success: false, error: `Asset is ${asset.status}, cannot sell` };

  // Calculate sale price (depreciation from current value)
  const salePrice = Math.round(asset.current_value * SELL_DEPRECIATION);

  // Mark asset as sold
  await Q.updatePlayerAsset(assetId, { status: 'sold' as any });

  // Add clean cash (sale proceeds are legitimate)
  await Q.adjustCash(playerId, 0, salePrice);

  // Check new ring level
  const totalAssetValue = await Q.getTotalAssetValue(playerId);
  const newRing = getRingFromValue(totalAssetValue);
  const ringLabel = RINGS[newRing]?.label ?? newRing;

  return {
    success: true,
    result: `Sold ${asset.asset_name} for $${salePrice.toLocaleString()} (clean). Total assets: $${totalAssetValue.toLocaleString()} — ${ringLabel}`,
    sideEffects: [{
      type: 'asset.sold',
      source: playerId,
      target: playerId,
      data: {
        assetId,
        assetName: asset.asset_name,
        category: asset.asset_category,
        salePrice,
        originalPrice: asset.purchase_price,
        newRing,
        totalAssetValue,
      },
      importance: 3,
      timestamp: Date.now(),
    }],
  };
};

// ════════════════════════════════════════════════════════════
// UPGRADE LIFESTYLE
// ════════════════════════════════════════════════════════════

export const upgradeLifestyleDef: ToolDefinition = {
  name: 'upgrade_lifestyle',
  description: 'Change your lifestyle tier (where you live). Higher tiers cost more weekly but signal status.',
  parameters: [
    { name: 'player_id', type: 'string', description: 'Player upgrading', required: true },
    { name: 'new_tier', type: 'string', description: 'Target tier: crash_pad, studio, apartment, condo, penthouse', required: true },
  ],
  category: 'player',
};

const LIFESTYLE_ORDER: LifestyleTier[] = ['homeless', 'crash_pad', 'studio', 'apartment', 'condo', 'penthouse'];

export const upgradeLifestyleExec: ToolExecutorFn = async (args) => {
  const playerId = args.player_id as string;
  const newTier = args.new_tier as LifestyleTier;

  if (!playerId || !newTier) {
    return { success: false, error: 'player_id and new_tier are required' };
  }

  if (!LIFESTYLE_ORDER.includes(newTier)) {
    return { success: false, error: `Invalid tier: ${newTier}. Options: ${LIFESTYLE_ORDER.join(', ')}` };
  }

  const player = await Q.getPlayer(playerId);
  if (!player) return { success: false, error: 'Player not found' };
  if (!player.is_alive) return { success: false, error: 'Player is dead' };
  if (player.status === 'in_jail' || player.status === 'in_prison') {
    return { success: false, error: 'Cannot change lifestyle while incarcerated' };
  }

  const currentTier = player.lifestyle_tier as LifestyleTier;
  if (currentTier === newTier) {
    return { success: false, error: `Already at ${newTier} tier` };
  }

  const city = player.city as City;
  if (!city) return { success: false, error: 'Player has no current city' };

  const tierConfig = LIFESTYLE[newTier];
  if (!tierConfig) return { success: false, error: 'Invalid lifestyle tier config' };

  const weeklyCost = tierConfig.weekly_cost[city] ?? 0;
  const totalCash = player.cash_dirty + player.cash_clean;

  // Require at least 2 weeks' worth of cash to upgrade (security deposit concept)
  const requiredCash = weeklyCost * 2;
  if (totalCash < requiredCash) {
    return { success: false, error: `Need at least $${requiredCash.toLocaleString()} to move to ${newTier} in ${city} ($${weeklyCost}/week × 2 weeks deposit)` };
  }

  // Deduct first week as deposit (from clean cash first)
  if (player.cash_clean >= weeklyCost) {
    await Q.adjustCash(playerId, 0, -weeklyCost);
  } else {
    const remainder = weeklyCost - player.cash_clean;
    await Q.adjustCash(playerId, -remainder, -player.cash_clean);
  }
  await Q.logCashFlow(playerId, 'rent', -weeklyCost, `lifestyle deposit: ${newTier}`, city);

  // Determine if upgrade or downgrade
  const currentIdx = LIFESTYLE_ORDER.indexOf(currentTier);
  const newIdx = LIFESTYLE_ORDER.indexOf(newTier);
  const isUpgrade = newIdx > currentIdx;
  const eventType = isUpgrade ? 'lifestyle.upgrade' : 'lifestyle.downgrade';

  await Q.updatePlayer(playerId, { lifestyle_tier: newTier as any });

  return {
    success: true,
    result: `${isUpgrade ? 'Upgraded' : 'Downgraded'} to ${tierConfig.label} in ${city}. Weekly cost: $${weeklyCost}/week.`,
    sideEffects: [{
      type: eventType,
      source: playerId,
      target: playerId,
      data: {
        previousTier: currentTier,
        newTier,
        city,
        weeklyCost,
      },
      importance: isUpgrade ? 4 : 5,
      timestamp: Date.now(),
    }],
  };
};

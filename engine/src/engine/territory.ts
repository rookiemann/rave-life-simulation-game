/**
 * Territory Control — calculates player's market share per city/drug.
 * Market share = player's recent sell volume / city's demand pool.
 * Benefits: sell price bonus at 20%+ share, tax collection at 50%+.
 */

import { query } from '../db/sqlite.js';
import { DEMAND_POOLS, DRUG_TYPES } from '../config/game.js';
import type { City, Drug } from '../config/game.js';

// ════════════════════════════════════════════════════════════
// TERRITORY CONFIG
// ════════════════════════════════════════════════════════════

/** Lookback window: 2880 ticks * 30s = 24h of game time */
const LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** Price bonus tiers based on market share % */
const PRICE_BONUS_TIERS: [number, number][] = [
  [40, 0.15],
  [30, 0.10],
  [20, 0.05],
];

/** Minimum share to enable tax collection */
const TAX_THRESHOLD = 50;

// ════════════════════════════════════════════════════════════
// CORE API
// ════════════════════════════════════════════════════════════

export interface TerritoryResult {
  shares: Record<string, number>;   // drug -> % share (0-100)
  totalShare: number;               // demand-weighted average
  priceBonus: number;               // 0-0.15 based on share
  canTax: boolean;                  // true if any drug share >= 50%
}

export interface TerritorySummary {
  topDealers: { playerId: string; share: number }[];
  totalDemand: number;
  totalSupply: number;
}

/**
 * Calculate a single player's market share across all drugs in a city.
 */
export async function calculatePlayerTerritory(
  playerId: string,
  city: string,
): Promise<TerritoryResult> {
  const cutoff = new Date(Date.now() - LOOKBACK_MS);

  // Single query: player's sell volume per drug in this city within lookback
  const rows = await query<{ drug_type: string; total_qty: number }>(
    `SELECT drug_type, SUM(quantity) AS total_qty
     FROM transaction_log
     WHERE player_id = ? AND city = ? AND action = 'sell' AND created_at >= ?
     GROUP BY drug_type`,
    [playerId, city, cutoff],
  );

  const volumeByDrug: Record<string, number> = {};
  for (const r of rows) {
    volumeByDrug[r.drug_type] = Number(r.total_qty);
  }

  const cityDemand = DEMAND_POOLS[city as City];
  if (!cityDemand) {
    return { shares: {}, totalShare: 0, priceBonus: 0, canTax: false };
  }

  const shares: Record<string, number> = {};
  let weightedShareSum = 0;
  let totalDemandSum = 0;
  let canTax = false;

  for (const drug of DRUG_TYPES) {
    const demand = cityDemand[drug];
    if (demand <= 0) continue;
    const vol = volumeByDrug[drug] ?? 0;
    const share = Math.min(100, (vol / demand) * 100);
    shares[drug] = Math.round(share * 100) / 100;
    weightedShareSum += share * demand;
    totalDemandSum += demand;
    if (share >= TAX_THRESHOLD) canTax = true;
  }

  const totalShare = totalDemandSum > 0
    ? Math.round((weightedShareSum / totalDemandSum) * 100) / 100
    : 0;

  const priceBonus = getPriceBonus(totalShare);

  return { shares, totalShare, priceBonus, canTax };
}

/**
 * City-wide territory summary: top dealers and supply/demand ratio.
 */
export async function getTerritorySummary(city: string): Promise<TerritorySummary> {
  const cutoff = new Date(Date.now() - LOOKBACK_MS);

  // Single query: all player sell volumes in this city
  const rows = await query<{ player_id: string; total_qty: number }>(
    `SELECT player_id, SUM(quantity) AS total_qty
     FROM transaction_log
     WHERE city = ? AND action = 'sell' AND created_at >= ?
     GROUP BY player_id
     ORDER BY total_qty DESC
     LIMIT 20`,
    [city, cutoff],
  );

  const cityDemand = DEMAND_POOLS[city as City];
  const totalDemand = cityDemand
    ? DRUG_TYPES.reduce((sum, d) => sum + cityDemand[d], 0)
    : 0;

  const totalSupply = rows.reduce((sum, r) => sum + Number(r.total_qty), 0);

  const topDealers = rows.map(r => ({
    playerId: r.player_id,
    share: totalDemand > 0
      ? Math.round((Number(r.total_qty) / totalDemand) * 10000) / 100
      : 0,
  }));

  return { topDealers, totalDemand, totalSupply };
}

// ════════════════════════════════════════════════════════════
// NPC RIVAL TERRITORY TAX
// ════════════════════════════════════════════════════════════

/** Threshold: NPC rivals take a cut when they control 30%+ of a drug in a city */
const RIVAL_TAX_THRESHOLD = 30;
/** Tax rate: 10% of revenue goes to "the locals" */
const RIVAL_TAX_RATE = 0.10;

export interface RivalTaxResult {
  taxed: boolean;
  taxRate: number;        // 0 or 0.10
  rivalShare: number;     // % of market NPC rivals control
  crewNegated: boolean;   // true if player's crew muscle blocked the tax
}

/**
 * Check if NPC rivals control enough of the market to tax the player.
 * Player's crew with 'protect' role can negate the tax.
 */
export async function getNPCRivalTax(
  playerId: string,
  city: string,
  drugType: string,
): Promise<RivalTaxResult> {
  const cutoff = new Date(Date.now() - LOOKBACK_MS);

  // Total sell volume for this drug in this city (all players + NPCs)
  const totalRows = await query<{ total_qty: number }>(
    `SELECT COALESCE(SUM(quantity), 0) AS total_qty
     FROM transaction_log
     WHERE city = ? AND drug_type = ? AND action = 'sell' AND created_at >= ?`,
    [city, drugType, cutoff],
  );
  const totalVolume = Number(totalRows[0]?.total_qty ?? 0);
  if (totalVolume === 0) return { taxed: false, taxRate: 0, rivalShare: 0, crewNegated: false };

  // Player's own volume
  const playerRows = await query<{ total_qty: number }>(
    `SELECT COALESCE(SUM(quantity), 0) AS total_qty
     FROM transaction_log
     WHERE player_id = ? AND city = ? AND drug_type = ? AND action = 'sell' AND created_at >= ?`,
    [playerId, city, drugType, cutoff],
  );
  const playerVolume = Number(playerRows[0]?.total_qty ?? 0);

  // Rival share = everything not the player's
  const rivalVolume = totalVolume - playerVolume;
  const rivalShare = Math.round((rivalVolume / totalVolume) * 100);

  if (rivalShare < RIVAL_TAX_THRESHOLD) {
    return { taxed: false, taxRate: 0, rivalShare, crewNegated: false };
  }

  // Check if player has crew on 'protect' role — negates the tax
  const protectors = await query<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM crew_members
     WHERE player_id = ? AND status = 'active' AND role = 'muscle'`,
    [playerId],
  );
  if ((protectors[0]?.cnt ?? 0) > 0) {
    return { taxed: false, taxRate: 0, rivalShare, crewNegated: true };
  }

  return { taxed: true, taxRate: RIVAL_TAX_RATE, rivalShare, crewNegated: false };
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function getPriceBonus(totalShare: number): number {
  for (const [threshold, bonus] of PRICE_BONUS_TIERS) {
    if (totalShare >= threshold) return bonus;
  }
  return 0;
}

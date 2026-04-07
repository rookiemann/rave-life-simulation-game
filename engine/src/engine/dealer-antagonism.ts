/**
 * Dealer Antagonism Engine — scales competition based on player dominance.
 *
 * When a player dominates a city's market (30%+ share), the world responds:
 *   - Existing AI dealers in that city get more aggressive strategies
 *   - New competing dealers may spawn specifically to challenge dominant players
 *   - Competing dealers form temporary alliances against dominant players
 *   - Higher ring = more dangerous rivals (better skills, more connections)
 *
 * The ceiling is the ECONOMY, not artificial caps:
 *   - Demand pools are finite (~$7M/day across 9 cities)
 *   - Saturation pricing crushes margins when supply > demand
 *   - More dealers = more competition = lower prices
 *   - Heat scales with volume — big operations attract federal attention
 *
 * Called from dealer-ai-tick every 30 ticks.
 */

import { query, execute } from '../db/sqlite.js';
import { CITIES } from '../config/game.js';
import { calculatePlayerRing, type RingLevel } from './ring.js';

// ════════════════════════════════════════════════════════════
// ANTAGONISM CONFIG
// ════════════════════════════════════════════════════════════

/** Market share thresholds that trigger escalating responses */
export const ANTAGONISM_TIERS = [
  { share: 50, label: 'kingpin',     rivalBoost: 3, strategyOverride: 'aggressive' as const, spawnChance: 0.30 },
  { share: 40, label: 'dominant',    rivalBoost: 2, strategyOverride: 'aggressive' as const, spawnChance: 0.15 },
  { share: 30, label: 'major',       rivalBoost: 1, strategyOverride: 'volume'     as const, spawnChance: 0.05 },
  { share: 20, label: 'established', rivalBoost: 0, strategyOverride: null,                  spawnChance: 0.00 },
] as const;

export type AntagonismLabel = typeof ANTAGONISM_TIERS[number]['label'];

/** Ring-based rival quality — higher ring players face tougher competition */
export const RING_RIVAL_QUALITY: Record<RingLevel, { minSkill: number; startingCash: [number, number]; connections: number }> = {
  street:        { minSkill: 15, startingCash: [15_000, 30_000],   connections: 1 },
  city:          { minSkill: 30, startingCash: [30_000, 60_000],   connections: 2 },
  faction:       { minSkill: 45, startingCash: [50_000, 100_000],  connections: 3 },
  cross_faction: { minSkill: 60, startingCash: [80_000, 150_000],  connections: 4 },
  source:        { minSkill: 75, startingCash: [100_000, 200_000], connections: 5 },
};

// ════════════════════════════════════════════════════════════
// ANALYSIS
// ════════════════════════════════════════════════════════════

export interface DominanceReport {
  playerId: string;
  playerName: string;
  city: string;
  ring: RingLevel;
  totalShare: number;          // weighted market share across all drugs
  dominantDrug: string | null; // drug with highest share
  dominantShare: number;       // share % for that drug
  antagonismTier: AntagonismLabel | 'minor';
  rivalBoost: number;          // how many extra aggressive rivals to assign
  shouldSpawnRival: boolean;   // whether to spawn a new challenger
}

/**
 * Analyze all cities for player dominance. Returns players who control
 * significant market share and the appropriate antagonism response.
 */
export async function analyzeDominance(): Promise<DominanceReport[]> {
  const reports: DominanceReport[] = [];
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000); // 24h lookback

  for (const city of CITIES) {
    // Get all human players with sell volume in this city
    const rows = await query<{
      player_id: string;
      street_name: string | null;
      username: string;
      drug_type: string;
      total_qty: number;
    }>(
      `SELECT t.player_id, p.street_name, p.username, t.drug_type,
              SUM(t.quantity) AS total_qty
       FROM transaction_log t
       JOIN players p ON p.id = t.player_id
       WHERE t.city = ? AND t.action = 'sell' AND t.created_at >= ?
         AND p.player_role = 'human' AND p.is_alive = 1
       GROUP BY t.player_id, p.street_name, p.username, t.drug_type`,
      [city, cutoff],
    );

    // Get total sell volume per drug (all dealers)
    const totalRows = await query<{ drug_type: string; total_qty: number }>(
      `SELECT drug_type, SUM(quantity) AS total_qty
       FROM transaction_log
       WHERE city = ? AND action = 'sell' AND created_at >= ?
       GROUP BY drug_type`,
      [city, cutoff],
    );
    const totalByDrug: Record<string, number> = {};
    for (const r of totalRows) totalByDrug[r.drug_type] = Number(r.total_qty);

    // Group by player
    const playerVolumes: Record<string, {
      name: string;
      drugs: Record<string, number>;
    }> = {};
    for (const r of rows) {
      if (!playerVolumes[r.player_id]) {
        playerVolumes[r.player_id] = {
          name: r.street_name ?? r.username,
          drugs: {},
        };
      }
      playerVolumes[r.player_id].drugs[r.drug_type] = Number(r.total_qty);
    }

    // Calculate dominance per player
    for (const [playerId, pv] of Object.entries(playerVolumes)) {
      let weightedShareSum = 0;
      let totalWeight = 0;
      let dominantDrug: string | null = null;
      let dominantShare = 0;

      for (const [drug, vol] of Object.entries(pv.drugs)) {
        const total = totalByDrug[drug] ?? 0;
        if (total === 0) continue;
        const share = (vol / total) * 100;
        weightedShareSum += share * total;
        totalWeight += total;
        if (share > dominantShare) {
          dominantShare = share;
          dominantDrug = drug;
        }
      }

      const totalShare = totalWeight > 0 ? weightedShareSum / totalWeight : 0;

      // Skip minor players
      if (totalShare < 20) continue;

      // Find antagonism tier
      const tier = ANTAGONISM_TIERS.find(t => totalShare >= t.share)
        ?? { share: 0, label: 'minor' as const, rivalBoost: 0, strategyOverride: null, spawnChance: 0 };

      const shouldSpawnRival = tier.spawnChance > 0 && Math.random() < tier.spawnChance;

      // Calculate ring dynamically (not stored in DB)
      const ringInfo = await calculatePlayerRing(playerId);

      reports.push({
        playerId,
        playerName: pv.name,
        city,
        ring: ringInfo.ring,
        totalShare: Math.round(totalShare * 100) / 100,
        dominantDrug,
        dominantShare: Math.round(dominantShare * 100) / 100,
        antagonismTier: tier.label,
        rivalBoost: tier.rivalBoost,
        shouldSpawnRival,
      });
    }
  }

  return reports;
}

// ════════════════════════════════════════════════════════════
// APPLY ANTAGONISM
// ════════════════════════════════════════════════════════════

/**
 * Apply antagonism: make existing AI dealers in the city more aggressive
 * when a human player is dominating. Updates the ai_state JSON column
 * on each AI dealer's player row.
 */
export async function applyAntagonism(reports: DominanceReport[]): Promise<void> {
  for (const report of reports) {
    if (report.rivalBoost <= 0) continue;

    // Find AI dealers in this city
    const aiDealers = await query<{ id: string; ai_state: string | null }>(
      `SELECT id, ai_state FROM players
       WHERE city = ? AND player_role = 'ai_dealer' AND is_alive = 1 AND status = 'active'`,
      [report.city],
    );

    for (const dealer of aiDealers) {
      try {
        const state = dealer.ai_state ? JSON.parse(dealer.ai_state) : {};

        // Set antagonism target — the AI decision engine will use this
        state.antagonism_target = report.playerId;
        state.antagonism_tier = report.antagonismTier;
        state.antagonism_drug = report.dominantDrug;

        // Boost strategy aggressiveness
        if (report.antagonismTier === 'kingpin' || report.antagonismTier === 'dominant') {
          state.strategy_override = 'aggressive';
        }

        await execute(
          `UPDATE players SET ai_state = ? WHERE id = ?`,
          [JSON.stringify(state), dealer.id],
        );
      } catch {
        // best-effort — don't let one bad row block the rest
      }
    }
  }
}

// ════════════════════════════════════════════════════════════
// RIVAL QUALITY
// ════════════════════════════════════════════════════════════

/**
 * Get rival quality parameters based on target player's ring level.
 * Used by the spawner to create appropriately challenging rivals.
 */
export function getRivalQualityForRing(ring: RingLevel): {
  minSkill: number;
  startingCash: [number, number];
  connections: number;
} {
  return RING_RIVAL_QUALITY[ring] ?? RING_RIVAL_QUALITY.street;
}

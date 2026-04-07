/**
 * Cop Pattern Recognition — detects player behavioral routines.
 *
 * When players fall into predictable patterns (same routes, timing,
 * volumes, drugs, connections), cops build cases faster.
 *
 * 5 detectors analyzing transaction_log for past 7 days.
 * Only runs when cop case_strength > 20. Cached per player with 15-min TTL.
 */

import { query as rawQuery } from '../db/sqlite.js';

export interface PatternAnalysis {
  patterns_detected: string[];
  pattern_count: number;
  case_multiplier: number; // 1.0 (none), 1.2 (1), 1.5 (2), 2.0 (3+)
  details: Record<string, any>;
}

// Cache: playerId -> { analysis, timestamp }
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const CACHE_MAX_SIZE = 100;
const patternCache = new Map<string, { analysis: PatternAnalysis; ts: number }>();

function evictOldest(): void {
  if (patternCache.size < CACHE_MAX_SIZE) return;
  let oldestKey: string | null = null;
  let oldestTs = Infinity;
  for (const [key, entry] of patternCache) {
    if (entry.ts < oldestTs) {
      oldestTs = entry.ts;
      oldestKey = key;
    }
  }
  if (oldestKey) patternCache.delete(oldestKey);
}

/**
 * Analyze player transaction patterns for cop case-building multiplier.
 */
export async function analyzePlayerPatterns(playerId: string): Promise<PatternAnalysis> {
  // Check cache (valid for 15 minutes)
  const now = Date.now();
  const cached = patternCache.get(playerId);
  if (cached && (now - cached.ts) < CACHE_TTL_MS) return cached.analysis;

  const patterns: string[] = [];
  const details: Record<string, any> = {};

  // Get last 7 days of transactions
  const txns = await getPlayerTransactionsForPatterns(playerId, 7);
  if (txns.length < 3) {
    const result: PatternAnalysis = { patterns_detected: [], pattern_count: 0, case_multiplier: 1.0, details: {} };
    evictOldest();
    patternCache.set(playerId, { analysis: result, ts: now });
    return result;
  }

  // 1. Route pattern: same buy-city→sell-city pair 3+ times
  const routeCounts = new Map<string, number>();
  const sellTxns = txns.filter(t => t.action === 'sell');
  for (const sell of sellTxns) {
    // Find most recent buy before this sell in a different city
    const buyEntries = txns.filter(t => t.action === 'buy' && t.created_at < sell.created_at && t.city !== sell.city);
    if (buyEntries.length > 0) {
      const lastBuy = buyEntries[buyEntries.length - 1];
      const route = `${lastBuy.city}->${sell.city}`;
      routeCounts.set(route, (routeCounts.get(route) ?? 0) + 1);
    }
  }
  for (const [route, count] of routeCounts) {
    if (count >= 3) {
      patterns.push('route');
      details.route = { pattern: route, count };
      break;
    }
  }

  // 2. Timing pattern: 4+ transactions in same 2-hour window
  const hourBuckets = new Map<number, number>();
  for (const tx of txns) {
    const hour = new Date(tx.created_at).getHours();
    const bucket = Math.floor(hour / 2) * 2; // 0, 2, 4, ..., 22
    hourBuckets.set(bucket, (hourBuckets.get(bucket) ?? 0) + 1);
  }
  for (const [bucket, count] of hourBuckets) {
    if (count >= 4) {
      patterns.push('timing');
      details.timing = { window: `${bucket}:00-${bucket + 2}:00`, count };
      break;
    }
  }

  // 3. Volume pattern: 5+ transactions within ±20% of median quantity
  const quantities = txns.map(t => t.quantity).sort((a, b) => a - b);
  const mid = Math.floor(quantities.length / 2);
  const median = quantities.length % 2 === 0
    ? (quantities[mid - 1] + quantities[mid]) / 2
    : quantities[mid];
  if (median > 0) {
    const lo = median * 0.8;
    const hi = median * 1.2;
    const nearMedian = quantities.filter(q => q >= lo && q <= hi).length;
    if (nearMedian >= 5) {
      patterns.push('volume');
      details.volume = { median, near_median_count: nearMedian };
    }
  }

  // 4. Drug pattern: 80%+ same drug_type
  const drugCounts = new Map<string, number>();
  for (const tx of txns) {
    drugCounts.set(tx.drug_type, (drugCounts.get(tx.drug_type) ?? 0) + 1);
  }
  for (const [drug, count] of drugCounts) {
    if (count / txns.length >= 0.80) {
      patterns.push('drug');
      details.drug = { type: drug, pct: Math.round((count / txns.length) * 100) };
      break;
    }
  }

  // 5. Connection pattern: 70%+ buys from same connection_id
  const buyTxns = txns.filter(t => t.action === 'buy' && t.connection_id);
  if (buyTxns.length >= 3) {
    const connCounts = new Map<string, number>();
    for (const tx of buyTxns) {
      connCounts.set(tx.connection_id!, (connCounts.get(tx.connection_id!) ?? 0) + 1);
    }
    for (const [connId, count] of connCounts) {
      if (count / buyTxns.length >= 0.70) {
        patterns.push('connection');
        details.connection = { connection_id: connId, pct: Math.round((count / buyTxns.length) * 100) };
        break;
      }
    }
  }

  // Calculate multiplier
  const n = patterns.length;
  const case_multiplier = n === 0 ? 1.0 : n === 1 ? 1.2 : n === 2 ? 1.5 : 2.0;

  const analysis: PatternAnalysis = {
    patterns_detected: patterns,
    pattern_count: n,
    case_multiplier,
    details,
  };

  evictOldest();
  patternCache.set(playerId, { analysis, ts: now });
  return analysis;
}

/**
 * Query transaction_log for pattern analysis.
 */
export async function getPlayerTransactionsForPatterns(
  playerId: string, daysBack: number,
): Promise<Array<{
  city: string; drug_type: string; quantity: number;
  connection_id: string | null; action: string; created_at: string;
}>> {
  return rawQuery<any>(
    `SELECT city, drug_type, quantity, connection_id, action, created_at
     FROM transaction_log
     WHERE player_id = ? AND created_at >= datetime('now', '-' || ? || ' days')
     ORDER BY created_at ASC`,
    [playerId, daysBack],
  );
}

/**
 * Decay tick — runs every slow tick (30s).
 * Gradually decays heat, case strength, loyalty, and other values.
 *
 * REWRITTEN for bulk DB operations:
 *   Before: ~3000+ individual DB round-trips per tick
 *   After:  ~20 queries total (batch reads + bulk writes)
 */

import * as Q from '../db/queries.js';
import { HEAT, COPS, HEAT_DECAY_TIERS, HEAT_FLOOR, FIRST_TIMER, PRISON } from '../config/law.js';
import { FACTION, CREW, PITFALLS, EARLY_GAME_PROTECTION } from '../config/social.js';
import { MODE_ADDICTION, getAddictionPenalties } from '../config/mode.js';
// DIRTY_CASH_RISK heat removed — dirty cash pressure is robbery risk, not heat
import { getAgentState, setAgentState } from '../db/agent-state.js';
import type { CopState } from '../db/agent-state.js';
import { decayPlayerTrust } from '../sim/player-social.js';
import { checkCompanionStiffed, checkProximity } from '../sim/companion-ai.js';
import { COMPANION_SOCIAL } from '../config/social.js';
import { randomUUID } from 'crypto';
import { getPlayerGirlfriendBenefits, hasGirlfriendAbility } from '../engine/girlfriend.js';
import * as CQ from '../db/connection-queries.js';
import { decayAllFondness } from '../engine/girlfriend-fondness.js';
import { deriveStatus } from '../sim/player-social.js';
import { REHAB } from '../config/mode.js';
import type { Player, Agent, DrugConnection, CrewMember, FactionConnection, Travel, PlayerInventory } from '../db/models.js';
import type { PlayerCityHeat } from '../db/models.js';

export async function runDecayTick(): Promise<void> {
  // Pre-fetch all shared data ONCE (these are cached per-tick anyway, but
  // fetching them here makes the flow explicit and guarantees cache priming)
  const players = await Q.getAlivePlayers();
  const playerIds = players.map(p => p.id);

  // Batch-fetch all per-player data in ~6 queries total
  const [allCityHeats, allTravel, allFactions, allConnections, allInventory] = await Promise.all([
    Q.batchGetAllCityHeats(playerIds),
    Q.batchGetAllActiveTravel(playerIds),
    Q.batchGetAllFactionStandings(playerIds),
    Q.batchGetAllConnections(playerIds),
    Q.batchGetAllInventories(playerIds),
  ]);

  // Build lookup maps (pure JS, zero DB)
  const cityHeatsByPlayer = groupBy(allCityHeats, h => h.player_id);
  const travelByPlayer = new Map<string, Travel>();
  for (const t of allTravel) {
    if (!travelByPlayer.has(t.player_id)) travelByPlayer.set(t.player_id, t);
  }
  const factionsByPlayer = groupBy(allFactions, f => f.player_id);
  const connectionsByPlayer = groupBy(allConnections, c => c.player_id);
  const inventoryByPlayer = groupBy(allInventory, i => i.player_id);

  // Pre-fetch companion data for heat decay bonus
  const companionMap = new Map<string, Player>();
  const companionIds = players.filter(p => p.companion_player_id).map(p => p.companion_player_id!);
  if (companionIds.length > 0) {
    const companions = players.filter(p => companionIds.includes(p.id));
    for (const c of companions) companionMap.set(c.id, c);
  }

  // Run all decay computations in parallel — they only READ from the
  // pre-fetched data and COLLECT writes. No DB calls inside loops.
  // Pre-fetch recent sell counts for lay-low heat decay bonus
  const recentSellMap = await Q.batchGetRecentSellCounts(playerIds, 48);

  const [heatWrites, copWrites, factionWrites, connectionWrites, crewWrites,
         addictionWrites, lawyerWrites, girlfriendWrites] = await Promise.all([
    computeHeatDecay(players, cityHeatsByPlayer, travelByPlayer, companionMap, recentSellMap),
    computeCopCaseDecay(),
    computeFactionDecay(players, factionsByPlayer),
    computeConnectionDecay(players, connectionsByPlayer),
    computeCrewDecay(),
    computeAddictionTick(players, inventoryByPlayer),
    computeLawyerDecay(),
    computeGirlfriendDecay(),
  ]);

  // Flush all writes in bulk — each uses a single connection + transaction
  await Promise.all([
    heatWrites.flush(),
    bulkWriteAgents(copWrites),
    bulkWriteFactions(factionWrites),
    bulkWriteConnections(connectionWrites),
    bulkWriteCrew(crewWrites),
    bulkWritePlayers(addictionWrites),
    bulkWriteAgents(lawyerWrites),
    bulkWriteAgents(girlfriendWrites),
  ]);

  // Summary logging
  const casesEroded = copWrites.filter(w => {
    const st = w.fields.agent_state ? JSON.parse(w.fields.agent_state) : {};
    return (st.case_strength ?? 0) > 0 || true; // all cop writes are erosions
  }).length;
  console.log(
    `[decay] Heat decayed for ${heatWrites.count ?? 0} players. ` +
    `Cases eroded: ${copWrites.length} cops. ` +
    `Loyalty decayed: ${crewWrites.length} crew members. ` +
    `Faction standings decayed: ${factionWrites.length}. ` +
    `Connections decayed: ${connectionWrites.length}. ` +
    `Addiction updated: ${addictionWrites.length}. ` +
    `Lawyers decayed: ${lawyerWrites.length}. ` +
    `Girlfriends decayed: ${girlfriendWrites.length}. ` +
    `(Hunger: handled by food-tick daily)`
  );

  // These three still do their own DB calls — they have complex logic
  // that's harder to batch. The tick cache means their getAlivePlayers()
  // calls are free (already cached above).
  await Promise.all([
    decayPlayerTrust(),
    decayCompanionTrust(),
    checkCompanionFinancials(),
    checkRehabRelapse(),
  ]);

  // Fondness decay (runs its own DB calls)
  try {
    await decayAllFondness();
  } catch { /* fondness system not migrated yet */ }
}

// ── Helper ─────────────────────────────────────────────

function groupBy<T>(items: T[], keyFn: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = keyFn(item);
    const arr = map.get(key);
    if (arr) arr.push(item);
    else map.set(key, [item]);
  }
  return map;
}

// ── Heat Decay (was ~990 queries → now 2 bulk writes) ───

interface HeatFlush {
  flush(): Promise<void>;
  count: number;
}

async function computeHeatDecay(
  players: Player[],
  cityHeatsByPlayer: Map<string, PlayerCityHeat[]>,
  travelByPlayer: Map<string, Travel>,
  companionMap: Map<string, Player>,
  recentSellMap?: Map<string, number>,
): Promise<HeatFlush> {
  const heatUpdates: Array<{ id: string; playerId: string; city: string; heat: number }> = [];
  const affectedPlayerIds = new Set<string>();
  const dealTickDecays: Array<{ playerId: string; city: string }> = [];

  // Batch-fetch safe_house bonuses for all players (uses cached getPlayerAssets)
  const safeHouseMultipliers = new Map<string, number>();
  try {
    const allAssets = await Q.batchGetOwnedAssets(players.map(p => p.id));
    for (const [pid, assets] of allAssets) {
      for (const a of assets) {
        if (a.asset_category === 'real_estate' && a.operational_role === 'safe_house') {
          safeHouseMultipliers.set(pid, 2.0); // safe_house = 2x heat decay
          break;
        }
      }
    }
  } catch { /* property check failed — no bonus */ }

  for (const p of players) {
    const cityHeats = cityHeatsByPlayer.get(p.id) ?? [];
    if (cityHeats.length === 0) continue;

    const activeTravel = travelByPlayer.get(p.id);

    // Companion proximity: only applies in current city
    let companionCity: string | null = null;
    if (p.companion_player_id) {
      const companion = companionMap.get(p.companion_player_id);
      if (companion?.is_alive && companion.city === p.city) {
        companionCity = p.city ?? null;
      }
    }

    for (const ch of cityHeats) {
      if (ch.heat <= 0) continue;

      // Tiered decay based on THIS city's heat
      let multiplier = HEAT_DECAY_TIERS.low.multiplier;
      if (ch.heat >= HEAT_DECAY_TIERS.max.threshold) multiplier = HEAT_DECAY_TIERS.max.multiplier;
      else if (ch.heat >= HEAT_DECAY_TIERS.high.threshold) multiplier = HEAT_DECAY_TIERS.high.multiplier;
      else if (ch.heat >= HEAT_DECAY_TIERS.medium.threshold) multiplier = HEAT_DECAY_TIERS.medium.multiplier;

      // Probation slows decay
      if (p.status === 'probation') {
        multiplier *= (1 / FIRST_TIMER.probation_heat_multiplier);
      }

      // Safe house property bonus: 2x decay multiplier
      if (safeHouseMultipliers.has(p.id)) {
        multiplier *= safeHouseMultipliers.get(p.id)!;
      }

      let decay = HEAT.decay_per_slow_tick * multiplier;

      // Girlfriend benefit: boost heat decay
      try {
        const gfBenefits = await getPlayerGirlfriendBenefits(p.id);
        if (gfBenefits.heat_reduction > 0) {
          decay *= (1 + gfBenefits.heat_reduction);
        }
      } catch { /* non-critical */ }

      // D20: Lay-low bonus — much faster heat decay while laying low
      const layLowUntil = (p as any).lay_low_until;
      if (layLowUntil && new Date(layLowUntil).getTime() > Date.now()) {
        decay *= 3.0; // 3x heat decay while laying low (safe house 2x already applied above)
      }

      // Absence bonus
      if (ch.city !== p.city) {
        decay *= HEAT.absence_decay_multiplier;
      }

      // Travel decay bonus
      if (activeTravel && activeTravel.from_city === ch.city) {
        decay += HEAT.travel_decay_bonus;
      }

      // Companion proximity bonus
      if (companionCity && ch.city === companionCity) {
        decay *= (1 + COMPANION_SOCIAL.proximity.same_city_heat_decay_bonus);
      }

      // Lawyer heat decay bonus: active lawyer connection grants +0.5 per tier per daily check
      // Lawyers are an ongoing defensive investment
      let playerHasLawyer = false;
      let playerLawyerTier = 0;
      try {
        const lawyerConns = await CQ.getConnectionsByType(p.id, 'lawyer' as any);
        const activeLawyer = lawyerConns.find(c => c.status === 'active' && c.trust_score > 0);
        if (activeLawyer) {
          playerHasLawyer = true;
          playerLawyerTier = 1;
          try {
            const agentId = activeLawyer.entity_a_id === p.id ? activeLawyer.entity_b_id : activeLawyer.entity_a_id;
            const agent = await Q.getAgent(agentId);
            if (agent?.agent_state) {
              const ls = JSON.parse(agent.agent_state);
              playerLawyerTier = ls.lawyer_tier ?? 1;
            }
          } catch { /* ignore */ }
          decay += 0.5 * playerLawyerTier;
        }
      } catch { /* lawyer check is non-critical */ }

      // Lay-low bonus: if player has no recent sales (48h), heat decays faster
      // This rewards players who stop dealing to cool off
      if ((HEAT as any).lay_low_decay_multiplier) {
        const recentSells = recentSellMap?.get(p.id) ?? -1; // -1 = not checked
        if (recentSells === 0) {
          decay *= (HEAT as any).lay_low_decay_multiplier;
        }
      }

      // D10: Heat floor — arrested cities never decay below floor
      // Tier-gated lawyer bypass: tier 3+ fully bypasses, tier 1-2 reduces floor to 8
      let floor = 0;
      if ((ch as any).arrested_in) {
        if (playerHasLawyer && playerLawyerTier >= (HEAT_FLOOR as any).lawyer_bypass_min_tier) {
          floor = 0; // tier 3-4: full bypass
        } else if (playerHasLawyer) {
          floor = (HEAT_FLOOR as any).lawyer_reduced_floor ?? 8; // tier 1-2: reduced floor
        } else {
          floor = HEAT_FLOOR.arrested_city_floor; // no lawyer: full floor of 15
        }
      }
      const newHeat = Math.max(floor, ch.heat - decay);
      heatUpdates.push({
        id: ch.id ?? randomUUID(),
        playerId: p.id,
        city: ch.city,
        heat: newHeat,
      });
      affectedPlayerIds.add(p.id);

      // Municipal exposure: decay consecutive_deal_ticks for cities where player is not present
      if (ch.city !== p.city && (ch as any).consecutive_deal_ticks > 0) {
        dealTickDecays.push({ playerId: p.id, city: ch.city });
      }
    }
  }

  return {
    count: affectedPlayerIds.size,
    async flush() {
      if (heatUpdates.length === 0 && dealTickDecays.length === 0) return;
      if (heatUpdates.length > 0) {
        await Q.bulkSetAndSyncCityHeats(heatUpdates, [...affectedPlayerIds]);
      }
      // Decay deal ticks for absent cities
      for (const dtd of dealTickDecays) {
        try {
          await Q.decayDealTicks(dtd.playerId, dtd.city, 5); // MUNICIPAL_EXPOSURE.decay_per_tick_away
        } catch {}
      }
    },
  };
}

// ── Cop Case Decay (was ~720 queries → now 2 queries + 1 bulk write) ───

interface AgentWrite { id: string; fields: Record<string, any> }

async function computeCopCaseDecay(): Promise<AgentWrite[]> {
  const cops = await Q.getAgentsByType('cop');
  const writes: AgentWrite[] = [];

  // Batch-fetch recent sell counts for all targeted players
  const targetIds = new Set<string>();
  for (const cop of cops) {
    const state = getAgentState<CopState>(cop);
    if ((state.case_strength ?? 0) > 0 && state.active_case_target) {
      targetIds.add(state.active_case_target);
    }
  }

  const recentSellCounts = await Q.batchGetRecentSellCounts([...targetIds], 48);

  // Pre-fetch all targeted players in one query
  const targetPlayers = new Map<string, Player>();
  if (targetIds.size > 0) {
    const players = await Q.getAlivePlayers(); // cached
    for (const p of players) {
      if (targetIds.has(p.id)) targetPlayers.set(p.id, p);
    }
  }

  for (const cop of cops) {
    const state = getAgentState<CopState>(cop);
    if ((state.case_strength ?? 0) <= 0) continue;

    let decay = COPS.case_decay_per_tick;

    if (state.active_case_target) {
      const target = targetPlayers.get(state.active_case_target);
      if (target) {
        // Multipliers don't stack multiplicatively — use additive then cap
        let decayMult = 1;
        // Low heat = evidence erodes faster (player successfully cooled off)
        // Very low heat (< 5) = case falls apart rapidly — witnesses recant, evidence gets stale
        if (target.heat < 5) decayMult += 4;
        else if (target.heat < 20) decayMult += ((COPS as any).case_decay_low_heat_mult ?? 2) - 1;
        // Zero recent sales = witnesses forget, trail goes cold
        const recentSells = recentSellCounts.get(target.id) ?? 0;
        if (recentSells === 0) decayMult += ((COPS as any).case_decay_inactive_mult ?? 3) - 1;
        // Cap combined multiplier
        const maxMult = (COPS as any).case_decay_max_combined_mult ?? 4;
        decay *= Math.min(decayMult, maxMult);
      }
    }

    // Girlfriend ability: case_erosion_boost (lawyer_daughter — father finds procedural flaws)
    if (state.active_case_target) {
      try {
        if (await hasGirlfriendAbility(state.active_case_target, 'case_erosion_boost')) {
          decay *= 1.5;
        }
      } catch { /* non-critical */ }
    }

    state.case_strength = Math.max(0, (state.case_strength ?? 0) - decay);

    // Release cop from cold targets — if target heat is 0 and case decayed below 5, drop the case entirely
    // This frees the cop to pick up a new hot target next tick
    if (state.active_case_target) {
      const target = targetPlayers.get(state.active_case_target);
      if (target && target.heat < 5 && state.case_strength < 5) {
        state.case_strength = 0;
        state.active_case_target = null;
      }
    }

    writes.push({ id: cop.id, fields: { agent_state: setAgentState(state) } });
  }

  return writes;
}

// ── Faction Standing Decay ───

async function computeFactionDecay(
  players: Player[],
  factionsByPlayer: Map<string, FactionConnection[]>,
): Promise<Array<{ id: string; standing: number }>> {
  const writes: Array<{ id: string; standing: number }> = [];

  for (const p of players) {
    const standings = factionsByPlayer.get(p.id) ?? [];
    for (const fc of standings) {
      // Girlfriend benefit: social_rep_gain slows faction standing decay
      let factionDecayRate = FACTION.standing_decay_per_tick;
      try {
        const gfBenefits = await getPlayerGirlfriendBenefits(p.id);
        if (gfBenefits.social_rep_gain > 0) {
          factionDecayRate *= Math.max(0.3, 1 - gfBenefits.social_rep_gain);
        }
      } catch { /* non-critical */ }

      if (fc.standing > 0) {
        writes.push({
          id: fc.id,
          standing: Math.max(0, fc.standing - factionDecayRate),
        });
      }
    }
  }

  return writes;
}

// ── Connection Reliability Decay ───

async function computeConnectionDecay(
  players: Player[],
  connectionsByPlayer: Map<string, DrugConnection[]>,
): Promise<Array<{ id: string; reliability_score: number }>> {
  const writes: Array<{ id: string; reliability_score: number }> = [];

  for (const p of players) {
    const conns = connectionsByPlayer.get(p.id) ?? [];
    // Imprisoned players lose connections faster (2x)
    const isImprisoned = p.status === 'in_jail' || p.status === 'in_prison';
    // 0.008/tick = ~0.96/hour — connections fade slowly over weeks, not days
    const decayRate = isImprisoned ? 0.008 * PRISON.imprisoned_conn_decay_mult : 0.008;

    for (const conn of conns) {
      if (conn.reliability_score > 0) {
        // Grace period: trust doesn't decay for 10 days after last transaction.
        // This lets players build trust through repeated deals without it draining away.
        const GRACE_PERIOD_MS = 10 * 24 * 60 * 60 * 1000; // 10 days
        const lastTxTime = conn.last_transaction ? new Date(conn.last_transaction).getTime() : 0;
        const timeSinceLastTx = Date.now() - lastTxTime;
        if (timeSinceLastTx > GRACE_PERIOD_MS || isImprisoned) {
          writes.push({
            id: conn.id,
            reliability_score: Math.max(0, conn.reliability_score - decayRate),
          });
        }
      }
    }
  }

  return writes;
}

// ── Crew Loyalty Decay ───

async function computeCrewDecay(): Promise<Array<{ id: string; loyalty: number }>> {
  const allCrew = await Q.getAllActiveCrew();
  const players = await Q.getAlivePlayers(); // cached
  const playerStatusMap = new Map(players.map(p => [p.id, p.status]));
  const writes: Array<{ id: string; loyalty: number }> = [];

  for (const cm of allCrew) {
    if (cm.loyalty > 0) {
      // Imprisoned boss = crew erodes faster (no leadership contact)
      // 0.02/tick = ~2.4/hour — crew drifts over days, not minutes
      const bossStatus = playerStatusMap.get(cm.player_id);
      const isImprisoned = bossStatus === 'in_jail' || bossStatus === 'in_prison';
      const decayRate = isImprisoned ? PRISON.imprisoned_crew_decay : 0.02;

      writes.push({
        id: cm.id,
        loyalty: Math.max(0, cm.loyalty - decayRate),
      });
    }
  }

  return writes;
}

// ── Addiction Tick (mode-based) ───

async function computeAddictionTick(
  players: Player[],
  inventoryByPlayer: Map<string, PlayerInventory[]>,
): Promise<Array<{ id: string; fields: Record<string, any> }>> {
  const writes: Array<{ id: string; fields: Record<string, any> }> = [];

  for (const p of players) {
    if (!p.is_alive) continue;
    if (p.status !== 'active' && p.status !== 'probation') continue;

    const mode = (p as any).player_mode ?? 'business';
    const inv = inventoryByPlayer.get(p.id) ?? [];
    const totalQty = inv.reduce((sum, i) => sum + i.quantity, 0);

    // Determine primary drug for multiplier
    const primaryItem = inv.length > 0
      ? inv.reduce((a, b) => b.quantity > a.quantity ? b : a)
      : null;
    const primaryDrug = primaryItem?.drug_type ?? (p as any).drug_focus ?? 'ecstasy';
    const drugMult = MODE_ADDICTION.drug_multiplier[primaryDrug] ?? 1.0;

    // Inventory hoarding pressure — scales with how far over threshold
    // "Around your own product, you start sampling"
    const invThreshold = MODE_ADDICTION.inventory_threshold_override[primaryDrug]
      ?? MODE_ADDICTION.inventory_threshold;
    let hoardingGrowth = 0;
    if (invThreshold > 0 && totalQty > invThreshold) {
      const overflowRatio = Math.min(
        MODE_ADDICTION.inventory_overflow_cap,
        (totalQty - invThreshold) / invThreshold,
      );
      hoardingGrowth = MODE_ADDICTION.inventory_base_per_tick * drugMult * overflowRatio;
    }

    let newLevel = p.addiction_level;

    if (mode === 'party') {
      // Party mode: addiction GROWS (party growth + hoarding growth stack)
      const partyGrowth = MODE_ADDICTION.party_growth_per_tick * drugMult;
      newLevel = Math.min(MODE_ADDICTION.max, newLevel + partyGrowth + hoardingGrowth);
    } else {
      // Business mode: addiction DECAYS, but hoarding slows or reverses the decay
      const netChange = hoardingGrowth - MODE_ADDICTION.business_decay_per_tick;
      newLevel = Math.max(0, Math.min(MODE_ADDICTION.max, newLevel + netChange));
    }

    if (newLevel !== p.addiction_level) {
      writes.push({ id: p.id, fields: { addiction_level: newLevel } });
    }
  }

  return writes;
}

// ── Lawyer Loyalty Decay ───

async function computeLawyerDecay(): Promise<AgentWrite[]> {
  const lawyers = await Q.getAgentsByType('lawyer');
  const writes: AgentWrite[] = [];

  for (const lawyer of lawyers) {
    if (lawyer.loyalty_to_player > 0) {
      writes.push({
        id: lawyer.id,
        fields: { loyalty_to_player: Math.max(0, lawyer.loyalty_to_player - PITFALLS.lawyer_loyalty_decay_per_tick) },
      });
    }
  }

  return writes;
}

// ── Girlfriend Loyalty Decay ───

async function computeGirlfriendDecay(): Promise<AgentWrite[]> {
  const girlfriends = await Q.getAgentsByType('girlfriend');
  const writes: AgentWrite[] = [];
  const players = await Q.getAlivePlayers(); // cached
  const playerHeatMap = new Map(players.map(p => [p.id, { heat: p.heat, city: p.city }]));

  for (const gf of girlfriends) {
    let decayRate = PITFALLS.girlfriend_loyalty_decay_per_tick;

    // Heat spillover — if she's dating a player, his heat affects her
    if (gf.primary_player_id) {
      const playerInfo = playerHeatMap.get(gf.primary_player_id);
      if (playerInfo && playerInfo.city === gf.city) {
        const state = gf.agent_state ? JSON.parse(gf.agent_state) : {};
        const discretion = state.discretion ?? 50;
        const spillover = playerInfo.heat * 0.30 * (1 - discretion / 100);

        // Accelerate loyalty decay when heat spills
        if (spillover > 30) {
          decayRate *= 1.5;
        }

        // Flee check at high spillover
        if (spillover > 70 && gf.loyalty_to_player < 40 && Math.random() < 0.10) {
          // She flees — mark as available
          writes.push({
            id: gf.id,
            fields: {
              loyalty_to_player: 0,
              primary_player_id: null,
              availability_status: 'available',
              agent_state: JSON.stringify({ ...state, available: true }),
            },
          });
          continue; // Skip normal decay
        }
      }
    }

    if (gf.loyalty_to_player > 0) {
      writes.push({
        id: gf.id,
        fields: { loyalty_to_player: Math.max(0, gf.loyalty_to_player - decayRate) },
      });
    }
  }

  return writes;
}

// ── Bulk Flush Helpers ──────────────────────────────────

async function bulkWriteAgents(writes: AgentWrite[]): Promise<void> {
  if (writes.length === 0) return;
  await Q.bulkUpdateAgents(writes.map(w => ({ id: w.id, fields: w.fields })));
}

async function bulkWritePlayers(writes: Array<{ id: string; fields: Record<string, any> }>): Promise<void> {
  if (writes.length === 0) return;
  await Q.bulkUpdatePlayers(writes);
}

async function bulkWriteFactions(writes: Array<{ id: string; standing: number }>): Promise<void> {
  if (writes.length === 0) return;
  await Q.bulkUpdateFactionStandings(writes.map(w => ({ id: w.id, fields: { standing: w.standing } })));
}

async function bulkWriteConnections(writes: Array<{ id: string; reliability_score: number }>): Promise<void> {
  if (writes.length === 0) return;
  await Q.bulkUpdateConnections(writes.map(w => ({ id: w.id, fields: { reliability_score: w.reliability_score } })));
}

async function bulkWriteCrew(writes: Array<{ id: string; loyalty: number }>): Promise<void> {
  if (writes.length === 0) return;
  await Q.bulkUpdateCrewMembers(writes.map(w => ({ id: w.id, fields: { loyalty: w.loyalty } })));
}

// ── Companion Trust Decay (kept as-is — complex logic) ──

async function decayCompanionTrust(): Promise<void> {
  const { getCompanionsByRole, getRelationship, updateRelationshipTrust } = Q;

  const companions = await getCompanionsByRole();
  for (const comp of companions) {
    if (!comp.boss_player_id) continue;

    const rel = await getRelationship(comp.id, comp.boss_player_id);
    if (!rel || rel.trust_score <= -100) continue;

    let recentContact = false;
    try {
      const aiState = await Q.getPlayerAiState(comp.id);
      const directives = aiState?.bossDirectives ?? [];
      const recentDir = directives.find((d: any) => {
        const age = Date.now() - (d.createdAt ?? 0);
        return age < 24 * 3_600_000;
      });
      recentContact = !!recentDir;
    } catch { /* ignore */ }

    if (recentContact) continue;

    // Accelerated trust decay when companion is starving and boss COULD help but isn't
    let decayRate = comp.heat > 50
      ? COMPANION_SOCIAL.trust_decay_stressed
      : COMPANION_SOCIAL.trust_decay_per_tick;

    const compHunger = (comp as any).hunger ?? 0;
    if (compHunger >= 40) {
      try {
        const boss = await Q.getPlayer(comp.boss_player_id);
        const bossCash = boss ? (boss.cash_dirty + boss.cash_clean) : 0;
        if (bossCash > 500) {
          // Boss has money but companion is starving — trust drops 30x faster
          decayRate = 3.0;
        }
      } catch { /* non-critical */ }
    }

    let newTrust = Math.max(-100, rel.trust_score - decayRate);

    // D13: Early game trust floor — companion trust can't decay below floor in first 72h
    try {
      const boss = await Q.getPlayer(comp.boss_player_id);
      if (boss) {
        const ageMs = Date.now() - new Date(boss.created_at).getTime();
        if (ageMs < EARLY_GAME_PROTECTION.protection_hours * 3600_000) {
          newTrust = Math.max(EARLY_GAME_PROTECTION.companion_trust_floor, newTrust);
        }
      }
    } catch { /* non-critical */ }

    // D13: Companion recovery — if hostile for 48h+ and never recovered, auto-restore
    if (newTrust <= -10 && rel.last_encounter_at) {
      try {
        const boss = await Q.getPlayer(comp.boss_player_id);
        if (boss && !(boss as any).companion_recovered) {
          const hostileDuration = Date.now() - new Date(rel.last_encounter_at).getTime();
          if (hostileDuration >= EARLY_GAME_PROTECTION.recovery_wait_hours * 3600_000) {
            newTrust = EARLY_GAME_PROTECTION.recovery_trust;
            await Q.updatePlayer(comp.boss_player_id, { companion_recovered: 1 } as any);
            // Send recovery SMS
            try {
              await Q.sendMessage(comp.id, 'player', comp.boss_player_id, 'player',
                "I shouldn't have left. I'm back.");
            } catch { /* non-critical */ }
          }
        }
      } catch { /* non-critical */ }
    }

    const newStatus = deriveStatus(newTrust, rel.total_encounters);
    await updateRelationshipTrust(rel.id, newTrust, newStatus);
  }
}

// D11: Rehab relapse check — weekly, players with recent rehab and high pre-rehab addiction
async function checkRehabRelapse(): Promise<void> {
  const players = await Q.getAlivePlayers();

  for (const p of players) {
    const rehabLastAt = (p as any).rehab_last_at;
    const rehabAddictionBefore = (p as any).rehab_addiction_before ?? 0;
    if (!rehabLastAt) continue;

    const sinceRehab = Date.now() - new Date(rehabLastAt).getTime();
    // Only within 30 days of rehab
    if (sinceRehab > 30 * 24 * 3600_000) continue;
    // Only if pre-rehab addiction was above threshold
    if (rehabAddictionBefore < REHAB.relapse_addiction_threshold) continue;

    // Weekly check: only trigger ~once per 7 days
    const weeksSinceRehab = Math.floor(sinceRehab / (7 * 24 * 3600_000));
    const daysSinceRehab = sinceRehab / (24 * 3600_000);
    const dayInCurrentWeek = daysSinceRehab - (weeksSinceRehab * 7);
    // Only check on the first day of each week window
    if (dayInCurrentWeek > 1) continue;

    if (Math.random() < REHAB.relapse_chance_per_week) {
      const spike = REHAB.relapse_spike_min + Math.floor(Math.random() * (REHAB.relapse_spike_max - REHAB.relapse_spike_min + 1));
      const newAddiction = Math.min(100, p.addiction_level + spike);
      await Q.updatePlayer(p.id, { addiction_level: newAddiction } as any);

      // Companion warning SMS
      if (p.companion_id) {
        try {
          await Q.sendMessage(p.companion_id, 'agent', p.id, 'player',
            `Boss, you're slipping again. I can see it. Be careful — you just got out of rehab.`);
        } catch { /* non-critical */ }
      }
      console.log(`[decay] Rehab relapse: ${p.id} addiction spiked +${spike} to ${newAddiction}`);
    }
  }
}

async function checkCompanionFinancials(): Promise<void> {
  const companions = await Q.getCompanionsByRole();
  for (const comp of companions) {
    if (!comp.is_alive || !comp.boss_player_id) continue;
    try {
      await checkCompanionStiffed(comp.id);
    } catch {
      // non-critical
    }
  }
}

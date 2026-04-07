/**
 * Girlfriend Mechanics Engine — relationship management, benefits, tick processing.
 */

import * as Q from '../db/queries.js';
import { PITFALLS } from '../config/social.js';
import {
  GIRLFRIEND_CONFIG, GIRLFRIEND_RELATIONSHIP,
  getArchetypeBenefits, getActiveSpecialAbility, getAllActiveSpecialAbilities,
} from '../config/girlfriend.js';
import type { GirlfriendArchetype, GirlfriendBenefits, GirlfriendSpecialAbility } from '../config/girlfriend.js';

// ════════════════════════════════════════════════════════════
// RELATIONSHIP MANAGEMENT
// ════════════════════════════════════════════════════════════

/**
 * Start a relationship between a player and a girlfriend agent.
 * Creates a player_girlfriend row, marks agent as unavailable.
 */
export async function startRelationship(
  playerId: string,
  girlfriendAgentId: string,
): Promise<{ success: boolean; error?: string }> {
  const player = await Q.getPlayer(playerId);
  if (!player) return { success: false, error: 'Player not found' };
  if (!player.is_alive) return { success: false, error: 'Player is dead' };

  // Check breakup cooldown — can't date immediately after dumping someone
  if ((player as any).last_breakup_at) {
    const cooldownMs = GIRLFRIEND_RELATIONSHIP.breakup_cooldown_hours * 3600_000;
    const elapsed = Date.now() - new Date((player as any).last_breakup_at).getTime();
    if (elapsed < cooldownMs) {
      const hoursLeft = Math.ceil((cooldownMs - elapsed) / 3600_000);
      return { success: false, error: `Word gets around. Nobody wants to date you right now. Try again in ${hoursLeft}h.` };
    }
  }

  // Check ex-count: more recent exes = higher rep requirement
  let recentExCount = 0;
  try {
    recentExCount = await Q.countRecentExes(playerId, 30);
  } catch { /* best-effort */ }

  const repRequired = GIRLFRIEND_RELATIONSHIP.min_rep_to_pursue +
    (recentExCount * GIRLFRIEND_RELATIONSHIP.ex_penalties.extra_rep_per_ex);

  // Check rep requirement (scaled by ex count)
  if (player.street_reputation < repRequired) {
    const exNote = recentExCount > 0 ? ` Your ${recentExCount} recent ex${recentExCount > 1 ? 'es' : ''} hurt your reputation.` : '';
    return { success: false, error: `Need ${repRequired}+ street rep to pursue a girlfriend.${exNote}` };
  }

  // Check max concurrent
  const currentGfs = await Q.getPlayerGirlfriends(playerId);
  if (currentGfs.length >= GIRLFRIEND_RELATIONSHIP.max_concurrent) {
    return { success: false, error: `Already at max girlfriends (${GIRLFRIEND_RELATIONSHIP.max_concurrent})` };
  }

  // Check agent exists and is available
  const agent = await Q.getAgent(girlfriendAgentId);
  if (!agent) return { success: false, error: 'Girlfriend not found' };
  if (agent.agent_type !== 'girlfriend') return { success: false, error: 'Not a girlfriend agent' };

  const state = parseState(agent.agent_state);
  if (!state?.available) return { success: false, error: 'She is not available' };

  // Tier gate check (after we know the agent exists and is available)
  const gfTier = (agent as any).girlfriend_tier ?? 1;
  if (gfTier > 1) {
    try {
      const { calculatePlayerAttractiveness, meetsGirlfriendTierGate, meetsRingGate } = await import('./girlfriend-tiers.js');
      const assets = await Q.getPlayerAssets(playerId);
      const crew = await Q.getCrew(playerId);
      const visibleValue = assets
        .filter((a: any) => a.ownership_status === 'owned')
        .reduce((sum: number, a: any) => sum + (a.current_value ?? a.purchase_price ?? 0), 0);

      // Determine ring
      const { RINGS } = await import('../config/economy.js');
      let ring = 'street';
      const totalAssetVal = visibleValue + player.cash_clean;
      for (const [r, cfg] of Object.entries(RINGS)) {
        if (cfg.max_asset_value === null || totalAssetVal <= cfg.max_asset_value) { ring = r; break; }
      }

      if (!meetsRingGate(ring, gfTier)) {
        return { success: false, error: `She requires ${gfTier >= 3 ? 'faction' : 'city'}-level status at minimum` };
      }

      const attractiveness = calculatePlayerAttractiveness({ player, ring, visibleAssetValue: visibleValue, crewCount: crew.length });

      // Check fondness discount — she might be into this player specifically
      let effectiveAttractiveness = attractiveness;
      try {
        const { getFondness: getFond, getTierGateDiscount, canFondnessBridgeTier } = await import('./girlfriend-fondness.js');
        const { getMaxPursuableTier } = await import('./girlfriend-tiers.js');
        const fondness = await getFond(girlfriendAgentId, playerId);
        const discount = getTierGateDiscount(fondness);
        if (discount > 0) {
          // Fondness reduces the threshold, effectively boosting apparent attractiveness
          const maxTier = getMaxPursuableTier(attractiveness);
          if (canFondnessBridgeTier(maxTier, gfTier, fondness)) {
            effectiveAttractiveness = attractiveness / (1 - discount);
          }
        }
      } catch { /* fondness system not yet migrated */ }

      const gateCheck = meetsGirlfriendTierGate(effectiveAttractiveness, gfTier);
      if (!gateCheck.eligible) {
        return { success: false, error: gateCheck.reason ?? 'Not enough status' };
      }
    } catch { /* tier system not yet migrated — allow */ }
  }

  // Check same city
  if (agent.city !== player.city) {
    return { success: false, error: 'She is not in your city' };
  }

  // Deduct courting gift — more exes = she's heard about you, expects more
  const exCostMult = Math.pow(GIRLFRIEND_RELATIONSHIP.ex_penalties.courting_cost_mult_per_ex, recentExCount);
  const baseGift = GIRLFRIEND_RELATIONSHIP.courting_gift_min +
    Math.round(Math.random() * (GIRLFRIEND_RELATIONSHIP.courting_gift_max - GIRLFRIEND_RELATIONSHIP.courting_gift_min));
  const gift = Math.round(baseGift * exCostMult);

  const totalCash = player.cash_dirty + player.cash_clean;
  if (totalCash < gift) {
    return { success: false, error: `Need at least $${gift} for the courting gift` };
  }

  // Deduct from clean first
  if (player.cash_clean >= gift) {
    await Q.adjustCash(playerId, 0, -gift);
  } else {
    const remainder = gift - player.cash_clean;
    await Q.adjustCash(playerId, -remainder, -player.cash_clean);
  }

  // Create relationship
  const startingLoyalty = state.loyalty_base ?? 50;
  await Q.createPlayerGirlfriend({
    player_id: playerId,
    agent_id: girlfriendAgentId,
    relationship_type: 'girlfriend',
    loyalty: startingLoyalty + GIRLFRIEND_RELATIONSHIP.courting_loyalty_gain,
    status: 'active',
  });

  // Mark agent as unavailable
  await Q.updateAgent(girlfriendAgentId, {
    primary_player_id: playerId,
    agent_state: JSON.stringify({ ...state, available: false }),
  } as any);

  return { success: true };
}

/**
 * End a relationship. Returns girlfriend to pool.
 * May trigger snitch risk if loyalty is low.
 */
export async function breakup(
  playerId: string,
  girlfriendAgentId: string,
): Promise<{ success: boolean; snitched: boolean; hitOrdered?: boolean; error?: string }> {
  const rel = await Q.getPlayerGirlfriendByAgent(playerId, girlfriendAgentId);
  if (!rel) return { success: false, snitched: false, error: 'No active relationship with this person' };

  // End the relationship
  await Q.endPlayerGirlfriend(rel.id);

  // Restore agent availability
  const agent = await Q.getAgent(girlfriendAgentId);
  if (agent) {
    const state = parseState(agent.agent_state);
    await Q.updateAgent(girlfriendAgentId, {
      primary_player_id: null,
      agent_state: JSON.stringify({ ...state, available: true }),
    } as any);
  }

  // Determine archetype for consequence check
  const agentState = parseState(agent?.agent_state);
  const archetype = agentState?.archetype as string | undefined;

  // Set grudge status — ex stays mad and causes problems
  try {
    const isDangerous = GIRLFRIEND_RELATIONSHIP.dangerous_archetypes.includes(archetype ?? '');
    const grudgeDays = isDangerous
      ? GIRLFRIEND_RELATIONSHIP.grudge_duration_days_dangerous
      : GIRLFRIEND_RELATIONSHIP.grudge_duration_days_safe;
    await Q.setGirlfriendGrudge(rel.id, grudgeDays);
  } catch { /* grudge system best-effort */ }

  // Record breakup time on player for cooldown enforcement
  try { await Q.setPlayerBreakupTime(playerId); } catch { /* best-effort */ }

  // Check archetype-specific breakup consequences
  let snitched = false;
  let hitOrdered = false;

  try {
    const { ARCHETYPE_BREAKUP_CONSEQUENCES } = await import('../config/girlfriend.js');
    const consequence = archetype ? ARCHETYPE_BREAKUP_CONSEQUENCES[archetype as keyof typeof ARCHETYPE_BREAKUP_CONSEQUENCES] : undefined;

    if (consequence) {
      // Archetype-specific heat gain
      if (consequence.heat_gain > 0) {
        await Q.adjustHeat(playerId, consequence.heat_gain);
      }

      // Archetype-specific snitch chance (overrides base)
      if (consequence.snitch_chance > 0 && Math.random() < consequence.snitch_chance) {
        snitched = true;
        await Q.adjustHeat(playerId, 10); // snitching heat on top of base
      }

      // Cartel/narco hit ordering
      if (consequence.hit_ordered) {
        hitOrdered = true;
        // Dispatch hit event for the player
        try {
          await Q.dispatchEvent('breakup.hit_ordered', {
            player_id: playerId,
            girlfriend_agent_id: girlfriendAgentId,
            archetype,
            description: consequence.description,
          });
        } catch { /* non-critical */ }
      }
    } else {
      // Fallback: base snitch risk for archetypes without specific consequences
      if (rel.loyalty < GIRLFRIEND_RELATIONSHIP.snitch_loyalty_threshold) {
        if (Math.random() < GIRLFRIEND_RELATIONSHIP.snitch_chance) {
          snitched = true;
          await Q.adjustHeat(playerId, 5);
        }
      }
    }
  } catch {
    // Fallback if config import fails
    if (rel.loyalty < GIRLFRIEND_RELATIONSHIP.snitch_loyalty_threshold) {
      if (Math.random() < GIRLFRIEND_RELATIONSHIP.snitch_chance) {
        snitched = true;
        await Q.adjustHeat(playerId, 5);
      }
    }
  }

  return { success: true, snitched, hitOrdered };
}

// ════════════════════════════════════════════════════════════
// COMPETITION MECHANICS
// ════════════════════════════════════════════════════════════

/**
 * Attempt to displace an NPC who is dating a girlfriend.
 * Player must have higher attractiveness than NPC status.
 */
export async function displaceNpc(
  playerId: string,
  girlfriendAgentId: string,
): Promise<{ success: boolean; npcRetaliation: boolean; error?: string }> {
  const player = await Q.getPlayer(playerId);
  if (!player) return { success: false, npcRetaliation: false, error: 'Player not found' };

  const agent = await Q.getAgent(girlfriendAgentId);
  if (!agent) return { success: false, npcRetaliation: false, error: 'Girlfriend not found' };
  if (agent.agent_type !== 'girlfriend') return { success: false, npcRetaliation: false, error: 'Not a girlfriend' };

  // Must be dating_npc
  const availStatus = (agent as any).availability_status;
  if (availStatus !== 'dating_npc') {
    return { success: false, npcRetaliation: false, error: 'She is not dating an NPC' };
  }

  // Calculate player attractiveness
  const { calculatePlayerAttractiveness, meetsRingGate } = await import('./girlfriend-tiers.js');
  const assets = await Q.getPlayerAssets(playerId);
  const crew = await Q.getCrew(playerId);
  const visibleValue = assets
    .filter((a: any) => a.ownership_status === 'owned')
    .reduce((sum: number, a: any) => sum + (a.current_value ?? a.purchase_price ?? 0), 0);

  const { RINGS } = await import('../config/economy.js');
  let ring = 'street';
  const totalAssetVal = visibleValue + player.cash_clean;
  for (const [r, cfg] of Object.entries(RINGS)) {
    if (cfg.max_asset_value === null || totalAssetVal <= cfg.max_asset_value) { ring = r; break; }
  }

  const gfTier = (agent as any).girlfriend_tier ?? 1;
  if (!meetsRingGate(ring, gfTier)) {
    return { success: false, npcRetaliation: false, error: 'Your ring level is too low' };
  }

  const attractiveness = calculatePlayerAttractiveness({ player, ring, visibleAssetValue: visibleValue, crewCount: crew.length });

  // NPC has a "status" based on tier of girl they're dating
  // Tier 1 NPC = 20 status, tier 2 = 45, tier 3 = 100, tier 4 = 200
  const npcStatusMap: Record<number, number> = { 1: 20, 2: 45, 3: 100, 4: 200 };
  const npcStatus = npcStatusMap[gfTier] ?? 30;

  // Need to beat NPC status by at least 20% margin
  const needed = npcStatus * 1.2;
  if (attractiveness < needed) {
    // NPC retaliates (if tier 2+)
    const npcRetaliation = gfTier >= 2 && Math.random() < 0.5;
    if (npcRetaliation) {
      // Add heat and send warning
      await Q.adjustHeat(playerId, 3);
      const datingNpc = (agent as any).dating_agent_id;
      if (datingNpc) {
        try {
          await Q.sendMessage(datingNpc, 'agent', playerId, 'player',
            `Stay away from my girl. Next time I won't just talk.`);
        } catch {}
      }
    }
    return { success: false, npcRetaliation, error: `She's not interested — her man has more status than you.` };
  }

  // Success! She leaves NPC
  const state = parseState(agent.agent_state);
  const datingNpcId = (agent as any).dating_agent_id;

  await Q.updateAgent(girlfriendAgentId, {
    availability_status: 'available',
    dating_agent_id: null,
    primary_player_id: null,
    agent_state: JSON.stringify({ ...state, available: true }),
  } as any);

  // NPC retaliation for losing her (tier 2+: always retaliates)
  let npcRetaliation = false;
  if (datingNpcId && gfTier >= 2) {
    npcRetaliation = true;
    await Q.adjustHeat(playerId, 2);
    try {
      await Q.sendMessage(datingNpcId, 'agent', playerId, 'player',
        `You think you can just take what's mine? We'll see about that.`);
    } catch {}
  }

  return { success: true, npcRetaliation };
}

/**
 * Attempt to poach another player's girlfriend.
 * Requires higher attractiveness AND girlfriend must have low loyalty.
 */
export async function attemptPoach(
  poacherId: string,
  targetPlayerId: string,
  girlfriendAgentId: string,
): Promise<{ success: boolean; error?: string }> {
  if (poacherId === targetPlayerId) return { success: false, error: 'Cannot poach your own girlfriend' };

  const poacher = await Q.getPlayer(poacherId);
  if (!poacher) return { success: false, error: 'Player not found' };

  const target = await Q.getPlayer(targetPlayerId);
  if (!target) return { success: false, error: 'Target player not found' };

  // Verify girlfriend belongs to target
  const rel = await Q.getPlayerGirlfriendByAgent(targetPlayerId, girlfriendAgentId);
  if (!rel || rel.status !== 'active') return { success: false, error: 'She is not dating that player' };

  const agent = await Q.getAgent(girlfriendAgentId);
  if (!agent) return { success: false, error: 'Girlfriend not found' };

  // Loyalty check: she must be unhappy to consider leaving
  if (rel.loyalty > 60) {
    return { success: false, error: `She's loyal to her man. You'll need to wait until things aren't so good between them.` };
  }

  // Calculate both attractiveness scores
  const { calculatePlayerAttractiveness } = await import('./girlfriend-tiers.js');
  const { RINGS } = await import('../config/economy.js');

  async function getAttractiveness(p: any): Promise<number> {
    const assets = await Q.getPlayerAssets(p.id);
    const crew = await Q.getCrew(p.id);
    const visibleValue = assets
      .filter((a: any) => a.ownership_status === 'owned')
      .reduce((sum: number, a: any) => sum + (a.current_value ?? a.purchase_price ?? 0), 0);
    let ring = 'street';
    const totalVal = visibleValue + p.cash_clean;
    for (const [r, cfg] of Object.entries(RINGS)) {
      if (cfg.max_asset_value === null || totalVal <= cfg.max_asset_value) { ring = r; break; }
    }
    return calculatePlayerAttractiveness({ player: p, ring, visibleAssetValue: visibleValue, crewCount: crew.length });
  }

  const poacherScore = await getAttractiveness(poacher);
  const targetScore = await getAttractiveness(target);

  // Poacher needs to be more attractive by at least 30%
  if (poacherScore < targetScore * 1.3) {
    return { success: false, error: `You need to be way more impressive than her current man to turn her head.` };
  }

  // Low loyalty makes it easier, very low loyalty = almost guaranteed
  const loyaltyFactor = 1 - (rel.loyalty / 100); // 0 at loyalty 100, 1 at loyalty 0
  const successChance = 0.3 + loyaltyFactor * 0.5; // 30-80% based on loyalty

  if (Math.random() > successChance) {
    // Failed — she tells her boyfriend
    try {
      await Q.sendMessage(girlfriendAgentId, 'agent', targetPlayerId, 'player',
        `Baby, some guy tried to get at me. ${poacher.street_name ?? poacher.username ?? 'Some player'}. Just thought you should know.`);
    } catch {}
    return { success: false, error: `She wasn't feeling it. And she probably told her man about you.` };
  }

  // Success: end current relationship, make her available
  await Q.endPlayerGirlfriend(rel.id);
  const state = parseState(agent.agent_state);
  await Q.updateAgent(girlfriendAgentId, {
    primary_player_id: null,
    availability_status: 'available',
    agent_state: JSON.stringify({ ...state, available: true }),
  } as any);

  // Create hostile memories
  try {
    await Q.sendMessage(girlfriendAgentId, 'agent', targetPlayerId, 'player',
      `I'm sorry... I need some space. It's over.`);
    // Target player gets a warning about the poacher
    await Q.sendMessage('system', 'system' as any, targetPlayerId, 'player',
      `Word on the street: ${poacher.street_name ?? 'someone'} stole your girl. That's disrespect.`);
  } catch {}

  return { success: true };
}

// ════════════════════════════════════════════════════════════
// TICK PROCESSING
// ════════════════════════════════════════════════════════════

/**
 * Process girlfriend tick for a player:
 * - Loyalty decay
 * - Maintenance cost deduction
 * - Check for leave threshold
 */
export async function processGirlfriendTick(playerId: string): Promise<void> {
  const gfs = await Q.getPlayerGirlfriends(playerId);
  if (gfs.length === 0) return;

  const multiGfPenalty = gfs.length > 1 ? GIRLFRIEND_RELATIONSHIP.multi_gf_jealousy_penalty : 1.0;

  const isExclusive = gfs.length === 1;

  for (const gf of gfs) {
    // Loyalty decay
    const agent = await Q.getAgent(gf.agent_id);
    const state = parseState(agent?.agent_state);
    let jealousy = state?.jealousy ?? 50;

    // ── Jealousy drift per tick ──
    // Exclusive attention: jealousy slowly decays (monogamy rewarded)
    // Multi-dating: jealousy slowly grows (she knows)
    const jealousyFloor = GIRLFRIEND_RELATIONSHIP.jealousy_floor ?? 10;
    if (isExclusive) {
      const exclusiveDecay = GIRLFRIEND_RELATIONSHIP.exclusive_jealousy_decay_per_tick ?? 0.02;
      jealousy = Math.max(jealousyFloor, jealousy - exclusiveDecay);
    } else {
      const multiGrowth = GIRLFRIEND_RELATIONSHIP.multi_gf_jealousy_growth_per_tick ?? 0.05;
      jealousy = Math.min(100, jealousy + multiGrowth);
    }

    // Persist jealousy drift
    if (agent && state && Math.abs((state.jealousy ?? 50) - jealousy) >= 0.01) {
      state.jealousy = Math.round(jealousy * 100) / 100;
      try {
        await Q.updateAgent(gf.agent_id, { agent_state: JSON.stringify(state) } as any);
      } catch { /* non-critical */ }
    }

    const baseLoyaltyDecay = PITFALLS.girlfriend_loyalty_decay_per_tick;
    const jealousyMult = 1 + (jealousy / 100) * (PITFALLS.girlfriend_jealousy_multiplier - 1);
    const totalDecay = baseLoyaltyDecay * jealousyMult * multiGfPenalty;

    const newLoyalty = Math.max(0, gf.loyalty - totalDecay);
    await Q.updatePlayerGirlfriend(gf.id, { loyalty: newLoyalty });

    // Check leave threshold
    if (newLoyalty <= PITFALLS.girlfriend_leave_threshold) {
      await breakup(playerId, gf.agent_id);
      // Drop fondness significantly — she's hurt, not going to be easy to win back
      try {
        const { addFondness } = await import('./girlfriend-fondness.js');
        const currentFondness = await (await import('./girlfriend-fondness.js')).getFondness(gf.agent_id, playerId);
        // Drop to 50% of current fondness, minimum 10
        const newFondness = Math.max(10, currentFondness * 0.5);
        const drop = currentFondness - newFondness;
        if (drop > 0) await addFondness(gf.agent_id, playerId, -drop);
      } catch { /* fondness drop is non-critical */ }
    }

    // ── Snitch risk on arrest: low-loyalty girlfriend talks to cops ──
    const player = await Q.getPlayer(playerId);
    if (player && (player.status === 'in_jail' || player.status === 'in_prison') && newLoyalty < 40) {
      // 20% chance she talks to cops, +10% if low discretion
      const gfDiscretion = state?.discretion ?? 50;
      const snitchChance = 0.20 + (gfDiscretion < 30 ? 0.10 : 0);
      if (Math.random() < snitchChance) {
        // Find active case and strengthen it
        try {
          const { query: rawQ } = await import('../db/mysql.js');
          await rawQ(
            `UPDATE prison_cases SET case_strength = MIN(100, case_strength + 15)
             WHERE player_id = ? AND status IN ('pending', 'investigating') LIMIT 1`,
            [playerId]
          );
          await Q.adjustHeat(playerId, 5);
          // SMS from system about the snitch
          await Q.sendMessage('system', 'system' as any, playerId, 'player',
            `Word from the inside: your girl ${agent?.name ?? 'someone'} is talking to the cops about you.`);
        } catch { /* non-critical */ }
      }
    }
  }
}

/**
 * Deduct weekly maintenance for all active girlfriends.
 */
export async function processGirlfriendMaintenance(playerId: string): Promise<number> {
  const gfs = await Q.getPlayerGirlfriends(playerId);
  let totalCost = 0;

  for (const gf of gfs) {
    const agent = await Q.getAgent(gf.agent_id);
    const state = parseState(agent?.agent_state);
    const cost = state?.maintenance_cost ?? 500;
    totalCost += cost;
  }

  if (totalCost > 0) {
    const player = await Q.getPlayer(playerId);
    if (player) {
      if (player.cash_clean >= totalCost) {
        await Q.adjustCash(playerId, 0, -totalCost);
      } else {
        const remainder = totalCost - player.cash_clean;
        await Q.adjustCash(playerId, -remainder, -player.cash_clean);
      }
    }
  }

  return totalCost;
}

// ════════════════════════════════════════════════════════════
// BENEFIT CALCULATION
// ════════════════════════════════════════════════════════════

/**
 * Get combined benefits from all active girlfriends for a player.
 * Benefits stack but with diminishing returns on the second GF.
 */
export async function getPlayerGirlfriendBenefits(playerId: string): Promise<GirlfriendBenefits> {
  const result: GirlfriendBenefits = {
    intel_discovery_bonus: 0,
    heat_reduction: 0,
    launder_rate_bonus: 0,
    venue_discount: 0,
    spot_discovery_bonus: 0,
    social_rep_gain: 0,
    heat_warning_ticks: 0,
    connection_access_tier: 0,
  };

  const gfs = await Q.getPlayerGirlfriends(playerId);
  if (gfs.length === 0) return result;

  for (let i = 0; i < gfs.length; i++) {
    const gf = gfs[i];
    const agent = await Q.getAgent(gf.agent_id);
    const state = parseState(agent?.agent_state);
    if (!state?.archetype) continue;

    const benefits = getArchetypeBenefits(state.archetype as GirlfriendArchetype);
    // Second GF gets 50% diminishing returns
    const mult = i === 0 ? 1.0 : 0.5;

    // Benefits gated behind trust-building period — no freebies for fresh relationships
    if (gf.loyalty < GIRLFRIEND_RELATIONSHIP.benefit_loyalty_gate) continue;

    // Scale benefits by loyalty (30-100 → 0.0-1.0 effectiveness, ramps up from gate)
    const loyaltyAboveGate = gf.loyalty - GIRLFRIEND_RELATIONSHIP.benefit_loyalty_gate;
    const loyaltyRange = 100 - GIRLFRIEND_RELATIONSHIP.benefit_loyalty_gate;
    const loyaltyScale = Math.min(1.0, loyaltyAboveGate / loyaltyRange);

    result.intel_discovery_bonus += benefits.intel_discovery_bonus * mult * loyaltyScale;
    result.heat_reduction += benefits.heat_reduction * mult * loyaltyScale;
    result.launder_rate_bonus += benefits.launder_rate_bonus * mult * loyaltyScale;
    result.venue_discount += benefits.venue_discount * mult * loyaltyScale;
    result.spot_discovery_bonus += benefits.spot_discovery_bonus * mult * loyaltyScale;
    result.social_rep_gain += benefits.social_rep_gain * mult * loyaltyScale;
    result.heat_warning_ticks = Math.max(result.heat_warning_ticks, benefits.heat_warning_ticks);
    result.connection_access_tier = Math.max(result.connection_access_tier, benefits.connection_access_tier);
  }

  return result;
}

// ════════════════════════════════════════════════════════════
// SPECIAL ABILITY LOOKUP — for consuming game systems
// ════════════════════════════════════════════════════════════

/**
 * Check if a player has a specific girlfriend special ability active.
 * Returns true if ANY active girlfriend has the ability at sufficient loyalty.
 */
export async function hasGirlfriendAbility(
  playerId: string,
  ability: GirlfriendSpecialAbility,
): Promise<boolean> {
  const gfs = await Q.getPlayerGirlfriends(playerId);
  for (const gf of gfs) {
    if (gf.status !== 'active') continue;
    const agent = await Q.getAgent(gf.agent_id);
    const state = parseState(agent?.agent_state);
    if (!state?.archetype) continue;
    const result = getActiveSpecialAbility(state.archetype as GirlfriendArchetype, gf.loyalty, ability);
    if (result) return true;
  }
  return false;
}

/**
 * Get all active special abilities for a player across all girlfriends.
 * Returns a Set of ability names for fast lookup.
 */
export async function getPlayerActiveAbilities(
  playerId: string,
): Promise<Set<GirlfriendSpecialAbility>> {
  const abilities = new Set<GirlfriendSpecialAbility>();
  const gfs = await Q.getPlayerGirlfriends(playerId);
  for (const gf of gfs) {
    if (gf.status !== 'active') continue;
    const agent = await Q.getAgent(gf.agent_id);
    const state = parseState(agent?.agent_state);
    if (!state?.archetype) continue;
    const active = getAllActiveSpecialAbilities(state.archetype as GirlfriendArchetype, gf.loyalty);
    for (const a of active) abilities.add(a.ability);
  }
  return abilities;
}

// ════════════════════════════════════════════════════════════
// ONE-TIME BURN — permanently end relationship when ability fires
// ════════════════════════════════════════════════════════════

/**
 * Burn a one-time girlfriend ability: end the relationship permanently.
 * Used for dramatic abilities like case_dismissal (chiefs_daughter) and mistrial (lawyer_daughter).
 * Returns the agent_id of the burned girlfriend, or null if none found.
 */
export async function burnGirlfriendAbility(
  playerId: string,
  ability: GirlfriendSpecialAbility,
): Promise<{ agentId: string; archetype: string } | null> {
  const gfs = await Q.getPlayerGirlfriends(playerId);
  for (const gf of gfs) {
    if (gf.status !== 'active') continue;
    const agent = await Q.getAgent(gf.agent_id);
    const state = parseState(agent?.agent_state);
    if (!state?.archetype) continue;
    const result = getActiveSpecialAbility(state.archetype as GirlfriendArchetype, gf.loyalty, ability);
    if (result && result.one_time_burn) {
      // End the relationship — loyalty 0, status broken_up
      await Q.updatePlayerGirlfriend(gf.id, { loyalty: 0, status: 'ended' as any });
      // Restore agent availability
      if (agent) {
        await Q.updateAgent(gf.agent_id, {
          primary_player_id: null,
          agent_state: JSON.stringify({ ...state, available: true }),
        } as any);
      }
      return { agentId: gf.agent_id, archetype: state.archetype };
    }
  }
  return null;
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function parseState(agentState: string | null | undefined): any {
  if (!agentState) return null;
  try { return JSON.parse(agentState); } catch { return null; }
}

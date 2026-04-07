/**
 * Girlfriend Decision Engine — rule-based autonomous behavior for girlfriend agents.
 *
 * Girlfriends are agents (not players) who act autonomously based on:
 *   - Authority level (observe/assist/act) gated by loyalty
 *   - Archetype strengths (stripper→intel, socialite→networking, etc.)
 *   - Player context (heat, cash, inventory, city)
 *   - Mission system (dispatched tasks with duration + success rolls)
 *
 * Called once per tick for each active girlfriend relationship.
 * Does NOT run through the player action pipeline — uses its own lighter system.
 */

import * as Q from '../db/queries.js';
import type { Player, DrugConnection, Spot, PlayerInventory } from '../db/models.js';
import {
  GIRLFRIEND_CONFIG,
  GIRLFRIEND_AUTHORITY_ACTIONS,
  GIRLFRIEND_AUTHORITY_LOYALTY,
  GIRLFRIEND_MISSIONS,
  getArchetypeBenefits,
  rollRange,
} from '../config/girlfriend.js';
import type {
  GirlfriendArchetype,
  GirlfriendAuthority,
  GirlfriendMission,
  GirlfriendAttributes,
} from '../config/girlfriend.js';
import { getPlayerGirlfriendBenefits } from '../engine/girlfriend.js';

// ════════════════════════════════════════════════════════════
// TYPES
// ════════════════════════════════════════════════════════════

export interface GirlfriendActionResult {
  type: GirlfriendActionType;
  description: string;
  effects: GirlfriendEffect[];
  missionStarted?: GirlfriendMission;
  missionDurationHours?: number;
}

export type GirlfriendActionType =
  | 'idle'
  | 'warn_heat'
  | 'heat_warning'
  | 'share_intel'
  | 'scout_spot'
  | 'make_connection'
  | 'socialize'
  | 'gather_intel'
  | 'send_message'
  | 'supportive_message'
  | 'explore'
  | 'approach_connection'
  | 'buy_drugs'
  | 'nag'
  | 'jealousy_event'
  | 'leave';

export interface GirlfriendEffect {
  type: 'heat_change' | 'cash_change' | 'loyalty_change' | 'intel_discovered'
    | 'spot_discovered' | 'rep_change' | 'connection_made'
    | 'message_sent' | 'warning';
  value: number | string;
  detail?: string;
}

export interface GirlfriendContext {
  agent: any;               // Agent row
  relationship: any;        // player_girlfriends row
  player: Player;
  state: GirlfriendAttributes & { mission_active?: ActiveMission };
  inventory: PlayerInventory[];
  connections: DrugConnection[];
  spots: Spot[];
  playerHeat: number;
  tickNumber: number;
}

interface ActiveMission {
  type: GirlfriendMission;
  started_tick: number;
  duration_ticks: number;    // converted from hours
  success_chance: number;
}

// ════════════════════════════════════════════════════════════
// AUTHORITY RESOLUTION
// ════════════════════════════════════════════════════════════

/**
 * Determine the girlfriend's current authority level from loyalty,
 * capped by an optional player-set override.
 */
export function resolveAuthority(loyalty: number, override?: GirlfriendAuthority | null): GirlfriendAuthority {
  // Loyalty determines the maximum possible authority
  let maxFromLoyalty: GirlfriendAuthority;
  if (loyalty >= GIRLFRIEND_AUTHORITY_LOYALTY.act) maxFromLoyalty = 'act';
  else if (loyalty >= GIRLFRIEND_AUTHORITY_LOYALTY.assist) maxFromLoyalty = 'assist';
  else maxFromLoyalty = 'observe';

  // No override — use loyalty-based authority
  if (!override) return maxFromLoyalty;

  // Override can only restrict, never grant more than loyalty allows
  const AUTHORITY_RANK: Record<GirlfriendAuthority, number> = { observe: 0, assist: 1, act: 2 };
  return AUTHORITY_RANK[override] < AUTHORITY_RANK[maxFromLoyalty] ? override : maxFromLoyalty;
}

/**
 * Check if a given action type is allowed at the current authority level.
 */
function isActionAllowed(action: string, authority: GirlfriendAuthority): boolean {
  const allowed = GIRLFRIEND_AUTHORITY_ACTIONS[authority];
  return allowed.includes(action);
}

// ════════════════════════════════════════════════════════════
// MAIN DECISION FUNCTION
// ════════════════════════════════════════════════════════════

/**
 * Make a decision for a girlfriend agent during a sim tick.
 * Returns the action + effects to apply.
 */
export async function makeGirlfriendDecision(
  ctx: GirlfriendContext,
): Promise<GirlfriendActionResult> {
  const { relationship, player, state, inventory, connections, spots, playerHeat, tickNumber } = ctx;
  const loyalty = relationship.loyalty;
  const authority = resolveAuthority(loyalty, (state as any).authority_override);
  const archetype = state.archetype;
  const skills = state.skills ?? [];
  const config = GIRLFRIEND_CONFIG[archetype];

  // ── Passive: Discretion heat leak (every tick) ──
  // Low-discretion girlfriends draw attention to the player
  const discretion = state.discretion ?? 50;
  const heatLeak = (100 - discretion) * 0.001; // party_girl disc=20 → 0.08/tick → ~3.8/day
  const passiveEffects: GirlfriendEffect[] = [];
  if (heatLeak > 0.005) { // Only apply if meaningful
    passiveEffects.push({ type: 'heat_change', value: heatLeak, detail: 'girlfriend visibility' });
  }

  // ── Venue loyalty decay: haven't visited a venue in ~1 week ──
  const lastVenueVisit = (player as any).last_venue_visit_tick ?? 0;
  const ticksSinceVenue = tickNumber - lastVenueVisit;
  let venueDecayMult = 1.0;
  if (ticksSinceVenue > 336) { // ~1 week
    venueDecayMult = 1.5;
    // Nag about never going out (5% chance per tick to send SMS)
    if (Math.random() < 0.05) {
      passiveEffects.push({ type: 'message_sent', value: 'venue_nag' });
      passiveEffects.push({ type: 'loyalty_change', value: -0.2, detail: 'Never goes to venues' });
    }
  }

  // ── Lifestyle demands (loyalty-gated) ──
  // Loyalty 30+: wants gifts
  if (loyalty >= 30) {
    const lastGiftTick = (state as any).last_gift_tick ?? 0;
    if (tickNumber - lastGiftTick > 168) { // ~1 week without a gift
      passiveEffects.push({ type: 'loyalty_change', value: -0.15 * venueDecayMult, detail: 'Wants a gift' });
    }
  }
  // Loyalty 50+: wants visible assets
  if (loyalty >= 50) {
    const totalAssetValue = (player as any).visible_asset_value ?? 0;
    if (totalAssetValue < 5000) {
      passiveEffects.push({ type: 'loyalty_change', value: -0.1, detail: 'Disappointed by lack of assets' });
    }
  }

  // Helper: merge passive effects into any result
  const withPassive = (result: GirlfriendActionResult): GirlfriendActionResult => {
    result.effects = [...passiveEffects, ...result.effects];
    return result;
  };

  // ── Check active mission ──
  if (state.mission_active) {
    const mission = state.mission_active;
    const ticksElapsed = tickNumber - mission.started_tick;
    if (ticksElapsed >= mission.duration_ticks) {
      // Mission complete — resolve it
      return withPassive(resolveMission(ctx, mission));
    }
    // Mission still in progress
    return withPassive({
      type: 'idle',
      description: `On mission: ${mission.type} (${mission.duration_ticks - ticksElapsed} ticks remaining)`,
      effects: [],
    });
  }

  // ── Priority 1: Heat warning (any authority) ──
  if (playerHeat >= 70 && isActionAllowed('warn', authority)) {
    return withPassive({
      type: 'warn_heat',
      description: getHeatWarning(archetype, playerHeat),
      effects: [
        { type: 'warning', value: `heat_${playerHeat >= 90 ? 'critical' : 'high'}`, detail: `Heat at ${playerHeat.toFixed(0)}` },
        { type: 'message_sent', value: 'heat_warning' },
      ],
    });
  }

  // ── Priority 2: Jealousy event (multi-GF) ──
  if (state.jealousy > 60 && Math.random() < (state.jealousy / 400)) {
    // Check if player has multiple GFs
    const allGfs = await Q.getPlayerGirlfriends(player.id);
    if (allGfs.length > 1) {
      return withPassive({
        type: 'jealousy_event',
        description: getJealousyLine(archetype),
        effects: [
          { type: 'loyalty_change', value: -3, detail: 'Jealousy over other girlfriend' },
        ],
      });
    }
  }

  // ── Priority 3: Nag for maintenance if player is broke ──
  const totalCash = (player.cash_dirty ?? 0) + (player.cash_clean ?? 0);
  if (totalCash < (state.maintenance_cost ?? 500) && loyalty > 30) {
    if (Math.random() < 0.15) {
      return withPassive({
        type: 'nag',
        description: getNagLine(archetype),
        effects: [
          { type: 'loyalty_change', value: -1, detail: 'Annoyed about money' },
        ],
      });
    }
  }

  // ── Authority-gated actions ──

  // ACT level — can do everything a player can
  if (authority === 'act') {
    // If player needs connections, approach
    if (connections.length < 3 && skills.includes('networking') && Math.random() < 0.2) {
      return withPassive(startMission(ctx, 'make_connection'));
    }
  }

  // ASSIST level — explore, scout
  if (authority === 'assist' || authority === 'act') {
    // Scout for new spots
    if (spots.length < 3 && isActionAllowed('explore', authority) && Math.random() < 0.2) {
      return withPassive(startMission(ctx, 'scout_spot'));
    }
  }

  // OBSERVE level — gather intel, socialize, scout ahead
  // Archetype-weighted decisions
  if (skills.includes('intel') || skills.includes('rave_intel')) {
    if (Math.random() < 0.25) {
      return withPassive(startMission(ctx, 'gather_intel'));
    }
  }

  if (skills.includes('social_access') || skills.includes('networking')) {
    if (Math.random() < 0.20) {
      return withPassive(startMission(ctx, 'socialize'));
    }
  }

  // Default: share intel passively
  if (Math.random() < 0.10 && isActionAllowed('share_intel', authority)) {
    return withPassive({
      type: 'share_intel',
      description: getIntelLine(archetype, player.city ?? 'unknown'),
      effects: [
        { type: 'intel_discovered', value: 'passive_intel' },
        { type: 'loyalty_change', value: 0.5, detail: 'Sharing intel builds trust' },
      ],
    });
  }

  // Idle — small loyalty gain just for being around (companionship has value)
  return withPassive({
    type: 'idle',
    description: getIdleLine(archetype),
    effects: [
      { type: 'loyalty_change', value: 0.1, detail: 'Just being together' },
    ],
  });
}

// ════════════════════════════════════════════════════════════
// MISSION SYSTEM
// ════════════════════════════════════════════════════════════

/**
 * Start a mission for the girlfriend. Updates her agent_state with mission info.
 */
function startMission(ctx: GirlfriendContext, missionType: GirlfriendMission): GirlfriendActionResult {
  const missionCfg = GIRLFRIEND_MISSIONS[missionType];
  const authority = resolveAuthority(ctx.relationship.loyalty, (ctx.state as any).authority_override);

  // Authority check
  if (!isActionAllowed(missionType === 'scout_spot' ? 'explore' : missionType === 'make_connection' ? 'approach' : 'share_intel', authority)) {
    return { type: 'idle', description: 'Not enough trust to take that action', effects: [] };
  }

  // Calculate success chance with skill bonus
  const skills = ctx.state.skills ?? [];
  const hasSkill = skills.includes(missionCfg.skill_bonus_key);
  const skillBonus = hasSkill ? 0.15 : 0;
  const loyaltyBonus = (ctx.relationship.loyalty / 100) * 0.10;
  const successChance = Math.min(0.95, missionCfg.success_base + skillBonus + loyaltyBonus);

  // Duration in ticks (1 tick = 1 game minute in sim, missions in hours)
  const durationTicks = missionCfg.duration_hours * 60;

  const result: GirlfriendActionResult = {
    type: missionType === 'scout_spot' ? 'scout_spot'
      : missionType === 'make_connection' ? 'make_connection' : missionType === 'socialize' ? 'socialize'
      : 'gather_intel',
    description: `Starting mission: ${missionCfg.description}`,
    effects: [],
    missionStarted: missionType,
    missionDurationHours: missionCfg.duration_hours,
  };
  // Attach tick number and calculated success chance for updateMissionState
  (result as any)._tickNumber = ctx.tickNumber;
  (result as any)._successChance = successChance;
  return result;
}

/**
 * Resolve a completed mission — roll for success and apply effects.
 */
function resolveMission(ctx: GirlfriendContext, mission: ActiveMission): GirlfriendActionResult {
  const missionCfg = GIRLFRIEND_MISSIONS[mission.type];
  if (!missionCfg) {
    console.warn(`[girlfriend-ai] Unknown mission type: ${mission.type}`);
    return { type: 'idle', description: 'Mission resolved (unknown type)', effects: [] };
  }
  const success = Math.random() < mission.success_chance;
  const effects: GirlfriendEffect[] = [];

  if (success) {
    switch (mission.type) {
      case 'gather_intel':
        effects.push({ type: 'intel_discovered', value: 'mission_intel', detail: 'Gathered intel from the scene' });
        effects.push({ type: 'loyalty_change', value: 2, detail: 'Successful intel mission' });
        break;

      case 'make_connection':
        effects.push({ type: 'connection_made', value: 'new_connection', detail: 'Introduced to a new contact' });
        effects.push({ type: 'loyalty_change', value: 3, detail: 'Made a valuable connection' });
        effects.push({ type: 'rep_change', value: 1, detail: 'Social capital gained' });
        break;

      case 'scout_spot':
        effects.push({ type: 'spot_discovered', value: 'new_spot', detail: 'Found a new dealing spot' });
        effects.push({ type: 'loyalty_change', value: 2, detail: 'Discovered a spot' });
        break;

      case 'socialize':
        effects.push({ type: 'rep_change', value: 2, detail: 'Boosted social standing' });
        effects.push({ type: 'loyalty_change', value: 1, detail: 'Enjoyed time together' });
        break;
    }

    return {
      type: mission.type === 'scout_spot' ? 'scout_spot'
        : mission.type === 'make_connection' ? 'make_connection' : mission.type === 'socialize' ? 'socialize'
        : 'gather_intel',
      description: `Mission complete: ${missionCfg.description} — SUCCESS`,
      effects,
    };
  }

  // Mission failed
  const failEffects: GirlfriendEffect[] = [];
  switch (mission.type) {
    case 'gather_intel':
      failEffects.push({ type: 'heat_change', value: 2, detail: 'Drew attention while snooping' });
      break;
    case 'make_connection':
      failEffects.push({ type: 'loyalty_change', value: -2, detail: 'Failed approach, embarrassed' });
      break;
    case 'scout_spot':
      failEffects.push({ type: 'heat_change', value: 1, detail: 'Suspicious activity noticed' });
      break;
    case 'socialize':
      // Socializing rarely fails badly
      if (ctx.state.archetype === 'scene_girl' && Math.random() < 0.3) {
        failEffects.push({ type: 'loyalty_change', value: -2, detail: 'Got too high at the party' });
      }
      break;
  }

  return {
    type: 'idle',
    description: `Mission complete: ${missionCfg.description} — FAILED. ${missionCfg.risk}`,
    effects: failEffects,
  };
}

// ════════════════════════════════════════════════════════════
// EFFECT APPLICATION
// ════════════════════════════════════════════════════════════

/**
 * Apply the effects of a girlfriend's action to the game state.
 */
export async function applyGirlfriendEffects(
  playerId: string,
  agentId: string,
  relationshipId: string,
  result: GirlfriendActionResult,
): Promise<void> {
  for (const effect of result.effects) {
    switch (effect.type) {
      case 'heat_change':
        await Q.adjustHeat(playerId, effect.value as number);
        break;
      case 'cash_change':
        // Girlfriend sales go to dirty cash
        await Q.adjustCash(playerId, effect.value as number, 0);
        break;
      case 'loyalty_change':
        await adjustLoyalty(relationshipId, effect.value as number);
        break;
      case 'rep_change':
        await adjustRep(playerId, effect.value as number);
        break;
      case 'spot_discovered': {
        // Discover a random undiscovered spot in the player's city
        try {
          const player = await Q.getPlayer(playerId);
          if (player?.city) {
            const allSpots = await Q.getSpotsByCity(player.city);
            const discovered = await Q.getDiscoveredSpots(playerId, player.city);
            const discoveredIds = new Set(discovered.map(s => s.id));
            const undiscovered = allSpots.filter(s => !discoveredIds.has(s.id) && s.status === 'active');
            if (undiscovered.length > 0) {
              const spot = undiscovered[Math.floor(Math.random() * undiscovered.length)];
              await Q.discoverSpot(playerId, spot.id);
              // SMS report to player
              try {
                const gfAgent = await Q.getAgent(agentId);
                await Q.sendMessage(agentId, 'agent', playerId, 'player',
                  `Found a new spot — ${spot.name ?? 'unnamed location'}. Check it out.`);
              } catch { /* message send failed */ }
            }
          }
        } catch { /* spot discovery failed */ }
        break;
      }
      case 'intel_discovered': {
        // Create a street_intel entry for the player
        try {
          const player = await Q.getPlayer(playerId);
          if (player?.city) {
            const gfAgent = await Q.getAgent(agentId);
            const intelCategories: Array<'drug_market' | 'cop_activity' | 'people_movement' | 'asset_opportunity'> =
              ['drug_market', 'cop_activity', 'people_movement', 'asset_opportunity'];
            const intelCategory = intelCategories[Math.floor(Math.random() * intelCategories.length)];
            await Q.createIntel({
              player_id: playerId,
              intel_category: intelCategory,
              intel_type: 'girlfriend_tip',
              city: player.city,
              title: `Tip from ${gfAgent?.name ?? 'your girl'}`,
              detail: effect.detail ?? `Intel from ${gfAgent?.name ?? 'your girl'}`,
              data: null,
              source_ring: 'street',
              accuracy: 0.6 + Math.random() * 0.3, // 60-90% accuracy
              modifier_value: null,
              expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24h
            });
          }
        } catch { /* intel creation failed */ }
        break;
      }
      case 'connection_made': {
        // Create a new drug connection for the player
        try {
          const player = await Q.getPlayer(playerId);
          if (player?.city) {
            // Find a supplier agent in the city not already connected
            const suppliers = await Q.getAgentsByTypeAndCity('supplier', player.city);
            const existingConns = await Q.getConnections(playerId);
            const connectedIds = new Set(existingConns.map(c => c.agent_id));
            const available = suppliers.filter(s => !connectedIds.has(s.id));
            if (available.length > 0) {
              const supplier = available[Math.floor(Math.random() * available.length)];
              await Q.createConnection({
                player_id: playerId,
                agent_id: supplier.id,
                drug_type: (supplier as any).drug_inventory_type ?? 'cocaine',
                city: player.city,
                tier: 1,
                reliability_score: 50,
              });
              const gfAgent = await Q.getAgent(agentId);
              await Q.sendMessage(agentId, 'agent', playerId, 'player',
                `I got you a connect — ${supplier.name}. He deals in ${(supplier as any).drug_inventory_type ?? 'product'}. Tell him I sent you.`);
            }
          }
        } catch { /* connection creation failed */ }
        break;
      }
case 'message_sent':
      case 'warning':
        // Logged, no DB change needed
        break;
    }
  }

  // Update mission state in agent_state
  if (result.missionStarted) {
    await updateMissionState(agentId, result);
  } else if (result.type !== 'idle' || result.description?.startsWith('Mission complete')) {
    // Only clear mission state when a mission has actually completed, not on every idle tick
    await clearMissionState(agentId);
  }
}

async function adjustLoyalty(relationshipId: string, delta: number): Promise<void> {
  try {
    const rel = await Q.getPlayerGirlfriendById(relationshipId);
    if (!rel) return;
    const newLoyalty = Math.max(0, Math.min(100, rel.loyalty + delta));
    await Q.updatePlayerGirlfriend(relationshipId, { loyalty: newLoyalty });
  } catch { /* ignore */ }
}

async function adjustRep(playerId: string, delta: number): Promise<void> {
  try {
    const player = await Q.getPlayer(playerId);
    if (player) {
      // Diminishing returns on rep gains (losses are full strength)
      let effectiveDelta = delta;
      if (effectiveDelta > 0) {
        const repDiminish = 1 - (player.street_reputation / 100);
        effectiveDelta = effectiveDelta * repDiminish * repDiminish;
      }
      const newRep = Math.max(0, Math.min(100, player.street_reputation + effectiveDelta));
      await Q.updatePlayer(playerId, { street_reputation: newRep } as any);
    }
  } catch { /* ignore */ }
}

async function updateMissionState(agentId: string, result: GirlfriendActionResult): Promise<void> {
  try {
    const agent = await Q.getAgent(agentId);
    if (!agent) return;
    const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
    const missionCfg = GIRLFRIEND_MISSIONS[result.missionStarted!];
    state.mission_active = {
      type: result.missionStarted,
      started_tick: (result as any)._tickNumber ?? 0,
      duration_ticks: missionCfg.duration_hours * 60,
      success_chance: (result as any)._successChance ?? 0.6,
    };
    await Q.updateAgent(agentId, { agent_state: JSON.stringify(state) } as any);
  } catch { /* ignore */ }
}

async function clearMissionState(agentId: string): Promise<void> {
  try {
    const agent = await Q.getAgent(agentId);
    if (!agent) return;
    const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
    delete state.mission_active;
    await Q.updateAgent(agentId, { agent_state: JSON.stringify(state) } as any);
  } catch { /* ignore */ }
}

// ════════════════════════════════════════════════════════════
// PROCESS ALL GIRLFRIENDS — called once per tick
// ════════════════════════════════════════════════════════════

/**
 * Process all active girlfriend relationships in the game.
 * Called from the sim harness once per tick.
 */
export async function processAllGirlfriendDecisions(tickNumber: number): Promise<{
  processed: number;
  actions: Array<{ playerName: string; gfName: string; action: string; effects: number }>;
}> {
  const results: Array<{ playerName: string; gfName: string; action: string; effects: number }> = [];

  // Get all players who have active girlfriends
  // We iterate all alive players and check for girlfriend relationships
  try {
    const allPlayers = await Q.getAlivePlayers();
    for (const player of allPlayers) {
      if (!player.is_alive) continue;

      const gfs = await Q.getPlayerGirlfriends(player.id);
      if (gfs.length === 0) continue;

      for (const gf of gfs) {
        if (gf.status !== 'active') continue;

        const agent = await Q.getAgent(gf.agent_id);
        if (!agent || agent.status !== 'active') continue;

        // Skip rule-based decision if narrative LLM already processed this girlfriend recently
        // (agent-scheduler sets last_action_at when LLM acts — if fresh, don't double-process)
        if (agent.last_action_at) {
          const elapsed = Date.now() - new Date(agent.last_action_at).getTime();
          if (elapsed < 5 * 60 * 1000) continue; // acted within 5 min via LLM — skip
        }

        const state = parseAgentState(agent.agent_state);
        if (!state?.archetype) continue;

        // Initialize jealousy if missing — use archetype midpoint or default 40
        if (state.jealousy == null) {
          const archCfg = GIRLFRIEND_CONFIG[state.archetype as GirlfriendArchetype];
          state.jealousy = archCfg?.jealousy_range
            ? Math.round((archCfg.jealousy_range[0] + archCfg.jealousy_range[1]) / 2)
            : 40;
        }

        // Build context
        const inventory = await Q.getInventory(player.id);
        const connections = await Q.getConnections(player.id);
        const spots = player.city ? await Q.getDiscoveredSpots(player.id, player.city) : [];

        const ctx: GirlfriendContext = {
          agent,
          relationship: gf,
          player,
          state: state as GirlfriendAttributes & { mission_active?: ActiveMission },
          inventory,
          connections,
          spots,
          playerHeat: player.heat,
          tickNumber,
        };

        // Make decision
        const decision = await makeGirlfriendDecision(ctx);

        // Apply effects
        await applyGirlfriendEffects(player.id, gf.agent_id, gf.id, decision);

        results.push({
          playerName: player.street_name ?? player.id,
          gfName: agent.name ?? 'Unknown',
          action: decision.type,
          effects: decision.effects.length,
        });
      }
    }
  } catch (err) {
    // Log but don't crash the tick
    console.error('[GIRLFRIEND-AI] Error processing girlfriend decisions:', err);
  }

  return { processed: results.length, actions: results };
}

// ════════════════════════════════════════════════════════════
// FLAVOR TEXT — archetype-specific dialogue
// ════════════════════════════════════════════════════════════

function getHeatWarning(archetype: GirlfriendArchetype, heat: number): string {
  const warnings: Record<GirlfriendArchetype, string[]> = {
    stripper: [
      'Baby, the girls at the club say cops been asking around about you.',
      'One of my regulars is a cop — he mentioned your name tonight.',
    ],
    socialite: [
      'Darling, people are talking. You need to lay low for a bit.',
      'My father\'s lawyer friend says there\'s a case building. Be careful.',
    ],
    biz_daughter: [
      'My dad heard something from his contacts. The feds are watching.',
      'The accountant says your purchases are flagging. Cool it.',
    ],
    overseas: [
      'My people back home say the supply line is being watched.',
      'The diplomat contact says DEA is coordinating internationally.',
    ],
    scene_girl: [
      'Yo, undercovers at the rave last night were asking about you!',
      'Someone snitched. The whole scene is talking about it.',
    ],
    survivor: [
      'I been through this before. You need to go quiet. Now.',
      'That car outside ain\'t from the neighborhood. They watching you.',
    ],
    party_girl: [
      'Babe, some sketchy dude at the club was asking about you.',
      'The bouncer told me cops were outside taking photos tonight.',
    ],
    waitress: [
      'Two guys in suits came in today asking about you by name.',
      'A regular who\'s a cop mentioned your neighborhood. Be careful.',
    ],
    bartender: [
      'Off-duty cop at the bar was running his mouth about a case. Sounded like you.',
      'Someone left a card asking about you. I threw it away.',
    ],
    club_promoter: [
      'The venue owner got a visit from detectives. Your name came up.',
      'Security says there\'s been unmarked cars outside the club all week.',
    ],
    model: [
      'My agent heard something from a client who works in law enforcement.',
      'People at the shoot were whispering about a raid in your area.',
    ],
    boutique_owner: [
      'A detective came by the shop asking about large cash transactions.',
      'My accountant flagged some activity. You need to be more careful.',
    ],
    heiress: [
      'Daddy\'s lawyer says there\'s a federal investigation circling your area.',
      'I overheard at the club — someone important is building a case.',
    ],
    cops_daughter: [
      'Dad came home talking about a new case tonight. It\'s you. I\'m sure of it.',
      'I saw the file on his desk. Your name is in there. Please be careful.',
    ],
    chiefs_daughter: [
      'There\'s a federal task force meeting tomorrow. Your district is on the agenda.',
      'Daddy mentioned cross-jurisdiction warrants. They\'re coordinating on you.',
    ],
    cartel_daughter: [
      'Mi padre says the Americans are watching the pipeline. Lay low.',
      'The DEA has informants in the cartel. Someone is talking about you.',
    ],
    narco_princess: [
      'The border patrols doubled last night. Someone tipped them off.',
      'Papi\'s tunnel contact says customs got new intel. Don\'t cross this week.',
    ],
    kingpin_daughter: [
      'Daddy\'s people say the cops are building something big. Your name came up.',
      'The organization is on alert. Feds are sniffing around — they might get to you.',
    ],
    chemist_daughter: [
      'Dad says the DEA is flagging chemical purchases in this area. Stop production.',
      'A colleague at the lab got raided. They\'re tracking precursor sales.',
    ],
    vet_daughter: [
      'Dad\'s clinic got a visit from inspectors. They\'re counting ketamine vials.',
      'An animal rights group is investigating veterinary drug diversion in town.',
    ],
    doctor_daughter: [
      'The medical board is auditing prescription records. Dad\'s worried.',
      'A DEA agent visited the hospital asking about controlled substances.',
    ],
    lawyer_daughter: [
      'Dad saw the warrant application. They\'re coming for you within 48 hours.',
      'Father says the prosecutor has enough. You need to move now.',
    ],
  };
  const lines = warnings[archetype] ?? warnings.survivor;
  return lines[Math.floor(Math.random() * lines.length)];
}

function getJealousyLine(archetype: GirlfriendArchetype): string {
  const lines: Record<GirlfriendArchetype, string[]> = {
    stripper: ['Who is she?! I saw her number in your pager!', 'You think I don\'t know about your other girl?'],
    socialite: ['I won\'t be made a fool of in public.', 'People are talking about your... situation.'],
    biz_daughter: ['My family didn\'t raise me to share.', 'Choose. Her or me.'],
    overseas: ['In my culture, this is not acceptable.', 'You disrespect me and my family.'],
    scene_girl: ['Whatever, I don\'t even care. ...Do you love her?', 'I thought we were exclusive, but I guess not.'],
    survivor: ['I been through too much for this.', 'Don\'t play me. I\'ve survived worse than you.'],
    party_girl: ['I saw you with her at the club!', 'Everyone\'s talking about you and that other girl.'],
    waitress: ['I waited tables all day thinking about us and you\'re out with someone else?', 'I deserve better than this.'],
    bartender: ['Don\'t come to my bar with another woman.', 'I hear everything, remember? I know about her.'],
    club_promoter: ['You\'re making me look bad in front of my people.', 'I control the guest list. She\'s banned.'],
    model: ['I won\'t be humiliated publicly.', 'You think I can\'t find someone better?'],
    boutique_owner: ['I\'m a businesswoman. I don\'t share.', 'This is unacceptable. Choose now.'],
    heiress: ['My family would never tolerate this.', 'I have options you can\'t even imagine.'],
    cops_daughter: ['My father will DESTROY you if he finds out about her.', 'You think I don\'t know? I have access to surveillance databases.'],
    chiefs_daughter: ['I will end your freedom with one phone call.', 'Do you know what my father does for a living? Choose wisely.'],
    cartel_daughter: ['En mi familia, la traición se paga con sangre.', 'My father\'s men are watching you. Don\'t make me say the word.'],
    narco_princess: ['Los sicarios de mi padre están a una llamada.', 'You think you can play me? My family owns this border.'],
    kingpin_daughter: ['Daddy will hear about this. And he doesn\'t forgive.', 'The whole organization answers to my father. You want to be on his bad side?'],
    chemist_daughter: ['I synthesized something special for your other girlfriend\'s drink.', 'You know what I have access to in the lab? Don\'t test me.'],
    vet_daughter: ['I know fourteen ways to sedate a grown man. Keep that in mind.', 'Dad has tranquilizers that can drop a horse. Imagine what they\'d do to you.'],
    doctor_daughter: ['I will prescribe your other girlfriend something unforgettable.', 'Medical records are easy to alter. Ask my father.'],
    lawyer_daughter: ['I know every judge in this city. I will ruin you in court.', 'My father will make sure you never see daylight again.'],
  };
  const l = lines[archetype] ?? lines.survivor;
  return l[Math.floor(Math.random() * l.length)];
}

function getNagLine(archetype: GirlfriendArchetype): string {
  const lines: Record<GirlfriendArchetype, string[]> = {
    stripper: ['You said you\'d take care of me. Where\'s the money?', 'I got bills too, you know.'],
    socialite: ['I can\'t maintain appearances on nothing.', 'My lifestyle has requirements, darling.'],
    biz_daughter: ['I\'m not my father\'s ATM, and you\'re not mine.', 'We need to talk about finances.'],
    overseas: ['Things are expensive. I need support.', 'My family asks why you don\'t provide.'],
    scene_girl: ['Can you at least cover the party tonight?', 'I\'m broke and you\'re broke. Great.'],
    survivor: ['I don\'t need much, but I need something.', 'We gotta eat.'],
    party_girl: ['Cover tonight? I\'m broke from last weekend.', 'You promised we\'d go shopping.'],
    waitress: ['Tips aren\'t covering rent this month.', 'I could use some help with groceries.'],
    bartender: ['I work every night and still can\'t keep up. Help me out?', 'The bar doesn\'t pay enough for both of us.'],
    club_promoter: ['I need a new outfit for the event. You\'re covering it, right?', 'Image costs money, babe.'],
    model: ['My agency fees are due. I need $2000 by Friday.', 'I can\'t show up to shoots looking broke.'],
    boutique_owner: ['The shop needs inventory. I\'m tapped out.', 'Business is slow. I could use an investment.'],
    heiress: ['The charity gala requires a $5000 donation in your name.', 'I need something appropriate for the Hamptons.'],
    cops_daughter: ['I had to lie to my father again about where I was. I need something nice.', 'Do you know what I risk being with you? The least you can do is take me out.'],
    chiefs_daughter: ['I need a new wardrobe. Nothing from my father\'s circles.', 'The private dinner isn\'t going to pay for itself.'],
    cartel_daughter: ['You think a cartel princess lives on nothing? Wire me something.', 'Mi vida costs money, papi. I\'m used to a certain lifestyle.'],
    narco_princess: ['The girls in Tijuana expect gifts. Don\'t embarrass me.', 'I need money for the salon. And the boutique. And the jewelry store.'],
    kingpin_daughter: ['Daddy always provided. Are you telling me you can\'t?', 'I need $2000 for the charity event. It\'s expected.'],
    chemist_daughter: ['Lab equipment isn\'t free. I need supplies for the experiments.', 'Can you cover the reagents? Dad\'s budget got cut.'],
    vet_daughter: ['Dad\'s clinic needs repairs. Can you help out?', 'The animals need medicine. It costs money, you know.'],
    doctor_daughter: ['I need money for the medical conference. It\'s networking.', 'Hospital parking alone is $300/month. Some help would be nice.'],
    lawyer_daughter: ['Bar association dues are $1500 this year. For dad.', 'I need a new outfit for the firm\'s dinner. This matters for your case.'],
  };
  const l = lines[archetype] ?? lines.survivor;
  return l[Math.floor(Math.random() * l.length)];
}

function getIntelLine(archetype: GirlfriendArchetype, city: string): string {
  const lines: Record<GirlfriendArchetype, string[]> = {
    stripper: ['VIP client at the club mentioned a new supplier in town.', 'The bouncer told me about a stash house raid last night.'],
    socialite: ['At the charity gala, I overheard about a money laundering crackdown.', 'A banker friend mentioned suspicious activity reports on your block.'],
    biz_daughter: ['Dad\'s supplier says prices are about to spike.', 'The accountant spotted a new competitor moving product.'],
    overseas: ['My contacts say a new shipment route just opened.', 'Cartel activity in the region is shifting.'],
    scene_girl: ['The DJ says there\'s a new spot everyone\'s going to.', 'Someone at the rave was pushing fake product.'],
    survivor: ['Word on the street — someone new is muscling in.', 'I saw something weird in the alley. Might be a new stash.'],
    party_girl: ['Some guy at the club was bragging about a new connect.', 'I heard there\'s a new spot opening on the east side.'],
    waitress: ['Two guys at table 4 were talking about a shipment coming in.', 'A regular said prices are about to change.'],
    bartender: ['Drunk guy last night was bragging about moving weight in the area.', 'The club owner mentioned a new supplier looking for buyers.'],
    club_promoter: ['A promoter from across town says there\'s a new crew moving in.', 'VIP clients are talking about a price war starting up.'],
    model: ['A photographer mentioned a high-society money laundering ring.', 'Someone at the fashion show was looking for a new supplier.'],
    boutique_owner: ['A customer paid in all hundreds. Suspicious. Could be a new dealer.', 'My accountant heard about IRS audits targeting businesses on your block.'],
    heiress: ['At the fundraiser, a politician\'s aide mentioned a new crackdown.', 'A family friend in banking flagged unusual deposits in the area.'],
    cops_daughter: ['Dad left a case file on the kitchen table. A bust is happening in your area Friday.', 'I overheard dad on the phone — they\'re pulling surveillance on your block.'],
    chiefs_daughter: ['The federal task force brief mentioned a new supplier moving weight in your territory.', 'Cross-agency memo: DEA is transferring cases to the local PD. Smaller targets getting swept up.'],
    cartel_daughter: ['Papi says a new corridor is opening through Guatemala. Prices will drop.', 'The Cali people are trying to undercut Medellin suppliers. Watch for cheaper product.'],
    narco_princess: ['Tunnel shipment came in clean. Border\'s quiet this week — good time to move.', 'Customs rotated their K-9 units. The east crossing is wide open.'],
    kingpin_daughter: ['Daddy says a new crew is trying to set up on 5th Street. He\'s not happy.', 'The organization is expanding into your area. Father says cooperate or compete.'],
    chemist_daughter: ['Dad\'s colleague found a cheaper precursor source. Production costs could drop.', 'A pharmaceutical company dumped surplus chemicals. Might be useful for cooking.'],
    vet_daughter: ['Dad says the ketamine shortage is ending — new veterinary shipment coming in.', 'A new vet opened nearby. Could be another source if dad gets too nervous.'],
    doctor_daughter: ['Dad\'s hospital just got a new shipment of controlled substances.', 'A pharmacy on 3rd Street has a new pharmacist — might be corruptible.'],
    lawyer_daughter: ['Dad says the DA is overloaded. Cases are getting dropped left and right.', 'A judge on the circuit owes my father a favor. Could be useful if you get picked up.'],
  };
  const l = lines[archetype] ?? lines.survivor;
  return l[Math.floor(Math.random() * l.length)];
}

function getIdleLine(archetype: GirlfriendArchetype): string {
  const lines: Record<GirlfriendArchetype, string[]> = {
    stripper: ['At the club working.', 'Getting ready for tonight.'],
    socialite: ['At brunch with the girls.', 'Shopping on Worth Ave.'],
    biz_daughter: ['Helping at dad\'s store.', 'Going over the books.'],
    overseas: ['Calling family back home.', 'At the consulate.'],
    scene_girl: ['Making flyers for the next rave.', 'Spinning records at home.'],
    survivor: ['Keeping a low profile.', 'Watching the block.'],
    party_girl: ['Pre-gaming with the girls.', 'Getting ready to go out.'],
    waitress: ['Working the lunch rush.', 'On break. Thinking about you.'],
    bartender: ['Setting up for tonight\'s shift.', 'Restocking the bar.'],
    club_promoter: ['Making calls for tonight\'s event.', 'Updating the guest list.'],
    model: ['At a photoshoot downtown.', 'Fitting for a show next week.'],
    boutique_owner: ['At the shop doing inventory.', 'Meeting with a new supplier.'],
    heiress: ['At brunch with mother.', 'Charity board meeting.'],
    cops_daughter: ['Dinner with dad tonight. Playing the good daughter.', 'Studying for my criminal justice exam.'],
    chiefs_daughter: ['At the police benefit gala with father.', 'Attending a federal conference with dad.'],
    cartel_daughter: ['At the hacienda with family.', 'Shopping in Cartagena with my sisters.'],
    narco_princess: ['At the ranch with papi.', 'Getting my nails done in the Zona Rio.'],
    kingpin_daughter: ['At daddy\'s club counting receipts.', 'Having lunch with the family. Business talk.'],
    chemist_daughter: ['Helping dad grade papers at the university.', 'In the lab running experiments.'],
    vet_daughter: ['Helping at the clinic with the animals.', 'Walking the dogs from the shelter.'],
    doctor_daughter: ['Studying for my pre-med finals.', 'At the hospital visiting dad during his shift.'],
    lawyer_daughter: ['Filing briefs at dad\'s firm.', 'Sitting in on a deposition. Learning the ropes.'],
  };
  const l = lines[archetype] ?? lines.survivor;
  return l[Math.floor(Math.random() * l.length)];
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function parseAgentState(agentState: string | null | undefined): any {
  if (!agentState) return null;
  try { return JSON.parse(agentState); } catch { return null; }
}

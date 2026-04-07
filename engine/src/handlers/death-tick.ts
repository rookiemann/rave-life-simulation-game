/**
 * Death lifecycle — checks for conditions that kill a player.
 *
 * On death:
 *   1. Player marked dead
 *   2. Companion cascade-deleted
 *   3. Best crew member evaluated for SUCCESSION — if they qualify,
 *      they become a new AI dealer (carrying skills + connections forward)
 *   4. Remaining crew dispersed back to pool
 */

import * as Q from '../db/queries.js';
import { PITFALLS } from '../config/social.js';
import { handleBossDeath } from '../sim/companion-ai.js';
import { execute as execSql, query as rawQuery } from '../db/sqlite.js';
import { randomUUID } from 'crypto';
import { GIRLFRIEND_TIERS } from '../config/girlfriend.js';
import { simLogger } from '../sim/sim-logger.js';

/**
 * Player Death Triggers — checks for conditions that kill a player.
 *
 * Death conditions:
 *   1. Catastrophic heat (95+): Small chance each tick of fatal raid/violence
 *   2. Hit resolution: Handled by hitman tools (dispatches event)
 *   3. Addiction overdose (100 addiction): Small chance each tick
 */
export async function processDeathTriggers(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let deathCount = 0;

  for (const p of players) {
    if (p.status !== 'active' && p.status !== 'probation') continue;

    // 1. High heat → arrest first, death only for repeat offenders or extreme heat
    // 85-94: force-arrest (route to prison system instead of instant death)
    // 95+: death only if player has prior arrests OR heat >= 100
    if (p.heat >= 85) {
      const priorConvictions = (p as any).total_convictions ?? 0;
      const isRepeatOffender = priorConvictions > 0;

      if (p.heat >= 95 && (isRepeatOffender || p.heat >= 100)) {
        // Repeat offenders or extreme heat (100+) face lethal raids
        const deathChance = Math.min(0.25, 0.05 + (p.heat - 95) * 0.02);
        if (Math.random() < deathChance) {
          console.log(`[death] DIED: ${p.street_name} cause=catastrophic_heat(${p.heat}) prior_convictions=${priorConvictions}.`);
          await killPlayer(p.id, 'Shot during a police raid — heat was too high');
          simLogger.tickCounters.playerDeaths++;
          deathCount++;
          continue;
        }
      }

      // Force-arrest: route to jail instead of death (20% chance per tick at 85+)
      if (p.status === 'active' || p.status === 'probation') {
        const arrestChance = Math.min(0.30, 0.10 + (p.heat - 85) * 0.015);
        if (Math.random() < arrestChance) {
          try {
            const charges = p.heat >= 80 ? 'conspiracy' : p.heat >= 50 ? 'distribution' : 'possession';
            const bail = charges === 'conspiracy' ? 30000 : charges === 'distribution' ? 8000 : 2000;
            const sentenceDays = charges === 'conspiracy' ? 90 : charges === 'distribution' ? 30 : 7;
            const releaseDate = new Date(Date.now() + sentenceDays * 24 * 60 * 60 * 1000);

            await Q.updatePlayer(p.id, {
              status: 'in_jail' as any,
              prison_sentence_ends: releaseDate.toISOString() as any,
            } as any);
            await execSql(
              `UPDATE players SET total_convictions = COALESCE(total_convictions, 0) + 1 WHERE id = ?`,
              [p.id]
            );
            // Reduce heat on arrest (you're off the streets)
            await execSql(
              `UPDATE players SET heat = MAX(20, heat - 30) WHERE id = ?`,
              [p.id]
            );
            console.log(`[death→arrest] ${p.street_name} ARRESTED instead of killed. heat=${p.heat} charges=${charges} bail=$${bail} sentence=${sentenceDays}d`);
            simLogger.tickCounters.arrestsMade = (simLogger.tickCounters.arrestsMade ?? 0) + 1;
            continue;
          } catch (err: any) {
            console.warn(`[death→arrest] Failed to arrest ${p.street_name}: ${err.message}`);
            // Fall through — don't kill on arrest failure
          }
        }
      }
    }

    // 2. Addiction overdose — addiction 100, 1% chance per tick
    if (p.addiction_level >= PITFALLS.addiction_max) {
      if (Math.random() < 0.01) {
        console.log(`[death] DIED: ${p.street_name} cause=overdose(addiction=${p.addiction_level}).`);
        await killPlayer(p.id, 'Fatal overdose — addiction consumed everything');
        simLogger.tickCounters.playerDeaths++;
        deathCount++;
        continue;
      }
    }
  }

  if (deathCount > 0) {
    console.log(`[death] Deaths this tick: ${deathCount}.`);
  }
}

/**
 * Kill a player — set status, record cause, dispatch event.
 */
export async function killPlayer(playerId: string, cause: string): Promise<void> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return;

  console.log(`[death] KILLED: ${player.street_name} in ${player.city ?? 'unknown'}. Cause: ${cause}. Heat=${player.heat}, addiction=${player.addiction_level}.`);

  await Q.updatePlayer(playerId, {
    is_alive: false,
    status: 'dead' as any,
    death_cause: cause,
    death_at: new Date(Date.now()) as any,
  });

  await Q.dispatchEvent('player.death', {
    player_id: playerId,
    cause,
    city: player.city,
    heat: player.heat,
    addiction_level: player.addiction_level,
  }, {
    priority: 'urgent',
    targetPlayerId: playerId,
    energy: 1.0,
  });

  // Boss dies → companion exits the game
  try {
    await handleBossDeath(playerId);
  } catch { /* companion cleanup is non-critical */ }

  // ── Death cascade — ALL operations terminated ──
  try {
    // ALL shipments cancelled — no one to receive them
    const shipments = await Q.getActiveShipments(playerId);
    for (const s of shipments) {
      await Q.completeShipment(s.id, 'intercepted');
    }
    if (shipments.length > 0) {
      console.log(`[death-cascade] ${playerId}: ${shipments.length} shipments lost`);
    }

    // ALL production jobs cancelled — operation shut down
    const jobs = await Q.getActiveProductionJobs(playerId);
    for (const j of jobs) {
      await Q.completeProductionJob(j.id, 'failed');
    }
    if (jobs.length > 0) {
      console.log(`[death-cascade] ${playerId}: ${jobs.length} production jobs cancelled`);
    }

    // ALL delegations cancelled
    const delegations = await Q.getDelegations(playerId);
    for (const d of delegations) {
      await Q.updateCrewMember(d.id, { current_delegation: null as any });
    }

    // Cancel active travel — dead players don't arrive
    try {
      const travelResult = await execSql(
        `UPDATE player_travel SET status = 'cancelled' WHERE player_id = ? AND status = 'in_transit'`,
        [playerId]
      );
      if ((travelResult as any)?.affectedRows > 0) {
        console.log(`[death-cascade] ${playerId}: ${(travelResult as any).affectedRows} active travel cancelled`);
      }
    } catch { /* travel table may not exist in all envs */ }

    // Cancel pending subordinate orders issued by this player
    try {
      const subResult = await execSql(
        `UPDATE subordinate_orders SET status = 'cancelled' WHERE issuer_id = ? AND issuer_type = 'player' AND status IN ('pending', 'in_progress')`,
        [playerId]
      );
      if ((subResult as any)?.affectedRows > 0) {
        console.log(`[death-cascade] ${playerId}: ${(subResult as any).affectedRows} subordinate orders cancelled`);
      }
    } catch { /* subordinate table may not exist in all envs */ }

    // Player-owned venues become unmanaged (no owner)
    const venues = await Q.getPlayerVenues(playerId);
    for (const v of venues) {
      await Q.updateVenue(v.id, { player_id: null as any });
    }
    if (venues.length > 0) {
      console.log(`[death-cascade] ${playerId}: ${venues.length} venues now unmanaged`);
    }
  } catch (err: any) {
    console.warn(`[death-cascade] Error for ${playerId}:`, err.message);
  }

  // Evaluate crew for succession — best crew member may become a new AI dealer
  // NOTE: crew succession handles crew dispersal; death cascade above handles everything else
  try {
    await evaluateCrewSuccession(playerId);
  } catch (err: any) {
    console.warn(`[death] Crew succession failed for ${playerId}:`, err.message);
  }
}

/**
 * Evaluate the dead player's crew for succession.
 * The best qualifying crew member becomes a new AI dealer,
 * inheriting skills and operating independently.
 * Remaining crew are released back to the agent pool.
 */
async function evaluateCrewSuccession(deadPlayerId: string): Promise<void> {
  const crew = await Q.getCrew(deadPlayerId);
  if (crew.length === 0) return;

  const deadPlayer = await Q.getPlayer(deadPlayerId);
  const city = deadPlayer?.city ?? 'new_york';

  // Find the best candidate: highest (skill_level + loyalty) with loyalty >= 40
  let bestCandidate: any = null;
  let bestScore = 0;

  for (const cm of crew) {
    if (cm.status !== 'active') continue;
    if (cm.loyalty < 40) continue; // disloyal crew won't step up

    const agent = await Q.getAgent(cm.agent_id);
    if (!agent || agent.status !== 'active') continue;

    let agentState: Record<string, any> = {};
    try { agentState = JSON.parse(agent.agent_state || '{}'); } catch {}

    // Score = skill_level + loyalty + production skills bonus
    const prodBonus = Math.max(
      agentState.chemistry ?? 0,
      agentState.cooking ?? 0,
      agentState.charm ?? 0,
    );
    const score = (cm.skill_level ?? 30) + cm.loyalty + (prodBonus * 0.5);

    if (score > bestScore) {
      bestScore = score;
      bestCandidate = { crew: cm, agent, agentState };
    }
  }

  // Succession requires minimum score of 100 (e.g., skill 40 + loyalty 60)
  if (bestCandidate && bestScore >= 100) {
    const { crew: cm, agent, agentState } = bestCandidate;

    const deadName = deadPlayer?.street_name ?? deadPlayerId.slice(0, 8);
    console.log(`[death] CREW SUCCESSION: ${agent.name} (skill:${cm.skill_level}, loyalty:${cm.loyalty}, score:${Math.round(bestScore)}) promoted to AI dealer. Inherited from ${deadName} in ${city}.`);

    // Dispatch succession event for cascade system
    await Q.dispatchEvent('crew.succession', {
      successor_agent_id: agent.id,
      dead_player_id: deadPlayerId,
      city,
      skill_level: cm.skill_level,
      loyalty: cm.loyalty,
      production_skills: {
        chemistry: agentState.chemistry ?? 0,
        cooking: agentState.cooking ?? 0,
        charm: agentState.charm ?? 0,
      },
    }, { energy: 0.8, priority: 'high' });

    // Mark successor as promoted (remove from crew)
    await Q.updateCrewMember(cm.id, { status: 'promoted' as any });
    await Q.updateAgent(agent.id, { status: 'promoted' as any });
    simLogger.tickCounters.crewPromoted++;
  }

  // Release remaining active crew back to the pool
  let dispersedCount = 0;
  for (const cm of crew) {
    if (cm.status !== 'active') continue;
    if (bestCandidate && cm.id === bestCandidate.crew.id) continue; // skip successor

    const agent = await Q.getAgent(cm.agent_id);
    if (agent) {
      // Reset agent to available pool state
      let agentState: Record<string, any> = {};
      try { agentState = JSON.parse(agent.agent_state || '{}'); } catch {}
      agentState.available = true;
      agentState.pool_role = cm.role;
      agentState.pool_wage = cm.weekly_wage;
      await Q.updateAgent(cm.agent_id, {
        agent_state: JSON.stringify(agentState),
        primary_player_id: null as any,
      });
    }

    // Mark crew member as disbanded
    await Q.updateCrewMember(cm.id, { status: 'disbanded' as any });
    simLogger.tickCounters.crewDisbanded++;
    dispersedCount++;
  }

  if (dispersedCount > 0) {
    console.log(`[death] Crew dispersed: ${dispersedCount} members returned to pool.`);
  }
}

// ── Girlfriend Death — Family Retaliation Cascade ────────────

/**
 * Process consequences when a girlfriend agent dies.
 * Called when an agent with agent_type='girlfriend' has status set to 'dead'.
 *
 * Consequences scale with tier:
 *   Tier 1-2: Crew morale drop, leaderboard value loss, relationship ended
 *   Tier 3:   Parent (venue owner) becomes hostile, heat spike +15, crew morale -5
 *   Tier 4:   Political/legal retaliation, cop case boost +30, heat spike +30
 */
export async function processGirlfriendDeath(agentId: string): Promise<void> {
  const agent = await Q.getAgent(agentId);
  if (!agent || agent.agent_type !== 'girlfriend') return;

  const tier = (agent as any).girlfriend_tier ?? 1;

  // Find the player she was dating
  const playerId: string | null = agent.primary_player_id ?? null;
  if (!playerId) return; // not dating anyone, no consequences

  const player = await Q.getPlayer(playerId);
  if (!player) return;

  // All tiers: crew morale drop (-5 loyalty)
  try {
    const crew = await Q.getCrew(playerId);
    for (const cm of crew) {
      const newLoyalty = Math.max(0, cm.loyalty - 5);
      await Q.updateCrewMember(cm.id, { loyalty: newLoyalty });
    }
  } catch { /* non-critical */ }

  // All tiers: end the relationship
  try {
    const rel = await Q.getPlayerGirlfriendByAgent(playerId, agentId);
    if (rel) {
      await Q.endPlayerGirlfriend(rel.id);
    }
  } catch { /* non-critical */ }

  // All tiers: release girlfriend agent from player
  try {
    await Q.updateAgent(agentId, {
      primary_player_id: null as any,
      availability_status: 'unavailable' as any,
    });
  } catch { /* non-critical */ }

  // All tiers: companion notification
  try {
    if (player.companion_player_id) {
      await Q.sendMessage(player.companion_player_id, 'player', playerId, 'player',
        `${agent.name} is gone. I'm sorry. This is going to hit hard.`);
    }
  } catch { /* non-critical */ }

  // Tier 3+: parent retaliation
  if (tier >= 3) {
    const parentId = (agent as any).parent_agent_id;

    // Heat spike — tier 4 gets double
    const heatSpike = tier >= 4 ? 30 : 15;
    try {
      await Q.adjustHeat(playerId, heatSpike, player.city ?? undefined);
    } catch { /* non-critical */ }

    // Parent becomes hostile
    if (parentId) {
      try {
        const parent = await Q.getAgent(parentId);
        if (parent) {
          // Add player to parent's hostile list
          const state = parent.agent_state ? JSON.parse(parent.agent_state) : {};
          state.hostile_to = state.hostile_to ?? [];
          if (!state.hostile_to.includes(playerId)) {
            state.hostile_to.push(playerId);
          }
          await Q.updateAgent(parentId, {
            agent_state: JSON.stringify(state),
          });

          // Send threatening message
          await Q.sendMessage(parentId, 'agent', playerId, 'player',
            `You let my daughter die. You are dead to me. Stay away from my business, or you'll be dead for real.`);
        }
      } catch { /* non-critical */ }
    }

    // Dispatch retaliation event for cascade system
    try {
      await Q.dispatchEvent('girlfriend.death.retaliation', {
        player_id: playerId,
        girlfriend_agent_id: agentId,
        girlfriend_name: agent.name,
        tier,
        city: player.city,
        parent_agent_id: parentId ?? null,
      }, {
        priority: tier >= 4 ? 'urgent' : 'high',
        energy: 0.8,
        targetPlayerId: playerId,
      });
    } catch { /* non-critical */ }
  }

  // Tier 4: additional political/legal retaliation
  if (tier >= 4) {
    // Cop case strength boost (+30 from anonymous tip)
    try {
      const cases = await rawQuery<any>(
        `SELECT id, case_strength FROM prison_cases WHERE player_id = ? AND status = 'active' LIMIT 1`,
        [playerId]
      );
      if (cases.length > 0) {
        await rawQuery(
          `UPDATE prison_cases SET case_strength = MIN(100, case_strength + 30) WHERE id = ?`,
          [cases[0].id]
        );
      }
    } catch { /* non-critical */ }

    // SMS from companion about severity
    try {
      if (player.companion_player_id) {
        await Q.sendMessage(player.companion_player_id, 'player', playerId, 'player',
          `You messed up bad. ${agent.name}'s people are connected. Cops got an anonymous tip. Heat is coming from everywhere. Lay low NOW.`);
      }
    } catch { /* non-critical */ }
  }

  // Queue respawn for the deceased girlfriend
  try {
    const tierCfg = GIRLFRIEND_TIERS[tier];
    const delayRange = tierCfg?.respawn_delay_days ?? [1, 2];
    const delayDays = delayRange[0] + Math.random() * (delayRange[1] - delayRange[0]);
    const scheduledAt = new Date(Date.now() + delayDays * 24 * 60 * 60 * 1000);

    const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
    const archetype = state.girlfriend_archetype ?? 'party_girl';

    await rawQuery(
      `INSERT INTO girlfriend_respawn_queue (id, venue_id, city, archetype, tier, scheduled_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [randomUUID(), agent.venue_id ?? null, agent.city, archetype, tier,
       scheduledAt.toISOString().slice(0, 19).replace('T', ' ')]
    );
  } catch { /* respawn queuing non-critical */ }

  simLogger.tickCounters.girlfriendDeaths++;
  console.log(`[girlfriend-death] ${agent.name} (tier ${tier}) died — consequences processed for player ${playerId}`);
}

/**
 * Check for girlfriend agent deaths and process consequences.
 * Finds recently-deceased girlfriend agents that haven't been processed yet.
 * Uses a processed_death flag in agent_state to avoid double-processing.
 */
export async function processGirlfriendDeathConsequences(): Promise<void> {
  try {
    // Find girlfriend agents that are dead/eliminated and have a player link,
    // but haven't been processed yet (no 'death_processed' in agent_state)
    const deadGfs = await rawQuery<any>(
      `SELECT id FROM agents
       WHERE agent_type = 'girlfriend'
       AND (status = 'dead' OR status = 'eliminated')
       AND primary_player_id IS NOT NULL
       AND (agent_state IS NULL OR JSON_EXTRACT(agent_state, '$.death_processed') IS NULL)
       LIMIT 5`,
      []
    );

    for (const gf of deadGfs) {
      try {
        await processGirlfriendDeath(gf.id);

        // Mark as processed so we don't re-trigger
        const agent = await Q.getAgent(gf.id);
        if (agent) {
          const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
          state.death_processed = Date.now();
          await Q.updateAgent(gf.id, { agent_state: JSON.stringify(state) });
        }
      } catch { /* individual processing non-critical */ }
    }
  } catch { /* death processing not critical */ }
}

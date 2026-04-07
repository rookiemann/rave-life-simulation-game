/**
 * Agent Cold Approach Tick — agents proactively initiate contact with players
 * at their current location.
 *
 * Runs every 10 ticks (~5 min). Agents that are "at" the player's location
 * (determined by hangout profiles) can cold-approach unknown players to form
 * new connections and send intro SMS messages.
 *
 * Throttling:
 * - Max 1 cold approach per player per tick cycle (10 ticks)
 * - Cooldown per agent: 48 ticks (24 min) before same agent approaches same player
 * - Global per-player cap: max 3 cold approaches per game day
 */

import * as Q from '../db/queries.js';
import * as CQ from '../db/connection-queries.js';
import { getVisibleAgents } from '../engine/co-location.js';
import { HANGOUT_PROFILES, getApproachMessage } from '../config/hangouts.js';
import { TRUST_THRESHOLDS } from '../config/connections.js';
import type { ConnectionType, AgentTypeEnum } from '../db/models.js';
import { simLogger } from '../sim/sim-logger.js';
import { getHour } from '../sim/sim-clock.js';

// ── Throttling State ─────────────────────────────────────

// Track cold approaches per player per game day
const dailyApproachCount = new Map<string, number>();
// Track cooldowns: `${agentId}_${playerId}` → tick when cooldown expires
const approachCooldowns = new Map<string, number>();
// Track last daily reset tick
let lastDailyResetTick = 0;
let approachTickCounter = 0;

// Game day = ~2880 ticks (30s × 2880 = 24h)
const TICKS_PER_DAY = 2880;
const AGENT_COOLDOWN_TICKS = 48; // ~24 min before same agent can re-approach
const MAX_APPROACHES_PER_DAY = 3;

// Map agent type to connection type
const AGENT_TYPE_TO_CONNECTION: Partial<Record<AgentTypeEnum, ConnectionType>> = {
  supplier: 'supplier',
  crime_boss: 'civilian', // rivals start as generic, escalate through gameplay
  girlfriend: 'girlfriend',
  lawyer: 'lawyer',
  hitman: 'hitman',
  crew_member: 'crew',
  chemical_supplier: 'chemical_supplier',
  corrupt_vet: 'corrupt_vet',
  corrupt_doctor: 'corrupt_doctor',
};

export async function processAgentApproachTick(): Promise<void> {
  approachTickCounter++;

  // Reset daily counts every game day
  if (approachTickCounter - lastDailyResetTick >= TICKS_PER_DAY) {
    dailyApproachCount.clear();
    lastDailyResetTick = approachTickCounter;
  }

  // Clean old cooldowns
  for (const [key, expiry] of approachCooldowns) {
    if (approachTickCounter >= expiry) approachCooldowns.delete(key);
  }

  const players = await Q.getAlivePlayers();
  let totalApproaches = 0;

  for (const player of players) {
    if (!player.is_alive || player.status !== 'active' || !player.city) continue;

    const locType = (player as any).current_location_type ?? 'street';

    // Skip private locations
    if (['home', 'stash_house', 'offline', 'traveling'].includes(locType)) continue;

    // Check daily cap
    const dailyCount = dailyApproachCount.get(player.id) ?? 0;
    if (dailyCount >= MAX_APPROACHES_PER_DAY) continue;

    // Get existing connections to check who's unknown
    const existingConnections = await CQ.getConnectionsByEntity(player.id, 'player');
    const connectedAgentIds = new Set(
      existingConnections.map(c =>
        c.entity_a_id === player.id ? c.entity_b_id : c.entity_a_id
      )
    );
    const connectionCount = existingConnections.length;

    // Hard cap: no new cold approach connections above 20 total
    if (connectionCount >= 20) continue;

    // Get visible agents at this location
    const visibleAgents = await getVisibleAgents(player.id);
    const unknownAgents = visibleAgents.filter(va => !va.is_known && va.id === null);

    // For unknown agents, we need to find actual agent IDs to create connections
    // Get agents by type in city and cross-reference
    let approached = false;
    for (const visible of unknownAgents) {
      if (approached) break; // max 1 per tick cycle

      const profile = HANGOUT_PROFILES[visible.agent_type as AgentTypeEnum];
      if (!profile || profile.hidden || profile.approach_chance <= 0) continue;

      // Find a matching agent in city for this type
      const cityAgents = await Q.getAgentsByArchetypeInCity(visible.agent_type, player.city);
      const available = cityAgents.filter(a =>
        a.status === 'active' &&
        !connectedAgentIds.has(a.id) &&
        !approachCooldowns.has(`${a.id}_${player.id}`)
      );
      if (available.length === 0) continue;

      const agent = available[Math.floor(Math.random() * available.length)];

      // Calculate approach chance with modifiers
      let chance = profile.approach_chance;

      // Girlfriend agents use attraction-based approach instead of flat chance
      if (visible.agent_type === 'girlfriend') {
        try {
          const { calculatePlayerAttractiveness } = await import('../engine/girlfriend-tiers.js');
          const { calculatePlayerRing } = await import('../engine/ring.js');
          const ringInfo = await calculatePlayerRing(player.id);
          const assets = await (await import('../db/queries.js')).getPlayerAssets(player.id);
          const crewList = await (await import('../db/queries.js')).getCrew(player.id);
          const visibleValue = assets
            .filter((a: any) => a.ownership_status === 'owned')
            .reduce((sum: number, a: any) => sum + (a.current_value ?? a.purchase_price ?? 0), 0);
          const attractiveness = calculatePlayerAttractiveness({
            player, ring: ringInfo.ring, visibleAssetValue: visibleValue, crewCount: crewList.length,
          });
          // attractiveness 50 = 10%, 125 = 25% cap
          chance = Math.min(0.25, attractiveness / 500);
        } catch {
          // Fallback to base chance if attractiveness calc fails
        }
      }

      // Under-connected boost
      if (connectionCount <= 2) chance *= 3.0;
      else if (connectionCount <= 5) chance *= 2.0;

      // Venue social boost
      if (locType === 'venue') {
        chance *= 1.5;
      }

      // Night bonus for night-preference agents (city-aware)
      const hour = getHour(player.city);
      const isNight = hour >= 18 || hour < 6;
      if (profile.time_preference === 'night' && isNight) chance *= 1.3;

      // Roll dice
      if (Math.random() > chance) continue;

      // Success! Create connection — but only if they don't already know each other
      const connectionType = AGENT_TYPE_TO_CONNECTION[visible.agent_type as AgentTypeEnum] ?? 'civilian';
      const existing = await CQ.getConnectionBetween(player.id, agent.id);
      if (existing) continue; // already connected — skip duplicate

      const thresholds = TRUST_THRESHOLDS[connectionType];

      const connId = await CQ.createUnifiedConnection({
        entity_a_id: player.id,
        entity_a_type: 'player',
        entity_b_id: agent.id,
        entity_b_type: 'agent',
        connection_type: connectionType,
        city: player.city,
        trust_score: thresholds?.initial ?? 0,
        formation_type: 'proximity',
      });

      // Bridge to drug_connection if supplier type
      if (['supplier', 'chemical_supplier'].includes(connectionType)) {
        try {
          const { bridgeConnectionToDrugConnection } = await import('../engine/connection-bridge.js');
          await bridgeConnectionToDrugConnection(player.id, agent.id, player.city);
        } catch { /* bridge is non-critical */ }
      }

      // Send intro SMS — girlfriends get archetype-flavored intros
      let introMessage = getApproachMessage(
        visible.agent_type as AgentTypeEnum,
        locType,
      );
      if (visible.agent_type === 'girlfriend') {
        try {
          const agentState = agent.agent_state ? JSON.parse(agent.agent_state) : {};
          const archetype = agentState.archetype ?? agentState.girlfriend_archetype;
          if (archetype) {
            const GF_INTRO: Record<string, string> = {
              party_girl: "Hey cutie, I've seen you around. You seem like fun. Buy me a drink sometime?",
              cops_daughter: "You should be more careful. I hear things. Maybe we should talk.",
              scene_girl: "I like your vibe. You into the scene? I know all the good spots.",
              survivor: "You got that look. Like you've been through some shit. Me too. We should talk.",
              waitress: "I see you in here a lot. I'm off at 11 if you want to grab a drink.",
              bartender: "First one's on me. You look like you've got a story.",
              stripper: "Don't get the wrong idea — I'm choosy. But you caught my eye.",
              club_promoter: "I can get you into places you didn't know existed. What's your name?",
            };
            introMessage = GF_INTRO[archetype] ?? introMessage;
          }
        } catch { /* fallback to generic */ }
      }
      try {
        await Q.sendMessage(agent.id, 'agent', player.id, 'player', introMessage);
      } catch { /* SMS is best-effort */ }

      // Seed fondness on girlfriend cold approach
      if (visible.agent_type === 'girlfriend') {
        try {
          const { addFondness } = await import('../engine/girlfriend-fondness.js');
          await addFondness(agent.id, player.id, 3); // stronger than proximity, she chose to approach
        } catch { /* fondness is non-critical */ }
      }

      // Create connection memory
      await CQ.createConnectionMemory({
        connection_id: connId,
        event_type: 'first_contact',
        content: `${agent.name} approached you at ${locType === 'venue' ? 'a venue' : locType === 'spot' ? 'a spot' : 'the street'} in ${player.city}`,
        importance: 5,
        city: player.city,
      });

      // Dispatch event
      await Q.dispatchEvent('connection.formed', {
        player_id: player.id,
        agent_id: agent.id,
        connection_type: connectionType,
        formation_type: 'cold_approach',
        city: player.city,
      }, {
        trigger: 'reactive',
        priority: 'background',
        energy: 0.3,
        targetPlayerId: player.id,
      });

      // Update throttling state
      approachCooldowns.set(`${agent.id}_${player.id}`, approachTickCounter + AGENT_COOLDOWN_TICKS);
      dailyApproachCount.set(player.id, dailyCount + 1);
      approached = true;
      totalApproaches++;
      simLogger.tickCounters.coldApproaches++;

      // Log
      try {
        const fs = await import('fs');
        fs.appendFileSync('./sim-output/agent-debug.log',
          `[agent-approach] ${visible.agent_type} "${agent.name}" cold-approached player "${player.street_name ?? player.username}" at ${locType} in ${player.city}\n`);
      } catch { /* logging is best-effort */ }
    }
  }

  if (totalApproaches > 0) {
    console.log(`[agent-approach] ${totalApproaches} cold approaches this tick`);
  }
}

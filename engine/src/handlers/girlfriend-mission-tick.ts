/**
 * Girlfriend Mission Tick — processes active girlfriend AI decisions,
 * builds fondness from existing connections, and auto-promotes to relationships.
 *
 * Runs every 11 ticks via lifecycle-tick.
 */

import * as Q from '../db/queries.js';
import * as CQ from '../db/connection-queries.js';
import { processAllGirlfriendDecisions } from '../sim/girlfriend-ai.js';
import { addFondness, getFondness, getFondnessLevel } from '../engine/girlfriend-fondness.js';
import { GIRLFRIEND_FONDNESS, GIRLFRIEND_RELATIONSHIP } from '../config/girlfriend.js';
import * as fs from 'fs';

function gfLog(msg: string): void {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try { fs.appendFileSync('./sim-output/agent-debug.log', line); } catch {}
  console.log(msg);
}

// Track which players we've already auto-promoted this tick to avoid same-tick duplicates
// Reset every call — one promotion per player per slow tick is fine
let autoPromotedThisTick = new Set<string>();

/**
 * Process all girlfriend missions and decisions.
 * Then build fondness from existing girlfriend connections.
 * Then auto-promote high-fondness connections to relationships.
 */
export async function processGirlfriendMissions(tickNumber: number): Promise<void> {
  // Process all active girlfriend relationship decisions
  await processAllGirlfriendDecisions(tickNumber);

  // Process per-relationship tick (base loyalty decay, jealousy drift, snitch risk, maintenance)
  try {
    const { processGirlfriendTick } = await import('../engine/girlfriend.js');
    const tickPlayers = await Q.getAlivePlayers();
    for (const p of tickPlayers) {
      await processGirlfriendTick(p.id);
    }
  } catch (err: any) {
    gfLog(`[girlfriend-ERR] tick processing: ${err.message}`);
  }

  // checkGirlfriendUpgrade disabled — promoteGirlfriendToPlayer has a bug where
  // missing/stale previous_loyalty creates duplicate player rows that burn LLM calls.
  // The GF-AI system works fully on the agent row without player promotion.
  // Re-enable when the upgrade guard is properly fixed and tested.

  // Reset per-tick tracking
  autoPromotedThisTick = new Set<string>();

  // ── Build fondness from existing girlfriend connections ──
  // Runs every call (every 11 ticks) but gains are small per tick
  let fondnessGains = 0;
  let autoPromotions = 0;

  try {
    const players = await Q.getAlivePlayers();

    for (const player of players) {
      if (!player.is_alive || !player.city) continue;

      // Get this player's girlfriend-type connections
      const gfConnections = await CQ.getConnectionsByEntity(player.id, 'player', {
        connection_type: 'girlfriend',
        status: 'active',
      });

      // One-time debug: log players with/without gf connections
      if (player.street_name === 'Fuego' || player.street_name === 'Brooklyn Bolt') {
        gfLog(`[girlfriend-dbg] ${player.street_name} id=${player.id} gfConns=${gfConnections.length} role=${(player as any).player_role}`);
      }
      if (gfConnections.length === 0) continue;

      // Already has max girlfriends? Skip entirely
      let currentGfs: any[] = [];
      try { currentGfs = await Q.getPlayerGirlfriends(player.id); } catch {}
      let currentGfCount = currentGfs.length;
      if (currentGfCount >= GIRLFRIEND_RELATIONSHIP.max_concurrent) {
        if (gfConnections.length >= 3) gfLog(`[girlfriend-dbg] SKIP ${player.street_name}: maxGF (count=${currentGfCount}, max=${GIRLFRIEND_RELATIONSHIP.max_concurrent})`);
        continue;
      }

      for (const conn of gfConnections) {
        // Figure out which side is the agent
        const agentId = conn.entity_a_id === player.id ? conn.entity_b_id : conn.entity_a_id;

        // Verify agent is still available
        const agent = await Q.getAgent(agentId);
        if (!agent || agent.status !== 'active' || agent.agent_type !== 'girlfriend') continue;

        // Check if already in a relationship with this agent
        const existingRel = currentGfs.find((gf: any) => gf.agent_id === agentId);
        if (existingRel) continue;

        // Check if agent is already someone else's girlfriend
        const agentState = agent.agent_state ? JSON.parse(agent.agent_state) : {};
        if (agentState.available === false && agent.primary_player_id !== player.id) continue;

        // ── Fondness from connection trust ──
        // Higher trust = faster fondness growth
        const trustBonus = conn.trust_score >= 25 ? 1.5 : conn.trust_score >= 15 ? 1.0 : 0.5;

        // Proximity check — same city is base, same location is bonus
        const playerLoc = (player as any).current_location_type ?? 'street';
        const isPublic = !['home', 'stash_house', 'offline', 'traveling'].includes(playerLoc);
        const proximityMult = isPublic ? 1.0 : 0.3;

        // Small fondness gain per tick (0.5 base * trust * proximity)
        // At base: 0.5 * 1.0 * 1.0 = 0.5 per call (every 11 ticks)
        // Over 100 calls (~1100 ticks, ~9 hours): fondness reaches ~50
        const gain = GIRLFRIEND_FONDNESS.gains.proximity * trustBonus * proximityMult;
        if (gain > 0) {
          await addFondness(agentId, player.id, gain);
          fondnessGains++;
        }

        // ── Trust grows with fondness (interaction = trust) ──
        // Small trust bump per tick — fondness proves mutual interest
        if (conn.trust_score < 30 && isPublic) {
          try {
            await CQ.updateConnection(conn.id, { trust_score: Math.min(30, conn.trust_score + 0.3) });
          } catch { /* trust update non-critical */ }
        }

        // ── Auto-promote to relationship ──
        // When fondness reaches "interested" (40) and trust >= 20
        const fondness = await getFondness(agentId, player.id);
        const level = getFondnessLevel(fondness);

        // Check breakup cooldown — can't re-date within 72 hours of a breakup
        let onCooldown = false;
        if ((player as any).last_breakup_at) {
          const cooldownMs = GIRLFRIEND_RELATIONSHIP.breakup_cooldown_hours * 3600_000;
          const elapsed = Date.now() - new Date((player as any).last_breakup_at).getTime();
          if (elapsed < cooldownMs) onCooldown = true;
        }

        // Check if this specific agent has an active grudge against this player
        let hasGrudge = false;
        try {
          const { query: rawQ } = await import('../db/mysql.js');
          const grudgeRows = await rawQ<any>(
            `SELECT id FROM player_girlfriends WHERE player_id = ? AND agent_id = ? AND status = 'grudge' AND grudge_expires_at > datetime('now') LIMIT 1`,
            [player.id, agentId]
          );
          if (grudgeRows.length > 0) hasGrudge = true;
        } catch {}

        if (
          (level === 'interested' || level === 'eager' || level === 'devoted') &&
          conn.trust_score >= 20 &&
          currentGfCount < GIRLFRIEND_RELATIONSHIP.max_concurrent &&
          !onCooldown &&
          !hasGrudge &&
          !autoPromotedThisTick.has(`${player.id}_${agentId}`) &&
          player.street_reputation >= GIRLFRIEND_RELATIONSHIP.min_rep_to_pursue
        ) {
          autoPromotedThisTick.add(`${player.id}_${agentId}`);

          // She initiates — send SMS
          const archetype = agentState.girlfriend_archetype ?? agentState.archetype ?? 'survivor';
          const introLines: Record<string, string> = {
            party_girl: "I can't stop thinking about you. Are we doing this or what? 💋",
            scene_girl: "You're different from the other guys. I like that. Let's make it official.",
            survivor: "I trust you. That's not easy for me. I want to be with you.",
            waitress: "I saved you a seat at the bar. It's always yours. I'm yours too, if you want.",
            bartender: "Free drinks for life. And me. If you're interested.",
            stripper: "I don't usually do this, but... I want to be your girl. For real.",
            socialite: "Everyone already thinks we're together. Let's make it real, darling.",
            club_promoter: "You're VIP in my life now. No guest list needed.",
            biz_daughter: "My father would hate this. That makes me want it more.",
            overseas: "In my country, when a woman chooses a man, it means something. I choose you.",
            model: "I've turned down a lot of guys. You're the one I can't say no to.",
            boutique_owner: "I've been saving something special for you. Come see me.",
            heiress: "Money can't buy what we have. And I would know.",
            cops_daughter: "Dating you is dangerous for both of us. I don't care.",
            chiefs_daughter: "If my father finds out about us, it's war. I'm ready for that.",
            cartel_daughter: "Mi corazón, my family would kill us both. But I want you.",
            narco_princess: "Papi would never approve. That's why I'm not asking him.",
            kingpin_daughter: "Daddy's little girl just made her own choice. It's you.",
            chemist_daughter: "The chemistry between us is... scientifically significant.",
            vet_daughter: "You're not like the strays I take care of. You're a keeper.",
            doctor_daughter: "My diagnosis? We're good together. No second opinion needed.",
            lawyer_daughter: "I'm making a case for us. The evidence is overwhelming.",
          };
          const smsText = introLines[archetype] ?? introLines.survivor;

          try {
            await Q.sendMessage(agentId, 'agent', player.id, 'player', smsText);
          } catch {}

          // Create the relationship (lightweight — no courting gift for organic connections)
          try {
            const loyaltyBase = agentState.loyalty_base ?? 50;
            await Q.createPlayerGirlfriend({
              player_id: player.id,
              agent_id: agentId,
              relationship_type: 'girlfriend',
              loyalty: loyaltyBase,
              status: 'active',
            });

            // Mark agent as unavailable + seed previous_loyalty for upgrade tracking
            agentState.available = false;
            agentState.previous_loyalty = loyaltyBase;
            await Q.updateAgent(agentId, {
              primary_player_id: player.id,
              agent_state: JSON.stringify(agentState),
            } as any);

            autoPromotions++;
            currentGfCount++;
            gfLog(`[girlfriend] ${agent.name} started dating ${player.street_name ?? player.id} (fondness:${Math.round(fondness)}, trust:${conn.trust_score})`);
          } catch (err: any) {
            // Relationship creation failed — maybe max concurrent hit
            gfLog(`[girlfriend-WARN] auto-promote failed: ${err.message}`);
          }
        }
      }
    }
  } catch (err: any) {
    gfLog(`[girlfriend-ERR] fondness tick error: ${err.message}`);
  }

  gfLog(`[girlfriend] tick done: ${fondnessGains} fondness, ${autoPromotions} promotions`);
}

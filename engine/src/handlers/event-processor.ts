/**
 * Event Processing Pipeline — consumes pending events from event_queue,
 * routes to appropriate handlers, marks complete.
 *
 * This is the bridge between "dispatch" and "cascade". Without this,
 * events pile up as 'pending' forever and cascades never trigger.
 *
 * Processing modes:
 * - High-energy events (>= 0.30): Full processing with side effects
 * - Low-energy events (< 0.30): Rule-based only, no LLM (per CASCADE config)
 *
 * Runs every tick via the handler orchestrator.
 */

import * as Q from '../db/queries.js';
import { CASCADE, FACTION, PITFALLS, CREW, HEAT, COPS } from '../config/game.js';
import type { EventQueue } from '../db/models.js';
import { generateAgentResponse } from './message-responder.js';
import { pushToPlayer } from '../stubs/ws-stubs.js';
import { recordEventMemories } from './memory-bridge.js';
import { eventToInfo } from './info-bridge.js';

// ── Event Handler Registry ────────────────────────────────

type EventHandler = (event: EventQueue, payload: Record<string, any>) => Promise<Record<string, any> | null>;

const handlers: Record<string, EventHandler> = {};

function registerHandler(eventType: string, handler: EventHandler): void {
  handlers[eventType] = handler;
}

// ── Built-in Event Handlers ───────────────────────────────

// Cascade events — apply game effects
registerHandler('cascade.crew_panic', async (_event, payload) => {
  // Boss arrested → crew loyalty drops
  const playerId = payload.player_id;
  if (!playerId) return null;
  const crew = await Q.getCrew(playerId);
  for (const cm of crew) {
    const drop = 10 + Math.random() * 15;
    await Q.updateCrewMember(cm.id, { loyalty: Math.max(0, cm.loyalty - drop) });
  }
  return { crew_affected: crew.length };
});

registerHandler('cascade.connection_cooling', async (_event, payload) => {
  // Arrest or release → connections get nervous, reliability drops
  const playerId = payload.player_id;
  if (!playerId) return null;
  const conns = await Q.getConnections(playerId);
  for (const c of conns) {
    const drop = 5 + Math.random() * 10;
    await Q.updateConnection(c.id, { reliability_score: Math.max(0, c.reliability_score - drop) });
  }
  return { connections_affected: conns.length };
});

registerHandler('cascade.girlfriend_reaction', async (_event, payload) => {
  // Partner arrested or made big move → girlfriend reacts
  const playerId = payload.player_id;
  if (!playerId) return null;
  const player = await Q.getPlayer(playerId);
  if (!player) return null;
  // Dispatch a worry event for the girlfriend agent
  const girlfriends = await Q.getAgentsByPlayer(playerId);
  const gf = girlfriends.find(a => a.agent_type === 'girlfriend');
  if (gf) {
    await Q.dispatchEvent('girlfriend.tick', {
      player_id: playerId,
      trigger: 'cascade',
      worry_level: player.heat > 40 ? 'high' : 'medium',
    }, { targetAgentId: gf.id, energy: 0.3 });
  }
  return { girlfriend_notified: !!gf };
});

registerHandler('cascade.territory_vacuum', async (_event, payload) => {
  // Major player killed → territory up for grabs
  const city = payload.city;
  if (!city) return null;
  // Find crime bosses in city and boost their ambition
  const rivals = await Q.getAgentsByArchetypeInCity('crime_boss', city);
  let expanded = 0;
  for (const rival of rivals.slice(0, 3)) {
    const state = rival.agent_state ? JSON.parse(rival.agent_state) : {};
    state.territory_ambition = (state.territory_ambition ?? 50) + 20;
    await Q.updateAgentState(rival.id, { territory_ambition: state.territory_ambition });
    expanded++;
  }
  return { rivals_emboldened: expanded };
});

registerHandler('cascade.heat_spike', async (_event, payload) => {
  const playerId = payload.orderer_id ?? payload.player_id;
  if (!playerId) return null;
  await Q.adjustHeat(playerId, 5 + Math.random() * 10);
  return { heat_added: true };
});

registerHandler('cascade.cop_interest', async (_event, payload) => {
  const city = payload.city;
  const playerId = payload.player_id ?? payload.target_player_id;
  if (!city || !playerId) return null;
  const cops = await Q.getAgentsByArchetypeInCity('cop', city);
  if (cops.length > 0) {
    const cop = cops[Math.floor(Math.random() * cops.length)];
    const state = cop.agent_state ? JSON.parse(cop.agent_state) : {};
    state.case_strength = (state.case_strength ?? 0) + 1 + Math.random() * 3;
    state.active_case_target = state.active_case_target ?? playerId;
    await Q.updateAgent(cop.id, { agent_state: JSON.stringify(state) });
  }
  return { cops_alerted: cops.length };
});

// cop.interest — dispatched by robbery-tick when a robbery draws cop attention.
// Lightweight bridge: nudge a local cop's case_strength slightly.
// Kept gentle — heat balance is delicate and tuning is ongoing.
registerHandler('cop.interest', async (_event, payload) => {
  const city = payload.city;
  const playerId = payload.player_id ?? payload.target_player_id;
  if (!city || !playerId) return null;
  const cops = await Q.getAgentsByArchetypeInCity('cop', city);
  if (cops.length === 0) return { cops_alerted: 0 };
  // Pick one random cop — not all cops notice every robbery
  const cop = cops[Math.floor(Math.random() * cops.length)];
  const state = cop.agent_state ? JSON.parse(cop.agent_state) : {};
  // Small nudge (0.5-1.5) — cascade.cop_interest gives 1-4 for comparison
  state.case_strength = (state.case_strength ?? 0) + 0.5 + Math.random();
  state.active_case_target = state.active_case_target ?? playerId;
  await Q.updateAgent(cop.id, { agent_state: JSON.stringify(state) });
  return { cops_alerted: 1, strength_added: true };
});

// cop_interest.launder — dispatched by manual launder route when heat triggers.
// Slightly stronger than robbery since laundering is a deliberate crime.
registerHandler('cop_interest.launder', async (_event, payload) => {
  const city = payload.city;
  const playerId = payload.player_id;
  if (!city || !playerId) return null;
  const cops = await Q.getAgentsByArchetypeInCity('cop', city);
  if (cops.length === 0) return { cops_alerted: 0 };
  const cop = cops[Math.floor(Math.random() * cops.length)];
  const state = cop.agent_state ? JSON.parse(cop.agent_state) : {};
  // Slightly stronger nudge (1-2.5) — laundering is more suspicious than a robbery report
  state.case_strength = (state.case_strength ?? 0) + 1 + Math.random() * 1.5;
  state.active_case_target = state.active_case_target ?? playerId;
  await Q.updateAgent(cop.id, { agent_state: JSON.stringify(state) });
  return { cops_alerted: 1, strength_added: true };
});

registerHandler('cascade.intel_leak', async (_event, payload) => {
  // Crew/snitch leaked info → cop case gets a big boost
  const playerId = payload.player_id ?? payload.target_player_id;
  const city = payload.city;
  if (!playerId || !city) return null;
  const cops = await Q.getAgentsByArchetypeInCity('cop', city);
  for (const cop of cops.slice(0, 2)) {
    const state = cop.agent_state ? JSON.parse(cop.agent_state) : {};
    state.active_case_target = playerId;
    state.case_strength = Math.min(100, (state.case_strength ?? 0) + 3 + Math.random() * 5);
    await Q.updateAgent(cop.id, { agent_state: JSON.stringify(state) });
  }
  return { intel_delivered: true };
});

registerHandler('cascade.crew_morale_drop', async (_event, payload) => {
  const playerId = payload.player_id;
  if (!playerId) return null;
  const crew = await Q.getCrew(playerId);
  for (const cm of crew) {
    const drop = 3 + Math.random() * 7;
    await Q.updateCrewMember(cm.id, { loyalty: Math.max(0, cm.loyalty - drop) });
  }
  return { morale_hit: crew.length };
});

registerHandler('cascade.reputation_hit', async (_event, payload) => {
  const playerId = payload.player_id;
  const city = payload.city;
  if (!playerId) return null;
  const player = await Q.getPlayer(playerId);
  if (!player) return null;
  const repDrop = 2 + Math.random() * 5;
  await Q.updatePlayer(playerId, {
    street_reputation: Math.max(0, player.street_reputation - repDrop),
  });
  if (city) {
    await Q.upsertFactionStanding(playerId, city, -3);
  }
  return { rep_lost: repDrop };
});

registerHandler('cascade.retaliation', async (_event, payload) => {
  // Failed hit → target retaliates
  const targetId = payload.target_id;
  const ordererId = payload.orderer_id;
  if (!targetId || !ordererId) return null;
  // Retaliation = heat spike on orderer + event for potential counter-hit
  await Q.adjustHeat(ordererId, 10);
  await Q.dispatchEvent('hit.ordered', {
    orderer_id: targetId,
    target_id: ordererId,
    reason: 'retaliation',
    city: payload.city,
  }, { priority: 'high', energy: 0.7 });
  return { retaliation_triggered: true };
});

registerHandler('cascade.patron_exposed', async (_event, payload) => {
  const ordererId = payload.orderer_id;
  if (!ordererId) return null;
  await Q.adjustHeat(ordererId, 15);
  const player = await Q.getPlayer(ordererId);
  if (player?.city) {
    await Q.upsertFactionStanding(ordererId, player.city, -10);
  }
  return { patron_exposed: true };
});

registerHandler('cascade.rival_jealousy', async (_event, payload) => {
  // Rival notices player's flashy purchase
  const city = payload.city;
  if (!city) return null;
  const rivals = await Q.getAgentsByArchetypeInCity('crime_boss', city);
  for (const rival of rivals.slice(0, 2)) {
    const state = rival.agent_state ? JSON.parse(rival.agent_state) : {};
    state.hostility = Math.min(100, (state.hostility ?? 30) + 10);
    await Q.updateAgentState(rival.id, { hostility: state.hostility });
  }
  return { rivals_jealous: rivals.length };
});

// ─── Phone message response ───────────────────────────
registerHandler('agent.action.message', async (_event, payload) => {
  const agentId = payload.agent_id;
  const playerId = payload.player_id;
  if (!agentId || !playerId) return { processed: true, no_response: true };

  const response = await generateAgentResponse(agentId, playerId, payload.content ?? '');
  return { processed: true, responded: !!response };
});

// City events — mark as processed, effects are applied via getCityEventModifiers()
registerHandler('city.event.started', async (_event, payload) => {
  return { processed: true, city: payload.city, event_type: payload.event_type };
});

// Non-cascade events — mark as processed
registerHandler('transaction.routine', async (_event, _payload) => {
  return { processed: true }; // Routine transactions just get marked complete
});

registerHandler('travel.departure', async (_event, _payload) => {
  return { processed: true };
});

registerHandler('travel.arrival', async (_event, _payload) => {
  return { processed: true };
});

registerHandler('prison.bail_posted', async (_event, _payload) => {
  return { processed: true };
});

registerHandler('prison.release', async (_event, _payload) => {
  return { processed: true };
});

registerHandler('arrest', async (_event, payload) => {
  // Traumatic trait drift on arrest — agents involved shift personality
  try {
    const { traumaticDrift } = await import('../engine/trait-drift.js');
    if (payload.cop_id) {
      await traumaticDrift(payload.cop_id, 'made_arrest', 'toward_extreme');
    }
    // If the arrested player has NPC connections, their agents may shift too
    if (payload.player_id) {
      const crew = await Q.getCrew(payload.player_id);
      for (const cm of crew.slice(0, 3)) {
        if (cm.agent_id) {
          await traumaticDrift(cm.agent_id, 'boss_arrested', 'toward_extreme');
        }
      }
    }
  } catch { /* trait drift is non-critical */ }
  // Player trait drift on arrest — cop encounters shift personality
  try {
    if (payload.player_id) {
      const { applyPlayerTraitDrift } = await import('../engine/trait-drift.js');
      const { query: pq } = await import('../db/mysql.js');
      const rows = await pq<any>('SELECT ai_state FROM players WHERE id = ?', [payload.player_id]);
      if (rows.length > 0) {
        const aiState = rows[0].ai_state ? JSON.parse(rows[0].ai_state) : {};
        const traits = aiState?.persona?.traits ?? aiState?.traits;
        if (traits) await applyPlayerTraitDrift(payload.player_id, traits, 'cop_encounter', 0.5);
      }
    }
  } catch { /* non-critical */ }
  return { processed: true };
});

registerHandler('crew.flip', async (_event, payload) => {
  // Traumatic trait drift on betrayal — the betrayer shifts personality
  try {
    const { traumaticDrift } = await import('../engine/trait-drift.js');
    if (payload.agent_id) {
      await traumaticDrift(payload.agent_id, 'betrayed_boss', 'toward_extreme');
    }
  } catch { /* non-critical */ }
  return { processed: true };
});

// Robbery events — traumatic drift for nearby agents who witnessed
registerHandler('robbery.street', async (_event, payload) => {
  try {
    const { traumaticDrift } = await import('../engine/trait-drift.js');
    // If a rival dealer committed the robbery, drift their personality
    if (payload.perpetrator_id) {
      await traumaticDrift(payload.perpetrator_id, 'committed_robbery', 'toward_extreme');
    }
  } catch { /* non-critical */ }
  // Player trait drift on robbery — dangerous encounters shift personality
  try {
    const victimId = payload.player_id ?? payload.victim_id;
    if (victimId) {
      const { applyPlayerTraitDrift } = await import('../engine/trait-drift.js');
      const { query: pq } = await import('../db/mysql.js');
      const rows = await pq<any>('SELECT ai_state FROM players WHERE id = ?', [victimId]);
      if (rows.length > 0) {
        const aiState = rows[0].ai_state ? JSON.parse(rows[0].ai_state) : {};
        const traits = aiState?.persona?.traits ?? aiState?.traits;
        if (traits) await applyPlayerTraitDrift(victimId, traits, 'dangerous_encounter', 0.5);
      }
    }
  } catch { /* non-critical */ }
  return { processed: true };
});

// ─── Production Events ──────────────────────────────────

registerHandler('production.started', async (_event, _payload) => {
  return { processed: true };
});

registerHandler('production.completed', async (_event, payload) => {
  // Notify player of completion
  const playerId = payload.player_id;
  if (playerId) {
    pushToPlayer(playerId, {
      type: 'notification',
      data: {
        title: 'Production Complete',
        message: `Your ${payload.drug_type} batch is done. ${payload.quantity_produced} units at ${payload.purity?.toFixed(1) ?? '?'}% purity.`,
      },
    });
  }
  return { processed: true };
});

registerHandler('production.failed', async (_event, payload) => {
  const playerId = payload.player_id;
  if (playerId) {
    pushToPlayer(playerId, {
      type: 'notification',
      data: {
        title: 'Production Failed',
        message: `Your ${payload.drug_type} batch had problems. Only ${payload.quantity_produced} units salvaged.`,
      },
    });
  }
  return { processed: true };
});

registerHandler('production.raided', async (_event, payload) => {
  const playerId = payload.player_id;
  if (playerId) {
    await Q.adjustHeat(playerId, 10);
    pushToPlayer(playerId, {
      type: 'notification',
      data: {
        title: 'RAIDED',
        message: `Cops found your ${payload.drug_type} lab! ${payload.quantity_lost} units seized.`,
      },
    });
  }
  return { processed: true, raided: true };
});

registerHandler('supply.disrupted', async (_event, payload) => {
  return { processed: true, disrupted: payload.supplier_type };
});

registerHandler('supply.restored', async (_event, payload) => {
  return { processed: true, restored: payload.supplier_type };
});

// ─── Drug Comedown ──────────────────────────────────

registerHandler('drug.comedown', async (_event, payload) => {
  const playerId = payload.player_id;
  if (!playerId) return { processed: true };
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return { processed: true };
  // Comedown: small addiction bump (+2) — consequence of using
  const addictionBump = Math.min(100, (player.addiction_level ?? 0) + 2);
  await Q.updatePlayer(playerId, { addiction_level: addictionBump });
  // SMS from companion if they have one
  try {
    const companion = (await Q.getAgentsByPlayer(playerId)).find(a => a.agent_type === 'companion');
    if (companion) {
      await Q.sendMessage(companion.id, 'agent', playerId, 'player', 'You look rough, boss. Take it easy.');
    }
  } catch (err: any) { console.warn('[event-processor] comedown companion SMS failed:', err.message); }
  return { processed: true, addiction: addictionBump };
});

// ── Crime Network Event Handlers ─────────────────────────

registerHandler('org.boss_killed', async (_event, payload) => {
  const { org_id, dead_agent_id, successor_id, city, killer_org_id } = payload;
  if (!org_id || !city) return { processed: true };

  // City-wide intel about the power vacuum
  try {
    const players = await Q.getAlivePlayers();
    const cityPlayers = players.filter(p => p.city === city && p.status === 'active');
    for (const p of cityPlayers) {
      await Q.createIntel({
        player_id: p.id,
        intel_category: 'event_intel',
        intel_type: 'org_boss_killed',
        city,
        title: 'Power Vacuum',
        detail: 'Word on the street: a major player got taken out. Supply is gonna be disrupted for a while.',
        data: JSON.stringify({ org_id }),
        source_ring: 'city',
        accuracy: 85,
        modifier_value: null,
        expires_at: new Date(Date.now() + 10080 * 60 * 1000),
      });
    }
  } catch {}

  // Connected players lose trust
  try {
    const { query: rawQuery } = await import('../db/mysql.js');
    await rawQuery(
      `UPDATE drug_connections dc
       JOIN agents a ON a.id = dc.agent_id
       SET dc.reliability_score = MAX(10, dc.reliability_score - 10)
       WHERE a.org_id = ? AND dc.status = 'active'`,
      [org_id]
    );
  } catch {}

  return { processed: true, org_id, event: 'boss_killed' };
});

registerHandler('org.promotion', async (_event, payload) => {
  // Promotion is informational — log it
  return { processed: true, ...payload };
});

registerHandler('org.territory_war', async (_event, payload) => {
  const { org_id, rival_org_id, city } = payload;
  if (!city) return { processed: true };

  // Territory war creates intel for all players in city
  try {
    const players = await Q.getAlivePlayers();
    const cityPlayers = players.filter(p => p.city === city && p.status === 'active');
    for (const p of cityPlayers) {
      await Q.createIntel({
        player_id: p.id,
        intel_category: 'event_intel',
        intel_type: 'org_territory_war',
        city,
        title: 'Crew Conflict',
        detail: 'Two crews are going at it. Prices are wild right now — could be an opportunity if you move fast.',
        data: JSON.stringify({ org_id, rival_org_id }),
        source_ring: 'city',
        accuracy: 70,
        modifier_value: null,
        expires_at: new Date(Date.now() + 4320 * 60 * 1000),
      });
    }
  } catch {}

  return { processed: true };
});

// ── Main Processing Loop ──────────────────────────────────

/**
 * Process pending events from the queue.
 * Returns number of events processed.
 */
export async function processEventQueue(limit: number = 50): Promise<number> {
  const events = await Q.pollEvents(limit);
  let processed = 0;
  let unhandled = 0;
  let cascadeCount = 0;
  const typeCounts: Record<string, number> = {};

  for (const event of events) {
    try {
      const payload = event.payload ? JSON.parse(event.payload) : {};
      const handler = handlers[event.event_type];

      let outcome: Record<string, any> | null = null;

      // Track event type counts
      typeCounts[event.event_type] = (typeCounts[event.event_type] ?? 0) + 1;
      if (event.event_type.startsWith('cascade.')) cascadeCount++;

      if (handler) {
        // Known handler — run it
        outcome = await handler(event, payload);
      } else {
        // No handler — still mark as complete so cascades can process it
        outcome = { auto_completed: true, no_handler: true };
        unhandled++;
      }

      // Mark event as complete
      await Q.completeEvent(event.id, outcome ?? { processed: true });
      processed++;

      // Record event in AI memory system (non-blocking)
      recordEventMemories(event.event_type, payload).catch(() => {});

      // Generate info objects for the propagation network (non-blocking)
      eventToInfo(event.event_type, payload).catch(() => {});

      // Push to player via WebSocket if they're the target
      const targetPlayerId = event.target_player_id ?? payload.player_id;
      if (targetPlayerId) {
        pushToPlayer(targetPlayerId, {
          type: event.event_type,
          data: { ...payload, outcome },
        });
      }
    } catch (err: any) {
      console.error(`Event processing error [${event.event_type}]:`, err.message);
      await Q.failEvent(event.id, err.message);
    }
  }

  if (processed > 0) {
    const topTypes = Object.entries(typeCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([t, c]) => `${t}:${c}`)
      .join(', ');
    console.log(`[events] processed: ${processed}, cascades: ${cascadeCount}, unhandled: ${unhandled} | top: ${topTypes}`);
  }

  return processed;
}

/**
 * Get count of registered event handlers (for testing).
 */
export function getRegisteredHandlerCount(): number {
  return Object.keys(handlers).length;
}

/**
 * Check if a handler exists for an event type.
 */
export function hasHandler(eventType: string): boolean {
  return eventType in handlers;
}

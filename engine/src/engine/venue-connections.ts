/**
 * Venue Connection Discovery Engine
 *
 * When players deal at venue spots, they can discover connections
 * through the venue's hierarchy chain:
 *   bouncer → bartender → promoter → manager → owner → org boss
 *
 * Each level requires trust with the previous level.
 * Connection discovery happens organically through dealing, time, and introductions.
 */

import * as Q from '../db/queries.js';
import * as CQ from '../db/connection-queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { getAgentState, type VenueAgentState, type OrgAgentState } from '../db/agent-state.js';
import type { ConnectionType } from '../db/models.js';
import { MARATHON_VENUES } from '../config/venues.js';
import { getDayOfWeek } from '../sim/sim-clock.js';

// ════════════════════════════════════════════════════════════
// HIERARCHY CHAIN — discovery order by connection_tier_value
// ════════════════════════════════════════════════════════════

/** Minimum trust with current tier to get introduced to next tier */
const TIER_TRUST_THRESHOLDS: Record<number, number> = {
  1: 15,   // bouncer → bartender: need 15 trust with bouncer
  2: 25,   // bartender → promoter: need 25 trust
  3: 40,   // promoter → manager: need 40 trust
  4: 60,   // manager → owner: need 60 trust
  5: 80,   // owner → org boss: need 80 trust (very hard)
};

/** Initial trust when meeting through introduction */
const INTRO_TRUST_BONUS = 10;

/** Base chance per sale of discovering a venue connection */
const BASE_DISCOVERY_CHANCE = 0.03; // 3% per sale (was 10% — full network in <1hr)

/** Chance bonus per rep point above venue rep_gate */
const REP_BONUS_PER_POINT = 0.002; // was 0.005

/** Max discovery chance */
const MAX_DISCOVERY_CHANCE = 0.12; // was 0.30 — networking takes weeks, not hours

// ════════════════════════════════════════════════════════════
// VENUE CONNECTION DISCOVERY — called after a sale at a venue spot
// ════════════════════════════════════════════════════════════

/**
 * After a player sells at a venue-linked spot, check if they
 * discover a new venue staff connection.
 *
 * Discovery chain:
 * 1. If player has NO connections at this venue → chance to meet tier 1 (bouncer)
 * 2. If player has tier N connection with sufficient trust → chance for tier N+1 introduction
 */
export async function checkVenueConnectionDiscovery(
  playerId: string,
  spotId: string,
): Promise<{ discovered: boolean; agentId?: string; agentName?: string; role?: string } | null> {
  // Get the spot and check it's venue-linked
  const spot = await Q.getSpot(spotId);
  if (!spot?.venue_id) return null;

  // Get the venue
  const venues = await rawQuery<any>(
    'SELECT * FROM venues WHERE id = ?', [spot.venue_id]
  );
  if (venues.length === 0) return null;
  const venue = venues[0];

  // Get player
  const player = await Q.getPlayer(playerId);
  if (!player) return null;

  // Get all venue agents sorted by connection tier
  const venueAgents = await rawQuery<any>(
    `SELECT * FROM agents WHERE venue_id = ? AND status = 'active' ORDER BY id`,
    [spot.venue_id]
  );
  if (venueAgents.length === 0) return null;

  // Parse agent states and sort by tier
  const agentsWithState = venueAgents.map((a: any) => {
    const state = a.agent_state ? JSON.parse(a.agent_state) : {};
    return { ...a, parsedState: state, tier: state.connection_tier_value ?? 1 };
  }).sort((a: any, b: any) => a.tier - b.tier);

  // Get player's existing connections at this venue
  const existingConns = await CQ.getConnectionsByEntity(playerId, 'player', { city: spot.city });
  const connectedAgentIds = new Set(
    existingConns.map(c => c.entity_a_id === playerId ? c.entity_b_id : c.entity_a_id)
  );

  // Find which tier agents the player already knows at this venue
  const knownVenueAgents = agentsWithState.filter((a: any) => connectedAgentIds.has(a.id));
  const unknownVenueAgents = agentsWithState.filter((a: any) => !connectedAgentIds.has(a.id));

  if (unknownVenueAgents.length === 0) return null; // player knows everyone here

  // Calculate discovery chance
  const repOverGate = Math.max(0, (player.street_reputation ?? 0) - (venue.rep_gate ?? 0));
  let chance = BASE_DISCOVERY_CHANCE + (repOverGate * REP_BONUS_PER_POINT);
  chance = Math.min(chance, MAX_DISCOVERY_CHANCE);

  if (Math.random() > chance) return null; // no discovery this time

  // Determine WHO to discover
  let targetAgent: any = null;
  let introducerId: string | null = null;

  if (knownVenueAgents.length === 0) {
    // Player knows nobody here — discover the lowest-tier agent (bouncer/door)
    if (unknownVenueAgents.length === 0) return { discovered: false };
    targetAgent = unknownVenueAgents[0]; // lowest tier
  } else {
    // Player has connections — check if any trusted connection can introduce next tier
    const highestKnownTier = knownVenueAgents.length > 0 ? Math.max(...knownVenueAgents.map((a: any) => a.tier)) : 0;

    // Find the connection with highest trust at this venue
    for (const known of knownVenueAgents.sort((a: any, b: any) => b.tier - a.tier)) {
      const conn = existingConns.find(c =>
        (c.entity_a_id === known.id || c.entity_b_id === known.id)
      );
      if (!conn) continue;

      const threshold = TIER_TRUST_THRESHOLDS[known.tier] ?? 40;
      // Girlfriend benefit: connection_access_tier lowers trust thresholds
      let requiredTrust = threshold;
      try {
        const { getPlayerGirlfriendBenefits } = await import('./girlfriend.js');
        const gfBenefits = await getPlayerGirlfriendBenefits(playerId);
        if (gfBenefits.connection_access_tier > 0) {
          // Each tier of access reduces trust requirements by 15%
          requiredTrust = Math.round(threshold * Math.max(0.4, 1 - gfBenefits.connection_access_tier * 0.15));
        }
      } catch { /* non-critical */ }
      if (conn.trust_score >= requiredTrust) {
        // This connection can introduce the player to next tier
        const nextTierAgents = unknownVenueAgents.filter((a: any) => a.tier === known.tier + 1);
        if (nextTierAgents.length > 0) {
          targetAgent = nextTierAgents[Math.floor(Math.random() * nextTierAgents.length)];
          introducerId = known.id;
          break;
        }
      }
    }

    // Fallback: if no introduction available, try to meet same-tier unknowns
    if (!targetAgent) {
      const sameTierUnknowns = unknownVenueAgents.filter((a: any) => a.tier <= highestKnownTier);
      if (sameTierUnknowns.length > 0) {
        targetAgent = sameTierUnknowns[Math.floor(Math.random() * sameTierUnknowns.length)];
      } else {
        return null; // need more trust before next tier
      }
    }
  }

  if (!targetAgent) return null;

  // Skip if already connected
  const existing = await CQ.getConnectionBetween(playerId, targetAgent.id);
  if (existing) return null;

  // Create the connection
  const state = targetAgent.parsedState as VenueAgentState;
  const connectionType: ConnectionType = state.connection_tier_value >= 3 ? 'supplier' : 'buyer';

  const connId = await CQ.createUnifiedConnection({
    entity_a_id: playerId,
    entity_a_type: 'player',
    entity_b_id: targetAgent.id,
    entity_b_type: 'agent',
    connection_type: connectionType,
    city: spot.city,
    trust_score: introducerId ? INTRO_TRUST_BONUS : 0,
    formation_type: introducerId ? 'introduction' : 'proximity',
    introduced_by: introducerId,
  });

  // Record memory
  const memContent = introducerId
    ? `Introduced to ${targetAgent.name} (${state.role}) at ${venue.name} by a trusted contact.`
    : `Met ${targetAgent.name} (${state.role}) while dealing at ${venue.name}.`;

  await CQ.createConnectionMemory({
    connection_id: connId,
    event_type: introducerId ? 'introduction_received' : 'first_contact',
    content: memContent,
    importance: state.connection_tier_value >= 4 ? 8 : state.connection_tier_value >= 2 ? 5 : 3,
    city: spot.city,
  });

  // Send SMS notification
  try {
    const introMsg = introducerId
      ? `I was told you're solid. Come through ${venue.name}, ask for me.`
      : `I've seen you around ${venue.name}. You looking to do business?`;
    await Q.sendMessage(targetAgent.id, 'agent', playerId, 'player', introMsg);
  } catch { /* best effort */ }

  // Dispatch event
  await Q.dispatchEvent('connection.formed', {
    player_id: playerId,
    agent_id: targetAgent.id,
    connection_type: connectionType,
    formation_type: introducerId ? 'venue_introduction' : 'venue_proximity',
    venue_id: spot.venue_id,
    venue_name: venue.name,
    role: state.role,
    tier: state.connection_tier_value,
    city: spot.city,
  }, {
    trigger: 'reactive',
    priority: 'normal',
    energy: 0.4,
    targetPlayerId: playerId,
  });

  return {
    discovered: true,
    agentId: targetAgent.id,
    agentName: targetAgent.name,
    role: state.role,
  };
}

// ════════════════════════════════════════════════════════════
// VENUE TRUST BUILDING — trust grows with each sale at venue
// ════════════════════════════════════════════════════════════

/**
 * After a sale at a venue spot, build trust with known venue connections.
 * Each successful sale = +1-3 trust with connected venue staff.
 */
export async function buildVenueTrust(
  playerId: string,
  spotId: string,
  saleAmount: number,
): Promise<void> {
  const spot = await Q.getSpot(spotId);
  if (!spot?.venue_id) return;

  // Get venue agents the player is connected to
  const venueAgents = await rawQuery<any>(
    `SELECT id FROM agents WHERE venue_id = ? AND status = 'active'`,
    [spot.venue_id]
  );
  if (venueAgents.length === 0) return;

  const existingConns = await CQ.getConnectionsByEntity(playerId, 'player', { city: spot.city });

  for (const agent of venueAgents) {
    const conn = existingConns.find(c =>
      (c.entity_a_id === agent.id || c.entity_b_id === agent.id)
    );
    if (!conn) continue;

    // Trust gain: 1-3 based on sale size
    const trustGain = saleAmount >= 1000 ? 3 : saleAmount >= 200 ? 2 : 1;
    const newTrust = Math.min(100, conn.trust_score + trustGain);

    if (newTrust !== conn.trust_score) {
      await CQ.updateConnection(conn.id, { trust_score: newTrust });
    }
  }

  // Bridge check: if any venue agent now qualifies for drug trading
  try {
    const { bridgeConnectionToDrugConnection } = await import('./connection-bridge.js');
    const updatedConns = await CQ.getConnectionsByEntity(playerId, 'player', { city: spot.city });
    for (const agent of venueAgents) {
      const conn = updatedConns.find(c =>
        c.entity_a_id === agent.id || c.entity_b_id === agent.id
      );
      if (conn && conn.trust_score >= 30) {
        await bridgeConnectionToDrugConnection(playerId, agent.id, spot.city);
      }
    }
  } catch { /* bridge is non-critical */ }
}

// ════════════════════════════════════════════════════════════
// ORG BOSS DISCOVERY — when player reaches owner trust threshold
// ════════════════════════════════════════════════════════════

/**
 * Check if a venue owner can introduce the player to their org boss.
 * This connects the player into the broader organization hierarchy.
 */
export async function checkOrgBossDiscovery(
  playerId: string,
  venueId: string,
): Promise<{ discovered: boolean; orgBossId?: string; orgName?: string } | null> {
  // Get venue
  const venues = await rawQuery<any>('SELECT * FROM venues WHERE id = ?', [venueId]);
  if (venues.length === 0 || !venues[0].org_id) return null;

  const venue = venues[0];

  // Find the venue owner agent
  const ownerAgents = await rawQuery<any>(
    `SELECT * FROM agents WHERE venue_id = ? AND status = 'active'
     AND JSON_EXTRACT(agent_state, '$.role') = '"venue_owner"'`,
    [venueId]
  );
  if (ownerAgents.length === 0) return null;

  const owner = ownerAgents[0];

  // Check player's trust with the owner
  const conns = await CQ.getConnectionsByEntity(playerId, 'player', {});
  const ownerConn = conns.find(c =>
    c.entity_a_id === owner.id || c.entity_b_id === owner.id
  );
  if (!ownerConn || ownerConn.trust_score < (TIER_TRUST_THRESHOLDS[5] ?? 80)) return null;

  // Find an org boss agent (agent with org_id matching venue, highest rank)
  const orgAgents = await rawQuery<any>(
    `SELECT * FROM agents WHERE org_id = ? AND status = 'active'
     AND JSON_EXTRACT(agent_state, '$.org_rank') IN ('"boss"', '"underboss"', '"lieutenant"')`,
    [venue.org_id]
  );
  if (orgAgents.length === 0) return null;

  // Check player isn't already connected
  const connectedIds = new Set(conns.map(c =>
    c.entity_a_id === playerId ? c.entity_b_id : c.entity_a_id
  ));
  const availableBosses = orgAgents.filter((a: any) => !connectedIds.has(a.id));
  if (availableBosses.length === 0) return null;

  const boss = availableBosses[0]; // highest rank first
  const bossState = boss.agent_state ? JSON.parse(boss.agent_state) : {};

  // Get org name
  const orgs = await rawQuery<any>('SELECT name FROM organizations WHERE id = ?', [venue.org_id]);
  const orgName = orgs[0]?.name ?? 'unknown organization';

  const connId = await CQ.createUnifiedConnection({
    entity_a_id: playerId,
    entity_a_type: 'player',
    entity_b_id: boss.id,
    entity_b_type: 'agent',
    connection_type: 'supplier',
    city: venue.city,
    trust_score: INTRO_TRUST_BONUS + 5,
    formation_type: 'introduction',
    introduced_by: owner.id,
  });

  await CQ.createConnectionMemory({
    connection_id: connId,
    event_type: 'introduction_received',
    content: `${owner.name} introduced you to ${boss.name} of ${orgName}. This is a big deal.`,
    importance: 9,
    city: venue.city,
  });

  try {
    await Q.sendMessage(boss.id, 'agent', playerId, 'player',
      `${owner.name} tells me you're good people. Let's talk business.`);
  } catch { /* best effort */ }

  // Bridge org boss to drug trading — high-value supply access
  try {
    const { bridgeConnectionToDrugConnection } = await import('./connection-bridge.js');
    await bridgeConnectionToDrugConnection(playerId, boss.id, venue.city);
  } catch { /* bridge is non-critical */ }

  return { discovered: true, orgBossId: boss.id, orgName };
}

// ════════════════════════════════════════════════════════════
// VENUE OPERATING HOURS CHECK
// ════════════════════════════════════════════════════════════

/**
 * Check if a venue-linked spot is currently open for dealing.
 * Returns { open, isPeak } based on venue hours.
 * Marathon venues get extended hours on their special day (e.g., The Tunnel on Sundays).
 */
export function isVenueSpotOpen(
  openHour: number | null,
  closeHour: number | null,
  currentHour: number,
  venueName?: string,
  city?: string,
): { open: boolean; isPeak: boolean; marathonActive?: boolean } {
  // 24h venues (null or 0/0)
  if (openHour == null || closeHour == null || (openHour === 0 && closeHour === 0)) {
    return { open: true, isPeak: currentHour >= 20 || currentHour < 4 };
  }

  // Check marathon extension
  let effectiveClose = closeHour;
  let marathonActive = false;
  if (venueName) {
    const dayOfWeek = getDayOfWeek(city);
    const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const marathon = MARATHON_VENUES.find(m =>
      m.venue_name === venueName && m.day_of_week === dayNames[dayOfWeek]
    );
    if (marathon) {
      effectiveClose = marathon.marathon_close;
      marathonActive = true;
    }
  }

  let open: boolean;
  if (openHour < effectiveClose) {
    open = currentHour >= openHour && currentHour < effectiveClose;
  } else {
    // Wraps midnight
    open = currentHour >= openHour || currentHour < effectiveClose;
  }

  // Peak = middle third of operating window
  const isPeak = open && (
    openHour < effectiveClose
      ? currentHour >= openHour + Math.floor((effectiveClose - openHour) / 3)
        && currentHour < effectiveClose - Math.floor((effectiveClose - openHour) / 3)
      : true // simplified for midnight-wrap venues
  );

  return { open, isPeak, marathonActive };
}

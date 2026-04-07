/**
 * Co-location detection -- find allies (companions + crew) at the same location.
 * Also provides proximity helpers for P2P interactions.
 * Agent visibility — compute which agents are visible at a player's location.
 */

import * as Q from '../db/queries.js';
import * as CQ from '../db/connection-queries.js';
import { HANGOUT_PROFILES, getUnknownDescription } from '../config/hangouts.js';
import { getCurrentTimePeriod } from './time-of-day.js';
import { calculatePlayerRing, meetsRingRequirement } from './ring.js';
import type { AgentTypeEnum } from '../db/models.js';
import type { RingLevel } from './ring.js';
import type { Agent } from '../db/models.js';

// ── Location types where other players are visible ──
const PUBLIC_LOCATION_TYPES = new Set(['street', 'venue', 'spot']);

// ── Location types where physical handoffs are blocked ──
const PRIVATE_LOCATION_TYPES = new Set(['home', 'stash_house', 'offline', 'traveling']);

export async function getCoLocatedAllies(
  playerId: string,
  city: string,
  locationType: string,
  locationId: string | null,
): Promise<string[]> {
  const allies: string[] = [];

  // Get player's companion
  const player = await Q.getPlayer(playerId);
  if (!player) return allies;

  if (player.companion_player_id) {
    const companion = await Q.getPlayer(player.companion_player_id);
    if (companion && companion.is_alive && companion.city === city) {
      const compLocType = (companion as any).current_location_type ?? 'street';
      const compLocId = (companion as any).current_location_id ?? null;
      if (compLocType === locationType && compLocId === locationId) {
        allies.push(companion.id);
      }
    }
  }

  // Get player's crew members in same location
  try {
    const crew = await Q.getCrew(playerId);
    for (const cm of crew) {
      if (!cm.agent_id) continue;
      const agent = await Q.getAgent(cm.agent_id);
      if (agent && agent.status === 'active' && agent.city === city) {
        // Crew agents don't have location tracking, assume they're with the boss
        // if they're in the same city
        allies.push(cm.agent_id);
      }
    }
  } catch { /* crew query failed */ }

  return allies;
}

/**
 * Check if two players are physically proximate (can interact face-to-face).
 *
 * Rules:
 * - Both at same venue (same location_id) → YES
 * - Both at same spot (same location_id) → YES
 * - Both on street in same city → YES (streets are broad, you can find people)
 * - Either is traveling/offline → NO
 * - Either is at home/stash_house → NO (private — can't just walk in)
 * - One is companion of the other → always YES if same city (they stay close)
 */
export function arePlayersProximate(
  playerA: { id: string; city: string | null; current_location_type?: string; current_location_id?: string | null; companion_player_id?: string | null; boss_player_id?: string | null },
  playerB: { id: string; city: string | null; current_location_type?: string; current_location_id?: string | null; companion_player_id?: string | null; boss_player_id?: string | null },
): boolean {
  // Must be in same city
  if (!playerA.city || !playerB.city || playerA.city !== playerB.city) return false;

  // Companion exception: always proximate to boss in same city
  if (playerA.companion_player_id === playerB.id || playerB.companion_player_id === playerA.id) return true;
  if ((playerA as any).boss_player_id === playerB.id || (playerB as any).boss_player_id === playerA.id) return true;

  const locA = (playerA as any).current_location_type ?? 'street';
  const locB = (playerB as any).current_location_type ?? 'street';

  // Either traveling/offline → no physical interaction
  if (locA === 'traveling' || locA === 'offline') return false;
  if (locB === 'traveling' || locB === 'offline') return false;

  // Either at a private location → not visible to strangers
  if (PRIVATE_LOCATION_TYPES.has(locA) || PRIVATE_LOCATION_TYPES.has(locB)) return false;

  // Both on street in same city → yes
  if (locA === 'street' && locB === 'street') return true;

  // Both at same venue/spot → must match location_id
  if (locA === locB) {
    const idA = (playerA as any).current_location_id ?? null;
    const idB = (playerB as any).current_location_id ?? null;
    return idA !== null && idA === idB;
  }

  // Mixed public locations (one at venue, other on street) → no
  // You can't see who's inside a venue from the street
  return false;
}

/**
 * Get all players visible to this player at their current location.
 * - At a venue/spot: only players at that same venue/spot
 * - On the street: all street players in the city
 * - At home/stash_house/traveling/offline: nobody (private)
 */
export async function getVisiblePlayers(
  playerId: string,
): Promise<Array<{ id: string; name: string; location_type: string; location_id: string | null }>> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || !player.city) return [];

  const locType = (player as any).current_location_type ?? 'street';

  // Can't see anyone from private locations
  if (!PUBLIC_LOCATION_TYPES.has(locType)) return [];

  const locId = (player as any).current_location_id ?? null;

  // Get all alive players in this city
  const cityPlayers = await Q.getPlayersInCity(player.city, playerId);

  return cityPlayers.filter((p: any) => {
    const pLocType = p.current_location_type ?? 'street';
    if (!PUBLIC_LOCATION_TYPES.has(pLocType)) return false;

    // Don't show other people's companions — they're not free agents.
    // You see YOUR companion (handled by contacts), not strangers' crew.
    if (p.player_role === 'companion' && p.boss_player_id && p.boss_player_id !== playerId) {
      return false;
    }

    if (locType === 'street' && pLocType === 'street') return true;

    // At venue/spot: must match exact location
    if (locType === pLocType && locId !== null) {
      return (p.current_location_id ?? null) === locId;
    }

    return false;
  }).map((p: any) => ({
    id: p.id,
    name: p.street_name ?? p.name ?? p.username,
    location_type: p.current_location_type ?? 'street',
    location_id: p.current_location_id ?? null,
    is_companion: p.player_role === 'companion',
  }));
}

// ── Agent Visibility System ──────────────────────────────

export interface VisibleAgent {
  id: string | null;       // null for unknown agents
  name: string | null;     // null for unknown agents
  agent_type: string;
  role?: string;           // venue staff role, supplier tier label
  is_known: boolean;       // player already has a connection
  connection_type?: string;
  trust_score?: number;
  description?: string;    // generic description for unknown agents
}

// Per-tick cache: visibility rolls cached per player per tick cycle
const visibilityCache = new Map<string, { tick: number; agents: VisibleAgent[] }>();
let visibilityTickCounter = 0;

/** Advance the visibility tick counter. Called from lifecycle tick. */
export function advanceVisibilityTick(): void {
  visibilityTickCounter++;
  // Clear old cache entries every 10 ticks to prevent memory leak
  if (visibilityTickCounter % 10 === 0) {
    visibilityCache.clear();
  }
}

/**
 * Compute which agents are visible at the player's current location.
 *
 * Algorithm:
 * 1. Venue staff (agents with venue_id matching location) → always visible
 * 2. Spot agents (agents with owned_spot_id matching location) → always visible
 * 3. Hangout-based agents: roll visibility per agent based on hangout profile
 * 4. Ring gating: agent only appears if player ring >= agent's ring_gate
 * 5. Jail/prison: show available lawyers in city
 */
export async function getVisibleAgents(playerId: string): Promise<VisibleAgent[]> {
  // Check cache
  const cached = visibilityCache.get(playerId);
  if (cached && cached.tick === visibilityTickCounter) {
    return cached.agents;
  }

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || !player.city) return [];

  const locType = (player as any).current_location_type ?? 'street';
  const locId = (player as any).current_location_id ?? null;
  const city = player.city;
  const result: VisibleAgent[] = [];

  // Get player ring info
  const ringInfo = await calculatePlayerRing(playerId);
  const playerRing = ringInfo?.ring ?? 'street';

  // Get all existing connections for lookup
  const existingConnections = await CQ.getConnectionsByEntity(playerId, 'player');
  const connectedAgentMap = new Map<string, { connection_type: string; trust_score: number }>();
  for (const conn of existingConnections) {
    const otherId = conn.entity_a_id === playerId ? conn.entity_b_id : conn.entity_a_id;
    const otherType = conn.entity_a_id === playerId ? conn.entity_b_type : conn.entity_a_type;
    if (otherType === 'agent' && conn.status === 'active') {
      connectedAgentMap.set(otherId, {
        connection_type: conn.connection_type,
        trust_score: conn.trust_score,
      });
    }
  }

  // Jail/prison special case: show available lawyers
  if (player.status === 'in_jail' || player.status === 'in_prison') {
    const lawyers = await Q.getAgentsByTypeAndCity('lawyer', city);
    for (const lawyer of lawyers) {
      if (lawyer.status !== 'active') continue;
      const known = connectedAgentMap.get(lawyer.id);
      if (known) {
        result.push({
          id: lawyer.id,
          name: lawyer.name,
          agent_type: 'lawyer',
          role: getLawyerTierLabel(lawyer),
          is_known: true,
          connection_type: known.connection_type,
          trust_score: known.trust_score,
        });
      } else {
        result.push({
          id: null,
          name: null,
          agent_type: 'lawyer',
          is_known: false,
          description: getUnknownDescription('lawyer'),
        });
      }
    }
    visibilityCache.set(playerId, { tick: visibilityTickCounter, agents: result });
    return result;
  }

  // Private locations: family only (at home)
  if (PRIVATE_LOCATION_TYPES.has(locType)) {
    if (locType === 'home') {
      const familyAgents = await Q.getAgentsByArchetypeInCity('family', city);
      for (const fa of familyAgents) {
        if (fa.status !== 'active') continue;
        const known = connectedAgentMap.get(fa.id);
        if (known) {
          result.push({
            id: fa.id,
            name: fa.name,
            agent_type: 'family',
            is_known: true,
            connection_type: known.connection_type,
            trust_score: known.trust_score,
          });
        }
      }
    }
    visibilityCache.set(playerId, { tick: visibilityTickCounter, agents: result });
    return result;
  }

  // Get venue info for venue type matching
  let venueType: string | null = null;
  let spotType: string | null = null;
  if (locType === 'venue' && locId) {
    try {
      const venue = await Q.getVenuesInCity(city);
      const match = venue.find((v: any) => v.id === locId);
      venueType = match?.venue_type ?? match?.venue_subtype ?? null;
    } catch { /* ignore */ }
  } else if (locType === 'spot' && locId) {
    try {
      const spot = await Q.getSpot(locId);
      spotType = spot?.spot_type ?? null;
    } catch { /* ignore */ }
  }

  // 1. Venue staff: agents with venue_id matching location
  if (locType === 'venue' && locId) {
    const allCityAgents = await Q.getActiveAgentsByCity(city);
    for (const agent of allCityAgents) {
      if (agent.venue_id === locId && agent.status === 'active') {
        const known = connectedAgentMap.get(agent.id);
        result.push({
          id: known ? agent.id : null,
          name: known ? agent.name : null,
          agent_type: agent.agent_type,
          role: getVenueStaffRole(agent),
          is_known: !!known,
          connection_type: known?.connection_type,
          trust_score: known?.trust_score,
          description: known ? undefined : getStaffDescription(agent),
        });
      }
    }
  }

  // 2. Spot agents: agents with owned_spot_id matching location
  if (locType === 'spot' && locId) {
    const allCityAgents = await Q.getActiveAgentsByCity(city);
    for (const agent of allCityAgents) {
      if (agent.owned_spot_id === locId && agent.status === 'active') {
        const known = connectedAgentMap.get(agent.id);
        result.push({
          id: known ? agent.id : null,
          name: known ? agent.name : null,
          agent_type: agent.agent_type,
          is_known: !!known,
          connection_type: known?.connection_type,
          trust_score: known?.trust_score,
          description: known ? undefined : getUnknownDescription(agent.agent_type as AgentTypeEnum),
        });
      }
    }
  }

  // 3. Hangout-based agents: roll per type based on profile
  const timePeriod = getCurrentTimePeriod(city);
  const isNight = ['the_evening', 'the_peak', 'the_after_hours'].includes(timePeriod);
  const isDay = ['the_dawn', 'the_setup', 'the_ramp'].includes(timePeriod);

  // Track how many of each type are already in result (from venue/spot staff)
  const typeCount = new Map<string, number>();
  for (const r of result) {
    typeCount.set(r.agent_type, (typeCount.get(r.agent_type) ?? 0) + 1);
  }

  const agentTypesToRoll: AgentTypeEnum[] = [
    'supplier', 'crime_boss', 'girlfriend', 'lawyer', 'hitman',
    'crew_member', 'chemical_supplier', 'corrupt_vet', 'corrupt_doctor',
  ];

  for (const agentType of agentTypesToRoll) {
    const profile = HANGOUT_PROFILES[agentType];
    if (!profile || profile.hidden) continue;

    // Ring gate check
    if (!meetsRingRequirement(playerRing, profile.ring_gate)) continue;

    // Check location affinity
    const locAffinity = profile.location_affinities[locType as keyof typeof profile.location_affinities] ?? 0;
    if (locAffinity <= 0) continue;

    // Venue type affinity (if at a venue, filter by venue type)
    let venueAffinity = 1.0;
    if (locType === 'venue' && venueType) {
      venueAffinity = profile.venue_type_affinities[venueType] ?? 0;
      if (Object.keys(profile.venue_type_affinities).length > 0 && venueAffinity <= 0) continue;
    }

    // Time modifier
    let timeMod = 1.0;
    if (profile.time_preference === 'night' && isDay) timeMod = 0.3;
    else if (profile.time_preference === 'night' && isNight) timeMod = 1.5;
    else if (profile.time_preference === 'day' && isNight) timeMod = 0.3;
    else if (profile.time_preference === 'day' && isDay) timeMod = 1.3;

    // How many more can we show?
    const currentCount = typeCount.get(agentType) ?? 0;
    const slotsRemaining = profile.max_visible - currentCount;
    if (slotsRemaining <= 0) continue;

    // Get agents of this type in city
    const agents = await Q.getAgentsByArchetypeInCity(agentType, city);
    const alreadyShown = new Set(result.map(r => r.id).filter(Boolean));

    // Shuffle and roll
    const shuffled = agents
      .filter(a => a.status === 'active' && !a.venue_id && !a.owned_spot_id && !alreadyShown.has(a.id))
      .sort(() => Math.random() - 0.5);

    let added = 0;
    for (const agent of shuffled) {
      if (added >= slotsRemaining) break;

      // Roll visibility: affinity × venue_affinity × time_mod
      const roll = locAffinity * venueAffinity * timeMod;
      if (Math.random() > roll) continue;

      const known = connectedAgentMap.get(agent.id);
      result.push({
        id: known ? agent.id : null,
        name: known ? agent.name : null,
        agent_type: agentType,
        is_known: !!known,
        connection_type: known?.connection_type,
        trust_score: known?.trust_score,
        description: known ? undefined : getUnknownDescription(agentType),
      });
      added++;
    }

    typeCount.set(agentType, currentCount + added);
  }

  visibilityCache.set(playerId, { tick: visibilityTickCounter, agents: result });
  return result;
}

// ── Agent Visibility Helpers ─────────────────────────────

function getLawyerTierLabel(agent: Agent): string {
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const tier = state.lawyer_tier ?? 1;
  return tier === 1 ? 'Public Defender' : `Tier ${tier} Attorney`;
}

function getVenueStaffRole(agent: Agent): string {
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  return state.venue_role ?? state.role ?? agent.agent_type.replace(/_/g, ' ');
}

function getStaffDescription(agent: Agent): string {
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const role = state.venue_role ?? state.role ?? '';
  if (role) return `The ${role.replace(/_/g, ' ')}`;
  return 'Someone who works here';
}

/**
 * Syndicate Cross-City Introductions
 *
 * Org members refer players to their counterparts in other cities.
 * This is HOW players build the sell-to-connection network across cities.
 */

import * as Q from '../db/queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { randomUUID } from 'crypto';
import { ORG_RANK_HIERARCHY, type OrgRank } from '../config/crime-networks.js';
import { formatCity } from '../utils/format.js';

export const ORG_INTRODUCTIONS = {
  min_trust: 50,
  min_rank: 'captain' as OrgRank,
  intro_starting_trust: 15,
  proactive_offer_attention: 70,
  proactive_offer_chance: 0.03,
};

/**
 * Player requests an introduction to an org member in another city.
 */
export async function requestOrgIntroduction(
  playerId: string, connectionId: string, targetCity: string,
): Promise<{ success: boolean; offer_id?: string; error?: string }> {
  // 1. Get connection and verify trust (reliability_score on drug_connections)
  const conn = await Q.getConnection(connectionId);
  if (!conn || conn.player_id !== playerId || conn.status !== 'active') {
    return { success: false, error: 'Invalid connection' };
  }
  const connTrust = conn.reliability_score ?? 0;
  if (connTrust < ORG_INTRODUCTIONS.min_trust) {
    return { success: false, error: `Need trust ${ORG_INTRODUCTIONS.min_trust}+ with this connection` };
  }

  // 2. Get the agent and verify rank + org
  if (!conn.agent_id) return { success: false, error: 'Not an NPC connection' };
  const agent = await Q.getAgent(conn.agent_id);
  if (!agent) return { success: false, error: 'Agent not found' };

  const agentState = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  const orgId = agentState.org_id;
  const agentRank = agentState.org_rank as OrgRank | undefined;
  if (!orgId) return { success: false, error: 'This connection is not in an organization' };

  const rankLevel = agentRank ? (ORG_RANK_HIERARCHY[agentRank] ?? 0) : 0;
  const minRankLevel = ORG_RANK_HIERARCHY[ORG_INTRODUCTIONS.min_rank];
  if (rankLevel < minRankLevel) {
    return { success: false, error: `This contact isn\'t high enough rank to make introductions (need ${ORG_INTRODUCTIONS.min_rank}+)` };
  }

  // 3. Find org member in target city
  const targetAgents = await getOrgAgentsInCity(orgId, targetCity);
  if (targetAgents.length === 0) {
    return { success: false, error: `No organization members in ${targetCity}` };
  }

  // Pick best candidate (highest rank)
  const targetAgent = targetAgents.sort((a, b) => {
    const ra = ORG_RANK_HIERARCHY[(a.rank as OrgRank) ?? 'associate'] ?? 0;
    const rb = ORG_RANK_HIERARCHY[(b.rank as OrgRank) ?? 'associate'] ?? 0;
    return rb - ra;
  })[0];

  // 4. Create connection offer (org introduction)
  const offerId = randomUUID();
  await rawQuery(
    `INSERT INTO connection_offers (id, offerer_id, target_id, agent_id, intro_source_agent_id, drug_type, price_per_unit, message, status, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'pending', datetime('now'), datetime('now', '+7 days'))`,
    [offerId, playerId, playerId, targetAgent.id, conn.agent_id,
     agentState.drug_focus ?? 'cocaine',
     `Org introduction from ${agent.name} to ${targetAgent.name} in ${formatCity(targetCity)}`],
  );

  // 5. Record memories
  try {
    const { createMemory } = await import('../services/memory-service.js');
    // Introducer memory
    await createMemory({
      entityId: conn.agent_id,
      entityType: 'agent',
      targetId: playerId,
      eventType: 'org_introduction',
      content: `Introduced player to ${targetAgent.name} in ${targetCity}. Trust at ${connTrust}.`,
      emotionalWeight: 'positive',
      importance: 5,
      city: agent.city ?? undefined,
    });
    // Target memory
    await createMemory({
      entityId: targetAgent.id,
      entityType: 'agent',
      targetId: playerId,
      eventType: 'org_introduction_received',
      content: `${agent.name} referred a player to me. Org vouches for them.`,
      emotionalWeight: 'neutral',
      importance: 4,
      city: targetCity,
    });
  } catch { /* non-critical */ }

  // 6. SMS from introducer
  try {
    await Q.sendMessage(conn.agent_id, 'agent', playerId, 'player',
      `My guy in ${formatCity(targetCity)} is ${targetAgent.name}. Go see him. I told him you're good people.`);
  } catch { /* non-critical */ }

  return { success: true, offer_id: offerId };
}

/**
 * Find org agents in a specific city.
 */
export async function getOrgAgentsInCity(orgId: string, city: string): Promise<Array<{
  id: string; name: string; rank: string;
}>> {
  const rows = await rawQuery<any>(
    `SELECT id, name, agent_state FROM agents
     WHERE city = ? AND status = 'active'
     AND JSON_EXTRACT(agent_state, '$.org_id') = ?`,
    [city, orgId],
  );

  return rows.map((r: any) => {
    const state = r.agent_state ? JSON.parse(r.agent_state) : {};
    return { id: r.id, name: r.name, rank: state.org_rank ?? 'associate' };
  });
}

/**
 * Get agent's org info from state.
 */
export async function getAgentOrgInfo(agentId: string): Promise<{
  org_id: string | null; rank: OrgRank | null;
} | null> {
  const agent = await Q.getAgent(agentId);
  if (!agent) return null;
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  return {
    org_id: state.org_id ?? null,
    rank: (state.org_rank as OrgRank) ?? null,
  };
}


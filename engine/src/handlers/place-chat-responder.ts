/**
 * Place Chat Agent Responder — agents respond to player messages at shared locations.
 *
 * When a player posts a message via POST /api/location/say, visible agents
 * at the same location may respond. Org members with active attention always
 * respond. Max 2 agent responses per player message.
 */

import * as Q from '../db/queries.js';
import { getVisibleAgents } from '../engine/co-location.js';
import { generatePlaceResponse, type PlaceChatContext } from '../engine/place-chat.js';
import { evaluateResponseGate } from '../engine/response-gate.js';
import { query as rawQuery } from '../db/sqlite.js';

const MAX_RESPONSES_PER_MESSAGE = 2;

/**
 * Process agent responses to a player's place chat message.
 * Called asynchronously from the POST /say route.
 */
export async function processPlaceChatResponse(
  playerId: string,
  player: any,
  content: string,
  locType: string,
  locId: string | null,
): Promise<number> {
  const city: string = player.city ?? '';
  let responseCount = 0;

  try {
    // Get visible agents at player's location
    const visibleAgents = await getVisibleAgents(playerId);
    if (visibleAgents.length === 0) return 0;

    // Build location name
    let locationName = locType === 'street' ? `Streets of ${city}` : locType;
    if (locType === 'venue' && locId) {
      try {
        const venues = await Q.getVenuesInCity(city);
        const venue = venues.find((v: any) => v.id === locId);
        if (venue) locationName = venue.name;
      } catch { /* ignore */ }
    }

    const context: PlaceChatContext = {
      city,
      locationType: locType,
      locationName,
    };

    // Evaluate which agents should respond
    const candidates: Array<{ agentId: string; agentName: string; agentType: string; role?: string; priority: number }> = [];

    for (const agent of visibleAgents) {
      if (!agent.is_known || !agent.id || !agent.name) continue;

      const agentId: string = agent.id;
      const agentName: string = agent.name;
      let priority = 0;

      // Org members with active attention always respond (high priority)
      try {
        const attRows = await rawQuery<any>(
          `SELECT attention_level FROM player_org_attention
           WHERE player_id = ? AND org_id IN (
             SELECT org_id FROM agents WHERE id = ? AND org_id IS NOT NULL
           )`,
          [playerId, agentId]
        );
        if (attRows.length > 0 && attRows[0].attention_level > 0) {
          priority = 100;
        }
      } catch { /* non-critical */ }

      // Known agents evaluate via response gate
      if (priority === 0) {
        try {
          const gate = await evaluateResponseGate(playerId, 'player', agentId, 'agent');
          if (!gate.shouldRespond) continue;
          priority = 50;
        } catch {
          priority = 30;
        }
      }

      // Dedup: skip if agent already spoke recently
      const recentMessages = await Q.getPlaceMessagesForEntity(agentId, 2);
      if (recentMessages.length >= 2) continue;

      candidates.push({ agentId, agentName, agentType: agent.agent_type, role: agent.role, priority });
    }

    // Sort by priority, take top N
    candidates.sort((a, b) => b.priority - a.priority);
    const respondents = candidates.slice(0, MAX_RESPONSES_PER_MESSAGE);

    for (const cand of respondents) {
      try {
        const agentRow = await Q.getAgent(cand.agentId);
        if (!agentRow) continue;

        const response = await generatePlaceResponse(
          {
            id: cand.agentId,
            name: cand.agentName,
            type: 'agent',
            agentType: cand.agentType,
            personality: agentRow.personality_summary ?? undefined,
            role: cand.role,
          },
          content,
          context,
          playerId,
        );

        await Q.createPlaceMessage({
          city,
          locationType: locType,
          locationId: locId,
          senderId: cand.agentId,
          senderType: 'agent',
          senderName: cand.agentName,
          content: response,
          ttlMinutes: 30,
        });

        // Girlfriend conversation builds fondness
        if (cand.agentType === 'girlfriend') {
          try {
            const { addFondness } = await import('../engine/girlfriend-fondness.js');
            const { GIRLFRIEND_FONDNESS } = await import('../config/girlfriend.js');
            await addFondness(cand.agentId, playerId, GIRLFRIEND_FONDNESS.gains.conversation);
          } catch { /* fondness is non-critical */ }
        }

        responseCount++;
      } catch { /* individual agent response failure is non-critical */ }
    }
  } catch (err: any) {
    console.error('[place-chat-responder] Error:', err.message);
  }

  if (responseCount > 0) {
    console.log(`[place-chat] ${responseCount} agent(s) responded to ${player.street_name ?? playerId} at ${locType}`);
  }

  return responseCount;
}

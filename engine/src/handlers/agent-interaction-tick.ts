/**
 * Agent Interaction Tick — Triggers NPC-to-NPC encounters that feed The Ear.
 *
 * Agents in the same city encounter each other naturally:
 *   - Suppliers negotiate with dealers
 *   - Cops interrogate snitches
 *   - Rivals clash over territory
 *   - Crew reports to bosses
 *   - Snitches approach cops with tips
 *
 * Interaction outcomes flow into The Ear as intel for connected players.
 * Called every 10 lifecycle ticks (~5 min).
 */

import * as Q from '../db/queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { getAgentState, setAgentState } from '../db/agent-state.js';
import type { CopState } from '../db/agent-state.js';
import { INTERACTION_TRIGGERS, EAR_CONFIG } from '../config/ear.js';
import { CITIES } from '../config/game.js';
import { createInfoFromEvent } from '../engine/info-propagation.js';
import type { IntelCategory } from '../db/models.js';
import { simLogger } from '../sim/sim-logger.js';
import {
  generatePlaceExchange,
  storeExchangeAsPlaceMessages,
  type PlaceChatContext,
  type ExchangeLine,
} from '../engine/place-chat.js';

// ════════════════════════════════════════════════════════════
// INTERACTION OUTCOME TYPE
// ════════════════════════════════════════════════════════════

interface InteractionOutcome {
  type: string;
  initiator_id: string;
  receiver_id: string;
  city: string;
  summary: string;
  intel_category?: string;
  intel_type?: string;
  data?: Record<string, any>;
}

// ════════════════════════════════════════════════════════════
// MAIN TICK
// ════════════════════════════════════════════════════════════

export async function processAgentInteractionTick(): Promise<number> {
  let totalInteractions = 0;
  const typeCounts: Record<string, number> = {};
  const significantOutcomes: string[] = [];

  for (const city of CITIES) {
    try {
      const outcomes = await processCityInteractions(city);
      totalInteractions += outcomes.length;

      // Track interaction types and significant outcomes
      for (const outcome of outcomes) {
        typeCounts[outcome.type] = (typeCounts[outcome.type] ?? 0) + 1;

        // Track significant outcomes
        if (outcome.type === 'rival_territory' && outcome.data?.escalation === 'confrontation') {
          significantOutcomes.push(`confrontation in ${city}`);
        }
        if (outcome.type === 'cop_snitch_intel' && outcome.data?.has_case) {
          significantOutcomes.push(`cop-snitch intel exchange (active case) in ${city}`);
        }

        try {
          await feedOutcomeToEar(outcome);
        } catch { /* non-fatal */ }
      }
    } catch { /* per-city failure non-fatal */ }
  }

  // Summary log
  if (totalInteractions > 0) {
    const typeParts = Object.entries(typeCounts)
      .map(([type, count]) => `${count} ${type.replace(/_/g, '-')}`)
      .join(', ');
    const sigPart = significantOutcomes.length > 0 ? ` | ${significantOutcomes.join(', ')}` : '';
    console.log(`[interaction] ${totalInteractions} interactions: ${typeParts}${sigPart}`);
  } else {
    console.log(`[interaction] 0 interactions this tick`);
  }

  simLogger.tickCounters.interactionsProcessed += totalInteractions;

  return totalInteractions;
}

// ════════════════════════════════════════════════════════════
// PER-CITY INTERACTION PROCESSING
// ════════════════════════════════════════════════════════════

async function processCityInteractions(city: string): Promise<InteractionOutcome[]> {
  const outcomes: InteractionOutcome[] = [];
  const agents = await Q.getAgentsByCity(city);
  if (agents.length < 2) return outcomes;

  // Group agents by type for efficient pairing
  const byType = new Map<string, any[]>();
  for (const a of agents) {
    if (a.status !== 'active') continue;
    const type = a.agent_type ?? 'crime_boss';
    const arr = byType.get(type) || [];
    arr.push(a);
    byType.set(type, arr);
  }

  const cops = byType.get('cop') ?? [];
  const snitches = byType.get('snitch') ?? [];
  const suppliers = byType.get('supplier') ?? [];
  const rivals = byType.get('crime_boss') ?? [];
  const crew = byType.get('crew_member') ?? [];
  const girlfriends = byType.get('girlfriend') ?? [];

  // ── Cop ↔ Snitch Intel Exchange ──
  for (const cop of cops.slice(0, 3)) { // limit to 3 per city
    if (Math.random() > INTERACTION_TRIGGERS.cop_snitch_chance) continue;
    const snitch = pickRandom(snitches);
    if (!snitch) break;

    const copState = getAgentState<CopState>(cop);
    const result = await resolveRuleBased('cop_snitch_intel', cop, snitch, city);
    if (result) {
      outcomes.push(result);

      // Cop gains case strength from snitch info
      if (copState.active_case_target) {
        copState.case_strength = Math.min(100, (copState.case_strength ?? 0) + 2 + Math.random() * 5);
        await Q.updateAgent(cop.id, { agent_state: setAgentState(copState) });
      }
    }
  }

  // ── Supplier ↔ Dealer Negotiations ──
  for (const supplier of suppliers.slice(0, 3)) {
    if (Math.random() > INTERACTION_TRIGGERS.supplier_deal_chance) continue;
    const dealer = pickRandom(rivals);
    if (!dealer) break;

    const result = await resolveRuleBased('supplier_deal', supplier, dealer, city);
    if (result) outcomes.push(result);
  }

  // ── Rival ↔ Rival Territory Clash ──
  if (rivals.length >= 2) {
    for (let i = 0; i < Math.min(2, rivals.length - 1); i++) {
      if (Math.random() > INTERACTION_TRIGGERS.rival_clash_chance) continue;
      const a = rivals[i];
      const b = rivals[i + 1];

      const result = await resolveRuleBased('rival_territory', a, b, city);
      if (result) outcomes.push(result);
    }
  }

  // ── Snitch → Cop Proactive Tips ──
  for (const snitch of snitches.slice(0, 2)) {
    if (Math.random() > INTERACTION_TRIGGERS.snitch_tip_chance) continue;
    const cop = pickRandom(cops);
    if (!cop) break;

    const result = await resolveRuleBased('snitch_tip', snitch, cop, city);
    if (result) outcomes.push(result);
  }

  // ── Crew Reports ──
  for (const member of crew.slice(0, 3)) {
    if (Math.random() > INTERACTION_TRIGGERS.crew_report_chance) continue;
    // Crew reports to their boss (a crime boss or player)
    const boss = pickRandom(rivals);
    if (!boss) break;

    const result = await resolveRuleBased('crew_report', member, boss, city);
    if (result) outcomes.push(result);
  }

  // ── Girlfriend Worry ──
  for (const gf of girlfriends.slice(0, 2)) {
    if (Math.random() > 0.10) continue;
    const partner = pickRandom(rivals);
    if (!partner) break;

    const result = await resolveRuleBased('girlfriend_worry', gf, partner, city);
    if (result) outcomes.push(result);
  }

  // ── Ensure minimum interactions (world should never be silent) ──
  if (outcomes.length < 2 && agents.length >= 5) {
    // Force a generic encounter
    const a = pickRandom(agents);
    const b = pickRandom(agents.filter(x => x.id !== a?.id));
    if (a && b) {
      const result = await resolveRuleBased('generic_encounter', a, b, city);
      if (result) outcomes.push(result);
    }
  }

  // ── Generate place chat for public interactions ──
  // Rate limited to 3 LLM calls per city per tick
  const PUBLIC_INTERACTION_TYPES = new Set([
    'supplier_deal', 'rival_territory', 'crew_report', 'girlfriend_worry', 'generic_encounter',
  ]);
  const PRIVATE_TYPES = new Set(['cop_snitch_intel', 'snitch_tip']); // stays as intel only

  let llmCallsThisCity = 0;
  const MAX_LLM_CALLS_PER_CITY = 3;

  for (const outcome of outcomes) {
    if (PRIVATE_TYPES.has(outcome.type)) continue;
    if (!PUBLIC_INTERACTION_TYPES.has(outcome.type)) continue;

    try {
      // Find a plausible venue/spot for the exchange
      const venueForChat = await pickLocationForChat(city);

      const agentA = await Q.getAgent(outcome.initiator_id);
      const agentB = await Q.getAgent(outcome.receiver_id);
      if (!agentA || !agentB) continue;

      const context: PlaceChatContext = {
        city,
        locationType: venueForChat.type,
        locationName: venueForChat.name,
        contextTag: outcome.type,
        situation: outcome.summary,
      };

      let lines: ExchangeLine[];
      if (llmCallsThisCity < MAX_LLM_CALLS_PER_CITY) {
        lines = await generatePlaceExchange(
          {
            id: agentA.id, name: agentA.name, type: 'agent',
            agentType: agentA.agent_type,
            personality: agentA.personality_summary ?? undefined,
          },
          {
            id: agentB.id, name: agentB.name, type: 'agent',
            agentType: agentB.agent_type,
            personality: agentB.personality_summary ?? undefined,
          },
          context,
        );
        llmCallsThisCity++;
      } else {
        // Template fallback (no LLM call)
        lines = [
          { name: agentA.name, entityId: agentA.id, entityType: 'agent', content: outcome.summary.slice(0, 120) },
          { name: agentB.name, entityId: agentB.id, entityType: 'agent', content: 'Yeah. That\'s how it is.' },
        ];
      }

      await storeExchangeAsPlaceMessages(lines, context);
    } catch { /* place chat is non-critical */ }
  }

  return outcomes;
}

// ════════════════════════════════════════════════════════════
// RULE-BASED INTERACTION RESOLUTION
// ════════════════════════════════════════════════════════════

async function resolveRuleBased(
  type: string, initiator: any, receiver: any, city: string,
): Promise<InteractionOutcome | null> {
  const initiatorName = initiator.name ?? 'Agent';
  const receiverName = receiver.name ?? 'Agent';

  switch (type) {
    case 'cop_snitch_intel': {
      const copState = getAgentState<CopState>(initiator);
      const targetInfo = copState.active_case_target ? 'about a case they\'re building' : 'about the local scene';
      return {
        type,
        initiator_id: initiator.id,
        receiver_id: receiver.id,
        city,
        summary: `${initiatorName} (cop) met with ${receiverName} (snitch) to exchange intel ${targetInfo}.`,
        intel_category: 'cop_activity',
        intel_type: 'investigation_rumor',
        data: { cop_id: initiator.id, snitch_id: receiver.id, has_case: !!copState.active_case_target },
      };
    }

    case 'supplier_deal': {
      const drug = ['ecstasy', 'cocaine', 'marijuana', 'benzos', 'steroids', 'rohypnol'][Math.floor(Math.random() * 6)];
      const priceShift = Math.random() > 0.5 ? 'up' : 'down';
      return {
        type,
        initiator_id: initiator.id,
        receiver_id: receiver.id,
        city,
        summary: `${initiatorName} (supplier) negotiated a ${drug} deal with ${receiverName}. Prices trending ${priceShift}.`,
        intel_category: 'drug_market',
        intel_type: priceShift === 'up' ? 'hot_sell' : 'cheap_buy',
        data: { drug_type: drug, price_direction: priceShift, supplier_id: initiator.id },
      };
    }

    case 'rival_territory': {
      const tension = Math.random() > 0.6 ? 'confrontation' : 'sizing each other up';
      return {
        type,
        initiator_id: initiator.id,
        receiver_id: receiver.id,
        city,
        summary: `${initiatorName} and ${receiverName} had a ${tension} over territory in ${city}.`,
        intel_category: 'people_movement',
        intel_type: 'territory_clash',
        data: { rival_a: initiator.id, rival_b: receiver.id, escalation: tension },
      };
    }

    case 'snitch_tip': {
      return {
        type,
        initiator_id: initiator.id,
        receiver_id: receiver.id,
        city,
        summary: `${initiatorName} (snitch) approached ${receiverName} (cop) with information.`,
        intel_category: 'cop_activity',
        intel_type: 'snitch_activity',
        data: { snitch_id: initiator.id, cop_id: receiver.id },
      };
    }

    case 'crew_report': {
      return {
        type,
        initiator_id: initiator.id,
        receiver_id: receiver.id,
        city,
        summary: `${initiatorName} reported back to ${receiverName} about street activity.`,
        intel_category: 'people_movement',
        intel_type: 'crew_report',
        data: { crew_id: initiator.id },
      };
    }

    case 'girlfriend_worry': {
      return {
        type,
        initiator_id: initiator.id,
        receiver_id: receiver.id,
        city,
        summary: `${initiatorName} expressed concern about the situation in ${city}.`,
        intel_category: 'event_intel',
        intel_type: 'social_dynamics',
        data: {},
      };
    }

    case 'generic_encounter': {
      return {
        type,
        initiator_id: initiator.id,
        receiver_id: receiver.id,
        city,
        summary: `${initiatorName} and ${receiverName} crossed paths in ${city}.`,
        intel_category: 'people_movement',
        intel_type: 'street_activity',
        data: {},
      };
    }

    default:
      return null;
  }
}

// ════════════════════════════════════════════════════════════
// FEED OUTCOMES TO THE EAR (info propagation)
// ════════════════════════════════════════════════════════════

async function feedOutcomeToEar(outcome: InteractionOutcome): Promise<void> {
  if (!outcome.intel_category) return;

  // Create an InfoObject that propagates through the connection network
  try {
    createInfoFromEvent(
      outcome.intel_category as IntelCategory,
      outcome.intel_type ?? outcome.type,
      outcome.city,
      outcome.summary.slice(0, 80),
      outcome.summary,
      outcome.initiator_id,
      'agent',
      {
        modifierValue: outcome.data?.price_direction === 'up' ? 0.10 : outcome.data?.price_direction === 'down' ? -0.10 : undefined,
        ttlMs: 30 * 60 * 1000,
      },
    );
  } catch {
    // Fallback: directly create intel for players in this city who have connections
    // to either agent involved
    try {
      const players = await rawQuery<any>(
        `SELECT DISTINCT c.entity_a_id as player_id FROM connections c
         WHERE c.entity_b_id IN (?, ?) AND c.entity_a_type = 'player' AND c.status = 'active'
         UNION
         SELECT DISTINCT c.entity_b_id as player_id FROM connections c
         WHERE c.entity_a_id IN (?, ?) AND c.entity_b_type = 'player' AND c.status = 'active'`,
        [outcome.initiator_id, outcome.receiver_id, outcome.initiator_id, outcome.receiver_id]
      );

      for (const row of players.slice(0, 5)) { // cap at 5 players
        await Q.createIntel({
          player_id: row.player_id,
          intel_category: outcome.intel_category as any,
          intel_type: outcome.intel_type ?? outcome.type,
          city: outcome.city,
          title: `[Word on the street] ${outcome.summary.slice(0, 60)}`,
          detail: outcome.summary,
          data: JSON.stringify({ ...outcome.data, source: 'agent_interaction', fidelity: 'hearsay' }),
          source_ring: 'network',
          accuracy: 0.55 + Math.random() * 0.25,
          modifier_value: null,
          expires_at: new Date(Date.now() + 30 * 60 * 1000), // 30 min
        });
      }
    } catch { /* best effort */ }
  }

  // Record agent memory of the interaction
  try {
    const { createAgentMemoryFull } = await import('../db/queries.js');
    if (createAgentMemoryFull) {
      await createAgentMemoryFull({
        agent_id: outcome.initiator_id,
        player_id: null,
        target_agent_id: outcome.receiver_id,
        event_type: outcome.type,
        content: outcome.summary,
        emotional_weight: outcome.type === 'rival_territory' ? 'high' : 'medium',
        importance: outcome.type.includes('cop') ? 8 : 5,
        is_traumatic: false,
        city: outcome.city,
        embedding: null,
      });
    }
  } catch { /* memory is best-effort */ }

  // GAP 3: Trait drift — agents influence each other through interaction
  try {
    const { applyTraitDrift } = await import('../engine/trait-drift.js');
    const initRows = await rawQuery<any>(
      'SELECT agent_state FROM agents WHERE id = ?', [outcome.initiator_id]
    );
    const recvRows = await rawQuery<any>(
      'SELECT agent_state FROM agents WHERE id = ?', [outcome.receiver_id]
    );
    const initState = initRows[0]?.agent_state ? JSON.parse(initRows[0].agent_state) : {};
    const recvState = recvRows[0]?.agent_state ? JSON.parse(recvRows[0].agent_state) : {};
    const initTraits = initState.persona?.traits ?? initState.traits;
    const recvTraits = recvState.persona?.traits ?? recvState.traits;
    if (initTraits && recvTraits) {
      // D17: Determine drift intensity based on interaction type
      const significantTypes = new Set([
        'supplier_deal', 'business_deal', 'rival_clash', 'rival_territory',
        'cop_snitch_intel', 'crew_report', 'territory',
      ]);
      const traumaticTypes = new Set(['betrayal', 'robbery_victim', 'robbery_committed']);
      const intensity = traumaticTypes.has(outcome.type) ? 'traumatic' as const
        : significantTypes.has(outcome.type) ? 'significant' as const
        : 'casual' as const;
      // Receiver drifts more (they're being influenced)
      await applyTraitDrift(outcome.receiver_id, initTraits, outcome.type, 0.5, intensity);
      // Initiator drifts less (they set the tone)
      await applyTraitDrift(outcome.initiator_id, recvTraits, outcome.type, 0.3, intensity);
      simLogger.tickCounters.traitDrifts += 2;
    }
  } catch { /* trait drift is non-critical */ }
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function pickRandom<T>(arr: T[]): T | undefined {
  if (arr.length === 0) return undefined;
  return arr[Math.floor(Math.random() * arr.length)];
}

/** Pick a plausible venue/spot in the city for an interaction to take place at */
async function pickLocationForChat(city: string): Promise<{ type: string; name: string; id: string | null }> {
  try {
    const venues = await Q.getVenuesInCity(city);
    if (venues.length > 0) {
      const v = venues[Math.floor(Math.random() * venues.length)];
      return { type: 'venue', name: v.name, id: v.id };
    }
  } catch { /* fallback to street */ }

  return { type: 'street', name: `Streets of ${city}`, id: null };
}

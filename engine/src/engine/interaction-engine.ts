/**
 * Agent-to-Agent Interaction Engine — makes NPCs interact with each other.
 *
 * This is the core of "the world that moves behind the scenes." Suppliers
 * negotiate with dealers, cops squeeze snitches, crew members report to bosses,
 * rivals clash over territory — all via LLM-driven conversations that produce
 * real game-state effects.
 *
 * Architecture:
 * - In-memory priority queue (interactions are ephemeral, not DB-persisted)
 * - Processed during agent tick (every 3rd tick, ~90s)
 * - LLM calls use same vLLM endpoint as player decisions
 * - Outcomes route through existing event dispatch + memory systems
 * - Priority tiers: INSTANT (same tick) → HIGH → NORMAL → LOW → IDLE
 *
 * Integration points:
 * - Agent scheduler can enqueue interactions during agent processing
 * - Event processor can enqueue interactions as cascade effects
 * - Tick handler calls processInteractionQueue() after agent tick
 */

import { randomUUID } from 'crypto';
import * as Q from '../db/queries.js';
import type { Agent } from '../db/models.js';
import { recordGameMemory, recordTrauma } from '../handlers/memory-bridge.js';
import { buildMemoryBlock } from '../services/memory-service.js';
import {
  INTERACTION_TYPES,
  INTERACTIONS_PER_TICK,
  comparePriority,
  type InteractionTypeId,
  type InteractionPriority,
  type InteractionQueueItem,
  type InteractionOutcome,
  type InteractionTypeDef,
} from './interaction-types.js';

// ════════════════════════════════════════════════════════════
// LLM CONFIGURATION (provider-aware via chatCompletion)
// ════════════════════════════════════════════════════════════

import { chatCompletion } from '../services/llm-client.js';

const INTERACTION_TEMPERATURE = 0.75;
const INTERACTION_TIMEOUT_MS = 15_000;

// ════════════════════════════════════════════════════════════
// IN-MEMORY QUEUE
// ════════════════════════════════════════════════════════════

const interactionQueue: InteractionQueueItem[] = [];

/** Stats for monitoring */
let stats = {
  totalEnqueued: 0,
  totalProcessed: 0,
  totalFailed: 0,
  totalExpired: 0,
  llmCalls: 0,
  llmFailures: 0,
};

export function getInteractionStats() {
  return { ...stats, queueSize: interactionQueue.length };
}

// ════════════════════════════════════════════════════════════
// ENQUEUE
// ════════════════════════════════════════════════════════════

/**
 * Queue an agent-to-agent interaction for processing.
 *
 * @param type - Interaction type ID (from INTERACTION_TYPES registry)
 * @param initiatorId - Agent starting the interaction
 * @param receiverId - Target agent (null for solo interactions like betrayal_setup)
 * @param city - City where interaction occurs
 * @param context - Extra data (drug_type, amount, case_id, etc.)
 * @param priorityOverride - Override the default priority from the type definition
 */
export function enqueueInteraction(
  type: InteractionTypeId,
  initiatorId: string,
  receiverId: string | null,
  city: string,
  context: Record<string, any> = {},
  priorityOverride?: InteractionPriority,
): string {
  const typeDef = INTERACTION_TYPES[type];
  if (!typeDef) {
    console.warn(`Unknown interaction type: ${type}`);
    return '';
  }

  const id = randomUUID();
  const item: InteractionQueueItem = {
    id,
    interactionType: type,
    initiatorId,
    initiatorType: 'agent',
    receiverId,
    receiverType: receiverId ? 'agent' : null,
    priority: priorityOverride ?? typeDef.priority,
    city,
    context,
    status: 'pending',
    createdAt: Date.now(),
    resolvedAt: null,
    outcome: null,
    stepsCompleted: 0,
    maxRetries: 2,
    retryCount: 0,
  };

  interactionQueue.push(item);
  stats.totalEnqueued++;
  return id;
}

// ════════════════════════════════════════════════════════════
// PROCESS QUEUE (called from tick handler)
// ════════════════════════════════════════════════════════════

/**
 * Process pending interactions from the queue.
 * Called every 3rd tick alongside agent decisions.
 *
 * Processing order:
 * 1. Expire old interactions (>5 minutes pending)
 * 2. Sort by priority
 * 3. Process up to capacity limits per priority tier
 * 4. Apply outcomes (events, memories, state changes)
 */
export async function processInteractionQueue(): Promise<number> {
  // 1. Expire stale interactions
  const now = Date.now();
  const EXPIRY_MS = 5 * 60 * 1000; // 5 minutes
  for (let i = interactionQueue.length - 1; i >= 0; i--) {
    if (interactionQueue[i].status === 'pending' && now - interactionQueue[i].createdAt > EXPIRY_MS) {
      interactionQueue[i].status = 'expired';
      stats.totalExpired++;
    }
  }

  // Remove completed/expired/failed items
  const toRemove = interactionQueue.filter(
    i => i.status === 'resolved' || i.status === 'expired' || i.status === 'failed'
  );
  for (const item of toRemove) {
    const idx = interactionQueue.indexOf(item);
    if (idx !== -1) interactionQueue.splice(idx, 1);
  }

  // 2. Get pending items sorted by priority
  const pending = interactionQueue
    .filter(i => i.status === 'pending')
    .sort((a, b) => comparePriority(a.priority, b.priority));

  if (pending.length === 0) return 0;

  // 3. Process by priority tier with capacity limits
  let totalProcessed = 0;
  const processed: Record<InteractionPriority, number> = {
    instant: 0, high: 0, normal: 0, low: 0, idle: 0,
  };

  // Build batch of items to process this tick
  const batch: InteractionQueueItem[] = [];
  for (const item of pending) {
    if (processed[item.priority] >= INTERACTIONS_PER_TICK[item.priority]) continue;
    batch.push(item);
    processed[item.priority]++;
  }

  // Process in parallel (vLLM handles batching)
  const results = await Promise.allSettled(
    batch.map(item => processInteraction(item))
  );

  for (const r of results) {
    if (r.status === 'fulfilled') totalProcessed++;
    else console.warn('Interaction processing failed:', r.reason?.message);
  }

  stats.totalProcessed += totalProcessed;
  return totalProcessed;
}

// ════════════════════════════════════════════════════════════
// PROCESS SINGLE INTERACTION
// ════════════════════════════════════════════════════════════

async function processInteraction(item: InteractionQueueItem): Promise<void> {
  const typeDef = INTERACTION_TYPES[item.interactionType];
  if (!typeDef) {
    item.status = 'failed';
    return;
  }

  item.status = 'processing';

  try {
    // Load agent data
    const initiator = await Q.getAgent(item.initiatorId);
    if (!initiator || initiator.status !== 'active') {
      item.status = 'failed';
      return;
    }

    let receiver: Agent | null = null;
    if (item.receiverId) {
      receiver = await Q.getAgent(item.receiverId);
      if (!receiver || receiver.status !== 'active') {
        item.status = 'failed';
        return;
      }
    }

    // Check same-city requirement
    if (typeDef.requireSameCity && receiver && initiator.city !== receiver.city) {
      item.status = 'failed';
      return;
    }

    // Run the interaction chain
    let outcome: InteractionOutcome;

    if (typeDef.dualLLM && receiver) {
      outcome = await runDualLLMInteraction(typeDef, initiator, receiver, item);
    } else if (typeDef.maxTokensPerStep > 0) {
      outcome = await runSingleLLMInteraction(typeDef, initiator, receiver, item);
    } else {
      // Pure rule-based interaction (supplier_restock, lawyer_case_review)
      outcome = await runRuleBasedInteraction(typeDef, initiator, receiver, item);
    }

    // Apply outcome
    await applyOutcome(outcome, item);

    item.outcome = outcome;
    item.status = 'resolved';
    item.resolvedAt = Date.now();
  } catch (err: any) {
    item.retryCount++;
    if (item.retryCount >= item.maxRetries) {
      item.status = 'failed';
      stats.totalFailed++;
    } else {
      item.status = 'pending'; // retry next tick
    }
    console.warn(`Interaction ${item.interactionType} failed:`, err.message);
  }
}

// ════════════════════════════════════════════════════════════
// LLM INTERACTION CHAINS
// ════════════════════════════════════════════════════════════

/**
 * Dual-LLM interaction: both parties get a turn.
 *
 * Step 1: Initiator decides (with memory context)
 * Step 2: Receiver responds (with memory context + initiator's action)
 * Step 3: Parse combined output into game outcome
 */
async function runDualLLMInteraction(
  typeDef: InteractionTypeDef,
  initiator: Agent,
  receiver: Agent,
  item: InteractionQueueItem,
): Promise<InteractionOutcome> {
  // Build memory context for both parties
  const [initiatorMemory, receiverMemory] = await Promise.all([
    buildMemoryBlock(initiator.id, 'agent', buildSituationContext(typeDef, initiator, receiver, item)),
    buildMemoryBlock(receiver.id, 'agent', buildSituationContext(typeDef, receiver, initiator, item)),
  ]);

  // Step 1: Initiator's turn
  const initiatorPrompt = buildInteractionPrompt(
    initiator, receiver, typeDef.initiatorPromptFragment,
    initiatorMemory, item.context, null
  );

  const initiatorResponse = await callInteractionLLM(initiatorPrompt, typeDef.maxTokensPerStep);
  item.stepsCompleted = 1;

  if (!initiatorResponse) {
    return buildFallbackOutcome(typeDef, initiator, receiver, item, 'initiator_llm_failed');
  }

  // Step 2: Receiver's turn (sees initiator's action)
  const receiverPrompt = buildInteractionPrompt(
    receiver, initiator, typeDef.receiverPromptFragment ?? '',
    receiverMemory, item.context, initiatorResponse
  );

  const receiverResponse = await callInteractionLLM(receiverPrompt, typeDef.maxTokensPerStep);
  item.stepsCompleted = 2;

  if (!receiverResponse) {
    return buildFallbackOutcome(typeDef, initiator, receiver, item, 'receiver_llm_failed');
  }

  // Step 3: Parse both responses into game outcome
  return parseInteractionOutcome(
    typeDef, initiator, receiver, item,
    initiatorResponse, receiverResponse
  );
}

/**
 * Single-LLM interaction: only initiator gets LLM, receiver is implicit or absent.
 */
async function runSingleLLMInteraction(
  typeDef: InteractionTypeDef,
  initiator: Agent,
  receiver: Agent | null,
  item: InteractionQueueItem,
): Promise<InteractionOutcome> {
  const memory = await buildMemoryBlock(
    initiator.id, 'agent',
    buildSituationContext(typeDef, initiator, receiver, item)
  );

  const prompt = buildInteractionPrompt(
    initiator, receiver, typeDef.initiatorPromptFragment,
    memory, item.context, null
  );

  const response = await callInteractionLLM(prompt, typeDef.maxTokensPerStep);
  item.stepsCompleted = 1;

  if (!response) {
    return buildFallbackOutcome(typeDef, initiator, receiver, item, 'llm_failed');
  }

  return parseInteractionOutcome(typeDef, initiator, receiver, item, response, null);
}

/**
 * Rule-based interaction: no LLM, pure game logic.
 */
async function runRuleBasedInteraction(
  typeDef: InteractionTypeDef,
  initiator: Agent,
  receiver: Agent | null,
  item: InteractionQueueItem,
): Promise<InteractionOutcome> {
  return buildFallbackOutcome(typeDef, initiator, receiver, item, 'rule_based');
}

// ════════════════════════════════════════════════════════════
// PROMPT BUILDING
// ════════════════════════════════════════════════════════════

function buildSituationContext(
  typeDef: InteractionTypeDef,
  self: Agent,
  other: Agent | null,
  item: InteractionQueueItem,
): string {
  const parts = [
    `Interaction: ${typeDef.label}`,
    `My role: ${self.agent_type} in ${self.city}`,
  ];
  if (other) parts.push(`Other party: ${other.name} (${other.agent_type})`);
  if (item.context.drug_type) parts.push(`Drug: ${item.context.drug_type}`);
  if (item.context.case_id) parts.push(`Case involved`);
  return parts.join('. ');
}

function buildInteractionPrompt(
  self: Agent,
  other: Agent | null,
  taskFragment: string,
  memoryBlock: string,
  context: Record<string, any>,
  otherPartyAction: string | null,
): string {
  const state = self.agent_state ? JSON.parse(self.agent_state) : {};

  const lines: string[] = [];
  lines.push(`You are ${self.name}, a ${self.agent_type} in ${self.city}.`);

  if (self.personality_summary) {
    lines.push(`Personality: ${self.personality_summary.slice(0, 200)}`);
  }

  // Key state info
  const stateSnippets: string[] = [];
  if (state.rank) stateSnippets.push(`rank: ${state.rank}`);
  if (state.territory_strength) stateSnippets.push(`territory: ${state.territory_strength}`);
  if (state.hostility) stateSnippets.push(`hostility: ${state.hostility}`);
  if (state.cover_intact !== undefined) stateSnippets.push(`cover: ${state.cover_intact ? 'intact' : 'blown'}`);
  if (state.loyalty !== undefined) stateSnippets.push(`loyalty: ${state.loyalty}`);
  if (stateSnippets.length > 0) lines.push(`State: ${stateSnippets.join(', ')}`);

  if (other) {
    lines.push(`\nThe other party: ${other.name} (${other.agent_type} in ${other.city})`);
  }

  // Context
  const contextParts: string[] = [];
  if (context.drug_type) contextParts.push(`Drug: ${context.drug_type}`);
  if (context.amount) contextParts.push(`Amount: ${context.amount}`);
  if (context.price) contextParts.push(`Price: $${context.price}`);
  if (context.reason) contextParts.push(`Reason: ${context.reason}`);
  if (context.target_name) contextParts.push(`Target: ${context.target_name}`);
  if (contextParts.length > 0) lines.push(`\nContext: ${contextParts.join(', ')}`);

  // Memory
  if (memoryBlock && memoryBlock !== 'No significant memories yet.') {
    lines.push(`\nYour memories:\n${memoryBlock}`);
  }

  // Other party's action (for receiver in dual-LLM)
  if (otherPartyAction) {
    lines.push(`\n${other?.name ?? 'The other party'} says/does: "${otherPartyAction}"`);
  }

  // Task
  lines.push(`\n${taskFragment}`);
  lines.push('\nRespond in 1-2 sentences. Be concise and in-character.');

  return lines.join('\n');
}

// ════════════════════════════════════════════════════════════
// LLM CALL
// ════════════════════════════════════════════════════════════

async function callInteractionLLM(prompt: string, maxTokens: number): Promise<string | null> {
  stats.llmCalls++;

  try {
    const result = await chatCompletion({
      messages: [
        { role: 'system', content: 'You are a character in a 90s underground crime RPG. Stay in character. Respond concisely.' },
        { role: 'user', content: prompt },
      ],
      max_tokens: maxTokens,
      temperature: INTERACTION_TEMPERATURE,
      top_p: 0.85,
    }, INTERACTION_TIMEOUT_MS);

    if (result.error) {
      stats.llmFailures++;
      return null;
    }

    return result.content?.trim() || null;
  } catch (err: any) {
    stats.llmFailures++;
    return null;
  }
}

// ════════════════════════════════════════════════════════════
// OUTCOME PARSING
// ════════════════════════════════════════════════════════════

/**
 * Parse LLM responses into structured game outcomes.
 * Uses keyword detection + context to determine what happened.
 */
function parseInteractionOutcome(
  typeDef: InteractionTypeDef,
  initiator: Agent,
  receiver: Agent | null,
  item: InteractionQueueItem,
  initiatorResponse: string,
  receiverResponse: string | null,
): InteractionOutcome {
  const combined = `${initiatorResponse} ${receiverResponse ?? ''}`.toLowerCase();
  const outcome: InteractionOutcome = {
    summary: '',
    events: [],
    stateUpdates: [],
    memories: [],
    messages: [],
  };

  switch (item.interactionType) {
    case 'supplier_deal':
      return parseSupplierDealOutcome(initiator, receiver!, item, initiatorResponse, receiverResponse!, combined);

    case 'cop_snitch_intel':
      return parseCopSnitchOutcome(initiator, receiver!, item, initiatorResponse, receiverResponse!, combined);

    case 'boss_crew_order':
      return parseBossCrewOutcome(initiator, receiver!, item, initiatorResponse, receiverResponse!, combined);

    case 'rival_territory':
    case 'crime_boss_clash':
      return parseRivalClashOutcome(initiator, receiver!, item, initiatorResponse, receiverResponse!, combined);

    case 'hitman_contract':
      return parseHitmanContractOutcome(initiator, receiver!, item, initiatorResponse, receiverResponse!, combined);

    case 'snitch_tip':
      return parseSnitchTipOutcome(initiator, receiver!, item, initiatorResponse, receiverResponse!, combined);

    case 'crew_report':
      return parseCrewReportOutcome(initiator, receiver!, item, initiatorResponse, receiverResponse!, combined);

    case 'betrayal_setup':
      return parseBetrayalOutcome(initiator, item, initiatorResponse, combined);

    case 'girlfriend_worry':
    case 'family_pressure':
      return parsePersonalOutcome(initiator, item, initiatorResponse);

    default:
      // Generic outcome
      outcome.summary = `${typeDef.label}: ${initiatorResponse.slice(0, 100)}`;
      outcome.memories.push({
        entityId: initiator.id,
        content: `${typeDef.label}: ${initiatorResponse.slice(0, 200)}`,
        tags: [item.interactionType, 'interaction'],
      });
      return outcome;
  }
}

// ── Outcome Parsers ─────────────────────────────────────

function parseSupplierDealOutcome(
  supplier: Agent, dealer: Agent, item: InteractionQueueItem,
  supplierSays: string, dealerSays: string, combined: string,
): InteractionOutcome {
  const outcome: InteractionOutcome = { summary: '', events: [], stateUpdates: [], memories: [], messages: [] };
  const dealMade = combined.includes('accept') || combined.includes('deal') || combined.includes('agree');
  const refused = combined.includes('refuse') || combined.includes('decline') || combined.includes('no deal');

  if (dealMade) {
    outcome.summary = `${supplier.name} supplied drugs to ${dealer.name}`;
    outcome.events.push({
      type: 'interaction.deal_completed',
      payload: {
        supplier_id: supplier.id,
        dealer_id: dealer.id,
        city: item.city,
        drug_type: item.context.drug_type ?? 'unknown',
      },
      priority: 'normal',
    });
    outcome.memories.push(
      { entityId: supplier.id, content: `Sold product to ${dealer.name}. Business is good.`, tags: ['deal', 'supply', 'success'] },
      { entityId: dealer.id, content: `Got resupplied by ${supplier.name}.`, tags: ['deal', 'restock', 'supply'] },
    );
  } else if (refused) {
    outcome.summary = `Deal between ${supplier.name} and ${dealer.name} fell through`;
    outcome.memories.push(
      { entityId: supplier.id, content: `Deal with ${dealer.name} fell through.`, tags: ['deal', 'failed'] },
      { entityId: dealer.id, content: `Couldn't make a deal with ${supplier.name}.`, tags: ['deal', 'failed'] },
    );
  } else {
    outcome.summary = `${supplier.name} and ${dealer.name} negotiated`;
    outcome.memories.push(
      { entityId: supplier.id, content: `Had a negotiation with ${dealer.name}: ${supplierSays.slice(0, 100)}`, tags: ['negotiation', 'deal'] },
    );
  }

  return outcome;
}

function parseCopSnitchOutcome(
  cop: Agent, snitch: Agent, item: InteractionQueueItem,
  copSays: string, snitchSays: string, combined: string,
): InteractionOutcome {
  const outcome: InteractionOutcome = { summary: '', events: [], stateUpdates: [], memories: [], messages: [] };
  const infoShared = combined.includes('tell') || combined.includes('tip') || combined.includes('info');
  const refused = combined.includes('refuse') || combined.includes('nothing') || combined.includes('don\'t know');
  const falseInfo = combined.includes('false') || combined.includes('lie') || combined.includes('mislead');

  if (infoShared && !refused) {
    const copState = cop.agent_state ? JSON.parse(cop.agent_state) : {};

    if (falseInfo) {
      // Snitch fed false info — may misdirect the investigation
      outcome.summary = `${snitch.name} fed false information to ${cop.name}`;
      outcome.events.push({
        type: 'interaction.false_intel',
        payload: { cop_id: cop.id, snitch_id: snitch.id, city: item.city },
        priority: 'normal',
      });
      // Cop doesn't know it's false — still records it
      if (copState.active_case_target) {
        copState.case_strength = Math.max(0, (copState.case_strength ?? 0) - 3);
        outcome.stateUpdates.push({ agentId: cop.id, updates: copState });
      }
      outcome.memories.push(
        { entityId: cop.id, content: `Got intel from ${snitch.name}. Added to case file.`, tags: ['intel', 'informant'] },
        { entityId: snitch.id, content: `Fed false info to ${cop.name}. Misdirected the investigation.`, tags: ['deception', 'false_intel', 'snitch'] },
      );
    } else {
      // Real intel shared
      outcome.summary = `${snitch.name} shared intel with ${cop.name}`;
      if (copState.active_case_target) {
        copState.case_strength = (copState.case_strength ?? 0) + 5;
        outcome.stateUpdates.push({ agentId: cop.id, updates: copState });
      }
      outcome.events.push({
        type: 'interaction.intel_exchanged',
        payload: { cop_id: cop.id, snitch_id: snitch.id, city: item.city, quality: 'good' },
        priority: 'normal',
      });
      outcome.memories.push(
        { entityId: cop.id, content: `Got reliable intel from ${snitch.name}. Case strengthened.`, tags: ['intel', 'informant', 'case_progress'] },
        { entityId: snitch.id, content: `Gave real info to ${cop.name}. Hope it doesn't come back to bite me.`, tags: ['snitch', 'intel', 'risk'] },
      );
    }
  } else {
    outcome.summary = `${snitch.name} refused to share intel with ${cop.name}`;
    outcome.memories.push(
      { entityId: cop.id, content: `${snitch.name} wouldn't talk. Informant going cold.`, tags: ['informant', 'refused'] },
      { entityId: snitch.id, content: `Refused to give info to ${cop.name}. Too risky right now.`, tags: ['snitch', 'refused', 'self_preservation'] },
    );
  }

  return outcome;
}

function parseBossCrewOutcome(
  boss: Agent, crew: Agent, item: InteractionQueueItem,
  bossSays: string, crewSays: string, combined: string,
): InteractionOutcome {
  const outcome: InteractionOutcome = { summary: '', events: [], stateUpdates: [], memories: [], messages: [] };
  const complied = combined.includes('comply') || combined.includes('yes boss') || combined.includes('on it') || combined.includes('will do');
  const refused = combined.includes('refuse') || combined.includes('no way') || combined.includes('quit');
  const ghosted = combined.includes('ghost') || combined.includes('disappear') || combined.includes('leaving');
  const reluctant = combined.includes('reluctant') || combined.includes('complaint') || combined.includes('but');

  if (ghosted) {
    outcome.summary = `${crew.name} ghosted on ${boss.name}'s order`;
    outcome.events.push({
      type: 'crew.ghosted',
      payload: { crew_id: crew.id, boss_id: boss.id, city: item.city },
      priority: 'high',
    });
    outcome.memories.push(
      { entityId: boss.id, content: `${crew.name} ghosted on me. Can't find them. Unreliable.`, tags: ['crew', 'ghosted', 'betrayal'], isTraumatic: true },
      { entityId: crew.id, content: `I ghosted on ${boss.name}. Had to get out.`, tags: ['crew', 'ghosted', 'escape'] },
    );
  } else if (refused) {
    outcome.summary = `${crew.name} refused ${boss.name}'s order`;
    outcome.events.push({
      type: 'crew.refused_order',
      payload: { crew_id: crew.id, boss_id: boss.id, city: item.city },
      priority: 'normal',
    });
    outcome.memories.push(
      { entityId: boss.id, content: `${crew.name} refused my order. Insubordination.`, tags: ['crew', 'refused', 'discipline'] },
      { entityId: crew.id, content: `Told ${boss.name} no. Stood my ground.`, tags: ['crew', 'refused', 'defiance'] },
    );
  } else if (reluctant) {
    outcome.summary = `${crew.name} reluctantly complied with ${boss.name}`;
    outcome.memories.push(
      { entityId: boss.id, content: `${crew.name} complied but wasn't happy about it.`, tags: ['crew', 'reluctant', 'order'] },
      { entityId: crew.id, content: `Did what ${boss.name} asked, but I'm getting tired of this.`, tags: ['crew', 'reluctant', 'grievance'] },
    );
  } else if (complied) {
    outcome.summary = `${crew.name} carried out ${boss.name}'s order`;
    outcome.memories.push(
      { entityId: boss.id, content: `${crew.name} handled the task. Reliable.`, tags: ['crew', 'order', 'success'] },
      { entityId: crew.id, content: `Carried out ${boss.name}'s orders.`, tags: ['crew', 'order', 'duty'] },
    );
  } else {
    outcome.summary = `${boss.name} gave orders to ${crew.name}`;
    outcome.memories.push(
      { entityId: boss.id, content: `Gave orders to ${crew.name}: ${bossSays.slice(0, 80)}`, tags: ['crew', 'order'] },
    );
  }

  return outcome;
}

function parseRivalClashOutcome(
  agentA: Agent, agentB: Agent, item: InteractionQueueItem,
  aSays: string, bSays: string, combined: string,
): InteractionOutcome {
  const outcome: InteractionOutcome = { summary: '', events: [], stateUpdates: [], memories: [], messages: [] };
  const fight = combined.includes('fight') || combined.includes('attack') || combined.includes('escalate');
  const submit = combined.includes('submit') || combined.includes('back off') || combined.includes('retreat');
  const negotiate = combined.includes('negotiate') || combined.includes('split') || combined.includes('share');

  if (fight) {
    outcome.summary = `Turf war between ${agentA.name} and ${agentB.name}`;
    outcome.events.push({
      type: 'interaction.turf_war',
      payload: {
        agent_a_id: agentA.id, agent_b_id: agentB.id,
        city: item.city, violence: true,
      },
      priority: 'high',
      energy: 0.8,
    });
    outcome.memories.push(
      { entityId: agentA.id, content: `Got into it with ${agentB.name} over territory. Things got violent.`, tags: ['territory', 'violence', 'rival'], isTraumatic: true },
      { entityId: agentB.id, content: `Turf war with ${agentA.name}. Blood was spilled.`, tags: ['territory', 'violence', 'rival'], isTraumatic: true },
    );
  } else if (submit) {
    const submitter = bSays.toLowerCase().includes('submit') || bSays.toLowerCase().includes('back off') ? agentB : agentA;
    const winner = submitter.id === agentA.id ? agentB : agentA;
    outcome.summary = `${submitter.name} backed down from ${winner.name}`;
    outcome.events.push({
      type: 'interaction.territory_conceded',
      payload: {
        winner_id: winner.id, loser_id: submitter.id,
        city: item.city,
      },
      priority: 'normal',
    });
    outcome.memories.push(
      { entityId: winner.id, content: `${submitter.name} backed down. This turf is mine.`, tags: ['territory', 'dominance', 'victory'] },
      { entityId: submitter.id, content: `Had to back down from ${winner.name}. Not strong enough yet.`, tags: ['territory', 'submission', 'humiliation'] },
    );
  } else if (negotiate) {
    outcome.summary = `${agentA.name} and ${agentB.name} negotiated territory`;
    outcome.events.push({
      type: 'interaction.territory_negotiated',
      payload: { agent_a_id: agentA.id, agent_b_id: agentB.id, city: item.city },
      priority: 'normal',
    });
    outcome.memories.push(
      { entityId: agentA.id, content: `Worked out a territory arrangement with ${agentB.name}.`, tags: ['territory', 'negotiation', 'peace'] },
      { entityId: agentB.id, content: `Split territory with ${agentA.name}. Truce for now.`, tags: ['territory', 'negotiation', 'truce'] },
    );
  } else {
    outcome.summary = `${agentA.name} and ${agentB.name} had a tense standoff`;
    outcome.memories.push(
      { entityId: agentA.id, content: `Standoff with ${agentB.name}. Nothing resolved.`, tags: ['territory', 'tension'] },
    );
  }

  return outcome;
}

function parseHitmanContractOutcome(
  orderer: Agent, hitman: Agent, item: InteractionQueueItem,
  ordererSays: string, hitmanSays: string, combined: string,
): InteractionOutcome {
  const outcome: InteractionOutcome = { summary: '', events: [], stateUpdates: [], memories: [], messages: [] };
  const accepted = combined.includes('accept') || combined.includes('contract taken') || combined.includes('consider it done');
  const refused = combined.includes('refuse') || combined.includes('pass') || combined.includes('too dangerous');

  if (accepted) {
    outcome.summary = `${hitman.name} accepted a contract from ${orderer.name}`;
    const hitmanState = hitman.agent_state ? JSON.parse(hitman.agent_state) : {};
    hitmanState.active_contract = {
      orderer_id: orderer.id,
      target_id: item.context.target_id ?? null,
      accepted_at: Date.now(),
    };
    outcome.stateUpdates.push({ agentId: hitman.id, updates: hitmanState });
    outcome.events.push({
      type: 'interaction.contract_accepted',
      payload: {
        hitman_id: hitman.id, orderer_id: orderer.id,
        target_id: item.context.target_id, city: item.city,
      },
      priority: 'high',
    });
    outcome.memories.push(
      { entityId: orderer.id, content: `Hired ${hitman.name} for a contract. It's in motion.`, tags: ['hit', 'contract', 'ordered'] },
      { entityId: hitman.id, content: `Took a contract from ${orderer.name}. Target identified.`, tags: ['hit', 'contract', 'accepted'] },
    );
  } else {
    outcome.summary = `${hitman.name} refused contract from ${orderer.name}`;
    outcome.memories.push(
      { entityId: orderer.id, content: `${hitman.name} refused the contract. Need to find someone else.`, tags: ['hit', 'refused'] },
      { entityId: hitman.id, content: `Turned down a contract from ${orderer.name}. Wasn't worth the risk.`, tags: ['hit', 'refused', 'judgment'] },
    );
  }

  return outcome;
}

function parseSnitchTipOutcome(
  snitch: Agent, cop: Agent, item: InteractionQueueItem,
  snitchSays: string, copSays: string, combined: string,
): InteractionOutcome {
  const outcome: InteractionOutcome = { summary: '', events: [], stateUpdates: [], memories: [], messages: [] };
  const bought = combined.includes('buy') || combined.includes('pay') || combined.includes('deal');
  const dismissed = combined.includes('dismiss') || combined.includes('useless') || combined.includes('garbage');

  if (bought) {
    outcome.summary = `${cop.name} bought intel from ${snitch.name}`;
    const copState = cop.agent_state ? JSON.parse(cop.agent_state) : {};
    if (copState.active_case_target) {
      copState.case_strength = (copState.case_strength ?? 0) + 3;
      outcome.stateUpdates.push({ agentId: cop.id, updates: copState });
    }
    outcome.events.push({
      type: 'agent.action.info_sold',
      payload: {
        snitch_id: snitch.id, cop_id: cop.id,
        city: item.city, info_value: 'medium',
      },
      priority: 'normal',
    });
    outcome.memories.push(
      { entityId: snitch.id, content: `Sold a tip to ${cop.name}. Got paid.`, tags: ['snitch', 'tip', 'payment'] },
      { entityId: cop.id, content: `Paid ${snitch.name} for a tip. Following up.`, tags: ['intel', 'informant', 'paid'] },
    );
  } else {
    outcome.summary = `${cop.name} dismissed ${snitch.name}'s tip`;
    outcome.memories.push(
      { entityId: snitch.id, content: `${cop.name} didn't want my information.`, tags: ['snitch', 'rejected'] },
      { entityId: cop.id, content: `${snitch.name}'s tip was useless.`, tags: ['informant', 'dismissed'] },
    );
  }

  return outcome;
}

function parseCrewReportOutcome(
  crew: Agent, boss: Agent, item: InteractionQueueItem,
  crewSays: string, bossSays: string, combined: string,
): InteractionOutcome {
  const outcome: InteractionOutcome = { summary: '', events: [], stateUpdates: [], memories: [], messages: [] };
  const rewarded = combined.includes('reward') || combined.includes('bonus') || combined.includes('good work');
  const reprimanded = combined.includes('reprimand') || combined.includes('disappointed') || combined.includes('fire');

  if (rewarded) {
    outcome.summary = `${boss.name} rewarded ${crew.name} for good work`;
    outcome.memories.push(
      { entityId: crew.id, content: `${boss.name} was pleased with my work. Got rewarded.`, tags: ['crew', 'reward', 'loyalty'] },
      { entityId: boss.id, content: `${crew.name} did well. Rewarded them.`, tags: ['crew', 'management', 'reward'] },
    );
  } else if (reprimanded) {
    outcome.summary = `${boss.name} reprimanded ${crew.name}`;
    outcome.memories.push(
      { entityId: crew.id, content: `${boss.name} wasn't happy. Got chewed out.`, tags: ['crew', 'reprimand', 'grievance'] },
      { entityId: boss.id, content: `Had to discipline ${crew.name}. Not performing.`, tags: ['crew', 'discipline'] },
    );
  } else {
    outcome.summary = `${crew.name} reported to ${boss.name}`;
    outcome.memories.push(
      { entityId: crew.id, content: `Checked in with ${boss.name}: ${crewSays.slice(0, 80)}`, tags: ['crew', 'report'] },
    );
  }

  return outcome;
}

function parseBetrayalOutcome(
  agent: Agent, item: InteractionQueueItem,
  response: string, combined: string,
): InteractionOutcome {
  const outcome: InteractionOutcome = { summary: '', events: [], stateUpdates: [], memories: [], messages: [] };
  const betrays = combined.includes('betray') || combined.includes('flip') || combined.includes('turn on');
  const staysLoyal = combined.includes('loyal') || combined.includes('stay') || combined.includes('can\'t do it');

  if (betrays) {
    outcome.summary = `${agent.name} is planning a betrayal`;
    outcome.events.push({
      type: 'interaction.betrayal_planned',
      payload: {
        agent_id: agent.id, agent_type: agent.agent_type,
        city: item.city,
        target_id: item.context.target_id ?? null,
      },
      priority: 'high',
      energy: 0.7,
    });
    outcome.memories.push({
      entityId: agent.id,
      content: `I've decided to betray. The grievances are too much. Planning my move.`,
      tags: ['betrayal', 'planning', 'decision'],
      isTraumatic: true,
    });
  } else {
    outcome.summary = `${agent.name} considered betrayal but stayed loyal`;
    outcome.memories.push({
      entityId: agent.id,
      content: `Thought about flipping but decided against it. For now.`,
      tags: ['loyalty', 'internal', 'doubt'],
    });
  }

  return outcome;
}

function parsePersonalOutcome(
  agent: Agent, item: InteractionQueueItem, response: string,
): InteractionOutcome {
  const outcome: InteractionOutcome = { summary: '', events: [], stateUpdates: [], memories: [], messages: [] };
  const playerId = item.context.player_id;

  outcome.summary = `${agent.name} expressed concern`;
  if (playerId) {
    outcome.messages.push({
      fromId: agent.id,
      toId: playerId,
      content: response.slice(0, 300),
    });
  }
  outcome.memories.push({
    entityId: agent.id,
    content: `Reached out about my concerns: ${response.slice(0, 100)}`,
    tags: [agent.agent_type, 'concern', 'personal'],
  });

  return outcome;
}

// ════════════════════════════════════════════════════════════
// FALLBACK (rule-based outcomes when LLM unavailable)
// ════════════════════════════════════════════════════════════

function buildFallbackOutcome(
  typeDef: InteractionTypeDef,
  initiator: Agent,
  receiver: Agent | null,
  item: InteractionQueueItem,
  reason: string,
): InteractionOutcome {
  const outcome: InteractionOutcome = { summary: '', events: [], stateUpdates: [], memories: [], messages: [] };

  switch (item.interactionType) {
    case 'supplier_deal':
      // Default: deal happens at standard terms
      outcome.summary = `${initiator.name} supplied ${receiver?.name ?? 'unknown'} (rule-based)`;
      outcome.events.push({
        type: 'interaction.deal_completed',
        payload: { supplier_id: initiator.id, dealer_id: receiver?.id, city: item.city, rule_based: true },
        priority: 'normal',
      });
      break;

    case 'cop_snitch_intel':
      // Default: snitch shares mediocre intel
      outcome.summary = `${receiver?.name ?? 'snitch'} shared routine intel with ${initiator.name}`;
      break;

    case 'boss_crew_order':
      // Default: crew complies
      outcome.summary = `${receiver?.name ?? 'crew'} followed ${initiator.name}'s orders`;
      break;

    case 'rival_territory':
    case 'crime_boss_clash':
      // Default: tense standoff, no resolution
      outcome.summary = `Standoff between ${initiator.name} and ${receiver?.name ?? 'rival'}`;
      break;

    case 'supplier_restock':
      // Rule-based: supplier restocks inventory
      outcome.summary = `${initiator.name} restocked inventory`;
      break;

    case 'lawyer_case_review':
      outcome.summary = `${initiator.name} reviewed active cases`;
      break;

    default:
      outcome.summary = `${typeDef.label} resolved (${reason})`;
      break;
  }

  // Always create a memory for the initiator
  outcome.memories.push({
    entityId: initiator.id,
    content: outcome.summary,
    tags: [item.interactionType, 'interaction', reason === 'rule_based' ? 'routine' : 'fallback'],
  });

  return outcome;
}

// ════════════════════════════════════════════════════════════
// APPLY OUTCOME
// ════════════════════════════════════════════════════════════

async function applyOutcome(outcome: InteractionOutcome, item: InteractionQueueItem): Promise<void> {
  // 1. Dispatch events
  for (const evt of outcome.events) {
    await Q.dispatchEvent(evt.type, evt.payload, {
      priority: evt.priority ?? 'normal',
      energy: evt.energy ?? 0.5,
    });
  }

  // 2. Apply state updates
  for (const update of outcome.stateUpdates) {
    await Q.updateAgentState(update.agentId, update.updates);
  }

  // 3. Record memories
  for (const mem of outcome.memories) {
    if (mem.isTraumatic) {
      await recordTrauma(mem.entityId, item.receiverId ?? 'system', mem.content, mem.tags);
    } else {
      await recordGameMemory(mem.entityId, item.receiverId ?? 'system', item.interactionType, mem.content, mem.tags);
    }
  }

  // 4. Send messages
  for (const msg of outcome.messages) {
    await Q.sendMessage(msg.fromId, 'agent', msg.toId, 'player', msg.content);
  }
}

// ════════════════════════════════════════════════════════════
// INTERACTION TRIGGERS (called from agent scheduler)
// ════════════════════════════════════════════════════════════

/**
 * Evaluate whether an agent should initiate an interaction this tick.
 * Called from the agent scheduler after the agent's own action.
 * Returns the number of interactions enqueued.
 */
export async function evaluateAgentInteractions(agent: Agent): Promise<number> {
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
  let enqueued = 0;

  switch (agent.agent_type) {
    case 'cop': {
      // Cops seek out snitches for intel
      if (state.active_case_target && Math.random() < 0.15) {
        const snitches = await Q.getAgentsByArchetypeInCity('snitch', agent.city ?? '');
        const activeSnitches = snitches.filter(s => s.status === 'active');
        if (activeSnitches.length > 0) {
          const snitch = activeSnitches[Math.floor(Math.random() * activeSnitches.length)];
          enqueueInteraction('cop_snitch_intel', agent.id, snitch.id, agent.city ?? '', {
            case_target: state.active_case_target,
            case_strength: state.case_strength ?? 0,
          });
          enqueued++;
        }
      }
      break;
    }

    case 'supplier': {
      // Suppliers proactively seek deals with crime bosses
      if (Math.random() < 0.10) {
        const rivals = await Q.getAgentsByArchetypeInCity('crime_boss', agent.city ?? '');
        const activeRivals = rivals.filter(r => r.status === 'active');
        if (activeRivals.length > 0) {
          const dealer = activeRivals[Math.floor(Math.random() * activeRivals.length)];
          enqueueInteraction('supplier_deal', agent.id, dealer.id, agent.city ?? '', {
            drug_type: state.drug_focus ?? 'ecstasy',
          });
          enqueued++;
        }
      }
      break;
    }

    case 'crime_boss': {
      // Rivals clash over territory
      if ((state.hostility ?? 0) > 40 && Math.random() < 0.12) {
        const otherRivals = await Q.getAgentsByArchetypeInCity('crime_boss', agent.city ?? '');
        const targets = otherRivals.filter(r => r.id !== agent.id && r.status === 'active');
        if (targets.length > 0) {
          const target = targets[Math.floor(Math.random() * targets.length)];
          enqueueInteraction('rival_territory', agent.id, target.id, agent.city ?? '', {
            territory_strength: state.territory_strength ?? 0,
          });
          enqueued++;
        }
      }

      // Bosses give orders to crew
      if (Math.random() < 0.08) {
        const crew = await Q.getAgentsByArchetypeInCity('crew_member', agent.city ?? '');
        const activeCrew = crew.filter(c => c.status === 'active');
        if (activeCrew.length > 0) {
          const member = activeCrew[Math.floor(Math.random() * activeCrew.length)];
          enqueueInteraction('boss_crew_order', agent.id, member.id, agent.city ?? '', {
            task: 'patrol',
          });
          enqueued++;
        }
      }
      break;
    }

    case 'snitch': {
      // Snitches proactively approach cops with tips
      if (state.cover_intact !== false && Math.random() < 0.10) {
        const cops = await Q.getAgentsByArchetypeInCity('cop', agent.city ?? '');
        const activeCops = cops.filter(c => c.status === 'active');
        if (activeCops.length > 0) {
          const cop = activeCops[Math.floor(Math.random() * activeCops.length)];
          enqueueInteraction('snitch_tip', agent.id, cop.id, agent.city ?? '');
          enqueued++;
        }
      }
      break;
    }

    case 'crew_member': {
      // Crew reports to boss periodically
      if (Math.random() < 0.05) {
        // Find their boss (crime_boss or supplier in same city)
        const bosses = [
          ...(await Q.getAgentsByArchetypeInCity('crime_boss', agent.city ?? '')),
          ...(await Q.getAgentsByArchetypeInCity('supplier', agent.city ?? '')),
        ].filter(b => b.status === 'active');
        if (bosses.length > 0) {
          const boss = bosses[Math.floor(Math.random() * bosses.length)];
          enqueueInteraction('crew_report', agent.id, boss.id, agent.city ?? '');
          enqueued++;
        }
      }

      // Crew considers betrayal when grievances are high
      if ((state.grievance ?? 0) > 60 && Math.random() < 0.05) {
        enqueueInteraction('betrayal_setup', agent.id, null, agent.city ?? '', {
          grievance: state.grievance,
          loyalty: state.loyalty ?? 50,
        });
        enqueued++;
      }
      break;
    }

    case 'girlfriend': {
      // Girlfriend worries when partner's heat is high
      if (Math.random() < 0.06) {
        const playerId = agent.primary_player_id;
        if (playerId) {
          const player = await Q.getPlayer(playerId);
          if (player && player.heat > 50) {
            enqueueInteraction('girlfriend_worry', agent.id, null, agent.city ?? '', {
              player_id: playerId,
              player_heat: player.heat,
            });
            enqueued++;
          }
        }
      }
      break;
    }

    case 'family': {
      if (Math.random() < 0.04) {
        const playerId = agent.primary_player_id;
        if (playerId) {
          enqueueInteraction('family_pressure', agent.id, null, agent.city ?? '', {
            player_id: playerId,
          });
          enqueued++;
        }
      }
      break;
    }

    case 'chemical_supplier':
    case 'corrupt_vet':
    case 'corrupt_doctor': {
      // Production suppliers seek buyers
      if (Math.random() < 0.08) {
        const buyers = [
          ...(await Q.getAgentsByArchetypeInCity('supplier', agent.city ?? '')),
          ...(await Q.getAgentsByArchetypeInCity('crime_boss', agent.city ?? '')),
        ].filter(b => b.status === 'active');
        if (buyers.length > 0) {
          const buyer = buyers[Math.floor(Math.random() * buyers.length)];
          enqueueInteraction('production_supply', agent.id, buyer.id, agent.city ?? '');
          enqueued++;
        }
      }
      break;
    }
  }

  return enqueued;
}

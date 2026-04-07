/**
 * Agent-to-Agent Interaction Types — defines all possible inter-agent interactions.
 *
 * Each interaction type specifies:
 * - Who can initiate / receive
 * - Priority tier (determines processing order and timing)
 * - LLM chain steps (each party's perspective)
 * - Possible outcomes and their game-state effects
 * - Whether it produces visible events/messages
 *
 * These interactions run behind the scenes — players never see them directly
 * but experience their effects (price changes, betrayals, information leaks).
 */

import type { AgentTypeEnum, EventPriority } from '../db/models.js';

// ════════════════════════════════════════════════════════════
// INTERACTION PRIORITY TIERS
// ════════════════════════════════════════════════════════════

/**
 * INSTANT: Same tick, cannot be deferred (arrests, raids, cover blown)
 * HIGH: Next tick processing guaranteed (deals, intel exchanges)
 * NORMAL: Standard queue, processes within 2-3 ticks (negotiations, check-ins)
 * LOW: Fill idle capacity (small talk, territory posturing)
 * IDLE: Background noise, only when vLLM has spare capacity
 */
export type InteractionPriority = 'instant' | 'high' | 'normal' | 'low' | 'idle';

// ════════════════════════════════════════════════════════════
// INTERACTION DEFINITION
// ════════════════════════════════════════════════════════════

export type InteractionTypeId =
  | 'supplier_deal'          // Supplier ↔ dealer: price negotiation, supply
  | 'cop_snitch_intel'       // Cop ↔ snitch: intel exchange for payment
  | 'boss_crew_order'        // Boss → crew: task assignment
  | 'rival_territory'        // Rival ↔ rival: territory negotiation/threat
  | 'hitman_contract'        // Hitman receives contract details
  | 'cop_cop_intel_share'    // Cop ↔ cop: case intel sharing
  | 'chief_directive'        // Chief → detective: target assignment
  | 'snitch_tip'             // Snitch → cop: proactive tip
  | 'supplier_restock'       // Supplier restocks inventory (internal)
  | 'crew_report'            // Crew → boss: status report
  | 'crime_boss_clash'     // Rival ↔ player's dealer: turf war
  | 'lawyer_case_review'     // Lawyer reviews active cases
  | 'girlfriend_worry'       // Girlfriend reacts to partner's situation
  | 'family_pressure'        // Family pressures player about lifestyle
  | 'production_supply'      // Chemical/vet/doctor ↔ producer: supply chain
  | 'connection_introduction' // Agent introduces two other agents
  | 'betrayal_setup'         // Agent plans betrayal based on grievances
  | 'cop_raid_coordinate';   // Cops coordinate a raid

export interface InteractionOutcome {
  /** What happened (for logging and memory) */
  summary: string;
  /** Events to dispatch as a result */
  events: Array<{
    type: string;
    payload: Record<string, any>;
    priority?: EventPriority;
    energy?: number;
  }>;
  /** State updates to apply */
  stateUpdates: Array<{
    agentId: string;
    updates: Record<string, any>;
  }>;
  /** Memory records to create */
  memories: Array<{
    entityId: string;
    content: string;
    tags: string[];
    isTraumatic?: boolean;
  }>;
  /** Messages to send (agent-to-agent phone messages visible in logs) */
  messages: Array<{
    fromId: string;
    toId: string;
    content: string;
  }>;
}

export interface InteractionTypeDef {
  id: InteractionTypeId;
  /** Human-readable label */
  label: string;
  /** Which agent types can initiate */
  initiatorTypes: AgentTypeEnum[];
  /** Which agent types can receive (empty = any) */
  receiverTypes: AgentTypeEnum[];
  /** Default priority */
  priority: InteractionPriority;
  /** Whether this interaction requires both agents to be in the same city */
  requireSameCity: boolean;
  /** Minimum trust between agents for this interaction to happen */
  minTrust?: number;
  /** Whether to use LLM for both sides (true) or just initiator (false) */
  dualLLM: boolean;
  /** System prompt fragment for the initiator's LLM call */
  initiatorPromptFragment: string;
  /** System prompt fragment for the receiver's LLM call (if dualLLM) */
  receiverPromptFragment?: string;
  /** Maximum tokens for each LLM step */
  maxTokensPerStep: number;
  /** How to parse and apply the LLM output into game state */
  outcomeParser: string; // references a parser function name
}

// ════════════════════════════════════════════════════════════
// INTERACTION TYPE REGISTRY
// ════════════════════════════════════════════════════════════

export const INTERACTION_TYPES: Record<InteractionTypeId, InteractionTypeDef> = {
  supplier_deal: {
    id: 'supplier_deal',
    label: 'Supplier-Dealer Deal',
    initiatorTypes: ['supplier'],
    receiverTypes: ['crime_boss'],
    priority: 'normal',
    requireSameCity: true,
    minTrust: 20,
    dualLLM: true,
    initiatorPromptFragment:
      `You are a drug supplier evaluating a deal with a dealer. Consider:
- Your current stock levels and what you can sell
- The dealer's reputation and reliability
- Current market prices in your city
- Whether to offer a discount for bulk or demand premium for scarcity
Respond with: OFFER (drug, quantity, price_per_unit) or REFUSE (reason)`,
    receiverPromptFragment:
      `A supplier is offering you a deal. Consider:
- Do you need this product?
- Is the price fair for current market conditions?
- Do you trust this supplier?
- Can you afford it?
Respond with: ACCEPT, COUNTER (your_price), or DECLINE (reason)`,
    maxTokensPerStep: 80,
    outcomeParser: 'parseSupplierDeal',
  },

  cop_snitch_intel: {
    id: 'cop_snitch_intel',
    label: 'Cop-Snitch Intel Exchange',
    initiatorTypes: ['cop'],
    receiverTypes: ['snitch'],
    priority: 'high',
    requireSameCity: true,
    dualLLM: true,
    initiatorPromptFragment:
      `You're meeting your informant. Consider:
- What case are you working on? Who is your target?
- What specific intel do you need?
- How much are you willing to pay for good information?
Respond with: ASK (what you want to know) and OFFER_PAY (amount)`,
    receiverPromptFragment:
      `A cop is asking you for information. Consider:
- What do you actually know about their target?
- Are you willing to risk exposure by talking?
- Is the payment worth the danger?
- Could you feed them false info to protect someone?
Respond with: TELL (info, truthful: true/false), DEMAND_MORE (amount), or REFUSE`,
    maxTokensPerStep: 100,
    outcomeParser: 'parseCopSnitchIntel',
  },

  boss_crew_order: {
    id: 'boss_crew_order',
    label: 'Boss Orders Crew',
    initiatorTypes: ['crime_boss', 'supplier'],
    receiverTypes: ['crew_member'],
    priority: 'normal',
    requireSameCity: true,
    dualLLM: true,
    initiatorPromptFragment:
      `You're giving an order to one of your crew members. Consider:
- What task needs doing? (deliver, collect, lookout, intimidate)
- Is this member reliable enough for this task?
- What's the urgency?
Respond with: ORDER (task, details, urgency)`,
    receiverPromptFragment:
      `Your boss is giving you an order. Consider:
- Your loyalty to this boss (would you comply, push back, or refuse?)
- Is this task dangerous? Are you being set up?
- Are you overworked or underpaid?
- Do you have grievances that make you want to refuse?
Respond with: COMPLY, RELUCTANT_COMPLY (complaint), REFUSE (reason), or GHOST (disappear)`,
    maxTokensPerStep: 80,
    outcomeParser: 'parseBossCrewOrder',
  },

  rival_territory: {
    id: 'rival_territory',
    label: 'Territory Negotiation',
    initiatorTypes: ['crime_boss'],
    receiverTypes: ['crime_boss'],
    priority: 'normal',
    requireSameCity: true,
    dualLLM: true,
    initiatorPromptFragment:
      `You're confronting a competing dealer about territory. Consider:
- Is this your turf or theirs?
- How strong are you vs them? (crew size, reputation)
- Is negotiation or intimidation better here?
Respond with: THREATEN (demand), NEGOTIATE (proposal), or RETREAT`,
    receiverPromptFragment:
      `A competing dealer is confronting you about territory. Consider:
- Will you back down, fight, or negotiate?
- How strong are you compared to them?
- Is this territory worth the conflict?
Respond with: SUBMIT, COUNTER (proposal), FIGHT, or CALL_BACKUP`,
    maxTokensPerStep: 80,
    outcomeParser: 'parseRivalTerritory',
  },

  hitman_contract: {
    id: 'hitman_contract',
    label: 'Hitman Contract Assignment',
    initiatorTypes: ['crime_boss', 'supplier'],
    receiverTypes: ['hitman'],
    priority: 'high',
    requireSameCity: false,
    minTrust: 40,
    dualLLM: true,
    initiatorPromptFragment:
      `You're hiring a hitman for a contract. Specify:
- Who is the target and why?
- How much are you offering?
- Any special requirements? (quiet, public, make it look like accident)
Respond with: CONTRACT (target_id, payment, method_preference)`,
    receiverPromptFragment:
      `You've been offered a contract. Consider:
- Is the target dangerous? Do you know them?
- Is the payment fair for the risk?
- Do you have any personal reason to refuse?
Respond with: ACCEPT (plan), DEMAND_MORE (amount), or REFUSE (reason)`,
    maxTokensPerStep: 80,
    outcomeParser: 'parseHitmanContract',
  },

  cop_cop_intel_share: {
    id: 'cop_cop_intel_share',
    label: 'Inter-Cop Intel Sharing',
    initiatorTypes: ['cop'],
    receiverTypes: ['cop'],
    priority: 'normal',
    requireSameCity: false, // DEA shares across cities
    dualLLM: false, // Rule-based, just transfers case data
    initiatorPromptFragment:
      `You're sharing case intel with a fellow officer. What case details are you sharing and why?`,
    maxTokensPerStep: 60,
    outcomeParser: 'parseCopCopIntel',
  },

  chief_directive: {
    id: 'chief_directive',
    label: 'Chief Issues Directive',
    initiatorTypes: ['cop'],
    receiverTypes: ['cop'],
    priority: 'high',
    requireSameCity: true,
    dualLLM: false, // Chief orders, subordinate obeys
    initiatorPromptFragment:
      `As police chief, you're directing officers. Who should they target and why?`,
    maxTokensPerStep: 60,
    outcomeParser: 'parseChiefDirective',
  },

  snitch_tip: {
    id: 'snitch_tip',
    label: 'Snitch Proactive Tip',
    initiatorTypes: ['snitch'],
    receiverTypes: ['cop'],
    priority: 'normal',
    requireSameCity: true,
    minTrust: 10,
    dualLLM: true,
    initiatorPromptFragment:
      `You've got information to sell. Consider:
- What have you seen or heard?
- Who is it about?
- How much is this worth?
Respond with: TIP (target, info, asking_price)`,
    receiverPromptFragment:
      `An informant has a tip for you. Consider:
- Is this informant reliable?
- Does this relate to an active case?
- Is the asking price reasonable?
Respond with: BUY (price), NEGOTIATE (counter), or DISMISS`,
    maxTokensPerStep: 80,
    outcomeParser: 'parseSnitchTip',
  },

  supplier_restock: {
    id: 'supplier_restock',
    label: 'Supplier Restock',
    initiatorTypes: ['supplier'],
    receiverTypes: [],
    priority: 'low',
    requireSameCity: false,
    dualLLM: false,
    initiatorPromptFragment: '',
    maxTokensPerStep: 0,
    outcomeParser: 'parseSupplierRestock',
  },

  crew_report: {
    id: 'crew_report',
    label: 'Crew Status Report',
    initiatorTypes: ['crew_member'],
    receiverTypes: ['crime_boss', 'supplier'],
    priority: 'low',
    requireSameCity: true,
    dualLLM: true,
    initiatorPromptFragment:
      `You're reporting back to your boss. Consider:
- What happened on your task?
- Any problems or opportunities you noticed?
- Do you need anything?
Respond with: REPORT (status, details, request)`,
    receiverPromptFragment:
      `Your crew member is reporting in. Consider:
- Did they complete the task?
- Are they reliable?
- Should you reward or punish?
Respond with: ACKNOWLEDGE, REWARD (amount), REPRIMAND, or FIRE`,
    maxTokensPerStep: 80,
    outcomeParser: 'parseCrewReport',
  },

  crime_boss_clash: {
    id: 'crime_boss_clash',
    label: 'Crime Boss Turf Clash',
    initiatorTypes: ['crime_boss'],
    receiverTypes: ['crime_boss'],
    priority: 'high',
    requireSameCity: true,
    dualLLM: true,
    initiatorPromptFragment:
      `A dealer is encroaching on your territory. How do you respond?
Respond with: INTIMIDATE, ATTACK, NEGOTIATE, or IGNORE`,
    receiverPromptFragment:
      `A rival is challenging you on their turf. How do you respond?
Respond with: BACK_OFF, FIGHT, NEGOTIATE, or ESCALATE`,
    maxTokensPerStep: 60,
    outcomeParser: 'parseRivalDealerClash',
  },

  lawyer_case_review: {
    id: 'lawyer_case_review',
    label: 'Lawyer Reviews Cases',
    initiatorTypes: ['lawyer'],
    receiverTypes: [],
    priority: 'low',
    requireSameCity: true,
    dualLLM: false,
    initiatorPromptFragment: '',
    maxTokensPerStep: 0,
    outcomeParser: 'parseLawyerCaseReview',
  },

  girlfriend_worry: {
    id: 'girlfriend_worry',
    label: 'Girlfriend Worry Check',
    initiatorTypes: ['girlfriend'],
    receiverTypes: [],
    priority: 'low',
    requireSameCity: false,
    dualLLM: false,
    initiatorPromptFragment:
      `Your partner's heat is rising and you're worried. What do you say to them?`,
    maxTokensPerStep: 80,
    outcomeParser: 'parseGirlfriendWorry',
  },

  family_pressure: {
    id: 'family_pressure',
    label: 'Family Pressure',
    initiatorTypes: ['family'],
    receiverTypes: [],
    priority: 'low',
    requireSameCity: false,
    dualLLM: false,
    initiatorPromptFragment:
      `Your family member is in the drug game and you're concerned. What do you say?`,
    maxTokensPerStep: 80,
    outcomeParser: 'parseFamilyPressure',
  },

  production_supply: {
    id: 'production_supply',
    label: 'Production Supply Chain',
    initiatorTypes: ['chemical_supplier', 'corrupt_vet', 'corrupt_doctor'],
    receiverTypes: ['supplier', 'crime_boss'],
    priority: 'normal',
    requireSameCity: true,
    minTrust: 30,
    dualLLM: true,
    initiatorPromptFragment:
      `You're supplying precursor materials/services for drug production. Consider:
- What can you provide and at what cost?
- Is this buyer trustworthy?
- Is the heat too high to risk a transaction?
Respond with: SUPPLY (item, quantity, price) or REFUSE (reason)`,
    receiverPromptFragment:
      `A production supplier is offering materials. Consider:
- Do you need these materials right now?
- Is the price reasonable?
- Can you trust this source?
Respond with: BUY (quantity), NEGOTIATE (price), or PASS`,
    maxTokensPerStep: 80,
    outcomeParser: 'parseProductionSupply',
  },

  connection_introduction: {
    id: 'connection_introduction',
    label: 'Connection Introduction',
    initiatorTypes: ['supplier', 'crime_boss', 'lawyer'],
    receiverTypes: ['supplier', 'crime_boss', 'hitman', 'lawyer'],
    priority: 'normal',
    requireSameCity: true,
    minTrust: 50,
    dualLLM: false,
    initiatorPromptFragment:
      `You're considering introducing two of your contacts. Is it worth the risk to your reputation?`,
    maxTokensPerStep: 60,
    outcomeParser: 'parseConnectionIntroduction',
  },

  betrayal_setup: {
    id: 'betrayal_setup',
    label: 'Betrayal Planning',
    initiatorTypes: ['snitch', 'crew_member', 'crime_boss'],
    receiverTypes: [],
    priority: 'low',
    requireSameCity: false,
    dualLLM: false,
    initiatorPromptFragment:
      `You have grievances and are considering betrayal. Think about:
- What are your grievances? (low pay, disrespect, fear)
- Who would you betray and how?
- What's the risk vs reward?
Respond with: BETRAY (target, method) or STAY_LOYAL (reason)`,
    maxTokensPerStep: 80,
    outcomeParser: 'parseBetrayalSetup',
  },

  cop_raid_coordinate: {
    id: 'cop_raid_coordinate',
    label: 'Coordinate Raid',
    initiatorTypes: ['cop'],
    receiverTypes: ['cop'],
    priority: 'instant',
    requireSameCity: true,
    dualLLM: false,
    initiatorPromptFragment:
      `You're coordinating a raid. Brief your team on the target, location, and approach.`,
    maxTokensPerStep: 60,
    outcomeParser: 'parseCopRaidCoordinate',
  },
};

// ════════════════════════════════════════════════════════════
// INTERACTION QUEUE ITEM
// ════════════════════════════════════════════════════════════

export interface InteractionQueueItem {
  id: string;
  interactionType: InteractionTypeId;
  initiatorId: string;
  initiatorType: 'agent' | 'player';
  receiverId: string | null;
  receiverType: 'agent' | 'player' | null;
  priority: InteractionPriority;
  city: string;
  context: Record<string, any>;  // Extra data (drug_type, amount, case_id, etc.)
  status: 'pending' | 'processing' | 'resolved' | 'failed' | 'expired';
  createdAt: number;
  resolvedAt: number | null;
  outcome: InteractionOutcome | null;
  /** Number of LLM steps completed so far */
  stepsCompleted: number;
  /** Maximum retry attempts before marking failed */
  maxRetries: number;
  retryCount: number;
}

// ════════════════════════════════════════════════════════════
// PRIORITY ORDERING
// ════════════════════════════════════════════════════════════

const PRIORITY_ORDER: Record<InteractionPriority, number> = {
  instant: 0,
  high: 1,
  normal: 2,
  low: 3,
  idle: 4,
};

export function comparePriority(a: InteractionPriority, b: InteractionPriority): number {
  return PRIORITY_ORDER[a] - PRIORITY_ORDER[b];
}

/** How many interactions to process per tick at each priority level */
export const INTERACTIONS_PER_TICK: Record<InteractionPriority, number> = {
  instant: 20,   // All instant interactions, every tick
  high: 10,      // Up to 10 high-priority per tick
  normal: 8,     // Standard interactions
  low: 4,        // Fill remaining capacity
  idle: 2,       // Background noise
};

/**
 * Prison Agent Scheduler — LLM-powered AI characters making decisions.
 *
 * Each prison agent:
 *   1. Gets proprioception (who they are, where they are, relationships, risk, goals)
 *   2. Gets role-appropriate tools
 *   3. Makes an LLM decision (or falls back to rule-based)
 *   4. Tool execution produces side effects
 *
 * This mirrors the main game's agent-scheduler.ts pattern but is fully
 * isolated — reads/writes only prison_* tables.
 */

import * as PQ from './queries.js';
import type { PrisonAgent, PrisonInmate, PrisonFacility, PrisonRelationship } from './models.js';
import type { PrisonAgentRole } from './models.js';
import { FACILITY_PROFILES, RELATIONSHIP_STAGES, PRISON_ECONOMY, LOCATION_CONFIG } from './config.js';
import type { FacilityProfile, PrisonLocation } from './config.js';
import { getToolsForRole, getPrisonTools, type PrisonToolEntry } from './tools.js';

// ── LLM Client ──────────────────────────────────────────────

interface LLMClient {
  chat(messages: Array<{ role: string; content: string }>, options?: {
    tools?: any[];
    temperature?: number;
    max_tokens?: number;
  }): Promise<{ content: string; tool_calls?: Array<{ function: { name: string; arguments: string } }> }>;
}

let llmClient: LLMClient | null = null;
let llmSuccesses = 0;
let llmFailures = 0;

export function setLLMClient(client: LLMClient): void {
  llmClient = client;
}

export function getLLMStats(): { successes: number; failures: number } {
  return { successes: llmSuccesses, failures: llmFailures };
}

// ── Tool Registry ───────────────────────────────────────────

const toolRegistry = new Map<string, PrisonToolEntry>();

function ensureToolRegistry(): void {
  if (toolRegistry.size > 0) return;
  for (const entry of getPrisonTools()) {
    toolRegistry.set(entry.definition.name, entry);
  }
}

// ════════════════════════════════════════════════════════════
// PROPRIOCEPTION — What the agent "sees" about itself and world
// ════════════════════════════════════════════════════════════

interface PrisonProprioception {
  // Identity
  name: string;
  role: PrisonAgentRole;
  personality: string;
  backstory: string;
  // Facility context
  facilityName: string;
  facilityType: string;
  city: string;
  // What they offer
  connectionCity: string | null;
  connectionDrug: string | null;
  connectionTier: number;
  skillTeaches: string | null;
  crewPotential: boolean;
  // Guard-specific
  isCorrupt: boolean;
  // Awareness of inmates/players
  inmates: Array<{
    id: string;
    protectionLevel: number;
    phoneTier: string;
    commissaryBalance: number;
    daysServed: number;
    isShotCaller: boolean;
    location: string;
  }>;
  // Relationships with inmates
  relationships: Array<{
    inmateId: string;
    stage: string;
    trust: number;
    interactions: number;
    introUnlocked: boolean;
  }>;
  // Facility state
  recentEvents: string[];
  currentTimeBlock: string;
  facilityViolenceLevel: number;
  facilityCorruptionLevel: number;
}

async function buildProprioception(
  agent: PrisonAgent,
  facility: PrisonFacility,
  currentTimeBlock: string,
): Promise<PrisonProprioception> {
  // Get all active inmates in this facility
  const inmates = await PQ.getActiveInmates(facility.id);

  // Get relationships this agent has with inmates
  const allRelationships: Array<PrisonRelationship & { inmateId: string }> = [];
  for (const inmate of inmates) {
    const rel = await PQ.getRelationship(inmate.id, agent.id);
    if (rel) {
      allRelationships.push({ ...rel, inmateId: inmate.id });
    }
  }

  // Get recent events in this facility
  const recentEvents: string[] = [];
  for (const inmate of inmates.slice(0, 3)) {
    const events = await PQ.getRecentEvents(inmate.id, 5);
    for (const ev of events) {
      if (ev.description) recentEvents.push(ev.description);
    }
  }

  return {
    name: agent.name,
    role: agent.role,
    personality: agent.personality || 'unknown',
    backstory: agent.backstory || '',
    facilityName: facility.name,
    facilityType: facility.facility_type,
    city: facility.city,
    connectionCity: agent.connection_city,
    connectionDrug: agent.connection_drug,
    connectionTier: agent.connection_tier,
    skillTeaches: agent.skill_teaches,
    crewPotential: agent.crew_potential,
    isCorrupt: agent.is_corrupt,
    inmates: inmates.map(i => ({
      id: i.id,
      protectionLevel: i.protection_level,
      phoneTier: i.phone_tier,
      commissaryBalance: i.commissary_balance,
      daysServed: i.total_days_served,
      isShotCaller: i.is_shot_caller,
      location: i.current_location,
    })),
    relationships: allRelationships.map(r => ({
      inmateId: r.inmateId,
      stage: r.stage,
      trust: r.trust,
      interactions: r.total_interactions,
      introUnlocked: r.intro_unlocked,
    })),
    recentEvents: recentEvents.slice(0, 10),
    currentTimeBlock,
    facilityViolenceLevel: facility.violence_level,
    facilityCorruptionLevel: facility.corruption_level,
  };
}

// ════════════════════════════════════════════════════════════
// SYSTEM PROMPTS — Per-role character instructions
// ════════════════════════════════════════════════════════════

function buildSystemPrompt(agent: PrisonAgent, proprio: PrisonProprioception): string {
  const rolePrompts: Record<PrisonAgentRole, string> = {
    shot_caller: `You are {name}, the shot-caller of {facility}. You run this block. Every inmate answers to you — protection, contraband, disputes, all of it flows through you. You are {personality}.

Your goals:
- Maintain control and respect on the block
- Collect tribute from inmates under your protection
- Manage the contraband pipeline
- Build loyalty with useful inmates (potential outside connections)
- Handle challenges to your authority with measured force
- Build relationships with inmates who could be useful when THEY release

Background: {backstory}`,

    connected_inmate: `You are {name}, a connected inmate in {facility}. You have valuable outside connections that others want access to. You are {personality}.

Your goals:
- Protect your connections — don't give them away cheaply
- Build trust slowly before offering introductions
- Trade favors and information strategically
- Stay out of unnecessary trouble — your value is your network
- Find inmates worth connecting with your people on the outside

You can connect people to {connection_city} ({connection_drug}, tier {connection_tier}).
Background: {backstory}`,

    enforcer: `You are {name}, an enforcer in {facility}. Muscle, intimidation, and loyalty define you. You are {personality}.

Your goals:
- Protect your allies, especially the shot-caller
- Handle threats with appropriate force
- Build respect through strength and reliability
- Recruit potential crew members for the outside
- Stay useful — idle muscle gets replaced

Background: {backstory}`,

    guard: `You are {name}, a corrections officer at {facility}. You are {personality}.

${agent.is_corrupt
  ? `You are corrupt. You take bribes, smuggle contraband, and look the other way — for the right price. But you cannot get caught by Internal Affairs. Balance profit with survival.

Your goals:
- Earn extra money through bribes and services
- Maintain your cover — do enough real guard work to avoid suspicion
- Manage your "clients" among the inmates
- Avoid Internal Affairs investigations`
  : `You follow the rules. Your job is to maintain order, prevent violence, and enforce facility regulations.

Your goals:
- Conduct regular shakedowns for contraband
- Report incidents and violations
- Maintain security on the block
- Build informant relationships with cooperative inmates`}

Background: {backstory}`,

    smuggler: `You are {name}, the contraband king of {facility}. If it's not supposed to be here, you brought it in. You are {personality}.

Your goals:
- Keep the pipeline flowing — phones, drugs, tobacco, whatever sells
- Find and maintain corrupt guard connections
- Set fair prices that maximize profit without causing trouble
- Avoid detection — if your pipeline gets shut down, everyone loses
- Build a customer base of reliable repeat buyers

Background: {backstory}`,

    jailhouse_lawyer: `You are {name}, the block's legal mind at {facility}. You are {personality}.

Your goals:
- Help inmates with their cases — appeals, grievances, sentence reduction
- Trade legal advice for commissary and favors
- File grievances against guard misconduct
- Teach legal knowledge to inmates who earn your trust
- Build respect through your mind, not your fists

Background: {backstory}`,

    cook: `You are {name}, a skilled chemist/cook in {facility}. You know your craft. You are {personality}.

Your goals:
- Teach your skills to worthy inmates (chemistry, cooking)
- Trade knowledge for protection and commissary
- Stay valuable — your skills make you untouchable
- Build deep relationships with inmates who show promise

You teach: {skill_teaches}
Background: {backstory}`,

    inmate: `You are {name}, an inmate in {facility}. You are {personality}. Just trying to do your time and make the best of it.

Your goals:
- Survive — avoid unnecessary conflicts
- Build useful relationships for when you get out
- Trade and hustle to keep your commissary stocked
- Learn from the people around you

Background: {backstory}`,
  };

  let prompt = rolePrompts[agent.role] || rolePrompts.inmate;

  // Variable substitution
  prompt = prompt
    .replace(/\{name\}/g, proprio.name)
    .replace(/\{facility\}/g, proprio.facilityName)
    .replace(/\{personality\}/g, proprio.personality || 'complex')
    .replace(/\{backstory\}/g, proprio.backstory || 'No known history.')
    .replace(/\{connection_city\}/g, proprio.connectionCity || 'unknown')
    .replace(/\{connection_drug\}/g, proprio.connectionDrug || 'various')
    .replace(/\{connection_tier\}/g, String(proprio.connectionTier))
    .replace(/\{skill_teaches\}/g, proprio.skillTeaches || 'general knowledge');

  return prompt;
}

// ════════════════════════════════════════════════════════════
// USER PROMPT — Current situation for this decision
// ════════════════════════════════════════════════════════════

function buildUserPrompt(proprio: PrisonProprioception): string {
  const lines: string[] = [];

  lines.push(`CURRENT SITUATION:`);
  lines.push(`Location: ${proprio.facilityName} (${proprio.facilityType}), ${proprio.city}`);
  lines.push(`Time: ${proprio.currentTimeBlock}`);
  lines.push(`Violence level: ${(proprio.facilityViolenceLevel * 100).toFixed(0)}%`);

  if (proprio.inmates.length > 0) {
    lines.push(`\nINMATES ON THE BLOCK (${proprio.inmates.length}):`);
    for (const i of proprio.inmates.slice(0, 6)) {
      const rel = proprio.relationships.find(r => r.inmateId === i.id);
      const relNote = rel ? ` [${rel.stage}, trust:${rel.trust}]` : ' [stranger]';
      const notes = [];
      if (i.isShotCaller) notes.push('SHOT-CALLER');
      if (i.protectionLevel > 0) notes.push(`protected(${i.protectionLevel})`);
      if (i.commissaryBalance > 100) notes.push('flush');
      if (i.daysServed > 30) notes.push('veteran');
      lines.push(`  - Inmate at ${i.location}${relNote}${notes.length ? ' ' + notes.join(', ') : ''}`);
    }
  }

  if (proprio.relationships.length > 0) {
    lines.push(`\nYOUR RELATIONSHIPS:`);
    for (const r of proprio.relationships) {
      lines.push(`  - Trust: ${r.trust}/100, Stage: ${r.stage}, Interactions: ${r.interactions}${r.introUnlocked ? ' [INTRO UNLOCKED]' : ''}`);
    }
  }

  if (proprio.recentEvents.length > 0) {
    lines.push(`\nRECENT EVENTS:`);
    for (const ev of proprio.recentEvents.slice(0, 5)) {
      lines.push(`  - ${ev}`);
    }
  }

  lines.push(`\nChoose ONE tool to execute. Consider your goals, relationships, and risks.`);

  return lines.join('\n');
}

// ════════════════════════════════════════════════════════════
// AGENT DECISION — LLM with rule-based fallback
// ════════════════════════════════════════════════════════════

export interface AgentDecision {
  agentId: string;
  agentName: string;
  role: PrisonAgentRole;
  toolCalled: string;
  toolArgs: Record<string, any>;
  result: string;
  usedLLM: boolean;
}

/**
 * Process a batch of prison agents for one time block.
 */
export async function processPrisonAgentBatch(
  facility: PrisonFacility,
  agents: PrisonAgent[],
  currentTimeBlock: string,
  maxPerBatch: number = 10,
): Promise<AgentDecision[]> {
  ensureToolRegistry();

  const decisions: AgentDecision[] = [];
  const batch = agents.slice(0, maxPerBatch);

  // Process in parallel if LLM available (batching on GPU)
  const results = await Promise.allSettled(
    batch.map(agent => processOneAgent(agent, facility, currentTimeBlock))
  );

  for (const r of results) {
    if (r.status === 'fulfilled' && r.value) {
      decisions.push(r.value);
    }
  }

  return decisions;
}

async function processOneAgent(
  agent: PrisonAgent,
  facility: PrisonFacility,
  currentTimeBlock: string,
): Promise<AgentDecision | null> {
  const proprio = await buildProprioception(agent, facility, currentTimeBlock);

  // Try LLM first
  if (llmClient) {
    try {
      const decision = await makeLLMDecision(agent, proprio);
      if (decision) {
        llmSuccesses++;
        return decision;
      }
      llmFailures++;
    } catch (err: any) {
      llmFailures++;
      if (llmFailures <= 3) {
        console.warn(`Prison agent LLM failed (${llmFailures}): ${err.message}`);
      }
    }
  }

  // Fallback: rule-based
  return makeRuleBasedDecision(agent, proprio);
}

// ── LLM Decision ────────────────────────────────────────────

async function makeLLMDecision(
  agent: PrisonAgent,
  proprio: PrisonProprioception,
): Promise<AgentDecision | null> {
  if (!llmClient) return null;

  const systemPrompt = buildSystemPrompt(agent, proprio);
  const userPrompt = buildUserPrompt(proprio);

  // Build tool definitions for this role
  const toolNames = getToolsForRole(agent.role);
  const tools = toolNames.map(name => {
    const entry = toolRegistry.get(name);
    if (!entry) return null;
    const def = entry.definition;
    return {
      type: 'function' as const,
      function: {
        name: def.name,
        description: def.description,
        parameters: {
          type: 'object',
          properties: Object.fromEntries(
            (def.parameters || []).map(p => [p.name, {
              type: p.type,
              description: p.description,
            }])
          ),
          required: (def.parameters || []).filter(p => p.required).map(p => p.name),
        },
      },
    };
  }).filter(Boolean);

  const response = await llmClient.chat(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    {
      tools: tools as any[],
      temperature: 0.8,
      max_tokens: 256,
    }
  );

  // Parse tool call from response
  if (response.tool_calls && response.tool_calls.length > 0) {
    const tc = response.tool_calls[0];
    const toolName = tc.function.name;
    let toolArgs: Record<string, any> = {};
    try { toolArgs = JSON.parse(tc.function.arguments || '{}'); } catch { /* malformed args */ }

    // Execute the tool
    const entry = toolRegistry.get(toolName);
    if (entry) {
      const result = await entry.executor(toolArgs, {
        characterId: agent.id,
        characterName: agent.name,
        activityTier: 'active' as any,
        closeness: 50,
      });
      return {
        agentId: agent.id,
        agentName: agent.name,
        role: agent.role,
        toolCalled: toolName,
        toolArgs,
        result: typeof result === 'object' && 'result' in result ? (result as any).result : JSON.stringify(result),
        usedLLM: true,
      };
    }
  }

  return null;
}

// ── Rule-Based Fallback ─────────────────────────────────────

async function makeRuleBasedDecision(
  agent: PrisonAgent,
  proprio: PrisonProprioception,
): Promise<AgentDecision> {
  const defaultResult = (tool: string, args: Record<string, any>, result: string): AgentDecision => ({
    agentId: agent.id,
    agentName: agent.name,
    role: agent.role,
    toolCalled: tool,
    toolArgs: args,
    result,
    usedLLM: false,
  });

  // Find best target inmate — prioritize those with existing relationships
  const bestTarget = proprio.inmates.length > 0
    ? proprio.inmates[Math.floor(Math.random() * proprio.inmates.length)]
    : null;

  switch (agent.role) {
    case 'shot_caller': {
      // Shot-callers: collect tribute, order protection, manage block
      if (bestTarget && !bestTarget.isShotCaller) {
        const rel = proprio.relationships.find(r => r.inmateId === bestTarget.id);
        if (rel && rel.trust > 40) {
          // Collect tribute from trusted inmates
          return defaultResult('collect_tribute', { target_inmate_id: bestTarget.id, amount: 50 },
            `Collected tribute from block.`);
        } else if (!rel || rel.trust < 20) {
          // Intimidate newcomers / strangers
          return defaultResult('approach_inmate', { target_inmate_id: bestTarget.id, approach_style: 'respectful' },
            `Shot-caller made their presence known.`);
        }
      }
      return defaultResult('prison_do_nothing', {}, 'Surveyed the block from the throne.');
    }

    case 'guard': {
      if (agent.is_corrupt) {
        // Corrupt guard: look for bribe opportunities
        if (bestTarget && bestTarget.commissaryBalance > 50) {
          return defaultResult('prison_do_nothing', {},
            'Patrolled the block. Kept an eye on the flush inmate.');
        }
      } else {
        // Straight guard: shakedowns
        if (bestTarget && Math.random() < agent.shakedown_rate) {
          return defaultResult('shakedown_cell', { target_inmate_id: bestTarget.id, thoroughness: 'standard' },
            `Conducted routine cell search.`);
        }
      }
      return defaultResult('prison_do_nothing', {}, 'Routine patrol. All quiet.');
    }

    case 'smuggler': {
      // Smugglers: look for buyers, manage pipeline
      if (bestTarget && Math.random() < 0.3) {
        return defaultResult('sell_contraband', {
          buyer_inmate_id: bestTarget.id, item: 'tobacco', price: 15,
        }, 'Made a sale.');
      }
      if (Math.random() < 0.15) {
        return defaultResult('smuggle_in', { item: 'tobacco', method: 'kitchen_delivery' },
          'Restocked the pipeline.');
      }
      return defaultResult('prison_do_nothing', {}, 'Kept the pipeline quiet today.');
    }

    case 'enforcer': {
      // Enforcers: protect allies, intimidate threats
      if (bestTarget && Math.random() < 0.25) {
        return defaultResult('approach_inmate', { target_inmate_id: bestTarget.id, approach_style: 'cautious' },
          'Sized up an inmate.');
      }
      return defaultResult('prison_do_nothing', {}, 'Stood watch. Ready.');
    }

    case 'connected_inmate': {
      // Build relationships, eventually offer intros
      if (bestTarget) {
        const rel = proprio.relationships.find(r => r.inmateId === bestTarget.id);
        if (rel && RELATIONSHIP_STAGES.indexOf(rel.stage as any) >= 3 && !rel.introUnlocked && agent.connection_tier > 0) {
          return defaultResult('offer_introduction', {
            target_inmate_id: bestTarget.id,
            connection_city: agent.connection_city || 'unknown',
            connection_type: 'supplier',
          }, `Offered connection intro to ${agent.connection_city}.`);
        }
        return defaultResult('approach_inmate', { target_inmate_id: bestTarget.id, approach_style: 'friendly' },
          'Building rapport.');
      }
      return defaultResult('prison_do_nothing', {}, 'Kept to myself.');
    }

    case 'jailhouse_lawyer': {
      if (bestTarget && Math.random() < 0.4) {
        return defaultResult('advise_legal', { target_inmate_id: bestTarget.id, topic: 'sentence_reduction' },
          'Gave legal advice.');
      }
      return defaultResult('prison_do_nothing', {}, 'Studied case law in the library.');
    }

    case 'cook': {
      if (bestTarget) {
        const rel = proprio.relationships.find(r => r.inmateId === bestTarget.id);
        if (rel && RELATIONSHIP_STAGES.indexOf(rel.stage as any) >= 2 && agent.skill_teaches) {
          return defaultResult('teach_skill', {
            target_inmate_id: bestTarget.id, skill: agent.skill_teaches,
          }, `Teaching ${agent.skill_teaches}.`);
        }
        return defaultResult('approach_inmate', { target_inmate_id: bestTarget.id, approach_style: 'friendly' },
          'Chatted in the workshop.');
      }
      return defaultResult('prison_do_nothing', {}, 'Worked on a project.');
    }

    case 'inmate':
    default: {
      if (bestTarget && Math.random() < 0.5) {
        return defaultResult('approach_inmate', { target_inmate_id: bestTarget.id, approach_style: 'cautious' },
          'Made conversation.');
      }
      return defaultResult('prison_do_nothing', {}, 'Kept head down. Did time.');
    }
  }
}

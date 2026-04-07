/**
 * AI Message Response System — generates NPC replies to player messages.
 *
 * When a player sends a message to an agent, the event processor picks up
 * the `agent.action.message` event and routes it here. The responder:
 *   1. Runs the Universal Response Gate (power gap + relationship = should respond?)
 *   2. If gated out → message goes unanswered (left on read)
 *   3. If approved with delay → schedules response for later ticks
 *   4. Tries LLM via engine.chatWith() for rich, contextual responses
 *   5. Falls back to rule-based keyword matching if LLM is unavailable
 *
 * The Response Gate applies universally:
 *   - Low-level stranger → high-level supplier = left on read
 *   - Same-level rival = cold but responsive
 *   - Partner = fast, eager response
 *   - Companion → boss = always instant
 *
 * Response timing is now DYNAMIC based on power gap and relationship:
 *   - Eager (partner, below you): 1 tick (~30s)
 *   - Normal (same level, neutral): 2 ticks (~1 min)
 *   - Slow (above you, stranger): 8-24 ticks (~4-12 min)
 */

import type { Engine } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';
import type { Agent, Player } from '../db/models.js';
import { sanitizeForPrompt } from '../sim/sanitize.js';
import { evaluateResponseGate } from '../engine/response-gate.js';

let engineRef: Engine | null = null;

export function setEngine(engine: Engine): void {
  engineRef = engine;
}

export function getEngine(): Engine | null {
  return engineRef;
}

// ── Scheduled Response Queue (in-memory, delays 30s - 16min) ──

interface ScheduledResponse {
  fireAtMs: number;
  agentId: string;
  playerId: string;
  playerMessage: string;
  tonePrompt: string;
}

const scheduledResponses: ScheduledResponse[] = [];

/**
 * Process any scheduled responses that are ready to fire.
 * Called from the tick loop (every 30s).
 */
export async function processScheduledResponses(): Promise<number> {
  const now = Date.now();
  let fired = 0;

  // Find ready responses
  while (scheduledResponses.length > 0 && scheduledResponses[0].fireAtMs <= now) {
    const sr = scheduledResponses.shift()!;
    try {
      await generateResponseImmediate(sr.agentId, sr.playerId, sr.playerMessage, sr.tonePrompt);
      fired++;
    } catch (err: any) {
      console.error(`[messages] Scheduled response failed for agent ${sr.agentId}:`, err.message);
    }
  }

  if (fired > 0) {
    console.log(`[messages] Fired ${fired} scheduled responses (${scheduledResponses.length} remaining)`);
  }
  return fired;
}

/**
 * Generate and send an AI response to a player's message.
 * Called by the event processor when handling `agent.action.message` events.
 *
 * Now runs through the Universal Response Gate first:
 * - Checks power gap + relationship to decide if the agent responds at all
 * - Calculates delay (how long before they bother replying)
 * - Calculates tone (eager, cold, dismissive, etc.)
 */
export async function generateAgentResponse(
  agentId: string,
  playerId: string,
  playerMessage: string,
): Promise<string | null> {
  // ── Run Response Gate ──
  const gate = await evaluateResponseGate(playerId, 'player', agentId, 'agent');

  if (!gate.shouldRespond) {
    console.log(`[messages] LEFT ON READ: agent ${agentId} ignoring player ${playerId} (${gate.reason})`);
    return null;
  }

  // If delay > 1 tick, schedule for later
  if (gate.delayTicks > 1) {
    const delayMs = gate.delayTicks * 30_000; // 30s per tick
    const fireAt = Date.now() + delayMs;

    // Insert in sorted order
    const entry: ScheduledResponse = {
      fireAtMs: fireAt,
      agentId,
      playerId,
      playerMessage,
      tonePrompt: gate.tonePrompt,
    };
    const insertIdx = scheduledResponses.findIndex(s => s.fireAtMs > fireAt);
    if (insertIdx === -1) scheduledResponses.push(entry);
    else scheduledResponses.splice(insertIdx, 0, entry);

    console.log(`[messages] DELAYED: agent ${agentId} will respond to ${playerId} in ${gate.delayTicks} ticks (tone: ${gate.tone}, ${gate.reason})`);
    return null; // response will fire later
  }

  // Immediate response (delay ≤ 1)
  console.log(`[messages] RESPONDING: agent ${agentId} → ${playerId} (tone: ${gate.tone}, ${gate.reason})`);
  return generateResponseImmediate(agentId, playerId, playerMessage, gate.tonePrompt);
}

/**
 * Generate response immediately (no gate check — already passed).
 * Used for both immediate and scheduled responses.
 */
async function generateResponseImmediate(
  agentId: string,
  playerId: string,
  playerMessage: string,
  tonePrompt?: string,
): Promise<string | null> {
  const agent = await Q.getAgent(agentId);
  if (!agent || agent.status !== 'active') return null;

  const player = await Q.getPlayer(playerId);
  if (!player) return null;

  // Sanitize player message before sending to LLM (prompt injection defense)
  const safeMessage = sanitizeForPrompt(playerMessage, 500);

  // Try LLM first — inject tone into the prompt
  if (engineRef) {
    try {
      // If we have a tone prompt, prepend it to shape the LLM's response style
      const promptMessage = tonePrompt
        ? `[TONE: ${tonePrompt}]\n\nPlayer message: ${safeMessage}`
        : safeMessage;

      const result = await engineRef.chatWith(agentId, promptMessage, playerId);
      if (result?.content) {
        await Q.sendMessage(agentId, 'agent', playerId, 'player', result.content);
        console.log(`[messages] LLM response: ${agent.agent_type} (${agent.name}) → player ${player.street_name ?? player.username}`);
        // Girlfriend SMS conversations build fondness
        if (agent.agent_type === 'girlfriend') {
          try {
            const { addFondness } = await import('../engine/girlfriend-fondness.js');
            const { GIRLFRIEND_FONDNESS } = await import('../config/girlfriend.js');
            await addFondness(agentId, playerId, GIRLFRIEND_FONDNESS.gains.conversation);
          } catch { /* fondness is non-critical */ }
        }
        return result.content;
      }
    } catch (err: any) {
      console.warn(`LLM chat failed for ${agentId}, falling back to rules:`, err.message);
    }
  }

  // Fallback: rule-based keyword matching
  const response = await generateRuleBasedResponse(agentId, playerId, safeMessage, agent, player);
  if (response) {
    console.log(`[messages] rule-based response: ${agent.agent_type} (${agent.name}) → player ${player.street_name ?? player.username}`);
    // Girlfriend SMS conversations build fondness (rule-based too)
    if (agent.agent_type === 'girlfriend') {
      try {
        const { addFondness } = await import('../engine/girlfriend-fondness.js');
        const { GIRLFRIEND_FONDNESS } = await import('../config/girlfriend.js');
        await addFondness(agentId, playerId, GIRLFRIEND_FONDNESS.gains.conversation);
      } catch { /* fondness is non-critical */ }
    }
  }
  return response;
}

// ── Rule-Based Fallback ──────────────────────────────────

async function generateRuleBasedResponse(
  agentId: string,
  playerId: string,
  playerMessage: string,
  agent: Agent,
  player: Player,
): Promise<string | null> {
  const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  // Tier-aware response depth for suppliers and crime bosses
  let connectionTier = 1;
  if (agent.agent_type === 'supplier' || agent.agent_type === 'crime_boss') {
    try {
      const conns = await Q.getConnectionsByAgent(agent.id);
      const playerConn = conns.find(c => c.player_id === playerId);
      connectionTier = playerConn?.tier ?? 1;
    } catch {}
  }

  let response: string;
  switch (agent.agent_type) {
    case 'supplier':
      response = generateSupplierResponse(agent, player, state, playerMessage, connectionTier);
      break;
    case 'cop':
      response = generateCopResponse(agent, player, state, playerMessage);
      break;
    case 'crime_boss':
      response = generateRivalResponse(agent, player, state, playerMessage, connectionTier);
      break;
    case 'girlfriend':
      response = generateGirlfriendResponse(agent, player, state, playerMessage);
      break;
    case 'lawyer':
      response = generateLawyerResponse(agent, player, state, playerMessage);
      break;
    case 'companion':
      response = generateCompanionResponse(agent, player, state, playerMessage);
      break;
    case 'crew_member':
      response = generateCrewResponse(agent, player, state, playerMessage);
      break;
    case 'family':
      response = generateFamilyResponse(agent, player, state, playerMessage);
      break;
    case 'snitch':
      response = generateSnitchResponse(agent, player, state, playerMessage);
      break;
    case 'hitman':
      response = generateHitmanResponse(agent, player, state, playerMessage);
      break;
    case 'chemical_supplier':
      response = generateChemicalSupplierResponse(agent, player, state, playerMessage);
      break;
    case 'corrupt_vet':
      response = generateCorruptVetResponse(agent, player, state, playerMessage);
      break;
    case 'corrupt_doctor':
      response = generateCorruptDoctorResponse(agent, player, state, playerMessage);
      break;
    default:
      response = "...";
      break;
  }

  await Q.sendMessage(agentId, 'agent', playerId, 'player', response);
  return response;
}

// ── Response Generators (per agent type) ───────────────────

function generateSupplierResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string, tier: number = 1): string {
  const drugFocus = state.drug_focus ?? 'product';
  const lower = msg.toLowerCase();

  if (lower.includes('buy') || lower.includes('order') || lower.includes('need') || lower.includes('re-up')) {
    if (player.heat >= 50) {
      if (tier >= 4) return `You know I look out for you, but right now you're radioactive. Lay low, let it cool, then we talk.`;
      return `Nah. You're too hot right now. Cops all over you. Come back when things cool down.`;
    }
    if (tier >= 4) return `Say less. I got ${drugFocus} ready for you — premium stuff. Same place, I'll be there.`;
    if (tier >= 3) return `I got ${drugFocus}. You been solid, so I'll make sure you're taken care of. Same spot.`;
    if (tier >= 2) return `I got ${drugFocus}. You know the price. Same spot, same rules. Don't bring heat.`;
    return `I don't know you like that yet. Small orders only. Prove yourself first.`;
  }

  if (lower.includes('price') || lower.includes('how much') || lower.includes('cost')) {
    if (tier >= 4) return `For you? Best price I can do. You've earned it. Let me know what you need.`;
    if (tier >= 3) return `Prices are fair. You keep moving volume, I keep looking out. That's how this works.`;
    return `Prices are what they are. You want better numbers, prove yourself. Volume and reliability — that's how you move up.`;
  }

  if (lower.includes('hello') || lower.includes('hey') || lower.includes('yo') || lower.includes('what up')) {
    if (tier >= 4) return `What's good, fam? You need anything, just say the word.`;
    if (tier >= 3) return `Yo. What you need?`;
    return `Yeah. You need something or what?`;
  }

  if (lower.includes('tier') || lower.includes('upgrade') || lower.includes('better price')) {
    if (tier >= 4) return `You already at the top with me. I'll put you on to some people who can expand your operation.`;
    return `You want better access? Keep buying consistent, keep your heat down, don't bring drama. I'll talk to my people when you're ready.`;
  }

  if (tier >= 4) return `Hit me anytime. You know I got you.`;
  if (tier >= 3) return `We're good. You need something, reach out.`;
  if (tier >= 2) return `Keep it short on the phone. You need product, you know where to find me.`;
  return `Don't blow up my phone unless you're buying.`;
}

function generateCopResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string): string {
  return `This number is not accepting messages.`;
}

function generateRivalResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string, tier: number = 1): string {
  const hostility = state.hostility ?? 30;
  const lower = msg.toLowerCase();

  if (hostility > 60) {
    if (tier >= 3) return `We go back, but you're pushing it. Stay off my blocks or we got a real problem.`;
    return `Stay off my blocks. Last warning.`;
  }

  if (lower.includes('territory') || lower.includes('turf') || lower.includes('block')) {
    if (tier >= 3) return `Look, we both eat out here. Just stay in your lane and we're good.`;
    return `My corners, my rules. You got a problem with that, we can settle it.`;
  }

  if (lower.includes('truce') || lower.includes('peace') || lower.includes('deal')) {
    if (hostility > 40) {
      if (tier >= 3) return `You burned me before. But... I'm listening. Make it good.`;
      return `After what you pulled? Nah. We're past talking.`;
    }
    if (tier >= 3) return `Yeah, I'm open to it. We'd both make more money working together than beefing.`;
    return `Maybe. What's in it for me?`;
  }

  if (tier >= 3) return `What's up? You need something or just checking in?`;
  return `What you want? I ain't got time for small talk.`;
}

function generateGirlfriendResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string): string {
  const lower = msg.toLowerCase();
  const loyalty = agent.loyalty_to_player;

  if (player.heat >= 60) {
    return `Baby I'm scared. The cops came by asking about you. You need to stop this.`;
  }

  if (lower.includes('love') || lower.includes('miss') || lower.includes('baby')) {
    if (loyalty < 30) {
      return `Don't "baby" me. You're never around and when you are, you're paranoid.`;
    }
    return `I miss you too. When are you coming home? I worry about you.`;
  }

  if (lower.includes('money') || lower.includes('shopping') || lower.includes('gift')) {
    return `That's sweet but I'd rather have you here safe than any gift.`;
  }

  if (player.status === 'in_jail') {
    return `I can't believe this happened. Do you need bail money? I'm trying to stay strong.`;
  }

  return `Hey. Be careful out there, ok? Call me when you can.`;
}

function generateLawyerResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string): string {
  const lower = msg.toLowerCase();
  const tier = state.lawyer_tier ?? 1;

  if (lower.includes('case') || lower.includes('arrest') || lower.includes('bail') || lower.includes('trial')) {
    if (player.status === 'in_jail') {
      return `I've reviewed your case. The prosecution's evidence is ${tier >= 2 ? 'manageable' : 'concerning'}. We should discuss your options. My fee is non-negotiable.`;
    }
    return `You don't have any active cases right now. Let's keep it that way. But if something comes up, call me first. Don't talk to cops.`;
  }

  if (lower.includes('heat') || lower.includes('cops') || lower.includes('investigation')) {
    return `I can make some calls, get some heat off you. But it's going to cost. Professional services aren't free.`;
  }

  return `I'm available if you need legal counsel. You know my rates.`;
}

function generateCompanionResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string): string {
  const lower = msg.toLowerCase();

  if (lower.includes('scout') || lower.includes('check') || lower.includes('look around')) {
    return `I'll take a look around, see what's moving out there. Give me a minute.`;
  }

  if (lower.includes('errand') || lower.includes('run') || lower.includes('pickup')) {
    return `On it. I'll handle it and hit you back.`;
  }

  if (player.heat >= 50) {
    return `Yo, things are getting real hot. We might want to lay low for a bit. Just saying.`;
  }

  if (lower.includes('how') || lower.includes('what') || lower.includes('status')) {
    return `Everything's smooth on my end. Streets are ${Math.random() > 0.5 ? 'quiet' : 'buzzing'}. Let me know what you need.`;
  }

  return `I'm here. What do you need?`;
}

function generateCrewResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string): string {
  const lower = msg.toLowerCase();

  if (lower.includes('status') || lower.includes('report') || lower.includes('how')) {
    return `Everything's good, boss. Holding it down. No problems.`;
  }

  if (lower.includes('sell') || lower.includes('move') || lower.includes('work')) {
    return `I'm on it. I'll let you know how it goes.`;
  }

  if (lower.includes('pay') || lower.includes('raise') || lower.includes('money')) {
    return `Appreciate you looking out. I'm good for now.`;
  }

  return `What's the move, boss?`;
}

function generateFamilyResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string): string {
  const awareness = state.awareness ?? 20;
  const lower = msg.toLowerCase();

  if (awareness > 60) {
    return `We know what you're doing. This has to stop. Mom is worried sick. Please come home and talk to us.`;
  }

  if (lower.includes('fine') || lower.includes('ok') || lower.includes('good')) {
    return `Are you really? You never call. You never come by. We just want to know you're safe.`;
  }

  if (lower.includes('money') || lower.includes('help')) {
    return `We don't want your money. We want you safe. That's all we've ever wanted.`;
  }

  return `Hi sweetie. It's been a while. Are you eating enough? Call your mother.`;
}

function generateSnitchResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string): string {
  const coverIntact = state.cover_intact !== false;

  if (!coverIntact) {
    return `Wrong number.`;
  }

  const lower = msg.toLowerCase();

  if (lower.includes('info') || lower.includes('hear') || lower.includes('know')) {
    return `I might know something. But information costs. You know how it is. Meet me at the usual spot.`;
  }

  return `Yeah, what's good? I got my ear to the ground.`;
}

function generateHitmanResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string): string {
  const lower = msg.toLowerCase();

  if (lower.includes('job') || lower.includes('target') || lower.includes('contract') || lower.includes('hit')) {
    return `Name and price. That's all I need. You know the rules — half upfront, half on completion.`;
  }

  if (lower.includes('status') || lower.includes('done') || lower.includes('update')) {
    if (state.active_contract) {
      return `Working on it. These things take time if you want them done right. I'll let you know.`;
    }
    return `No active contracts. You got work for me?`;
  }

  return `Don't put details on the phone. You know better.`;
}

function generateChemicalSupplierResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string): string {
  const lower = msg.toLowerCase();

  if (state.currently_busted) {
    return `Can't help you right now. Things are hot. Give it some time.`;
  }

  if (lower.includes('buy') || lower.includes('precursor') || lower.includes('chemical') || lower.includes('order')) {
    const remaining = state.remaining_this_week ?? 0;
    if (remaining <= 0) {
      return `I'm tapped out this week. Check back in a few days.`;
    }
    return `I can supply what you need. ${remaining} units available this cycle. Standard rates apply. Come correct.`;
  }

  if (lower.includes('teach') || lower.includes('learn') || lower.includes('chemistry')) {
    return `Chemistry takes patience. If we work together long enough, you'll pick things up. It's not something you rush.`;
  }

  if (lower.includes('hello') || lower.includes('hey') || lower.includes('yo')) {
    return `Keep it professional. You need reagents or what?`;
  }

  return `I deal in chemicals, not conversation. What do you need?`;
}

function generateCorruptVetResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string): string {
  const lower = msg.toLowerCase();

  if (state.under_investigation) {
    return `I can't... they're watching the clinic. Give me some time. Please.`;
  }

  if (lower.includes('buy') || lower.includes('vial') || lower.includes('ketamine') || lower.includes('order')) {
    const remaining = state.remaining_this_week ?? 0;
    if (remaining <= 0) {
      return `I can't pull any more this week without it looking suspicious. Next week.`;
    }
    return `Yeah, I can get you ${remaining} vials max. Come by the clinic after hours. Back entrance.`;
  }

  if (lower.includes('teach') || lower.includes('learn') || lower.includes('cook')) {
    return `The extraction process isn't complicated if you know what you're doing. Work with me and you'll learn.`;
  }

  if (lower.includes('hello') || lower.includes('hey')) {
    return `Yeah. Make it quick, I've got patients.`;
  }

  return `Don't call the clinic line. Text me after 6.`;
}

function generateCorruptDoctorResponse(agent: Agent, player: Player, state: Record<string, any>, msg: string): string {
  const lower = msg.toLowerCase();

  if (state.flagged) {
    return `I'm under review. DEA pulled my records. I can't write anything right now.`;
  }

  if (lower.includes('script') || lower.includes('prescription') || lower.includes('benzos') || lower.includes('steroids') || lower.includes('rohypnol') || lower.includes('valium') || lower.includes('xanax') || lower.includes('steroid') || lower.includes('roofie') || lower.includes('pills')) {
    const remaining = (state.script_limit ?? 30) - (state.scripts_written ?? 0);
    if (remaining <= 0) {
      return `I've written too many this month. The pharmacies will flag it. Next month.`;
    }
    return `I can write you something. ${remaining} scripts left before I have to cool off. Come to the office — cash only.`;
  }

  if (lower.includes('teach') || lower.includes('learn') || lower.includes('charm')) {
    return `The art of persuasion, my friend. Watch how I handle the pharmacists, the patients, the DEA. You'll learn.`;
  }

  if (lower.includes('hello') || lower.includes('hey') || lower.includes('doc')) {
    return `What can I do for you? I've got 10 minutes between patients.`;
  }

  return `Call the office and make an appointment. You know the drill.`;
}

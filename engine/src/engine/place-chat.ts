/**
 * Place Chat — LLM-driven face-to-face dialogue at shared locations.
 *
 * Generates in-character dialogue when entities share a physical location.
 * Three modes:
 *   1. generatePlaceDialogue() — single line from initiator to target
 *   2. generatePlaceExchange() — 2-4 line back-and-forth (agent↔agent)
 *   3. generatePlaceResponse() — agent responds to player place chat
 */

import { chatCompletion } from '../services/llm-client.js';
import { buildMemoryBlock } from '../services/memory-service.js';
import * as Q from '../db/queries.js';

// ════════════════════════════════════════════════════════════
// TYPES
// ════════════════════════════════════════════════════════════

export interface PlaceChatContext {
  city: string;
  locationType: string;
  locationName: string;
  timeOfDay?: string;
  situation?: string;
  contextTag?: string;
}

interface EntityInfo {
  id: string;
  name: string;
  type: 'player' | 'agent';
  agentType?: string;
  personality?: string;
  role?: string;
}

// ════════════════════════════════════════════════════════════
// FALLBACK TEMPLATES (when LLM unavailable)
// ════════════════════════════════════════════════════════════

const FALLBACK_GREETINGS: Record<string, string[]> = {
  supplier_deal: [
    'I got what you need. Same quality, same price.',
    'Business is business. You buying or just looking?',
    'I see you around here a lot. Maybe we can work something out.',
  ],
  rival_territory: [
    'This corner ain\'t big enough for both of us.',
    'You\'re on thin ice around here.',
    'I see you. Don\'t think I don\'t.',
  ],
  crew_report: [
    'Everything\'s cool on my end, boss.',
    'Nothing moving right now. Quiet night.',
    'Got some info you might want to hear.',
  ],
  girlfriend_worry: [
    'I\'ve been worried about you. Where have you been?',
    'Be careful out there tonight, okay?',
    'I heard some things... just watch your back.',
  ],
  org_approach: [
    'We noticed you doing business around here.',
    'My people want to have a word with you.',
    'You\'re making moves. The organization is watching.',
  ],
  org_threat: [
    'This is your last warning.',
    'You had your chance. Now we handle this our way.',
    'You shouldn\'t have disrespected us like that.',
  ],
  generic: [
    'What\'s good?',
    'Yo.',
    'Didn\'t expect to see you here.',
    'Small world.',
    'How\'s business?',
  ],
};

function pickFallback(contextTag?: string): string {
  const pool = FALLBACK_GREETINGS[contextTag ?? 'generic'] ?? FALLBACK_GREETINGS.generic;
  return pool[Math.floor(Math.random() * pool.length)];
}

// ════════════════════════════════════════════════════════════
// 3A. SINGLE DIALOGUE LINE (initiator → target)
// ════════════════════════════════════════════════════════════

/**
 * Generate a single in-character line of face-to-face dialogue.
 * Used for org approaches, random encounters, etc.
 */
export async function generatePlaceDialogue(
  initiator: EntityInfo,
  target: EntityInfo,
  context: PlaceChatContext,
): Promise<string> {
  try {
    const systemPrompt = buildDialogueSystemPrompt(initiator, context);
    const userPrompt = [
      `You see ${target.name} at ${context.locationName} in ${context.city}.`,
      context.situation ? context.situation : '',
      `Say ONE thing to them — dialogue only, no narration, no quotes around it.`,
      `Keep it under 30 words. Stay in character.`,
    ].filter(Boolean).join(' ');

    const result = await chatCompletion({
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      max_tokens: 100,
      temperature: 0.85,
    }, 10_000);

    if (result.error || !result.content?.trim()) {
      return pickFallback(context.contextTag);
    }

    return cleanDialogue(result.content);
  } catch {
    return pickFallback(context.contextTag);
  }
}

// ════════════════════════════════════════════════════════════
// 3B. MULTI-LINE EXCHANGE (agent ↔ agent)
// ════════════════════════════════════════════════════════════

export interface ExchangeLine {
  name: string;
  entityId: string;
  entityType: 'player' | 'agent';
  content: string;
}

/**
 * Generate a 2-4 line back-and-forth between two agents.
 * Returns parsed lines ready for place_messages insertion.
 */
export async function generatePlaceExchange(
  agentA: EntityInfo,
  agentB: EntityInfo,
  context: PlaceChatContext,
): Promise<ExchangeLine[]> {
  try {
    const systemPrompt = [
      `Write a brief face-to-face exchange between ${agentA.name} and ${agentB.name} at ${context.locationName} in ${context.city}.`,
      agentA.personality ? `${agentA.name}: ${agentA.personality}` : '',
      agentB.personality ? `${agentB.name}: ${agentB.personality}` : '',
      context.situation ?? '',
      `Format: exactly 2-4 lines, each starting with the speaker's name and a colon.`,
      `Example:\n${agentA.name}: line\n${agentB.name}: line`,
      `Keep each line under 25 words. Raw dialogue only, no stage directions.`,
    ].filter(Boolean).join('\n');

    const result = await chatCompletion({
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: 'Write the exchange.' },
      ],
      max_tokens: 250,
      temperature: 0.85,
    }, 12_000);

    if (result.error || !result.content?.trim()) {
      return buildFallbackExchange(agentA, agentB, context);
    }

    return parseExchange(result.content, agentA, agentB);
  } catch {
    return buildFallbackExchange(agentA, agentB, context);
  }
}

function parseExchange(
  raw: string,
  agentA: EntityInfo,
  agentB: EntityInfo,
): ExchangeLine[] {
  const lines: ExchangeLine[] = [];
  const rawLines = raw.split('\n').filter(l => l.trim().length > 0);

  for (const line of rawLines.slice(0, 4)) {
    const colonIdx = line.indexOf(':');
    if (colonIdx < 1 || colonIdx > 40) continue;

    const speaker = line.slice(0, colonIdx).trim();
    const content = cleanDialogue(line.slice(colonIdx + 1));
    if (!content) continue;

    // Match speaker to entity
    const isA = speaker.toLowerCase().includes(agentA.name.toLowerCase().split(' ')[0]);
    const isB = speaker.toLowerCase().includes(agentB.name.toLowerCase().split(' ')[0]);
    const entity = isA ? agentA : isB ? agentB : (lines.length % 2 === 0 ? agentA : agentB);

    lines.push({
      name: entity.name,
      entityId: entity.id,
      entityType: entity.type,
      content,
    });
  }

  if (lines.length < 2) {
    return buildFallbackExchange(agentA, agentB);
  }
  return lines;
}

function buildFallbackExchange(
  agentA: EntityInfo,
  agentB: EntityInfo,
  context?: PlaceChatContext,
): ExchangeLine[] {
  const tag = context?.contextTag ?? 'generic';
  const poolA = FALLBACK_GREETINGS[tag] ?? FALLBACK_GREETINGS.generic;
  const poolB = FALLBACK_GREETINGS.generic;

  return [
    { name: agentA.name, entityId: agentA.id, entityType: agentA.type, content: poolA[Math.floor(Math.random() * poolA.length)] },
    { name: agentB.name, entityId: agentB.id, entityType: agentB.type, content: poolB[Math.floor(Math.random() * poolB.length)] },
  ];
}

// ════════════════════════════════════════════════════════════
// 3C. AGENT RESPONSE TO PLAYER PLACE CHAT
// ════════════════════════════════════════════════════════════

/**
 * Generate an agent's response to a player's place chat message.
 * Includes memory context for the agent.
 */
export async function generatePlaceResponse(
  agent: EntityInfo,
  incomingMessage: string,
  context: PlaceChatContext,
  playerId?: string,
): Promise<string> {
  try {
    // Build memory context
    let memoryBlock = '';
    try {
      memoryBlock = await buildMemoryBlock(
        agent.id, 'agent',
        `${incomingMessage} at ${context.locationName}`,
        5,
      );
    } catch { /* memories unavailable */ }

    const systemPrompt = [
      buildDialogueSystemPrompt(agent, context),
      memoryBlock ? `\nYOUR MEMORIES:\n${memoryBlock}` : '',
      `Someone just spoke to you face-to-face. Respond naturally, in character.`,
      `One line only, under 30 words. Raw dialogue, no quotes.`,
    ].filter(Boolean).join('\n');

    const result = await chatCompletion({
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `They say: "${incomingMessage}"` },
      ],
      max_tokens: 100,
      temperature: 0.8,
    }, 10_000);

    if (result.error || !result.content?.trim()) {
      return pickFallback(context.contextTag);
    }

    return cleanDialogue(result.content);
  } catch {
    return pickFallback(context.contextTag);
  }
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function buildDialogueSystemPrompt(entity: EntityInfo, context: PlaceChatContext): string {
  const parts: string[] = [
    `You are ${entity.name}, a ${entity.agentType?.replace(/_/g, ' ') ?? 'person'} in ${context.city}.`,
  ];
  if (entity.role) parts.push(`Your role: ${entity.role}.`);
  if (entity.personality) parts.push(`Personality: ${entity.personality}`);
  if (context.timeOfDay) parts.push(`Time: ${context.timeOfDay}.`);
  parts.push(`Location: ${context.locationName}.`);
  parts.push('Speak naturally in short, punchy dialogue. 1990s street slang is fine. No emojis.');
  return parts.join(' ');
}

function cleanDialogue(raw: string): string {
  let text = raw.trim();
  // Remove surrounding quotes
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    text = text.slice(1, -1).trim();
  }
  // Remove "Name:" prefix if LLM added it
  const colonIdx = text.indexOf(':');
  if (colonIdx > 0 && colonIdx < 30 && !text.slice(0, colonIdx).includes(' ')) {
    // Likely "Name: dialogue" — could be intentional, leave it
  }
  // Truncate to ~200 chars
  if (text.length > 200) text = text.slice(0, 197) + '...';
  return text;
}

/**
 * Store exchange lines as place_messages in the database.
 */
export async function storeExchangeAsPlaceMessages(
  lines: ExchangeLine[],
  context: PlaceChatContext,
  ttlMinutes: number = 30,
): Promise<string[]> {
  const ids: string[] = [];
  for (const line of lines) {
    const id = await Q.createPlaceMessage({
      city: context.city,
      locationType: context.locationType,
      locationId: context.contextTag === 'street' ? null : undefined as any,
      senderId: line.entityId,
      senderType: line.entityType,
      senderName: line.name,
      content: line.content,
      contextTag: context.contextTag,
      ttlMinutes,
    });
    ids.push(id);
  }
  return ids;
}

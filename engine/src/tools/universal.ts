/**
 * Universal tools — available to all agent types.
 */

import type { ToolDefinition, ToolResult } from '../engine-shim/index.js';
import type { ToolExecutorFn } from '../engine-shim/index.js';
import * as Q from '../db/queries.js';

// ── do_nothing ────────────────────────────────────────────

export const doNothingDef: ToolDefinition = {
  name: 'do_nothing',
  description: 'Take no action this turn. Use when the situation does not warrant intervention.',
  parameters: [],
  category: 'universal',
};

export const doNothingExec: ToolExecutorFn = async () => {
  return { success: true, result: 'Chose to observe and wait.' };
};

// ── send_message ──────────────────────────────────────────

export const sendMessageDef: ToolDefinition = {
  name: 'send_message',
  description: 'Send a message to the target player. Creates a memory and feed entry.',
  parameters: [
    { name: 'message', type: 'string', description: 'The message content to send', required: true },
  ],
  category: 'universal',
};

export const sendMessageExec: ToolExecutorFn = async (args, context) => {
  const message = args.message as string;
  if (!message) return { success: false, error: 'Message is required' };

  const characterId = context?.characterId ?? 'unknown';

  return {
    success: true,
    result: `Message sent: "${message.substring(0, 100)}"`,
    sideEffects: [{
      type: 'agent.action.message',
      source: characterId,
      data: { message },
      importance: 2,
      timestamp: Date.now(),
    }],
  };
};

// ── flee ──────────────────────────────────────────────────

export const fleeDef: ToolDefinition = {
  name: 'flee',
  description: 'Go dormant temporarily. Use when the situation is too dangerous.',
  parameters: [
    { name: 'reason', type: 'string', description: 'Why you are fleeing', required: false },
  ],
  category: 'universal',
};

export const fleeExec: ToolExecutorFn = async (args, context) => {
  const characterId = context?.characterId ?? 'unknown';
  const reason = args.reason as string ?? 'Situation too dangerous';

  // Cops and suppliers should never go inactive — they're essential infrastructure
  const agent = await Q.getAgent(characterId);
  if (agent && (agent.agent_type === 'cop' || agent.agent_type === 'supplier')) {
    return {
      success: false,
      result: `Cannot flee — ${agent.agent_type}s must remain on duty.`,
      sideEffects: [],
    };
  }

  await Q.updateAgent(characterId, { status: 'inactive' });

  return {
    success: true,
    result: `Fled the scene: ${reason}`,
    sideEffects: [{
      type: 'agent.action.flee',
      source: characterId,
      data: { reason },
      importance: 6,
      timestamp: Date.now(),
    }],
  };
};

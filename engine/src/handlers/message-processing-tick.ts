/**
 * Message Processing Tick — classifies unread phone messages for AI dealers,
 * creates memories from high-priority messages, and stages summaries for
 * injection into the decision prompt.
 */

import * as Q from '../db/queries.js';
import type { PhoneMessage } from '../db/models.js';

export interface ClassifiedMessages {
  high: Array<{ content: string; from_name: string; category: string }>;
  companionSummary: string | null;
  other: string[];
}

// Regex classifiers
const HIGH_PATTERNS: Array<{ re: RegExp; category: string; memoryType: string }> = [
  { re: /I can get you product|heard you.*moves|got.*connect|hook you up/i, category: 'supplier_intro', memoryType: 'new_connection_offer' },
  { re: /got pinched|arrested|locked up|busted|in jail/i, category: 'crew_arrest', memoryType: 'crew_arrested' },
  { re: /sent you \$|payment|we.?re good|paid.*back|settled/i, category: 'debt_settled', memoryType: 'good_business' },
];

const COMPANION_SELL_RE = /sold (\d+)|earned \$?([\d,]+)|you owe.*\$?([\d,]+)/i;

const SKIP_PATTERNS = [
  /^\{|"role":|"reason":/,           // Raw JSON noise
  /Things look stable|Keep grinding/i, // Empty briefs
  /Handled it, boss/i,
];

function classifyMessage(msg: PhoneMessage): 'high' | 'companion_sell' | 'skip' | 'other' {
  for (const skip of SKIP_PATTERNS) {
    if (skip.test(msg.content)) return 'skip';
  }
  for (const hp of HIGH_PATTERNS) {
    if (hp.re.test(msg.content)) return 'high';
  }
  if (COMPANION_SELL_RE.test(msg.content)) return 'companion_sell';
  return 'other';
}

function getHighCategory(content: string): { category: string; memoryType: string } {
  for (const hp of HIGH_PATTERNS) {
    if (hp.re.test(content)) return { category: hp.category, memoryType: hp.memoryType };
  }
  return { category: 'unknown', memoryType: 'first_meeting' };
}

/**
 * Process unread messages for a single AI dealer.
 * Returns classified messages for prompt injection.
 */
export async function processPlayerMessages(playerId: string): Promise<ClassifiedMessages | null> {
  const unread = await Q.getUnreadMessages(playerId);
  if (unread.length === 0) return null;

  const result: ClassifiedMessages = {
    high: [],
    companionSummary: null,
    other: [],
  };

  // Companion sell aggregation
  let companionTotalQty = 0;
  let companionTotalEarnings = 0;
  let companionLatestDebt = 0;
  let companionName = '';

  for (const msg of unread) {
    const cls = classifyMessage(msg);

    switch (cls) {
      case 'high': {
        if (result.high.length < 3) {
          const { category, memoryType } = getHighCategory(msg.content);
          // Look up sender name
          let fromName = 'Unknown';
          try {
            const agent = await Q.getAgent(msg.from_id);
            fromName = (agent as any)?.street_name ?? agent?.name ?? 'Unknown';
          } catch {
            try {
              const player = await Q.getPlayer(msg.from_id);
              fromName = player?.street_name ?? player?.username ?? 'Unknown';
            } catch {}
          }

          result.high.push({ content: msg.content.slice(0, 120), from_name: fromName, category });

          // Create memory for high-priority messages
          try {
            await Q.createPlayerMemory({
              subject_id: playerId,
              target_id: msg.from_id,
              event_type: memoryType as any,
              content: `${fromName}: ${msg.content.slice(0, 200)}`,
              trust_delta: 0,
              importance: 7,
              is_traumatic: memoryType === 'crew_arrested',
              city: null,
            });
          } catch {}
        }
        break;
      }

      case 'companion_sell': {
        const match = msg.content.match(/sold (\d+)/i);
        if (match) companionTotalQty += parseInt(match[1], 10);
        const earnMatch = msg.content.match(/\$?([\d,]+)\s*(?:coming|earned|made)/i);
        if (earnMatch) companionTotalEarnings += parseInt(earnMatch[1].replace(/,/g, ''), 10);
        const debtMatch = msg.content.match(/owe.*\$?([\d,]+)/i);
        if (debtMatch) companionLatestDebt = parseInt(debtMatch[1].replace(/,/g, ''), 10);
        if (!companionName) {
          try {
            const player = await Q.getPlayer(msg.from_id);
            companionName = player?.street_name ?? 'Companion';
          } catch { companionName = 'Companion'; }
        }
        break;
      }

      case 'other': {
        if (result.other.length < 1) {
          result.other.push(msg.content.slice(0, 100));
        }
        break;
      }

      // 'skip' — do nothing
    }
  }

  // Build companion summary
  if (companionTotalQty > 0 || companionTotalEarnings > 0) {
    const parts = [`${companionName} sold ${companionTotalQty} units today`];
    if (companionTotalEarnings > 0) parts.push(`Earned $${companionTotalEarnings.toLocaleString()}`);
    if (companionLatestDebt > 0) parts.push(`You owe $${companionLatestDebt.toLocaleString()}`);
    result.companionSummary = parts.join('. ') + '.';
  }

  // Bulk mark all read
  await Q.markAllMessagesRead(playerId);

  return result;
}

/**
 * Format classified messages for proprioception prompt injection.
 */
export function formatMessagesForPrompt(messages: ClassifiedMessages): string[] {
  const lines: string[] = [];

  for (const msg of messages.high) {
    lines.push(`  "${msg.content}" — ${msg.from_name} (${msg.category.replace(/_/g, ' ')})`);
  }

  if (messages.companionSummary) {
    lines.push(`  ${messages.companionSummary}`);
  }

  for (const other of messages.other) {
    lines.push(`  "${other}"`);
  }

  return lines;
}

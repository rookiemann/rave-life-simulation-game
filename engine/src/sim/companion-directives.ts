/**
 * Companion Directive System — parsing boss SMS into structured directives,
 * storing them in companion ai_state, completing directives, and sending
 * auto-report SMS back to the boss.
 */

import * as Q from '../db/queries.js';
import { CITIES } from '../config/game.js';
import type { City } from '../config/game.js';

// ════════════════════════════════════════════════════════════
// DIRECTIVE TYPES
// ════════════════════════════════════════════════════════════

export type DirectiveType = 'travel' | 'buy' | 'sell' | 'deliver' | 'idle' | 'explore' | 'general'
  | 'hire' | 'fire' | 'manage_crew' | 'authority' | 'brief' | 'courier_cash' | 'courier_drugs';

export interface Directive {
  id: string;
  type: DirectiveType;
  content: string;            // original message text
  destination?: string;       // for travel/deliver
  quantity?: number;          // for buy/sell/deliver
  drug?: string;              // for buy/sell
  priority: 'urgent' | 'normal' | 'standing';
  status: 'active' | 'completed' | 'failed' | 'expired';
  createdAt: number;          // virtual timestamp
  completedAt?: number;
}

// ════════════════════════════════════════════════════════════
// DIRECTIVE PARSING — keyword extraction from SMS
// ════════════════════════════════════════════════════════════

const CITY_ALIASES: Record<string, string> = {};
for (const city of CITIES) {
  // Map common aliases: "miami" → "miami", "new york" → "new_york", "ny" → "new_york", etc.
  CITY_ALIASES[city] = city;
  CITY_ALIASES[city.replace(/_/g, ' ')] = city;
}
// Common short names
CITY_ALIASES['ny'] = 'new_york';
CITY_ALIASES['nyc'] = 'new_york';
CITY_ALIASES['new york'] = 'new_york';
CITY_ALIASES['la'] = 'los_angeles';
CITY_ALIASES['los angeles'] = 'los_angeles';
CITY_ALIASES['chi'] = 'chicago';
CITY_ALIASES['the d'] = 'detroit';
CITY_ALIASES['ams'] = 'amsterdam';
CITY_ALIASES['tj'] = 'tijuana';

function findCity(text: string): string | undefined {
  const lower = text.toLowerCase();
  for (const [alias, city] of Object.entries(CITY_ALIASES)) {
    if (lower.includes(alias)) return city;
  }
  return undefined;
}

function findQuantity(text: string): number | undefined {
  const match = text.match(/(\d+)\s*(tabs?|hits?|units?|gs?|grams?|bags?|pills?|doses?)?/i);
  return match ? parseInt(match[1], 10) : undefined;
}

function findDrug(text: string): string | undefined {
  const lower = text.toLowerCase();
  if (/ecstasy|molly|mdma|tabs?|rolls?/i.test(lower)) return 'ecstasy';
  if (/cocaine|coke|blow|snow|yayo/i.test(lower)) return 'cocaine';
  if (/weed|marijuana|bud|chronic|green/i.test(lower)) return 'marijuana';
  if (/ghb|liquid|fantasy/i.test(lower)) return 'ghb';
  if (/ketamine|ket|special k/i.test(lower)) return 'ketamine';
  if (/benzos?|valium|xanax|bars?/i.test(lower)) return 'benzos';
  if (/steroids?|roids|juice|dbol/i.test(lower)) return 'steroids';
  if (/rohypnol|roofies?|roach|forget.me/i.test(lower)) return 'rohypnol';
  if (/pills?/i.test(lower)) return 'ecstasy'; // "pills" = ecstasy in rave culture
  return undefined;
}

export function parseDirectiveFromMessage(content: string): Directive {
  const lower = content.toLowerCase().trim();
  const id = `dir_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const now = Date.now();

  // Travel: "go to {city}", "head to {city}", "move to {city}"
  if (/\b(go|head|move|travel|get)\s+(to|over\s+to)\b/i.test(lower)) {
    const city = findCity(lower);
    if (city) {
      return { id, type: 'travel', content, destination: city, priority: 'normal', status: 'active', createdAt: now };
    }
  }

  // Authority: full authority / take over / run things (must be BEFORE buy/sell to avoid false matches)
  if (/\b(you'?re\s+in\s+charge|handle\s+everything|full\s+authority|take\s+over)\b/i.test(lower)) {
    return { id, type: 'authority', content, priority: 'normal', status: 'active', createdAt: now, _authorityLevel: 4 } as any;
  }
  if (/\b(run\s+things|lieutenant|take\s+control)\b/i.test(lower)) {
    return { id, type: 'authority', content, priority: 'normal', status: 'active', createdAt: now, _authorityLevel: 3 } as any;
  }
  if (/\b(manage\s+the\s+crew|handle\s+hiring|you\s+manage)\b/i.test(lower)) {
    return { id, type: 'authority', content, priority: 'normal', status: 'active', createdAt: now, _authorityLevel: 2 } as any;
  }
  if (/\b(you\s+can\s+buy\s+and\s+sell|operate|you\s+can\s+trade)\b/i.test(lower)) {
    return { id, type: 'authority', content, priority: 'normal', status: 'active', createdAt: now, _authorityLevel: 1 } as any;
  }
  if (/\b(just\s+follow\s+orders|step\s+back|errand\s+boy|only\s+when\s+i\s+say)\b/i.test(lower)) {
    return { id, type: 'authority', content, priority: 'normal', status: 'active', createdAt: now, _authorityLevel: 0 } as any;
  }

  // Brief / status report: "brief me", "status report", "sitrep", "what's going on"
  if (/\b(brief\s+me|status\s+report|sitrep|what'?s\s+going\s+on|give\s+me\s+a\s+report)\b/i.test(lower)) {
    return { id, type: 'brief', content, priority: 'normal', status: 'active', createdAt: now };
  }

  // Hire: "hire a runner", "find me a chemist", "recruit"
  if (/\b(hire|recruit|find\s+me\s+a)\b/i.test(lower)) {
    const role = extractRole(lower);
    return { id, type: 'hire', content, priority: 'normal', status: 'active', createdAt: now, _hireRole: role } as any;
  }

  // Fire: "fire Razor", "drop the lookout", "cut loose"
  if (/\b(fire|drop\s+the|cut\s+loose|get\s+rid\s+of)\b/i.test(lower)) {
    const name = extractFireTarget(lower);
    return { id, type: 'fire', content, priority: 'normal', status: 'active', createdAt: now, _fireName: name } as any;
  }

  // Crew status: "check on the crew", "how's the team", "crew status"
  if (/\b(check\s+on\s+the\s+crew|how'?s\s+the\s+(team|crew)|crew\s+status)\b/i.test(lower)) {
    return { id, type: 'manage_crew', content, priority: 'normal', status: 'active', createdAt: now };
  }

  // Courier cash: "courier cash to {city}", "send money to {city}", "move cash to {city}"
  if (/\b(courier|send|move|take)\s+(the\s+)?(cash|money|bread|paper|funds)\s+(to|over)\b/i.test(lower)) {
    const city = findCity(lower);
    return { id, type: 'courier_cash', content, destination: city, priority: 'urgent', status: 'active', createdAt: now };
  }

  // Courier drugs: "courier drugs to {city}", "run product to {city}", "take the stash to {city}"
  if (/\b(courier|run|take|move)\s+(the\s+)?(drugs?|product|stash|pack(age)?|work)\s+(to|over)\b/i.test(lower)) {
    const city = findCity(lower);
    const qty = findQuantity(lower);
    const drug = findDrug(lower);
    return { id, type: 'courier_drugs', content, destination: city, quantity: qty, drug, priority: 'urgent', status: 'active', createdAt: now };
  }

  // Deliver: "bring me", "come to {city} with", "deliver"
  if (/\b(bring|deliver|come\s+(to|back))\b/i.test(lower)) {
    const city = findCity(lower);
    const qty = findQuantity(lower);
    return { id, type: 'deliver', content, destination: city, quantity: qty, priority: 'urgent', status: 'active', createdAt: now };
  }

  // Buy: "buy", "pick up", "re-up", "cop", "grab"
  if (/\b(buy|pick\s*up|re-?up|cop|grab|get\s+\d+)\b/i.test(lower)) {
    const qty = findQuantity(lower);
    const drug = findDrug(lower);
    return { id, type: 'buy', content, quantity: qty, drug, priority: 'normal', status: 'active', createdAt: now };
  }

  // Sell: "sell", "move the product", "clear inventory", "push", "flip"
  if (/\b(sell|move\s+the|clear\s+(inventory|stash)|push|flip)\b/i.test(lower)) {
    const qty = findQuantity(lower);
    return { id, type: 'sell', content, quantity: qty, priority: 'normal', status: 'active', createdAt: now };
  }

  // Lay low: "stay low", "chill", "wait", "lay low", "cool off"
  if (/\b(stay\s+low|chill|wait|lay\s+low|cool\s+off|keep\s+quiet)\b/i.test(lower)) {
    return { id, type: 'idle', content, priority: 'standing', status: 'active', createdAt: now };
  }

  // Explore: "find connects", "scout", "look around", "check out"
  if (/\b(find|scout|look\s+around|check\s+out|explore|search)\b/i.test(lower)) {
    return { id, type: 'explore', content, priority: 'normal', status: 'active', createdAt: now };
  }

  // Set cut: "give you 40%", "your cut is 35%", "take 25%"
  const cutMatch = lower.match(/(?:give\s+you|your\s+cut\s+(?:is|=)|take|keep)\s*(\d+)\s*%/);
  if (cutMatch) {
    return { id, type: 'general', content, priority: 'normal', status: 'active', createdAt: now, _cutChange: parseInt(cutMatch[1], 10) / 100 } as any;
  }

  // General: anything else passed as context to LLM
  return { id, type: 'general', content, priority: 'normal', status: 'active', createdAt: now };
}

function extractRole(text: string): string {
  if (/muscle|enforcer|bodyguard/i.test(text)) return 'muscle';
  if (/runner|courier|delivery/i.test(text)) return 'runner';
  if (/lookout|eyes|watch/i.test(text)) return 'lookout';
  if (/money|accountant|handler/i.test(text)) return 'money_handler';
  if (/fixer|connect/i.test(text)) return 'fixer';
  if (/chemist|cook/i.test(text)) return 'runner'; // closest match
  return 'runner'; // default
}

function extractFireTarget(text: string): string {
  // Try to extract a name after the fire/drop keyword
  const match = text.match(/(?:fire|drop|cut\s+loose|get\s+rid\s+of)\s+(?:the\s+)?(\w+)/i);
  return match?.[1] ?? 'unknown';
}

// ════════════════════════════════════════════════════════════
// DIRECTIVE STORAGE
// ════════════════════════════════════════════════════════════

/** Store a parsed directive in the companion's ai_state.bossDirectives */
export async function storeDirective(companionPlayerId: string, directive: Directive): Promise<void> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  if (!aiState) return;

  const directives: Directive[] = aiState.bossDirectives ?? [];

  // Replace existing directive of the same type (latest wins) unless it's 'general'
  if (directive.type !== 'general') {
    for (let i = 0; i < directives.length; i++) {
      if (directives[i].type === directive.type && directives[i].status === 'active') {
        directives[i].status = 'expired';
      }
    }
  }

  directives.push(directive);

  // Keep only last 20 directives to prevent bloat
  if (directives.length > 20) {
    directives.splice(0, directives.length - 20);
  }

  aiState.bossDirectives = directives;
  await Q.setPlayerAiState(companionPlayerId, aiState);
}

/** Get active directives for a companion */
export async function getActiveDirectives(companionPlayerId: string): Promise<Directive[]> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  if (!aiState?.bossDirectives) return [];
  return (aiState.bossDirectives as Directive[]).filter(d => d.status === 'active');
}

/** Mark a directive as completed and send report SMS to boss */
export async function completeDirective(
  companionPlayerId: string,
  directiveId: string,
  summary: string,
): Promise<void> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  if (!aiState?.bossDirectives) return;

  const directives: Directive[] = aiState.bossDirectives;
  const dir = directives.find(d => d.id === directiveId);
  if (dir) {
    dir.status = 'completed';
    dir.completedAt = Date.now();
    aiState.bossDirectives = directives;
    await Q.setPlayerAiState(companionPlayerId, aiState);
  }

  // Send completion SMS to boss
  const bossId = aiState.bossPlayerId;
  if (bossId) {
    await Q.sendMessage(companionPlayerId, 'player', bossId, 'player', `Done. ${summary}`);
  }
}

/** Mark a directive as failed and send report SMS to boss */
export async function failDirective(
  companionPlayerId: string,
  directiveId: string,
  reason: string,
): Promise<void> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  if (!aiState?.bossDirectives) return;

  const directives: Directive[] = aiState.bossDirectives;
  const dir = directives.find(d => d.id === directiveId);
  if (dir) {
    dir.status = 'failed';
    aiState.bossDirectives = directives;
    await Q.setPlayerAiState(companionPlayerId, aiState);
  }

  const bossId = aiState.bossPlayerId;
  if (bossId) {
    await Q.sendMessage(companionPlayerId, 'player', bossId, 'player', `Couldn't do it. ${reason}`);
  }
}

// ════════════════════════════════════════════════════════════
// AUTO-REPORT SMS — companion reports to boss after actions
// ════════════════════════════════════════════════════════════

/** Split long messages into 90s-pager-style short texts */
function splitShortMessages(msg: string, maxLen = 120): string[] {
  if (msg.length <= maxLen) return [msg];
  const sentences = msg.split(/(?<=\.)\s+/);
  const chunks: string[] = [];
  let current = '';
  for (const s of sentences) {
    if ((current + ' ' + s).trim().length > maxLen) {
      if (current) chunks.push(current.trim());
      current = s;
    } else {
      current = current ? current + ' ' + s : s;
    }
  }
  if (current) chunks.push(current.trim());
  return chunks;
}

export async function sendCompanionReport(
  companionPlayerId: string,
  reportType: string,
  details: Record<string, any>,
): Promise<void> {
  const aiState = await Q.getPlayerAiState(companionPlayerId);
  const bossId = aiState?.bossPlayerId;
  if (!bossId) return;

  let message: string;

  switch (reportType) {
    case 'buy':
      message = `Got ${details.quantity} ${details.drug}. -$${details.cost}. $${details.cashLeft} left.`;
      break;
    case 'sell':
      message = `Moved ${details.quantity} ${details.drug}. +$${details.revenue}. Heat ${details.heat}.`;
      break;
    case 'sell_with_split': {
      // Mood-flavored sell messages
      const { revenue, bossShare, companionShare, mood, revenueOwed } = details;
      switch (mood) {
        case 'happy':
          message = `Moved ${details.quantity}. $${bossShare} yours $${companionShare} mine. We eating.`;
          break;
        case 'content':
          message = `Sold ${details.quantity}. $${bossShare} yours $${companionShare} mine.`;
          break;
        case 'expecting':
          message = `$${bossShare} your way. You owe me $${revenueOwed} tho.`;
          break;
        case 'annoyed':
          message = `Sold ${details.quantity}. You owe me $${revenueOwed}.`;
          break;
        case 'resentful':
          message = `Took my cut. You still owe $${revenueOwed}.`;
          break;
        default:
          message = `Sold ${details.quantity}. $${bossShare} yours.`;
      }
      break;
    }
    case 'travel_start':
      message = `Headed to ${details.destination}. ${details.hours}hrs.`;
      break;
    case 'travel_arrive':
      message = `In ${details.city}. Checking things out.`;
      break;
    case 'arrested':
      message = `Pinched. ${details.city}. Bail $${details.bailAmount}.`;
      break;
    case 'found_connection':
      message = `New connect. ${details.drug} T${details.tier}. ${details.city}.`;
      break;
    case 'explore':
      message = `Found ${details.spotsFound} spots in ${details.city}.`;
      break;
    case 'boss_in_jail':
      message = `Hold tight. I got things out here.`;
      break;
    case 'boss_released':
      message = `Welcome back. Held $${details.heldRevenue} for you.`;
      break;
    case 'authority_change':
      message = `Copy. ${details.level} mode now.`;
      break;
    case 'authority_denied':
      message = `Can't do that boss. You don't trust me enough for ${details.level} yet.`;
      break;
    case 'crew_status':
      message = details.report ?? 'No crew update.';
      break;
    case 'hire_candidates':
      message = `Found ${details.count} candidates: ${details.list ?? 'checking around...'}`;
      break;
    case 'intel_briefing':
      message = `Word on the street: ${details.intel ?? 'nothing new'}`;
      break;
    case 'bail_boss':
      message = `Posting bail. $${details.bailAmount}. Sit tight.`;
      break;
    case 'raising_bail':
      message = `Bail $${details.bailAmount}. Got $${details.cashAvailable}. Short $${details.shortfall}. Working on it.`;
      break;
    case 'bail_update':
      message = `Bail update. $${details.cashAvailable}/$${details.bailAmount}. Short $${details.shortfall}.`;
      break;
    case 'bail_posted':
      message = `You're out. Bail was $${details.bailAmount}. I held it down.`;
      break;
    case 'help_request_sent':
      message = `Boss I reached out to ${details.contactName} for help with your bail. Waiting to hear back.`;
      break;
    case 'auto_transfer':
      message = `Sent you $${details.amount}. Don't need that much on me.`;
      break;
    case 'courier_cash':
      message = `Dropped $${details.amount} in ${details.destination}. Done.`;
      break;
    case 'courier_drugs':
      message = `Moved ${details.quantity} ${details.drug ?? 'product'} to ${details.destination}. Stashed.`;
      break;
    case 'crew_loaded':
      message = `Loaded up ${details.crew_name} with ${details.quantity} ${details.drug_type}. They're heading out.`;
      break;
    case 'crew_sold_out':
      message = `${details.crew_name} sold out. $${details.earnings} coming back.`;
      break;
    default: {
      const parts: string[] = [];
      if (details.role) parts.push(`Switching to ${details.role.replace(/_/g, ' ')}`);
      if (details.reason) parts.push(details.reason.replace(/_/g, ' '));
      if (details.amount) parts.push(`$${details.amount}`);
      if (details.target) parts.push(`for ${details.target}`);
      message = parts.length > 0 ? parts.join('. ') + '.' : 'Handled it, boss.';
    }
  }

  // Split long messages into 90s-pager-style short texts
  const chunks = splitShortMessages(message);
  for (const chunk of chunks) {
    await Q.sendMessage(companionPlayerId, 'player', bossId, 'player', chunk);
  }
}

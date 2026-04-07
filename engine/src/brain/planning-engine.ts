/**
 * Planning Engine — Strategic notebook management.
 *
 * v2: Observations + Intents replace step-based plans.
 * Observations are auto-generated from game events (zero LLM cost).
 * Intents are loose goals, not executable steps.
 *
 * 4 legacy NotebookEntry functions kept (used by player-llm.ts).
 */

import { randomUUID } from 'crypto';
import type {
  NotebookEntry, StrategicObservation, StrategicIntent, StrategicNotebook,
  ObservationCategory, ObservationSource,
} from './types.js';
import { sanitizeBlock } from '../sim/sanitize.js';

// ════════════════════════════════════════════════════════════
// CONSTANTS
// ════════════════════════════════════════════════════════════

const OBSERVATION_TTL_MS = 24 * 3_600_000;  // 24 game hours
const INTENT_TTL_MS = 48 * 3_600_000;       // 48 game hours
const OBS_MAX = 8;
const INTENT_MAX = 3;

// ════════════════════════════════════════════════════════════
// CONTEXT HASHING (kept for legacy + staleness)
// ════════════════════════════════════════════════════════════

export interface PlanContext {
  city: string | null;
  cashBucket: string;
  heatBucket: string;
  hasInventory: boolean;
  isInJail: boolean;
}

function cashBucket(cash: number): string {
  if (cash < 500) return 'broke';
  if (cash < 5000) return 'low';
  if (cash < 50000) return 'medium';
  return 'rich';
}

function heatBucket(heat: number): string {
  if (heat < 20) return 'cold';
  if (heat < 40) return 'warm';
  if (heat < 60) return 'hot';
  return 'burning';
}

export function buildPlanContext(state: {
  city: string | null;
  cash: number;
  heat: number;
  hasInventory: boolean;
  status: string;
}): PlanContext {
  return {
    city: state.city,
    cashBucket: cashBucket(state.cash),
    heatBucket: heatBucket(state.heat),
    hasInventory: state.hasInventory,
    isInJail: state.status === 'in_jail',
  };
}

export function hashContext(ctx: PlanContext): string {
  return `${ctx.city}|${ctx.cashBucket}|${ctx.heatBucket}|${ctx.hasInventory}|${ctx.isInJail}`;
}

// ════════════════════════════════════════════════════════════
// STRATEGIC NOTEBOOK v2 — observations + intents
// ════════════════════════════════════════════════════════════

/** Get strategic notebook from ai_state, auto-migrating from legacy if needed */
export function getStrategicNotebook(aiState: any): StrategicNotebook {
  if (!aiState) return { observations: [], intents: [] };
  let parsed: any;
  try { parsed = typeof aiState === 'string' ? JSON.parse(aiState) : aiState; } catch { return { observations: [], intents: [] }; }

  if (parsed.strategicNotebook) {
    return parsed.strategicNotebook;
  }

  // Migrate from legacy notebook if present
  const legacyNotebook: NotebookEntry[] = parsed.notebook ?? [];
  if (legacyNotebook.length > 0) {
    const now = Date.now();
    const observations: StrategicObservation[] = [];
    const intents: StrategicIntent[] = [];

    for (const entry of legacyNotebook.filter(e => e.status === 'active').slice(0, 3)) {
      // Convert plan text to intent
      intents.push({
        id: randomUUID(),
        createdAt: entry.createdAt,
        text: entry.plan,
        priority: entry.priority,
        status: 'active',
        relatedObservations: [],
        expiresAt: now + INTENT_TTL_MS,
      });
    }

    return { observations, intents: intents.slice(0, INTENT_MAX) };
  }

  return { observations: [], intents: [] };
}

/** Save strategic notebook back to ai_state */
export function setStrategicNotebook(aiState: any, notebook: StrategicNotebook): any {
  let parsed: any;
  try { parsed = typeof aiState === 'string' ? JSON.parse(aiState) : (aiState ?? {}); } catch { parsed = {}; }
  parsed.strategicNotebook = notebook;
  // Clear legacy notebook to avoid confusion
  delete parsed.notebook;
  return parsed;
}

/** Add an observation, evicting oldest/lowest-importance if at cap */
export function addObservation(
  notebook: StrategicNotebook,
  obs: Omit<StrategicObservation, 'id'>,
): StrategicNotebook {
  const newObs: StrategicObservation = { ...obs, id: randomUUID() };
  let observations = [...notebook.observations, newObs];

  // Deduplicate: remove older obs with same category+relevantDrug+relevantCity
  const seen = new Set<string>();
  observations = observations.filter(o => {
    const key = `${o.category}|${o.relevantDrug ?? ''}|${o.relevantCity ?? ''}`;
    if (seen.has(key) && o.id !== newObs.id) return false;
    seen.add(key);
    return true;
  });

  // Evict if over cap: remove lowest importance first, then oldest
  if (observations.length > OBS_MAX) {
    observations.sort((a, b) => b.importance - a.importance || b.createdAt - a.createdAt);
    observations = observations.slice(0, OBS_MAX);
  }

  return { ...notebook, observations };
}

/** Add an intent, superseding lower-priority intents if at cap */
export function addIntent(
  notebook: StrategicNotebook,
  intent: Omit<StrategicIntent, 'id'>,
): StrategicNotebook {
  const newIntent: StrategicIntent = { ...intent, id: randomUUID() };
  let intents = [...notebook.intents.filter(i => i.status === 'active'), newIntent];

  if (intents.length > INTENT_MAX) {
    const priorityOrder = { HIGH: 0, MEDIUM: 1, LOW: 2 };
    intents.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]);
    // Mark excess as superseded
    const kept = intents.slice(0, INTENT_MAX);
    return { ...notebook, intents: kept };
  }

  return { ...notebook, intents };
}

/** Remove expired observations and intents */
export function expireStaleEntries(notebook: StrategicNotebook, now: number): StrategicNotebook {
  return {
    observations: notebook.observations.filter(o => o.expiresAt > now),
    intents: notebook.intents.filter(i => i.expiresAt > now && i.status === 'active'),
  };
}

/** Decay observation importance over time (0.5 per 6 game hours) */
export function decayImportance(notebook: StrategicNotebook, now: number): StrategicNotebook {
  const SIX_HOURS = 6 * 3_600_000;
  return {
    ...notebook,
    observations: notebook.observations.map(o => {
      const age = now - o.createdAt;
      const decaySteps = Math.floor(age / SIX_HOURS);
      const decayed = Math.max(1, o.importance - decaySteps * 0.5);
      return { ...o, importance: decayed };
    }),
  };
}

// ════════════════════════════════════════════════════════════
// OBSERVATION GENERATION (zero LLM cost)
// ════════════════════════════════════════════════════════════

interface ObservationContext {
  action: string;
  result: { success: boolean; revenue?: number; spent?: number; heatGenerated?: number; details?: any };
  player: { city?: string; heat?: number; cash_dirty?: number; addiction_level?: number; status?: string };
  drug?: string;
  now: number;
}

/**
 * Generate observations from a completed action and its result.
 * Returns 0-2 observations. Called after every action execution.
 */
export function generateObservations(ctx: ObservationContext): Array<Omit<StrategicObservation, 'id'>> {
  const obs: Array<Omit<StrategicObservation, 'id'>> = [];
  const { action, result, player, now } = ctx;
  const ttl = now + OBSERVATION_TTL_MS;

  if (action === 'sell' && result.success && result.revenue && result.revenue > 500) {
    obs.push({
      createdAt: now, category: 'market',
      text: `Sold ${result.details?.quantity ?? '?'} ${ctx.drug ?? '?'} for $${result.revenue.toFixed(0)} in ${player.city}.`,
      relevantCity: player.city, relevantDrug: ctx.drug,
      importance: result.revenue > 5000 ? 7 : 5,
      sourceEvent: 'sale', expiresAt: ttl,
    });
  }

  if (action === 'buy' && result.success && result.spent && result.spent > 200) {
    obs.push({
      createdAt: now, category: 'market',
      text: `Bought ${result.details?.received ?? result.details?.ordered ?? result.details?.quantity ?? '?'} ${ctx.drug ?? result.details?.drug_type ?? '?'} for $${result.spent.toFixed(0)} in ${player.city}.`,
      relevantCity: player.city, relevantDrug: ctx.drug,
      importance: 4,
      sourceEvent: 'buy', expiresAt: ttl,
    });
  }

  // Failed actions generate threat/survival observations
  if (!result.success) {
    const err = result.details?.error ?? '';
    if (err === 'ripoff' || err === 'robbed') {
      obs.push({
        createdAt: now, category: 'threat',
        text: `Got ${err === 'ripoff' ? 'ripped off' : 'robbed'}! Lost $${result.details?.amount_lost ?? '?'}.`,
        relevantCity: player.city,
        importance: 8, sourceEvent: 'robbery', expiresAt: ttl,
      });
    }
    if (err === 'heat_refused') {
      obs.push({
        createdAt: now, category: 'threat',
        text: `Supplier refused me — heat too high in ${player.city}.`,
        relevantCity: player.city,
        importance: 7, sourceEvent: 'arrest', expiresAt: ttl,
      });
    }
  }

  if (action === 'travel' && result.success) {
    obs.push({
      createdAt: now, category: 'opportunity',
      text: `Arrived in ${result.details?.destination ?? '?'}. New territory to explore.`,
      relevantCity: result.details?.destination,
      importance: 4, sourceEvent: 'city_arrival', expiresAt: ttl,
    });
  }

  if (action === 'bail' && result.success) {
    obs.push({
      createdAt: now, category: 'survival',
      text: `Bailed out for $${result.spent?.toFixed(0) ?? '?'}. Need to rebuild and lay low.`,
      relevantCity: player.city,
      importance: 8, sourceEvent: 'arrest', expiresAt: ttl,
    });
  }

  if (action === 'hire_crew' && result.success) {
    obs.push({
      createdAt: now, category: 'opportunity',
      text: `Hired new crew (${result.details?.role ?? 'member'}). Better protected now.`,
      relevantCity: player.city,
      importance: 5, sourceEvent: 'reflection', expiresAt: ttl,
    });
  }

  // Heat warnings
  if ((player.heat ?? 0) >= 70 && result.heatGenerated && result.heatGenerated > 0) {
    obs.push({
      createdAt: now, category: 'survival',
      text: `Heat critical at ${(player.heat ?? 0).toFixed(0)} in ${player.city}! Need to lay low or move.`,
      relevantCity: player.city,
      importance: 9, sourceEvent: 'arrest', expiresAt: ttl,
    });
  }

  // Addiction warnings
  if ((player.addiction_level ?? 0) >= 50) {
    obs.push({
      createdAt: now, category: 'survival',
      text: `Addiction at ${player.addiction_level}%. Getting dependent — consider rehab.`,
      importance: 7, sourceEvent: 'addiction', expiresAt: ttl,
    });
  }

  return obs.slice(0, 2); // max 2 per action
}

/**
 * Generate observation from The Ear intel discovery.
 */
export function generateIntelObservation(
  intel: { intel_category?: string; title?: string; detail?: string; city?: string; drug?: string },
  now: number,
): Omit<StrategicObservation, 'id'> | null {
  const category: ObservationCategory =
    intel.intel_category === 'drug_market' ? 'market' :
    intel.intel_category === 'cop_activity' ? 'threat' :
    intel.intel_category === 'people_movement' ? 'social' :
    intel.intel_category === 'event_intel' ? 'opportunity' :
    intel.intel_category === 'asset_opportunity' ? 'opportunity' :
    'market';

  const text = intel.detail ?? intel.title ?? '';
  if (!text) return null;

  return {
    createdAt: now, category,
    text: `[Intel] ${text}`,
    relevantCity: intel.city, relevantDrug: intel.drug,
    importance: category === 'threat' ? 7 : 5,
    sourceEvent: 'intel',
    expiresAt: now + OBSERVATION_TTL_MS,
  };
}

// ════════════════════════════════════════════════════════════
// STRATEGIC NOTEBOOK FORMATTING FOR LLM PROMPTS
// ════════════════════════════════════════════════════════════

/** Format strategic notebook for LLM prompt (compact) */
export function formatStrategicNotebook(notebook: StrategicNotebook, now: number): string {
  const { observations, intents } = expireStaleEntries(notebook, now);
  if (observations.length === 0 && intents.length === 0) return '';

  const lines: string[] = ['YOUR NOTEBOOK:'];

  // Show observations sorted by importance
  const sortedObs = [...observations].sort((a, b) => b.importance - a.importance);
  for (const o of sortedObs.slice(0, 6)) {
    const age = now - o.createdAt;
    const ageStr = age < 3_600_000 ? `${Math.round(age / 60_000)}m ago` :
                   age < 24 * 3_600_000 ? `${Math.round(age / 3_600_000)}h ago` :
                   `${Math.round(age / (24 * 3_600_000))}d ago`;
    lines.push(`  [${o.category}] ${sanitizeBlock(o.text, 100)} (${ageStr})`);
  }

  if (intents.length > 0) {
    lines.push('');
    lines.push('Current thinking:');
    for (const i of intents.filter(i => i.status === 'active')) {
      lines.push(`  - ${i.priority}: ${sanitizeBlock(i.text, 100)}`);
    }
  }

  lines.push('');
  lines.push('These are your recent observations and ideas. Follow them, ignore them, or change direction.');

  return lines.join('\n');
}

// ════════════════════════════════════════════════════════════
// STRATEGIC REVIEW PROMPT (1 LLM call per game day)
// ════════════════════════════════════════════════════════════

export function buildStrategicReviewPrompt(persona: {
  paragraph: string;
  strategyHint: string;
  rankedAmbitions?: string[];
}, state: {
  city: string | null;
  cash: number;
  heat: number;
  inventory: number;
  drugFocus: string;
  recentActions?: string[];
}): { system: string; user: string } {
  const cashBracket = state.cash < 500 ? 'broke' : state.cash < 5000 ? 'low' : state.cash < 50000 ? 'ok' : 'flush';

  const system = `You are ${persona.strategyHint} dealer. Write 2-3 brief observations about what matters most right now. State your top priority in one sentence. Respond ONLY with JSON: {"observations":["obs1","obs2"],"priority":"one sentence"}`;

  const recent = state.recentActions?.slice(0, 5).join(', ') ?? 'none';
  const user = `City: ${state.city ?? '?'} | Cash: ${cashBracket} ($${state.cash.toFixed(0)}) | Heat: ${state.heat.toFixed(0)} | Inv: ${state.inventory} ${state.drugFocus} | Recent: ${recent}`;

  return { system, user };
}

/**
 * Parse strategic review LLM response into observations + intent.
 */
export function parseStrategicReview(
  raw: string,
  now: number,
  city?: string | null,
  drug?: string,
): { observations: Array<Omit<StrategicObservation, 'id'>>; intent: Omit<StrategicIntent, 'id'> | null } {
  try {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start === -1 || end === -1) return { observations: [], intent: null };

    const parsed = JSON.parse(raw.slice(start, end + 1));
    const obsTexts = Array.isArray(parsed.observations) ? parsed.observations : [];
    const priority = parsed.priority ?? '';

    const observations: Array<Omit<StrategicObservation, 'id'>> = obsTexts.slice(0, 3).map((text: string) => ({
      createdAt: now,
      category: 'market' as ObservationCategory,  // LLM observations default to market
      text: String(text),
      relevantCity: city ?? undefined,
      relevantDrug: drug,
      importance: 6,
      sourceEvent: 'reflection' as ObservationSource,
      expiresAt: now + OBSERVATION_TTL_MS,
    }));

    const intent: Omit<StrategicIntent, 'id'> | null = priority ? {
      createdAt: now,
      text: String(priority),
      priority: 'MEDIUM',
      status: 'active',
      relatedObservations: [],
      expiresAt: now + INTENT_TTL_MS,
    } : null;

    return { observations, intent };
  } catch {
    return { observations: [], intent: null };
  }
}

// ════════════════════════════════════════════════════════════
// LEGACY COMPAT — still used by player-llm.ts and harness-realistic.ts
// ════════════════════════════════════════════════════════════

/** @deprecated Use getStrategicNotebook() */
export function getNotebookFromAiState(aiState: any): NotebookEntry[] {
  if (!aiState) return [];
  let parsed: any;
  try { parsed = typeof aiState === 'string' ? JSON.parse(aiState) : aiState; } catch { return []; }
  return parsed.notebook ?? [];
}

/** @deprecated */
export function evaluateStaleness(
  entry: NotebookEntry,
  currentContext: PlanContext,
  currentVirtualTime: number,
): boolean {
  if (currentVirtualTime - entry.createdAt > 2880 * 30_000) return true;
  const currentHash = hashContext(currentContext);
  if (entry.contextHash !== currentHash) return true;
  return false;
}

/** @deprecated */
export function cleanNotebook(
  notebook: NotebookEntry[],
  currentContext: PlanContext,
  currentVirtualTime: number,
): NotebookEntry[] {
  return notebook.map(entry => {
    if (entry.status !== 'active') return entry;
    if (evaluateStaleness(entry, currentContext, currentVirtualTime)) {
      return { ...entry, status: 'stale' as const };
    }
    return entry;
  });
}

/** @deprecated Use formatStrategicNotebook() */
export function formatNotebookForPrompt(notebook: NotebookEntry[]): string {
  const active = notebook.filter(e => e.status === 'active');
  if (active.length === 0) return '';
  const lines: string[] = ['YOUR CURRENT PLANS:'];
  for (const entry of active.slice(0, 2)) {
    const stepMarker = entry.steps.map((s, i) =>
      i === entry.currentStep ? `>> ${sanitizeBlock(s, 120)}` : `   ${sanitizeBlock(s, 120)}`
    ).join('\n');
    lines.push(`  [${entry.priority}] ${sanitizeBlock(entry.plan, 200)}`);
    lines.push(`  Steps:\n${stepMarker}`);
    lines.push(`  Status: Step ${entry.currentStep + 1}/${entry.steps.length}`);
    lines.push('');
  }
  lines.push('You can follow your plan, modify it, or abandon it based on current conditions.');
  return lines.join('\n');
}


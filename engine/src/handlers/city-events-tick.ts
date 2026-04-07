/**
 * City Events Tick — generates and manages dynamic world events.
 *
 * Every ~30 min, rolls for new events per city. Events modify drug prices,
 * heat gain, and demand for their duration. LLM generates 90s-flavored
 * titles and descriptions. Events surface through The Ear.
 *
 * Integration points:
 * - Buy/sell routes read active events via getActiveEventsForCity()
 * - Ear tick discovers events for players via discoverEventsForPlayer()
 * - Event processor handles city.event.* types
 */

import { v4 as uuid } from 'uuid';
import { query, execute, queryOne } from '../db/sqlite.js';
import { formatCity } from '../utils/format.js';
import {
  EVENT_TEMPLATES, CITY_EVENT_WEIGHTS, CITY_EVENTS_CONFIG,
  EVENT_LLM_PROMPTS, FALLBACK_TITLES,
  type CityEventTemplate, type EventSeverity,
} from '../config/city-events.js';
import { CITY_DRUG_MIX, type Drug } from '../config/drugs.js';
import * as Q from '../db/queries.js';
import { broadcast } from '../stubs/ws-stubs.js';

// ════════════════════════════════════════════════════════════
// TYPES
// ════════════════════════════════════════════════════════════

export interface CityEvent {
  id: string;
  city: string;
  event_type: string;
  title: string;
  description: string | null;
  severity: EventSeverity;
  affected_drugs: string[] | null;
  buy_price_modifier: number;
  sell_price_modifier: number;
  demand_modifier: number;
  heat_modifier: number;
  cop_activity_modifier: number;
  starts_at: Date;
  ends_at: Date;
  duration_hours: number;
  is_public: boolean;
  discovery_chance: number;
  llm_generated: boolean;
}

// ════════════════════════════════════════════════════════════
// vLLM CONFIG (reuse from news-generator pattern)
// ════════════════════════════════════════════════════════════

import { chatCompletion } from '../services/llm-client.js';

async function callVLLM(system: string, user: string): Promise<string> {
  const result = await chatCompletion({
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    max_tokens: CITY_EVENTS_CONFIG.llm_max_tokens,
    temperature: CITY_EVENTS_CONFIG.llm_temperature,
    top_p: 0.9,
  }, 8_000);
  return result.error ? '' : result.content;
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function randRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}


function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Pick 1-2 drugs relevant to this city */
function pickAffectedDrugs(city: string): string[] {
  const mix = CITY_DRUG_MIX[city as keyof typeof CITY_DRUG_MIX];
  if (!mix) return ['cocaine'];

  // Weight by city drug mix
  const entries = Object.entries(mix).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return ['cocaine'];
  const primary = entries[0][0];

  // 50% chance to also affect a secondary drug
  if (Math.random() < 0.5 && entries.length > 1) {
    return [primary, entries[1][0]];
  }
  return [primary];
}

// ════════════════════════════════════════════════════════════
// EVENT GENERATION
// ════════════════════════════════════════════════════════════

/** Pick an event template weighted by base weight + city-specific weight */
function pickEventTemplate(city: string): CityEventTemplate {
  const cityWeights = CITY_EVENT_WEIGHTS[city] ?? {};
  const templates = Object.values(EVENT_TEMPLATES);

  const weighted = templates.map(t => ({
    template: t,
    weight: t.weight * (cityWeights[t.type] ?? 1.0),
  }));

  const totalWeight = weighted.reduce((sum, w) => sum + w.weight, 0);
  let roll = Math.random() * totalWeight;

  for (const w of weighted) {
    roll -= w.weight;
    if (roll <= 0) return w.template;
  }
  return templates[Math.max(0, templates.length - 1)];
}

/** Generate LLM title+description, or fall back to templates */
async function generateEventText(
  template: CityEventTemplate,
  city: string,
  drugs: string[],
): Promise<{ title: string; description: string }> {
  const cityName = formatCity(city);
  const drugName = capitalize(drugs[0] ?? 'product');

  // Try LLM first
  const promptTemplate = EVENT_LLM_PROMPTS[template.type] ?? '';
  const context = promptTemplate
    .replace(/\{city\}/g, cityName)
    .replace(/\{drug\}/g, drugName);

  const llmResult = await callVLLM(
    `You are a street informant in 1996. Write a SHORT, punchy event alert (1 title line + 1-2 sentence description). Gritty, authentic 90s drug culture slang. No emojis. No quotation marks around the title.`,
    `Event context: ${context}\nCity: ${cityName}\nDrugs: ${drugs.join(', ')}\n\nFormat:\nTITLE\nDescription`,
  );

  if (llmResult && llmResult.length > 10) {
    const lines = llmResult.split('\n').filter(l => l.trim());
    if (lines.length >= 2) {
      return {
        title: lines[0].replace(/^["']|["']$/g, '').replace(/^#+\s*/, '').slice(0, 200),
        description: lines.slice(1).join(' ').slice(0, 500),
      };
    }
    if (lines.length === 1) {
      return { title: lines[0].slice(0, 200), description: context };
    }
  }

  // Fallback to template titles
  const fallbacks = FALLBACK_TITLES[template.type] ?? [`Event in ${cityName}`];
  const title = pick(fallbacks)
    .replace(/\{city\}/g, cityName)
    .replace(/\{drug\}/g, drugName);

  return { title, description: context };
}

/** Create a new city event */
async function createCityEvent(city: string): Promise<CityEvent | null> {
  const template = pickEventTemplate(city);

  // Determine affected drugs
  let drugs = template.affected_drugs;
  if (!drugs) {
    drugs = pickAffectedDrugs(city);
  }

  // Randomize modifiers within template ranges
  const buyMod = Math.round(randRange(...template.buy_price_modifier) * 100) / 100;
  const sellMod = Math.round(randRange(...template.sell_price_modifier) * 100) / 100;
  const demandMod = Math.round(randRange(...template.demand_modifier) * 100) / 100;
  const heatMod = Math.round(randRange(...template.heat_modifier) * 100) / 100;
  const copMod = Math.round(randRange(...template.cop_activity_modifier) * 100) / 100;
  const durationHours = Math.round(randRange(...template.duration_hours));

  // Generate text
  const { title, description } = await generateEventText(template, city, drugs);

  const id = uuid();
  const now = new Date();
  const endsAt = new Date(now.getTime() + durationHours * 3600_000);

  await execute(
    `INSERT INTO city_events (id, city, event_type, title, description, severity,
     affected_drugs, buy_price_modifier, sell_price_modifier, demand_modifier,
     heat_modifier, cop_activity_modifier, starts_at, ends_at, duration_hours,
     is_public, discovery_chance, llm_generated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, city, template.type, title, description, template.severity,
      JSON.stringify(drugs), buyMod, sellMod, demandMod,
      heatMod, copMod, now, endsAt, durationHours,
      template.is_public ? 1 : 0, template.discovery_chance,
      title !== description ? 1 : 0,
    ],
  );

  const event: CityEvent = {
    id, city, event_type: template.type, title, description,
    severity: template.severity, affected_drugs: drugs,
    buy_price_modifier: buyMod, sell_price_modifier: sellMod,
    demand_modifier: demandMod, heat_modifier: heatMod,
    cop_activity_modifier: copMod, starts_at: now, ends_at: endsAt,
    duration_hours: durationHours, is_public: template.is_public,
    discovery_chance: template.discovery_chance, llm_generated: true,
  };

  // Dispatch game event for cascade system
  await Q.dispatchEvent('city.event.started', {
    city,
    event_id: id,
    event_type: template.type,
    title,
    severity: template.severity,
    affected_drugs: drugs,
    sell_price_modifier: sellMod,
    buy_price_modifier: buyMod,
    duration_hours: durationHours,
  }, { priority: 'high', energy: 0.5 });

  // Push public events to all players in the city via WebSocket
  if (template.is_public) {
    broadcast({
      type: 'city_event',
      data: {
        city,
        title,
        description,
        severity: template.severity,
        affected_drugs: drugs,
        duration_hours: durationHours,
      },
    });
  }

  return event;
}

// ════════════════════════════════════════════════════════════
// MAIN TICK — called from lifecycle-tick
// ════════════════════════════════════════════════════════════

const ALL_CITIES = ['new_york', 'los_angeles', 'miami', 'chicago', 'houston', 'detroit', 'amsterdam', 'medellin', 'tijuana'];

/**
 * Process city events — generate new events, clean expired ones.
 * Called every CITY_EVENTS_CONFIG.generation_interval ticks (~30 min).
 */
export async function processCityEventsTick(): Promise<void> {
  // Clean expired events
  await execute(`DELETE FROM city_events WHERE ends_at < datetime('now', '-1 hours')`);

  let totalActive = 0;
  let generated = 0;
  let skippedMax = 0;
  let skippedGap = 0;
  let skippedRoll = 0;

  for (const city of ALL_CITIES) {
    try {
      // Check current active event count
      const active = await query<any>(
        `SELECT COUNT(*) as cnt FROM city_events WHERE city = ? AND ends_at > datetime('now')`,
        [city],
      );
      const activeCount = active[0]?.cnt ?? 0;
      totalActive += activeCount;

      if (activeCount >= CITY_EVENTS_CONFIG.max_events_per_city) { skippedMax++; continue; }

      // Check minimum gap
      const recent = await queryOne<any>(
        'SELECT starts_at FROM city_events WHERE city = ? ORDER BY starts_at DESC LIMIT 1',
        [city],
      );
      if (recent) {
        const gapMs = Date.now() - new Date(recent.starts_at).getTime();
        if (gapMs < CITY_EVENTS_CONFIG.min_gap_hours * 3600_000) { skippedGap++; continue; }
      }

      // Roll for event generation
      if (Math.random() > CITY_EVENTS_CONFIG.base_generation_chance) { skippedRoll++; continue; }

      // Generate event
      const event = await createCityEvent(city);
      if (event) {
        generated++;
        const drugList = event.affected_drugs?.join(', ') ?? 'all';
        const mods: string[] = [];
        if (event.heat_modifier !== 1.0) mods.push(`heat ${event.heat_modifier > 1 ? '+' : ''}${Math.round((event.heat_modifier - 1) * 100)}%`);
        if (event.sell_price_modifier !== 1.0) mods.push(`sell ${event.sell_price_modifier > 1 ? '+' : ''}${Math.round((event.sell_price_modifier - 1) * 100)}%`);
        if (event.buy_price_modifier !== 1.0) mods.push(`buy ${event.buy_price_modifier > 1 ? '+' : ''}${Math.round((event.buy_price_modifier - 1) * 100)}%`);
        if (event.demand_modifier !== 1.0) mods.push(`demand ${event.demand_modifier > 1 ? '+' : ''}${Math.round((event.demand_modifier - 1) * 100)}%`);
        console.log(
          `[city-events] Generated: ${formatCity(city)} "${event.title}" — ${mods.join(', ')} ${drugList}. Duration: ${event.duration_hours}h.`
        );
      }
    } catch (err: any) {
      // Per-city failure is non-fatal
      console.warn(`[city-events] ${city} generation failed: ${err.message}`);
    }
  }

  console.log(
    `[city-events] Tick complete: ${totalActive} active events across ${ALL_CITIES.length} cities. Generated: ${generated}. Skipped: ${skippedMax} at max, ${skippedGap} gap, ${skippedRoll} roll.`
  );
}

// ════════════════════════════════════════════════════════════
// PUBLIC API — used by buy/sell routes and ear-tick
// ════════════════════════════════════════════════════════════

/**
 * Get all active events for a city.
 * Used by buy/sell routes to apply price modifiers.
 */
export async function getActiveEventsForCity(city: string): Promise<CityEvent[]> {
  return query<CityEvent>(
    `SELECT * FROM city_events WHERE city = ? AND starts_at <= datetime('now') AND ends_at > datetime('now')`,
    [city],
  );
}

/**
 * Calculate combined event modifiers for a drug in a city.
 * Returns multipliers for buy price, sell price, heat, and demand.
 */
export async function getCityEventModifiers(city: string, drugType: string): Promise<{
  buy_mod: number;
  sell_mod: number;
  heat_mod: number;
  demand_mod: number;
  active_events: Array<{ title: string; type: string; severity: string }>;
}> {
  const events = await getActiveEventsForCity(city);

  let buyMod = 1.0;
  let sellMod = 1.0;
  let heatMod = 1.0;
  let demandMod = 1.0;
  const activeEvents: Array<{ title: string; type: string; severity: string }> = [];

  for (const event of events) {
    // Check if this drug is affected
    let affected: string[] | null = null;
    try {
      affected = typeof event.affected_drugs === 'string'
        ? JSON.parse(event.affected_drugs as any)
        : event.affected_drugs;
    } catch { affected = null; }

    if (affected && affected.length > 0 && !affected.includes(drugType)) continue;

    buyMod *= event.buy_price_modifier;
    sellMod *= event.sell_price_modifier;
    heatMod *= event.heat_modifier;
    demandMod *= event.demand_modifier;
    activeEvents.push({ title: event.title, type: event.event_type, severity: event.severity });
  }

  return {
    buy_mod: Math.round(buyMod * 100) / 100,
    sell_mod: Math.round(sellMod * 100) / 100,
    heat_mod: Math.round(heatMod * 100) / 100,
    demand_mod: Math.round(demandMod * 100) / 100,
    active_events: activeEvents,
  };
}

/**
 * Discover active events for a player via The Ear.
 * Called from ear-tick. Creates street_intel entries for discovered events.
 */
export async function discoverEventsForPlayer(playerId: string, city: string): Promise<number> {
  const events = await getActiveEventsForCity(city);
  let discovered = 0;

  for (const event of events) {
    // Public events are auto-discovered
    if (event.is_public) {
      // Check if already has intel for this event
      const existing = await queryOne<any>(
        `SELECT id FROM street_intel WHERE player_id = ? AND data LIKE ? AND expires_at > datetime('now')`,
        [playerId, `%"event_id":"${event.id}"%`],
      );
      if (existing) continue;

      await createEventIntel(playerId, event);
      discovered++;
      continue;
    }

    // Non-public: roll discovery chance
    if (Math.random() > event.discovery_chance) continue;

    // Check dedup
    const existing = await queryOne<any>(
      `SELECT id FROM street_intel WHERE player_id = ? AND data LIKE ? AND expires_at > datetime('now')`,
      [playerId, `%"event_id":"${event.id}"%`],
    );
    if (existing) continue;

    await createEventIntel(playerId, event);
    discovered++;
  }

  return discovered;
}

/** Create a street_intel entry for a discovered city event */
async function createEventIntel(playerId: string, event: CityEvent): Promise<void> {
  // Determine intel type based on event effect
  let intelType = 'upcoming_event';
  if (event.sell_price_modifier > 1.1) intelType = 'hot_sell';
  else if (event.buy_price_modifier < 0.9) intelType = 'cheap_buy';

  // Calculate modifier value for Ear price effect
  let modifier: number | null = null;
  if (event.sell_price_modifier > 1.1) {
    modifier = event.sell_price_modifier - 1.0; // positive = sell boost
  } else if (event.buy_price_modifier < 0.9) {
    modifier = -(1.0 - event.buy_price_modifier); // negative = buy discount
  }

  const drugs = typeof event.affected_drugs === 'string'
    ? JSON.parse(event.affected_drugs as any)
    : event.affected_drugs;
  const drugLabel = drugs?.length ? drugs.map(capitalize).join(', ') : 'all product';

  await Q.createIntel({
    player_id: playerId,
    intel_category: 'event_intel',
    intel_type: intelType,
    city: event.city,
    title: event.title,
    detail: event.description ?? `${event.title} — affecting ${drugLabel} in ${formatCity(event.city)}.`,
    data: JSON.stringify({
      event_id: event.id,
      event_type: event.event_type,
      severity: event.severity,
      affected_drugs: drugs,
      buy_mod: event.buy_price_modifier,
      sell_mod: event.sell_price_modifier,
      heat_mod: event.heat_modifier,
      duration_hours: event.duration_hours,
    }),
    source_ring: event.severity === 'crisis' ? 'partner' : event.severity === 'major' ? 'network' : 'street',
    accuracy: event.is_public ? 0.95 : 0.75,
    modifier_value: modifier,
    expires_at: event.ends_at,
  });
}

/**
 * Get all active events across all cities (for dashboard/API).
 */
export async function getAllActiveEvents(): Promise<CityEvent[]> {
  return query<CityEvent>(
    `SELECT * FROM city_events WHERE starts_at <= datetime('now') AND ends_at > datetime('now') ORDER BY starts_at DESC`,
  );
}

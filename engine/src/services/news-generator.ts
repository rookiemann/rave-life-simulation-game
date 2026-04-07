/**
 * Dynamic News Generator — LLM-powered news content from real game events.
 *
 * Queries recent completed events and street intel, then calls vLLM to generate
 * 90s underground newspaper style news blurbs, ticker headlines, and zine articles.
 * All results are cached in-memory with short TTLs.
 */

import { query } from '../db/sqlite.js';
import { chatCompletion } from './llm-client.js';

// ── Types ────────────────────────────────────────────────

export interface NewsArticle {
  headline: string;
  body: string;
  city: string;
  category: string;
  generatedAt: number;
}

export interface ZineArticle {
  title: string;
  content: string;
  style: 'zine' | 'clipping' | 'terminal' | 'whisper';
  category: string;
  generatedAt: number;
}

// ── Event Type to Category Mapping ───────────────────────

const EVENT_CATEGORY: Record<string, string> = {
  'arrest':                'crime',
  'arrest.executed':       'crime',
  'production.raided':     'crime',
  'interaction.turf_war':  'turf',
  'rival.territorial':     'turf',
  'supply.disrupted':      'market',
  'supply.restored':       'market',
  'hit.resolved':          'violence',
  'venue.acquired':        'business',
  'travel.arrival':        'movement',
  'transaction.routine':   'market',
};

function eventCategory(eventType: string): string {
  return EVENT_CATEGORY[eventType] ?? 'street';
}

// ── Cache ────────────────────────────────────────────────

interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

const cache = new Map<string, CacheEntry<any>>();

const CACHE_TTL = {
  cityNews: 5 * 60 * 1000,       // 5 minutes
  worldHeadlines: 3 * 60 * 1000, // 3 minutes
  zineArticle: 10 * 60 * 1000,   // 10 minutes
};

function getCached<T>(key: string, ttlMs: number): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > ttlMs) {
    cache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setCache<T>(key: string, data: T): void {
  cache.set(key, { data, timestamp: Date.now() });
}

// ── vLLM Helper ──────────────────────────────────────────

async function callVLLM(
  system: string,
  user: string,
  maxTokens: number,
  temperature: number,
): Promise<string> {
  try {
    const result = await chatCompletion({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      max_tokens: maxTokens,
      temperature,
      top_p: 0.9,
    }, 10_000);
    if (result.error) return '';
    return (result.content ?? '').trim();
  } catch {
    return '';
  }
}

// ── Event Summary Builder ────────────────────────────────

interface EventRow {
  event_type: string;
  payload: string;
  outcome: string | null;
  created_at: string;
}

interface IntelRow {
  intel_category: string;
  title: string;
  detail: string;
  city: string;
}

function buildEventSummary(events: EventRow[], intel: IntelRow[]): string {
  const parts: string[] = [];

  for (const e of events.slice(0, 10)) {
    try {
      const p = typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload;
      const type = e.event_type.replace(/\./g, ' ');
      // Extract only key fields to keep it compact
      const who = p.agent_name ?? p.player_name ?? '';
      const what = p.drug ?? p.target ?? p.reason ?? '';
      const detail = [who, what].filter(Boolean).join(', ');
      parts.push(detail ? `${type}: ${detail}` : type);
    } catch {
      parts.push(e.event_type);
    }
  }

  for (const i of intel.slice(0, 5)) {
    parts.push(`intel: ${i.title}`);
  }

  return parts.join('. ') || 'quiet streets, nothing happening';
}

function buildWorldSummary(events: EventRow[]): string {
  const counts: Record<string, Record<string, number>> = {};

  for (const e of events) {
    try {
      const p = typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload;
      const city = p.city ?? 'unknown';
      const type = e.event_type.replace(/\./g, ' ');
      if (!counts[type]) counts[type] = {};
      counts[type][city] = (counts[type][city] ?? 0) + 1;
    } catch {
      // skip malformed
    }
  }

  const parts: string[] = [];
  for (const [type, cities] of Object.entries(counts)) {
    for (const [city, count] of Object.entries(cities)) {
      parts.push(`${count} ${type} in ${city.replace(/_/g, ' ')}`);
    }
  }

  return parts.join(', ') || 'streets are quiet across all cities';
}

// ── Parse Helpers ────────────────────────────────────────

function parseNewsBlurbs(raw: string, city: string): NewsArticle[] {
  if (!raw) return [];

  const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
  const articles: NewsArticle[] = [];

  for (const line of lines) {
    // Expect: HEADLINE - body text
    const dashIdx = line.indexOf(' - ');
    if (dashIdx < 3) continue; // skip lines without proper format

    const headline = line.slice(0, dashIdx).trim();
    const body = line.slice(dashIdx + 3).trim();

    if (!headline || !body || body.length < 10) continue;

    articles.push({
      headline: headline.replace(/^\d+[\.\)]\s*/, ''), // strip any numbering
      body,
      city,
      category: 'street',
      generatedAt: Date.now(),
    });
  }

  return articles.slice(0, 3);
}

// ── Zine Style Picker ────────────────────────────────────

const ZINE_STYLES: ZineArticle['style'][] = ['zine', 'clipping', 'terminal', 'whisper'];
const ZINE_TOPICS = ['drug economy', 'police tactics', 'rave scene', 'survival', 'hustler wisdom'];

// ════════════════════════════════════════════════════════════
// PUBLIC API
// ════════════════════════════════════════════════════════════

/**
 * Generate 90s underground newspaper blurbs for a city based on recent events.
 */
export async function generateCityNews(city: string): Promise<NewsArticle[]> {
  const cacheKey = `city-news:${city}`;
  const cached = getCached<NewsArticle[]>(cacheKey, CACHE_TTL.cityNews);
  if (cached) return cached;

  // Query recent completed events for this city
  const events = await query<EventRow>(
    `SELECT event_type, payload, outcome, created_at FROM event_queue
     WHERE status = 'complete' AND JSON_EXTRACT(payload, '$.city') = ?
     AND created_at > datetime('now', '-2 hours')
     ORDER BY created_at DESC LIMIT 20`,
    [city],
  );

  // Query recent street intel
  const intel = await query<IntelRow>(
    `SELECT intel_category, title, detail, city FROM street_intel
     WHERE city = ? AND discovered_at > datetime('now', '-2 hours')
     ORDER BY discovered_at DESC LIMIT 10`,
    [city],
  );

  const summary = buildEventSummary(events, intel);
  const cityDisplay = city.replace(/_/g, ' ');

  const raw = await callVLLM(
    'You are a 1996 underground newspaper editor. Write gritty street news.',
    `Write 3 short news blurbs (2-3 sentences each) for ${cityDisplay} based on these events:\n${summary}\nFormat: Each blurb on its own line. Headline in ALL CAPS followed by a dash then the story. No numbering.`,
    300,
    0.85,
  );

  const articles = parseNewsBlurbs(raw, city);

  // Assign categories from events if possible
  if (articles.length > 0 && events.length > 0) {
    const cats = events.map(e => eventCategory(e.event_type));
    for (let i = 0; i < articles.length; i++) {
      articles[i].category = cats[i % cats.length];
    }
  }

  setCache(cacheKey, articles);
  return articles;
}

/**
 * Generate world-wide one-line ticker headlines.
 */
export async function generateWorldHeadlines(): Promise<string[]> {
  const cacheKey = 'world-headlines';
  const cached = getCached<string[]>(cacheKey, CACHE_TTL.worldHeadlines);
  if (cached) return cached;

  const events = await query<EventRow>(
    `SELECT event_type, payload, outcome, created_at FROM event_queue
     WHERE status = 'complete'
     AND created_at > datetime('now', '-1 hours')
     ORDER BY created_at DESC LIMIT 15`,
  );

  const summary = buildWorldSummary(events);

  const raw = await callVLLM(
    'You are a 1996 underground wire service. Write one-line ticker headlines.',
    `Write 5 punchy one-line news ticker headlines based on: ${summary}.\nStyle: street slang, 90s drug culture. Each line is one headline. No labels.`,
    150,
    0.90,
  );

  const headlines = raw
    .split('\n')
    .map(l => l.replace(/^\d+[\.\)]\s*/, '').trim())
    .filter(l => l.length > 5);

  setCache(cacheKey, headlines);
  return headlines;
}

/**
 * Generate a zine-style feature article for downtime reading.
 */
export async function generateZineArticle(context: {
  city?: string;
  playerRing?: string;
  events?: string[];
}): Promise<ZineArticle> {
  const city = context.city ?? 'new_york';
  const cacheKey = `zine:${city}`;
  const cached = getCached<ZineArticle>(cacheKey, CACHE_TTL.zineArticle);
  if (cached) return cached;

  const cityDisplay = city.replace(/_/g, ' ');
  const topic = ZINE_TOPICS[Math.floor(Math.random() * ZINE_TOPICS.length)];
  const style = ZINE_STYLES[Math.floor(Math.random() * ZINE_STYLES.length)];

  const raw = await callVLLM(
    'You are writing for a 1996 underground street zine. Raw, authentic, no filter.',
    `Write one short article (4-6 sentences) about life on the streets in ${cityDisplay}.\nTopic: ${topic}.\nMake it feel like a photocopy zine from 1996.`,
    200,
    0.95,
  );

  if (!raw) {
    const empty: ZineArticle = {
      title: '',
      content: '',
      style,
      category: topic,
      generatedAt: Date.now(),
    };
    return empty;
  }

  // Try to extract a title from the first line if it looks like one
  const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
  let title = topic.toUpperCase();
  let content = raw;

  if (lines.length > 1) {
    const firstLine = lines[0];
    // If first line is short and looks like a title
    if (firstLine.length < 60 && !firstLine.endsWith('.')) {
      title = firstLine.replace(/^#+\s*/, '').replace(/[*_]/g, '');
      content = lines.slice(1).join(' ');
    }
  }

  const article: ZineArticle = {
    title,
    content,
    style,
    category: topic,
    generatedAt: Date.now(),
  };

  setCache(cacheKey, article);
  return article;
}

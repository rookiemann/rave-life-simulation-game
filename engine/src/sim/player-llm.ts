/**
 * LLM Player Decision Engine — routes player decisions through prompt strategies.
 *
 * 6 distinct personas (one per drug type) with rich backstories.
 * Each decision gathers full game state, builds a structured prompt,
 * calls the configured LLM provider, and parses a JSON action response.
 * Falls back to rule-based makePlayerDecision() on LLM failure.
 */

import * as Q from '../db/queries.js';
import { DRUGS, CITIES, CITY_SELL_PRICES, CITY_CONFIG, STARTING } from '../config/game.js';
import { CITY_BUY_COEFFICIENT, getCityAdjustedBuyPrice } from '../config/drugs.js';
import type { City, Drug } from '../config/game.js';
import type {
  Player, PlayerInventory, DrugConnection, Spot,
  PlayerRelationship, PlayerMemory, PrisonCase, StreetIntel, Travel, CrewMember, CityMarketState,
} from '../db/models.js';
import { makePlayerDecision } from './player-ai.js';
import type { PlayerAction } from './player-ai.js';
import { SPOT_TYPE_DEFAULTS } from '../db/spot-templates.js';
import { sanitizeForPrompt } from './sanitize.js';
import { getHour, isWeekend as clockIsWeekend, formatTimeFull } from './sim-clock.js';
import { getTimePeriod, getTimePeriodLabel } from '../engine/time-of-day.js';
import {
  getNotebookFromAiState, formatNotebookForPrompt, cleanNotebook,
  buildPlanContext,
} from '../brain/planning-engine.js';
import {
  formatRelationshipsForPrompt, getRelationshipRecommendations, getApproachablePlayers,
  formatRelationshipsForPromptFromCache, getRelationshipRecommendationsFromCache, getApproachablePlayersFromCache,
} from './player-social.js';
import { getAvailableAssets } from '../config/asset-catalog.js';
import { getRingFromValue } from '../engine/ring.js';
import { RINGS } from '../config/economy.js';
import { buildCompanionContextForBoss } from './companion-ai.js';

// ── LLM Configuration (provider-aware) ───────────────────

import { getLLMConfig, getPlayerDecisionParams, isOpenRouter, getProprioceptionLimits } from '../config/providers.js';
import { chatCompletion } from '../services/llm-client.js';

// ── Prompt Strategy Configuration ────────────────────────
// Set via PROMPT_STRATEGY env var: 'hybrid' (default) | 'single-shot'

import type { LLMCaller, LLMStepResult, ChainResult } from './prompt-strategy.js';
import { runChain } from './prompt-strategy.js';
import { createHybridStrategy } from './strategies/hybrid.js';

const PROMPT_STRATEGY = process.env.PROMPT_STRATEGY ?? 'hybrid';

// Lazy-initialized strategy instance
let _activeStrategy: import('./prompt-strategy.js').PromptStrategy | undefined;
async function getActiveStrategy(): Promise<import('./prompt-strategy.js').PromptStrategy> {
  if (!_activeStrategy) {
    if (PROMPT_STRATEGY === 'single-shot') {
      // Lazy import to avoid circular — wraps legacy buildPrompt/parseActionResponse
      const { createSingleShotStrategy } = await import('./strategies/single-shot.js');
      _activeStrategy = createSingleShotStrategy(buildPrompt, parseActionResponse) as import('./prompt-strategy.js').PromptStrategy;
    } else {
      _activeStrategy = createHybridStrategy();
    }
  }
  return _activeStrategy!;
}

/** LLM caller adapter for the chain runner — routes to local vLLM or OpenRouter */
const vllmCaller: LLMCaller = {
  async call(params): Promise<LLMStepResult> {
    const decisionParams = getPlayerDecisionParams();
    const result = await chatCompletion({
      messages: params.messages as any,
      max_tokens: params.maxTokens,
      temperature: params.temperature,
      top_p: decisionParams.top_p,
      repetition_penalty: decisionParams.repetition_penalty,
      stop: params.stop ?? decisionParams.stop,
      response_format: params.schema ? { type: 'json_object' } : undefined,
    }, 30_000);

    if (result.error) {
      return { raw: '', latencyMs: result.latencyMs, tokensGenerated: 0, error: result.error };
    }

    const content = result.content;
    return { raw: content, latencyMs: result.latencyMs, tokensGenerated: result.usage?.completion_tokens ?? 0 };
  },
};

// ── Persona Definitions ──────────────────────────────────

export interface PlayerPersona {
  name: string;
  drug: Drug;
  homeCity: City;
  strategy: string;
  backstory: string;
  decisionStyle: string;
}

export const PERSONAS: PlayerPersona[] = [
  // ── COCAINE (3) ────────────────────────────────────────
  {
    name: 'Rico',
    drug: 'cocaine',
    homeCity: 'medellin',
    strategy: 'aggressive',
    backstory: `Rico grew up in the barrios of Medellín, running errands for local cartels since age 12. Now 24, he controls a pipeline from Colombian labs to the Miami club scene. He's fearless, impatient, and believes in moving product fast — sitting on inventory is for cowards. He respects loyalty above all and will burn connections that flake on him.`,
    decisionStyle: 'Bold and decisive. Prefers large buys, fast sells, and expanding to new cities. Willing to operate at higher heat levels than others.',
  },
  {
    name: 'Dre',
    drug: 'cocaine',
    homeCity: 'new_york',
    strategy: 'steady',
    backstory: `Dre is a 31-year-old Harlem native who built his cocaine operation from a single corner into a multi-block network. He's methodical and disciplined — never flashy, never reckless. He keeps a tight crew, pays on time, and reinvests every dollar. He learned from watching older dealers get locked up for showing off.`,
    decisionStyle: 'Disciplined and steady. Moderate deal sizes, consistent schedule. Keeps heat under 40. Builds tier slowly and reliably. Stays in NYC unless forced to move.',
  },
  {
    name: 'Fuego',
    drug: 'cocaine',
    homeCity: 'miami',
    strategy: 'traveler',
    backstory: `Fuego is a 27-year-old Cuban-American from Little Havana who runs cocaine along the I-95 corridor. Miami to NYC is his bread and butter, but he'll hit Houston or Chicago if prices spike. He drives everything himself — never trusts couriers. Fast talker, faster driver, always calculating the next arbitrage play.`,
    decisionStyle: 'Arbitrage-focused. Buys where cocaine is cheap, sells where demand is highest. Travels constantly. Watches price differences between cities obsessively.',
  },
  // ── ECSTASY (3) ────────────────────────────────────────
  {
    name: 'Luna',
    drug: 'ecstasy',
    homeCity: 'amsterdam',
    strategy: 'clubs',
    backstory: `Luna is a 22-year-old Dutch raver who turned her connections in Amsterdam's club scene into a lucrative ecstasy operation. She knows every DJ, promoter, and doorman from Amsterdam to NYC. She times her sales to weekend peaks and party events, and has an instinct for reading crowd energy. She avoids violence and prefers charm over force.`,
    decisionStyle: 'Strategic and timing-focused. Buys in Amsterdam where it\'s cheap, sells at peak nightlife hours. Prioritizes weekend and evening sales. Avoids unnecessary heat.',
  },
  {
    name: 'Molly',
    drug: 'ecstasy',
    homeCity: 'chicago',
    strategy: 'volume',
    backstory: `Molly is a 25-year-old Chicago warehouse party promoter who realized she could make more selling pills than throwing events. She moves massive quantities — 500 to 1,000 pills per weekend through her network of party kids and ravers. She's bubbly on the surface but ruthlessly efficient underneath. She tracks every pill, every dollar, every customer.`,
    decisionStyle: 'High-volume, weekend-focused. Sells huge quantities at raves and clubs. Buys in bulk for best margins. Tracks inventory carefully. Active Thursday through Sunday.',
  },
  {
    name: 'Zen',
    drug: 'ecstasy',
    homeCity: 'los_angeles',
    strategy: 'underground',
    backstory: `Zen is a 29-year-old LA underground scene veteran who only sells at exclusive invite-only events and hidden warehouse raves. He deals in premium product — tested, pure, and expensive. Small quantities, high margins, zero heat. His customers are loyal and discreet. He considers himself an artist, not a dealer.`,
    decisionStyle: 'Premium and cautious. Small quantities at high margins. Only sells at raves and clubs. Keeps heat below 20 at all times. Quality over quantity.',
  },
  // ── MARIJUANA (3) ──────────────────────────────────────
  {
    name: 'Slim',
    drug: 'marijuana',
    homeCity: 'tijuana',
    strategy: 'volume',
    backstory: `Slim is a 30-year-old Texan who grew up on the border. He drives product from Tijuana through Houston to every US city. His operation is about volume — low margins, massive quantities. He's patient, methodical, and runs the tightest books in the game. He never touches hard drugs and considers marijuana practically legal.`,
    decisionStyle: 'Volume-focused and patient. Makes large bulk purchases at low tiers, sells steadily across multiple cities. Keeps heat very low. Travels frequently for arbitrage.',
  },
  {
    name: 'Herb',
    drug: 'marijuana',
    homeCity: 'houston',
    strategy: 'steady',
    backstory: `Herb is a 34-year-old Houston homegrown dealer who's been selling weed since high school. He knows every park, diner, and back alley in the city. He doesn't travel — Houston is his world. He has the deepest local connections of anyone, and his customers come to him. Slow and steady, he's been at it 15 years without a single arrest.`,
    decisionStyle: 'Local and reliable. Stays in Houston. Frequent small sells at familiar spots. Maximizes connection tiers. Never takes risks. The definition of steady income.',
  },
  {
    name: 'Cheech',
    drug: 'marijuana',
    homeCity: 'detroit',
    strategy: 'aggressive',
    backstory: `Cheech is a 26-year-old Detroit hustler who treats marijuana like a war — push hard, push fast, dominate every corner. He doesn't have the patience for slow builds. He buys everything he can afford, sells everywhere he can reach, and if that means heat climbs, so be it. He figures marijuana heat is manageable — it's not cocaine.`,
    decisionStyle: 'Aggressive volume. Buys maximum quantities, sells at every spot available. Willing to take heat for higher turnover. Expands to new spots constantly.',
  },
  // ── BENZOS (1) ─────────────────────────────────────────
  {
    name: 'Doc',
    drug: 'benzos',
    homeCity: 'detroit',
    strategy: 'steady',
    backstory: `Doc is a 35-year-old former pharmacy tech from Detroit who lost his license and turned to script fraud. He doctor-shops across the Midwest, filling Valium and Xanax prescriptions at every clinic that'll take him. He operates quietly, selling benzos to a steady clientele through trusted spots. He never makes waves, never draws attention, and his operation runs like clockwork. He's the tortoise in a world of hares.`,
    decisionStyle: 'Conservative and methodical. Small, frequent transactions. Stays in familiar territory. Keeps heat under 20 at all costs. Prioritizes tier progression and reliability.',
  },
  // ── STEROIDS (1) ──────────────────────────────────────
  {
    name: 'Bulk',
    drug: 'steroids',
    homeCity: 'houston',
    strategy: 'steady',
    backstory: `Bulk is a 30-year-old former personal trainer from Houston who got deep into the gym scene and realized the real money was in home-synthesized testosterone and Deca. He cooks vials in a rented garage, sells to bodybuilders and gym rats across Texas. He keeps his circle tight — every buyer is a gym regular he's trained with. Quality product, no drama, cash only.`,
    decisionStyle: 'Gym network focused. Sells through personal connections at gyms and fitness spots. Steady production, moderate quantities. Keeps a low profile and avoids nightlife heat.',
  },
  // ── ROHYPNOL (1) ──────────────────────────────────────
  {
    name: 'Roche',
    drug: 'rohypnol',
    homeCity: 'miami',
    strategy: 'traveler',
    backstory: `Roche is a 29-year-old Miami hustler who runs Rohypnol up from Tijuana through a network of border mules. The pills come cheap from Mexican pharmacies and sell at ten times the price in Miami and LA club scenes. He flies the Miami-Tijuana-LA triangle, keeping stash houses in each city. He's smooth, bilingual, and knows every customs gap on the southern border.`,
    decisionStyle: 'Cross-border smuggler. Buys bulk in Tijuana, distributes in Miami and LA. Travels frequently, keeps multiple stash spots. High risk tolerance on transport, low profile on sales.',
  },
  // ── KETAMINE (3) ───────────────────────────────────────
  {
    name: 'Kat',
    drug: 'ketamine',
    homeCity: 'los_angeles',
    strategy: 'traveler',
    backstory: `Kat is a 26-year-old LA party girl turned ketamine dealer. She follows the rave circuit from LA to NYC to Miami, selling at after-parties and underground events. She's adaptable, social, and always moving. She uses flights, keeps multiple stash spots, and has connections in every major city.`,
    decisionStyle: 'Mobile and opportunistic. Travels frequently, sells at nightlife spots. Uses flights over driving when possible. Keeps multiple city connections active.',
  },
  {
    name: 'Khole',
    drug: 'ketamine',
    homeCity: 'miami',
    strategy: 'clubs',
    backstory: `Khole is a 24-year-old Miami Beach club kid who deals ketamine at the hottest venues on South Beach. He knows every bouncer, every VIP host, every after-hours spot. He sells exclusively in clubs and strip clubs where ketamine commands premium prices. He's flashy, charismatic, and lives the nightlife he sells to.`,
    decisionStyle: 'Club-exclusive. Only sells at clubs and strip clubs. Weekend warrior — most active Friday through Sunday. Charges premium. Keeps heat low through venue connections.',
  },
  {
    name: 'Drip',
    drug: 'ketamine',
    homeCity: 'new_york',
    strategy: 'steady',
    backstory: `Drip is a 30-year-old Brooklyn artist who fell into the ketamine trade through the art world. Gallery openings, loft parties, underground shows — his clientele are creative types who buy consistently. He keeps a tight operation, same spots, same routine. He's not trying to get rich, just trying to sustain his lifestyle while making art.`,
    decisionStyle: 'Routine-focused. Sells at the same spots regularly. Moderate quantities. Avoids travel unless necessary. Keeps heat under 30. Tier progression through loyalty.',
  },
  // ── GHB (3) ────────────────────────────────────────────
  {
    name: 'Ghost',
    drug: 'ghb',
    homeCity: 'miami',
    strategy: 'underground',
    backstory: `Ghost is a 28-year-old Miami native who operates in the shadows of the underground club scene. He produces GHB himself when prices are high and buys when they're low. He's paranoid about heat, never sells more than small quantities at once, and keeps his operation invisible to law enforcement. If heat rises above 30, he goes completely dark.`,
    decisionStyle: 'Cautious and low-profile. Small transactions, avoids high-heat situations. Lays low proactively. Explores for hidden spots. Values safety over profit.',
  },
  {
    name: 'Juice',
    drug: 'ghb',
    homeCity: 'houston',
    strategy: 'volume',
    backstory: `Juice is a 27-year-old Houston party promoter who discovered GHB was the cheapest drug to move in bulk. He pushes volume through house parties, motel meetups, and strip clubs. He's not cautious — he believes GHB flies under the radar because cops don't take it seriously. He buys as much as he can carry and sells until it's gone.`,
    decisionStyle: 'Volume-first. Buys maximum GHB quantities, sells aggressively at every opportunity. Takes advantage of GHB being low-priority for law enforcement. Active daily.',
  },
  {
    name: 'Siren',
    drug: 'ghb',
    homeCity: 'los_angeles',
    strategy: 'clubs',
    backstory: `Siren is a 25-year-old LA nightlife veteran who deals GHB exclusively through the club and rave circuit. She's strategic about timing — GHB sells best at 2 AM when the night is deepest. She keeps small quantities, sells fast, and disappears before anyone notices. Her regulars know to find her at the right venue at the right hour.`,
    decisionStyle: 'Timing-focused nightlife dealer. Sells at clubs and raves during late-night hours. Small batches, quick turnover. Very heat-conscious. Weekend-heavy schedule.',
  },
];

// ── State Gathering ──────────────────────────────────────

export interface PlayerGameState {
  player: Player;
  inventory: PlayerInventory[];
  connections: DrugConnection[];
  spots: Spot[];
  crew: any[];
  activeCases: any[];
  activeIntel: any[];
  marketStates: any[];
  allCityMarkets?: any[];
  activeTravel: any;
  undiscoveredSpotCount: number;
  totalSpotCount: number;
  aiState: any;
  relationshipContext: string;
  socialRecommendations: string[];
  approachablePlayers: Array<{ id: string; name: string; spotName: string | null; relationship: string; trust: number }>;
  skills: Record<string, number>;
  currentCityHeat: number;
  cityHeats: Array<{ city: string; heat: number }>;
  totalAssetValue: number;
  ownedAssets: Array<{ name: string; category: string; value: number; visible: boolean; seizable: boolean }>;
  ringLevel: string;
  ringLabel: string;
  nextRing: string | null;
  nextRingThreshold: number | null;
  leaderboardRank: number;
  leaderboardTotal: number;
  leaderboardNearby: Array<{ name: string; rank: number; value: number }>;
  visibleAssetValue: number;
  recentRobberies: { count: number; cashLost: number; drugLost: number };
  companionState: {
    id: string;
    name: string;
    city: string;
    cash: number;
    mood: string;
    revenueOwed: number;
    authorityLevel: number;
    inventory: Array<{ drug_type: string; quantity: number }>;
    recentMessages: Array<{ content: string; direction: 'in' | 'out' }>;
    bondNarrative: string;
    trustScore: number;
    loyaltyTier: string;
    status: string;
    heat: number;
  } | null;
  // Phase C enrichment
  territoryShare: { drug: string; share: number; priceBonus: number } | null;
  activeCityEvents: Array<{ name: string; heat_modifier: number; demand_modifier: number; hours_left?: number }>;
  productionGates: Array<{ drug: string; canProduce: boolean; skill: string; skillLevel: number; required: number }>;
  antagonismTier: string | null;
  pendingGrievances: number;
  girlfriend: { name: string; archetype: string; loyalty: number; authority_label: string; discretion?: number; benefits?: Record<string, number> } | null;
  girlfriendConnections: Array<{ agent_id: string; name: string }>;
  // Phase D: network health
  supplyWarnings: string[];
  connectionRisks: Array<{ drug: string; tier: number; risk: string }>;
  skillDecayWarnings: string[];
  // Venue ownership
  ownedVenues: Array<{ id: string; venue_type: string; city: string; name: string }>;
  // Discovered venues in player's city (not owned)
  discoveredVenues: Array<{ id: string; venue_type: string; city: string; name: string }>;
  // Total stashed drug units (across all properties)
  stashTotal: number;
  // City dealer counts for travel diversity
  cityPlayerCounts: Record<string, number>;
  // Processed phone messages for prompt injection
  pendingMessages: import('../handlers/message-processing-tick.js').ClassifiedMessages | null;
  // Boss aiState — for companions going through LLM (plan + intent for nudges)
  bossAiState: { activePlan: any; lastIntent: any; planHistory: any[] } | null;
}

async function gatherPlayerState(playerId: string): Promise<PlayerGameState | null> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return null;

  const [inventory, connections, crew, activeCases, activeTravel, playerSkills] = await Promise.all([
    Q.getInventory(playerId),
    Q.getOrgConnections(playerId),  // Org-level: boss sees companion's connections too
    Q.getCrew(playerId),
    Q.getPrisonCasesByPlayer(playerId),
    Q.getActiveTravel(playerId),
    Q.getPlayerSkills(playerId),
  ]);

  const spots = player.city
    ? await Q.getDiscoveredSpots(playerId, player.city)
    : [];

  // Count undiscovered spots (respecting rep requirements, matching executeExplore logic)
  let undiscoveredSpotCount = 0;
  let totalSpotCount = 0;
  if (player.city) {
    const allSpots = await Q.getSpotsByCity(player.city);
    totalSpotCount = allSpots.length;
    for (const spot of allSpots) {
      const known = await Q.hasDiscoveredSpot(playerId, spot.id);
      if (!known) {
        undiscoveredSpotCount++;
      }
    }
  }

  const marketStates = player.city
    ? await Q.getCityMarketStates(player.city)
    : [];

  let activeIntel: any[] = [];
  try {
    activeIntel = player.city
      ? await Q.getActiveIntelByCity(playerId, player.city)
      : [];
  } catch { /* intel table may be empty */ }

  // Load ai_state for notebook display (AI dealers and agents with brains)
  let aiState: any = null;
  try {
    aiState = await Q.getPlayerAiState(playerId);
  } catch { /* ai_state column may not exist yet */ }

  // Load pending connection offers for this player
  try {
    const { query: rawQ } = await import('../db/mysql.js');
    const offers = await rawQ<any>(
      `SELECT co.id, co.offerer_id, co.drug_type, co.price_per_unit, p.street_name AS from_name
       FROM connection_offers co
       LEFT JOIN players p ON p.id = co.offerer_id
       WHERE co.target_id = ? AND co.status = 'pending'
       ORDER BY co.created_at DESC LIMIT 5`,
      [playerId],
    );
    if (aiState && offers.length > 0) {
      aiState.pendingOffers = offers;
    }
  } catch { /* connection_offers table may not exist */ }

  // Load debt summaries (lightweight — just active debts)
  try {
    const debtsOwed = await Q.getDebtsOwedBy(playerId);
    const debtsOwedTo = await Q.getDebtsOwedTo(playerId);
    if (aiState) {
      // Enrich with player names for prompt display
      const enrichDebts = async (debts: any[], nameField: string) => {
        const result = [];
        for (const d of debts.slice(0, 15)) { // increased for Gemini context
          const p = await Q.getPlayer(d[nameField]);
          result.push({ ...d, [`${nameField === 'creditor_id' ? 'creditor' : 'debtor'}_name`]: p?.street_name ?? '?' });
        }
        return result;
      };
      aiState.debtsOwed = await enrichDebts(debtsOwed, 'creditor_id');
      aiState.debtsOwedTo = await enrichDebts(debtsOwedTo, 'debtor_id');
    }
  } catch { /* debt table may not exist yet */ }

  // Load relationship context for LLM prompt
  let relationshipContext = '';
  let socialRecommendations: string[] = [];
  let approachablePlayers: Array<{ id: string; name: string; spotName: string | null; relationship: string; trust: number }> = [];
  try {
    relationshipContext = await formatRelationshipsForPrompt(playerId);
    socialRecommendations = await getRelationshipRecommendations(playerId, player.city);
    approachablePlayers = await getApproachablePlayers(playerId, player.city);
  } catch { /* social system may not be initialized */ }

  // Build help contacts list — other players sorted by trust (for call_for_help)
  try {
    const rels = await Q.getPlayerRelationships(playerId);
    const contacts: Array<{ id: string; name: string; trust: number }> = [];
    for (const r of rels.slice(0, 30)) { // increased for Gemini context
      const otherId = r.player_a_id === playerId ? r.player_b_id : r.player_a_id;
      if (otherId === player.companion_player_id) continue; // companion handled separately
      const other = await Q.getPlayer(otherId);
      if (other && other.is_alive && other.status === 'active' && r.trust_score >= 20) {
        contacts.push({ id: otherId, name: other.street_name ?? '?', trust: r.trust_score });
      }
    }
    contacts.sort((a, b) => b.trust - a.trust);
    if (aiState) aiState.helpContacts = contacts.slice(0, 15);
  } catch {}

  // Build skills map
  const skills: Record<string, number> = {};
  for (const s of playerSkills) {
    skills[s.skill_name] = s.level;
  }

  // Per-city heat
  let currentCityHeat = player.heat;
  let cityHeats: Array<{ city: string; heat: number }> = [];
  try {
    const allHeats = await Q.getAllCityHeats(playerId);
    cityHeats = allHeats.map(h => ({ city: h.city, heat: h.heat }));
    if (player.city) {
      currentCityHeat = allHeats.find(h => h.city === player.city)?.heat ?? 0;
    }
  } catch { /* table may not exist yet */ }

  let totalAssetValue = 0;
  try { totalAssetValue = await Q.getTotalAssetValue(playerId); } catch {}

  // Ring & asset awareness
  const ringLevel = getRingFromValue(totalAssetValue);
  const ringInfo = RINGS[ringLevel] ?? { label: 'Unknown', max_asset_value: null };
  const ringOrder = ['street', 'city', 'faction', 'cross_faction', 'source'];
  const ringIdx = ringOrder.indexOf(ringLevel);
  const nextRing = ringIdx < ringOrder.length - 1 ? ringOrder[ringIdx + 1] : null;
  const nextRingThreshold = nextRing ? (RINGS[nextRing]?.max_asset_value ?? null) : null;

  let ownedAssets: Array<{ name: string; category: string; value: number; visible: boolean; seizable: boolean }> = [];
  let visibleAssetValue = 0;
  try {
    const rawAssets = await Q.getPlayerAssets(playerId);
    ownedAssets = rawAssets.map(a => ({
      name: a.asset_name, category: a.asset_category,
      value: a.current_value, visible: a.is_visible, seizable: a.is_seizable,
    }));
    visibleAssetValue = rawAssets.filter(a => a.is_visible).reduce((s, a) => s + a.current_value, 0);
  } catch {}

  let ownedVenues: Array<{ id: string; venue_type: string; city: string; name: string }> = [];
  try {
    const rawVenues = await Q.getPlayerVenues(playerId);
    ownedVenues = rawVenues.map((v: any) => ({ id: v.id, venue_type: v.venue_type, city: v.city, name: v.name }));
  } catch {}

  // Discovered venues in player's city (not owned by player)
  let discoveredVenues: Array<{ id: string; venue_type: string; city: string; name: string }> = [];
  try {
    const { query: rawQ } = await import('../db/mysql.js');
    const cityVenues = await rawQ<any>(
      `SELECT id, venue_type, city, name FROM venues WHERE city = ? AND status = 'open' AND (player_id IS NULL OR player_id != ?) LIMIT 10`,
      [player.city, playerId],
    );
    discoveredVenues = cityVenues.map((v: any) => ({ id: v.id, venue_type: v.venue_type, city: v.city, name: v.name }));
  } catch {}

  let leaderboardRank = 1;
  let leaderboardTotal = 1;
  let leaderboardNearby: Array<{ name: string; rank: number; value: number }> = [];
  try {
    const lb = await Q.getLeaderboard(50);
    const idx = lb.findIndex(e => e.id === playerId);
    leaderboardRank = idx >= 0 ? idx + 1 : lb.length + 1;
    leaderboardTotal = lb.length;
    for (let li = Math.max(0, leaderboardRank - 3); li < Math.min(lb.length, leaderboardRank + 2); li++) {
      if (lb[li] && lb[li].id !== playerId) {
        leaderboardNearby.push({ name: lb[li].street_name ?? 'Unknown', rank: li + 1, value: lb[li].visible_value });
      }
    }
  } catch {}

  // Recent robbery history (last 7 game-days)
  let recentRobberies = { count: 0, cashLost: 0, drugLost: 0 };
  try {
    const robberyEvents = await Q.getRecentEventsByType(playerId, 'robbery.street', 7 * 48); // 7 days × 48 ticks/day
    recentRobberies.count = robberyEvents.length;
    for (const ev of robberyEvents) {
      const payload = typeof ev.payload === 'string' ? JSON.parse(ev.payload) : ev.payload;
      recentRobberies.cashLost += payload?.cash_lost ?? 0;
      recentRobberies.drugLost += payload?.drug_lost?.quantity ?? 0;
    }
  } catch { /* event_queue may not have robbery data yet */ }

  // Companion state — fetch if boss has a companion
  let companionState: PlayerGameState['companionState'] = null;
  if (player.companion_player_id) {
    try {
      companionState = await buildCompanionContextForBoss(player.companion_player_id);
      // Auto-mark companion messages as read so boss "sees" them
      if (companionState) {
        await Q.markMessagesRead(playerId, player.companion_player_id);
      }
    } catch { /* companion may not exist yet */ }
  }

  // ── Phase C: Enriched proprioception data ──────────────

  // Territory share — calculated live from transaction_log
  let territoryShare: { drug: string; share: number; priceBonus: number } | null = null;
  try {
    const { calculatePlayerTerritory } = await import('../engine/territory.js');
    const drugFocus = player.drug_focus ?? 'ecstasy';
    const territory = await calculatePlayerTerritory(playerId, player.city ?? '');
    const share = territory.shares[drugFocus] ?? 0;
    if (share > 0) {
      territoryShare = { drug: drugFocus, share, priceBonus: territory.priceBonus };
    }
  } catch { /* territory engine error */ }

  // Active city events
  let activeCityEvents: Array<{ name: string; heat_modifier: number; demand_modifier: number; hours_left?: number }> = [];
  try {
    const { query: rq } = await import('../db/mysql.js');
    const evtRows = await rq<any>(
      `SELECT title, heat_modifier, demand_modifier, CAST((julianday(ends_at) - julianday(datetime('now'))) * 24 AS INTEGER) AS hours_left
       FROM city_events WHERE city = ? AND ends_at > datetime('now') LIMIT 3`,
      [player.city],
    );
    activeCityEvents = (evtRows ?? []).map((e: any) => ({
      name: e.title, heat_modifier: e.heat_modifier ?? 0,
      demand_modifier: e.demand_modifier ?? 0, hours_left: e.hours_left,
    }));
  } catch { /* city_events table may not exist */ }

  // Production gates — what can this player produce?
  let productionGates: Array<{ drug: string; canProduce: boolean; skill: string; skillLevel: number; required: number }> = [];
  try {
    const prodDrugs = [
      { drug: 'ghb', skill: 'chemistry', required: 20 },
      { drug: 'ketamine', skill: 'cooking', required: 30 },
      { drug: 'benzos', skill: 'charm', required: 25 },
      { drug: 'steroids', skill: 'chemistry', required: 30 },
    ];
    for (const pd of prodDrugs) {
      const level = skills[pd.skill] ?? 0;
      productionGates.push({
        drug: pd.drug, canProduce: level >= pd.required,
        skill: pd.skill, skillLevel: level, required: pd.required,
      });
    }
  } catch {}

  // Antagonism tier — calculated live from transaction_log via dominance analysis
  let antagonismTier: string | null = null;
  try {
    const { analyzeDominance } = await import('../engine/dealer-antagonism.js');
    const reports = await analyzeDominance();
    const myReport = reports.find(r => r.playerId === playerId);
    antagonismTier = myReport?.antagonismTier ?? null;
  } catch { /* antagonism engine error */ }

  // Pending crew grievances — subordinate refusals + low-loyalty crew
  let pendingGrievances = 0;
  try {
    const { query: rq } = await import('../db/mysql.js');
    const gRows = await rq<any>(
      `SELECT COUNT(*) as cnt FROM subordinate_orders WHERE issuer_type = 'player' AND issuer_id = ? AND response IN ('refuse', 'negotiate')`,
      [playerId],
    );
    pendingGrievances = gRows?.[0]?.cnt ?? 0;
    // Count low-loyalty crew as implicit grievances (loyalty < 40 = disgruntled)
    const lowLoyaltyRows = await rq<any>(
      `SELECT COUNT(*) as cnt FROM crew_members WHERE player_id = ? AND loyalty < 40`,
      [playerId],
    );
    pendingGrievances += lowLoyaltyRows?.[0]?.cnt ?? 0;
  } catch {}

  // Girlfriend status — check player_girlfriends table (primary) then connections fallback
  let girlfriend: { name: string; archetype: string; loyalty: number; authority_label: string; discretion?: number; benefits?: Record<string, number> } | null = null;
  try {
    const { query: rq } = await import('../db/mysql.js');
    // Primary: check player_girlfriends table
    const gfRows = await rq<any>(
      `SELECT a.name, a.agent_state, pg.loyalty, pg.status
       FROM player_girlfriends pg JOIN agents a ON pg.agent_id = a.id
       WHERE pg.player_id = ? AND pg.status = 'active' LIMIT 1`,
      [playerId],
    );
    if (gfRows?.[0]) {
      const state = typeof gfRows[0].agent_state === 'string' ? JSON.parse(gfRows[0].agent_state || '{}') : (gfRows[0].agent_state ?? {});
      const loyalty = gfRows[0].loyalty ?? 50;
      const authLabel = loyalty >= 65 ? 'full' : loyalty >= 40 ? 'moderate' : 'restricted';
      const archetype = state.archetype ?? state.girlfriend_archetype ?? '?';
      // Get benefits for proprioception
      let benefits: Record<string, number> | undefined;
      try {
        const { getArchetypeBenefits } = await import('../config/girlfriend.js');
        if (archetype !== '?') benefits = getArchetypeBenefits(archetype as any) as any;
      } catch {}
      girlfriend = {
        name: gfRows[0].name ?? '?', archetype,
        loyalty, authority_label: authLabel,
        discretion: state.discretion ?? 50,
        benefits,
      };
    }
  } catch {}

  // Girlfriend connections (from connections table — separate from drug_connections)
  let girlfriendConnections: Array<{ agent_id: string; name: string }> = [];
  if (!girlfriend) {
    try {
      const { query: rq } = await import('../db/mysql.js');
      const gfConns = await rq<any>(
        `SELECT c.entity_b_id as agent_id, a.name FROM connections c
         JOIN agents a ON c.entity_b_id = a.id
         WHERE c.entity_a_id = ? AND a.agent_type = 'girlfriend' AND c.status = 'active'`,
        [playerId],
      );
      girlfriendConnections = gfConns ?? [];
    } catch {}
  }

  // Supply chain health — check supplier inventory for each connection
  const supplyWarnings: string[] = [];
  const connectionRisks: Array<{ drug: string; tier: number; risk: string }> = [];
  try {
    for (const conn of connections.filter((c: any) => !(c as any).is_burned && c.agent_id)) {
      const supplier = await Q.getAgent(conn.agent_id!);
      if (!supplier) continue;
      const inv = supplier.drug_inventory ?? 0;
      // Low stock warning
      if (inv <= 0) {
        supplyWarnings.push(`${conn.drug_type} supplier OUT OF STOCK`);
        connectionRisks.push({ drug: conn.drug_type, tier: conn.tier, risk: 'out_of_stock' });
      } else if (inv < 20) {
        supplyWarnings.push(`${conn.drug_type} supplier LOW STOCK (${inv} left)`);
        connectionRisks.push({ drug: conn.drug_type, tier: conn.tier, risk: 'low_stock' });
      }
      // Low reliability warning
      if (((conn as any).reliability ?? 100) < 50) {
        connectionRisks.push({ drug: conn.drug_type, tier: conn.tier, risk: 'unreliable' });
      }
    }
  } catch {}

  // Crew skill decay warnings — flag crew with decaying production skills
  const skillDecayWarnings: string[] = [];
  try {
    for (const cm of crew) {
      if (cm.status !== 'active') continue;
      const agent = await Q.getAgent(cm.agent_id);
      if (!agent?.agent_state) continue;
      const agState = JSON.parse(agent.agent_state);
      const recentlyUsed: Set<string> = new Set(agState.recently_used_skills ?? []);
      for (const skill of ['chemistry', 'cooking', 'charm']) {
        const level = agState[skill] ?? 0;
        if (level > 10 && !recentlyUsed.has(skill)) {
          skillDecayWarnings.push(`${(cm as any).street_name ?? (cm as any).agent_name ?? '?'} ${skill}:${level} DECAYING (unused)`);
        }
      }
    }
  } catch {}

  // Stash in aiState for hybrid prompt access
  if (aiState) {
    aiState.hasGirlfriend = !!girlfriend;
    aiState.girlfriendAuthority = girlfriend ? (girlfriend.authority_label === 'full' ? 3 : girlfriend.authority_label === 'moderate' ? 2 : 1) : 0;
    aiState.pendingGrievances = pendingGrievances;
  }

  // Stash total across all properties
  let stashTotal = 0;
  try {
    const stash = await Q.getStash(playerId);
    stashTotal = stash.reduce((sum, s) => sum + s.quantity, 0);
  } catch {}

  // City player counts for travel diversity
  let cityPlayerCounts: Record<string, number> = {};
  try {
    const { query: rawQ } = await import('../db/mysql.js');
    const rows = await rawQ<any>(`SELECT city, COUNT(*) as cnt FROM players WHERE is_alive = 1 AND status = 'active' GROUP BY city`);
    for (const r of rows) cityPlayerCounts[r.city] = Number(r.cnt);
  } catch {}

  // Process unread phone messages for AI prompt injection
  let pendingMessages: import('../handlers/message-processing-tick.js').ClassifiedMessages | null = null;
  try {
    const { processPlayerMessages } = await import('../handlers/message-processing-tick.js');
    pendingMessages = await processPlayerMessages(playerId);
    if (aiState && pendingMessages) {
      aiState.pendingMessages = pendingMessages;
    }
  } catch (err: any) {
    const fs = await import('fs');
    fs.appendFileSync('./sim-output/agent-debug.log', `[msg-proc] ERROR for ${playerId}: ${err.message}\n${err.stack}\n`);
  }

  const result: PlayerGameState = {
    player: player!, inventory, connections, spots, crew, activeCases, activeIntel, marketStates,
    activeTravel, undiscoveredSpotCount, totalSpotCount, aiState, relationshipContext,
    socialRecommendations, approachablePlayers, skills, currentCityHeat, cityHeats,
    totalAssetValue, ownedAssets, ringLevel, ringLabel: ringInfo.label,
    nextRing, nextRingThreshold, leaderboardRank, leaderboardTotal,
    leaderboardNearby, visibleAssetValue, recentRobberies, companionState,
    // Phase C enrichment
    territoryShare, activeCityEvents, productionGates, antagonismTier,
    pendingGrievances, girlfriend, girlfriendConnections,
    // Phase D: network health
    supplyWarnings, connectionRisks, skillDecayWarnings,
    // Venue ownership
    ownedVenues,
    // Discovered venues
    discoveredVenues,
    // Stash
    stashTotal,
    // City dealer counts
    cityPlayerCounts,
    // Processed phone messages
    pendingMessages,
    // Boss aiState — for companions going through LLM
    bossAiState: null as { activePlan: any; lastIntent: any; planHistory: any[] } | null,
  };

  // Attach boss's aiState for companion players (plan + intent for nudges)
  const bossId = player!.boss_player_id ?? aiState?.bossPlayerId;
  if (bossId) {
    try {
      const bossAi = await Q.getPlayerAiState(bossId);
      if (bossAi) {
        // Only expose plan-relevant fields, not full aiState
        result.bossAiState = {
          activePlan: bossAi.activePlan ?? null,
          lastIntent: bossAi.lastIntent ?? null,
          planHistory: bossAi.planHistory ?? [],
        };
      }
    } catch { /* non-critical */ }
  }

  return result;
}

// ── Batch Pre-fetch ─────────────────────────────────────

/** Group an array of objects by a key, returning a Map of key → items[] */
function groupBy<T>(items: T[], keyFn: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = keyFn(item);
    const arr = map.get(key);
    if (arr) arr.push(item);
    else map.set(key, [item]);
  }
  return map;
}

/**
 * Pre-fetch ALL player states in ~13 DB queries total (instead of 50-107 per player).
 * Returns a Map of playerId → PlayerGameState ready for prompt building.
 */
async function batchGatherAllPlayerStates(
  playerIds: string[],
): Promise<Map<string, PlayerGameState>> {
  if (playerIds.length === 0) return new Map();

  // Wave 1: per-player data (6 parallel queries)
  const [
    allPlayers, allInventory, allConnections, allCrew, allCases, allTravel,
  ] = await Promise.all([
    Q.batchGetPlayers(playerIds),
    Q.batchGetInventories(playerIds),
    Q.batchGetConnections(playerIds),
    Q.batchGetCrew(playerIds),
    Q.batchGetPrisonCases(playerIds),
    Q.batchGetActiveTravel(playerIds),
  ]);

  // Build player lookup — filter to alive only
  const playersById = new Map<string, Player>();
  for (const p of allPlayers) {
    if (p.is_alive) playersById.set(p.id, p);
  }

  // Collect alive player IDs for remaining queries
  const aliveIds = [...playersById.keys()];
  if (aliveIds.length === 0) return new Map();

  // Wave 2: shared data + discovery/intel/social/assets/leaderboard (10 parallel queries)
  const [
    allSpots, allMarketStates, aliveByCity, allDiscoveries, allIntel, allRelationships, allMemories, allSkills, assetValueMap, ownedAssetsMap, leaderboard,
  ] = await Promise.all([
    Q.getAllActiveSpots(),
    Q.getAllMarketStates(),
    Q.getAlivePlayersByCity(),
    Q.batchGetSpotDiscoveries(aliveIds),
    Q.batchGetActiveIntel(aliveIds),
    Q.batchGetRelationships(aliveIds),
    Q.batchGetRecentMemories(aliveIds),
    Q.batchGetPlayerSkills(aliveIds),
    Q.batchGetAssetValues(aliveIds),
    Q.batchGetOwnedAssets(aliveIds),
    Q.getLeaderboard(50),
  ]);

  // Build lookup structures (pure JS, zero DB calls)
  const inventoryByPlayer = groupBy(allInventory, i => i.player_id);
  const connectionsByPlayer = groupBy(allConnections, c => c.player_id);
  const crewByPlayer = groupBy(allCrew, c => c.player_id);
  const casesByPlayer = groupBy(allCases, c => c.player_id);

  // Travel: keep only latest per player
  const travelByPlayer = new Map<string, Travel>();
  for (const t of allTravel) {
    if (!travelByPlayer.has(t.player_id)) travelByPlayer.set(t.player_id, t);
  }

  // Spots by city and by ID
  const spotsByCity = groupBy(allSpots, s => s.city);
  const spotsById = new Map<string, Spot>();
  for (const s of allSpots) spotsById.set(s.id, s);

  // Market states by city
  const marketByCity = groupBy(allMarketStates, m => m.city);

  // Discovery set: O(1) lookup for "has player discovered spot?"
  const discoverySet = new Set<string>();
  for (const d of allDiscoveries) {
    discoverySet.add(`${d.player_id}:${d.spot_id}`);
  }

  // Intel by player
  const intelByPlayer = groupBy(allIntel, i => i.player_id);

  // Skills by player
  const skillsByPlayer = new Map<string, Record<string, number>>();
  for (const s of allSkills) {
    if (!skillsByPlayer.has(s.player_id)) skillsByPlayer.set(s.player_id, {});
    skillsByPlayer.get(s.player_id)![s.skill_name] = s.level;
  }

  // Memories indexed by "subject:target" for relationship prompt formatting
  const memoriesBySubjectTarget = new Map<string, PlayerMemory[]>();
  for (const m of allMemories) {
    const key = `${m.subject_id}:${m.target_id}`;
    const arr = memoriesBySubjectTarget.get(key);
    if (arr) arr.push(m);
    else memoriesBySubjectTarget.set(key, [m]);
  }

  // City dealer counts for travel diversity (single query, shared across all players)
  let cityPlayerCounts: Record<string, number> = {};
  try {
    const { query: rawQ } = await import('../db/mysql.js');
    const rows = await rawQ<any>(`SELECT city, COUNT(*) as cnt FROM players WHERE is_alive = 1 AND status = 'active' GROUP BY city`);
    for (const r of rows) cityPlayerCounts[r.city] = Number(r.cnt);
  } catch {}

  // Assemble per-player states
  const result = new Map<string, PlayerGameState>();

  for (const playerId of aliveIds) {
    const player = playersById.get(playerId)!;
    const inventory = inventoryByPlayer.get(playerId) ?? [];
    const connections = connectionsByPlayer.get(playerId) ?? [];
    const crew = crewByPlayer.get(playerId) ?? [];
    const activeCases = casesByPlayer.get(playerId) ?? [];
    const activeTravel = travelByPlayer.get(playerId) ?? null;

    // Discovered spots for player's current city
    const citySpots = player.city ? (spotsByCity.get(player.city) ?? []) : [];
    const spots = citySpots.filter(s => discoverySet.has(`${playerId}:${s.id}`));

    // Undiscovered spot count (matching gatherPlayerState logic)
    let undiscoveredSpotCount = 0;
    const totalSpotCount = citySpots.length;
    for (const spot of citySpots) {
      if (!discoverySet.has(`${playerId}:${spot.id}`)) {
        undiscoveredSpotCount++;
      }
    }

    // Market states for player's city + all cities (for travel decisions)
    const marketStates = player.city ? (marketByCity.get(player.city) ?? []) : [];
    const allCityMarkets = allMarketStates;

    // Intel for player's city
    const playerIntel = intelByPlayer.get(playerId) ?? [];
    const activeIntel = player.city
      ? playerIntel.filter(i => i.city === player.city)
      : [];

    // AI state (already on the player object)
    let aiState: any = null;
    try {
      if (player.ai_state) {
        aiState = typeof player.ai_state === 'string' ? JSON.parse(player.ai_state) : player.ai_state;
      }
    } catch { /* */ }

    // Pending P2P offers for this player
    try {
      const { query: rawQ } = await import('../db/mysql.js');
      const offers = await rawQ<any>(
        `SELECT co.id, co.offerer_id, co.drug_type, co.price_per_unit, p.street_name AS from_name
         FROM connection_offers co
         LEFT JOIN players p ON p.id = co.offerer_id
         WHERE co.target_id = ? AND co.status = 'pending'
         ORDER BY co.created_at DESC LIMIT 5`,
        [playerId],
      );
      if (aiState && offers.length > 0) {
        aiState.pendingOffers = offers;
      }
    } catch { /* */ }

    // Social data from cache
    let relationshipContext = '';
    let socialRecommendations: string[] = [];
    let approachablePlayers: Array<{ id: string; name: string; spotName: string | null; relationship: string; trust: number }> = [];
    try {
      relationshipContext = formatRelationshipsForPromptFromCache(
        playerId, allRelationships, playersById, memoriesBySubjectTarget,
      );
      socialRecommendations = getRelationshipRecommendationsFromCache(
        playerId, player.city, allRelationships, playersById,
      );
      approachablePlayers = getApproachablePlayersFromCache(
        playerId, player.city, aliveByCity, allRelationships, spotsById,
      );
    } catch { /* social system may not be initialized */ }

    const skills = skillsByPlayer.get(playerId) ?? {};

    // Per-city heat (fetch per player — small table, fast)
    let currentCityHeat = player.heat;
    let cityHeats: Array<{ city: string; heat: number }> = [];
    try {
      const allHeats = await Q.getAllCityHeats(playerId);
      cityHeats = allHeats.map(h => ({ city: h.city, heat: h.heat }));
      if (player.city) {
        currentCityHeat = allHeats.find(h => h.city === player.city)?.heat ?? 0;
      }
    } catch { /* table may not exist yet */ }

    // Ring & asset awareness
    const totalAssetValue = assetValueMap.get(playerId) ?? 0;
    const ringLevel = getRingFromValue(totalAssetValue);
    const ringInfo = RINGS[ringLevel] ?? { label: 'Unknown', max_asset_value: null };
    const ringOrder = ['street', 'city', 'faction', 'cross_faction', 'source'];
    const ringIdx = ringOrder.indexOf(ringLevel);
    const nextRing = ringIdx < ringOrder.length - 1 ? ringOrder[ringIdx + 1] : null;
    const nextRingThreshold = nextRing ? (RINGS[nextRing]?.max_asset_value ?? null) : null;

    // Owned assets summary
    const rawAssets = ownedAssetsMap.get(playerId) ?? [];
    const ownedAssets = rawAssets.map(a => ({
      name: a.asset_name, category: a.asset_category,
      value: a.current_value, visible: a.is_visible, seizable: a.is_seizable,
    }));
    const visibleAssetValue = rawAssets.filter(a => a.is_visible).reduce((s, a) => s + a.current_value, 0);

    // Owned venues
    let ownedVenues: Array<{ id: string; venue_type: string; city: string; name: string }> = [];
    try {
      const rawVenues = await Q.getPlayerVenues(playerId);
      ownedVenues = rawVenues.map((v: any) => ({ id: v.id, venue_type: v.venue_type, city: v.city, name: v.name }));
    } catch (err: any) { console.warn(`[batch-state] venue fetch failed for ${playerId}: ${err.message}`); }

    // Discovered venues (not owned, in player's city)
    let discoveredVenues: Array<{ id: string; venue_type: string; city: string; name: string }> = [];
    try {
      const { query: rawQ } = await import('../db/mysql.js');
      const cityVenues = await rawQ<any>(
        `SELECT id, venue_type, city, name FROM venues WHERE city = ? AND status = 'open' AND (player_id IS NULL OR player_id != ?) LIMIT 10`,
        [player.city, playerId],
      );
      discoveredVenues = cityVenues.map((v: any) => ({ id: v.id, venue_type: v.venue_type, city: v.city, name: v.name }));
    } catch {}

    // Leaderboard position
    const lbRank = leaderboard.findIndex(e => e.id === playerId) + 1;
    const leaderboardRank = lbRank > 0 ? lbRank : leaderboard.length + 1;
    const leaderboardTotal = leaderboard.length;
    const leaderboardNearby: Array<{ name: string; rank: number; value: number }> = [];
    for (let li = Math.max(0, leaderboardRank - 3); li < Math.min(leaderboard.length, leaderboardRank + 2); li++) {
      if (leaderboard[li] && leaderboard[li].id !== playerId) {
        leaderboardNearby.push({
          name: leaderboard[li].street_name ?? 'Unknown',
          rank: li + 1,
          value: leaderboard[li].visible_value,
        });
      }
    }

    // Companion state — batch mode uses null (messages available on single-player path)
    let companionState: PlayerGameState['companionState'] = null;
    if (player.companion_player_id) {
      try {
        companionState = await buildCompanionContextForBoss(player.companion_player_id);
        if (companionState) {
          // Clear recent messages in batch mode (too expensive to fetch per-player)
          companionState.recentMessages = [];
        }
      } catch { /* */ }
    }

    // Recent robbery history
    let recentRobberies = { count: 0, cashLost: 0, drugLost: 0 };
    try {
      const robberyEvents = await Q.getRecentEventsByType(playerId, 'robbery.street', 336);
      recentRobberies.count = robberyEvents.length;
      for (const ev of robberyEvents) {
        const payload = typeof ev.payload === 'string' ? JSON.parse(ev.payload) : ev.payload;
        recentRobberies.cashLost += payload?.cash_lost ?? 0;
        recentRobberies.drugLost += payload?.drug_lost?.quantity ?? 0;
      }
    } catch { /* ignore */ }

    result.set(playerId, {
      player, inventory, connections, spots, crew, activeCases, activeIntel,
      marketStates, allCityMarkets, activeTravel, undiscoveredSpotCount, totalSpotCount, aiState,
      relationshipContext, socialRecommendations, approachablePlayers, skills,
      currentCityHeat, cityHeats,
      totalAssetValue, ownedAssets, ringLevel, ringLabel: ringInfo.label,
      nextRing, nextRingThreshold, leaderboardRank, leaderboardTotal,
      leaderboardNearby, visibleAssetValue, recentRobberies, companionState,
      // Phase C enrichment — populated lazily by individual gatherPlayerState; batch uses defaults
      territoryShare: null, activeCityEvents: [], productionGates: [],
      antagonismTier: null, pendingGrievances: 0, girlfriend: null, girlfriendConnections: [],
      supplyWarnings: [], connectionRisks: [], skillDecayWarnings: [],
      ownedVenues, discoveredVenues,
      stashTotal: 0, // batch mode — lazy, use 0
      cityPlayerCounts, // shared across all players
      pendingMessages: null, // populated below
      bossAiState: null, // populated below for companions
    });
  }

  // Attach boss aiState for companion players
  for (const [playerId, gameState] of result) {
    const bossId = gameState.player.boss_player_id ?? gameState.aiState?.bossPlayerId;
    if (bossId) {
      try {
        const bossAi = await Q.getPlayerAiState(bossId);
        if (bossAi) {
          gameState.bossAiState = {
            activePlan: bossAi.activePlan ?? null,
            lastIntent: bossAi.lastIntent ?? null,
            planHistory: bossAi.planHistory ?? [],
          };
        }
      } catch { /* non-critical */ }
    }
  }

  // Process phone messages for each player (lightweight — just DB reads + regex)
  try {
    const { processPlayerMessages } = await import('../handlers/message-processing-tick.js');
    for (const [playerId, state] of result) {
      try {
        const msgs = await processPlayerMessages(playerId);
        if (msgs) {
          (state as any).pendingMessages = msgs;
          if (state.aiState) state.aiState.pendingMessages = msgs;
        }
      } catch {}
    }
  } catch {}

  return result;
}

// ── Prompt Building ──────────────────────────────────────

// Source cities where you buy cheap, retail cities where you sell high
const SOURCE_CITIES: Record<string, string[]> = {
  cocaine: ['medellin', 'miami'],
  ecstasy: ['amsterdam', 'miami', 'los_angeles'],
  marijuana: ['tijuana', 'houston'],
  ghb: ['miami', 'los_angeles'],
  ketamine: ['los_angeles'],
  benzos: ['new_york', 'chicago', 'detroit', 'los_angeles', 'miami', 'houston'],
  steroids: ['new_york', 'chicago', 'detroit', 'los_angeles', 'miami', 'houston'],
  rohypnol: ['tijuana', 'medellin'],
};

const HIGH_DEMAND_CITIES: Record<string, string[]> = {
  cocaine: ['new_york', 'chicago', 'detroit'],
  ecstasy: ['new_york', 'chicago', 'detroit'],
  marijuana: ['new_york', 'detroit', 'chicago'],
  ghb: ['new_york', 'chicago'],
  ketamine: ['new_york', 'chicago', 'detroit'],
  benzos: ['new_york', 'chicago', 'detroit'],
  steroids: ['los_angeles', 'houston', 'miami'],
  rohypnol: ['miami', 'los_angeles', 'new_york'],
};

/**
 * Build a JSON Schema (oneOf discriminated union) for structured output.
 * Only includes actions the player can currently take.
 * Uses const/enum constraints so the LLM physically cannot hallucinate invalid values.
 */
function buildResponseSchema(
  persona: PlayerPersona,
  state: PlayerGameState,
): Record<string, any> {
  const { player, inventory, connections, spots } = state;
  const totalInventory = inventory.reduce((s, i) => s + i.quantity, 0);
  const localConns = connections.filter(c => c.city === player.city && c.drug_type === persona.drug);
  const heatTooHigh = player.heat >= 75;
  const allSpotsKnown = state.undiscoveredSpotCount === 0;
  const hasSpecialtyConns = localConns.length > 0;

  const branches: Record<string, any>[] = [];

  // ── BUY branch ──
  if (localConns.length > 0 && !heatTooHigh) {
    const connIds = localConns.map(c => c.id);
    // Calculate the lowest min_order across all local connections so schema allows valid range
    const lowestMinOrder = localConns.reduce((min, c) => {
      const drug = DRUGS[c.drug_type as Drug];
      if (!drug) return min;
      const mo = drug.min_order[c.tier] ?? drug.min_order[1];
      return Math.min(min, mo);
    }, Infinity);
    // Calculate max affordable quantity based on cheapest connection
    const cheapestPrice = localConns.reduce((min, c) => {
      const drug = DRUGS[c.drug_type as Drug];
      if (!drug) return min;
      const price = drug.buy_price[c.tier] ?? drug.buy_price[1];
      return Math.min(min, price);
    }, Infinity);
    const maxAffordable = cheapestPrice > 0 ? Math.floor(player.cash_dirty / cheapestPrice) : 0;
    // Only include buy branch if player can afford the minimum order
    if (maxAffordable >= lowestMinOrder) {
      branches.push({
        type: 'object',
        properties: {
          action: { type: 'string', const: 'buy' },
          connection_id: { type: 'string', enum: connIds },
          quantity: { type: 'integer', minimum: lowestMinOrder, maximum: maxAffordable },
        },
        required: ['action', 'connection_id', 'quantity'],
        additionalProperties: false,
      });
    }
  }

  // ── SELL branch ──
  if (totalInventory > 0 && spots.length > 0) {
    const spotIds = spots.map(s => s.id);
    // Per-drug max from spot type defaults — use the highest available spot limit
    const maxQty = spots.reduce((mx, s) => {
      const perDrug = SPOT_TYPE_DEFAULTS[s.spot_type]?.drug_sell_limits?.[persona.drug];
      return Math.max(mx, perDrug ?? s.max_sell_per_visit);
    }, 1);
    const invQty = inventory.find(i => i.drug_type === persona.drug)?.quantity ?? 0;
    const effectiveMax = Math.min(maxQty, Math.max(invQty, 1));

    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'sell' },
        drug_type: { type: 'string', const: persona.drug },
        quantity: { type: 'integer', minimum: 1, maximum: effectiveMax },
        spot_id: { type: 'string', enum: spotIds },
      },
      required: ['action', 'drug_type', 'quantity', 'spot_id'],
      additionalProperties: false,
    });
  }

  // ── TRAVEL branch ──
  const otherCities = CITIES.filter(c => c !== player.city);
  if (otherCities.length > 0) {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'travel' },
        destination: { type: 'string', enum: otherCities },
        method: { type: 'string', enum: ['drive', 'fly'] },
      },
      required: ['action', 'destination', 'method'],
      additionalProperties: false,
    });
  }

  // ── BAIL branch ──
  if (player.status === 'in_jail') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'bail' },
      },
      required: ['action'],
      additionalProperties: false,
    });
  }

  // ── EXPLORE branch ──
  if (!allSpotsKnown || !hasSpecialtyConns) {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'explore' },
      },
      required: ['action'],
      additionalProperties: false,
    });
  }

  // ── APPROACH branch ──
  if (state.approachablePlayers.length > 0) {
    const targetIds = state.approachablePlayers.map(p => p.id);
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'approach' },
        target_player_id: { type: 'string', enum: targetIds },
        intent: { type: 'string', enum: ['friendly', 'cautious', 'hostile'] },
      },
      required: ['action', 'target_player_id', 'intent'],
      additionalProperties: false,
    });
  }

  // ── HIRE_LAWYER branch (when player has active case and cash) ──
  if (state.activeCases.length > 0 && (player.cash_dirty + player.cash_clean) >= 5000) {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'hire_lawyer' },
        tier: { type: 'integer', minimum: 1, maximum: 4 },
      },
      required: ['action', 'tier'],
      additionalProperties: false,
    });
  }

  // ── HIRE_CREW branch (rep >= 10, cash >= 500, not full) ──
  if (player.street_reputation >= 10 && player.cash_dirty >= 500 && state.crew.length < 6 && player.status === 'active') {
    const crewRoles = state.crew.map((c: any) => c.role);
    const allCrewRoles = ['runner', 'lookout', 'muscle', 'money_handler', 'fixer'];
    const neededRoles = allCrewRoles.filter(r => !crewRoles.includes(r));
    const roleEnum = neededRoles.length > 0 ? neededRoles : allCrewRoles;
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'hire_crew' },
        role: { type: 'string', enum: roleEnum },
      },
      required: ['action', 'role'],
      additionalProperties: false,
    });
  }

  // ── BUY_VENUE branch (rep >= 15, cash >= 10000) ──
  if (player.street_reputation >= 15 && (player.cash_dirty + player.cash_clean) >= 10000 && player.status === 'active') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'buy_venue' },
        venue_type: { type: 'string', enum: ['bar', 'rave_venue', 'nightclub', 'strip_joint', 'escort_agency'] },
      },
      required: ['action', 'venue_type'],
      additionalProperties: false,
    });
  }

  // ── SHIP_DRUGS branch (has inventory, not traveling) ──
  if (totalInventory > 0 && player.status === 'active') {
    const shipCities = CITIES.filter(c => c !== player.city);
    if (shipCities.length > 0) {
      branches.push({
        type: 'object',
        properties: {
          action: { type: 'string', const: 'ship_drugs' },
          drug_type: { type: 'string', const: persona.drug },
          quantity: { type: 'integer', minimum: 1, maximum: totalInventory },
          to_city: { type: 'string', enum: shipCities },
          method: { type: 'string', enum: ['usps', 'fedex', 'courier'] },
        },
        required: ['action', 'drug_type', 'quantity', 'to_city', 'method'],
        additionalProperties: false,
      });
    }
  }

  // ── ORDER_HIT branch (high rep, high ring) ──
  if (player.street_reputation >= 30 && player.cash_dirty >= 5000 && player.status === 'active') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'order_hit' },
        tier: { type: 'string', enum: ['standard', 'professional', 'elite'] },
      },
      required: ['action', 'tier'],
      additionalProperties: false,
    });
  }

  // ── DELEGATE branch (has crew) ──
  if (state.crew.length > 0 && player.status === 'active') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'delegate' },
        task: { type: 'string', enum: ['sell', 'deliver', 'lookout', 'protect'] },
      },
      required: ['action', 'task'],
      additionalProperties: false,
    });
  }

  // ── BUY_ASSET branch (cash >= 1000) ──
  if ((player.cash_dirty + player.cash_clean) >= 1000 && player.status === 'active') {
    const ring = getRingFromValue(state.totalAssetValue);
    const city = (player.city ?? 'miami') as City;
    const budget = Math.max(player.cash_dirty, player.cash_clean);
    const affordable = getAvailableAssets(ring, city)
      .filter(t => t.price_range[0] <= budget)
      .map(t => t.base_name);
    if (affordable.length > 0) {
      branches.push({
        type: 'object',
        properties: {
          action: { type: 'string', const: 'buy_asset' },
          asset_name: { type: 'string', enum: affordable },
        },
        required: ['action', 'asset_name'],
        additionalProperties: false,
      });
    }
  }

  // ── PRODUCE branch (GHB/ketamine/benzos/steroids — needs skill + supplier connection) ──
  if (player.status === 'active' && player.cash_dirty >= 500) {
    const producibleDrugs = ['ghb', 'ketamine', 'benzos', 'steroids'];
    if (producibleDrugs.includes(persona.drug)) {
      branches.push({
        type: 'object',
        properties: {
          action: { type: 'string', const: 'produce' },
          drug_type: { type: 'string', const: persona.drug },
          quantity: { type: 'integer', minimum: 5, maximum: 100 },
        },
        required: ['action', 'drug_type', 'quantity'],
        additionalProperties: false,
      });
    }
  }

  // ── SELL_ASSET branch ──
  if (player.status === 'active') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'sell_asset' },
      },
      required: ['action'],
      additionalProperties: false,
    });
  }

  // ── UPGRADE_LIFESTYLE branch ──
  if ((player.cash_dirty + player.cash_clean) >= 5000 && player.status === 'active') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'upgrade_lifestyle' },
        tier: { type: 'integer', minimum: 1, maximum: 5 },
      },
      required: ['action', 'tier'],
      additionalProperties: false,
    });
  }

  // ── TRANSFER_CASH branch ──
  if (player.cash_dirty >= 1000 && player.status === 'active') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'transfer_cash' },
        amount: { type: 'integer', minimum: 100 },
      },
      required: ['action', 'amount'],
      additionalProperties: false,
    });
  }

  // ── TRANSFER_INVENTORY branch ──
  if (totalInventory > 0 && player.status === 'active') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'transfer_inventory' },
        drug_type: { type: 'string', const: persona.drug },
        quantity: { type: 'integer', minimum: 1 },
      },
      required: ['action', 'drug_type', 'quantity'],
      additionalProperties: false,
    });
  }

  // ── GIRLFRIEND_PURSUE branch ──
  if (player.street_reputation >= 5 && player.status === 'active') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'girlfriend_pursue' },
      },
      required: ['action'],
      additionalProperties: false,
    });
  }

  // ── GIRLFRIEND_BREAKUP branch ──
  if (player.status === 'active') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'girlfriend_breakup' },
      },
      required: ['action'],
      additionalProperties: false,
    });
  }

  // ── CANCEL_DELEGATION branch ──
  if (state.crew.length > 0 && player.status === 'active') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'cancel_delegation' },
      },
      required: ['action'],
      additionalProperties: false,
    });
  }

  // ── SCOUT_TALENT branch ──
  if (player.status === 'active') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'scout_talent' },
      },
      required: ['action'],
      additionalProperties: false,
    });
  }

  // ── PRISON actions (only when incarcerated) ──
  if (player.status === 'in_jail' || player.status === 'in_prison') {
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'prison_buy_protection' },
      },
      required: ['action'],
      additionalProperties: false,
    });
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'prison_make_connection' },
      },
      required: ['action'],
      additionalProperties: false,
    });
    branches.push({
      type: 'object',
      properties: {
        action: { type: 'string', const: 'prison_buy_commissary' },
        amount: { type: 'integer', minimum: 50, maximum: 500 },
      },
      required: ['action', 'amount'],
      additionalProperties: false,
    });
    // Snitch (if has active case)
    if (state.activeCases.length > 0) {
      branches.push({
        type: 'object',
        properties: {
          action: { type: 'string', const: 'snitch' },
        },
        required: ['action'],
        additionalProperties: false,
      });
    }
  }

  // ── IDLE branch (always available) ──
  branches.push({
    type: 'object',
    properties: {
      action: { type: 'string', const: 'idle' },
      reason: { type: 'string', maxLength: 80 },
    },
    required: ['action', 'reason'],
    additionalProperties: false,
  });

  return {
    type: 'object',
    oneOf: branches,
  };
}

/** Build a human-readable warning from the last failed action */
function buildFailureWarning(failure: { action: string; error: string; details?: any }): string {
  const err = failure.error;
  if (err.startsWith('below_min_order_')) {
    const min = err.replace('below_min_order_', '');
    return `You tried to buy ${failure.details?.quantity ?? '?'} units but MINIMUM order is ${min}. Buy at least ${min}.`;
  }
  if (err === 'insufficient_funds') {
    return `You tried to buy ${failure.details?.quantity ?? '?'} units but can't afford it. Buy FEWER units — check the "max affordable" number.`;
  }
  if (err === 'invalid_connection') {
    return `Invalid connection_id. Use the exact connection id shown in your CONNECTIONS list.`;
  }
  if (err === 'wrong_city') {
    return `That connection is in a different city. Only use connections in your current city.`;
  }
  if (err === 'heat_refused') {
    return `Supplier refused — your heat is too high (75+). Lay low or travel to reduce heat first.`;
  }
  if (err === 'no_inventory') {
    return `You tried to sell but have no inventory. Buy drugs first.`;
  }
  if (err === 'no_spots') {
    return `You tried to sell but have no known spots. Explore to find spots first.`;
  }
  // Generic fallback
  return `${failure.action} failed: ${err}. Choose a different action or fix the issue.`;
}

async function buildPrompt(persona: PlayerPersona, state: PlayerGameState): Promise<string> {
  const { player, inventory, connections, spots, crew, activeCases, activeIntel, marketStates } = state;

  const hour = getHour(player.city ?? undefined);
  const period = getTimePeriod(hour);
  const periodLabel = getTimePeriodLabel(period);
  const weekend = clockIsWeekend(player.city ?? undefined);
  const timeStr = formatTimeFull(player.city ?? undefined);

  const totalInventory = inventory.reduce((s, i) => s + i.quantity, 0);
  const totalCash = player.cash_dirty + player.cash_clean;
  const allSpotsKnown = state.undiscoveredSpotCount === 0;

  // Provider-aware limits for proprioception depth
  const limits = getProprioceptionLimits();

  // Local connections (in current city) — only show persona's specialty drug
  const localConnsAll = connections.filter(c => c.city === player.city && c.drug_type === persona.drug);
  const localConns = localConnsAll.sort((a, b) => b.tier - a.tier).slice(0, limits.maxLocalConnections);
  const otherConnsAll = connections.filter(c => c.city !== player.city && c.drug_type === persona.drug);
  const otherConns = otherConnsAll.sort((a, b) => b.tier - a.tier).slice(0, limits.maxOtherCityConnections);

  // Determine if current city is a source or retail city for this persona's drug
  const isSourceCity = SOURCE_CITIES[persona.drug]?.includes(player.city ?? '') ?? false;
  const isHighDemandCity = HIGH_DEMAND_CITIES[persona.drug]?.includes(player.city ?? '') ?? false;

  // Last action failure feedback — tell LLM what went wrong so it doesn't repeat
  const lastFailure = (state as any)._lastFailure as { action: string; error: string; details?: any } | undefined;
  const failureWarning = lastFailure ? buildFailureWarning(lastFailure) : null;

  // Build state summary
  const lines: string[] = [];
  if (failureWarning) {
    lines.push(`!! LAST ACTION FAILED: ${failureWarning}`);
  }
  lines.push(
    `TIME: ${timeStr} | ${periodLabel} | ${weekend ? 'WEEKEND' : 'Weekday'}`,
    `LOCATION: ${player.city ? CITY_CONFIG[player.city as City]?.label ?? player.city : 'Unknown'}${isSourceCity ? ' (SOURCE CITY — cheap to buy here)' : ''}${isHighDemandCity ? ' (HIGH DEMAND — premium sell prices here)' : ''}`,
    `STATUS: ${player.status} | Heat (this city): ${state.currentCityHeat.toFixed(1)}/100 | Global heat: ${player.heat.toFixed(1)} | Addiction: ${player.addiction_level}`,
    `CASH: $${totalCash.toFixed(0)} ($${player.cash_dirty.toFixed(0)} dirty, $${player.cash_clean.toFixed(0)} clean)`,
    state.cityHeats.length > 1 ? `HEAT BY CITY: ${state.cityHeats.filter(h => h.heat > 0).map(h => `${h.city}:${h.heat.toFixed(0)}`).join(', ') || 'clean everywhere'}` : '',
    '',
  );

  // Skills
  if (state.skills && Object.keys(state.skills).length > 0) {
    const sk = state.skills;
    const skillParts = [
      `Negotiation ${Math.floor(sk.negotiation ?? 0)}`,
      `Distribution ${Math.floor(sk.distribution ?? 0)}`,
      `Evasion ${Math.floor(sk.evasion ?? 0)}`,
      `Chemistry ${Math.floor(sk.chemistry ?? 0)}`,
      `Streetwise ${Math.floor(sk.streetwise ?? 0)}`,
      `Intimidation ${Math.floor(sk.intimidation ?? 0)}`,
    ];
    lines.push(`SKILLS: ${skillParts.join(' | ')}`);
    const chemLevel = Math.floor(sk.chemistry ?? 0);
    if (chemLevel < 25) {
      const hints: string[] = [];
      if (chemLevel < 5) hints.push('Pharma needs Chemistry 5+');
      if (chemLevel < 10) hints.push('GHB needs Chemistry 10+');
      if (chemLevel < 25) hints.push('Ketamine needs Chemistry 25+');
      lines.push(`  (${hints.join('. ')}. Higher skills = better outcomes.)`);
    }
    lines.push('');
  }

  // Inventory with sell price estimates
  if (inventory.length > 0) {
    lines.push('INVENTORY:');
    for (const inv of inventory) {
      const cityPrices = CITY_SELL_PRICES[player.city as City];
      const sellRange = cityPrices?.[inv.drug_type as Drug];
      const sellStr = sellRange ? ` | sells here for ~$${((sellRange[0] + sellRange[1]) / 2).toFixed(0)}/ea` : '';
      const profitStr = sellRange ? ` | profit ~$${(((sellRange[0] + sellRange[1]) / 2) - inv.buy_price_per_unit).toFixed(0)}/ea` : '';
      lines.push(`  ${inv.drug_type}: ${inv.quantity} ${inv.unit}s (bought at $${inv.buy_price_per_unit.toFixed(2)}/ea${sellStr}${profitStr})`);
    }
  } else {
    lines.push('INVENTORY: Empty — you need to buy drugs to sell them');
  }
  lines.push('');

  // Local connections
  if (localConns.length > 0) {
    lines.push(`CONNECTIONS IN ${player.city?.toUpperCase()}:`);
    for (const c of localConns) {
      lines.push(`  id:${c.id} — ${c.drug_type} tier ${c.tier} (reliability: ${c.reliability_score}%, price ~$${(c as any).price_per_unit?.toFixed(2) ?? '?'}/ea)`);
    }
  } else {
    lines.push(`NO CONNECTIONS in ${player.city} — you cannot buy here. Travel to a city where you have connections.`);
  }

  if (otherConns.length > 0) {
    lines.push(`CONNECTIONS IN OTHER CITIES:`);
    const grouped = new Map<string, typeof otherConns>();
    for (const c of otherConns) {
      const city = c.city;
      if (!grouped.has(city)) grouped.set(city, []);
      grouped.get(city)!.push(c);
    }
    for (const [city, conns] of grouped) {
      lines.push(`  ${city}: ${conns.map(c => `${c.drug_type} tier ${c.tier}`).join(', ')}`);
    }
  }
  lines.push('');

  // Spots
  if (spots.length > 0) {
    lines.push(`KNOWN SPOTS (${spots.length}/${state.totalSpotCount}):`);
    for (const s of spots.slice(0, limits.maxSpots)) {
      const perDrugMax = SPOT_TYPE_DEFAULTS[s.spot_type]?.drug_sell_limits?.[persona.drug] ?? s.max_sell_per_visit;
      lines.push(`  id:${s.id} — ${s.name} (${s.spot_type}) — demand:${s.demand_multiplier.toFixed(1)}x, max sell:${perDrugMax}, cop:${s.cop_presence}%`);
    }
    if (spots.length > limits.maxSpots) lines.push(`  ...and ${spots.length - limits.maxSpots} more`);
    if (allSpotsKnown && localConns.length > 0) {
      lines.push(`  (All spots in ${player.city} discovered — no need to explore)`);
    } else if (allSpotsKnown && localConns.length === 0) {
      lines.push(`  (All spots discovered, but you have NO CONNECTIONS — explore to find suppliers!)`);
    }
  } else {
    lines.push(`NO KNOWN SPOTS in ${player.city} — you MUST explore to discover spots before you can sell!`);
  }
  lines.push('');

  // Market
  if (marketStates.length > 0) {
    lines.push('MARKET:');
    for (const m of marketStates) {
      const sat = m.saturation < 0.8 ? 'UNDERSUPPLIED (higher prices!)' : m.saturation > 1.2 ? 'OVERSUPPLIED (lower prices)' : 'balanced';
      lines.push(`  ${m.drug_type}: ${sat} (price mod: ${m.price_modifier.toFixed(2)}x)`);
    }
  }
  lines.push('');

  // City dealer saturation — helps avoid herding
  if (state.cityPlayerCounts && Object.keys(state.cityPlayerCounts).length > 0) {
    const entries = Object.entries(state.cityPlayerCounts).sort((a, b) => b[1] - a[1]);
    const parts = entries.map(([city, cnt]) => {
      const label = CITY_CONFIG[city as City]?.label ?? city;
      return `${label}(${cnt})`;
    });
    lines.push(`DEALERS BY CITY: ${parts.join(', ')}`);
    const empty = CITIES.filter(c => !state.cityPlayerCounts[c] || state.cityPlayerCounts[c] === 0);
    if (empty.length > 0) {
      lines.push(`  WIDE OPEN (0 dealers): ${empty.map(c => CITY_CONFIG[c as City]?.label ?? c).join(', ')}`);
    }
    lines.push('');
  }

  // Cross-city market intel — show best sell destinations for player's drug
  if ((totalInventory > 0 || totalCash > 1000) && player.status !== 'in_jail') {
    const otherCities = CITIES.filter(c => c !== player.city);
    const drugKey = persona.drug as Drug;
    const localPrices = CITY_SELL_PRICES[player.city as City]?.[drugKey];
    const localMid = localPrices ? (localPrices[0] + localPrices[1]) / 2 : 0;

    const cityProfits: Array<{ city: string; mid: number; label: string }> = [];
    for (const c of otherCities) {
      const prices = CITY_SELL_PRICES[c as City]?.[drugKey];
      if (!prices) continue;
      const mid = (prices[0] + prices[1]) / 2;
      const cityLabel = CITY_CONFIG[c as City]?.label ?? c;
      cityProfits.push({ city: c, mid, label: cityLabel });
    }

    // Sort by sell price descending, take top 3
    cityProfits.sort((a, b) => b.mid - a.mid);
    const top = cityProfits.slice(0, 3);

    if (top.length > 0) {
      lines.push('MARKET INTEL — OTHER CITIES:');
      for (const cp of top) {
        const ratio = localMid > 0 ? `${(cp.mid / localMid).toFixed(1)}x local` : '';
        lines.push(`  ${cp.label}: ~$${cp.mid.toFixed(0)}/ea ${ratio ? `(${ratio})` : ''}`);
      }
      lines.push('');
    }
  }

  // Intel — expanded with 4096 context
  if (activeIntel.length > 0) {
    lines.push('INTEL:');
    for (const intel of activeIntel.slice(0, limits.maxIntel)) {
      lines.push(`  [${intel.intel_type}] ${intel.title}${intel.detail ? ': ' + intel.detail : ''}`);
    }
  }

  // Notebook / Active Plans (from AI brain planning engine)
  if ((state as any).aiState) {
    const notebook = getNotebookFromAiState((state as any).aiState);
    if (notebook.length > 0) {
      const ctx = buildPlanContext({
        city: player.city,
        cash: player.cash_dirty + player.cash_clean,
        heat: player.heat,
        hasInventory: totalInventory > 0,
        status: player.status,
      });
      const cleaned = cleanNotebook(notebook, ctx, Date.now());
      const notebookText = formatNotebookForPrompt(cleaned);
      if (notebookText) {
        lines.push('');
        lines.push(notebookText);
      }
    }
  }

  // Crew (enhanced with per-member details and contextual warnings)
  if (crew.length > 0) {
    const maxCrew = 6; // simplified; could use ring-based max
    lines.push(`CREW: ${crew.length}/${maxCrew} members`);
    for (const c of crew) {
      const status = (c as any).current_delegation ? 'on task' : 'idle';
      const loy = (c as any).loyalty ?? 50;
      const skill = (c as any).skill_level ?? 20;
      const name = (c as any).agent_name ?? (c as any).name ?? 'Unknown';
      lines.push(`  "${name}" ${(c as any).role} loy:${Math.round(loy)} skill:${Math.round(skill)} — ${status}`);
    }
    const roles = crew.map((c: any) => c.role);
    // Contextual warnings
    if (!roles.includes('muscle')) lines.push('  ⚠ NO MUSCLE — you have no physical protection from robberies');
    if (!roles.includes('money_handler') && player.cash_dirty > 15000) {
      lines.push(`  ⚠ NO MONEY_HANDLER — your $${Math.round(player.cash_dirty / 1000)}K dirty cash is a robbery magnet`);
    }
    if (!roles.includes('fixer') && state.connections.filter((c: any) => c.status === 'active').length < 3) {
      lines.push(`  ⚠ NO FIXER — limited connections in this city`);
    }
    if (!roles.includes('lookout') && (state.currentCityHeat ?? player.heat) >= 30) {
      lines.push(`  ⚠ NO LOOKOUT — cops can surveil you undetected`);
    }
  } else {
    lines.push('CREW: NONE — you are completely exposed to robberies and attacks');
  }

  // Robbery history
  if (state.recentRobberies.count > 0) {
    const r = state.recentRobberies;
    lines.push(`ROBBERIES (last 7 days): ${r.count}x — lost $${r.cashLost.toFixed(0)} cash, ${r.drugLost} units product`);
    if (r.count >= 3) lines.push('  ⚠ You are getting ROBBED FREQUENTLY. Hire MUSCLE crew for protection. More crew = more safety.');
  }

  // Active cases
  if (activeCases.length > 0) {
    const c = activeCases[0];
    lines.push(`LEGAL: ${c.charges} (${c.stage}), bail: $${c.bail_amount ?? 'N/A'}`);
  }

  // Leaderboard (Fix 5: motivational context)
  if (state.leaderboardRank) {
    const rank = state.leaderboardRank;
    const total = state.leaderboardTotal ?? 1;
    const visibleValue = state.visibleAssetValue ?? 0;
    lines.push(`LEADERBOARD: Rank #${rank}/${total} (visible: $${Math.round(visibleValue).toLocaleString()})`);
    // Compute gap to next rank from nearby players
    const playerAbove = state.leaderboardNearby.find(n => n.rank === rank - 1);
    if (rank > 1 && playerAbove) {
      const gap = playerAbove.value - visibleValue;
      if (gap > 0) {
        lines.push(`  Gap: $${Math.round(gap).toLocaleString()} behind #${rank - 1}`);
      }
    }
    if (player.cash_dirty > 5000) {
      lines.push(`  Dirty cash ($${Math.round(player.cash_dirty / 1000)}K) does NOT count — launder or buy visible assets`);
    }
  }

  // Girlfriend display
  try {
    const gfs = await Q.getPlayerGirlfriends(player.id);
    if (gfs.length > 0) {
      for (const gf of gfs) {
        const gfAgent = await Q.getAgent(gf.agent_id);
        if (!gfAgent) continue;
        const gfState = gfAgent.agent_state ? JSON.parse(gfAgent.agent_state) : {};
        const arch = gfState.girlfriend_archetype ?? gfState.archetype ?? 'unknown';
        const tier = (gfAgent as any).girlfriend_tier ?? 1;
        const authority = gf.loyalty >= 65 ? 'act' : gf.loyalty >= 40 ? 'assist' : 'observe';
        const venueName = gfState.venue_name;

        lines.push(`GIRLFRIEND: "${gfAgent.name}" (${arch}, tier ${tier}) loy:${Math.round(gf.loyalty)} — ${venueName ? `at ${venueName}` : gfAgent.city}`);
        lines.push(`  Authority: ${authority} | Maintenance: $${gfState.maintenance_cost ?? 500}/wk`);

        // Vulnerability warnings
        const playerCityHeat = state.currentCityHeat ?? player.heat;
        const discretion = gfState.discretion ?? 50;
        const spillover = playerCityHeat * 0.30 * (1 - discretion / 100);
        if (spillover > 30) {
          lines.push(`  WARNING: Your heat is spilling onto her — she's getting nervous`);
        }

        // Check protection
        const crewList = state.crew ?? [];
        const hasProtection = crewList.some((c: any) => c.protected_agent_id === gf.agent_id);
        if (!hasProtection && tier >= 2) {
          lines.push(`  WARNING: NO PROTECTION — assign muscle to protect her`);
        }
      }
    } else {
      // No girlfriend — show availability hint
      try {
        const { calculatePlayerAttractiveness, getMaxPursuableTier } = await import('../engine/girlfriend-tiers.js');
        const assets = await Q.getPlayerAssets(player.id);
        const crewList = await Q.getCrew(player.id);
        const visibleValue = assets
          .filter((a: any) => a.ownership_status === 'owned')
          .reduce((sum: number, a: any) => sum + (a.current_value ?? a.purchase_price ?? 0), 0);
        const ring = state.ringLevel ?? 'street';
        const attractiveness = calculatePlayerAttractiveness({
          player, ring, visibleAssetValue: visibleValue, crewCount: crewList.length,
        });
        const maxTier = getMaxPursuableTier(attractiveness);
        if (maxTier > 0) {
          const tierLabels: Record<number, string> = { 1: 'Street', 2: 'City', 3: 'Faction', 4: 'Elite' };
          lines.push(`GIRLFRIEND: None — you qualify up to tier ${maxTier} (${tierLabels[maxTier]})`);
          lines.push(`  Visit clubs and venues to meet someone`);
        }
      } catch {
        // tier system not migrated
      }
    }
  } catch { /* girlfriend display not critical */ }

  // Companion status + intel — street knowledge & game wisdom (gated by trust/authority)
  if (state.companionState) {
    const cs = state.companionState;
    const compInv = cs.inventory.reduce((s, i) => s + i.quantity, 0);
    lines.push('');
    lines.push(`YOUR COMPANION "${cs.name}": ${cs.city} | mood:${cs.mood} | trust:${cs.trustScore} | auth:${cs.authorityLevel} | cash:$${cs.cash} | stash:${compInv} | heat:${cs.heat.toFixed(0)}`);
    try {
      const { buildCompanionIntelBlock } = await import('./companion-intel.js');
      const compIntel = await buildCompanionIntelBlock(state, persona);
      if (compIntel.length > 0) {
        lines.push(...compIntel);
      }
    } catch { /* companion intel not critical */ }
  }

  // Player relationships
  if (state.relationshipContext) {
    lines.push('');
    lines.push(state.relationshipContext);
  }

  // Approachable players (dealers nearby that can be approached)
  if (state.approachablePlayers.length > 0) {
    lines.push('');
    lines.push('DEALERS NEARBY (can approach):');
    for (const ap of state.approachablePlayers.slice(0, limits.maxSocialRecs)) {
      const trustStr = ap.trust >= 0 ? `+${ap.trust.toFixed(0)}` : ap.trust.toFixed(0);
      const loc = ap.spotName ? `at ${ap.spotName}` : 'in the area';
      lines.push(`  ${ap.name} ${loc} [${ap.relationship}, trust:${trustStr}] — id:${ap.id}`);
    }
  }

  // Danger warnings
  const cityHeat = state.currentCityHeat ?? player.heat;
  if (cityHeat >= 75) lines.push('CRITICAL: Heat in this city is EXTREME (75+)! Suppliers REFUSE to deal with you. Move to a city where your heat is lower or LAY LOW.');
  else if (cityHeat >= 60) lines.push('WARNING: Heat in this city is dangerously high! Cops are watching. Lay low or move to a lower-heat city.');
  else if (cityHeat >= 40) lines.push('CAUTION: Heat in this city is elevated. Be careful.');
  if (player.addiction_level >= 50) lines.push('WARNING: Addiction is high.');

  // ── Strategic Recommendation ───────────────────────────
  const recommendations: string[] = [];

  // Dirty cash laundering pressure (Fix 5)
  if (player.cash_dirty > player.cash_clean * 3 && player.cash_dirty > 10000) {
    recommendations.push(`PRIORITY: Launder your dirty cash. $${Math.round(player.cash_dirty / 1000)}K dirty = robbery risk + cop heat + invisible on leaderboard.`);
  }
  // Close to next rank
  const playerAboveRec = state.leaderboardNearby.find(n => n.rank === state.leaderboardRank - 1);
  const gapToNext = playerAboveRec ? playerAboveRec.value - (state.visibleAssetValue ?? 0) : null;
  if (gapToNext && gapToNext > 0 && gapToNext < 15000 && (state.leaderboardRank ?? 99) > 1) {
    recommendations.push(`CLOSE to rank #${(state.leaderboardRank ?? 2) - 1}! Buy $${Math.round(gapToNext / 1000)}K in visible assets to climb.`);
  }

  if (player.status === 'in_jail') {
    recommendations.push('You are IN JAIL. Post bail to get out.');
  } else if (cityHeat >= 75) {
    // CRITICAL: Override all other recommendations when heat is too high
    const otherCities = CITIES.filter(c => c !== player.city);
    const targetCity = otherCities[Math.floor(Math.random() * otherCities.length)];
    recommendations.push(`CRITICAL: Your heat in ${player.city} is ${cityHeat.toFixed(0)} — suppliers REFUSE to sell to you. Move to a city where your heat is lower (e.g. ${targetCity}) or idle to lay low. Do NOT try to buy.`);
  } else if (totalInventory > 0 && isSourceCity && !isHighDemandCity) {
    // In SOURCE CITY with stash — TRAVEL to sell at premium prices elsewhere!
    const targetCities = HIGH_DEMAND_CITIES[persona.drug] ?? [];
    if (targetCities.length > 0) {
      // Check if local sell prices are bad compared to target cities
      const localPrices = CITY_SELL_PRICES[player.city as City]?.[persona.drug as Drug];
      const targetPrices = CITY_SELL_PRICES[targetCities[0] as City]?.[persona.drug as Drug];
      const localMid = localPrices ? (localPrices[0] + localPrices[1]) / 2 : 0;
      const targetMid = targetPrices ? (targetPrices[0] + targetPrices[1]) / 2 : 0;
      if (targetMid > localMid * 1.5) {
        recommendations.push(`TRAVEL to ${targetCities[0]} to sell! Prices here: ~$${localMid.toFixed(0)}/ea, there: ~$${targetMid.toFixed(0)}/ea (${(targetMid / localMid).toFixed(0)}x more profit!)`);
      } else if (spots.length > 0) {
        recommendations.push(`SELL your inventory locally or travel for better prices.`);
      }
    } else if (spots.length > 0) {
      const bestSpot = spots.reduce((a, b) => (b.demand_multiplier > a.demand_multiplier ? b : a));
      recommendations.push(`SELL your inventory at ${bestSpot.name} (${bestSpot.demand_multiplier.toFixed(1)}x demand).`);
    }
  } else if (totalInventory > 0 && spots.length > 0) {
    // Has stash AND known spots — SELL
    const bestSpot = spots.reduce((a, b) => (b.demand_multiplier > a.demand_multiplier ? b : a));
    recommendations.push(`SELL your inventory at a spot. Best demand: ${bestSpot.name} (${bestSpot.demand_multiplier.toFixed(1)}x).`);
    if (isHighDemandCity) recommendations.push('This is a HIGH DEMAND city — premium prices!');
    if (weekend && (hour >= 22 || hour < 4)) recommendations.push('Weekend nighttime = peak prices for party drugs!');
  } else if (totalInventory > 0 && spots.length === 0) {
    // Has stash but no spots — EXPLORE to find spots to sell at
    recommendations.push('You have inventory but NO SPOTS to sell at. EXPLORE to discover selling spots!');
  } else if (totalInventory === 0 && localConns.length > 0 && totalCash > 1000) {
    // No stash, has connections, has money — BUY
    recommendations.push('Your inventory is empty. BUY drugs from your connections to sell later.');
    if (isSourceCity) {
      const targetCities = HIGH_DEMAND_CITIES[persona.drug] ?? [];
      if (targetCities.length > 0) {
        recommendations.push(`Buy cheap here, then travel to ${targetCities[0]} to sell at premium prices!`);
      }
    }
  } else if (totalInventory === 0 && totalCash < 500) {
    // BROKE — no inventory, barely any cash. Need recovery.
    if (localConns.length > 0) {
      recommendations.push(`You're nearly broke ($${totalCash.toFixed(0)}). BUY a small amount to flip for profit.`);
    } else {
      recommendations.push(`You're nearly broke ($${totalCash.toFixed(0)}) with no local connections. EXPLORE this city to find suppliers and selling spots — it's free and builds your network.`);
    }
  } else if (totalInventory === 0 && localConns.length === 0) {
    // No stash, no connections in this city — explore for connections or travel
    if (otherConns.length > 0) {
      const connCities = [...new Set(otherConns.map(c => c.city))];
      recommendations.push(`No connections here. Travel to ${connCities.join(' or ')} where you have connections to buy.`);
    } else {
      recommendations.push('No connections anywhere! EXPLORE to find new suppliers in this city — exploring can lead to meeting new contacts.');
    }
  }

  // Fix 2: Traveler personas — prioritize travel but don't obliterate other recommendations.
  // This prevents the infinite 2-city ping-pong loop (e.g. Kat's LA-NYC pattern).
  if (persona.strategy === 'traveler' && player.heat < 75) {
    const targetCities = HIGH_DEMAND_CITIES[persona.drug] ?? [];
    if (totalInventory > 0 && !isHighDemandCity) {
      // Build visit history from connections as a proxy for city diversity
      const citiesWithConns = new Set(connections.map(c => c.city));
      const nonLocalTargets = targetCities.filter(c => c !== player.city);
      // Encourage city diversity: if only visited 2 cities, suggest unexplored ones
      if (citiesWithConns.size < 3) {
        const unexplored = CITIES.filter(c => c !== player.city && !citiesWithConns.has(c));
        const demandUnexplored = unexplored.filter(c => targetCities.includes(c));
        if (demandUnexplored.length > 0) {
          recommendations.unshift(`YOU ARE A TRAVELER. Consider expanding to ${demandUnexplored[0]} — you've only been to ${citiesWithConns.size} cities. New cities = new markets!`);
        } else if (nonLocalTargets.length > 0) {
          recommendations.unshift(`YOU ARE A TRAVELER. TRAVEL to ${nonLocalTargets[0]} to sell at premium prices — but consider exploring new cities too.`);
        }
      } else if (nonLocalTargets.length > 0) {
        recommendations.unshift(`YOU ARE A TRAVELER. TRAVEL to ${nonLocalTargets[0]} to sell at premium prices! Travel is your edge.`);
      }
    }
    // No override when broke — general logic handles buying, exploring, recovery
  }

  // Diversification nudge — for AI dealers with high diversify trait and lots of cash
  if (state.aiState?.persona?.traits?.desireToDiversify > 50 && totalCash > 50000) {
    // Check market saturation to suggest the most undersupplied drug in nearby cities
    const otherDrugs = Object.keys(DRUGS).filter(d => d !== persona.drug);
    const undersupplied = marketStates.filter(m => m.saturation < 0.7 && otherDrugs.includes(m.drug_type));
    if (undersupplied.length > 0) {
      const best = undersupplied.sort((a, b) => a.saturation - b.saturation)[0];
      recommendations.push(`You've been dealing ${persona.drug} for a while. With $${totalCash.toFixed(0)} in the bank, consider diversifying — ${best.drug_type} is undersupplied here (${(best.saturation * 100).toFixed(0)}% saturated).`);
    }
  }

  // All players: if stayed in home city for a while and heat is building, suggest travel
  if (cityHeat >= 25 && cityHeat < 75 && persona.strategy !== 'traveler') {
    recommendations.push('Your heat is building in this city. Move to a city where your heat is lower to find fresh markets.');
  }

  // Strategy-specific guidance for LLM persona consistency
  if (persona.strategy === 'volume' && player.heat < 75) {
    recommendations.push('You are a VOLUME DEALER. Focus on high-quantity transactions. Buy in bulk, sell often. Volume over margin.');
  } else if (persona.strategy === 'underground') {
    if (player.heat > 30) {
      // Already handled by existing heat > 30 guidance for underground
    } else {
      recommendations.push('You prefer working quietly. Keep transactions small and discreet. Avoid drawing attention.');
    }
  } else if (persona.strategy === 'steady') {
    recommendations.push('You are a STEADY operator. Consistent income over flashy moves. Buy what you can sell, sell what you\'ve bought. Don\'t overextend.');
  } else if (persona.strategy === 'clubs') {
    recommendations.push('You focus on the club scene. Weekend nights are your prime time. Target party spots with high demand.');
  }

  // General: if heat is elevated (40-74), suggest travel as heat reduction
  if (cityHeat >= 40 && cityHeat < 75) {
    recommendations.push('Frequent interstate travel draws federal attention. Move strategically to cities where your heat is lowest.');
  }

  // Defensive action recommendations based on state
  if (state.activeCases.length > 0 && totalCash >= 5000) {
    recommendations.push('You have a PENDING CASE. HIRE A LAWYER immediately — a tier 2+ lawyer can reduce your sentence or get you acquitted.');
  }
  // Crew hiring recommendations — robbery-aware and role-specific
  const crewRoles = state.crew.map((c: any) => c.role);
  const hasMuscle = crewRoles.includes('muscle');
  const hasLookout = crewRoles.includes('lookout');
  const robberyCount = state.recentRobberies.count;

  if (state.crew.length === 0 && player.cash_dirty >= 500 && player.street_reputation >= 10) {
    if (robberyCount >= 2) {
      recommendations.push(`You've been ROBBED ${robberyCount} times! HIRE MUSCLE immediately — they cut robbery chance in half and reduce losses. Cost: $500.`);
    } else {
      recommendations.push('No crew — you are EXPOSED. HIRE CREW: MUSCLE protects from robberies, LOOKOUT watches for cops. Cost: $500 each.');
    }
  } else if (state.crew.length > 0 && state.crew.length < 6 && player.cash_dirty >= 500) {
    if (!hasMuscle && robberyCount >= 1) {
      recommendations.push(`You've been robbed ${robberyCount}x but have NO MUSCLE. Hire MUSCLE — they reduce robbery chance by 50% and halve your losses.`);
    } else if (!hasMuscle && (player.cash_dirty > 5000 || totalInventory > 100)) {
      recommendations.push('You\'re carrying valuable product/cash but have NO MUSCLE. Hire MUSCLE for robbery protection.');
    }
    if (!hasLookout && cityHeat >= 20) {
      recommendations.push('No LOOKOUT — hire one to spot cops and prevent robberies before they happen.');
    }
    if (state.crew.length < 3) {
      recommendations.push('STRENGTH IN NUMBERS: More crew nearby = more protection. Stack crew before doing risky night deals.');
    }
  }
  if (totalCash >= 30000 && player.street_reputation >= 15 && player.status === 'active') {
    recommendations.push('You have enough cash to BUY A VENUE. Venues launder dirty cash into clean cash and generate passive income.');
  }
  if (totalCash >= 25000 && player.status === 'active') {
    recommendations.push('IMPORTANT: You have $' + totalCash.toFixed(0) + ' — BUY ASSETS NOW (vehicles, jewelry, electronics). Assets determine your leaderboard rank. Cash sitting around does nothing. Buy assets between deals.');
  } else if (totalCash >= 5000 && player.status === 'active') {
    recommendations.push('Consider BUYING ASSETS (vehicles, jewelry) to climb the leaderboard.');
  }
  if (totalInventory > 200 && cityHeat >= 40 && player.status === 'active') {
    recommendations.push('Consider SHIPPING drugs to a lower-heat city instead of selling here where cops are watching.');
  }
  if (state.crew.length > 0) {
    const unassigned = state.crew.filter((c: any) => !c.current_delegation);
    if (unassigned.length > 0) {
      recommendations.push(`You have ${unassigned.length} idle crew members. DELEGATE them to sell, lookout, or protect.`);
    }
  }

  // Relationship-based recommendations (pre-fetched in gatherPlayerState)
  if (state.socialRecommendations.length > 0) {
    recommendations.push(...state.socialRecommendations);
  }

  // Plan step injection — if player has an active plan, include the current step
  if (state.aiState?.notebook) {
    try {
      const activePlans = (state.aiState.notebook as any[]).filter((e: any) => e.status === 'active');
      if (activePlans.length > 0) {
        const plan = activePlans[0];
        const stepIdx = plan.currentStep ?? 0;
        const steps = plan.steps ?? [];
        if (stepIdx < steps.length) {
          const step = steps[stepIdx];
          const rawStep = typeof step === 'string' ? step : step.text ?? step.description ?? JSON.stringify(step);
          const stepText = sanitizeForPrompt(rawStep, 150);
          recommendations.unshift(`YOUR CURRENT PLAN STEP: "${stepText}". Try to execute this step with your next action.`);
        }
      }
    } catch { /* plan injection is best-effort */ }
  }

  // Prompt size safety — trim if too large for context window (3072 tokens ≈ ~4500 chars)
  let stateBlock = lines.join('\n');
  if (stateBlock.length > 4200) {
    // Re-build with tighter limits: cap spots to 4, remove market data
    const trimmedLines = stateBlock.split('\n').filter(l => !l.startsWith('  ...and '));
    const spotStart = trimmedLines.findIndex(l => l.startsWith('KNOWN SPOTS'));
    const marketStart = trimmedLines.findIndex(l => l.startsWith('MARKET:'));
    if (marketStart > 0) {
      // Remove market section entirely
      const marketEnd = trimmedLines.findIndex((l, i) => i > marketStart && l === '');
      if (marketEnd > 0) trimmedLines.splice(marketStart, marketEnd - marketStart + 1);
      else trimmedLines.splice(marketStart);
    }
    stateBlock = trimmedLines.join('\n');
  }
  const recoBlock = recommendations.length > 0 ? `\nRECOMMENDED: ${recommendations.join(' ')}` : '';

  // ── Build numbered action menu with pre-computed params ──
  // LLM only picks a number; code fills all action details.
  interface NumberedOption { label: string; action: PlayerAction; }
  const options: NumberedOption[] = [];
  const heatTooHigh = player.heat >= 75;
  const hasLocalConnsForPrompt = localConns.length > 0;

  // BUY — one option per affordable local connection (highest tier first = cheapest)
  if (localConns.length > 0 && !heatTooHigh) {
    // Calculate T1 baseline price for savings comparison
    const t1BasePrice = DRUGS[persona.drug as Drug]?.buy_price[1] ?? 0;
    const t1Price = Math.round(getCityAdjustedBuyPrice(player.city!, persona.drug, t1BasePrice) * 100) / 100;

    for (const c of localConns.slice(0, limits.maxLocalConnections)) {
      const drug = DRUGS[c.drug_type as Drug];
      if (!drug) continue;
      if (persona && c.drug_type !== persona.drug) continue;
      const minOrd = drug.min_order[c.tier] ?? drug.min_order[1];
      const basePrice = drug.buy_price[c.tier] ?? drug.buy_price[1];
      const price = Math.round(getCityAdjustedBuyPrice(player.city!, c.drug_type, basePrice) * 100) / 100;
      if (player.cash_dirty < minOrd * price) continue;
      const maxAfford = Math.floor(player.cash_dirty / price);
      const qty = Math.min(maxAfford, minOrd * 5); // buy up to 5x min_order
      // Show savings vs T1 for higher-tier connections to guide LLM toward better deals
      const savingsLabel = c.tier > 1 && t1Price > price
        ? ` — ${Math.round((1 - price / t1Price) * 100)}% cheaper than T1`
        : '';
      options.push({
        label: `BUY ${qty} ${c.drug_type} from T${c.tier} connect ($${price}/ea, $${Math.round(qty * price)} total${savingsLabel})`,
        action: { type: 'buy', details: { connection_id: c.id, drug_type: c.drug_type, quantity: qty, city: c.city } },
      });
    }
  }

  // SELL — one option per spot (best demand first), max per-drug limit
  if (totalInventory > 0 && spots.length > 0) {
    const inv = inventory.find(i => i.drug_type === persona.drug && i.quantity > 0)
             ?? inventory.find(i => i.quantity > 0);
    if (inv) {
      const sortedSpots = [...spots].sort((a, b) => b.demand_multiplier - a.demand_multiplier);
      for (const s of sortedSpots.slice(0, 2)) {
        const perDrugMax = SPOT_TYPE_DEFAULTS[s.spot_type]?.drug_sell_limits?.[inv.drug_type] ?? s.max_sell_per_visit;
        const qty = Math.min(perDrugMax, inv.quantity);
        if (qty <= 0) continue;
        const demandLabel = s.demand_multiplier >= 1.3 ? 'HIGH demand' : s.demand_multiplier >= 0.9 ? 'normal demand' : 'low demand';
        options.push({
          label: `SELL ${qty}g ${inv.drug_type} at ${s.spot_type} (${demandLabel})`,
          action: { type: 'sell', details: { drug_type: inv.drug_type, quantity: qty, spot_id: s.id, inventory_id: inv.id } },
        });
      }
    }
  }

  // TRAVEL — one option per other city (skip current)
  const otherCities = CITIES.filter(c => c !== player.city);
  if (otherCities.length > 0) {
    // Show top 3 travel destinations to keep menu short
    const travelCities = otherCities.slice(0, 3);
    for (const dest of travelCities) {
      options.push({
        label: `TRAVEL to ${dest} (reduces heat)`,
        action: { type: 'travel', details: { destination: dest, method: 'drive', reason: 'llm_decision' } },
      });
    }
  }

  // BAIL
  if (player.status === 'in_jail') {
    options.push({ label: 'BAIL — post bail to get out', action: { type: 'bail', details: { amount: 0 } } });
  }

  // EXPLORE
  if (!allSpotsKnown || !hasLocalConnsForPrompt) {
    const exploreReason = allSpotsKnown && !hasLocalConnsForPrompt
      ? 'find new connections'
      : `${state.undiscoveredSpotCount} undiscovered spots${!hasLocalConnsForPrompt ? ' + connections' : ''}`;
    options.push({
      label: `EXPLORE ${player.city} (${exploreReason})`,
      action: { type: 'explore', details: { city: player.city } },
    });
  }

  // APPROACH — one option per approachable player (max 2)
  for (const ap of state.approachablePlayers.slice(0, 2)) {
    options.push({
      label: `APPROACH ${ap.name ?? 'dealer'} (networking)`,
      action: { type: 'approach', details: { target_player_id: ap.id, intent: 'friendly' } },
    });
  }

  // HIRE_LAWYER
  if (state.activeCases.length > 0 && totalCash >= 5000) {
    options.push({ label: 'HIRE_LAWYER for your case ($5K+)', action: { type: 'hire_lawyer', details: { tier: 2 } } });
  }

  // HIRE_CREW
  if (player.street_reputation >= 10 && player.cash_dirty >= 500 && state.crew.length < 6 && player.status === 'active') {
    const role = player.heat >= 40 ? 'lookout' : (state.crew.length === 0 ? 'runner' : 'muscle');
    options.push({ label: `HIRE_CREW (${role}, $500, ${state.crew.length}/6)`, action: { type: 'hire_crew', details: { role } } });
  }

  // BUY_VENUE
  if (player.street_reputation >= 15 && totalCash >= 10000 && player.status === 'active') {
    options.push({ label: 'BUY_VENUE — bar/club (launders cash)', action: { type: 'buy_venue', details: { venue_type: 'bar' } } });
  }

  // SHIP_DRUGS
  if (totalInventory > 0 && player.status === 'active') {
    const shipCity = otherCities[0] ?? 'new_york';
    options.push({
      label: `SHIP_DRUGS to ${shipCity} via USPS`,
      action: { type: 'ship_drugs', details: { drug_type: persona.drug, quantity: Math.min(50, totalInventory), to_city: shipCity, method: 'usps' } },
    });
  }

  // ORDER_HIT
  if (player.street_reputation >= 30 && player.cash_dirty >= 5000 && player.status === 'active') {
    options.push({ label: 'ORDER_HIT on a rival', action: { type: 'order_hit', details: { tier: 'standard' } } });
  }

  // DELEGATE
  if (state.crew.length > 0 && player.status === 'active') {
    options.push({ label: 'DELEGATE — crew sells for you', action: { type: 'delegate', details: { task: 'sell' } } });
  }

  // BUY_ASSET
  if (totalCash >= 1000 && player.status === 'active') {
    options.push({ label: 'BUY_ASSET — visible assets for leaderboard', action: { type: 'buy_asset', details: { asset_name: 'Gold Chain', pay_with: 'dirty' } } });
  }

  // SELL_ASSET
  if (player.status === 'active' && (state as any).assets?.length > 0) {
    options.push({ label: 'SELL_ASSET for cash', action: { type: 'sell_asset', details: {} } });
  }

  // UPGRADE_LIFESTYLE
  if (totalCash >= 5000 && player.status === 'active') {
    options.push({ label: 'UPGRADE_LIFESTYLE ($5K+, reduces heat)', action: { type: 'upgrade_lifestyle', details: { tier: 2 } } });
  }

  // TRANSFER_CASH
  if (player.cash_dirty >= 1000 && player.status === 'active') {
    options.push({ label: 'TRANSFER_CASH to another dealer ($1K+)', action: { type: 'transfer_cash', details: { amount: 5000, city: player.city } } });
  }

  // PRODUCE
  const producibleDrugs = ['ghb', 'ketamine', 'benzos', 'steroids'];
  if (producibleDrugs.includes(persona.drug) && player.status === 'active' && player.cash_dirty >= 500) {
    options.push({ label: `PRODUCE ${persona.drug} (manufacture)`, action: { type: 'produce', details: { drug_type: persona.drug, quantity: 20 } } });
  }

  // GIRLFRIEND_PURSUE
  if (player.street_reputation >= 5 && player.status === 'active') {
    options.push({ label: 'GIRLFRIEND_PURSUE (social benefits)', action: { type: 'girlfriend_pursue', details: {} } });
  }

  // Prison actions
  if (player.status === 'in_jail' || player.status === 'in_prison') {
    options.push({ label: 'PRISON_MAKE_CONNECTION (network inside)', action: { type: 'prison_make_connection', details: {} } });
    options.push({ label: 'PRISON_BUY_COMMISSARY ($100)', action: { type: 'prison_buy_commissary', details: { amount: 100 } } });
    options.push({ label: 'PRISON_BUY_PROTECTION', action: { type: 'prison_buy_protection', details: {} } });
    if (state.activeCases.length > 0) {
      options.push({ label: 'SNITCH — reduced sentence (risky)', action: { type: 'snitch', details: {} } });
    }
  }

  // IDLE — always available as last option
  options.push({ label: 'IDLE — lay low, reduce heat', action: { type: 'idle', details: { reason: 'llm_idle' } } });

  // Store numbered options on state for parseNumberedResponse to use
  (state as any)._numberedOptions = options;

  // Build numbered menu
  const menu = options.map((o, i) => `${i + 1}. ${o.label}`).join('\n');

  // Build the system message
  const systemPrompt = `You are ${persona.name}, a 90s drug dealer competing to be #1.
${persona.decisionStyle}

OBJECTIVE: Top the leaderboard. Rank = VISIBLE ASSET value (cars, jewelry, real estate). Cash does NOT count.
Rings: Street(<$50K) → City(<$250K) → Faction(<$1M) → Cross-Faction(<$5M) → Source($5M+). Higher ring = better assets unlocked.
DEATH: heat 95+ or addiction 100 = permanent death. Arrest = up to 3 assets SEIZED.
RULES: Drug=${persona.drug}. Heat 50+=surcharge, 75+=refused. Night/weekend=party drug bonus. Convert cash→assets to climb. PENDING CASE=hire lawyer NOW.
BUYING TIP: Higher-tier connections (T2-T5) sell MUCH cheaper. Always prefer your highest-tier connection when buying — the savings compound into profit.

Pick a number (1-${options.length}). Reply ONLY with the number.
${menu}`;

  const userPrompt = `${stateBlock}${recoBlock}

Pick number:`;

  const dp = getPlayerDecisionParams();
  const llmConfig = getLLMConfig();
  return JSON.stringify({
    model: llmConfig.model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    max_tokens: 4,
    temperature: dp.temperature,
    top_p: dp.top_p,
    ...(dp.repetition_penalty ? { repetition_penalty: dp.repetition_penalty } : {}),
    stop: ['\n'],
  });
}

// ── LLM Call ─────────────────────────────────────────────

interface LLMCallResult {
  action: PlayerAction | null;
  raw: string;
  latencyMs: number;
  tokensGenerated: number;
  error?: string;
}

async function callVLLM(requestBody: string): Promise<LLMCallResult> {
  const start = performance.now();
  const llmConfig = getLLMConfig();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);

  try {
    const response = await fetch(`${llmConfig.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: llmConfig.headers,
      body: requestBody,
      signal: controller.signal,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return {
        action: null,
        raw: text,
        latencyMs: performance.now() - start,
        tokensGenerated: 0,
        error: `vLLM HTTP ${response.status}: ${text.slice(0, 200)}`,
      };
    }

    const data = await response.json() as any;
    const content = data.choices?.[0]?.message?.content ?? '';
    const tokensGenerated = data.usage?.completion_tokens ?? 0;
    const latencyMs = performance.now() - start;

    return { action: null, raw: content, latencyMs, tokensGenerated };
  } catch (err: any) {
    return {
      action: null,
      raw: '',
      latencyMs: performance.now() - start,
      tokensGenerated: 0,
      error: err.name === 'AbortError' ? 'LLM timeout (60s)' : err.message,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ── Response Parsing ─────────────────────────────────────

/**
 * Attempt to repair malformed JSON from LLM output.
 * Handles: single quotes, unquoted keys, trailing commas, unquoted string values,
 * missing closing braces, comments, and narrative text wrapping.
 */
function repairJSON(broken: string): string {
  let s = broken;

  // 1. Strip single-line comments  ( // ... )
  s = s.replace(/\/\/[^\n]*/g, '');

  // 2. Replace single quotes with double quotes (but not inside double-quoted strings)
  //    Simple approach: if there are no double quotes around values, swap all single→double
  if ((s.match(/'/g) || []).length >= 2 && !(s.includes('": "') || s.includes('":"'))) {
    s = s.replace(/'/g, '"');
  }

  // 3. Quote unquoted keys:  { action: "buy" } → { "action": "buy" }
  s = s.replace(/([{,]\s*)([a-zA-Z_]\w*)\s*:/g, '$1"$2":');

  // 4. Quote unquoted string values:  "action": buy → "action": "buy"
  //    Match colon then bare word (not a number, true, false, null, or already quoted)
  s = s.replace(/:\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*([,}\]])/g, (_, val, after) => {
    if (['true', 'false', 'null'].includes(val)) return `: ${val}${after}`;
    return `: "${val}"${after}`;
  });

  // 5. Remove trailing commas before } or ]
  s = s.replace(/,\s*([}\]])/g, '$1');

  // 6. Close unclosed strings (odd number of double quotes)
  const quoteCount = (s.match(/"/g) || []).length;
  if (quoteCount % 2 !== 0) s += '"';

  // 7. Balance braces — add missing closing braces
  let openBraces = 0;
  for (const ch of s) {
    if (ch === '{') openBraces++;
    else if (ch === '}') openBraces--;
  }
  while (openBraces > 0) { s += '}'; openBraces--; }

  return s;
}

function parseActionResponse(raw: string, state: PlayerGameState, _persona?: PlayerPersona): PlayerAction | null {
  const options = (state as any)._numberedOptions as Array<{ label: string; action: PlayerAction }> | undefined;
  if (!options || options.length === 0) return null;

  const text = raw.trim();
  // Extract the first number from the response
  const match = text.match(/(\d+)/);
  if (!match) return null;

  const idx = parseInt(match[1], 10) - 1; // 1-indexed in prompt
  if (idx < 0 || idx >= options.length) return null;

  return options[idx].action;
}

function validateAction(parsed: any, state: PlayerGameState, persona?: PlayerPersona): PlayerAction | null {
  const { player, inventory, connections, spots } = state;
  const action = parsed.action ?? parsed.type;

  switch (action) {
    case 'buy': {
      // Block buys when heat is too high — suppliers refuse at 75+
      if (player.heat >= 75) {
        return { type: 'idle', details: { reason: 'heat_too_high_to_buy' } };
      }
      const connId = parsed.connection_id;
      const qty = parseInt(parsed.quantity, 10);
      if (!connId || !qty || qty <= 0) return null;
      // Validate connection exists and is in current city
      const conn = connections.find(c => c.id === connId && c.city === player.city);
      if (!conn) return null;
      // Enforce persona drug specialty — reject buys of wrong drug
      if (persona && conn.drug_type !== persona.drug) return null;
      // Enforce min_order and affordability — auto-correct to sell or idle
      const drugInfo = DRUGS[conn.drug_type as Drug];
      if (drugInfo) {
        const minOrd = drugInfo.min_order[conn.tier] ?? drugInfo.min_order[1];
        const price = drugInfo.buy_price[conn.tier] ?? drugInfo.buy_price[1];
        // Clamp quantity UP to min_order (LLM often outputs qty below min)
        const clampedQty = Math.max(qty, minOrd);
        const totalCost = clampedQty * price;
        if (player.cash_dirty < totalCost) {
          // Can't afford min_order — try to sell inventory instead, or idle
          const inv = inventory.find(i => i.quantity > 0);
          if (inv && spots.length > 0) {
            const bestSpot = spots.reduce((a, b) => (b.demand_multiplier > a.demand_multiplier ? b : a));
            const perDrugMax = SPOT_TYPE_DEFAULTS[bestSpot.spot_type]?.drug_sell_limits?.[inv.drug_type] ?? bestSpot.max_sell_per_visit;
            const sellQty = Math.min(perDrugMax, inv.quantity);
            return { type: 'sell', details: { drug_type: inv.drug_type, quantity: sellQty, spot_id: bestSpot.id, inventory_id: inv.id } };
          }
          return { type: 'idle', details: { reason: 'cannot_afford_buy' } };
        }
        // Also cap to what player can afford (don't let LLM spend more than they have)
        const maxAffordable = Math.floor(player.cash_dirty / price);
        const finalQty = Math.min(Math.max(clampedQty, minOrd), maxAffordable);
        return { type: 'buy', details: { connection_id: connId, drug_type: conn.drug_type, quantity: finalQty, city: conn.city } };
      }
      return { type: 'buy', details: { connection_id: connId, drug_type: conn.drug_type, quantity: qty, city: conn.city } };
    }
    case 'sell': {
      const drugType = parsed.drug_type;
      const qty = parseInt(parsed.quantity, 10);
      const spotId = parsed.spot_id;
      if (!drugType || !qty || qty <= 0 || !spotId) return null;
      // Fix 3: Auto-correct when LLM hallucinates inventory
      const inv = inventory.find(i => i.drug_type === drugType && i.quantity > 0);
      if (!inv) {
        // No inventory of this drug — auto-correct to buy if possible, else idle
        const localConn = connections.find(c => c.city === player.city && c.status === 'active');
        if (localConn && player.heat < 75) {
          return { type: 'buy', details: { connection_id: localConn.id, drug_type: localConn.drug_type, quantity: 50, city: localConn.city } };
        }
        return { type: 'idle', details: { reason: 'no_inventory_to_sell' } };
      }
      // Validate spot is in current city
      const spot = spots.find(s => s.id === spotId);
      if (!spot) return null;
      // Auto-clamp quantity to per-drug spot limits (not the generic max_sell_per_visit)
      const perDrugMax = SPOT_TYPE_DEFAULTS[spot.spot_type]?.drug_sell_limits?.[drugType] ?? spot.max_sell_per_visit;
      const clampedQty = Math.min(qty, perDrugMax, inv.quantity);
      return { type: 'sell', details: { drug_type: drugType, quantity: clampedQty, spot_id: spotId, inventory_id: inv.id } };
    }
    case 'travel': {
      let dest = parsed.destination ?? parsed.to_city;
      const method = parsed.method ?? 'drive';
      if (!dest) return null;
      // Normalize: "Houston" → "houston", "New York" → "new_york", "Los Angeles" → "los_angeles"
      dest = dest.toLowerCase().replace(/\s+/g, '_');
      // Common aliases the LLM uses
      const CITY_ALIASES: Record<string, string> = {
        nyc: 'new_york', ny: 'new_york', 'new_york_city': 'new_york',
        la: 'los_angeles', medellin_colombia: 'medellin', medellín: 'medellin',
        'dt': 'detroit', 'chi': 'chicago', 'ams': 'amsterdam',
      };
      if (CITY_ALIASES[dest]) dest = CITY_ALIASES[dest];
      if (dest === player.city) return null;
      if (!CITIES.includes(dest as any)) return null;
      return { type: 'travel', details: { destination: dest, method, reason: 'llm_decision' } };
    }
    case 'bail': {
      // If not in jail, treat as idle instead of failing
      if (player.status !== 'in_jail') {
        return { type: 'idle', details: { reason: 'bail_not_needed' } };
      }
      return { type: 'bail', details: { amount: 0 } }; // amount resolved by executor
    }
    case 'explore': {
      // Block explore only when all spots known AND player has local connections for their SPECIALTY drug
      const hasSpecialtyConns = persona
        ? connections.some(c => c.city === player.city && c.status === 'active' && c.drug_type === persona.drug)
        : connections.some(c => c.city === player.city && c.status === 'active');
      if (state.undiscoveredSpotCount === 0 && hasSpecialtyConns) {
        return { type: 'idle', details: { reason: 'all_spots_known' } };
      }
      return { type: 'explore', details: { city: player.city } };
    }
    case 'approach': {
      const targetPlayerId = parsed.target_player_id;
      const approachIntent = parsed.intent;
      if (!targetPlayerId) return null;
      // Validate target is in approachable list
      if (!state.approachablePlayers.some(p => p.id === targetPlayerId)) return null;
      const validIntents = ['friendly', 'cautious', 'hostile'];
      const safeIntent = validIntents.includes(approachIntent) ? approachIntent : null;
      return { type: 'approach', details: { target_player_id: targetPlayerId, intent: safeIntent } };
    }
    case 'hire_lawyer': {
      const tier = parseInt(parsed.tier, 10) || 2;
      return { type: 'hire_lawyer', details: { tier: Math.min(4, Math.max(1, tier)) } };
    }
    case 'hire_crew': {
      const validRoles = ['runner', 'lookout', 'enforcer', 'cook', 'driver', 'dealer'];
      const role = validRoles.includes(parsed.role) ? parsed.role : 'runner';
      return { type: 'hire_crew', details: { role } };
    }
    case 'buy_venue': {
      const validTypes = ['bar', 'rave_venue', 'nightclub', 'strip_joint', 'escort_agency'];
      const venueType = validTypes.includes(parsed.venue_type) ? parsed.venue_type : 'bar';
      return { type: 'buy_venue', details: { venue_type: venueType } };
    }
    case 'ship_drugs': {
      const drugType = parsed.drug_type;
      const qty = parseInt(parsed.quantity, 10);
      const toCity = parsed.to_city?.toLowerCase().replace(/\s+/g, '_');
      const method = ['usps', 'fedex', 'courier'].includes(parsed.method) ? parsed.method : 'usps';
      if (!drugType || !qty || qty <= 0 || !toCity) return null;
      if (!CITIES.includes(toCity as any)) return null;
      if (toCity === player.city) return null;
      return { type: 'ship_drugs', details: { drug_type: drugType, quantity: qty, to_city: toCity, method } };
    }
    case 'order_hit': {
      const hitTier = ['standard', 'professional', 'elite'].includes(parsed.tier) ? parsed.tier : 'standard';
      return { type: 'order_hit', details: { tier: hitTier } };
    }
    case 'delegate': {
      const validTasks = ['sell', 'deliver', 'lookout', 'protect'];
      const task = validTasks.includes(parsed.task) ? parsed.task : 'sell';
      return { type: 'delegate', details: { task } };
    }
    case 'cancel_delegation': {
      return { type: 'cancel_delegation', details: { crew_id: parsed.crew_id } };
    }
    case 'buy_asset': {
      return { type: 'buy_asset', details: { asset_name: parsed.asset_name, pay_with: 'dirty' } };
    }
    case 'sell_asset': {
      return { type: 'sell_asset', details: { asset_id: parsed.asset_id } };
    }
    case 'upgrade_lifestyle': {
      return { type: 'upgrade_lifestyle', details: { tier: parsed.tier ?? 2 } };
    }
    case 'produce': {
      const drugType = parsed.drug_type;
      const qty = parseInt(parsed.quantity, 10);
      if (!drugType || !qty || qty <= 0) return null;
      return { type: 'produce', details: { drug_type: drugType, quantity: qty } };
    }
    case 'scout_talent': {
      return { type: 'scout_talent', details: {} };
    }
    case 'transfer_cash': {
      const amount = parseInt(parsed.amount, 10);
      if (!amount || amount <= 0) return null;
      return { type: 'transfer_cash', details: { amount, target_player_id: parsed.target_player_id, city: player.city } };
    }
    case 'transfer_inventory': {
      const qty = parseInt(parsed.quantity, 10);
      if (!qty || qty <= 0) return null;
      return { type: 'transfer_inventory', details: { drug_type: parsed.drug_type, quantity: qty, target_player_id: parsed.target_player_id } };
    }
    case 'girlfriend_pursue': {
      return { type: 'girlfriend_pursue', details: { agent_id: parsed.agent_id } };
    }
    case 'girlfriend_breakup': {
      return { type: 'girlfriend_breakup', details: { agent_id: parsed.agent_id } };
    }
    case 'snitch': {
      return { type: 'snitch', details: { target_player_id: parsed.target_player_id } };
    }
    case 'prison_buy_protection': {
      return { type: 'prison_buy_protection', details: {} };
    }
    case 'prison_buy_commissary': {
      return { type: 'prison_buy_commissary', details: { amount: parseInt(parsed.amount, 10) || 100 } };
    }
    case 'prison_make_connection': {
      return { type: 'prison_make_connection', details: {} };
    }
    case 'idle': {
      return { type: 'idle', details: { reason: parsed.reason ?? 'llm_idle' } };
    }
    default:
      return null;
  }
}

// ── Public API ───────────────────────────────────────────

export interface LLMDecisionResult {
  action: PlayerAction;
  fromLLM: boolean;
  latencyMs: number;
  tokensGenerated: number;
  error?: string;
}

/**
 * Get an LLM-powered decision for a player.
 * Uses the active prompt strategy (chained or single-shot).
 * Falls back to rule-based if LLM fails.
 */
export async function makeLLMDecision(
  playerId: string,
  persona: PlayerPersona,
  tickNumber: number,
  prefetchedState?: PlayerGameState | null,
  lastFailure?: { action: string; error: string; details?: any } | null,
): Promise<LLMDecisionResult> {
  const state = prefetchedState !== undefined ? prefetchedState : await gatherPlayerState(playerId);
  if (!state) {
    return {
      action: { type: 'idle', details: { reason: 'player_not_found', _markDead: true } },
      fromLLM: false,
      latencyMs: 0,
      tokensGenerated: 0,
      error: `player_not_found: ${playerId}`,
    };
  }

  // Attach last failure to state so buildPrompt can include it
  if (lastFailure) {
    (state as any)._lastFailure = lastFailure;
  }

  try {
    const strategy = await getActiveStrategy();
    const totalCash = state.player.cash_dirty + state.player.cash_clean;
    const invCount = state.inventory.reduce((s: number, i: any) => s + i.quantity, 0);

    // Log decision input
    console.log(`[llm] DECIDE player=${persona.name} strategy=${strategy.name} cash=$${Math.round(totalCash)} heat=${+(state.currentCityHeat ?? state.player.heat).toFixed(1)} city=${state.player.city} inv=${invCount} status=${state.player.status}`);

    // Run the chain
    const chainResult: ChainResult = await runChain(strategy, state, persona, vllmCaller);

    if (chainResult.action) {
      // Log result
      const paramsSummary = chainResult.action.details ? JSON.stringify(chainResult.action.details) : '{}';
      console.log(`[llm] RESULT player=${persona.name} action=${chainResult.action.type} params=${paramsSummary.slice(0, 120)} latency=${chainResult.totalLatencyMs}ms fromLLM=${chainResult.fromLLM} tokens=${chainResult.totalTokens} steps=${chainResult.stepsCompleted}`);
      return {
        action: chainResult.action,
        fromLLM: chainResult.fromLLM,
        latencyMs: chainResult.totalLatencyMs,
        tokensGenerated: chainResult.totalTokens,
      };
    }

    // Chain failed — fallback to rule-based AI
    console.log(`[llm] FALLBACK player=${persona.name} reason="${chainResult.error ?? 'no action'}" latency=${chainResult.totalLatencyMs}ms steps=${chainResult.stepsCompleted}`);
    const fallbackAction = makePlayerDecision({
      player: state.player,
      inventory: state.inventory,
      connections: state.connections,
      spots: state.spots,
      tickNumber,
      strategy: (persona.strategy as any) ?? 'cautious',
      crew: state.crew,
      hasCrew: state.crew.length > 0,
      robberyCount: state.recentRobberies.count,
    });
    console.log(`[llm] FALLBACK_ACTION player=${persona.name} action=${fallbackAction.type}`);
    return {
      action: fallbackAction,
      fromLLM: false,
      latencyMs: chainResult.totalLatencyMs,
      tokensGenerated: chainResult.totalTokens,
      error: chainResult.error ?? 'Chain produced no action',
    };
  } catch (err: any) {
    console.error(`[llm] CRASH player=${persona.name}: ${err.message}`);
    return {
      action: { type: 'idle', details: { reason: 'decision_crash', error: err.message } },
      fromLLM: false,
      latencyMs: 0,
      tokensGenerated: 0,
      error: `decision_crash: ${err.message}`,
    };
  }
}

/**
 * Legacy single-shot LLM decision (kept for single-shot strategy wrapper).
 * Uses buildPrompt + callVLLM + parseActionResponse directly.
 */
export async function makeLLMDecisionLegacy(
  playerId: string,
  persona: PlayerPersona,
  tickNumber: number,
  prefetchedState?: PlayerGameState | null,
): Promise<LLMDecisionResult> {
  const state = prefetchedState !== undefined ? prefetchedState : await gatherPlayerState(playerId);
  if (!state) {
    return {
      action: { type: 'idle', details: { reason: 'player_not_found', _markDead: true } },
      fromLLM: false,
      latencyMs: 0,
      tokensGenerated: 0,
      error: `player_not_found: ${playerId}`,
    };
  }

  if (state.activeTravel) {
    console.log(`[llm] SHORTCIRCUIT player=${persona.name} reason=traveling(${state.activeTravel.from_city ?? '?'}→${state.activeTravel.to_city ?? '?'}, ${state.activeTravel.ticks_remaining ?? '?'} ticks left)`);
    return {
      action: { type: 'idle', details: { reason: 'traveling' } },
      fromLLM: false,
      latencyMs: 0,
      tokensGenerated: 0,
    };
  }

  const requestBody = await buildPrompt(persona, state);
  const result = await callVLLM(requestBody);

  if (result.error) {
    console.log(`[llm] LLM_ERROR player=${persona.name} error="${result.error}" latency=${result.latencyMs}ms`);
    const fallbackAction = makePlayerDecision({
      player: state.player,
      inventory: state.inventory,
      connections: state.connections,
      spots: state.spots,
      tickNumber,
      strategy: (persona.strategy as any) ?? 'cautious',
    });
    return {
      action: fallbackAction,
      fromLLM: false,
      latencyMs: result.latencyMs,
      tokensGenerated: 0,
      error: result.error,
    };
  }

  let action = parseActionResponse(result.raw, state, persona);

  if (!action) {
    // Numbered system failed (out of range or no number) — fall back to rule-based
    console.log(`[llm] PARSE_FAIL player=${persona.name} raw="${result.raw.slice(0, 80)}" → rule-based fallback`);
    const fallbackAction = makePlayerDecision({
      player: state.player,
      inventory: state.inventory,
      connections: state.connections,
      spots: state.spots,
      tickNumber,
      strategy: (persona.strategy as any) ?? 'cautious',
    });
    return {
      action: fallbackAction,
      fromLLM: false,
      latencyMs: result.latencyMs,
      tokensGenerated: result.tokensGenerated,
      error: `No valid number in response: ${result.raw.slice(0, 50)}`,
    };
  }

  console.log(`[llm] RESULT player=${persona.name} action=${action.type} params=${JSON.stringify(action.details ?? {}).slice(0, 120)} latency=${result.latencyMs}ms fromLLM=true tokens=${result.tokensGenerated}`);
  return {
    action,
    fromLLM: true,
    latencyMs: result.latencyMs,
    tokensGenerated: result.tokensGenerated,
  };
}

/** Max concurrent LLM decision chains. Prevents overloading OpenRouter/vLLM. */
const LLM_CONCURRENCY = parseInt(process.env.LLM_CONCURRENCY ?? '25', 10);

/**
 * Run async tasks with bounded concurrency.
 * Returns results in the same order as the input array.
 */
async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  concurrency: number,
): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < tasks.length) {
      const i = nextIndex++;
      try {
        results[i] = await tasks[i]();
      } catch (err: any) {
        console.error(`[runWithConcurrency] Task ${i} threw: ${err.message}`);
        // Return a safe fallback — caller expects T (LLMDecisionResult)
        results[i] = {
          action: { type: 'idle', details: { reason: 'worker_crash', error: err.message } },
          fromLLM: false,
          latencyMs: 0,
          tokensGenerated: 0,
          error: `worker_crash: ${err.message}`,
        } as any;
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/**
 * Batch multiple LLM decisions with pre-fetched state and bounded concurrency.
 *
 * With chained strategies (3 steps), each player's chain is sequential but players
 * run concurrently up to LLM_CONCURRENCY (default 12). This prevents overwhelming
 * OpenRouter/vLLM with 100+ simultaneous requests.
 *
 * DB load: pre-fetched in ~13 queries. No per-step DB calls.
 */
export async function batchLLMDecisions(
  requests: Array<{ playerId: string; persona: PlayerPersona; tickNumber: number; lastFailure?: { action: string; error: string; details?: any } | null }>,
): Promise<LLMDecisionResult[]> {
  // Pre-fetch all player states in bulk (~13 queries for ALL players)
  const stateMap = await batchGatherAllPlayerStates(requests.map(r => r.playerId));

  // Run player chains with bounded concurrency
  const tasks = requests.map(r => () =>
    makeLLMDecision(r.playerId, r.persona, r.tickNumber, stateMap.get(r.playerId), r.lastFailure),
  );
  return runWithConcurrency(tasks, LLM_CONCURRENCY);
}

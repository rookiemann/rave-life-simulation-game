/**
 * Player-to-Player Social System — encounter detection, memory recording,
 * trust evolution, betrayal mechanics, and LLM prompt formatting.
 *
 * All player combinations: AI↔AI, AI↔Human, Human↔Human.
 */

import { randomUUID } from 'crypto';
import * as Q from '../db/queries.js';
import { PLAYER_SOCIAL, PERSONA_SOCIAL_TRAITS, APPROACH } from '../config/social.js';
import type { Player, PlayerRelationshipStatus, PlayerMemoryEventType } from '../db/models.js';
import type { PersonaTraits } from '../brain/types.js';
import { getVirtualDate } from './sim-clock.js';
import { arePlayersProximate } from '../engine/co-location.js';

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function gameHoursToMs(hours: number): number {
  // 1 game tick = 30 seconds real, 1 tick = 30 game minutes
  // So 1 game hour = 2 ticks = 60s real
  // But the sim clock patches Date.now(), so we work in virtual ms
  return hours * 60 * 60 * 1000;
}

/** Get social traits for a player, falling back to defaults */
export async function getSocialTraits(player: Player): Promise<{ loyalty: number; sociability: number; paranoia: number; hotHeadedness: number }> {
  // Check hardcoded persona traits first
  const name = player.street_name ?? player.username;
  if (PERSONA_SOCIAL_TRAITS[name]) {
    // Get hotHeadedness from ai_state persona traits
    let hotHeadedness = 50;
    try {
      const aiState = await Q.getPlayerAiState(player.id);
      hotHeadedness = aiState?.persona?.traits?.hotHeadedness ?? 50;
    } catch { /* default */ }
    return { ...PERSONA_SOCIAL_TRAITS[name], hotHeadedness };
  }

  // Try loading from ai_state (AI dealers with rolled traits)
  try {
    const aiState = await Q.getPlayerAiState(player.id);
    if (aiState?.persona?.traits) {
      const t = aiState.persona.traits;
      return {
        loyalty: t.loyalty ?? 50,
        sociability: t.sociability ?? 50,
        paranoia: t.paranoia ?? 50,
        hotHeadedness: t.hotHeadedness ?? 50,
      };
    }
  } catch { /* default */ }

  // Human players or missing data → balanced defaults
  return { loyalty: 50, sociability: 50, paranoia: 50, hotHeadedness: 50 };
}

/** Derive relationship status from trust score and encounter count */
export function deriveStatus(trust: number, encounters: number): PlayerRelationshipStatus {
  const t = PLAYER_SOCIAL.status_thresholds;
  if (trust <= t.enemy_max_trust) return 'enemy';
  if (trust < t.rival_max_trust && trust >= t.rival_min_trust) return 'rival';
  if (trust >= t.partner_min_trust && encounters >= t.partner_min_encounters) return 'partner';
  if (trust >= t.associate_min_trust && encounters >= t.associate_min_encounters) return 'associate';
  if (encounters >= t.acquaintance_min_encounters && trust >= t.acquaintance_min_trust) return 'acquaintance';
  return 'stranger';
}

/** Apply trait modifiers to trust delta */
function applyTraitModifiers(
  baseDelta: number,
  traits: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
): number {
  if (baseDelta > 0) {
    // Positive: paranoia slows growth, sociability accelerates
    return baseDelta * (1 - traits.paranoia / 200) * (0.5 + traits.sociability / 100);
  }
  // Negative: paranoia and hotHeadedness amplify losses
  return baseDelta * (1 + traits.paranoia / 200) * (1 + traits.hotHeadedness / 200);
}

/** Get display name for a player */
function displayName(p: Player): string {
  return p.street_name ?? p.username;
}

// ════════════════════════════════════════════════════════════
// MEMORY RECORDING
// ════════════════════════════════════════════════════════════

/** Record a memory from subject's perspective and update the relationship */
export async function recordPlayerMemory(
  subjectId: string,
  targetId: string,
  eventType: PlayerMemoryEventType,
  content: string,
  baseTrustDelta: number,
  importance: number,
  isTraumatic: boolean,
  city: string | null,
  subjectTraits: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
): Promise<void> {
  let modifiedDelta = applyTraitModifiers(baseTrustDelta, subjectTraits);

  // Diminishing returns on negative trust when >50% of relationships are enemy
  if (modifiedDelta < 0) {
    const saturation = await getEnemySaturation(subjectId);
    if (saturation > 0.5) {
      // Halve negative impact when oversaturated with enemies
      modifiedDelta *= 0.5;
    }
  }

  // Aggregate low-value repeating event types instead of creating new rows
  const AGGREGATED_TYPES: Set<PlayerMemoryEventType> = new Set([
    'co_located', 'good_business', 'shared_turf', 'territory_steal',
  ]);

  const memoryFields = {
    subject_id: subjectId,
    target_id: targetId,
    event_type: eventType,
    content,
    trust_delta: Math.round(modifiedDelta * 100) / 100,
    importance,
    is_traumatic: isTraumatic,
    city,
  };

  if (AGGREGATED_TYPES.has(eventType)) {
    await Q.upsertAggregatedMemory(memoryFields);
  } else {
    await Q.createPlayerMemory(memoryFields);
  }

  // Update relationship
  const existing = await Q.getRelationship(subjectId, targetId);
  const currentTrust = existing?.trust_score ?? 0;
  const currentEncounters = (existing?.total_encounters ?? 0) + 1;
  const newTrust = Math.max(-100, Math.min(100, currentTrust + modifiedDelta));
  const newStatus = deriveStatus(newTrust, currentEncounters);

  await Q.upsertRelationship(subjectId, targetId, modifiedDelta, getVirtualDate(), newStatus);
}

// ════════════════════════════════════════════════════════════
// ENCOUNTER DETECTION — City Co-Location (slow tick)
// ════════════════════════════════════════════════════════════

/**
 * Detect players in the same city and create encounter events.
 * Called from lifecycle-tick between cop case building and arrest triggers.
 */
export async function detectCityEncounters(): Promise<number> {
  const playersByCity = await Q.getAlivePlayersByCity();
  const now = getVirtualDate();
  const cooldownMs = gameHoursToMs(PLAYER_SOCIAL.encounter_cooldown_hours);
  let encountersCreated = 0;

  for (const city of Object.keys(playersByCity)) {
    const players = playersByCity[city];
    if (players.length < 2) continue;

    // Check each pair
    for (let i = 0; i < players.length; i++) {
      for (let j = i + 1; j < players.length; j++) {
        const pA = players[i];
        const pB = players[j];
        // Boss-companion pairs are inseparable allies — skip competition mechanics
        if (pA.boss_player_id === pB.id || pB.boss_player_id === pA.id) continue;

        // Check cooldown
        const rel = await Q.getRelationship(pA.id, pB.id);
        if (rel?.last_encounter_at) {
          const elapsed = now.getTime() - new Date(rel.last_encounter_at).getTime();
          if (elapsed < cooldownMs) continue;
        }

        const traitsA = await getSocialTraits(pA);
        const traitsB = await getSocialTraits(pB);

        if (!rel) {
          // First meeting
          await processFirstMeeting(pA, pB, city, traitsA, traitsB);
        } else {
          // Co-location encounter
          await processCoLocation(pA, pB, city, rel, traitsA, traitsB);
        }

        // Check for betrayal
        if (rel && rel.status !== 'rival' && rel.status !== 'enemy') {
          await checkBetrayalChance(pA, pB, city, traitsA, traitsB);
        }

        encountersCreated++;
      }
    }
  }

  return encountersCreated;
}

// ════════════════════════════════════════════════════════════
// ENCOUNTER DETECTION — Spot Overlap (at sell time)
// ════════════════════════════════════════════════════════════

/**
 * After a player sells, check if others sold at the same city recently.
 * Called from action-executor-realistic after sell event dispatch.
 */
export async function detectSpotOverlap(sellerId: string, city: string): Promise<void> {
  const recentSellers = await Q.getRecentSellersAtCity(
    city, PLAYER_SOCIAL.spot_overlap_hours, sellerId,
  );

  if (recentSellers.length === 0) return;

  const seller = await Q.getPlayer(sellerId);
  if (!seller) return;
  const sellerTraits = await getSocialTraits(seller);

  for (const { player_id: otherId } of recentSellers) {
    const other = await Q.getPlayer(otherId);
    if (!other || !other.is_alive) continue;
    // Boss-companion pairs don't compete on turf
    if (seller.boss_player_id === otherId || other?.boss_player_id === seller.id) continue;

    // Dedup shared_turf: skip if last encounter within cooldown
    const rel = await Q.getRelationship(sellerId, otherId);
    if (rel?.last_encounter_at) {
      const cooldownMs = gameHoursToMs(PLAYER_SOCIAL.encounter_cooldown_hours);
      const elapsed = getVirtualDate().getTime() - new Date(rel.last_encounter_at).getTime();
      if (elapsed < cooldownMs) continue;
    }

    const otherTraits = await getSocialTraits(other);
    await processSharedTurf(seller, other, city, sellerTraits, otherTraits);
  }
}

// ════════════════════════════════════════════════════════════
// EVENT PROCESSORS
// ════════════════════════════════════════════════════════════

async function processFirstMeeting(
  pA: Player, pB: Player, city: string,
  traitsA: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
  traitsB: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
): Promise<void> {
  const ev = PLAYER_SOCIAL.events.first_meeting;

  await recordPlayerMemory(
    pA.id, pB.id, 'first_meeting',
    `First spotted ${displayName(pB)} dealing in ${city}.`,
    ev.delta, ev.importance, ev.traumatic, city, traitsA,
  );
  await recordPlayerMemory(
    pB.id, pA.id, 'first_meeting',
    `First spotted ${displayName(pA)} dealing in ${city}.`,
    ev.delta, ev.importance, ev.traumatic, city, traitsB,
  );
}

async function processCoLocation(
  pA: Player, pB: Player, city: string,
  rel: { trust_score: number; total_encounters: number },
  traitsA: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
  traitsB: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
): Promise<void> {
  // Multiple encounters without conflict → good_business
  if (rel.total_encounters >= 3 && rel.trust_score > 0) {
    const ev = PLAYER_SOCIAL.events.good_business;
    await recordPlayerMemory(
      pA.id, pB.id, 'good_business',
      `Continued doing business alongside ${displayName(pB)} in ${city} without issues.`,
      ev.delta, ev.importance, ev.traumatic, city, traitsA,
    );
    await recordPlayerMemory(
      pB.id, pA.id, 'good_business',
      `Continued doing business alongside ${displayName(pA)} in ${city} without issues.`,
      ev.delta, ev.importance, ev.traumatic, city, traitsB,
    );
  } else {
    const ev = PLAYER_SOCIAL.events.co_located;
    await recordPlayerMemory(
      pA.id, pB.id, 'co_located',
      `Saw ${displayName(pB)} around ${city} again.`,
      ev.delta, ev.importance, ev.traumatic, city, traitsA,
    );
    await recordPlayerMemory(
      pB.id, pA.id, 'co_located',
      `Saw ${displayName(pA)} around ${city} again.`,
      ev.delta, ev.importance, ev.traumatic, city, traitsB,
    );
  }
}

async function processSharedTurf(
  seller: Player, other: Player, city: string,
  sellerTraits: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
  otherTraits: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
): Promise<void> {
  const ev = PLAYER_SOCIAL.events.shared_turf;
  // From the other player's perspective: someone is selling on their turf
  await recordPlayerMemory(
    other.id, seller.id, 'shared_turf',
    `${displayName(seller)} is selling in ${city} — same turf.`,
    ev.delta, ev.importance, ev.traumatic, city, otherTraits,
  );
}

// ════════════════════════════════════════════════════════════
// BETRAYAL MECHANICS
// ════════════════════════════════════════════════════════════

async function checkBetrayalChance(
  pA: Player, pB: Player, city: string,
  traitsA: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
  traitsB: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
): Promise<void> {
  // Single-direction betrayal per encounter — random initiator, not both
  if (Math.random() < 0.5) {
    await attemptBetrayal(pA, pB, city, traitsA);
  } else {
    await attemptBetrayal(pB, pA, city, traitsB);
  }
}

async function attemptBetrayal(
  betrayer: Player, target: Player, city: string,
  betrayerTraits: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
): Promise<void> {
  // Boss-companion bond is unbreakable — never betray each other
  if (betrayer.boss_player_id === target.id || target.boss_player_id === betrayer.id) return;
  const cfg = PLAYER_SOCIAL.betrayal;

  // Base chance from loyalty
  let chance = (100 - betrayerTraits.loyalty) / cfg.base_divisor;

  // Situational modifiers
  const betrayerCash = betrayer.cash_dirty + betrayer.cash_clean;
  const targetCash = target.cash_dirty + target.cash_clean;

  if (betrayerCash < cfg.desperate_cash_threshold) chance += cfg.desperate_bonus;
  if (betrayer.heat > cfg.high_heat_threshold) chance += cfg.high_heat_bonus;
  if (targetCash > betrayerCash * cfg.jealousy_ratio) chance += cfg.jealousy_bonus;
  if (betrayerTraits.hotHeadedness > cfg.hot_headed_threshold) chance += cfg.hot_headed_bonus;

  if (Math.random() >= chance) return;

  // Betrayal fires — pick type based on situation
  if (betrayer.heat > 50) {
    // Snitch to cops — reduce own heat, increase target's
    await executeSnitchBetrayal(betrayer, target, city, betrayerTraits);
  } else if (Math.random() < 0.6) {
    // Price undercut
    await executePriceUndercut(betrayer, target, city, betrayerTraits);
  } else {
    // Territory steal
    await executeTerritorySteal(betrayer, target, city, betrayerTraits);
  }
}

async function executeSnitchBetrayal(
  betrayer: Player, target: Player, city: string,
  betrayerTraits: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
): Promise<void> {
  const cfg = PLAYER_SOCIAL.betrayal;
  const ev = PLAYER_SOCIAL.events.snitch_on_player;

  // Heat effects
  await Q.adjustHeat(betrayer.id, -cfg.snitch_heat_reduction);
  await Q.adjustHeat(target.id, cfg.snitch_heat_gain);

  // Memory for target (they eventually find out)
  const targetTraits = await getSocialTraits(target);
  await recordPlayerMemory(
    target.id, betrayer.id, 'snitch_on_player',
    `${displayName(betrayer)} snitched to the cops about you in ${city}.`,
    ev.delta, ev.importance, ev.traumatic, city, targetTraits,
  );

  // Memory for betrayer
  await recordPlayerMemory(
    betrayer.id, target.id, 'snitch_on_player',
    `Snitched on ${displayName(target)} to the cops in ${city}.`,
    -5, 7, false, city, betrayerTraits, // betrayer's own memory is milder
  );

  // Generate street intel for human target
  if (!target.is_ai_dealer) {
    await generateBetrayalIntel(target, betrayer, city, 'snitch');
  }
}

async function executePriceUndercut(
  betrayer: Player, target: Player, city: string,
  betrayerTraits: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
): Promise<void> {
  const ev = PLAYER_SOCIAL.events.price_undercut;
  const targetTraits = await getSocialTraits(target);

  await recordPlayerMemory(
    target.id, betrayer.id, 'price_undercut',
    `${displayName(betrayer)} undercut your prices in ${city}.`,
    ev.delta, ev.importance, ev.traumatic, city, targetTraits,
  );
  await recordPlayerMemory(
    betrayer.id, target.id, 'price_undercut',
    `Undercut ${displayName(target)}'s prices in ${city}.`,
    -2, 3, false, city, betrayerTraits,
  );
}

async function executeTerritorySteal(
  betrayer: Player, target: Player, city: string,
  betrayerTraits: { loyalty: number; sociability: number; paranoia: number; hotHeadedness: number },
): Promise<void> {
  const cfg = PLAYER_SOCIAL.betrayal;
  const targetTraits = await getSocialTraits(target);

  await recordPlayerMemory(
    target.id, betrayer.id, 'territory_steal',
    `${displayName(betrayer)} moved in on your territory in ${city}.`,
    cfg.territory_steal_trust_delta, 5, false, city, targetTraits,
  );
  await recordPlayerMemory(
    betrayer.id, target.id, 'territory_steal',
    `Took over ${displayName(target)}'s territory in ${city}.`,
    -2, 4, false, city, betrayerTraits,
  );
}

// ════════════════════════════════════════════════════════════
// TRUST DECAY (slow tick)
// ════════════════════════════════════════════════════════════

/**
 * Gradually decay trust scores — positive fades slowly, negative fades faster.
 * Traumatic memory trust damage is permanent (handled by never decaying past
 * the accumulated traumatic delta).
 *
 * Diminishing negative returns: when >50% of relationships are enemy status,
 * new negative trust events have reduced effect (capped externally via
 * enemy saturation check in recordPlayerMemory).
 */
export async function decayPlayerTrust(): Promise<void> {
  const relationships = await Q.getAllRelationships();
  for (const rel of relationships) {
    if (rel.trust_score === 0) continue;

    // Get paranoia from one side (player_a) for decay modification
    let paranoia = 50;
    try {
      const pA = await Q.getPlayer(rel.player_a_id);
      if (pA) {
        const traits = await getSocialTraits(pA);
        paranoia = traits.paranoia;
      }
    } catch { /* default */ }

    let newTrust = rel.trust_score;
    if (newTrust > 0) {
      newTrust = Math.max(0, newTrust - PLAYER_SOCIAL.positive_trust_decay);
    } else {
      // Negative decay is faster now; paranoid dealers halve the decay rate
      const negDecay = PLAYER_SOCIAL.negative_trust_decay * (paranoia > 65 ? 0.5 : 1.0);
      newTrust = Math.min(0, newTrust + negDecay);
    }

    if (newTrust !== rel.trust_score) {
      const encounters = rel.total_encounters;
      const status = deriveStatus(newTrust, encounters);
      await Q.updateRelationshipTrust(rel.id, Math.round(newTrust * 100) / 100, status);
    }
  }
}

/**
 * Check if a player has too many enemies (>50%).
 * Used to apply diminishing returns on new negative trust events.
 */
export async function getEnemySaturation(playerId: string): Promise<number> {
  const rels = await Q.getPlayerRelationships(playerId);
  if (rels.length === 0) return 0;
  const enemyCount = rels.filter(r => r.status === 'enemy').length;
  return enemyCount / rels.length;
}

// ════════════════════════════════════════════════════════════
// LLM PROMPT FORMATTING
// ════════════════════════════════════════════════════════════

/**
 * Format relationships into a compact "DEALERS YOU KNOW" section for LLM prompts.
 * Returns empty string if no known relationships.
 */
export async function formatRelationshipsForPrompt(playerId: string): Promise<string> {
  const relationships = await Q.getPlayerRelationships(playerId);
  if (relationships.length === 0) return '';

  const lines: string[] = ['DEALERS YOU KNOW:'];
  let count = 0;

  for (const rel of relationships) {
    if (count >= PLAYER_SOCIAL.prompt_max_relationships) break;

    const otherId = rel.player_a_id === playerId ? rel.player_b_id : rel.player_a_id;
    const other = await Q.getPlayer(otherId);
    if (!other || !other.is_alive) continue;

    const name = displayName(other);
    const trust = rel.trust_score;
    const trustStr = trust >= 0 ? `+${trust.toFixed(0)}` : trust.toFixed(0);

    // Get most recent memory for context
    const memories = await Q.getPlayerMemories(playerId, otherId, 1);
    const lastMemory = memories[0]?.content ?? '';
    const shortMemory = lastMemory.length > 60 ? lastMemory.slice(0, 57) + '...' : lastMemory;

    // Time since last encounter
    let timeAgo = '';
    if (rel.last_encounter_at) {
      const elapsed = getVirtualDate().getTime() - new Date(rel.last_encounter_at).getTime();
      const hours = elapsed / (60 * 60 * 1000);
      if (hours < 24) timeAgo = `${Math.round(hours)}h ago`;
      else timeAgo = `${Math.round(hours / 24)}d ago`;
    }

    const parts = [`  ${name} [${rel.status}, ${trustStr}]`];
    if (shortMemory) parts.push(`— ${shortMemory}`);
    if (timeAgo) parts.push(`Last: ${timeAgo}.`);

    lines.push(parts.join(' '));
    count++;
  }

  return count > 0 ? lines.join('\n') : '';
}

/**
 * Generate relationship-based strategic recommendations.
 */
export async function getRelationshipRecommendations(playerId: string, playerCity: string | null): Promise<string[]> {
  if (!playerCity) return [];

  const relationships = await Q.getPlayerRelationships(playerId);
  const recs: string[] = [];

  for (const rel of relationships) {
    const otherId = rel.player_a_id === playerId ? rel.player_b_id : rel.player_a_id;
    const other = await Q.getPlayer(otherId);
    if (!other || !other.is_alive) continue;

    if (other.city === playerCity) {
      if (rel.status === 'partner') {
        recs.push(`Your partner ${displayName(other)} is also in ${playerCity} — coordinate.`);
      } else if (rel.status === 'enemy') {
        recs.push(`WARNING: ${displayName(other)} (enemy) is in ${playerCity}. Stay alert.`);
      } else if (rel.status === 'rival') {
        recs.push(`Consider traveling to avoid ${displayName(other)}'s price war.`);
      }
    }
  }

  return recs;
}

// ════════════════════════════════════════════════════════════
// HUMAN PLAYER SURFACING — Street Intel
// ════════════════════════════════════════════════════════════

async function generateBetrayalIntel(target: Player, betrayer: Player, city: string, type: 'snitch'): Promise<void> {
  try {
    const now = getVirtualDate();
    const expires = new Date(now.getTime() + 48 * 60 * 60 * 1000); // 48 game hours

    await Q.createIntel({
      player_id: target.id,
      intel_category: 'people_movement',
      intel_type: 'alliance_shift',
      city,
      title: "You've been burned",
      detail: "Someone tipped off the cops about you. Heat's rising.",
      data: JSON.stringify({ betrayer_id: betrayer.id }),
      source_ring: 'street',
      accuracy: 85,
      modifier_value: null,
      expires_at: expires,
    });
  } catch { /* intel table may not exist */ }
}

/**
 * Generate street intel when trust crosses key thresholds.
 * Called during encounter processing for human players.
 */
export async function generateRelationshipIntel(
  humanPlayerId: string, aiPlayer: Player, trust: number, status: PlayerRelationshipStatus, city: string,
): Promise<void> {
  try {
    const now = getVirtualDate();
    const expires = new Date(now.getTime() + 72 * 60 * 60 * 1000);
    const name = displayName(aiPlayer);

    let title = '';
    let detail = '';

    if (status === 'associate' && trust >= PLAYER_SOCIAL.intel_associate_trust) {
      title = 'Building a rep';
      detail = `${name} seems to respect your operation.`;
    } else if (status === 'rival' && trust <= PLAYER_SOCIAL.intel_rival_trust) {
      title = 'Bad blood brewing';
      detail = `Word is ${name} has a problem with you.`;
    } else if (status === 'enemy' && trust <= PLAYER_SOCIAL.intel_enemy_trust) {
      title = 'Watch your back';
      detail = `${name} is out for you. Stay sharp.`;
    } else if (status === 'partner' && trust >= PLAYER_SOCIAL.intel_partner_trust) {
      title = 'Solid connect';
      detail = `${name} considers you reliable. Good business ahead.`;
    } else {
      return; // No intel for this threshold
    }

    await Q.createIntel({
      player_id: humanPlayerId,
      intel_category: 'people_movement',
      intel_type: 'alliance_shift',
      city,
      title,
      detail,
      data: JSON.stringify({ related_player_id: aiPlayer.id }),
      source_ring: 'street',
      accuracy: 80,
      modifier_value: null,
      expires_at: expires,
    });
  } catch { /* ignore */ }
}

// ════════════════════════════════════════════════════════════
// HUMAN PLAYER SURFACING — Phone Messages from AI Dealers
// ════════════════════════════════════════════════════════════

/**
 * AI dealers with strong feelings send phone messages to human players.
 * Called during the daily planning tick.
 */
export async function generateSocialPhoneMessages(): Promise<number> {
  const relationships = await Q.getAllRelationships();
  let messagesSent = 0;

  for (const rel of relationships) {
    if (Math.abs(rel.trust_score) < PLAYER_SOCIAL.phone_message_trust_threshold) continue;

    const pA = await Q.getPlayer(rel.player_a_id);
    const pB = await Q.getPlayer(rel.player_b_id);
    if (!pA || !pB || !pA.is_alive || !pB.is_alive) continue;

    // AI → Human
    if (pA.is_ai_dealer && !pB.is_ai_dealer) {
      await trySendSocialMessage(pA, pB, rel.trust_score);
      messagesSent++;
    }
    if (pB.is_ai_dealer && !pA.is_ai_dealer) {
      await trySendSocialMessage(pB, pA, rel.trust_score);
      messagesSent++;
    }

    // AI → AI (both are AI dealers)
    if (pA.is_ai_dealer && pB.is_ai_dealer) {
      if (await trySendAiToAiMessage(pA, pB, rel.trust_score, rel.status)) messagesSent++;
      if (await trySendAiToAiMessage(pB, pA, rel.trust_score, rel.status)) messagesSent++;
    }
  }

  return messagesSent;
}

async function trySendSocialMessage(aiDealer: Player, humanPlayer: Player, trust: number): Promise<void> {
  const name = displayName(aiDealer);
  let content = '';

  if (trust >= 50) {
    content = `You're solid, ${displayName(humanPlayer)}. If you need anything, I got you.`;
  } else if (trust >= 30 && aiDealer.city === humanPlayer.city) {
    content = `Yo, I see you around ${aiDealer.city}. We should look out for each other.`;
  } else if (trust <= -30 && trust > -50) {
    content = `Stay out of my turf.`;
  } else if (trust <= -50) {
    content = `You think I don't know what you did? I won't forget.`;
  } else {
    return;
  }

  try {
    await Q.sendMessage(aiDealer.id, 'player', humanPlayer.id, 'player', content);
  } catch { /* ignore */ }
}

async function trySendAiToAiMessage(
  sender: Player, target: Player, trust: number, status: string,
): Promise<boolean> {
  const senderName = displayName(sender);
  const targetName = displayName(target);
  let content = '';

  if (status === 'partner' || trust >= 30) {
    // Partners / associates — cooperative messages
    if (sender.city === target.city) {
      const templates = [
        `All clear here in ${sender.city}.`,
        `Watch your back in ${sender.city}, ${targetName}.`,
        `Business is moving in ${sender.city}. Stay sharp.`,
      ];
      content = templates[Math.floor(Math.random() * templates.length)];
    } else {
      const templates = [
        `Heading to ${target.city ?? 'your way'} soon.`,
        `Market's good in ${sender.city}. You should come through.`,
        `How's the scene in ${target.city ?? 'your end'}?`,
      ];
      content = templates[Math.floor(Math.random() * templates.length)];
    }
  } else if ((status === 'rival' || status === 'enemy') && trust < -20) {
    // Rivals — hostile messages (low chance)
    if (Math.random() > 0.3) return false;
    const templates = [
      `Stay out of ${sender.city}.`,
      `You're done, ${targetName}.`,
      `I know where you operate.`,
    ];
    content = templates[Math.floor(Math.random() * templates.length)];
  } else {
    return false;
  }

  try {
    await Q.sendMessage(sender.id, 'player', target.id, 'player', content);
    return true;
  } catch { return false; }
}

// ════════════════════════════════════════════════════════════
// THE EAR — Player-Awareness Intel
// ════════════════════════════════════════════════════════════

/**
 * Generate street intel when players are co-located.
 * Three tiers: same spot (100%, 90 accuracy), same city known (trait-gated, 80),
 * same city unknown (trait-gated, 60).
 * Called from lifecycle-tick after detectCityEncounters().
 */
export async function generatePlayerAwarenessIntel(): Promise<number> {
  const playersByCity = await Q.getAlivePlayersByCity();
  const now = getVirtualDate();
  let intelCreated = 0;

  for (const city of Object.keys(playersByCity)) {
    const players = playersByCity[city];
    if (players.length < 2) continue;

    for (let i = 0; i < players.length; i++) {
      for (let j = i + 1; j < players.length; j++) {
        const pA = players[i];
        const pB = players[j];

        // Generate intel in both directions
        intelCreated += await tryGenerateAwarenessIntel(pA, pB, city, now);
        intelCreated += await tryGenerateAwarenessIntel(pB, pA, city, now);
      }
    }
  }

  return intelCreated;
}

async function tryGenerateAwarenessIntel(observer: Player, target: Player, city: string, now: Date): Promise<number> {
  // Anti-spam: skip if unexpired intel about this player already exists
  try {
    const hasRecent = await Q.hasRecentPlayerIntel(observer.id, target.id);
    if (hasRecent) return 0;
  } catch { /* query may fail, continue */ }

  const traits = await getSocialTraits(observer);
  const rel = await Q.getRelationship(observer.id, target.id);
  const targetName = displayName(target);

  // Tier 1: Same spot — always detected (100%)
  if (observer.current_spot_id && target.current_spot_id &&
      observer.current_spot_id === target.current_spot_id) {
    const spot = await Q.getSpot(observer.current_spot_id);
    if (spot) {
      const flavor = getAwarenessFlavorText(targetName, spot.name, spot.spot_type, 'same_spot');
      const expires = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      try {
        await Q.createIntel({
          player_id: observer.id,
          intel_category: 'people_movement',
          intel_type: 'dealer_at_spot',
          city,
          title: `${targetName} spotted`,
          detail: flavor,
          data: JSON.stringify({ target_player_id: target.id, spot_id: spot.id }),
          source_ring: 'street',
          accuracy: 90,
          modifier_value: null,
          expires_at: expires,
        });
      } catch { /* intel creation may fail */ }
      return 1;
    }
  }

  // Tier 2 & 3: Same city — gated by detection chance
  const noticeChance = 0.3 + (traits.sociability / 200) + (traits.paranoia / 400);
  if (Math.random() >= noticeChance) return 0;

  const hasRelationship = rel && rel.status !== 'stranger';
  const accuracy = hasRelationship ? 80 : 60;
  const expires = new Date(now.getTime() + 72 * 60 * 60 * 1000);

  const title = hasRelationship
    ? `${targetName} in ${city}`
    : `Dealer spotted in ${city}`;
  const detail = hasRelationship
    ? `Word is ${targetName} is operating in ${city}.`
    : `Someone\'s working ${city}. You\'re sharing space.`;

  try {
    await Q.createIntel({
      player_id: observer.id,
      intel_category: 'people_movement',
      intel_type: 'dealer_in_city',
      city,
      title,
      detail,
      data: JSON.stringify({ target_player_id: target.id }),
      source_ring: 'street',
      accuracy,
      modifier_value: null,
      expires_at: expires,
    });
  } catch { /* intel creation may fail */ }
  return 1;
}

function getAwarenessFlavorText(targetName: string, spotName: string, spotType: string, _tier: string): string {
  switch (spotType) {
    case 'club':
      return `You clock ${targetName} at ${spotName}. Drink in hand, pockets full.`;
    case 'rave':
    case 'warehouse_rave':
      return `${targetName} is moving through the crowd at ${spotName}. Glowsticks and handshakes.`;
    case 'bar':
      return `${targetName} is posted up at ${spotName}. Nursing a drink, watching the room.`;
    case 'strip_club':
      return `${targetName} is at ${spotName}. Making it rain and making friends.`;
    case 'after_party':
      return `${targetName} showed up at ${spotName}. After-hours dealings.`;
    case 'house_party':
      return `${targetName} is at ${spotName}. Working the room.`;
    default:
      return `Someone's working ${spotName}. You're sharing space with ${targetName}.`;
  }
}

// ════════════════════════════════════════════════════════════
// APPROACH ACTION
// ════════════════════════════════════════════════════════════

export interface ApproachResult {
  success: boolean;
  reason?: string;
  intent?: 'friendly' | 'cautious' | 'hostile';
  receptiveness?: 'receptive' | 'guarded' | 'hostile';
  outcomeKey?: string;
  trustDelta?: number;
  flavorText?: string;
  newRelationshipStatus?: PlayerRelationshipStatus;
  spotName?: string;
}

/**
 * Execute an approach between two players.
 * @param intent null = auto-calculate from traits (AI dealers)
 */
export async function executeApproach(
  approacherId: string,
  targetId: string,
  intent: 'friendly' | 'cautious' | 'hostile' | null,
  spotId: string | null,
): Promise<ApproachResult> {
  const approacher = await Q.getPlayer(approacherId);
  const target = await Q.getPlayer(targetId);
  if (!approacher || !target || !approacher.is_alive || !target.is_alive) {
    return { success: false, reason: 'player_unavailable' };
  }

  // Check cooldown
  const rel = await Q.getRelationship(approacherId, targetId);
  if (rel?.last_encounter_at) {
    const elapsed = getVirtualDate().getTime() - new Date(rel.last_encounter_at).getTime();
    if (elapsed < gameHoursToMs(APPROACH.cooldown_hours)) {
      return { success: false, reason: 'cooldown' };
    }
  }

  // Get spot info for venue bonus
  let spot: any = null;
  let spotName: string | null = null;
  let spotType: string = 'city';
  if (spotId) {
    spot = await Q.getSpot(spotId);
    if (spot) {
      spotName = spot.name;
      spotType = spot.spot_type;
    }
  }
  const venueBonus = APPROACH.spot_sociability_bonus[spotType] ?? 0;

  // Get traits
  const approacherTraits = await getSocialTraits(approacher);
  const targetTraits = await getSocialTraits(target);
  const trust = rel?.trust_score ?? 0;

  // Auto-calculate intent if null (AI dealers)
  if (intent === null) {
    intent = calculateIntent(approacherTraits, trust, venueBonus);
  }

  // Calculate receptiveness (always auto)
  const receptiveness = calculateReceptiveness(targetTraits, trust, venueBonus);

  // Look up outcome
  const outcomeKey = `${intent}_${receptiveness}`;
  const outcome = APPROACH.outcomes[outcomeKey];
  if (!outcome) {
    return { success: false, reason: 'invalid_outcome' };
  }

  // Apply trust delta with venue bonus and trait modifiers
  const isAtVenue = spot && ['club', 'rave', 'bar', 'strip_club', 'after_party', 'warehouse_rave'].includes(spotType);
  const totalTrustDelta = outcome.trustDelta + (isAtVenue ? outcome.venueBonus : 0);

  // Record memories for both players
  const eventType = `${intent}_approach` as any;
  const city = approacher.city ?? target.city ?? 'unknown';
  const flavorText = getApproachFlavorText(
    displayName(approacher), displayName(target),
    outcomeKey, spotType, spotName, city,
  );

  await recordPlayerMemory(
    approacherId, targetId, eventType, flavorText,
    totalTrustDelta, outcome.traumatic ? 9 : 5, outcome.traumatic,
    city, approacherTraits,
  );
  await recordPlayerMemory(
    targetId, approacherId, eventType, flavorText,
    totalTrustDelta, outcome.traumatic ? 9 : 5, outcome.traumatic,
    city, targetTraits,
  );

  // Hostile-hostile: both gain heat
  if (outcomeKey === 'hostile_hostile') {
    await Q.adjustHeat(approacherId, APPROACH.hostile_hostile_heat);
    await Q.adjustHeat(targetId, APPROACH.hostile_hostile_heat);
  }

  // Get new relationship status
  const currentTrust = rel?.trust_score ?? 0;
  const currentEncounters = (rel?.total_encounters ?? 0);
  // recordPlayerMemory already updated the relationship via upsertRelationship,
  // so read the new state
  const updatedRel = await Q.getRelationship(approacherId, targetId);
  const newStatus = updatedRel?.status ?? 'stranger';

  return {
    success: true,
    intent,
    receptiveness,
    outcomeKey,
    trustDelta: totalTrustDelta,
    flavorText,
    newRelationshipStatus: newStatus as PlayerRelationshipStatus,
    spotName: spotName ?? undefined,
  };
}

function calculateIntent(
  traits: { sociability: number; paranoia: number; hotHeadedness: number },
  trust: number,
  venueBonus: number,
): 'friendly' | 'cautious' | 'hostile' {
  if (trust < -20 || (traits.hotHeadedness > 60 && traits.paranoia > 50)) return 'hostile';
  if ((traits.sociability + venueBonus) > 50 && trust >= 0 && traits.paranoia < 60) return 'friendly';
  return 'cautious';
}

function calculateReceptiveness(
  traits: { sociability: number; paranoia: number },
  trust: number,
  venueBonus: number,
): 'receptive' | 'guarded' | 'hostile' {
  if (trust < -30 || traits.paranoia > 75) return 'hostile';
  if ((traits.sociability + venueBonus) > 40 && trust >= -10) return 'receptive';
  return 'guarded';
}

function getApproachFlavorText(
  approacherName: string, targetName: string,
  outcomeKey: string, spotType: string, spotName: string | null, city: string,
): string {
  const templates = APPROACH.flavor[outcomeKey];
  if (!templates) return `${approacherName} approached ${targetName}.`;

  // Pick the right context key
  let contextKey = 'city';
  if (spotName) {
    if (['club', 'rave', 'warehouse_rave'].includes(spotType)) contextKey = spotType === 'warehouse_rave' ? 'rave' : spotType;
    else if (spotType === 'bar' || spotType === 'diner') contextKey = 'bar';
    else if (['strip_club', 'after_party', 'house_party'].includes(spotType)) contextKey = spotType in templates ? spotType : 'club';
    else contextKey = 'street';
  }

  const template = templates[contextKey] ?? templates['city'] ?? `${approacherName} approached ${targetName}.`;
  return template
    .replace(/\{a\}/g, approacherName)
    .replace(/\{b\}/g, targetName)
    .replace(/\{spot\}/g, spotName ?? city)
    .replace(/\{city\}/g, city);
}

// ════════════════════════════════════════════════════════════
// APPROACHABLE PLAYERS HELPER (for LLM prompt & API)
// ════════════════════════════════════════════════════════════

export async function getApproachablePlayers(playerId: string, city: string | null): Promise<Array<{
  id: string; name: string; spotName: string | null; relationship: string; trust: number;
  location_type?: string;
}>> {
  if (!city) return [];

  // Check daily approach cap
  const now = getVirtualDate();
  const dayMs = gameHoursToMs(24);
  const allRels = await Q.getPlayerRelationships(playerId);
  const todayApproaches = allRels.filter(r =>
    r.last_encounter_at &&
    (now.getTime() - new Date(r.last_encounter_at).getTime()) < dayMs,
  ).length;
  if (todayApproaches >= (APPROACH.max_per_day ?? 2)) return [];

  const player = await Q.getPlayer(playerId);
  if (!player) return [];

  const playersByCity = await Q.getAlivePlayersByCity();
  const cityPlayers = playersByCity[city] ?? [];
  const cooldownMs = gameHoursToMs(APPROACH.cooldown_hours);
  const results: Array<{ id: string; name: string; spotName: string | null; relationship: string; trust: number; location_type?: string }> = [];

  for (const p of cityPlayers) {
    if (p.id === playerId) continue;

    // Don't let players approach someone else's companion
    if ((p as any).player_role === 'companion' && (p as any).boss_player_id && (p as any).boss_player_id !== playerId) continue;

    // Must be physically proximate (same venue/spot, or both on street)
    if (!arePlayersProximate(player as any, p as any)) continue;

    // Check cooldown
    const rel = await Q.getRelationship(playerId, p.id);
    if (rel?.last_encounter_at) {
      const elapsed = now.getTime() - new Date(rel.last_encounter_at).getTime();
      if (elapsed < cooldownMs) continue;
    }

    // Get spot/venue name for display
    let spotName: string | null = null;
    const pLocType = (p as any).current_location_type ?? 'street';
    const pLocId = (p as any).current_location_id ?? null;
    if (pLocType === 'venue' && pLocId) {
      try {
        const venues = await Q.getVenuesInCity(city);
        const venue = venues.find((v: any) => v.id === pLocId);
        if (venue) spotName = venue.name;
      } catch { /* */ }
    } else if (p.current_spot_id) {
      try {
        const spot = await Q.getSpot(p.current_spot_id);
        if (spot) spotName = spot.name;
      } catch { /* */ }
    }

    results.push({
      id: p.id,
      name: displayName(p),
      spotName,
      relationship: rel?.status ?? 'stranger',
      trust: rel?.trust_score ?? 0,
      location_type: pLocType,
    });
  }

  return results;
}

// ════════════════════════════════════════════════════════════
// ALLIANCE / RIVALRY MECHANICAL EFFECTS
// ════════════════════════════════════════════════════════════

/**
 * Process mechanical effects of alliances and rivalries:
 * - Partners: 10% chance to forward cop_activity intel
 * - Rivals at shared spots: 5% chance to generate demand reduction intel
 * - Enemies in same city: 10% chance both gain +0.5 heat
 * Called from lifecycle-tick after encounter detection.
 */
export async function processAllianceEffects(): Promise<void> {
  const relationships = await Q.getAllRelationships();

  for (const rel of relationships) {
    const pA = await Q.getPlayer(rel.player_a_id);
    const pB = await Q.getPlayer(rel.player_b_id);
    if (!pA || !pB || !pA.is_alive || !pB.is_alive) continue;

    // Partner benefits (trust >= 50)
    if (rel.status === 'partner') {
      await processPartnerIntelForwarding(pA, pB);
      await processPartnerIntelForwarding(pB, pA);
    }

    // Rival consequences (trust < -10)
    if (rel.status === 'rival') {
      await processRivalDemandReduction(pA, pB);
    }

    // Enemy consequences (trust < -40)
    if (rel.status === 'enemy' && pA.city && pA.city === pB.city) {
      if (Math.random() < 0.10) {
        await Q.adjustHeat(pA.id, 0.5);
        await Q.adjustHeat(pB.id, 0.5);
      }
    }
  }
}

async function processPartnerIntelForwarding(source: Player, recipient: Player): Promise<void> {
  if (Math.random() >= 0.10) return;
  if (!recipient.city) return;

  // Check if source has cop_activity intel about recipient's city
  try {
    const sourceIntel = await Q.getActiveIntelByCity(source.id, recipient.city);
    const copIntel = sourceIntel.find(i => i.intel_category === 'cop_activity');
    if (!copIntel) return;

    // Forward it with partner attribution
    const now = getVirtualDate();
    const expires = new Date(now.getTime() + 48 * 60 * 60 * 1000);
    await Q.createIntel({
      player_id: recipient.id,
      intel_category: 'cop_activity',
      intel_type: copIntel.intel_type,
      city: recipient.city,
      title: `Tip from ${displayName(source)}`,
      detail: copIntel.detail ?? 'Your partner sent you a warning about police activity.',
      data: JSON.stringify({ forwarded_by: source.id, original_intel_id: copIntel.id }),
      source_ring: 'partner',
      accuracy: Math.min(100, copIntel.accuracy + 10),
      modifier_value: copIntel.modifier_value,
      expires_at: expires,
    });
  } catch { /* intel operations non-critical */ }
}

async function processRivalDemandReduction(pA: Player, pB: Player): Promise<void> {
  if (Math.random() >= 0.05) return;
  if (!pA.city || !pB.city || pA.city !== pB.city) return;

  // Generate negative demand intel for both players about shared city
  const now = getVirtualDate();
  const expires = new Date(now.getTime() + 48 * 60 * 60 * 1000);

  try {
    await Q.createIntel({
      player_id: pA.id,
      intel_category: 'drug_market',
      intel_type: 'rival_expansion',
      city: pA.city,
      title: 'Competition heating up',
      detail: `${displayName(pB)} is undercutting prices in ${pA.city}.`,
      data: JSON.stringify({ rival_id: pB.id }),
      source_ring: 'street',
      accuracy: 70,
      modifier_value: -0.10,
      expires_at: expires,
    });
  } catch { /* intel operations non-critical */ }
}

// ════════════════════════════════════════════════════════════
// SOCIAL STATS (for harness logging)
// ════════════════════════════════════════════════════════════

export async function getSocialStats(): Promise<{
  totalMemories: number;
  totalRelationships: number;
  statusCounts: Record<string, number>;
  avgTrust: number;
}> {
  const relationships = await Q.getAllRelationships();
  const statusCounts: Record<string, number> = {};
  let trustSum = 0;

  for (const rel of relationships) {
    statusCounts[rel.status] = (statusCounts[rel.status] ?? 0) + 1;
    trustSum += rel.trust_score;
  }

  return {
    totalMemories: 0, // Counted separately if needed
    totalRelationships: relationships.length,
    statusCounts,
    avgTrust: relationships.length > 0 ? Math.round((trustSum / relationships.length) * 100) / 100 : 0,
  };
}

// ════════════════════════════════════════════════════════════
// COMPANION MEMORY RECORDING HELPERS
// ════════════════════════════════════════════════════════════

/**
 * Record a companion-boss relationship memory event.
 * Uses the same recordPlayerMemory pipeline but with companion-specific event types.
 */
export async function recordCompanionMemory(
  companionId: string,
  bossId: string,
  eventType: PlayerMemoryEventType,
  content: string,
  city: string | null,
): Promise<void> {
  const { COMPANION_SOCIAL } = await import('../config/social.js');
  const eventConfig = COMPANION_SOCIAL.events[eventType];
  if (!eventConfig) return;

  // Get companion traits for modifier calculation
  const companion = await Q.getPlayer(companionId);
  if (!companion) return;
  const traits = await getSocialTraits(companion);

  await recordPlayerMemory(
    companionId,
    bossId,
    eventType,
    content,
    eventConfig.delta,
    eventConfig.importance,
    eventConfig.traumatic,
    city,
    traits,
  );
}

/** Record a memory when boss sends cash to companion */
export async function recordBossFunded(companionId: string, bossId: string, amount: number, city: string | null): Promise<void> {
  await recordCompanionMemory(companionId, bossId, 'boss_funded', `Boss wired $${amount}. Good looking out.`, city);
}

/** Record a memory when companion successfully completes a directive */
export async function recordSuccessfulMission(companionId: string, bossId: string, summary: string, city: string | null): Promise<void> {
  await recordCompanionMemory(companionId, bossId, 'successful_mission', summary, city);
}

/** Record a memory when boss bails companion out of jail */
export async function recordBossBailedOut(companionId: string, bossId: string, city: string | null): Promise<void> {
  await recordCompanionMemory(companionId, bossId, 'boss_bailed_out', `Boss came through with bail. Real one.`, city);
}

/** Record a memory when companion is left in jail */
export async function recordLeftInJail(companionId: string, bossId: string, city: string | null): Promise<void> {
  await recordCompanionMemory(companionId, bossId, 'left_in_jail', `Left rotting in jail. Boss didn't bail.`, city);
}

/** Record a memory for smooth inventory handoff */
export async function recordInventoryHandoff(companionId: string, bossId: string, quantity: number, city: string | null): Promise<void> {
  await recordCompanionMemory(companionId, bossId, 'inventory_handoff', `Smooth handoff — ${quantity} units.`, city);
}

// ════════════════════════════════════════════════════════════
// CACHE-BASED VARIANTS (for batch pre-fetch optimization)
// ════════════════════════════════════════════════════════════

/**
 * Format relationships using pre-fetched data instead of DB queries.
 */
export function formatRelationshipsForPromptFromCache(
  playerId: string,
  relationships: import('../db/models.js').PlayerRelationship[],
  playersById: Map<string, Player>,
  memoriesBySubjectTarget: Map<string, import('../db/models.js').PlayerMemory[]>,
): string {
  const playerRels = relationships.filter(
    r => r.player_a_id === playerId || r.player_b_id === playerId,
  );
  if (playerRels.length === 0) return '';

  const lines: string[] = ['DEALERS YOU KNOW:'];
  let count = 0;

  for (const rel of playerRels) {
    if (count >= PLAYER_SOCIAL.prompt_max_relationships) break;

    const otherId = rel.player_a_id === playerId ? rel.player_b_id : rel.player_a_id;
    const other = playersById.get(otherId);
    if (!other || !other.is_alive) continue;

    const name = displayName(other);
    const trust = rel.trust_score;
    const trustStr = trust >= 0 ? `+${trust.toFixed(0)}` : trust.toFixed(0);

    // Get most recent memory for context
    const key = `${playerId}:${otherId}`;
    const memories = memoriesBySubjectTarget.get(key) ?? [];
    const lastMemory = memories[0]?.content ?? '';
    const shortMemory = lastMemory.length > 60 ? lastMemory.slice(0, 57) + '...' : lastMemory;

    let timeAgo = '';
    if (rel.last_encounter_at) {
      const elapsed = getVirtualDate().getTime() - new Date(rel.last_encounter_at).getTime();
      const hours = elapsed / (60 * 60 * 1000);
      if (hours < 24) timeAgo = `${Math.round(hours)}h ago`;
      else timeAgo = `${Math.round(hours / 24)}d ago`;
    }

    const parts = [`  ${name} [${rel.status}, ${trustStr}]`];
    if (shortMemory) parts.push(`— ${shortMemory}`);
    if (timeAgo) parts.push(`Last: ${timeAgo}.`);

    lines.push(parts.join(' '));
    count++;
  }

  return count > 0 ? lines.join('\n') : '';
}

/**
 * Generate relationship recommendations using pre-fetched data.
 */
export function getRelationshipRecommendationsFromCache(
  playerId: string,
  playerCity: string | null,
  relationships: import('../db/models.js').PlayerRelationship[],
  playersById: Map<string, Player>,
): string[] {
  if (!playerCity) return [];

  const playerRels = relationships.filter(
    r => r.player_a_id === playerId || r.player_b_id === playerId,
  );
  const recs: string[] = [];

  for (const rel of playerRels) {
    const otherId = rel.player_a_id === playerId ? rel.player_b_id : rel.player_a_id;
    const other = playersById.get(otherId);
    if (!other || !other.is_alive) continue;

    if (other.city === playerCity) {
      if (rel.status === 'partner') {
        recs.push(`Your partner ${displayName(other)} is also in ${playerCity} — coordinate.`);
      } else if (rel.status === 'enemy') {
        recs.push(`WARNING: ${displayName(other)} (enemy) is in ${playerCity}. Stay alert.`);
      } else if (rel.status === 'rival') {
        recs.push(`Consider traveling to avoid ${displayName(other)}'s price war.`);
      }
    }
  }

  return recs;
}

/**
 * Get approachable players using pre-fetched data.
 */
export function getApproachablePlayersFromCache(
  playerId: string,
  city: string | null,
  cityPlayersMap: Record<string, Player[]>,
  relationships: import('../db/models.js').PlayerRelationship[],
  spotsById: Map<string, import('../db/models.js').Spot>,
): Array<{ id: string; name: string; spotName: string | null; relationship: string; trust: number }> {
  if (!city) return [];

  const cityPlayers = cityPlayersMap[city] ?? [];
  const now = getVirtualDate();
  const cooldownMs = gameHoursToMs(APPROACH.cooldown_hours);

  // Daily cap removed — proximity detection was counting as "encounters" and
  // permanently locking out the approach action. The per-pair cooldown (8 hours)
  // already prevents spam. With 30+ players per city, max_per_day was always exceeded.

  const results: Array<{ id: string; name: string; spotName: string | null; relationship: string; trust: number }> = [];

  for (const p of cityPlayers) {
    if (p.id === playerId) continue;

    // Find relationship from pre-fetched data
    const rel = relationships.find(r =>
      (r.player_a_id === playerId && r.player_b_id === p.id) ||
      (r.player_a_id === p.id && r.player_b_id === playerId),
    );

    if (rel?.last_encounter_at) {
      const elapsed = now.getTime() - new Date(rel.last_encounter_at).getTime();
      if (elapsed < cooldownMs) continue;
    }

    let spotName: string | null = null;
    if (p.current_spot_id) {
      const spot = spotsById.get(p.current_spot_id);
      if (spot) spotName = spot.name;
    }

    results.push({
      id: p.id,
      name: displayName(p),
      spotName,
      relationship: rel?.status ?? 'stranger',
      trust: rel?.trust_score ?? 0,
    });
  }

  return results;
}

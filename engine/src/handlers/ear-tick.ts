/**
 * The Ear Tick — Connection-aware, role-filtered, persona-weighted intel.
 *
 * What you hear depends on: who you are, who you know, where you are,
 * your ring, your drug focus, and what's happening. Every entity in
 * the game (human, AI dealer, cop, supplier, etc.) gets customized intel.
 *
 * Three layers:
 *   1. Ambient — city-level noise, no connections required (encourages exploring)
 *   2. Network — connection-driven, trust-gated, persona-weighted
 *   3. Targeted — role-specific templates (cops hear suspect intel, dealers hear market intel)
 *
 * Called every 6 lifecycle ticks (~3 min).
 */

import * as Q from '../db/queries.js';
import * as CQ from '../db/connection-queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { getAgentState } from '../db/agent-state.js';
import type { CopState } from '../db/agent-state.js';
import { formatCity } from '../utils/format.js';
import { simLogger } from '../sim/sim-logger.js';
import { calculatePlayerRing } from '../engine/ring.js';
import { getCurrentTimePeriod } from '../engine/time-of-day.js';
import {
  EAR_CONFIG, CONNECTION_INTEL_CHANCE, TRUST_MINIMUM, BASE_ACCURACY,
  CONNECTION_INTEL_TYPES, SNITCH_FALSE_INTEL_CHANCE, TIME_INTEL_BOOSTS,
  INTEL_TTL, DRUG_MARKET_TEMPLATES, COP_ACTIVITY_TEMPLATES,
  PEOPLE_MOVEMENT_TEMPLATES, EVENT_INTEL_TEMPLATES,
  ROLE_INTEL_FILTER, ROLE_INTEL_WEIGHT, DRUG_FOCUS_WEIGHT,
  RING_INTEL_DEPTH, AMBIENT_INTEL, COP_INTEL_TEMPLATES,
  HEAT_INTEL_THRESHOLDS, HEAT_INTEL_SOURCES, HEAT_SEVERITY,
  OWN_HEAT_TEMPLATES, OTHER_HEAT_TEMPLATES, COP_HEAT_TEMPLATES,
  HEAT_INTEL_DEDUP_MS,
} from '../config/ear.js';
import { discoverEventsForPlayer } from './city-events-tick.js';

const MAIN_DRUGS = ['ecstasy', 'cocaine', 'marijuana'];
const ALL_DRUGS = ['ecstasy', 'cocaine', 'marijuana', 'ghb', 'ketamine', 'benzos', 'steroids', 'rohypnol'];
const DIRECTIONS = ['up', 'down'];
const QUALIFIERS_GOOD = ['Could be worth checking out', 'Might want to move on this', 'Timing looks good'];
const QUALIFIERS_BAD = ['Be careful out there', 'Might want to lay low', 'Watch your back'];
const AREAS = ['downtown', 'the east side', 'the strip', 'the waterfront', 'midtown', 'the south side', 'uptown'];

// ════════════════════════════════════════════════════════════
// RECIPIENT CONTEXT — who is hearing this intel?
// ════════════════════════════════════════════════════════════

interface IntelRecipient {
  id: string;
  entityType: 'player' | 'agent';
  role: string;              // agent_type or 'player'
  city: string;
  drugFocus?: string;        // primary drug this entity deals
  ring: string;              // street, city, faction, etc.
  ringIdx: number;           // 0-4
  inventory?: string[];      // drugs currently held (for gap detection)
}

// ════════════════════════════════════════════════════════════
// MAIN TICK
// ════════════════════════════════════════════════════════════

export async function processEarTick(): Promise<void> {
  let playersProcessed = 0;
  let agentsProcessed = 0;

  // ── Prune stale intel ──
  // Multiple code paths create intel bypassing the per-player cap, causing unbounded growth.
  // Clean up: delete expired intel, and trim any player over 50 active entries to the newest 30.
  try {
    await rawQuery(`DELETE FROM street_intel WHERE expires_at <= datetime('now')`, []);
    // For players with too many active entries, keep only the 30 newest
    const bloatedPlayers = await rawQuery<{ player_id: string; cnt: number }>(
      `SELECT player_id, COUNT(*) as cnt FROM street_intel WHERE expires_at > datetime('now') GROUP BY player_id HAVING cnt > 50`, []
    );
    for (const bp of bloatedPlayers) {
      // Delete oldest entries beyond 30
      await rawQuery(
        `DELETE FROM street_intel WHERE player_id = ? AND id NOT IN (
          SELECT id FROM (SELECT id FROM street_intel WHERE player_id = ? AND expires_at > datetime('now') ORDER BY discovered_at DESC LIMIT 30) keep_rows
        )`, [bp.player_id, bp.player_id]
      );
    }
  } catch { /* non-fatal — pruning is best-effort */ }

  // ── Process Players ──
  const players = await Q.getAlivePlayers();
  for (const player of players) {
    if (player.status !== 'active' && player.status !== 'probation') continue;
    if (!player.city) continue;

    try {
      const ringInfo = await calculatePlayerRing(player.id);
      const ringIdx = ['street', 'city', 'faction', 'cross_faction', 'source'].indexOf(ringInfo.ring);

      // Build recipient context
      const inventory = await Q.getInventory(player.id);
      const recipient: IntelRecipient = {
        id: player.id,
        entityType: 'player',
        role: 'player',
        city: player.city,
        drugFocus: player.drug_focus ?? undefined,
        ring: ringInfo.ring,
        ringIdx,
        inventory: inventory.map(i => i.drug_type),
      };

      await generateIntelForEntity(recipient, getCurrentTimePeriod(player.city));
      playersProcessed++;
    } catch { /* per-player failure is non-fatal */ }

    // Discover active city events
    try {
      await discoverEventsForPlayer(player.id, player.city!);
    } catch { /* non-fatal */ }
  }

  // ── Process Agents (sampled subset per tick) ──
  try {
    const allAgents = await Q.getAllActiveAgents();
    // Sample ~30 agents per tick to keep load manageable
    const shuffled = [...allAgents].sort(() => Math.random() - 0.5);
    const batch = shuffled.slice(0, 30);

    for (const agent of batch) {
      if (!agent.city) continue;
      const agentType = agent.agent_type ?? 'crew_member';
      // Skip types that don't benefit from intel
      if (agentType === 'family') continue;

      try {
        const recipient: IntelRecipient = {
          id: agent.id,
          entityType: 'agent',
          role: agentType,
          city: agent.city,
          drugFocus: getDrugFocusFromAgent(agent),
          ring: 'city', // agents default to city-ring intel depth
          ringIdx: 1,
        };

        await generateIntelForEntity(recipient, getCurrentTimePeriod(agent.city));
        agentsProcessed++;
      } catch { /* per-agent failure is non-fatal */ }
    }
  } catch { /* agent batch failure is non-fatal */ }

  if (playersProcessed > 0 || agentsProcessed > 0) {
    console.log(`[ear] ${playersProcessed} players, ${agentsProcessed} agents processed`);
  }
}

// ════════════════════════════════════════════════════════════
// UNIFIED INTEL GENERATION — works for any entity
// ════════════════════════════════════════════════════════════

async function generateIntelForEntity(recipient: IntelRecipient, timePeriod: string): Promise<void> {
  const maxPerTick = ROLE_INTEL_WEIGHT[recipient.role] ?? EAR_CONFIG.max_intel_per_tick;
  const allowedCategories = ROLE_INTEL_FILTER[recipient.role] ?? ROLE_INTEL_FILTER.player;

  // Check active intel count
  const countSql = recipient.entityType === 'player'
    ? `SELECT COUNT(*) as cnt FROM street_intel WHERE player_id = ? AND expires_at > datetime('now')`
    : `SELECT COUNT(*) as cnt FROM street_intel WHERE agent_id = ? AND entity_type = 'agent' AND expires_at > datetime('now')`;
  const activeCount = await rawQuery<any>(countSql, [recipient.id]);
  if ((activeCount[0]?.cnt ?? 0) >= EAR_CONFIG.max_active_intel) return;

  // Get time boosts
  const timeBoosts = TIME_INTEL_BOOSTS[timePeriod] ?? {};

  let generated = 0;

  // ── Layer 1: Ambient city intel (no connections needed) ──
  // Check if we have any ambient intel for this entity in this city recently
  const ambientCheck = await rawQuery<any>(
    `SELECT COUNT(*) as cnt FROM street_intel
     WHERE ${recipient.entityType === 'player' ? 'player_id' : 'agent_id'} = ?
     AND source_ring = 'ambient' AND city = ?
     AND discovered_at > datetime('now', '-60 minutes')`,
    [recipient.id, recipient.city]
  );
  if ((ambientCheck[0]?.cnt ?? 0) === 0) {
    // Generate ambient intel — what you hear just by being in this city
    const ambientCount = Math.min(AMBIENT_INTEL.on_arrival_count, maxPerTick);
    for (let i = 0; i < ambientCount && generated < maxPerTick; i++) {
      const cat = pickWeightedCategory(
        AMBIENT_INTEL.categories.filter(c => allowedCategories.includes(c)),
        timeBoosts
      );
      if (!cat) continue;

      const intel = buildAmbientIntel(cat, recipient);
      if (!intel) continue;

      const accuracy = AMBIENT_INTEL.accuracy_min + Math.random() * (AMBIENT_INTEL.accuracy_max - AMBIENT_INTEL.accuracy_min);
      const expiresAt = new Date(Date.now() + AMBIENT_INTEL.ttl_ticks * 30 * 1000);

      try {
        await storeIntel(recipient, {
          intel_category: cat,
          intel_type: intel.type,
          city: recipient.city,
          title: intel.title,
          detail: intel.detail,
          data: JSON.stringify({ source_type: 'ambient', is_truthful: true }),
          source_ring: 'ambient',
          accuracy,
          modifier_value: intel.modifier ?? null,
          expires_at: expiresAt,
        });
        generated++;
      } catch { /* non-fatal */ }
    }
  }

  // ── Layer 2+3: Connection-driven + role-targeted intel ──
  let connections: any[] = [];
  try {
    connections = await CQ.getConnectionsByEntity(recipient.id, recipient.entityType, {});
  } catch { /* entity may have no connections table entry */ }

  if (connections.length === 0 && generated > 0) return; // Got ambient, no connections — done

  // Companion week-one boost (players only)
  let isNewCompanion = false;
  if (recipient.entityType === 'player') {
    try {
      const aiState = await Q.getPlayerAiState(recipient.id);
      if (aiState?.isCompanion && aiState?.spawnedAtMs) {
        isNewCompanion = (Date.now() - aiState.spawnedAtMs) < 7 * 24 * 60 * 60 * 1000;
      }
    } catch { /* non-fatal */ }
  }

  // Shuffle connections for variety
  const shuffled = [...connections].sort(() => Math.random() - 0.5);

  for (const conn of shuffled) {
    if (generated >= maxPerTick) break;

    const connType = conn.connection_type ?? 'buyer';
    const trust = conn.trust_score ?? 0;

    // Check trust minimum
    const minTrust = isNewCompanion ? 0 : (TRUST_MINIMUM[connType] ?? 20);
    if (trust < minTrust) continue;

    // Roll intel generation chance
    let chance = isNewCompanion ? 0.35 : (CONNECTION_INTEL_CHANCE[connType] ?? 0.05);

    // Girlfriend intel discovery bonus (players only)
    if (recipient.entityType === 'player') {
      try {
        const { getPlayerGirlfriendBenefits } = await import('../engine/girlfriend.js');
        const gfBenefits = await getPlayerGirlfriendBenefits(recipient.id);
        if (gfBenefits.intel_discovery_bonus > 0) {
          chance += gfBenefits.intel_discovery_bonus;
        }
      } catch { /* non-critical */ }
    }

    if (Math.random() > chance) continue;

    // Determine allowed categories — intersection of connection type + recipient role
    const connCategories = CONNECTION_INTEL_TYPES[connType] ?? ['drug_market'];
    const filteredCategories = connCategories.filter(c => allowedCategories.includes(c));
    if (filteredCategories.length === 0) continue;

    // Pick category weighted by time
    const category = pickWeightedCategory(filteredCategories, timeBoosts);
    if (!category) continue;

    // Get the other entity
    const otherId = conn.entity_a_id === recipient.id ? conn.entity_b_id : conn.entity_a_id;
    const agent = await Q.getAgent(otherId);
    const agentName = agent?.name ?? 'a contact';

    // Calculate accuracy
    const baseAcc = BASE_ACCURACY[connType] ?? 0.60;
    const trustBonus = 0.15 * (trust / 100);
    const ringBonus = recipient.ringIdx * 0.02;
    let accuracy = isNewCompanion
      ? Math.min(0.95, baseAcc + 0.15)
      : Math.min(0.95, Math.max(0.40, baseAcc + trustBonus + ringBonus));

    // Tier bonus
    const connMeta = (conn as any).metadata ? (typeof (conn as any).metadata === 'string' ? JSON.parse((conn as any).metadata) : (conn as any).metadata) : {};
    const connTier = connMeta.tier ?? 1;
    if (connTier >= 3) accuracy = Math.min(0.95, accuracy + 0.15);
    else if (connTier >= 2) accuracy = Math.min(0.95, accuracy + 0.05);

    // Snitch false intel
    const isTruthful = connType === 'snitch' ? Math.random() > SNITCH_FALSE_INTEL_CHANCE : true;

    // Build persona-weighted content
    const intel = buildPersonaWeightedIntel(category, recipient, agentName, connType, agent, isTruthful);
    if (!intel) continue;

    // Dedup check
    const dedupCol = recipient.entityType === 'player' ? 'player_id' : 'agent_id';
    const dupes = await rawQuery<any>(
      `SELECT COUNT(*) as cnt FROM street_intel
       WHERE ${dedupCol} = ? AND intel_category = ? AND city = ?
       AND discovered_at > datetime('now', '-30 minutes')`,
      [recipient.id, category, recipient.city]
    );
    if ((dupes[0]?.cnt ?? 0) >= 2) continue;

    // TTL
    const ttlTicks = INTEL_TTL[category] ?? 72;
    const expiresAt = new Date(Date.now() + ttlTicks * 30 * 1000);

    try {
      await storeIntel(recipient, {
        intel_category: category,
        intel_type: intel.type,
        city: recipient.city,
        title: intel.title,
        detail: intel.detail,
        data: JSON.stringify({
          source_agent: otherId,
          source_type: connType,
          source_name: agentName,
          is_truthful: isTruthful,
          trust_at_time: trust,
          ...(intel.extraData ?? {}),
        }),
        source_ring: trust >= 60 ? 'partner' : trust >= 30 ? 'network' : 'street',
        accuracy: isTruthful ? accuracy : accuracy * 0.5,
        modifier_value: intel.modifier ?? null,
        expires_at: expiresAt,
      });
      generated++;

      // Log for sim
      if (recipient.entityType === 'player') {
        simLogger.logEarIntel(recipient.id, { category, agentId: otherId, connType, isTruthful, accuracy, city: recipient.city });
      }

      // Strategic observation from intel
      try {
        const { getStrategicNotebook, setStrategicNotebook, addObservation, generateIntelObservation } = await import('../brain/planning-engine.js');
        const intelObs = generateIntelObservation(
          { intel_category: category, title: intel.title, detail: intel.detail, city: recipient.city, drug: intel.extraData?.drug ?? undefined },
          Date.now(),
        );
        if (intelObs) {
          if (recipient.entityType === 'player') {
            const { getPlayerAiState, setPlayerAiState } = await import('../db/queries.js');
            const aiState = await getPlayerAiState(recipient.id);
            if (aiState) {
              let nb = getStrategicNotebook(aiState);
              nb = addObservation(nb, intelObs);
              const updated = setStrategicNotebook(aiState, nb);
              await setPlayerAiState(recipient.id, updated);
            }
          } else {
            // Agent intel → agent notebook
            const agentRow = await Q.getAgent(recipient.id);
            if (agentRow) {
              const agentState = agentRow.agent_state ? JSON.parse(agentRow.agent_state) : {};
              let nb = getStrategicNotebook(agentState);
              nb = addObservation(nb, intelObs);
              const updated = setStrategicNotebook(agentState, nb);
              await Q.updateAgent(recipient.id, { agent_state: JSON.stringify(updated) });
            }
          }
        }
      } catch { /* non-critical */ }
    } catch { /* non-fatal */ }
  }

  // ── Layer 3.5: Girlfriend special abilities — investigation intel ──
  if (recipient.entityType === 'player' && Math.random() < 0.15) {
    try {
      const { hasGirlfriendAbility } = await import('../engine/girlfriend.js');

      // cops_daughter: see active investigations targeting this player
      if (await hasGirlfriendAbility(recipient.id, 'investigation_intel')) {
        const cops = await rawQuery<any>(
          `SELECT id, agent_state FROM agents WHERE agent_type = 'cop' AND status = 'active' AND city = ?`,
          [recipient.city]
        );
        for (const cop of cops) {
          const copState = cop.agent_state ? JSON.parse(cop.agent_state) : {};
          if (copState.active_case_target === recipient.id && (copState.case_strength ?? 0) > 20) {
            const expiresAt = new Date(Date.now() + (INTEL_TTL.cop_activity ?? 48) * 30 * 1000);
            try {
              await storeIntel(recipient, {
                intel_category: 'cop_activity',
                intel_type: 'gf_investigation_leak',
                city: recipient.city,
                title: 'Your girl heard something about a case on you',
                detail: `Your girlfriend heard her father mention a case being built on you. Strength: ${Math.round(copState.case_strength)}%.`,
                data: JSON.stringify({ source: 'cops_daughter', cop_id: cop.id, case_strength: copState.case_strength }),
                source_ring: 'partner',
                accuracy: 0.85,
                modifier_value: null,
                expires_at: expiresAt,
              });
              generated++;
            } catch { /* dedup or non-critical */ }
            break; // One per tick
          }
        }
      }

      // chiefs_daughter: federal intel about cross-city task force activity
      if (await hasGirlfriendAbility(recipient.id, 'federal_intel')) {
        const expiresAt = new Date(Date.now() + (INTEL_TTL.cop_activity ?? 48) * 30 * 1000);
        try {
          await storeIntel(recipient, {
            intel_category: 'cop_activity',
            intel_type: 'gf_federal_leak',
            city: recipient.city,
            title: 'Federal task force intel from your girl',
            detail: 'Your girl says her father mentioned a federal task force meeting. They\'re watching high-heat dealers across multiple cities.',
            data: JSON.stringify({ source: 'chiefs_daughter' }),
            source_ring: 'partner',
            accuracy: 0.80,
            modifier_value: null,
            expires_at: expiresAt,
          });
          generated++;
        } catch { /* dedup or non-critical */ }
      }
    } catch { /* non-critical */ }
  }

  // ── Layer 3.6: Girlfriend sighting intel — "word on the street about a girl" ──
  if (recipient.entityType === 'player' && generated < maxPerTick) {
    try {
      // Only for players with street_reputation >= 15
      const playerRow = await Q.getPlayer(recipient.id);
      if (playerRow && (playerRow.street_reputation ?? 0) >= 15) {
        // Check if player already has a girlfriend
        const existingGfs = await Q.getPlayerGirlfriends(recipient.id);
        if (existingGfs.length === 0) {
          // Dedup: skip if any unexpired girlfriend_sighting already exists
          const sightingCheck = await rawQuery<any>(
            `SELECT COUNT(*) as cnt FROM street_intel
             WHERE player_id = ? AND intel_type = 'girlfriend_sighting'
             AND expires_at > datetime('now')`,
            [recipient.id]
          );
          if ((sightingCheck[0]?.cnt ?? 0) === 0) {
            // 8% chance per Ear tick
            if (Math.random() < 0.08) {
              // Ring-tier filter for archetype tiers
              const RING_TO_MAX_GF_TIER: Record<string, number> = {
                street: 1, city: 2, faction: 3, cross_faction: 4, source: 4,
              };
              const maxTier = RING_TO_MAX_GF_TIER[recipient.ring] ?? 1;

              // Query available girlfriend agents in player's city, filtered by tier
              const availableGfs = await rawQuery<any>(
                `SELECT a.id, a.name, a.agent_state, COALESCE(a.girlfriend_tier, 1) as gf_tier
                 FROM agents a
                 WHERE a.agent_type = 'girlfriend' AND a.city = ? AND a.status = 'active'
                 AND COALESCE(a.girlfriend_tier, 1) <= ?
                 AND (JSON_EXTRACT(a.agent_state, '$.available') = true OR JSON_EXTRACT(a.agent_state, '$.available') = 'true')
                 AND a.primary_player_id IS NULL
                 ORDER BY RANDOM() LIMIT 5`,
                [recipient.city, maxTier]
              );

              if (availableGfs.length > 0) {
                // Pick best-fit girl based on player needs
                let bestGf = availableGfs[0];
                const playerState = playerRow as any;
                for (const gf of availableGfs) {
                  const state = gf.agent_state ? (typeof gf.agent_state === 'string' ? JSON.parse(gf.agent_state) : gf.agent_state) : {};
                  const arch = state.archetype ?? state.girlfriend_archetype ?? 'party_girl';
                  // Simple preference matching
                  if ((playerRow.heat ?? 0) > 40 && ['cops_daughter', 'survivor', 'chiefs_daughter'].includes(arch)) { bestGf = gf; break; }
                  if ((playerRow.cash_dirty ?? 0) < 2000 && ['waitress', 'survivor', 'bartender'].includes(arch)) { bestGf = gf; break; }
                  if (['scene_girl', 'club_promoter', 'party_girl'].includes(arch)) { bestGf = gf; break; }
                }

                const gfState = bestGf.agent_state ? (typeof bestGf.agent_state === 'string' ? JSON.parse(bestGf.agent_state) : bestGf.agent_state) : {};
                const archetype = gfState.archetype ?? gfState.girlfriend_archetype ?? 'party_girl';
                const maintenance = gfState.maintenance_cost ?? 500;
                const skills = gfState.skills ?? [];
                const topBenefits = skills.slice(0, 2).join(', ') || 'companionship';

                // Find a venue or spot in the city for the sighting
                const venues = await rawQuery<any>(
                  `SELECT name FROM venues WHERE city = ? AND status = 'open' ORDER BY RANDOM() LIMIT 1`,
                  [recipient.city]
                );
                let venueName = venues[0]?.name;
                if (!venueName) {
                  const spotsFallback = await rawQuery<any>(
                    `SELECT name FROM spots WHERE city = ? AND status = 'active' AND spot_type IN ('club','bar','rave','strip_club','diner','pool_hall') ORDER BY RANDOM() LIMIT 1`,
                    [recipient.city]
                  );
                  venueName = spotsFallback[0]?.name ?? 'a local spot';
                }

                const expiresAt = new Date(Date.now() + 336 * 30 * 1000); // ~1 week
                await storeIntel(recipient, {
                  intel_category: 'people_movement',
                  intel_type: 'girlfriend_sighting',
                  city: recipient.city,
                  title: `${bestGf.name} (${archetype})`,
                  detail: `Hangs out at ${venueName}. She brings: ${topBenefits}. Costs $${maintenance}/wk.`,
                  data: JSON.stringify({
                    agent_id: bestGf.id,
                    archetype,
                    venue: venueName,
                    benefits_summary: topBenefits,
                    maintenance,
                  }),
                  source_ring: 'ambient',
                  accuracy: 0.90,
                  modifier_value: null,
                  expires_at: expiresAt,
                });
                generated++;
              }
            }
          }
        }
      }
    } catch { /* girlfriend sighting non-critical */ }
  }

  // ── Layer 4: Heat intel — real data-driven heat visibility ──
  if (generated < maxPerTick) {
    try {
      await generateHeatIntel(recipient, connections);
    } catch { /* non-fatal */ }
  }
}

// ════════════════════════════════════════════════════════════
// STORE INTEL — unified for players and agents
// ════════════════════════════════════════════════════════════

async function storeIntel(recipient: IntelRecipient, fields: {
  intel_category: string; intel_type: string; city: string;
  title: string; detail: string; data: string | null;
  source_ring: string; accuracy: number; modifier_value: number | null; expires_at: Date;
}): Promise<void> {
  if (recipient.entityType === 'player') {
    await Q.createIntel({
      player_id: recipient.id,
      intel_category: fields.intel_category as any,
      intel_type: fields.intel_type,
      city: fields.city,
      title: fields.title,
      detail: fields.detail,
      data: fields.data,
      source_ring: fields.source_ring,
      accuracy: fields.accuracy,
      modifier_value: fields.modifier_value,
      expires_at: fields.expires_at,
    });
  } else {
    await Q.createAgentIntel({
      agent_id: recipient.id,
      recipient_role: recipient.role,
      intel_category: fields.intel_category,
      intel_type: fields.intel_type,
      city: fields.city,
      title: fields.title,
      detail: fields.detail,
      data: fields.data,
      source_ring: fields.source_ring,
      accuracy: fields.accuracy,
      modifier_value: fields.modifier_value,
      expires_at: fields.expires_at,
    });
  }
}

// ════════════════════════════════════════════════════════════
// AMBIENT INTEL — city-level noise, no connections needed
// ════════════════════════════════════════════════════════════

function buildAmbientIntel(category: string, recipient: IntelRecipient): IntelContent | null {
  const city = recipient.city;

  // Cop-specific ambient intel
  if (recipient.role === 'cop') {
    return buildCopAmbientIntel(category, city);
  }

  switch (category) {
    case 'drug_market': {
      const drug = pickDrugForRecipient(recipient);
      const direction = pick(DIRECTIONS);
      const modifier = direction === 'up' ? (0.03 + Math.random() * 0.10) : -(0.03 + Math.random() * 0.10);
      return {
        type: direction === 'up' ? 'ambient_price_up' : 'ambient_price_down',
        title: `Word on the street: ${capitalize(drug)} ${direction === 'up' ? 'moving fast' : 'sitting around'} in ${formatCity(city)}`,
        detail: `General vibe in ${formatCity(city)} — ${drug} seems to be ${direction === 'up' ? 'in demand' : 'oversupplied'}. Take it with a grain of salt.`,
        modifier,
        extraData: { drug_type: drug, direction, ambient: true },
      };
    }
    case 'cop_activity': {
      const area = pick(AREAS);
      return {
        type: 'ambient_cop_presence',
        title: `Cops around ${area} in ${formatCity(city)}`,
        detail: `You notice patrol cars near ${area}. Could be routine, could be something more.`,
      };
    }
    case 'event_intel': {
      return {
        type: 'ambient_event',
        title: `Something happening in ${formatCity(city)}`,
        detail: `People are talking about something going down in ${formatCity(city)} tonight. Might be worth checking out.`,
        modifier: 0.05 + Math.random() * 0.10,
      };
    }
    default:
      return null;
  }
}

function buildCopAmbientIntel(category: string, city: string): IntelContent | null {
  const templates = COP_INTEL_TEMPLATES[category as keyof typeof COP_INTEL_TEMPLATES];
  if (!templates || templates.length === 0) return null;

  const template = templates[Math.floor(Math.random() * templates.length)];
  const drug = pick(MAIN_DRUGS);
  const area = pick(AREAS);

  return {
    type: `cop_ambient_${category}`,
    title: fillTemplate(template.title, { city: formatCity(city), area, drug: capitalize(drug) }),
    detail: fillTemplate(template.detail, { city: formatCity(city), area, drug, source: 'dispatch' }),
  };
}

// ════════════════════════════════════════════════════════════
// PERSONA-WEIGHTED CONTENT — intel tailored to the recipient
// ════════════════════════════════════════════════════════════

interface IntelContent {
  type: string;
  title: string;
  detail: string;
  modifier?: number;
  extraData?: Record<string, any>;
}

function buildPersonaWeightedIntel(
  category: string, recipient: IntelRecipient, sourceName: string,
  connType: string, agent: any, isTruthful: boolean,
): IntelContent | null {
  // Cops get cop-specific templates for criminal intel
  if (recipient.role === 'cop' && (category === 'people_movement' || category === 'drug_market' || category === 'event_intel')) {
    return buildCopNetworkIntel(category, recipient, sourceName, connType, agent, isTruthful);
  }

  // Everyone else gets standard templates with persona weighting
  switch (category) {
    case 'drug_market': return buildDrugMarketIntel(recipient, sourceName, connType, agent, isTruthful);
    case 'cop_activity': return buildCopActivityIntel(recipient.city, sourceName, connType, agent, isTruthful);
    case 'people_movement': return buildPeopleMovementIntel(recipient, sourceName, connType, agent);
    case 'event_intel': return buildEventIntel(recipient.city, sourceName, connType);
    case 'asset_opportunity': return buildAssetIntel(recipient.city, sourceName);
    case 'property_listing': return buildPropertyIntel(recipient.city, sourceName);
    default: return null;
  }
}

// ── Cop-specific network intel (what informants/connections tell cops) ──

function buildCopNetworkIntel(
  category: string, recipient: IntelRecipient, sourceName: string,
  connType: string, _agent: any, isTruthful: boolean,
): IntelContent | null {
  const templates = COP_INTEL_TEMPLATES[category as keyof typeof COP_INTEL_TEMPLATES];
  if (!templates || templates.length === 0) return null;

  const template = templates[Math.floor(Math.random() * templates.length)];
  const drug = pick(MAIN_DRUGS);
  const area = pick(AREAS);

  const title = fillTemplate(template.title, { city: formatCity(recipient.city), area, drug: capitalize(drug), source: sourceName });
  let detail = fillTemplate(template.detail, { city: formatCity(recipient.city), area, drug, source: sourceName });

  // Snitch-sourced cop intel may have reliability notes
  if (connType === 'snitch') {
    detail += isTruthful ? ' Source has been reliable.' : ' Unverified — source credibility unknown.';
  }

  return {
    type: `cop_intel_${category}`,
    title,
    detail,
    extraData: { drug_type: drug, area, source_type: connType, is_truthful: isTruthful },
  };
}

// ── Drug Market (persona-weighted: drug focus, inventory gaps) ──

function buildDrugMarketIntel(
  recipient: IntelRecipient, source: string, connType: string, agent: any, isTruthful: boolean,
): IntelContent {
  // Pick drug weighted by recipient's focus
  const drug = pickDrugForRecipient(recipient);

  const direction = isTruthful
    ? pick(DIRECTIONS)
    : pick(DIRECTIONS);
  const modifier = direction === 'up' ? (0.05 + Math.random() * 0.20) : -(0.05 + Math.random() * 0.15);

  const template = DRUG_MARKET_TEMPLATES[Math.floor(Math.random() * DRUG_MARKET_TEMPLATES.length)];
  const qualifier = direction === 'up' ? pick(QUALIFIERS_GOOD) : pick(QUALIFIERS_BAD);

  const statusMap: Record<string, string> = { up: 'tight — prices climbing', down: 'flooding — prices dropping' };
  const oppMap: Record<string, string> = { up: 'good time to sell', down: 'good time to buy' };

  // Ring-gated depth — higher rings get more strategic detail
  let detail = fillTemplate(template.detail, {
    drug, city: formatCity(recipient.city), source, direction,
    status: statusMap[direction], qualifier, opportunity: oppMap[direction],
  });

  // Add inventory gap hint for dealers
  if (recipient.inventory && !recipient.inventory.includes(drug) && direction === 'down') {
    detail += ` You don't have any ${drug} — could be a buying opportunity.`;
  }

  return {
    type: direction === 'up' ? 'hot_sell' : 'cheap_buy',
    title: fillTemplate(template.title, {
      drug: capitalize(drug), city: formatCity(recipient.city), source, direction,
      status: statusMap[direction], qualifier,
    }),
    detail,
    modifier: isTruthful ? modifier : -modifier,
    extraData: { drug_type: drug, direction, is_truthful: isTruthful },
  };
}

// ── Cop Activity (same for criminals — warnings about heat) ──

function buildCopActivityIntel(
  city: string, source: string, connType: string, agent: any, isTruthful: boolean,
): IntelContent {
  const template = COP_ACTIVITY_TEMPLATES[Math.floor(Math.random() * COP_ACTIVITY_TEMPLATES.length)];
  const area = pick(AREAS);

  let targetHint = 'No names mentioned';
  if (agent && connType === 'cop') {
    const copState = getAgentState<CopState>(agent);
    if (copState.active_case_target && isTruthful) {
      targetHint = 'Someone specific is being watched';
    }
  }

  const qualifier = pick(QUALIFIERS_BAD);

  return {
    type: 'investigation_rumor',
    title: fillTemplate(template.title, { city: formatCity(city), area, source, target_hint: targetHint, qualifier }),
    detail: fillTemplate(template.detail, { city: formatCity(city), area, source, target_hint: targetHint, qualifier }),
    extraData: { area, cop_source: connType === 'cop' },
  };
}

// ── People Movement (persona-weighted: drug focus in rival intel) ──

function buildPeopleMovementIntel(
  recipient: IntelRecipient, source: string, connType: string, agent: any,
): IntelContent {
  const template = PEOPLE_MOVEMENT_TEMPLATES[Math.floor(Math.random() * PEOPLE_MOVEMENT_TEMPLATES.length)];
  const drug = pickDrugForRecipient(recipient);
  const qualifier = pick([...QUALIFIERS_GOOD, ...QUALIFIERS_BAD]);

  return {
    type: 'rival_movement',
    title: fillTemplate(template.title, { city: formatCity(recipient.city), area: formatCity(recipient.city), source, drug, qualifier }),
    detail: fillTemplate(template.detail, { city: formatCity(recipient.city), area: formatCity(recipient.city), source, drug, qualifier }),
  };
}

// ── Event Intel ──

function buildEventIntel(city: string, source: string, _connType: string): IntelContent {
  const template = EVENT_INTEL_TEMPLATES[Math.floor(Math.random() * EVENT_INTEL_TEMPLATES.length)];

  return {
    type: 'upcoming_event',
    title: fillTemplate(template.title, { city: formatCity(city), source }),
    detail: fillTemplate(template.detail, { city: formatCity(city), source }),
    modifier: 0.10 + Math.random() * 0.20,
  };
}

// ── Asset + Property ──

function buildAssetIntel(city: string, source: string): IntelContent {
  const assets = ['property', 'vehicle', 'business opportunity'];
  const asset = assets[Math.floor(Math.random() * assets.length)];

  return {
    type: 'asset_available',
    title: `${capitalize(asset)} opportunity in ${formatCity(city)}`,
    detail: `${source} mentioned a ${asset} deal in ${formatCity(city)}. Might be worth looking into.`,
  };
}

function buildPropertyIntel(city: string, source: string): IntelContent {
  const PROPERTY_TEMPLATES = [
    { title: 'Word on a spot in {city}', detail: '{source} says there\'s a warehouse going cheap on the east side of {city}. Ask your venue connections or a supplier about real estate.' },
    { title: 'Place for rent in {city}', detail: 'Heard about a spot for rent in {city}. Not the Ritz but it beats the street. Talk to a venue manager to get the details.' },
    { title: 'Apartment opening in {city}', detail: '{source} knows a guy who\'s looking for a tenant in {city}. Your lawyer might know someone who can set it up.' },
    { title: 'Cheap crash pad in {city}', detail: 'Word is there\'s a room opening up in {city}. Rough neighborhood but the price is right. Ask your supplier contacts about properties.' },
  ];
  const template = PROPERTY_TEMPLATES[Math.floor(Math.random() * PROPERTY_TEMPLATES.length)];

  return {
    type: 'property_listing',
    title: fillTemplate(template.title, { city: formatCity(city), source }),
    detail: fillTemplate(template.detail, { city: formatCity(city), source }),
  };
}

// ════════════════════════════════════════════════════════════
// AMBIENT INTEL ON ARRIVAL — called from travel system
// ════════════════════════════════════════════════════════════

/**
 * Generate ambient intel when an entity arrives in a new city.
 * Called from travel arrival handler.
 */
export async function generateArrivalIntel(
  entityId: string, entityType: 'player' | 'agent', city: string, role: string = 'player',
): Promise<void> {
  // Check cooldown
  const col = entityType === 'player' ? 'player_id' : 'agent_id';
  const cooldownCheck = await rawQuery<any>(
    `SELECT COUNT(*) as cnt FROM street_intel
     WHERE ${col} = ? AND source_ring = 'ambient' AND city = ?
     AND discovered_at > datetime('now', '-60 minutes')`,
    [entityId, city]
  );
  if ((cooldownCheck[0]?.cnt ?? 0) > 0) return;

  const allowedCategories = ROLE_INTEL_FILTER[role] ?? ROLE_INTEL_FILTER.player;
  const recipient: IntelRecipient = {
    id: entityId, entityType, role, city,
    ring: 'street', ringIdx: 0,
  };

  for (let i = 0; i < AMBIENT_INTEL.on_arrival_count; i++) {
    const cat = pick(AMBIENT_INTEL.categories.filter(c => allowedCategories.includes(c)));
    if (!cat) continue;

    const intel = buildAmbientIntel(cat, recipient);
    if (!intel) continue;

    const accuracy = AMBIENT_INTEL.accuracy_min + Math.random() * (AMBIENT_INTEL.accuracy_max - AMBIENT_INTEL.accuracy_min);
    const expiresAt = new Date(Date.now() + AMBIENT_INTEL.ttl_ticks * 30 * 1000);

    try {
      await storeIntel(recipient, {
        intel_category: cat,
        intel_type: intel.type,
        city,
        title: intel.title,
        detail: intel.detail,
        data: JSON.stringify({ source_type: 'ambient', is_truthful: true }),
        source_ring: 'ambient',
        accuracy,
        modifier_value: intel.modifier ?? null,
        expires_at: expiresAt,
      });
    } catch { /* non-fatal */ }
  }
}

// ════════════════════════════════════════════════════════════
// HEAT INTEL — real data-driven heat from player_city_heat
// ════════════════════════════════════════════════════════════

/**
 * Generate heat intel for an entity. Reads REAL heat values from DB.
 * - Players hear about their own heat (connection-gated, ring-thresholded)
 * - Higher-ring players hear about other hot players (strategic advantage)
 * - Cops hear about suspects with real heat values (target prioritization)
 * Returns number of intel items generated.
 */
async function generateHeatIntel(recipient: IntelRecipient, connections: any[]): Promise<number> {
  let generated = 0;

  // ── Dedup: don't spam heat intel ──
  const dedupCol = recipient.entityType === 'player' ? 'player_id' : 'agent_id';
  const recentHeat = await rawQuery<any>(
    `SELECT COUNT(*) as cnt FROM street_intel
     WHERE ${dedupCol} = ? AND intel_type LIKE 'heat_%'
     AND discovered_at > datetime('now', '-${Math.floor(HEAT_INTEL_DEDUP_MS / 60000)} minutes')`,
    [recipient.id]
  );
  if ((recentHeat[0]?.cnt ?? 0) >= 2) return 0;

  // ── Cops: hear about hot suspects (real data) ──
  if (recipient.role === 'cop') {
    return generateCopHeatIntel(recipient);
  }

  // ── Determine ring thresholds ──
  const thresholds = HEAT_INTEL_THRESHOLDS[recipient.ring] ?? HEAT_INTEL_THRESHOLDS.street;

  // ── Find connections that can relay heat intel ──
  const heatSources = connections.filter(conn => {
    const connType = conn.connection_type ?? 'buyer';
    const sourceConfig = HEAT_INTEL_SOURCES[connType];
    return sourceConfig && (sourceConfig.own || sourceConfig.others);
  });

  if (heatSources.length === 0) return 0;

  // Pick one connection to be the source for this tick
  const sourceConn = heatSources[Math.floor(Math.random() * heatSources.length)];
  const connType = sourceConn.connection_type ?? 'buyer';
  const sourceConfig = HEAT_INTEL_SOURCES[connType];
  const otherId = sourceConn.entity_a_id === recipient.id ? sourceConn.entity_b_id : sourceConn.entity_a_id;
  const sourceAgent = await Q.getAgent(otherId);
  const sourceName = sourceAgent?.name ?? 'a contact';

  // ── Own heat intel (players only) ──
  if (recipient.entityType === 'player' && sourceConfig?.own) {
    const ownHeat = await Q.getCityHeat(recipient.id, recipient.city);
    if (ownHeat >= thresholds.own_heat_min) {
      const severity = getHeatSeverity(ownHeat);
      const templates = OWN_HEAT_TEMPLATES[connType] ?? [];
      if (templates.length > 0) {
        const template = templates[Math.floor(Math.random() * templates.length)];
        const title = fillTemplate(template.title, {
          source: sourceName, city: formatCity(recipient.city),
          severity: severity.label, urgency: severity.urgency,
        });
        const detail = fillTemplate(template.detail, {
          source: sourceName, city: formatCity(recipient.city),
          severity: severity.label, urgency: severity.urgency,
        });

        const expiresAt = new Date(Date.now() + (INTEL_TTL.cop_activity ?? 48) * 30 * 1000);
        try {
          await storeIntel(recipient, {
            intel_category: 'cop_activity',
            intel_type: 'heat_own',
            city: recipient.city,
            title, detail,
            data: JSON.stringify({
              source_type: connType, source_name: sourceName,
              heat_type: 'own', heat_value: ownHeat, severity: severity.label,
              is_truthful: true,
            }),
            source_ring: 'network',
            accuracy: 0.85 + (ownHeat / 500), // higher heat = more obvious = more accurate
            modifier_value: null,
            expires_at: expiresAt,
          });
          generated++;
        } catch { /* non-fatal */ }
      }
    }
  }

  // ── Other players' heat intel (ring-gated) ──
  if (sourceConfig?.others && thresholds.max_other_targets > 0) {
    try {
      // Query real heat data for other players
      const scopeClause = thresholds.other_visibility === 'same_city'
        ? 'AND pch.city = ?'
        : '';
      const params: any[] = thresholds.other_visibility === 'same_city'
        ? [recipient.id, thresholds.other_heat_min, recipient.city]
        : [recipient.id, thresholds.other_heat_min];

      const hotPlayers = await rawQuery<any>(
        `SELECT pch.player_id, pch.city, pch.heat, p.street_name
         FROM player_city_heat pch
         JOIN players p ON p.id = pch.player_id
         WHERE pch.player_id != ?
         AND pch.heat >= ?
         AND p.status IN ('active', 'probation')
         ${scopeClause}
         ORDER BY pch.heat DESC
         LIMIT ?`,
        [...params, thresholds.max_other_targets]
      );

      for (const hot of hotPlayers) {
        if (generated >= 2) break; // cap per tick

        const severity = getHeatSeverity(hot.heat);
        const templates = OTHER_HEAT_TEMPLATES[connType] ?? [];
        if (templates.length === 0) continue;

        // Snitch intel may be false
        const isTruthful = connType === 'snitch' ? Math.random() > SNITCH_FALSE_INTEL_CHANCE : true;
        const template = templates[Math.floor(Math.random() * templates.length)];
        const targetCity = formatCity(hot.city);

        const title = fillTemplate(template.title, {
          source: sourceName, city: targetCity, severity: severity.label,
        });
        const detail = fillTemplate(template.detail, {
          source: sourceName, city: targetCity, severity: severity.label,
        });

        const expiresAt = new Date(Date.now() + (INTEL_TTL.cop_activity ?? 48) * 30 * 1000);
        try {
          await storeIntel(recipient, {
            intel_category: 'cop_activity',
            intel_type: 'heat_other',
            city: hot.city,
            title, detail,
            data: JSON.stringify({
              source_type: connType, source_name: sourceName,
              heat_type: 'other', heat_value: isTruthful ? hot.heat : Math.floor(Math.random() * 100),
              target_city: hot.city, severity: severity.label,
              is_truthful: isTruthful,
            }),
            source_ring: 'network',
            accuracy: isTruthful ? 0.70 : 0.35,
            modifier_value: null,
            expires_at: expiresAt,
          });
          generated++;
        } catch { /* non-fatal */ }
      }
    } catch { /* query failure non-fatal */ }
  }

  return generated;
}

/**
 * Cop-specific heat intel — cops see REAL suspect heat for target prioritization.
 * No connection needed — cops have institutional access.
 */
async function generateCopHeatIntel(recipient: IntelRecipient): Promise<number> {
  let generated = 0;

  try {
    // Find hottest players in cop's city
    const hotSuspects = await rawQuery<any>(
      `SELECT pch.player_id, pch.city, pch.heat, p.street_name
       FROM player_city_heat pch
       JOIN players p ON p.id = pch.player_id
       WHERE pch.city = ?
       AND pch.heat >= 30
       AND p.status IN ('active', 'probation')
       ORDER BY pch.heat DESC
       LIMIT 3`,
      [recipient.city]
    );

    for (const suspect of hotSuspects) {
      if (generated >= 2) break;

      const severity = getHeatSeverity(suspect.heat);
      const template = COP_HEAT_TEMPLATES[Math.floor(Math.random() * COP_HEAT_TEMPLATES.length)];

      const title = fillTemplate(template.title, {
        city: formatCity(suspect.city), severity: severity.label,
        heat_value: String(suspect.heat),
      });
      const detail = fillTemplate(template.detail, {
        city: formatCity(suspect.city), severity: severity.label,
        heat_value: String(suspect.heat),
      });

      const expiresAt = new Date(Date.now() + (INTEL_TTL.cop_activity ?? 48) * 30 * 1000);
      try {
        await storeIntel(recipient, {
          intel_category: 'people_movement',
          intel_type: 'heat_suspect',
          city: suspect.city,
          title, detail,
          data: JSON.stringify({
            heat_type: 'suspect', heat_value: suspect.heat,
            target_player_id: suspect.player_id, severity: severity.label,
            is_truthful: true,
          }),
          source_ring: 'institutional',
          accuracy: 0.90, // cops get accurate heat data
          modifier_value: null,
          expires_at: expiresAt,
        });
        generated++;
      } catch { /* non-fatal */ }
    }
  } catch { /* non-fatal */ }

  return generated;
}

/** Map a heat value to a severity label */
function getHeatSeverity(heat: number): { label: string; urgency: string } {
  for (const s of HEAT_SEVERITY) {
    if (heat >= s.min) return s;
  }
  return { label: 'cool', urgency: 'Nothing to worry about' };
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

/** Pick a drug weighted toward the recipient's focus */
function pickDrugForRecipient(recipient: IntelRecipient): string {
  if (recipient.drugFocus && Math.random() < DRUG_FOCUS_WEIGHT) {
    return recipient.drugFocus;
  }
  // Check inventory gaps — weight drugs they don't have
  if (recipient.inventory && recipient.inventory.length > 0 && Math.random() < 0.3) {
    const gaps = ALL_DRUGS.filter(d => !recipient.inventory!.includes(d));
    if (gaps.length > 0) return pick(gaps);
  }
  return pick(ALL_DRUGS);
}

/** Extract drug focus from agent state */
function getDrugFocusFromAgent(agent: any): string | undefined {
  try {
    const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};
    return state.drug_focus ?? agent.drug_inventory_type ?? undefined;
  } catch {
    return undefined;
  }
}

function pickWeightedCategory(categories: string[], timeBoosts: Record<string, number>): string | null {
  if (categories.length === 0) return null;
  const weights = categories.map(c => timeBoosts[c] ?? 1.0);
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  if (totalWeight <= 0) return categories[0];

  let roll = Math.random() * totalWeight;
  for (let i = 0; i < categories.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return categories[i];
  }
  return categories[categories.length - 1];
}

function fillTemplate(template: string, vars: Record<string, string>): string {
  let result = template;
  for (const [key, val] of Object.entries(vars)) {
    result = result.replace(new RegExp(`\\{${key}\\}`, 'g'), val);
  }
  return result;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function pick(arr: string[]): string {
  return arr[Math.floor(Math.random() * arr.length)];
}

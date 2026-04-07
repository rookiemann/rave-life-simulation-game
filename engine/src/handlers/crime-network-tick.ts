/**
 * Crime Network Tick — Proactive org behavior, Ear-driven business intel,
 * inter-org rivalry, attention-driven player approaches, tribute enforcement,
 * protection delivery.
 *
 * Runs every 15 lifecycle ticks (~7.5 min).
 *
 * Crime networks are the COUNTERBALANCE to the cop system:
 *   Cops: heat → surveillance → case → arrest (defensive pressure)
 *   Syndicates: attention → approach → offer → demand → threat (double-edged)
 */

import * as Q from '../db/queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { randomUUID } from 'crypto';
import {
  ATTENTION, APPROACH_RULES, TRIBUTE, CRIME_NETWORK_TICK,
  SAME_CITY_PRESSURE, ORG_SMS, SUCCESSION,
  DISPOSITION, SYNDICATE_OFFENSIVE, BUYER_DEMAND, ECONOMIC_HELPER,
  type OrgRank,
} from '../config/crime-networks.js';
import type { DispositionLevel } from '../db/models.js';
import { generatePlaceDialogue, type PlaceChatContext } from '../engine/place-chat.js';

// ════════════════════════════════════════════════════════════
// TICK LOGGING
// ════════════════════════════════════════════════════════════

const cnLog = {
  earScans: 0,
  approachesMade: 0,
  tributeDemands: 0,
  protectionDelivered: 0,
  rivalryEvents: 0,
  attentionUpdates: 0,
  dispositionChanges: 0,
  offensiveActions: 0,
  buyerRequests: 0,
  economicUpdates: 0,
  significantEvents: [] as string[],
};

function resetLog() {
  cnLog.earScans = 0;
  cnLog.approachesMade = 0;
  cnLog.tributeDemands = 0;
  cnLog.protectionDelivered = 0;
  cnLog.rivalryEvents = 0;
  cnLog.attentionUpdates = 0;
  cnLog.dispositionChanges = 0;
  cnLog.offensiveActions = 0;
  cnLog.buyerRequests = 0;
  cnLog.economicUpdates = 0;
  cnLog.significantEvents = [];
}

// ════════════════════════════════════════════════════════════
// MAIN TICK
// ════════════════════════════════════════════════════════════

export async function processCrimeNetworkTick(): Promise<void> {
  resetLog();

  try {
    await processAttentionDecay();
    await processDispositionEvaluation();
    await processEarScan();
    await processPlayerApproaches();
    await processProactiveCrossCityIntros();
    await processTributeEnforcement();
    await processProtectionDelivery();
    await processInterOrgRivalry();
    await processPatternResponse();
    await processSyndicateOffensive();
    await processConflictCooling();
    await processEconomicHelper();
    await processBuyerDemand();
  } catch (err: any) {
    console.error('[crime-network] Tick failed:', err.message);
  }

  // Summary log
  const parts: string[] = [];
  if (cnLog.earScans > 0) parts.push(`${cnLog.earScans} ear scans`);
  if (cnLog.approachesMade > 0) parts.push(`${cnLog.approachesMade} approaches`);
  if (cnLog.tributeDemands > 0) parts.push(`${cnLog.tributeDemands} tribute demands`);
  if (cnLog.protectionDelivered > 0) parts.push(`${cnLog.protectionDelivered} protections`);
  if (cnLog.rivalryEvents > 0) parts.push(`${cnLog.rivalryEvents} rivalry events`);
  if (cnLog.attentionUpdates > 0) parts.push(`${cnLog.attentionUpdates} attention updates`);
  if (cnLog.dispositionChanges > 0) parts.push(`${cnLog.dispositionChanges} disposition changes`);
  if (cnLog.offensiveActions > 0) parts.push(`${cnLog.offensiveActions} offensive actions`);
  if (cnLog.buyerRequests > 0) parts.push(`${cnLog.buyerRequests} buyer requests`);
  if (cnLog.economicUpdates > 0) parts.push(`${cnLog.economicUpdates} econ updates`);
  const sig = cnLog.significantEvents.length > 0 ? ` | ${cnLog.significantEvents.join(', ')}` : '';
  console.log(`[crime-network] ${parts.length > 0 ? parts.join(', ') : 'no activity'}${sig}`);

  // ── Push to simLogger for JSONL capture ──
  try {
    const { simLogger } = await import('../sim/sim-logger.js');
    simLogger.tickCounters.orgApproaches += cnLog.approachesMade;
    simLogger.tickCounters.orgTributeDemands += cnLog.tributeDemands;
    simLogger.tickCounters.orgDispositionChanges += cnLog.dispositionChanges;
    simLogger.tickCounters.orgRivalryEvents += cnLog.rivalryEvents;
    simLogger.tickCounters.orgOffensiveActions += cnLog.offensiveActions;
    simLogger.tickCounters.orgBuyerDemands += cnLog.buyerRequests;
    simLogger.logCrimeNetworkSummary({
      playersScanned: cnLog.attentionUpdates,
      attentionDecays: cnLog.attentionUpdates,
      dispositionsEvaluated: cnLog.dispositionChanges,
      approachesMade: cnLog.approachesMade,
      tributeActions: cnLog.tributeDemands,
      protectionDelivered: cnLog.protectionDelivered,
      rivalryEvents: cnLog.rivalryEvents,
      offensiveActions: cnLog.offensiveActions,
      buyerDemands: cnLog.buyerRequests,
    });
    for (const evt of cnLog.significantEvents) {
      simLogger.log('crime-network', { type: 'significant_event', detail: evt });
    }
  } catch { /* simLogger may not be initialized */ }
}

// ════════════════════════════════════════════════════════════
// ATTENTION DECAY
// ════════════════════════════════════════════════════════════

async function processAttentionDecay(): Promise<void> {
  // Decay attention for all players
  // Inactive players decay -1/tick, players who left city decay -3/tick
  try {
    const rows = await rawQuery<any>(
      `SELECT poa.*, p.city as player_city, o.city as org_city
       FROM player_org_attention poa
       JOIN players p ON p.id = poa.player_id
       JOIN organizations o ON o.id = poa.org_id
       WHERE poa.attention_level > 0`
    );

    for (const row of rows) {
      let decay: number = ATTENTION.decay.inactive_per_tick;
      if (row.player_city !== row.org_city) {
        decay = ATTENTION.decay.left_city_per_tick;
      }
      if (row.tribute_status === 'paying') {
        decay += ATTENTION.decay.paid_tribute_bonus; // slower decay
      }

      const newLevel = Math.max(0, row.attention_level + decay);
      if (Math.abs(newLevel - row.attention_level) > 0.01) {
        await rawQuery(
          `UPDATE player_org_attention SET attention_level = ? WHERE id = ?`,
          [newLevel, row.id]
        );
        cnLog.attentionUpdates++;
      }
    }
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// EAR SCAN — orgs read Ear intel to find prospects
// ════════════════════════════════════════════════════════════

async function processEarScan(): Promise<void> {
  try {
    const orgs = await rawQuery<any>(
      `SELECT * FROM organizations WHERE status = 'active'`
    );

    for (const org of orgs) {
      // Check recent Ear intel mentions in the org's city
      const recentIntel = await rawQuery<any>(
        `SELECT * FROM street_intel
         WHERE city = ? AND category IN ('drug_market', 'people_movement')
         AND created_at > datetime('now', '-30 minutes')
         LIMIT 10`,
        [org.city]
      );

      if (recentIntel.length === 0) continue;
      cnLog.earScans++;

      // Find players mentioned in intel (players active in this city)
      const players = await rawQuery<any>(
        `SELECT p.* FROM players p
         WHERE p.city = ? AND p.is_alive = 1 AND p.status = 'active'
         AND (p.player_role IS NULL OR p.player_role = 'human')`,
        [org.city]
      );

      for (const player of players) {
        // Boost attention based on Ear intel
        await adjustOrgAttention(
          player.id,
          org.id,
          CRIME_NETWORK_TICK.ear_scan.attention_boost_per_intel
        );
      }
    }
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// PLAYER APPROACHES — rank-appropriate org members approach players
// ════════════════════════════════════════════════════════════

async function processPlayerApproaches(): Promise<void> {
  try {
    // Get all attention records above street_approach threshold
    const attentionRows = await rawQuery<any>(
      `SELECT poa.*, p.city as player_city, p.player_mode, p.heat as player_heat,
              p.street_name, o.city as org_city, o.name as org_name,
              o.short_name as org_short_name
       FROM player_org_attention poa
       JOIN players p ON p.id = poa.player_id
       JOIN organizations o ON o.id = poa.org_id
       WHERE poa.attention_level >= ?
       AND p.is_alive = 1 AND p.status = 'active'
       AND p.city = o.city`,
      [ATTENTION.thresholds.street_approach]
    );

    for (const row of attentionRows) {
      const attention = row.attention_level;
      const disposition: DispositionLevel = row.disposition ?? 'unknown';
      const now = Date.now();

      // Don't approach hostile/war players — they get offensive actions instead
      if (disposition === 'hostile' || disposition === 'war' || disposition === 'suspicious') continue;

      // Determine which rank should approach based on disposition
      let approachRank: OrgRank;
      if (disposition === 'trusted' || attention >= ATTENTION.thresholds.boss_attention) {
        approachRank = 'lieutenant'; // boss sends lieutenant for trusted players
      } else if (disposition === 'respected' || attention >= ATTENTION.thresholds.lieutenant_reach) {
        approachRank = 'lieutenant';
      } else if (disposition === 'tolerated' || attention >= ATTENTION.thresholds.captain_notice) {
        approachRank = 'captain';
      } else {
        approachRank = 'soldier';
      }

      // Check cooldown
      const cooldown = (ATTENTION.approach_cooldown[approachRank] ?? 60) * 30_000; // ticks to ms
      if (row.last_approach_tick && (now - row.last_approach_tick) < cooldown) continue;

      // Mode multiplier
      const modeMult = row.player_mode === 'party'
        ? APPROACH_RULES.mode_multiplier.party
        : APPROACH_RULES.mode_multiplier.business;

      // High heat check — orgs avoid hot players
      if (row.player_heat > APPROACH_RULES.high_heat_threshold) {
        if (Math.random() > APPROACH_RULES.high_heat_approach_mult * modeMult) continue;
      }

      // Roll approach chance (not every tick)
      // Sympathy boost — victims of offensive actions get more connection opportunities
      let sympathyMult = 1.0;
      try {
        const pRows = await rawQuery<any>(
          `SELECT sympathy_score, sympathy_expires_at FROM players WHERE id = ?`,
          [row.player_id]
        );
        if (pRows.length > 0 && pRows[0].sympathy_score > 0 &&
            (!pRows[0].sympathy_expires_at || new Date(pRows[0].sympathy_expires_at) > new Date())) {
          sympathyMult = 1.5; // 50% more likely to get approached
        }
      } catch { /* best effort */ }
      if (Math.random() > 0.15 * modeMult * sympathyMult) continue;

      // Find an org agent of the right rank
      const orgAgent = await findOrgAgentByRank(row.org_id, approachRank, row.org_city);
      if (!orgAgent) continue;

      // Check if player is at a public location — use place chat + SMS follow-up
      let usedPlaceChat = false;
      try {
        const playerRows = await rawQuery<any>(
          `SELECT current_location_type, current_location_id FROM players WHERE id = ?`,
          [row.player_id]
        );
        const locType = playerRows[0]?.current_location_type ?? 'street';
        if (locType !== 'stash_house') {
          // Public location — generate face-to-face dialogue
          const agentState = parseJsonSafe(orgAgent.agent_state);
          const locName = locType === 'street' ? `Streets of ${row.org_city}` : locType;
          const dialogue = await generatePlaceDialogue(
            {
              id: orgAgent.id, name: orgAgent.name, type: 'agent',
              agentType: orgAgent.agent_type,
              personality: orgAgent.personality_summary ?? undefined,
              role: agentState?.org_rank ?? approachRank,
            },
            { id: row.player_id, name: row.street_name ?? 'player', type: 'player' },
            {
              city: row.org_city,
              locationType: locType,
              locationName: locName,
              contextTag: 'org_approach',
              situation: `You represent ${row.org_name}. Approach this dealer about working together.`,
            },
          );
          await Q.createPlaceMessage({
            city: row.org_city,
            locationType: locType,
            locationId: playerRows[0]?.current_location_id ?? null,
            senderId: orgAgent.id,
            senderType: 'agent',
            senderName: orgAgent.name,
            content: dialogue,
            contextTag: 'org_approach',
            ttlMinutes: 30,
          });
          usedPlaceChat = true;
        }
      } catch { /* place chat is non-critical, fall through to SMS */ }

      // Send SMS (always — follow-up if place chat, primary if private location)
      const drugFocus = parseJsonSafe(orgAgent.agent_state)?.drug_focus ?? 'product';
      if (usedPlaceChat) {
        try { await Q.sendMessage(orgAgent.id, 'agent', row.player_id, 'player', 'Think about what I said. You know where to find us.'); } catch {}
      } else {
        await sendApproachSMS(orgAgent, row.player_id, approachRank, row.org_city, drugFocus);
      }

      // Update last approach
      await rawQuery(
        `UPDATE player_org_attention SET last_approach_tick = ?, last_approach_rank = ? WHERE id = ?`,
        [now, approachRank, row.id]
      );

      cnLog.approachesMade++;

      // Create bilateral memory
      try {
        const { createMemory } = await import('../services/memory-service.js');
        await createMemory({
          entityId: orgAgent.id,
          entityType: 'agent',
          targetId: row.player_id,
          eventType: 'org_approach',
          content: `Approached player ${row.street_name ?? 'unknown'} on behalf of ${row.org_name}. Attention level: ${attention.toFixed(0)}.`,
          emotionalWeight: 'neutral',
          importance: 4,
          city: row.org_city,
        });
      } catch { /* non-critical */ }
    }
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// PROACTIVE CROSS-CITY INTRODUCTIONS
// ════════════════════════════════════════════════════════════

async function processProactiveCrossCityIntros(): Promise<void> {
  try {
    const { ORG_INTRODUCTIONS } = await import('../engine/org-introductions.js');

    // Find players with attention >= 70 AND disposition = trusted (cross-city intros are a trust reward)
    const highAttention = await rawQuery<any>(
      `SELECT poa.*, p.street_name, p.city as player_city, o.id as org_id, o.name as org_name
       FROM player_org_attention poa
       JOIN players p ON p.id = poa.player_id
       JOIN organizations o ON o.id = poa.org_id
       WHERE poa.attention_level >= ?
       AND poa.disposition = 'trusted'
       AND p.is_alive = 1 AND p.status = 'active'`,
      [ORG_INTRODUCTIONS.proactive_offer_attention],
    );

    for (const row of highAttention) {
      // Roll chance
      if (Math.random() > ORG_INTRODUCTIONS.proactive_offer_chance) continue;

      // Check if player already has connections in other cities where the org operates
      const orgCities = await rawQuery<any>(
        `SELECT DISTINCT city FROM agents
         WHERE status = 'active' AND JSON_EXTRACT(agent_state, '$.org_id') = ?
         AND city != ?`,
        [row.org_id, row.player_city],
      );

      if (orgCities.length === 0) continue;

      // Check if player already has connections in those cities
      const playerConns = await rawQuery<any>(
        `SELECT DISTINCT dc.city FROM drug_connections dc
         WHERE dc.player_id = ? AND dc.status = 'active'`,
        [row.player_id],
      );
      const connCities = new Set(playerConns.map((c: any) => c.city));

      // Find a city where the player has NO connections
      const uncovered = orgCities.filter((c: any) => !connCities.has(c.city));
      if (uncovered.length === 0) continue;

      const targetCity = uncovered[Math.floor(Math.random() * uncovered.length)].city;

      // Find org agent in player's city to send the message
      const localAgent = await rawQuery<any>(
        `SELECT id, name FROM agents
         WHERE city = ? AND status = 'active'
         AND JSON_EXTRACT(agent_state, '$.org_id') = ?
         LIMIT 1`,
        [row.player_city, row.org_id],
      );
      if (localAgent.length === 0) continue;

      // Send proactive offer SMS
      const cityName = targetCity.split('_').map((w: string) => w[0].toUpperCase() + w.slice(1)).join(' ');
      try {
        await Q.sendMessage(localAgent[0].id, 'agent', row.player_id, 'player',
          `You've been solid. My people in ${cityName} could use someone like you. Say the word and I'll make an introduction.`);
      } catch {}

      cnLog.significantEvents.push(`proactive intro offer to ${row.street_name} for ${cityName}`);
    }
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// TRIBUTE ENFORCEMENT
// ════════════════════════════════════════════════════════════

async function processTributeEnforcement(): Promise<void> {
  try {
    // Find players with attention > lieutenant_reach who aren't paying tribute
    const delinquent = await rawQuery<any>(
      `SELECT poa.*, p.street_name, o.name as org_name, o.tribute_rate,
              o.short_name as org_short_name
       FROM player_org_attention poa
       JOIN players p ON p.id = poa.player_id
       JOIN organizations o ON o.id = poa.org_id
       WHERE poa.attention_level >= ?
       AND poa.tribute_status IN ('none', 'refused', 'delinquent')
       AND p.is_alive = 1 AND p.status = 'active'`,
      [ATTENTION.thresholds.lieutenant_reach]
    );

    for (const row of delinquent) {
      // Only send demands occasionally (10% per tick)
      if (Math.random() > 0.10) continue;

      const rate = row.tribute_rate ?? 10;

      // Find a captain or lieutenant to send the demand
      const enforcer = await findOrgAgentByRank(row.org_id, 'captain', null);
      if (!enforcer) continue;

      // Send tribute demand SMS
      const template = pickRandom(ORG_SMS.tribute_demand);
      const msg = template
        .replace('{rate}', rate.toFixed(0));

      try {
        await Q.sendMessage(enforcer.id, 'agent', row.player_id, 'player', msg);
      } catch { /* best effort */ }

      // Update tribute status
      if (row.tribute_status === 'none') {
        await rawQuery(
          `UPDATE player_org_attention SET tribute_status = 'offered', tribute_rate = ? WHERE id = ?`,
          [rate, row.id]
        );
      }

      cnLog.tributeDemands++;

      // Escalation: if refused and attention > 70, send warning
      if (row.tribute_status === 'refused' && row.attention_level >= ATTENTION.thresholds.boss_attention) {
        const warning = pickRandom(ORG_SMS.tribute_warning);
        try {
          await Q.sendMessage(enforcer.id, 'agent', row.player_id, 'player', warning);
        } catch { /* best effort */ }

        cnLog.significantEvents.push(`tribute escalation for ${row.street_name ?? 'player'} in ${row.org_short_name}`);
      }

      // Ultimate escalation: cut supply at 85+
      if (row.attention_level >= ATTENTION.thresholds.alignment_required && row.tribute_status === 'refused') {
        await cutOrgSupply(row.player_id, row.org_id, enforcer.id);
      }
    }
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// PROTECTION DELIVERY
// ════════════════════════════════════════════════════════════

async function processProtectionDelivery(): Promise<void> {
  try {
    // Players paying tribute get protection benefits
    const protected_ = await rawQuery<any>(
      `SELECT poa.*, p.city as player_city, o.city as org_city
       FROM player_org_attention poa
       JOIN players p ON p.id = poa.player_id
       JOIN organizations o ON o.id = poa.org_id
       WHERE poa.protection_active = 1
       AND p.is_alive = 1 AND p.status = 'active'`
    );

    for (const row of protected_) {
      cnLog.protectionDelivered++;

      // Cop intel sharing — 20% chance per tick to share cop activity
      if (TRIBUTE.protection.cop_intel_sharing && Math.random() < CRIME_NETWORK_TICK.ear_scan.cop_warning_chance) {
        // Check if there are active cop cases in this city
        const copCases = await rawQuery<any>(
          `SELECT a.* FROM agents a
           WHERE a.agent_type = 'cop' AND a.city = ? AND a.status = 'active'
           AND JSON_EXTRACT(a.agent_state, '$.active_case_target') = ?
           LIMIT 1`,
          [row.player_city, row.player_id]
        );

        if (copCases.length > 0) {
          // Find a captain to warn the player
          const warner = await findOrgAgentByRank(row.org_id, 'captain', row.player_city);
          if (warner) {
            const msg = pickRandom(ORG_SMS.cop_intel)
              .replace('{area}', row.player_city);
            try {
              await Q.sendMessage(warner.id, 'agent', row.player_id, 'player', msg);
            } catch { /* best effort */ }
          }
        }
      }
    }
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// INTER-ORG RIVALRY
// ════════════════════════════════════════════════════════════

async function processInterOrgRivalry(): Promise<void> {
  try {
    const orgs = await rawQuery<any>(
      `SELECT * FROM organizations WHERE status = 'active'`
    );

    // Find rival pairs in the same city
    for (const org of orgs) {
      if (!org.rival_orgs) continue;

      let rivals: string[];
      try { rivals = JSON.parse(org.rival_orgs); } catch { continue; }

      for (const rivalShortName of rivals) {
        // Only process each pair once (lower id goes first)
        const rival = orgs.find((o: any) => o.short_name === rivalShortName);
        if (!rival || rival.id <= org.id) continue;

        // Roll conflict chance
        if (Math.random() > CRIME_NETWORK_TICK.rivalry.conflict_chance) continue;

        // Determine outcome
        const roll = Math.random();
        const outcomes = CRIME_NETWORK_TICK.rivalry.outcomes;
        let event: string;

        if (roll < outcomes.price_war) {
          event = 'price_war';
          cnLog.significantEvents.push(`price war: ${org.short_name} vs ${rival.short_name}`);
        } else if (roll < outcomes.price_war + outcomes.territory_grab) {
          event = 'territory_grab';
          // Winner is the higher power_score org
          const winner = (org.power_score ?? 100) >= (rival.power_score ?? 100) ? org : rival;
          const loser = winner === org ? rival : org;
          await rawQuery(
            `UPDATE organizations SET territory_pct = MIN(100, territory_pct + 5) WHERE id = ?`,
            [winner.id]
          );
          await rawQuery(
            `UPDATE organizations SET territory_pct = MAX(0, territory_pct - 5) WHERE id = ?`,
            [loser.id]
          );
          cnLog.significantEvents.push(`territory grab: ${winner.short_name} takes from ${loser.short_name}`);
        } else if (roll < outcomes.price_war + outcomes.territory_grab + outcomes.assassination) {
          event = 'assassination_attempt';
          // Assassination attempt on rival boss — 20% success
          if (Math.random() < 0.20) {
            cnLog.significantEvents.push(`assassination: ${org.short_name} hit on ${rival.short_name} boss`);
            // Dispatch event for event-processor to handle
            try {
              await Q.dispatchEvent('org.boss_killed', {
                org_id: rival.id,
                killer_org_id: org.id,
                city: rival.city,
              }, { energy: 0.8 });
            } catch { /* best effort */ }
          }
        } else {
          event = 'truce';
          cnLog.significantEvents.push(`truce: ${org.short_name} and ${rival.short_name}`);
        }

        cnLog.rivalryEvents++;
      }
    }
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

/** Adjust player_org_attention, creating row if needed */
export async function adjustOrgAttention(
  playerId: string,
  orgId: string,
  delta: number,
): Promise<number> {
  try {
    // Upsert attention row
    const existing = await rawQuery<any>(
      `SELECT * FROM player_org_attention WHERE player_id = ? AND org_id = ?`,
      [playerId, orgId]
    );

    if (existing.length > 0) {
      const newLevel = Math.max(0, Math.min(100, existing[0].attention_level + delta));
      await rawQuery(
        `UPDATE player_org_attention SET attention_level = ? WHERE id = ?`,
        [newLevel, existing[0].id]
      );
      return newLevel;
    } else {
      const newLevel = Math.max(0, Math.min(100, delta));
      await rawQuery(
        `INSERT INTO player_org_attention (id, player_id, org_id, attention_level)
         VALUES (?, ?, ?, ?)`,
        [randomUUID(), playerId, orgId, newLevel]
      );
      return newLevel;
    }
  } catch {
    return 0;
  }
}

/** Find an org agent with the given rank (or closest available) */
async function findOrgAgentByRank(
  orgId: string,
  preferredRank: OrgRank,
  city: string | null,
): Promise<any | null> {
  const rankOrder: OrgRank[] = ['boss', 'underboss', 'lieutenant', 'captain', 'soldier'];
  const startIdx = rankOrder.indexOf(preferredRank);
  if (startIdx === -1) return null;

  // Try preferred rank first, then adjacent ranks
  const tryOrder = [preferredRank];
  for (let i = 1; i <= 2; i++) {
    if (startIdx + i < rankOrder.length) tryOrder.push(rankOrder[startIdx + i]);
    if (startIdx - i >= 0) tryOrder.push(rankOrder[startIdx - i]);
  }

  for (const rank of tryOrder) {
    const cityClause = city ? 'AND a.city = ?' : '';
    const params: any[] = [orgId, rank];
    if (city) params.push(city);

    const agents = await rawQuery<any>(
      `SELECT a.* FROM agents a
       WHERE a.org_id = ? AND a.status = 'active'
       AND JSON_EXTRACT(a.agent_state, '$.org_rank') = ?
       ${cityClause}
       ORDER BY RANDOM() LIMIT 1`,
      params
    );

    if (agents.length > 0) return agents[0];
  }

  return null;
}

/** Send approach SMS based on rank */
async function sendApproachSMS(
  agent: any,
  playerId: string,
  rank: OrgRank,
  city: string,
  drugFocus: string,
): Promise<void> {
  let templates: readonly string[];
  switch (rank) {
    case 'soldier': templates = ORG_SMS.soldier_approach; break;
    case 'captain': templates = ORG_SMS.captain_approach; break;
    case 'lieutenant': templates = ORG_SMS.lieutenant_approach; break;
    case 'boss':
    case 'underboss': templates = ORG_SMS.boss_approach; break;
    default: templates = ORG_SMS.soldier_approach;
  }

  const msg = pickRandom(templates)
    .replace('{drug}', drugFocus)
    .replace('{city}', city);

  try {
    await Q.sendMessage(agent.id, 'agent', playerId, 'player', msg);
  } catch { /* best effort */ }
}

/** Cut supply from an org to a player */
async function cutOrgSupply(
  playerId: string,
  orgId: string,
  enforcerId: string,
): Promise<void> {
  try {
    // Find and burn all drug_connections from this org's agents
    const orgAgents = await rawQuery<any>(
      `SELECT id FROM agents WHERE org_id = ? AND status = 'active'`,
      [orgId]
    );
    const agentIds = orgAgents.map((a: any) => a.id);

    if (agentIds.length > 0) {
      const placeholders = agentIds.map(() => '?').join(',');
      await rawQuery(
        `UPDATE drug_connections SET status = 'burned'
         WHERE player_id = ? AND agent_id IN (${placeholders}) AND status = 'active'`,
        [playerId, ...agentIds]
      );
    }

    // Send cut SMS
    const msg = pickRandom(ORG_SMS.supply_cut).replace('{city}', '');
    await Q.sendMessage(enforcerId, 'agent', playerId, 'player', msg);

    cnLog.significantEvents.push(`supply cut for player from org`);
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// DISPOSITION EVALUATION — map score to label, detect transitions
// ════════════════════════════════════════════════════════════

async function processDispositionEvaluation(): Promise<void> {
  try {
    const rows = await rawQuery<any>(
      `SELECT poa.*, p.street_name, o.name as org_name, o.short_name as org_short_name
       FROM player_org_attention poa
       JOIN players p ON p.id = poa.player_id
       JOIN organizations o ON o.id = poa.org_id
       WHERE p.is_alive = 1`
    );

    for (const row of rows) {
      let score = Number(row.disposition_score ?? 0);

      // Apply time decay toward 0
      if (score > 0.1) {
        score += DISPOSITION.score_effects.time_decay_per_tick;
      } else if (score < -0.1) {
        score -= DISPOSITION.score_effects.time_decay_per_tick; // moves toward 0
      }

      // Map score to disposition label
      const newDisposition = scoreToDisposition(score);
      const oldDisposition: DispositionLevel = row.disposition ?? 'unknown';

      const updates: string[] = ['disposition_score = ?'];
      const params: any[] = [score];

      if (newDisposition !== oldDisposition) {
        updates.push('disposition = ?');
        params.push(newDisposition);
        cnLog.dispositionChanges++;

        // Transition SMS
        await sendDispositionTransitionSMS(row, oldDisposition, newDisposition);
      }

      params.push(row.id);
      await rawQuery(
        `UPDATE player_org_attention SET ${updates.join(', ')} WHERE id = ?`,
        params
      );
    }
  } catch { /* best effort */ }
}

/** Map disposition score to a label */
function scoreToDisposition(score: number): DispositionLevel {
  const t = DISPOSITION.thresholds;
  if (score <= t.hostile_war) return 'war';
  if (score <= t.hostile) return 'hostile';
  if (score <= t.suspicious) return 'suspicious';
  if (score < t.noticed) return 'unknown';
  if (score < t.tolerated) return 'noticed';
  if (score < t.respected) return 'tolerated';
  if (score < t.trusted) return 'respected';
  return 'trusted';
}

/** Send SMS on disposition transition */
async function sendDispositionTransitionSMS(
  row: any,
  oldDisp: DispositionLevel,
  newDisp: DispositionLevel,
): Promise<void> {
  try {
    const orgAgent = await findOrgAgentByRank(row.org_id, 'captain', null);
    if (!orgAgent) return;

    let templates: readonly string[] | undefined;

    // Positive transitions
    if ((newDisp === 'respected' || newDisp === 'trusted') &&
        (oldDisp !== 'respected' && oldDisp !== 'trusted')) {
      templates = ORG_SMS.disposition_respect;
    }
    // Negative transitions
    else if (newDisp === 'suspicious' && oldDisp !== 'suspicious' && oldDisp !== 'hostile' && oldDisp !== 'war') {
      templates = ORG_SMS.disposition_warning;
    }
    else if ((newDisp === 'hostile' || newDisp === 'war') && oldDisp !== 'hostile' && oldDisp !== 'war') {
      templates = ORG_SMS.disposition_hostile;
    }

    if (templates) {
      const msg = pickRandom(templates);
      await Q.sendMessage(orgAgent.id, 'agent', row.player_id, 'player', msg);
      cnLog.significantEvents.push(`disposition ${oldDisp}→${newDisp} for ${row.street_name ?? 'player'} in ${row.org_short_name}`);
    }
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// PATTERN RESPONSE — aggregate trade patterns, escalate/reward
// ════════════════════════════════════════════════════════════

async function processPatternResponse(): Promise<void> {
  try {
    // Get attention rows with counts
    const rows = await rawQuery<any>(
      `SELECT poa.*, p.street_name, o.short_name as org_short_name
       FROM player_org_attention poa
       JOIN players p ON p.id = poa.player_id
       JOIN organizations o ON o.id = poa.org_id
       WHERE p.is_alive = 1
       AND (poa.encroachment_count > 0 OR poa.distribution_count > 0)`
    );

    for (const row of rows) {
      const encroach = row.encroachment_count ?? 0;
      const distrib = row.distribution_count ?? 0;

      // Heavy encroachment + not yet suspicious → escalate
      if (encroach > 5 && (row.disposition === 'unknown' || row.disposition === 'noticed')) {
        await adjustDispositionScore(row.player_id, row.org_id, -10);
        cnLog.significantEvents.push(`encroachment escalation for ${row.street_name ?? 'player'} in ${row.org_short_name}`);
      }

      // Good distribution + at least noticed → boost toward respected
      if (distrib > 10 && row.disposition !== 'unknown') {
        await adjustDispositionScore(row.player_id, row.org_id, 5);
      }
    }
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// SYNDICATE OFFENSIVE — hostile org actions against players
// ════════════════════════════════════════════════════════════

async function processSyndicateOffensive(): Promise<void> {
  try {
    const hostileRows = await rawQuery<any>(
      `SELECT poa.*, p.street_name, p.city as player_city, p.cash_dirty,
              o.name as org_name, o.short_name as org_short_name
       FROM player_org_attention poa
       JOIN players p ON p.id = poa.player_id
       JOIN organizations o ON o.id = poa.org_id
       WHERE poa.disposition IN ('suspicious', 'hostile', 'war')
       AND p.is_alive = 1 AND p.status = 'active'`
    );

    for (const row of hostileRows) {
      const score = Number(row.disposition_score ?? 0);
      const now = Date.now();

      // Cooldown check (2 hours minimum between offensive actions)
      if (row.last_offense_at) {
        const cooldown = 120 * 30_000; // 120 ticks * 30s
        if (now - new Date(row.last_offense_at).getTime() < cooldown) continue;
      }

      // Only 10% chance per tick to act
      if (Math.random() > 0.10) continue;

      const enforcer = await findOrgAgentByRank(row.org_id, 'captain', row.player_city);
      if (!enforcer) continue;

      const actions = SYNDICATE_OFFENSIVE.actions;

      // Determine action based on disposition score
      if (score <= actions.order_hit.disposition_min && row.disposition === 'war') {
        // Order hit — 15% success
        if (Math.random() < actions.order_hit.death_chance) {
          // Dispatch death event
          try {
            await Q.dispatchEvent('player.hit_ordered', {
              player_id: row.player_id,
              org_id: row.org_id,
              source: 'syndicate_war',
            }, { targetPlayerId: row.player_id, energy: 0.9 });
          } catch { /* best effort */ }
          cnLog.significantEvents.push(`hit ordered on ${row.street_name ?? 'player'} by ${row.org_short_name}`);
        }
        const msg = pickRandom(ORG_SMS.hit_ordered);
        try { await Q.sendMessage(enforcer.id, 'agent', row.player_id, 'player', msg); } catch {}
        await updateOffenseStatus(row.id, 'war', now);
        cnLog.offensiveActions++;
      } else if (score <= actions.send_muscle.disposition_min) {
        // Send muscle — lose 10% dirty cash, +5 heat
        const cashLoss = Math.round(row.cash_dirty * actions.send_muscle.cash_loss_pct);
        if (cashLoss > 0) {
          await Q.adjustCash(row.player_id, -cashLoss, 0);
        }
        await Q.adjustHeat(row.player_id, actions.send_muscle.heat_gain);
        const msg = pickRandom(ORG_SMS.muscle_sent);
        try { await Q.sendMessage(enforcer.id, 'agent', row.player_id, 'player', msg); } catch {}
        await updateOffenseStatus(row.id, 'targeted', now);
        cnLog.offensiveActions++;
        cnLog.significantEvents.push(`muscle sent to ${row.street_name ?? 'player'} by ${row.org_short_name} (-$${cashLoss})`);
      } else if (score <= actions.cut_supply.disposition_min) {
        // Cut supply
        await cutOrgSupply(row.player_id, row.org_id, enforcer.id);
        await updateOffenseStatus(row.id, 'targeted', now);
        cnLog.offensiveActions++;
      } else if (score <= actions.warn.disposition_min) {
        // Warning — place chat if at public location, always SMS
        try {
          const pLoc = await rawQuery<any>(
            `SELECT current_location_type, current_location_id, city FROM players WHERE id = ?`,
            [row.player_id]
          );
          const lt = pLoc[0]?.current_location_type ?? 'street';
          if (lt !== 'stash_house') {
            const threat = await generatePlaceDialogue(
              { id: enforcer.id, name: enforcer.name, type: 'agent', agentType: 'supplier', role: 'enforcer' },
              { id: row.player_id, name: row.street_name ?? 'player', type: 'player' },
              {
                city: row.player_city,
                locationType: lt,
                locationName: lt === 'street' ? `Streets of ${row.player_city}` : lt,
                contextTag: 'org_threat',
                situation: `You are threatening this person on behalf of ${row.org_name}. They have been disrespectful to the organization.`,
              },
            );
            await Q.createPlaceMessage({
              city: row.player_city,
              locationType: lt,
              locationId: pLoc[0]?.current_location_id ?? null,
              senderId: enforcer.id,
              senderType: 'agent',
              senderName: enforcer.name,
              content: threat,
              contextTag: 'org_threat',
              ttlMinutes: 60,
            });
          }
        } catch { /* place chat non-critical */ }
        const msg = pickRandom(ORG_SMS.disposition_warning);
        try { await Q.sendMessage(enforcer.id, 'agent', row.player_id, 'player', msg); } catch {}
        await updateOffenseStatus(row.id, 'warned', now);
        cnLog.offensiveActions++;
      }

      // Create bilateral memory
      try {
        const { createMemory } = await import('../services/memory-service.js');
        await createMemory({
          entityId: enforcer.id,
          entityType: 'agent',
          targetId: row.player_id,
          eventType: 'org_offensive',
          content: `Took action against ${row.street_name ?? 'a player'} on behalf of ${row.org_name}. Disposition: ${row.disposition}.`,
          emotionalWeight: 'negative',
          importance: 7,
          city: row.player_city,
        });
      } catch { /* non-critical */ }
    }
  } catch { /* best effort */ }
}

/** Update offensive status and timestamp */
async function updateOffenseStatus(poaId: string, status: string, now: number): Promise<void> {
  await rawQuery(
    `UPDATE player_org_attention SET offensive_status = ?, last_offense_at = FROM_UNIXTIME(? / 1000) WHERE id = ?`,
    [status, now, poaId]
  );
}

// ════════════════════════════════════════════════════════════
// CONFLICT COOLING — extended conflicts penalize both sides
// ════════════════════════════════════════════════════════════

async function processConflictCooling(): Promise<void> {
  try {
    const { CONFLICT_CONSEQUENCES: CC } = await import('../config/crime-networks.js');
    const now = Date.now();

    // Active conflicts that should be cooling or resolved
    const conflicts = await rawQuery<any>(
      `SELECT * FROM player_conflicts WHERE status IN ('active', 'cooling')`
    );

    for (const conflict of conflicts) {
      const lastActionMs = new Date(conflict.last_action_at).getTime();
      const startedMs = new Date(conflict.started_at).getTime();
      const hoursSinceAction = (now - lastActionMs) / 3_600_000;
      const hoursSinceStart = (now - startedMs) / 3_600_000;

      // Resolve stale conflicts
      if (hoursSinceAction > CC.resolved_after_hours) {
        await rawQuery(
          `UPDATE player_conflicts SET status = 'resolved', resolved_at = datetime('now') WHERE id = ?`,
          [conflict.id]
        );
        // Clear active_conflict_id on both players
        await rawQuery(
          `UPDATE players SET active_conflict_id = NULL WHERE active_conflict_id = ?`,
          [conflict.id]
        );
        continue;
      }

      // Move to cooling if no recent action
      if (conflict.status === 'active' && hoursSinceAction > CC.cooling_period_hours) {
        await rawQuery(
          `UPDATE player_conflicts SET status = 'cooling' WHERE id = ?`,
          [conflict.id]
        );
        continue;
      }

      // Syndicate side-picking — orgs favor the side they like better
      if (conflict.status === 'active' && Math.random() < 0.05) {
        const orgs = await rawQuery<any>(
          `SELECT id, short_name FROM organizations WHERE city = ? AND status = 'active'`,
          [conflict.city]
        );

        for (const org of orgs) {
          const aggDisp = await getPlayerOrgDisposition(conflict.aggressor_id, org.id);
          const defDisp = await getPlayerOrgDisposition(conflict.defender_id, org.id);
          const aggScore = aggDisp?.score ?? 0;
          const defScore = defDisp?.score ?? 0;
          const diff = Math.abs(aggScore - defScore);

          if (diff >= CC.syndicate_response.side_picking_threshold) {
            // Org picks the side with higher disposition
            const favoredId = aggScore > defScore ? conflict.aggressor_id : conflict.defender_id;
            const unfavoredId = aggScore > defScore ? conflict.defender_id : conflict.aggressor_id;

            // Favored side: small disposition boost
            await adjustDispositionScore(favoredId, org.id, 2);

            // Unfavored side: supply cut chance
            if (Math.random() < CC.syndicate_response.unfavored_supply_cut) {
              // Find one active connection from this org and reduce reliability
              try {
                const orgAgents = await rawQuery<any>(
                  `SELECT a.id FROM agents a
                   JOIN drug_connections dc ON dc.agent_id = a.id
                   WHERE a.org_id = ? AND dc.player_id = ? AND dc.status = 'active'
                   LIMIT 1`,
                  [org.id, unfavoredId]
                );
                if (orgAgents.length > 0) {
                  await rawQuery(
                    `UPDATE drug_connections SET reliability_score = MAX(10, reliability_score - 15)
                     WHERE agent_id = ? AND player_id = ? AND status = 'active'`,
                    [orgAgents[0].id, unfavoredId]
                  );
                }
              } catch { /* best effort */ }
              cnLog.significantEvents.push(`${org.short_name} sided against a combatant in conflict`);
            }
          }
        }
      }

      // Extended conflict penalty — both sides lose org disposition
      if (hoursSinceStart > CC.syndicate_response.extended_conflict_threshold_hours) {
        const penalty = CC.syndicate_response.extended_conflict_penalty;
        // Only apply once per tick cycle, check with 5% chance
        if (Math.random() > 0.05) continue;

        const orgs = await rawQuery<any>(
          `SELECT id FROM organizations WHERE city = ? AND status = 'active'`,
          [conflict.city]
        );

        for (const org of orgs) {
          // Both sides lose standing when conflict drags on
          await adjustDispositionScore(conflict.aggressor_id, org.id, penalty);
          await adjustDispositionScore(conflict.defender_id, org.id, penalty);
        }

        cnLog.significantEvents.push(`extended conflict penalty in ${conflict.city}`);
      }
    }

    // Expire sympathy scores
    await rawQuery(
      `UPDATE players SET sympathy_score = 0, sympathy_expires_at = NULL
       WHERE sympathy_expires_at IS NOT NULL AND sympathy_expires_at < datetime('now')`
    );

    // Slow offensive_heat decay — 0.1 per tick if no offensive action in the last hour
    // Lets players rehabilitate over time, but it's slow enough to still deter spamming
    await rawQuery(
      `UPDATE players SET offensive_heat = MAX(0, offensive_heat - 0.1)
       WHERE offensive_heat > 0
       AND (last_offensive_action IS NULL OR last_offensive_action < datetime('now', '-1 hours'))`
    );

  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// ECONOMIC HELPER — org supply/demand dynamics
// ════════════════════════════════════════════════════════════

async function processEconomicHelper(): Promise<void> {
  try {
    const orgs = await rawQuery<any>(
      `SELECT * FROM organizations WHERE status = 'active'`
    );

    for (const org of orgs) {
      let supplyLevel = Number(org.supply_level ?? 100);
      let demandLevel = Number(org.demand_level ?? 50);

      // Natural supply decay, demand growth
      supplyLevel = Math.max(0, Math.min(100, supplyLevel - ECONOMIC_HELPER.supply_decay_per_tick));
      demandLevel = Math.max(0, Math.min(100, demandLevel + ECONOMIC_HELPER.demand_growth_per_tick));

      // If supply is critically low, inject supply (restock agents)
      if (supplyLevel < ECONOMIC_HELPER.supply_injection_threshold) {
        const injection = ECONOMIC_HELPER.injection_amount.min +
          Math.random() * (ECONOMIC_HELPER.injection_amount.max - ECONOMIC_HELPER.injection_amount.min);

        // Restock org agent inventories
        try {
          const drugFocus = org.drug_focus ? JSON.parse(org.drug_focus) : ['cocaine'];
          const primaryDrug = drugFocus[0] ?? 'cocaine';

          await rawQuery(
            `UPDATE agents SET drug_inventory = drug_inventory + ?
             WHERE org_id = ? AND status = 'active'
             AND agent_type = 'supplier'
             ORDER BY drug_inventory ASC LIMIT 5`,
            [Math.round(injection / 5), org.id]
          );

          supplyLevel = Math.min(100, supplyLevel + 20); // bump supply after injection
          cnLog.significantEvents.push(`${org.short_name} restocked ${primaryDrug}`);
        } catch { /* best effort */ }
      }

      await rawQuery(
        `UPDATE organizations SET supply_level = ?, demand_level = ?, last_economic_tick = datetime('now') WHERE id = ?`,
        [supplyLevel, demandLevel, org.id]
      );
      cnLog.economicUpdates++;
    }
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// BUYER DEMAND — org members seek product from trusted players
// ════════════════════════════════════════════════════════════

async function processBuyerDemand(): Promise<void> {
  try {
    // Find orgs with high demand
    const highDemandOrgs = await rawQuery<any>(
      `SELECT * FROM organizations WHERE status = 'active' AND demand_level > 70`
    );

    for (const org of highDemandOrgs) {
      // Find players with disposition >= tolerated in this org's city
      const eligiblePlayers = await rawQuery<any>(
        `SELECT poa.*, p.street_name, p.city as player_city
         FROM player_org_attention poa
         JOIN players p ON p.id = poa.player_id
         WHERE poa.org_id = ? AND poa.disposition IN ('tolerated', 'respected', 'trusted')
         AND p.is_alive = 1 AND p.status = 'active' AND p.city = ?`,
        [org.id, org.city]
      );

      for (const playerRow of eligiblePlayers) {
        // 15% chance per tick
        if (Math.random() > BUYER_DEMAND.buyer_sms_chance) continue;

        // Find an org agent with low inventory
        const buyerAgent = await rawQuery<any>(
          `SELECT a.*, JSON_EXTRACT(a.agent_state, '$.org_rank') as org_rank_val
           FROM agents a
           WHERE a.org_id = ? AND a.status = 'active'
           AND a.city = ?
           AND (a.drug_inventory IS NULL OR a.drug_inventory < 20)
           ORDER BY RANDOM() LIMIT 1`,
          [org.id, org.city]
        );

        if (buyerAgent.length === 0) continue;

        const agent = buyerAgent[0];
        const rankStr = (agent.org_rank_val ?? 'soldier').replace(/"/g, '');
        const volRange = BUYER_DEMAND.volume_by_rank[rankStr] ?? BUYER_DEMAND.volume_by_rank.soldier;
        const quantity = volRange.min + Math.floor(Math.random() * (volRange.max - volRange.min));

        // Determine drug type from org focus
        const drugFocus = org.drug_focus ? JSON.parse(org.drug_focus) : ['cocaine'];
        const drugType = drugFocus[Math.floor(Math.random() * drugFocus.length)] ?? 'cocaine';

        // Calculate premium based on desperation
        const desperation = (Number(org.demand_level) - 70) / 30; // 0-1 scale
        const premium = BUYER_DEMAND.premium_range.min +
          desperation * (BUYER_DEMAND.premium_range.max - BUYER_DEMAND.premium_range.min);

        // Send buyer request SMS
        const template = pickRandom(ORG_SMS.buyer_request);
        const msg = template
          .replace('{drug}', drugType)
          .replace('{quantity}', quantity.toString());

        try {
          await Q.sendMessage(agent.id, 'agent', playerRow.player_id, 'player', msg);
        } catch { continue; }

        // Create/update buyer_connection
        try {
          const existing = await rawQuery<any>(
            `SELECT id FROM buyer_connections WHERE player_id = ? AND buyer_agent_id = ? AND status = 'active'`,
            [playerRow.player_id, agent.id]
          );

          if (existing.length === 0) {
            await rawQuery(
              `INSERT INTO buyer_connections (id, player_id, buyer_agent_id, city, drug_type, demand_quantity, price_premium, org_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [randomUUID(), playerRow.player_id, agent.id, org.city, drugType, quantity,
               Math.round(premium * 100) / 100, org.id]
            );
          } else {
            await rawQuery(
              `UPDATE buyer_connections SET drug_type = ?, demand_quantity = ?, price_premium = ?, status = 'active'
               WHERE id = ?`,
              [drugType, quantity, Math.round(premium * 100) / 100, existing[0].id]
            );
          }
        } catch { /* best effort */ }

        cnLog.buyerRequests++;
      }
    }
  } catch { /* best effort */ }
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

/** Record a trade pattern (called from buy/sell routes) */
export async function recordTradePattern(
  playerId: string,
  orgId: string,
  city: string,
  drugType: string,
  action: 'buy' | 'sell_retail' | 'sell_wholesale',
  quantity: number,
  revenue: number,
): Promise<void> {
  try {
    await rawQuery(
      `INSERT INTO player_org_trade_patterns (id, player_id, org_id, city, drug_type, action, quantity, revenue)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), playerId, orgId, city, drugType, action, quantity, revenue]
    );
  } catch { /* best effort */ }
}

/** Adjust disposition score and update encroachment/distribution counts */
export async function adjustDispositionScore(
  playerId: string,
  orgId: string,
  delta: number,
  countType?: 'encroachment' | 'distribution',
): Promise<void> {
  try {
    const existing = await rawQuery<any>(
      `SELECT * FROM player_org_attention WHERE player_id = ? AND org_id = ?`,
      [playerId, orgId]
    );

    if (existing.length > 0) {
      const countUpdate = countType === 'encroachment'
        ? ', encroachment_count = encroachment_count + 1'
        : countType === 'distribution'
        ? ', distribution_count = distribution_count + 1'
        : '';

      await rawQuery(
        `UPDATE player_org_attention
         SET disposition_score = MAX(-100, MIN(100, disposition_score + ?))${countUpdate}
         WHERE id = ?`,
        [delta, existing[0].id]
      );
    } else {
      // Create row with initial disposition score
      const encCount = countType === 'encroachment' ? 1 : 0;
      const distCount = countType === 'distribution' ? 1 : 0;
      await rawQuery(
        `INSERT INTO player_org_attention (id, player_id, org_id, attention_level, disposition_score, encroachment_count, distribution_count)
         VALUES (?, ?, ?, 0, ?, ?, ?)`,
        [randomUUID(), playerId, orgId, Math.max(-100, Math.min(100, delta)), encCount, distCount]
      );
    }
  } catch { /* best effort */ }
}

/** Get disposition for a player/org pair */
export async function getPlayerOrgDisposition(
  playerId: string,
  orgId: string,
): Promise<{ disposition: DispositionLevel; score: number } | null> {
  try {
    const rows = await rawQuery<any>(
      `SELECT disposition, disposition_score FROM player_org_attention WHERE player_id = ? AND org_id = ?`,
      [playerId, orgId]
    );
    if (rows.length === 0) return null;
    return { disposition: rows[0].disposition, score: Number(rows[0].disposition_score) };
  } catch {
    return null;
  }
}

/** Safely parse JSON string */
function parseJsonSafe(json: string | null): any {
  if (!json) return {};
  try { return JSON.parse(json); } catch { return {}; }
}

/** Pick random element from array */
function pickRandom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

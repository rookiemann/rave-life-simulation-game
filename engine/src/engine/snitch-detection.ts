/**
 * Snitch Detection — when someone snitches, there's a chance the target finds out.
 * Detection paths:
 *   1. Crew intel: crew with loyalty 60+ may discover and report via SMS
 *   2. Lawyer: tier 3+ lawyer connection discovers through case file access
 *   3. Direct awareness: if case strength jumped by a snitch boost, suspicion generated
 *
 * Runs every 10 ticks from lifecycle-tick.
 */

import { query } from '../db/sqlite.js';
import * as Q from '../db/queries.js';
import { getAgentState } from '../db/agent-state.js';
import type { CopState } from '../db/agent-state.js';
import type { Agent, Player, CrewMember } from '../db/models.js';
import { PARTY_MODE } from '../config/mode.js';

// ════════════════════════════════════════════════════════════
// DETECTION CONFIG
// ════════════════════════════════════════════════════════════

const CREW_DETECTION_CHANCE = 0.20;          // 20% if any crew loyalty >= 60
const CREW_LOYALTY_THRESHOLD = 60;
const LAWYER_DETECTION_CHANCE = 0.15;        // 15% if player has tier 3+ lawyer
const LAWYER_TIER_THRESHOLD = 3;
const DIRECT_AWARENESS_THRESHOLD = 10;       // case strength jump of 10+ triggers suspicion
const DIRECT_AWARENESS_CHANCE = 0.25;        // 25% chance of detecting the jump

// ════════════════════════════════════════════════════════════
// CORE: CHECK ALL PLAYERS FOR SNITCH DETECTION
// ════════════════════════════════════════════════════════════

/**
 * Batch check: for each active player targeted by a cop case that has
 * snitch involvement, roll detection chances and report findings.
 */
export async function checkSnitchDetection(): Promise<void> {
  const players = await Q.getAlivePlayers();
  const activePlayers = players.filter(p => p.status === 'active' && p.city);
  if (activePlayers.length === 0) return;

  // Batch: get all cops with active cases (single query for all agents)
  const allAgents = await Q.getAllActiveAgents();
  const copsWithCases = allAgents.filter(a => {
    if (a.agent_type !== 'cop') return false;
    const st = getAgentState<CopState>(a);
    return !!st.active_case_target && (st.case_strength ?? 0) > 0;
  });
  if (copsWithCases.length === 0) return;

  // Build map: playerId -> cops targeting them
  const targetMap = new Map<string, { cop: Agent; copState: CopState }[]>();
  for (const cop of copsWithCases) {
    const st = getAgentState<CopState>(cop);
    const targetId = st.active_case_target!;
    if (!targetMap.has(targetId)) targetMap.set(targetId, []);
    targetMap.get(targetId)!.push({ cop, copState: st });
  }

  // Find snitches that could be sources (agents with agent_type 'snitch' + cover_intact)
  const snitches = allAgents.filter(a => {
    if (a.agent_type !== 'snitch') return false;
    const st = a.agent_state ? JSON.parse(a.agent_state) : {};
    return st.cover_intact !== false;
  });

  // Map snitches by city for quick lookup
  const snitchByCity = new Map<string, Agent[]>();
  for (const s of snitches) {
    if (!s.city) continue;
    if (!snitchByCity.has(s.city)) snitchByCity.set(s.city, []);
    snitchByCity.get(s.city)!.push(s);
  }

  // Batch: get crew for all targeted players at once
  const targetedPlayerIds = activePlayers
    .filter(p => targetMap.has(p.id))
    .map(p => p.id);
  if (targetedPlayerIds.length === 0) return;

  // Batch crew query
  const crewByPlayer = new Map<string, CrewMember[]>();
  if (targetedPlayerIds.length > 0) {
    const placeholders = targetedPlayerIds.map(() => '?').join(',');
    const crewRows = await query<CrewMember>(
      `SELECT * FROM crew_members WHERE player_id IN (${placeholders}) AND status = 'active'`,
      targetedPlayerIds,
    );
    for (const cm of crewRows) {
      if (!crewByPlayer.has(cm.player_id)) crewByPlayer.set(cm.player_id, []);
      crewByPlayer.get(cm.player_id)!.push(cm);
    }
  }

  // Batch: get lawyer connections for targeted players
  const lawyerByPlayer = new Map<string, number>(); // playerId -> max lawyer tier
  if (targetedPlayerIds.length > 0) {
    const placeholders = targetedPlayerIds.map(() => '?').join(',');
    const lawyerRows = await query<{ player_id: string; tier: number }>(
      `SELECT dc.player_id, dc.tier FROM drug_connections dc
       JOIN agents a ON a.id = dc.agent_id
       WHERE dc.player_id IN (${placeholders}) AND dc.status = 'active' AND a.agent_type = 'lawyer'`,
      targetedPlayerIds,
    );
    for (const lr of lawyerRows) {
      const current = lawyerByPlayer.get(lr.player_id) ?? 0;
      lawyerByPlayer.set(lr.player_id, Math.max(current, lr.tier));
    }
  }

  // Process each targeted player
  for (const player of activePlayers) {
    const copEntries = targetMap.get(player.id);
    if (!copEntries) continue;

    const city = player.city!;

    // Check if any case is snitch-boosted:
    // A cop case is "snitch-influenced" if there are snitches in the same city
    // who could be feeding info (this is a heuristic — actual info_sold events are
    // already dispatched in agent-scheduler snitch action)
    const citySnitches = snitchByCity.get(city) ?? [];
    if (citySnitches.length === 0) continue; // No snitches in city = no snitch detection needed

    // Pick the most suspicious snitch (random for now)
    const suspectSnitch = citySnitches[Math.floor(Math.random() * citySnitches.length)];

    // Party mode penalty — 30% worse snitch detection (0.70 multiplier)
    const playerMode = (player as any).player_mode ?? 'business';
    const detectionMod = playerMode === 'party' ? PARTY_MODE.snitch_detection_penalty : 1.0;

    // Detection path 1: Crew intel
    const crew = crewByPlayer.get(player.id) ?? [];
    const loyalCrew = crew.filter(c => c.loyalty >= CREW_LOYALTY_THRESHOLD);
    if (loyalCrew.length > 0 && Math.random() < CREW_DETECTION_CHANCE * detectionMod) {
      const reporter = loyalCrew[Math.floor(Math.random() * loyalCrew.length)];
      await reportSnitchToPlayer(player.id, suspectSnitch.id, 'crew', reporter.agent_id, city);
      continue; // One detection per tick per player
    }

    // Detection path 2: Lawyer
    const maxLawyerTier = lawyerByPlayer.get(player.id) ?? 0;
    if (maxLawyerTier >= LAWYER_TIER_THRESHOLD && Math.random() < LAWYER_DETECTION_CHANCE * detectionMod) {
      // Find the lawyer agent for SMS source
      const lawyerAgents = allAgents.filter(a =>
        a.agent_type === 'lawyer' && a.city === city,
      );
      const lawyerAgent = lawyerAgents[0];
      await reportSnitchToPlayer(
        player.id, suspectSnitch.id, 'lawyer',
        lawyerAgent?.id ?? 'system', city,
      );
      continue;
    }

    // Detection path 3: Direct awareness — big case strength jumps
    // Check if any cop targeting this player has high case strength
    const strongCase = copEntries.find(e => (e.copState.case_strength ?? 0) >= DIRECT_AWARENESS_THRESHOLD);
    if (strongCase && Math.random() < DIRECT_AWARENESS_CHANCE * detectionMod) {
      await reportSnitchToPlayer(player.id, suspectSnitch.id, 'suspicion', null, city);
      continue;
    }
  }
}

// ════════════════════════════════════════════════════════════
// REPORT TO PLAYER
// ════════════════════════════════════════════════════════════

/**
 * Notify the player that a snitch may be operating against them.
 * Creates an intel entry + sends SMS from the detecting agent.
 */
export async function reportSnitchToPlayer(
  playerId: string,
  snitchId: string,
  method: string,
  reporterAgentId: string | null,
  city: string,
): Promise<void> {
  // Dedup: don't report the same snitch within 30 minutes
  const recentIntel = await query<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM street_intel
     WHERE player_id = ? AND intel_type = 'snitch_detected' AND data LIKE ?
     AND discovered_at >= datetime('now', '-30 minutes')`,
    [playerId, `%${snitchId}%`],
  );
  if (recentIntel[0]?.cnt > 0) return;

  // Get snitch name for intel
  const snitch = await Q.getAgent(snitchId);
  const snitchName = snitch?.name ?? 'someone';

  // Create intel entry
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour TTL
  await Q.createIntel({
    player_id: playerId,
    intel_category: 'cop_activity',
    intel_type: 'snitch_detected',
    city,
    title: 'Snitch activity detected',
    detail: getSnitchDetail(method, snitchName),
    data: JSON.stringify({ snitch_id: snitchId, method, reporter_id: reporterAgentId }),
    source_ring: 'street',
    accuracy: method === 'lawyer' ? 0.90 : method === 'crew' ? 0.75 : 0.50,
    modifier_value: null,
    expires_at: expiresAt,
  });

  // Send SMS from reporting agent
  if (reporterAgentId) {
    const smsText = getSnitchSMS(method, snitchName);
    await Q.sendMessage(reporterAgentId, 'agent', playerId, 'player', smsText);
  }

  // Dispatch event for cascade system
  await Q.dispatchEvent('snitch.detected', {
    player_id: playerId,
    snitch_id: snitchId,
    detection_method: method,
    reporter_id: reporterAgentId,
    city,
  }, { energy: 0.5, targetPlayerId: playerId });
}

// ════════════════════════════════════════════════════════════
// FLAVOR TEXT
// ════════════════════════════════════════════════════════════

function getSnitchDetail(method: string, snitchName: string): string {
  switch (method) {
    case 'crew':
      return `Your crew spotted ${snitchName} talking to cops. Watch your back.`;
    case 'lawyer':
      return `Your lawyer found evidence that ${snitchName} has been cooperating with law enforcement. Case files don't lie.`;
    case 'suspicion':
      return `Something doesn't add up — the heat's been building too fast. Someone in ${snitchName}'s circle might be talking.`;
    default:
      return `Word on the street is ${snitchName} might be a rat.`;
  }
}

function getSnitchSMS(method: string, snitchName: string): string {
  switch (method) {
    case 'crew':
      return `Yo boss, heads up — I saw ${snitchName} getting into an unmarked car with some suit. Pretty sure they're snitching. Be careful.`;
    case 'lawyer':
      return `I pulled some strings at the courthouse. ${snitchName}'s name showed up in case discovery docs. They're cooperating. We need to talk.`;
    default:
      return `Something ain't right with ${snitchName}. Watch yourself.`;
  }
}

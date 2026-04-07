/**
 * Parole Officer Tick — PO agents monitor supervised players and report to police.
 *
 * POs are spawned on release from prison (probation or supervised release).
 * They auto-know: new assets, big connections, girlfriends, travel.
 * They can pull Ear hearsay (weaker intel).
 * How much they report depends on corruption + fondness toward the player.
 * Strict POs can't be bought. Corrupt POs have a price.
 *
 * Runs every 30 ticks (~15 min).
 */

import * as Q from '../db/queries.js';
import { v4 as uuid } from 'uuid';
import { getAgentState, setAgentState, type CopState } from '../db/agent-state.js';
import { PAROLE_OFFICER_CONFIG, pickAttitude, GOOD_TIME } from '../config/law.js';
import type { City } from '../config/game.js';
import { getVirtualDate } from '../sim/sim-clock.js';
import { simLogger } from '../sim/sim-logger.js';
import * as fs from 'fs';

// ── PO Spawning ─────────────────────────────────────────────

/**
 * Spawn a parole officer agent and assign to a player.
 * Called on prison release or probation assignment.
 */
export async function spawnParoleOfficer(
  playerId: string,
  city: string,
  supervisionType: 'probation' | 'supervised_release',
  durationDays: number,
): Promise<string | null> {
  const attitude = pickAttitude(city as City);

  // Derive strictness and corruption from attitude
  let strictness: number;
  let corruption: number;
  switch (attitude) {
    case 'by_the_book':
      strictness = 75 + Math.floor(Math.random() * 25);  // 75-99
      corruption = Math.floor(Math.random() * 10);        // 0-9
      break;
    case 'ambitious':
      strictness = 50 + Math.floor(Math.random() * 30);  // 50-79
      corruption = 10 + Math.floor(Math.random() * 30);   // 10-39
      break;
    case 'sympathetic':
      strictness = 20 + Math.floor(Math.random() * 30);  // 20-49
      corruption = 40 + Math.floor(Math.random() * 30);   // 40-69
      break;
    case 'corrupt':
      strictness = Math.floor(Math.random() * 20);        // 0-19
      corruption = 70 + Math.floor(Math.random() * 30);   // 70-99
      break;
  }

  const agentId = uuid();
  const supervisionEnds = Date.now() + durationDays * 24 * 60 * 60 * 1000;

  // Pick a name — PO names are mundane federal employee names
  const PO_NAMES = [
    'Officer Davis', 'Officer Martinez', 'Officer Thompson', 'Officer Williams',
    'Officer Chen', 'Officer Rodriguez', 'Officer Brown', 'Officer Jackson',
    'Officer Wilson', 'Officer Taylor', 'Officer Anderson', 'Officer Harris',
    'Officer Clark', 'Officer Lewis', 'Officer Robinson', 'Officer Walker',
    'Officer Young', 'Officer Allen', 'Officer King', 'Officer Wright',
    'Officer Lopez', 'Officer Hill', 'Officer Scott', 'Officer Green',
  ];
  const name = PO_NAMES[Math.floor(Math.random() * PO_NAMES.length)];

  const state: CopState = {
    rank: 'parole_officer',
    attitude,
    department: 'municipal',
    corruption_level: corruption,
    strictness,
    fondness: 0,
    supervised_player_id: playerId,
    supervision_type: supervisionType,
    supervision_ends: supervisionEnds,
    last_check_in_tick: 0,
    bribed: false,
    total_reports_filed: 0,
    case_strength: 0,
    active_case_target: playerId,
  };

  const backstory = supervisionType === 'probation'
    ? `Assigned to monitor a first-time offender on probation in ${city}. ${attitude === 'by_the_book' ? 'Runs a tight ship — no second chances.' : attitude === 'corrupt' ? 'Been doing this too long. Knows the game.' : 'Tries to be fair but has a job to do.'}`
    : `Federal supervision officer assigned post-release in ${city}. ${attitude === 'by_the_book' ? 'By the book. Every violation gets reported.' : attitude === 'corrupt' ? 'Has been known to look the other way for the right price.' : 'Wants to see people succeed, but won\'t be played.'}`;

  await Q.createAgent({
    id: agentId,
    agent_type: 'cop',
    name,
    city,
    faction: null,
    personality_summary: `${attitude} parole officer. Strictness: ${strictness}/100. ${corruption > 50 ? 'Has a price.' : 'Hard to buy.'}`,
    character_summary: null,
    backstory,
    motivation: null,
    status: 'active',
    heat: 0,
    cash: 0,
    loyalty_to_player: 0,
    agent_state: setAgentState(state),
  });

  // Create relationship between player and PO (adversarial by default)
  try {
    await Q.upsertRelationship(playerId, agentId, -20, getVirtualDate(), 'associate');
  } catch {
    // non-critical
  }

  // Store PO reference on player for quick lookup
  try {
    await Q.updatePlayer(playerId, { po_agent_id: agentId } as any);
  } catch {}

  return agentId;
}

// ── PO Check-in Tick ────────────────────────────────────────

/**
 * Process all active PO agents — check on their supervised players and report.
 */
export async function processParoleOfficerTick(): Promise<void> {
  // Find all PO agents
  const allCops = await Q.getAgentsByType('cop');
  const pos = allCops.filter(a => {
    const state = getAgentState<CopState>(a);
    return state.rank === 'parole_officer' && state.supervised_player_id;
  });

  if (pos.length === 0) return;

  let checkIns = 0;
  let reportsTotal = 0;
  let completions = 0;
  const violationNames: string[] = [];

  for (const po of pos) {
    try {
      const result = await processOneParoleOfficer(po);
      if (result) {
        checkIns++;
        reportsTotal += result.reportsFiled;
        if (result.completed) completions++;
        if (result.reportsFiled > 0) {
          violationNames.push(`${result.playerName} (${result.reportsFiled} reports)`);
        }
      }
    } catch (err: any) {
      try {
        fs.appendFileSync('./sim-output/agent-debug.log', `[po-tick] Error: ${err.message}\n`);
      } catch {}
    }
  }

  console.log(`[po] PO check-ins: ${checkIns} players. Reports filed: ${reportsTotal}.${completions > 0 ? ` Supervision completed: ${completions}.` : ''}${violationNames.length > 0 ? ` Violations: ${violationNames.join(', ')}.` : ''}`);
  try {
    simLogger.tickCounters.poReportsFiled += reportsTotal;
    simLogger.tickCounters.probationViolations += violationNames.length;
  } catch {}
}

async function processOneParoleOfficer(po: any): Promise<{ reportsFiled: number; completed: boolean; playerName: string } | null> {
  const state = getAgentState<CopState>(po);
  if (!state.supervised_player_id) return null;

  const now = Date.now();

  // Check if supervision has expired
  if (state.supervision_ends && now >= state.supervision_ends) {
    // Supervision complete — deactivate PO
    await Q.updateAgent(po.id, { status: 'inactive' } as any);

    const player = await Q.getPlayer(state.supervised_player_id);
    const pName = player?.street_name ?? state.supervised_player_id.slice(0, 8);
    console.log(`[po] SUPERVISION COMPLETE: ${pName} (${state.supervision_type}).`);

    // Notify player
    try {
      await Q.sendMessage(po.id, 'agent', state.supervised_player_id, 'player',
        `Your ${state.supervision_type === 'probation' ? 'probation' : 'supervised release'} period is over. You're free and clear. Stay out of trouble.`);
    } catch {}

    await Q.dispatchEvent('supervision.completed', {
      player_id: state.supervised_player_id,
      supervision_type: state.supervision_type,
      po_agent_id: po.id,
    }, { priority: 'normal', targetPlayerId: state.supervised_player_id });

    return { reportsFiled: 0, completed: true, playerName: pName };
  }

  // Get supervised player
  const player = await Q.getPlayer(state.supervised_player_id);
  if (!player || !player.is_alive) {
    // Player dead or gone — deactivate PO
    await Q.updateAgent(po.id, { status: 'inactive' } as any);
    return null;
  }

  const pName = player.street_name ?? state.supervised_player_id.slice(0, 8);

  // Player in prison/jail — PO waits
  if (player.status === 'in_jail' || player.status === 'in_prison') return { reportsFiled: 0, completed: false, playerName: pName };

  // ── Gather intelligence (PO auto-knows) ──

  const findings: Array<{ type: string; boost: number; detail: string }> = [];

  // 1. Recent asset purchases (last 30 ticks)
  try {
    const recentAssets = await Q.getRecentPlayerAssets(state.supervised_player_id, 30);
    if (recentAssets && recentAssets.length > 0) {
      for (const asset of recentAssets) {
        findings.push({
          type: 'asset_purchase',
          boost: PAROLE_OFFICER_CONFIG.asset_purchase_case_boost,
          detail: `Purchased ${(asset as any).name || 'asset'} worth $${(asset as any).current_value || 0}`,
        });
      }
    }
  } catch {} // query may not exist yet

  // 2. Recent connection activity
  try {
    const recentSells = await Q.getRecentSellCount(state.supervised_player_id, 30);
    if (recentSells > 0) {
      findings.push({
        type: 'dealing_activity',
        boost: PAROLE_OFFICER_CONFIG.new_connection_case_boost * Math.min(3, recentSells),
        detail: `${recentSells} recent drug transactions detected`,
      });
    }
  } catch {}

  // 3. Travel activity
  try {
    if (player.city !== po.city) {
      findings.push({
        type: 'travel',
        boost: PAROLE_OFFICER_CONFIG.travel_case_boost,
        detail: `Player moved to ${player.city} (PO assigned to ${po.city})`,
      });
    }
  } catch {}

  // 4. Ear hearsay (weak intel)
  if (Math.random() < PAROLE_OFFICER_CONFIG.ear_hearsay_chance) {
    try {
      const intel = await Q.getLatestIntelForPlayer(state.supervised_player_id);
      if (intel && intel.length > 0) {
        findings.push({
          type: 'hearsay',
          boost: PAROLE_OFFICER_CONFIG.hearsay_case_boost,
          detail: `Heard rumors about player activity`,
        });
      }
    } catch {}
  }

  if (findings.length === 0) {
    // Clean check-in — PO fondness grows
    state.fondness = Math.min(100, (state.fondness ?? 0) + PAROLE_OFFICER_CONFIG.fondness_gain_per_clean_checkin);
    await Q.updateAgent(po.id, { agent_state: setAgentState(state) });
    return { reportsFiled: 0, completed: false, playerName: pName };
  }

  // ── Determine reporting rate based on corruption + fondness ──

  const fondness = state.fondness ?? 0;
  const corruption = state.corruption_level ?? 0;

  // If bribed, dramatically reduce reporting
  if (state.bribed) {
    // Bribed PO reports nothing unless strict
    if ((state.strictness ?? 50) > 80) {
      // Even bribed, very strict POs report major stuff
      // Filter to only dealing_activity findings
      const majorFindings = findings.filter(f => f.type === 'dealing_activity');
      if (majorFindings.length === 0) {
        await Q.updateAgent(po.id, { agent_state: setAgentState(state) });
        return { reportsFiled: 0, completed: false, playerName: pName };
      }
      findings.length = 0;
      findings.push(...majorFindings);
    } else {
      // Bribed and not too strict — skip reporting
      await Q.updateAgent(po.id, { agent_state: setAgentState(state) });
      return { reportsFiled: 0, completed: false, playerName: pName };
    }
  }

  // Fondness-based report reduction
  let reportChance = 1.0;
  if (fondness >= 80) {
    reportChance = PAROLE_OFFICER_CONFIG.fondness_report_reduction[80];
  } else if (fondness >= 60) {
    reportChance = PAROLE_OFFICER_CONFIG.fondness_report_reduction[60];
  }

  // Corruption also reduces reporting (independently)
  if (corruption > 50) {
    reportChance *= (1 - (corruption - 50) / 100); // at corruption 100, reports 50% of what fondness allows
  }

  // Filter findings by report chance
  const reportedFindings = findings.filter(() => Math.random() < reportChance);

  if (reportedFindings.length === 0) {
    // PO looked the other way
    await Q.updateAgent(po.id, { agent_state: setAgentState(state) });
    return { reportsFiled: 0, completed: false, playerName: pName };
  }

  // ── File reports → boost cop case strength ──

  let totalCaseBoost = 0;
  let totalHeatBoost = 0;

  for (const finding of reportedFindings) {
    totalCaseBoost += finding.boost;
    totalHeatBoost += PAROLE_OFFICER_CONFIG.heat_per_report;
  }

  // Find or create case targeting this player
  const cops = await Q.getAgentsByType('cop');
  let targetCop: any = null;

  // First, find a cop already building a case against this player
  for (const cop of cops) {
    const copState = getAgentState<CopState>(cop);
    if (copState.active_case_target === state.supervised_player_id && copState.rank !== 'parole_officer') {
      targetCop = cop;
      break;
    }
  }

  // If no cop has an active case, find any cop in the player's city
  if (!targetCop && player.city) {
    const cityCops = cops.filter(c => {
      const cs = getAgentState<CopState>(c);
      return c.city === player.city && cs.rank !== 'parole_officer' && !cs.active_case_target;
    });
    if (cityCops.length > 0) {
      targetCop = cityCops[Math.floor(Math.random() * cityCops.length)];
    }
  }

  if (targetCop) {
    const copState = getAgentState<CopState>(targetCop);
    copState.case_strength = Math.min(100, (copState.case_strength ?? 0) + totalCaseBoost);
    copState.active_case_target = state.supervised_player_id;
    await Q.updateAgent(targetCop.id, { agent_state: setAgentState(copState) });
  }

  // Add heat to player
  if (totalHeatBoost > 0 && player.city) {
    await Q.adjustHeat(state.supervised_player_id, totalHeatBoost, player.city);
  }

  // Update PO state
  state.fondness = Math.max(0, (state.fondness ?? 0) - PAROLE_OFFICER_CONFIG.fondness_loss_per_report * reportedFindings.length);
  state.total_reports_filed = (state.total_reports_filed ?? 0) + reportedFindings.length;
  state.last_check_in_tick = now;
  await Q.updateAgent(po.id, { agent_state: setAgentState(state) });

  // Log
  try {
    fs.appendFileSync('./sim-output/agent-debug.log',
      `[po-tick] ${po.name} filed ${reportedFindings.length} reports on player ${state.supervised_player_id} (fondness:${fondness}, corruption:${corruption}, case_boost:${totalCaseBoost})\n`);
  } catch {}

  return { reportsFiled: reportedFindings.length, completed: false, playerName: pName };
}

// ── PO Bribe ────────────────────────────────────────────────

/**
 * Attempt to bribe the player's assigned PO.
 * Returns success/failure and consequences.
 */
export async function bribeParoleOfficer(
  playerId: string,
  amount: number,
): Promise<{ success: boolean; error?: string; consequence?: string }> {
  // Find PO assigned to this player
  const allCops = await Q.getAgentsByType('cop');
  const po = allCops.find(a => {
    const state = getAgentState<CopState>(a);
    return state.rank === 'parole_officer' && state.supervised_player_id === playerId;
  });

  if (!po) return { success: false, error: 'No parole officer assigned to you' };

  const state = getAgentState<CopState>(po);
  const strictness = state.strictness ?? 50;
  const corruption = state.corruption_level ?? 0;

  // Strict POs (strictness > 80) cannot be bribed at all
  if (strictness > 80) {
    // Bribe attempt on strict PO = immediate consequences
    const player = await Q.getPlayer(playerId);
    if (player?.city) {
      await Q.adjustHeat(playerId, PAROLE_OFFICER_CONFIG.bribe_fail_heat, player.city);
    }

    // Boost case strength
    const cops = await Q.getAgentsByType('cop');
    for (const cop of cops) {
      const cs = getAgentState<CopState>(cop);
      if (cs.active_case_target === playerId && cs.rank !== 'parole_officer') {
        cs.case_strength = Math.min(100, (cs.case_strength ?? 0) + PAROLE_OFFICER_CONFIG.bribe_fail_case_boost);
        await Q.updateAgent(cop.id, { agent_state: setAgentState(cs) });
        break;
      }
    }

    // PO sends angry message
    try {
      await Q.sendMessage(po.id, 'agent', playerId, 'player',
        `You just tried to bribe a federal officer. That's a felony. I'm adding this to your file. You just made things a whole lot worse for yourself.`);
    } catch {}

    return { success: false, consequence: 'strict_po_reported' };
  }

  // Calculate bribe cost threshold
  const requiredAmount = PAROLE_OFFICER_CONFIG.bribe_base_cost + (strictness * PAROLE_OFFICER_CONFIG.bribe_cost_per_strictness);
  if (amount < requiredAmount * 0.5) {
    return { success: false, error: `That's insulting. You'd need at least $${Math.floor(requiredAmount * 0.5).toLocaleString()} to even start this conversation.` };
  }

  // Success chance: base × corruption factor × amount factor
  let successChance = PAROLE_OFFICER_CONFIG.bribe_success_base;
  successChance *= (corruption / 100); // 0% at corruption 0, 70% at corruption 100
  if (amount >= requiredAmount) successChance += 0.15;
  if (amount >= requiredAmount * 2) successChance += 0.10;
  successChance = Math.min(0.95, successChance);

  // Deduct cash
  const player = await Q.getPlayer(playerId);
  if (!player) return { success: false, error: 'Player not found' };
  const totalCash = player.cash_dirty + player.cash_clean;
  if (totalCash < amount) return { success: false, error: 'Insufficient cash' };

  // Deduct dirty first
  if (player.cash_dirty >= amount) {
    await Q.adjustCash(playerId, -amount, 0);
  } else {
    const remainder = amount - player.cash_dirty;
    await Q.adjustCash(playerId, -player.cash_dirty, -remainder);
  }

  if (Math.random() < successChance) {
    // Success — PO is bought
    state.bribed = true;
    state.fondness = Math.min(100, (state.fondness ?? 0) + 30);
    await Q.updateAgent(po.id, { agent_state: setAgentState(state) });

    try {
      await Q.sendMessage(po.id, 'agent', playerId, 'player',
        `Alright. I didn't see anything. Keep it clean on the surface and we won't have problems. Don't make me regret this.`);
    } catch {}

    return { success: true };
  } else {
    // Failed bribe — consequences
    state.fondness = Math.max(0, (state.fondness ?? 0) - 20);
    await Q.updateAgent(po.id, { agent_state: setAgentState(state) });

    if (player.city) {
      await Q.adjustHeat(playerId, PAROLE_OFFICER_CONFIG.bribe_fail_heat, player.city);
    }

    try {
      await Q.sendMessage(po.id, 'agent', playerId, 'player',
        `I don't know what you think this is. Keep your money. But I'm watching you even closer now.`);
    } catch {}

    return { success: false, consequence: 'bribe_rejected' };
  }
}

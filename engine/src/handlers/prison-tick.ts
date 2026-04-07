/**
 * Prison lifecycle — releases, warrants, arrests, trial pipeline, asset seizure.
 */

import * as Q from '../db/queries.js';
import {
  PRISON, COPS, COURT_SYSTEM, FIRST_TIMER, BAIL_SYSTEM, SNITCH_SYSTEM,
  LAWYER_TIERS, getDepartmentFromRank,
} from '../config/law.js';
import type { ChargeType, CourtType, BailType, ArrestVisibility } from '../config/law.js';
import { FACTION } from '../config/social.js';
import { calculatePlayerRing } from '../engine/ring.js';
import { getAgentState, setAgentState } from '../db/agent-state.js';
import type { CopState } from '../db/agent-state.js';
import { assignFacility } from './prison-gameplay-tick.js';
import * as fs from 'fs';
import { getVirtualNow } from '../sim/sim-clock.js';
import { hasGirlfriendAbility, burnGirlfriendAbility } from '../engine/girlfriend.js';
import { STASH_CONFIG } from '../config/stash.js';
import { SYSTEM_SENDER_ID } from '../config/constants.js';
import { spawnParoleOfficer } from './po-tick.js';
import { getPropertyBonuses } from '../engine/property-operations.js';
import { simLogger } from '../sim/sim-logger.js';

/** Players whose sentence_end <= NOW(): set status = 'free', reduce heat */
export async function processPrisonReleases(): Promise<void> {
  const players = await Q.getAlivePlayers();
  const now = new Date(getVirtualNow());
  let releaseCount = 0;

  for (const p of players) {
    if ((p.status === 'in_jail' || p.status === 'in_prison') && p.prison_sentence_ends) {
      const sentenceEnd = new Date(p.prison_sentence_ends);
      if (sentenceEnd <= now) {
        const sentenceStart = p.last_action_at ? new Date(p.last_action_at) : now;
        const daysServed = Math.max(1, Math.round((now.getTime() - sentenceStart.getTime()) / (1000 * 60 * 60 * 24)));
        const heatReduction = PRISON.release_heat_reduction_per_day * daysServed;

        await Q.updatePlayer(p.id, {
          status: 'active' as any,
          prison_sentence_ends: null,
          prison_type: null,
        });
        // Reduce heat in player's city (per-city system)
        await Q.adjustHeat(p.id, -heatReduction, p.city ?? undefined);

        releaseCount++;
        simLogger.tickCounters.prisonReleases++;
        console.log(`[prison] RELEASED: ${p.street_name} after ${daysServed} days. Heat -${heatReduction}.`);

        await Q.dispatchEvent('prison.release', {
          player_id: p.id,
          days_served: daysServed,
          heat_reduction: heatReduction,
        }, { priority: 'normal', targetPlayerId: p.id });
      }
    }
  }

  if (releaseCount > 0) {
    console.log(`[prison] Releases this tick: ${releaseCount}.`);
  }
}

/** Cops with expired warrants: clear warrant */
export async function processWarrantExpiry(): Promise<void> {
  const cops = await Q.getAgentsByType('cop');
  const now = getVirtualNow();
  let expiredCount = 0;

  for (const cop of cops) {
    const state = getAgentState<CopState>(cop);
    if (state.warrant_active && state.warrant_issued_at) {
      const elapsed = (now - state.warrant_issued_at) / 1000;
      if (elapsed >= COPS.warrant_expiry_seconds) {
        state.warrant_active = false;
        state.warrant_target = null;
        state.warrant_issued_at = null;
        await Q.updateAgent(cop.id, { agent_state: setAgentState(state) });
        expiredCount++;
      }
    }
  }

  if (expiredCount > 0) {
    console.log(`[prison] Warrants expired: ${expiredCount}.`);
  }
}

/** Arrest players when cop case_strength crosses warrant threshold */
export async function processArrestTriggers(): Promise<void> {
  const debugLog = (msg: string) => { try { fs.appendFileSync('./sim-output/agent-debug.log', `[arrest] ${msg}\n`); } catch {} };
  const cops = await Q.getAgentsByType('cop');
  const arrestedThisTick = new Set<string>();
  let checkedCount = 0;
  let qualifiedCount = 0;

  for (const cop of cops) {
    const copState = getAgentState<CopState>(cop);
    if (!copState.active_case_target || (copState.case_strength ?? 0) < COPS.warrant_threshold) continue;
    qualifiedCount++;
    debugLog(`COP ${cop.id.slice(0,8)} has case_strength=${copState.case_strength} against target=${copState.active_case_target.slice(0,8)} (threshold=${COPS.warrant_threshold})`);

    const playerId = copState.active_case_target;

    // Fix 6: prevent double-arrest — skip if another cop already arrested this player this tick
    if (arrestedThisTick.has(playerId)) {
      copState.active_case_target = null;
      copState.case_strength = 0;
      await Q.updateAgent(cop.id, { agent_state: setAgentState(copState) });
      continue;
    }

    // Re-fetch player status (fresh read) to avoid race conditions
    const player = await Q.getPlayer(playerId);
    if (!player || !player.is_alive || (player.status !== 'active' && player.status !== 'probation')) {
      debugLog(`  SKIP: player ${playerId.slice(0,8)} not alive/active (status=${player?.status}, alive=${player?.is_alive})`);
      copState.active_case_target = null;
      copState.case_strength = 0;
      await Q.updateAgent(cop.id, { agent_state: setAgentState(copState) });
      continue;
    }

    // Skip if player already has an active case
    const existingCase = await Q.getActiveCase(playerId);
    if (existingCase) { debugLog(`  SKIP: player ${playerId.slice(0,8)} already has active case`); continue; }

    // Skip if player is in arrest cooldown (prevents bail-arrest loop)
    let virtualNow: number;
    try {
      virtualNow = getVirtualNow();
    } catch { virtualNow = getVirtualNow(); }
    const aiState = await Q.getPlayerAiState(playerId);
    const cooldownUntil = aiState?.arrestCooldownUntil ?? 0;
    if (virtualNow < cooldownUntil) { debugLog(`  SKIP: player ${playerId.slice(0,8)} in arrest cooldown until ${cooldownUntil}`); continue; }

    // Girlfriend ability: warrant_delay (chiefs_daughter — delay arrest by ~1 day)
    try {
      if (await hasGirlfriendAbility(playerId, 'warrant_delay')) {
        // Delay arrest if warrant was issued less than 48 ticks ago (~1 day)
        const warrantIssuedAt = copState.warrant_issued_at ?? 0;
        if (warrantIssuedAt && (getVirtualNow() - warrantIssuedAt) < 48 * 30_000) {
          debugLog(`  SKIP: player ${playerId.slice(0,8)} warrant delayed by chief's daughter ability`);
          continue; // Skip arrest — warrant delayed
        }
        // If no warrant_issued_at recorded yet, record it now and skip this tick
        if (!warrantIssuedAt) {
          copState.warrant_issued_at = getVirtualNow();
          await Q.updateAgent(cop.id, { agent_state: setAgentState(copState) });
          debugLog(`  SKIP: player ${playerId.slice(0,8)} warrant_delay — recording warrant issue time`);
          continue;
        }
      }
    } catch { /* non-critical */ }

    debugLog(`  PROCEEDING TO ARREST player ${player.street_name} (${playerId.slice(0,8)}) heat=${player.heat}`);

    // Fetch inventory and sell history for charge determination
    const inv = await Q.getInventory(playerId);
    const hasCocaine = inv.some(i => i.drug_type === 'cocaine' && i.quantity > 0);
    const primaryDrug = inv.length > 0 ? inv[0].drug_type : (player.drug_focus ?? 'ecstasy');
    const recentSells = await Q.getRecentSellCount(playerId, 48 * 7); // last 7 game-days
    const totalInvQty = inv.reduce((sum, i) => sum + i.quantity, 0);

    // Determine charge type based on heat + evidence (inventory, sell history)
    let charges: ChargeType = 'possession';
    if (player.heat >= 80 || (player.heat >= 60 && recentSells >= 20)) {
      charges = 'conspiracy';
    } else if (player.heat >= 50 || recentSells >= 8 || totalInvQty >= 50) {
      charges = 'distribution';
    }

    // Phase 4: Determine court type
    const copDept = getDepartmentFromRank(copState.rank ?? 'beat_cop');
    const isFederalCharge = COURT_SYSTEM.federal_charge_types.includes(charges);
    const isFederalAgent = copDept === 'dea' || copDept === 'interpol';
    const courtType: CourtType = (isFederalCharge || isFederalAgent) ? 'federal' : 'municipal';

    // Calculate bail and sentence
    const [bailMin, bailMax] = PRISON.bail_ranges[charges];
    let bail = bailMin + Math.random() * (bailMax - bailMin);
    if (hasCocaine) bail *= PRISON.cocaine_bail_multiplier;
    if (courtType === 'federal') bail *= COURT_SYSTEM.federal_bail_multiplier;

    // Flight risk assessment — travel history, multi-city, high ring increase bail
    const playerCityHeats = await Q.getAllCityHeats(playerId);
    const activeCities = playerCityHeats.filter(h => h.heat > 5).length;
    if (activeCities >= 3) bail *= 1 + (BAIL_SYSTEM.flight_risk_factors.multiple_cities / 100);
    if (activeCities >= 2) bail *= 1 + (BAIL_SYSTEM.flight_risk_factors.has_travel_history / 100);
    const ringInfo = await calculatePlayerRing(playerId);
    if (ringInfo.ring === 'faction' || ringInfo.ring === 'cross_faction' || ringInfo.ring === 'source') {
      bail *= 1 + (BAIL_SYSTEM.flight_risk_factors.high_ring / 100);
    }
    // Scale bail with player's visible wealth — richer = slightly higher bail
    const totalCash = player.cash_dirty + player.cash_clean;
    if (totalCash > 50000) bail *= 1.2;
    else if (totalCash > 25000) bail *= 1.1;

    bail = Math.max(1000, bail);

    const [sentMin, sentMax] = PRISON.sentence_ranges[charges];
    let baseSentence = Math.round(sentMin + Math.random() * (sentMax - sentMin));
    if (hasCocaine && PRISON.cocaine_minimums[charges]) {
      baseSentence = Math.max(baseSentence, PRISON.cocaine_minimums[charges]);
    }
    if (courtType === 'federal') {
      baseSentence = Math.round(baseSentence * COURT_SYSTEM.federal_sentence_multiplier);
    }

    // Phase 4: Determine bail type (ROR / cash / denied)
    const caseStrength = copState.case_strength ?? 0;
    const bailType = determineBailType(charges, caseStrength, player.total_convictions, courtType);

    // Phase 4: Determine arrest visibility (quiet vs public)
    const arrestVisibility = determineArrestVisibility(copState, caseStrength, player);

    // Auto-assign lawyer tier based on cash and city lawyers
    const lawyerTier = await determineLawyerTier(playerId, player);

    console.log(`[ARREST] ${playerId} charges=${charges} court=${courtType} bail_type=${bailType} bail=$${Math.round(bail)} visibility=${arrestVisibility} cocaine=${hasCocaine} lawyer_tier=${lawyerTier}`);

    // Create prison case with Phase 4 fields
    const caseId = await Q.createPrisonCase({
      player_id: playerId,
      arresting_agent_id: cop.id,
      charges,
      drug_type: primaryDrug,
      charge_severity: courtType === 'federal' ? 'federal' : 'felony',
      case_strength: caseStrength,
      base_sentence_days: baseSentence,
      bail_amount: bailType === 'denied' ? 0 : Math.round(bail),
      prior_convictions: player.total_convictions,
      court_type: courtType,
      bail_type: bailType,
      arrest_visibility: arrestVisibility,
      lawyer_tier: lawyerTier,
    });

    arrestedThisTick.add(playerId);

    // D10: Mark this city as arrested-in for heat floor
    try {
      await Q.markCityArrested(playerId, player.city!);
    } catch { /* non-critical */ }

    await Q.updatePlayer(playerId, {
      status: 'in_jail' as any,
      active_case_id: caseId,
    });

    await Q.upsertFactionStanding(playerId, player.city!, -FACTION.standing_arrest_penalty);

    copState.active_case_target = null;
    copState.case_strength = 0;
    await Q.updateAgent(cop.id, { agent_state: setAgentState(copState) });

    await processAssetSeizure(playerId, caseId);

    // Drug confiscation — cops seize what's on you
    const confiscationRate = charges === 'possession' ? 1.0
      : charges === 'distribution' ? 0.5
      : 0.25; // conspiracy — feds got some, rest is hidden
    const confiscated = confiscationRate >= 1.0
      ? await Q.confiscateAllInventory(playerId)
      : await Q.confiscateInventoryPercent(playerId, confiscationRate);
    if (confiscated.length > 0) {
      const summary = confiscated.map((c: any) => `${c.confiscated ?? c.quantity} ${c.drug_type}`).join(', ');
      console.log(`[CONFISCATE] ${player.street_name}: ${summary} (${Math.round(confiscationRate * 100)}%)`);
      // Log each confiscated drug as a transaction
      for (const item of confiscated) {
        const qty = (item as any).confiscated ?? (item as any).quantity;
        await Q.logTransaction({
          player_id: playerId,
          connection_id: null,
          drug_type: item.drug_type as any,
          city: player.city ?? '',
          action: 'sell' as any, // closest action type — drugs leave inventory
          quantity: qty,
          price_per_unit: 0,
          total_cost: 0,
          heat_generated: 0,
          tier_at_time: 0,
        });
      }
    }

    // Stash-aware drug confiscation — search home and stash houses
    try {
      // Home search: cops search player's residence for drugs
      if (player.lifestyle_tier !== 'homeless') {
        const isHomeStash = (player as any).home_is_stash === 1;
        const searchChance = isHomeStash ? STASH_CONFIG.stash_search_chance : STASH_CONFIG.home_search_chance;

        if (Math.random() < searchChance) {
          const homeStash = await Q.getStash(playerId);
          // Confiscate drugs at rented residence (current_residence entries)
          const homeDrugs = homeStash.filter((s: any) => s.property_asset_id === 'current_residence' || s.location_type === 'rented_residence');
          for (const item of homeDrugs) {
            await Q.withdrawFromStash(playerId, item.property_asset_id, item.drug_type, item.quantity);
            debugLog(`  HOME SEARCH: confiscated ${item.quantity} ${item.drug_type} from residence`);
          }
          // Case strength modifier for home drugs
          if (homeDrugs.length > 0 && !isHomeStash) {
            const caseBoost = Math.min(15, homeDrugs.reduce((s: number, i: any) => s + i.quantity, 0) * 0.5);
            debugLog(`  HOME DRUGS: +${caseBoost.toFixed(1)} case strength (non-stash home)`);
          }
        }
      }

      // Stash house search: 20% chance per stash house property
      const stashHouseProps = await Q.getPlayerAssets(playerId);
      for (const prop of stashHouseProps) {
        if (prop.operational_role === 'stash_house' && Math.random() < STASH_CONFIG.stash_search_chance) {
          const stash = await Q.getStash(playerId, prop.id);
          for (const item of stash) {
            await Q.withdrawFromStash(playerId, prop.id, item.drug_type, item.quantity);
            debugLog(`  STASH HOUSE SEARCH: confiscated ${item.quantity} ${item.drug_type} from stash house ${prop.id.slice(0,8)}`);
          }
        }
      }
    } catch { /* stash confiscation non-critical */ }

    // Phase 4: Only dispatch public events for public arrests
    if (arrestVisibility === 'public') {
      await Q.dispatchEvent('arrest', {
        player_id: playerId,
        cop_id: cop.id,
        case_id: caseId,
        charges,
        court_type: courtType,
        bail_type: bailType,
        bail_amount: bailType === 'denied' ? 0 : Math.round(bail),
        base_sentence_days: baseSentence,
        city: player.city,
      }, {
        priority: 'urgent',
        targetPlayerId: playerId,
        energy: 1.0,
      });

      // Ear broadcast for public arrests
      await Q.dispatchEvent('intel.law_enforcement', {
        city: player.city,
        event: 'public_arrest',
        player_id: playerId,
        charges,
        court_type: courtType,
      }, { priority: 'normal', energy: 0.5 });
    } else {
      // Quiet arrest — only notify the player themselves, no Ear
      await Q.dispatchEvent('arrest.quiet', {
        player_id: playerId,
        cop_id: cop.id,
        case_id: caseId,
        charges,
        court_type: courtType,
        bail_type: bailType,
        bail_amount: bailType === 'denied' ? 0 : Math.round(bail),
        city: player.city,
      }, {
        priority: 'high',
        targetPlayerId: playerId,
        energy: 0.8,
      });
    }

    // ── Arrest cascade — operations disrupted ──
    try {
      // Cancel in-transit shipments (50% confiscated by law enforcement)
      const shipments = await Q.getActiveShipments(playerId);
      for (const s of shipments) {
        if (Math.random() < 0.5) {
          await Q.completeShipment(s.id, 'intercepted');
          debugLog(`  SHIPMENT ${s.id.slice(0,8)} intercepted (arrest cascade)`);
        }
      }

      // Crew loyalty check — low loyalty crew desert, others take morale hit
      const crew = await Q.getCrew(playerId);
      let desertedCount = 0;
      for (const c of crew) {
        const loyalty = c.loyalty ?? 50;
        if (loyalty < 40 && Math.random() < 0.6) {
          // Disloyal crew desert when boss gets arrested
          const agent = await Q.getAgent(c.agent_id);
          if (agent) {
            let agentState: Record<string, any> = {};
            try { agentState = JSON.parse(agent.agent_state || '{}'); } catch (err: any) { console.warn('[prison-tick] parse agent_state for crew desert failed:', err.message); }
            agentState.available = true;
            agentState.pool_role = c.role;
            await Q.updateAgent(c.agent_id, {
              agent_state: JSON.stringify(agentState),
              primary_player_id: null as any,
            });
          }
          await Q.updateCrewMember(c.id, { status: 'disbanded' as any });
          desertedCount++;
          debugLog(`  CREW ${c.id.slice(0,8)} deserted (loyalty ${loyalty})`);
        } else if (loyalty < 60) {
          // Moderate loyalty crew take a morale hit
          await Q.updateCrewMember(c.id, { loyalty: Math.max(0, loyalty - 10) });
        }
      }
      if (desertedCount > 0) {
        console.log(`[prison] DESERTED: ${desertedCount} crew members from ${player.street_name}'s crew (loyalty<40) after arrest.`);
      }

      // Cancel active delegations — crew can't execute without boss
      const delegations = await Q.getDelegations(playerId);
      for (const d of delegations) {
        await Q.updateCrewMember(d.id, { current_delegation: null as any });
      }
    } catch (err: any) {
      debugLog(`  Arrest cascade error: ${err.message}`);
    }

    // Auto-release for ROR bail
    if (bailType === 'ror') {
      await Q.updateCase(caseId, { bail_posted: true as any });
      await Q.updatePlayer(playerId, {
        status: 'active' as any,
        active_case_id: null,
      });
      simLogger.tickCounters.bailPosted++;
    }
  }
}

/** Determine bail type based on case strength, priors, charges, court */
function determineBailType(
  charges: ChargeType, caseStrength: number, priors: number, courtType: CourtType,
): BailType {
  // Bail denied: airtight case + serious federal charges
  if (caseStrength >= BAIL_SYSTEM.bail_denied_min_case_strength
      && courtType === 'federal'
      && BAIL_SYSTEM.bail_denied_charges.includes(charges)) {
    return 'denied';
  }

  // ROR: weak case, first-timer, municipal only
  if (caseStrength <= BAIL_SYSTEM.ror_max_case_strength
      && priors <= BAIL_SYSTEM.ror_max_priors
      && courtType === 'municipal') {
    return 'ror';
  }

  return 'cash';
}

/** Determine whether arrest is quiet or public */
function determineArrestVisibility(
  copState: CopState, caseStrength: number, player: { heat: number },
): ArrestVisibility {
  const attitude = copState.attitude ?? 'by_the_book';
  const rank = copState.rank ?? 'beat_cop';
  const isUndercover = rank === 'undercover' || rank === 'dea_undercover' || rank === 'interpol_undercover';

  // Quiet arrest conditions
  if (isUndercover) return 'quiet';
  if ((attitude === 'ambitious' || attitude === 'by_the_book') && caseStrength < 70) return 'quiet';

  // Public arrest conditions
  if (attitude === 'corrupt') return 'public';
  if (caseStrength >= 70) return 'public';
  if (player.heat >= 80) return 'public';

  // Random 20% chance any arrest goes public
  if (Math.random() < 0.20) return 'public';

  return 'quiet';
}

/**
 * Trial/Sentencing Pipeline — progresses prison cases through stages.
 */
export async function processTrialPipeline(): Promise<void> {
  const debugLog = (msg: string) => { try { fs.appendFileSync('./sim-output/agent-debug.log', `[trial] ${msg}\n`); } catch {} };
  const players = await Q.getAlivePlayers();

  let processedCount = 0;
  for (const p of players) {
    // Process jailed/imprisoned players AND active players with pending cases (posted bail)
    if (p.status !== 'in_jail' && p.status !== 'in_prison' && p.status !== 'active' && p.status !== 'probation') continue;
    processedCount++;

    const cases = await Q.getPrisonCasesByPlayer(p.id);
    for (const pc of cases) {
      if (pc.stage === 'resolved') continue;

      const caseAge = (getVirtualNow() - new Date(pc.created_at).getTime()) / (1000 * 60 * 60); // hours
      debugLog(`${p.street_name} case=${pc.id.slice(0,8)} stage=${pc.stage} caseAge=${caseAge.toFixed(1)}h created=${pc.created_at} now=${new Date(getVirtualNow()).toISOString()}`);

      // Stage: arraignment → pre_trial (after ~24-48 hours)
      if (pc.stage === 'arraignment' && caseAge >= 24) {
        debugLog(`  ADVANCING ${p.street_name} to pre_trial (caseAge=${caseAge.toFixed(1)}h >= 24)`);
        await Q.updateCase(pc.id, { stage: 'pre_trial' as any });

        // Offer plea deal — prosecution always tries to avoid trial
        // Stronger cases = worse deals for defendant
        if (pc.case_strength >= 40) {
          let reductionPct: number;
          if (pc.case_strength >= 80) {
            reductionPct = 10 + Math.random() * 15; // 10-25% — strong case, take it or leave it
          } else if (pc.case_strength >= 60) {
            reductionPct = 20 + Math.random() * 15; // 20-35% — decent deal
          } else {
            reductionPct = 30 + Math.random() * 20; // 30-50% — weak case, generous deal
          }
          await Q.updateCase(pc.id, {
            plea_offered: true as any,
            plea_reduction_pct: Math.round(reductionPct),
          });
        }

        await Q.dispatchEvent('prison.arraignment', {
          player_id: p.id,
          case_id: pc.id,
          charges: pc.charges,
          plea_offered: pc.case_strength >= 40 && pc.case_strength <= 80,
        }, { targetPlayerId: p.id, energy: 0.6 });
      }

      // Stage: pre_trial — auto-accept plea if beneficial (AI players) or advance to trial
      if (pc.stage === 'pre_trial' && caseAge >= 72 && !pc.trial_scheduled_at) {
        // Auto-accept plea if offered and case is strong (conviction likely)
        if (pc.plea_offered && pc.case_strength >= 60) {
          const baseReductionPct = pc.plea_reduction_pct ?? 30;
          const lawyerPleaBonus = LAWYER_TIERS.plea_bonus[pc.lawyer_tier ?? 0] ?? 0;
          const reductionPct = Math.min(70, baseReductionPct + lawyerPleaBonus); // cap at 70%
          let sentenceDays = Math.round(pc.base_sentence_days * (1 - reductionPct / 100));
          sentenceDays = Math.max(1, sentenceDays);

          const sentenceStart = new Date(getVirtualNow());
          const sentenceEnd = new Date(getVirtualNow() + sentenceDays * 24 * 60 * 60 * 1000);

          await Q.updateCase(pc.id, {
            stage: 'resolved' as any,
            outcome: 'plea_deal' as any,
            cooperated: true as any,
            final_sentence_days: sentenceDays,
            sentence_start: sentenceStart as any,
            sentence_end: sentenceEnd as any,
            resolved_at: new Date(getVirtualNow()) as any,
          });

          const player = await Q.getPlayer(p.id);
          if (player) {
            await Q.updatePlayer(p.id, {
              status: sentenceDays > 0 ? 'in_prison' as any : 'active' as any,
              prison_type: sentenceDays > 30 ? 'prison' : 'jail' as any,
              prison_sentence_ends: sentenceEnd as any,
              total_convictions: player.total_convictions + 1,
            });

            // Assign prison facility (prison game starts on plea deal too)
            if (sentenceDays > 0) {
              try {
                await assignFacility(
                  p.id, pc.id, player.city ?? 'new_york',
                  pc.charges, pc.court_type ?? 'municipal', sentenceDays,
                );
              } catch (err: any) {
                console.error(`[trial] Failed to assign facility for plea ${p.id}: ${err.message}`);
              }
            }
          }

          debugLog(`  ${p.street_name} ACCEPTED PLEA — ${reductionPct}% reduction → ${sentenceDays} days`);
          await Q.dispatchEvent('prison.plea_accepted', {
            player_id: p.id,
            case_id: pc.id,
            reduction_pct: reductionPct,
            sentence_days: sentenceDays,
          }, { priority: 'high', targetPlayerId: p.id, energy: 0.7 });
          continue; // Skip to next case
        }

        // No plea or weak case — go to trial
        const trialDelay = (2 + Math.random() * 3) * 24 * 60 * 60 * 1000; // 2-5 game-days from NOW
        const trialDate = new Date(getVirtualNow() + trialDelay); // Fix: relative to now, not arrest time

        await Q.updateCase(pc.id, {
          stage: 'trial' as any,
          trial_scheduled_at: trialDate as any,
        });
      }

      // Stage: trial → resolved (when trial_scheduled_at has passed)
      if (pc.stage === 'trial' && pc.trial_scheduled_at) {
        const trialTime = new Date(pc.trial_scheduled_at).getTime();
        if (getVirtualNow() >= trialTime) {
          await resolveTrial(p.id, pc);
        }
      }
    }
  }
  debugLog(`processTrialPipeline done — ${processedCount} players with cases checked`);
}

/**
 * Resolve a trial — determine conviction or acquittal.
 * Phase 4: federal court, first-timer leniency, good behavior.
 */
async function resolveTrial(
  playerId: string,
  pc: { id: string; case_strength: number; charges: string; charge_severity: string;
         base_sentence_days: number; lawyer_tier: number; cooperated: boolean;
         prior_convictions: number; drug_type: string | null; bail_posted: boolean;
         court_type?: string; bail_type?: string | null },
): Promise<void> {
  const player = await Q.getPlayer(playerId);
  if (!player) return;

  simLogger.tickCounters.trialsCompleted++;
  const courtType = (pc.court_type as CourtType) ?? 'municipal';

  // ── Girlfriend one-time burn abilities: case_dismissal & mistrial ──
  // These fire AUTOMATICALLY when trial resolves — dramatic, irreversible
  try {
    

    // chiefs_daughter: case_dismissal (loyalty 80+, one-time burn)
    if (await hasGirlfriendAbility(playerId, 'case_dismissal')) {
      const burned = await burnGirlfriendAbility(playerId, 'case_dismissal');
      if (burned) {
        // Case dismissed — father buries it, but transfers out (relationship over)
        await Q.updateCase(pc.id, {
          stage: 'resolved' as any,
          outcome: 'dismissed' as any,
          resolved_at: new Date(getVirtualNow()) as any,
        });
        await Q.updatePlayer(playerId, {
          status: 'active' as any,
          active_case_id: null,
          prison_sentence_ends: null,
          prison_type: null,
        });
        await Q.adjustHeat(playerId, -20, player.city ?? undefined);

        console.log(`[trial] CASE DISMISSED: ${player.street_name} — chief's daughter's father buried the case. Relationship burned.`);
        await Q.dispatchEvent('prison.trial', {
          player_id: playerId,
          case_id: pc.id,
          outcome: 'dismissed_girlfriend',
          charges: pc.charges,
          heat_reduction: 20,
          girlfriend_burned: burned.archetype,
        }, { priority: 'urgent', targetPlayerId: playerId, energy: 1.0 });

        try {
          
          await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, playerId, 'player',
            `CASE DISMISSED. Her father pulled every string he had — your case is gone. But so is she. He transferred to another precinct and took his daughter with him. It's over between you two.`);
        } catch { /* non-critical */ }
        return; // Case resolved, skip normal trial
      }
    }

    // lawyer_daughter: mistrial (loyalty 80+, one-time burn)
    if (await hasGirlfriendAbility(playerId, 'mistrial')) {
      const burned = await burnGirlfriendAbility(playerId, 'mistrial');
      if (burned) {
        // Mistrial — father forces procedural collapse, but gets disbarred
        await Q.updateCase(pc.id, {
          stage: 'resolved' as any,
          outcome: 'dismissed' as any,
          resolved_at: new Date(getVirtualNow()) as any,
        });
        await Q.updatePlayer(playerId, {
          status: 'active' as any,
          active_case_id: null,
          prison_sentence_ends: null,
          prison_type: null,
        });
        await Q.adjustHeat(playerId, -15, player.city ?? undefined);

        console.log(`[trial] MISTRIAL: ${player.street_name} — lawyer's daughter's father forced a mistrial. Father disbarred, relationship burned.`);
        await Q.dispatchEvent('prison.trial', {
          player_id: playerId,
          case_id: pc.id,
          outcome: 'mistrial_girlfriend',
          charges: pc.charges,
          heat_reduction: 15,
          girlfriend_burned: burned.archetype,
        }, { priority: 'urgent', targetPlayerId: playerId, energy: 1.0 });

        try {
          
          await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, playerId, 'player',
            `MISTRIAL DECLARED. Her father found a fatal procedural flaw and blew the case apart in open court. But the bar association is investigating him now — he's done practicing law. She blames you. It's over.`);
        } catch { /* non-critical */ }
        return; // Case resolved, skip normal trial
      }
    }
  } catch { /* girlfriend system non-critical */ }

  let convictionChance = pc.case_strength / 100;

  // Lawyer effect — multiplicative reduction (lawyers help more on weaker cases, can't beat iron evidence)
  const lawyerConvReduction = LAWYER_TIERS.conviction_reduction[pc.lawyer_tier] ?? 0;
  convictionChance *= (1 - lawyerConvReduction);

  if (pc.cooperated) {
    convictionChance -= 0.10;
  }

  convictionChance += pc.prior_convictions * 0.05;
  convictionChance = Math.max(0.20, Math.min(0.95, convictionChance));

  const convicted = Math.random() < convictionChance;

  if (convicted) {
    simLogger.tickCounters.convictions++;
    // Phase 4: First-timer leniency — probation instead of prison
    // Ring gate: city ring+ players are too big to walk — no probation
    const chargeType = pc.charges as ChargeType;
    let probationEligible = pc.prior_convictions === 0
        && courtType === 'municipal'
        && FIRST_TIMER.eligible_charges.includes(chargeType);
    if (probationEligible) {
      try {
        const ringInfo = await calculatePlayerRing(playerId);
        const maxRing = (FIRST_TIMER as any).max_ring_for_probation ?? 'street';
        const ringOrder = ['street', 'city', 'faction', 'cross_faction', 'source'];
        if (ringOrder.indexOf(ringInfo.ring) > ringOrder.indexOf(maxRing)) {
          probationEligible = false; // too big — judge throws the book
        }
      } catch { /* default to eligible if ring calc fails */ }
    }
    if (probationEligible && Math.random() < FIRST_TIMER.probation_chance) {
      // Probation path
      const probationDays = FIRST_TIMER.probation_days[chargeType] ?? 30;
      const probationEnds = new Date(getVirtualNow() + probationDays * 24 * 60 * 60 * 1000);

      await Q.updateCase(pc.id, {
        stage: 'resolved' as any,
        outcome: 'probation' as any,
        final_sentence_days: probationDays,
        resolved_at: new Date(getVirtualNow()) as any,
      });

      await Q.updatePlayer(playerId, {
        status: 'probation' as any,
        active_case_id: null,
        prison_sentence_ends: null,
        prison_type: null,
        total_convictions: player.total_convictions + 1,
        probation_ends: probationEnds as any,
      });

      await Q.dispatchEvent('probation.assigned', {
        player_id: playerId,
        case_id: pc.id,
        probation_days: probationDays,
        probation_ends: probationEnds.toISOString(),
        charges: pc.charges,
      }, { priority: 'high', targetPlayerId: playerId, energy: 0.7 });

      // Spawn PO for probation supervision
      try {
        
        await spawnParoleOfficer(
          playerId,
          player.city ?? 'new_york',
          'probation',
          probationDays,
        );
      } catch (err: any) {
        console.error(`[trial] PO spawn error for ${playerId}: ${err.message}`);
      }

      return;
    }

    // Standard conviction path
    let sentenceDays = pc.base_sentence_days;
    const lawyerSentReduction = LAWYER_TIERS.sentence_reduction[pc.lawyer_tier] ?? 0;
    sentenceDays = Math.round(sentenceDays * (1 - lawyerSentReduction));

    if (pc.cooperated) {
      sentenceDays = Math.round(sentenceDays * 0.70);
    }

    const ringInfo = await calculatePlayerRing(playerId);
    const ringMult = PRISON.ring_sentence_multiplier[ringInfo.ring] ?? 1.0;
    sentenceDays = Math.round(sentenceDays * ringMult);

    sentenceDays = Math.round(sentenceDays * (1 + pc.prior_convictions * 0.25));

    // Phase 4: Municipal good behavior reduction (not available in federal)
    if (courtType === 'municipal') {
      sentenceDays = Math.round(sentenceDays * (1 - COURT_SYSTEM.municipal_good_behavior_reduction));
    }

    // Girlfriend ability: medical_sentence_reduction (doctor_daughter, loyalty 65+)
    // Fake medical records reduce prison sentence by 20%
    try {
      
      if (await hasGirlfriendAbility(playerId, 'medical_sentence_reduction')) {
        const originalDays = sentenceDays;
        sentenceDays = Math.round(sentenceDays * 0.80);
        console.log(`[trial] MEDICAL REDUCTION: ${player.street_name} sentence ${originalDays} → ${sentenceDays} days (doctor's daughter fake records)`);
      }
    } catch { /* non-critical */ }

    sentenceDays = Math.max(1, sentenceDays);

    const sentenceStart = new Date(getVirtualNow());
    const sentenceEnd = new Date(getVirtualNow() + sentenceDays * 24 * 60 * 60 * 1000);

    const heatReduction = Math.min(30, sentenceDays * 0.5);

    await Q.updateCase(pc.id, {
      stage: 'resolved' as any,
      outcome: 'convicted' as any,
      final_sentence_days: sentenceDays,
      sentence_start: sentenceStart as any,
      sentence_end: sentenceEnd as any,
      resolved_at: new Date(getVirtualNow()) as any,
    });

    await Q.updatePlayer(playerId, {
      status: 'in_prison' as any,
      prison_type: sentenceDays > 30 ? 'prison' : 'jail' as any,
      prison_sentence_ends: sentenceEnd as any,
      total_convictions: player.total_convictions + 1,
    });
    await Q.adjustHeat(playerId, -heatReduction, player.city ?? undefined);

    // Assign prison facility and create prison_inmates record (prison game starts)
    try {
      await assignFacility(
        playerId, pc.id, player.city ?? 'new_york',
        pc.charges, courtType, sentenceDays,
      );
    } catch (err: any) {
      console.error(`[trial] Failed to assign facility for ${playerId}: ${err.message}`);
    }

    await Q.dispatchEvent('prison.trial', {
      player_id: playerId,
      case_id: pc.id,
      outcome: 'convicted',
      sentence_days: sentenceDays,
      charges: pc.charges,
      court_type: courtType,
      sentence_end: sentenceEnd.toISOString(),
      heat_reduction: heatReduction,
    }, { priority: 'high', targetPlayerId: playerId, energy: 0.9 });

  } else {
    simLogger.tickCounters.acquittals++;
    await Q.updateCase(pc.id, {
      stage: 'resolved' as any,
      outcome: 'dismissed' as any,
      resolved_at: new Date(getVirtualNow()) as any,
    });

    await Q.updatePlayer(playerId, {
      status: 'active' as any,
      active_case_id: null,
      prison_sentence_ends: null,
      prison_type: null,
    });
    await Q.adjustHeat(playerId, -15, player.city ?? undefined);

    await Q.dispatchEvent('prison.trial', {
      player_id: playerId,
      case_id: pc.id,
      outcome: 'acquitted',
      charges: pc.charges,
      heat_reduction: 15,
    }, { priority: 'high', targetPlayerId: playerId, energy: 0.7 });
  }
}

/**
 * Phase 4: Process snitch information from a jailed player.
 * Returns the sentence reduction percentage, or null if rejected.
 */
export async function processSnitchInfo(
  snitchPlayerId: string, targetPlayerId: string,
): Promise<{ reduction_pct: number; case_boost: number; heat_boost: number } | null> {
  // Count transactions between snitch and target
  const txCount = await Q.getTransactionCountBetween(snitchPlayerId, targetPlayerId);
  if (txCount < SNITCH_SYSTEM.min_transactions) return null;

  // Determine intel value tier
  let caseBoostRange: [number, number];
  let heatBoost = 0;
  const thresholds = SNITCH_SYSTEM.transaction_thresholds;

  if (txCount > thresholds.medium) {
    caseBoostRange = SNITCH_SYSTEM.case_boost_high as [number, number];
    heatBoost = SNITCH_SYSTEM.heat_boost_high;
  } else if (txCount > thresholds.low) {
    caseBoostRange = SNITCH_SYSTEM.case_boost_medium as [number, number];
    heatBoost = SNITCH_SYSTEM.heat_boost_medium;
  } else {
    caseBoostRange = SNITCH_SYSTEM.case_boost_low as [number, number];
  }

  const caseBoost = caseBoostRange[0] + Math.random() * (caseBoostRange[1] - caseBoostRange[0]);
  const [redMin, redMax] = SNITCH_SYSTEM.sentence_reduction_range;
  const reductionPct = redMin + (Math.min(txCount, 20) / 20) * (redMax - redMin);

  // Apply heat boost to target (in their current city)
  const target = await Q.getPlayer(targetPlayerId);
  if (target && target.is_alive) {
    await Q.adjustHeat(targetPlayerId, heatBoost, target.city ?? undefined);
  }

  // Boost case_strength for any cop targeting this player
  const cops = await Q.getAgentsByType('cop');
  for (const cop of cops) {
    const state = getAgentState<CopState>(cop);
    if (state.active_case_target === targetPlayerId) {
      state.case_strength = Math.min(100, (state.case_strength ?? 0) + caseBoost);
      await Q.updateAgent(cop.id, { agent_state: setAgentState(state) });
      break; // boost one cop's case
    }
  }

  // Ear rumor chance
  if (Math.random() < SNITCH_SYSTEM.ear_rumor_chance) {
    await Q.dispatchEvent('intel.people_movement', {
      event: 'snitch_rumor',
      city: target?.city ?? null,
      hint: 'Word is someone\'s talking to the cops...',
    }, { priority: 'normal', energy: 0.4 });
  }

  return { reduction_pct: reductionPct, case_boost: caseBoost, heat_boost: heatBoost };
}

/**
 * Phase 4: Process probation expiry — release players whose probation has ended.
 */
export async function processProbationExpiry(): Promise<void> {
  const players = await Q.getAlivePlayers();
  const now = new Date(getVirtualNow());
  let violations = 0;
  let completions = 0;

  for (const p of players) {
    if (p.status !== 'probation' || !p.probation_ends) continue;

    const expiryDate = new Date(p.probation_ends);

    // Check for probation violation: PO-detected dealing → re-arrest
    // PO reports feed police case building. If recent sells detected, 20% chance PO catches it
    const recentSells = await Q.getRecentSellCount(p.id, 10); // last 10 ticks (~5 min)
    if (recentSells > 0 && Math.random() < 0.20) {
      // Probation violation — create real prison case with doubled sentence

      // Find the original case to determine base sentence
      let originalSentenceDays = 30; // default
      try {
        const cases = await Q.getPlayerCases(p.id);
        const lastCase = cases?.find((c: any) => c.outcome === 'probation');
        if (lastCase) {
          originalSentenceDays = lastCase.base_sentence_days ?? 30;
        }
      } catch (err: any) { console.warn('[prison-tick] fetch original case for violation failed:', err.message); }

      const doubledSentence = originalSentenceDays * 2;

      await Q.updatePlayer(p.id, {
        status: 'in_prison' as any,
        probation_ends: null,
        prison_type: 'prison' as any,
        prison_sentence_ends: new Date(getVirtualNow() + doubledSentence * 24 * 60 * 60 * 1000) as any,
        total_convictions: (p.total_convictions ?? 0) + 1,
      });

      // Create a new prison case for the violation
      try {
        await Q.createPrisonCase({
          player_id: p.id,
          charges: 'distribution',
          drug_type: null,
          charge_severity: 'felony',
          case_strength: 95,
          base_sentence_days: doubledSentence,
          bail_amount: 0,
          prior_convictions: (p.total_convictions ?? 0),
          court_type: 'municipal',
          bail_type: 'denied',
          arrest_visibility: 'public',
          lawyer_tier: 0,
          stage: 'resolved',
          outcome: 'convicted',
          final_sentence_days: doubledSentence,
        } as any);
      } catch (err: any) { console.warn('[prison-tick] create violation prison case failed:', err.message); }

      // Assign facility
      try {
        
        await assignFacility(p.id, 'violation', p.city ?? 'new_york', 'distribution', 'municipal', doubledSentence);
      } catch (err: any) { console.warn('[prison-tick] assign facility for violation failed:', err.message); }

      // Deactivate the PO (player going back inside)
      try {
        const allCops = await Q.getAgentsByType('cop');
        
        for (const cop of allCops) {
          const cs = getAgentState(cop) as any;
          if (cs.rank === 'parole_officer' && cs.supervised_player_id === p.id) {
            await Q.updateAgent(cop.id, { status: 'inactive' } as any);
            break;
          }
        }
      } catch (err: any) { console.warn('[prison-tick] deactivate PO failed:', err.message); }

      await Q.dispatchEvent('probation.violated', {
        player_id: p.id,
        recent_sells: recentSells,
        doubled_sentence: doubledSentence,
        original_sentence: originalSentenceDays,
      }, {
        priority: 'urgent',
        targetPlayerId: p.id,
        energy: 0.9,
      });

      violations++;
      console.log(`[prison] PROBATION VIOLATION: ${p.street_name} caught dealing on probation. Sentence: ${doubledSentence} days (2x original ${originalSentenceDays}).`);

      try {
        
        await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, p.id, 'player',
          `PROBATION VIOLATION. You were caught dealing while on probation. Back inside — ${doubledSentence} days. The judge doubled your sentence.`);
      } catch (err: any) { console.warn('[prison-tick] violation SMS failed:', err.message); }
      continue;
    }

    // Normal expiry
    if (expiryDate <= now) {
      await Q.updatePlayer(p.id, {
        status: 'active' as any,
        probation_ends: null,
      });

      completions++;
      console.log(`[prison] PROBATION COMPLETE: ${p.street_name} is off probation.`);

      await Q.dispatchEvent('probation.completed', {
        player_id: p.id,
      }, { priority: 'normal', targetPlayerId: p.id });
    }
  }

  if (violations > 0 || completions > 0) {
    console.log(`[prison] Probation: ${completions} completed, ${violations} violations.`);
  }
}

/**
 * Seize seizable assets on arrest.
 * Stash house property role reduces seizure count by 30%.
 */
export async function processAssetSeizure(playerId: string, caseId: string): Promise<void> {
  const seizableAssets = await Q.getSeizableAssets(playerId);
  if (seizableAssets.length === 0) return;

  // Stash house bonus: reduce number of assets seized by 30%
  let maxSeize = 3;
  try {
    
    const bonuses = await getPropertyBonuses(playerId);
    if (bonuses.stashProtection > 0) {
      maxSeize = Math.max(1, Math.round(maxSeize * (1 - bonuses.stashProtection)));
    }
  } catch { /* property-operations not available, use default */ }

  const toSeize = seizableAssets.slice(0, maxSeize);
  let totalSeized = 0;

  for (const asset of toSeize) {
    await Q.updatePlayerAsset(asset.id, {
      status: 'seized' as any,
      seized_by_case_id: caseId,
    });
    totalSeized += asset.current_value;
  }

  if (totalSeized > 0) {
    simLogger.tickCounters.assetsSeized += toSeize.length;
    await Q.dispatchEvent('asset.seized', {
      player_id: playerId,
      case_id: caseId,
      assets_seized: toSeize.length,
      total_value: totalSeized,
    }, { priority: 'high', targetPlayerId: playerId, energy: 0.8 });
  }
}

/**
 * Auto-determine lawyer tier based on player's cash and city lawyer availability.
 * Richer players can afford better lawyers. City availability matters.
 * Tier 1 = public defender (free), Tier 2-4 = private (escalating cost).
 */
async function determineLawyerTier(
  playerId: string,
  player: { cash_dirty: number; cash_clean: number; city: string | null; street_reputation: number },
): Promise<number> {
  const totalCash = player.cash_dirty + player.cash_clean;

  // Check what lawyers are available in the player's city
  let maxCityTier = 1;
  if (player.city) {
    const cityLawyers = await Q.getAgentsByTypeAndCity('lawyer', player.city);
    for (const l of cityLawyers) {
      const ls = l.agent_state ? JSON.parse(l.agent_state) : {};
      const lt = ls.lawyer_tier ?? 1;
      if (lt > maxCityTier) maxCityTier = lt;
    }
  }

  // Tier thresholds: what you can afford + what's available
  let affordableTier = 1; // public defender
  if (totalCash >= 100000 && player.street_reputation >= 40) affordableTier = 4;
  else if (totalCash >= 50000 && player.street_reputation >= 25) affordableTier = 3;
  else if (totalCash >= 15000) affordableTier = 2;

  let effectiveTier = Math.min(affordableTier, maxCityTier);

  // Girlfriend ability: lawyer_tier_boost (lawyer_daughter, loyalty 20+)
  // Her father's connections effectively boost your lawyer one tier
  try {
    
    if (await hasGirlfriendAbility(playerId, 'lawyer_tier_boost')) {
      effectiveTier = Math.min(4, effectiveTier + 1);
      console.log(`[prison] LAWYER BOOST: ${player.street_reputation >= 0 ? 'player' : 'unknown'} lawyer tier ${effectiveTier - 1} → ${effectiveTier} (lawyer's daughter connections)`);
    }
  } catch { /* non-critical */ }

  return effectiveTier;
}

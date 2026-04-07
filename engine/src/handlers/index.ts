/**
 * Tick handler orchestrator — wired into RaveLifePlugin.onSlowTick().
 */

import { runDecayTick } from './decay-tick.js';
import { runEconomyTick } from './economy-tick.js';
import { runLifecycleTick } from './lifecycle-tick.js';
import { processEventQueue } from './event-processor.js';
import { processScheduledResponses } from './message-responder.js';
import { processAgentTick } from './agent-scheduler.js';
import { processEventCascades } from '../engine/cascade.js';
import { processInteractionQueue } from '../engine/interaction-engine.js';
import { processInfoPropagation, surfaceInfoToPlayers } from '../engine/info-propagation.js';
import { CASCADE } from '../config/game.js';
import { beginTick, endTick } from '../db/db-layer.js';
import { simLogger } from '../sim/sim-logger.js';
import type { TickSummary } from '../sim/sim-logger.js';
import { getRealNow } from '../sim/sim-clock.js';
import { processGirlfriendMissions } from './girlfriend-mission-tick.js';

let tickCounter = 0;
let agentTickInterval = 3; // Every Nth slow tick. Default 3 (~90 game-min). Increased at high speed.

export function setAgentTickInterval(n: number): void { agentTickInterval = Math.max(1, n); }

export interface SlowTickResult {
  eventsProcessed: number;
  agentsProcessed: number;
}

export async function onSlowTick(timestamp: number): Promise<SlowTickResult> {
  tickCounter++;
  simLogger.tickCounter = tickCounter;
  // NOTE: tickCounters are reset AFTER logTickSummary (end of this function),
  // not here. Player actions happen on fast ticks between slow ticks, so
  // resetting here would lose all buy/sell/travel/etc. counters.

  const tickStartMs = getRealNow();

  // Clear per-tick read cache — all queries this tick get fresh data
  beginTick();

  const fs = await import('fs');
  if (tickCounter <= 10 || tickCounter % 3 === 0) {
    fs.appendFileSync('./sim-output/agent-debug.log', `[onSlowTick] tickCounter=${tickCounter} timestamp=${timestamp} willProcessAgents=${tickCounter % 3 === 0}\n`);
  }
  let eventsProcessed = 0;
  let agentsProcessed = 0;

  try {
    // Every tick: process pending events + fire any scheduled message responses
    eventsProcessed += await processEventQueue();
    await processScheduledResponses();

    // Girlfriend fondness + relationship progression (every slow tick)
    {
      try {
        await processGirlfriendMissions(tickCounter);
      } catch (err: any) {
        fs.appendFileSync('./sim-output/agent-debug.log', `[onSlowTick] girlfriendMissions threw: ${err.message}\n${err.stack}\n`);
      }
    }

    // Every tick: decay + lifecycle + info propagation (independent — run in parallel)
    await Promise.all([
      runDecayTick(),
      runLifecycleTick(),
      processInfoPropagation().catch(() => {}),
    ]);

    // Every Nth tick: event cascade processing (fires on completed events)
    if (tickCounter % CASCADE.processing_interval === 0) {
      await processEventCascades();
    }

    // Every Nth tick: economy + agent decisions (independent — run in parallel)
    // At speed 1x: every 3rd tick (~90 game-min). At 50x: every 9th+ tick to reduce DB pressure.
    if (tickCounter % agentTickInterval === 0) {
      const [econResult, agentResult] = await Promise.allSettled([
        runEconomyTick(),
        processAgentTick(),
      ]);
      if (econResult.status === 'rejected') {
        console.error(`[economy] ERROR: ${econResult.reason?.message}`);
        fs.appendFileSync('./sim-output/agent-debug.log', `[onSlowTick] runEconomyTick threw: ${econResult.reason?.message}\n${econResult.reason?.stack}\n`);
      }
      if (agentResult.status === 'fulfilled') {
        agentsProcessed += agentResult.value;
      } else {
        fs.appendFileSync('./sim-output/agent-debug.log', `[onSlowTick] processAgentTick threw: ${agentResult.reason?.message}\n${agentResult.reason?.stack}\n`);
      }

      // Process interactions + surface info in parallel (independent of each other)
      await Promise.allSettled([
        processInteractionQueue().catch((err: any) => {
          fs.appendFileSync('./sim-output/agent-debug.log', `[onSlowTick] processInteractionQueue threw: ${err.message}\n`);
        }),
        surfaceInfoToPlayers().catch((err: any) => {
          fs.appendFileSync('./sim-output/agent-debug.log', `[onSlowTick] surfaceInfoToPlayers threw: ${err.message}\n`);
        }),
      ]);
    }
  } finally {
    // End-of-tick cleanup
    await endTick();
  }

  // ── Sim Logger: tick summary ──
  const tickDurationMs = getRealNow() - tickStartMs;
  try {
    const Q = await import('../db/queries.js');
    const players = await Q.getAlivePlayers();
    const active = players.filter((p: any) => p.status === 'active' || p.status === 'probation').length;
    const jailed = players.filter((p: any) => p.status === 'in_jail' || p.status === 'in_prison').length;
    const dead = players.filter((p: any) => !p.is_alive).length;

    const tc = simLogger.tickCounters;
    const summary: TickSummary = {
      tick: tickCounter,
      gameTime: (await import('../sim/sim-clock.js')).formatVirtualTime(),
      activePlayers: active,
      jailedPlayers: jailed,
      deadPlayers: dead,
      totalAgentsProcessed: agentsProcessed,
      eventsProcessed,
      // ── Original counters ──
      intelGenerated: tc.intelGenerated,
      interactionsProcessed: tc.interactionsProcessed,
      arrestsMade: tc.arrestsMade,
      robberiesOccurred: tc.robberiesOccurred,
      robberiesPrevented: tc.robberiesPrevented,
      ordersIssued: tc.ordersIssued,
      orderRefusals: tc.orderRefusals,
      coldApproaches: tc.coldApproaches,
      lawyerJailApproaches: tc.lawyerJailApproaches,
      tickDurationMs,
      // ── Expanded counters ──
      casesBuilt: tc.casesBuilt,
      intelShared: tc.intelShared,
      travelDepartures: tc.travelDepartures,
      travelArrivals: tc.travelArrivals,
      transitBusts: tc.transitBusts,
      shipmentsIntercepted: tc.shipmentsIntercepted,
      shipmentsDelivered: tc.shipmentsDelivered,
      travelCostsTotal: tc.travelCostsTotal,
      probationViolations: tc.probationViolations,
      poReportsFiled: tc.poReportsFiled,
      goodTimeDaysEarned: tc.goodTimeDaysEarned,
      prisonDaysProcessed: tc.prisonDaysProcessed,
      crewHired: tc.crewHired,
      crewDeserted: tc.crewDeserted,
      addictionEvents: tc.addictionEvents,
      modeChanges: tc.modeChanges,
      venueHarassments: tc.venueHarassments,
      connectionsBridged: tc.connectionsBridged,
      productionCompleted: tc.productionCompleted,
      laundered: tc.laundered,
      bribesAttempted: tc.bribesAttempted,
      dealsCompleted: tc.dealsCompleted,
      // ── Crime network counters ──
      orgApproaches: tc.orgApproaches,
      orgTributeDemands: tc.orgTributeDemands,
      orgTributePaid: tc.orgTributePaid,
      orgDispositionChanges: tc.orgDispositionChanges,
      orgRivalryEvents: tc.orgRivalryEvents,
      orgOffensiveActions: tc.orgOffensiveActions,
      orgBuyerDemands: tc.orgBuyerDemands,
      // ── Endgame counters ──
      federalTaskForcesCreated: tc.federalTaskForcesCreated,
      federalCaseBuilds: tc.federalCaseBuilds,
      federalConvictions: tc.federalConvictions,
      cartelTributesDemanded: tc.cartelTributesDemanded,
      cartelEnforcerVisits: tc.cartelEnforcerVisits,
      bountiesPlaced: tc.bountiesPlaced,
      bountiesAccepted: tc.bountiesAccepted,
      bountiesExpired: tc.bountiesExpired,
      cartelWarsStarted: tc.cartelWarsStarted,
      cartelWarsEnded: tc.cartelWarsEnded,
      // ── Financial counters ──
      financialHeatGained: tc.financialHeatGained,
      irsInvestigationsOpened: tc.irsInvestigationsOpened,
      irsDEACoordinations: tc.irsDEACoordinations,
      // ── Informant/witness/conflict counters ──
      informantIntelGenerated: tc.informantIntelGenerated,
      informantsBurned: tc.informantsBurned,
      witnessesCreated: tc.witnessesCreated,
      witnessesBribed: tc.witnessesBribed,
      witnessesIntimidated: tc.witnessesIntimidated,
      witnessesEliminated: tc.witnessesEliminated,
      conflictsStarted: tc.conflictsStarted,
      sympathyApplied: tc.sympathyApplied,
      // ── Drama counters ──
      crewDramaEvents: tc.crewDramaEvents,
      girlfriendDangerEvents: tc.girlfriendDangerEvents,
      snitchInvestigationsResolved: tc.snitchInvestigationsResolved,
      // ── Companion counters ──
      companionMissionsStarted: tc.companionMissionsStarted,
      companionMissionsCompleted: tc.companionMissionsCompleted,
      companionDeployments: tc.companionDeployments,
      // ── Skill counters ──
      skillTransfers: tc.skillTransfers,
      skillDecays: tc.skillDecays,
      // ── Property counters ──
      rentPayments: tc.rentPayments,
      evictions: tc.evictions,
      hotelCheckIns: tc.hotelCheckIns,
      // ── Venue counters ──
      venueRevenue: tc.venueRevenue,
      venuelaundryOps: tc.venuelaundryOps,
      // ── New detailed counters ──
      playerDeaths: tc.playerDeaths,
      prisonReleases: tc.prisonReleases,
      bailPosted: tc.bailPosted,
      trialsCompleted: tc.trialsCompleted,
      convictions: tc.convictions,
      acquittals: tc.acquittals,
      drugsBought: tc.drugsBought,
      drugsSold: tc.drugsSold,
      hitsOrdered: tc.hitsOrdered,
      hitsExecuted: tc.hitsExecuted,
      hitsFailed: tc.hitsFailed,
      assetsPurchased: tc.assetsPurchased,
      assetsSeized: tc.assetsSeized,
      connectionTierUps: tc.connectionTierUps,
      connectionsBurned: tc.connectionsBurned,
      crewPromoted: tc.crewPromoted,
      crewDisbanded: tc.crewDisbanded,
      girlfriendTierUps: tc.girlfriendTierUps,
      girlfriendDeaths: tc.girlfriendDeaths,
      debtDefaults: tc.debtDefaults,
      foodPurchases: tc.foodPurchases,
      poolSpawns: tc.poolSpawns,
      replacementSpawns: tc.replacementSpawns,
      traitDrifts: tc.traitDrifts,
      spotDiscoveries: tc.spotDiscoveries,
      spotReputationChanges: tc.spotReputationChanges,
    };
    simLogger.logTickSummary(summary);

    // Reset counters AFTER logging — accumulates across fast ticks between slow ticks
    simLogger.resetTickCounters();

    // Every 10 ticks: log player states
    if (tickCounter % 10 === 0) {
      await simLogger.logPlayerStates(players);
    }

    // Every 30 ticks: full world snapshot
    if (tickCounter % 30 === 0) {
      await simLogger.captureWorldSnapshot();
    }
  } catch { /* logging must never kill the tick */ }

  return { eventsProcessed, agentsProcessed };
}

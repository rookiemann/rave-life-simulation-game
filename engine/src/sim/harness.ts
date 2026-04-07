/**
 * Simulation Harness — runs the game at accelerated speed.
 *
 * Creates synthetic players, advances ticks, and logs everything.
 * Full-spectrum data capture for all game systems.
 *
 * Usage:
 *   npx tsx src/sim/index.ts --players=3 --days=1 --speed=1000 --log=events
 *   npx tsx src/sim/index.ts --players=6 --days=90 --speed=1000 --log=quiet
 *   npx tsx src/sim/index.ts --players=1 --ticks=50 --log=full --llm
 */

import { bootstrap } from '../index.js';
import { onSlowTick } from '../handlers.js';
import * as Q from '../db/queries.js';
import { CITIES, STARTING, DRUGS, CITY_SELL_PRICES } from '../config/game.js';
import type { City, Drug } from '../config/game.js';
import { initializeNewPlayer } from '../game/player-init.js';
import { makePlayerDecision, formatAction } from './player-ai.js';
import type { PlayerStrategy } from './player-ai.js';
import type { Player, PlayerInventory, DrugConnection, Spot } from '../db/models.js';
import { getRingFromValue } from '../engine/ring.js';
import type { Engine } from '../engine-shim/index.js';
import * as fs from 'fs';
import * as path from 'path';

// ── Constants ────────────────────────────────────────────

const TICKS_PER_DAY = 2880;   // 86400s / 30s per tick

// ── Configuration ─────────────────────────────────────────

export interface SimConfig {
  playerCount: number;        // How many synthetic players (default: 3)
  ticksToRun: number;         // Total slow ticks to simulate (default: 100)
  speedMultiplier: number;    // 1000 = ticks fire every 30ms instead of 30s
  logLevel: 'quiet' | 'events' | 'verbose' | 'full';
  enableLLM: boolean;         // false = rule-based only for speed testing
  cities: string[];           // Restrict to subset of cities for faster runs
  outputDir: string;          // Where to write CSV/JSON reports (default: ./sim-output)
}

// ── Tracking Structures ──────────────────────────────────

const STRATEGIES: PlayerStrategy[] = ['aggressive', 'cautious', 'traveler'];

interface PlayerTracker {
  id: string;
  name: string;
  startCity: string;
  drugFocus: string;
  strategy: PlayerStrategy;
  actionCounts: Record<string, number>;
  lastStatus: string;
  totalBuys: number;
  totalSells: number;
  totalRevenue: number;
  totalSpent: number;
  peakHeat: number;
  peakCash: number;
  peakReputation: number;
  timesArrested: number;
  timesBailed: number;
  timesConvicted: number;
  citiesVisited: Set<string>;
  diedOnTick: number | null;
  travelCount: number;
  shipmentsOrdered: number;
  hitsOrdered: number;
}

// ── Daily Player Snapshot (comprehensive) ────────────────

interface DayPlayerSnapshot {
  name: string;
  city: string | null;
  status: string;
  // Heat
  globalHeat: number;
  peakHeat: number;
  cityHeats: Record<string, number>;
  // Economy
  cashDirty: number;
  cashClean: number;
  inventoryValue: number;
  inventoryQty: number;
  totalAssetValue: number;
  visibleAssetValue: number;
  assetCount: number;
  ring: string;
  // Reputation & Social
  streetReputation: number;
  socialReputation: number;
  factionStandings: Record<string, number>;
  // Crew & Organization
  crewCount: number;
  crewTotalLoyalty: number;
  activeDelegations: number;
  venueCount: number;
  // Connections
  activeConnections: number;
  maxConnectionTier: number;
  buyerConnections: number;
  // Skills
  skills: Record<string, number>;
  // Status effects
  addiction: number;
  mode: string;
  hunger: number;
  lifestyleTier: string;
  // Justice
  activeCaseStage: string | null;
  activeCaseStrength: number | null;
  probationEnds: string | null;
  totalConvictions: number;
  // Production
  activeProductionJobs: number;
  // Shipping
  activeShipments: number;
  // Intel
  activeIntelCount: number;
  // Activity
  actionCount: number;
  totalTransactions: number;
  totalVolume: number;
  spotsDiscovered: number;
}

// ── Daily World Snapshot ─────────────────────────────────

interface DayWorldSnapshot {
  totalEvents: number;
  totalAgentActions: number;
  // Law enforcement
  activeCopCases: number;
  avgCaseStrength: number;
  highestCaseStrength: number;
  pendingTrials: number;
  // Population
  deaths: number;
  arrests: number;
  playerStatusCounts: Record<string, number>;
  aiDealerCount: number;
  // Economy
  marketStates: Array<{ city: string; drug: string; saturation: number; priceModifier: number }>;
  totalActiveVenues: number;
  // Events breakdown (since last snapshot)
  eventCounts: Record<string, number>;
}

interface DaySnapshot {
  day: number;
  tick: number;
  players: DayPlayerSnapshot[];
  worldState: DayWorldSnapshot;
}

// ── Final Report ─────────────────────────────────────────

export interface SimReport {
  ticksCompleted: number;
  gameDays: number;
  players: SimPlayerReport[];
  dailySnapshots: DaySnapshot[];
  totalEvents: number;
  totalAgentActions: number;
  deaths: number;
  arrests: number;
  durationMs: number;
  interrupted: boolean;
  worldFinal: WorldFinalSnapshot;
}

interface SimPlayerReport {
  id: string;
  name: string;
  startCity: string;
  drugFocus: string;
  strategy: PlayerStrategy;
  finalCity: string | null;
  finalStatus: string;
  finalHeat: number;
  finalCashDirty: number;
  finalCashClean: number;
  peakHeat: number;
  peakCash: number;
  peakReputation: number;
  totalBuys: number;
  totalSells: number;
  totalRevenue: number;
  totalSpent: number;
  timesArrested: number;
  timesConvicted: number;
  citiesVisited: string[];
  actionCounts: Record<string, number>;
  diedOnDay: number | null;
  // Full final state
  finalStreetRep: number;
  finalSocialRep: number;
  finalAddiction: number;
  finalMode: string;
  finalLifestyle: string;
  finalRing: string;
  finalTotalAssetValue: number;
  finalVisibleAssetValue: number;
  finalAssetCount: number;
  finalCrewCount: number;
  finalVenueCount: number;
  finalConnectionCount: number;
  finalMaxTier: number;
  finalSkills: Record<string, number>;
  finalCityHeats: Record<string, number>;
  finalFactionStandings: Record<string, number>;
  lifetimeStats: { totalRevenue: number; totalTransactions: number; connectionCount: number; citiesActive: number };
  travelCount: number;
  shipmentsOrdered: number;
  hitsOrdered: number;
}

interface WorldFinalSnapshot {
  leaderboard: Array<{ name: string | null; city: string | null; visibleValue: number; cashClean: number }>;
  marketStates: Array<{ city: string; drug: string; saturation: number; priceModifier: number; demand: number; supply: number }>;
  activeCopCases: { count: number; avgStrength: number; highestStrength: number };
  playerStatusCounts: Record<string, number>;
  aiDealerCount: number;
  totalActiveVenues: number;
  pendingTrials: number;
}

const SIM_PLAYER_NAMES = [
  'Jay', 'Rico', 'Slim', 'Dre', 'Ghost', 'Ace', 'King', 'Duke',
  'Blaze', 'Shadow', 'Viper', 'Snake', 'Ice', 'Flash', 'Nova', 'Raven',
];

const SIM_DRUG_FOCUS = ['cocaine', 'ecstasy', 'marijuana', 'ghb', 'ketamine', 'benzos', 'steroids', 'rohypnol'] as const;

// ── Main Simulation Loop ──────────────────────────────────

export async function runSimulation(config: SimConfig): Promise<SimReport> {
  const startTime = Date.now();
  const log = makeLogger(config.logLevel);
  const gameDays = Math.ceil(config.ticksToRun / TICKS_PER_DAY);

  log('quiet', '═══════════════════════════════════════════════════════');
  log('quiet', ' RAVE LIFE — Simulation Harness (Full Spectrum)');
  log('quiet', `  Players: ${config.playerCount}`);
  log('quiet', `  Ticks: ${config.ticksToRun} (${gameDays} game days)`);
  log('quiet', `  Speed: ${config.speedMultiplier}x`);
  log('quiet', `  LLM: ${config.enableLLM ? 'ON' : 'OFF (rule-based)'}`);
  log('quiet', `  Output: ${config.outputDir}`);
  log('quiet', '═══════════════════════════════════════════════════════');

  fs.mkdirSync(config.outputDir, { recursive: true });

  const { engine, plugin } = await bootstrap();

  if (!config.enableLLM) {
    const { setEngine: setMsgEng } = await import('../handlers/message-responder.js');
    const { setEngine: setSchedEng } = await import('../handlers/agent-scheduler.js');
    const { setEngine: setMemEng } = await import('../handlers/memory-bridge.js');
    setMsgEng(null as any);
    setSchedEng(null as any);
    setMemEng(null as any);
    log('verbose', 'LLM disabled — using rule-based fallback for all agents');
  }

  // Register synthetic players
  const trackers: PlayerTracker[] = [];
  const playerIds: string[] = [];
  const activeCities = config.cities.length > 0 ? config.cities : [...CITIES];

  for (let i = 0; i < config.playerCount; i++) {
    const name = SIM_PLAYER_NAMES[i % SIM_PLAYER_NAMES.length];
    const city = activeCities[i % activeCities.length];
    const drugFocus = SIM_DRUG_FOCUS[i % SIM_DRUG_FOCUS.length];
    const strategy = STRATEGIES[i % STRATEGIES.length];

    try {
      const playerId = await Q.createPlayer({
        username: `sim_${name.toLowerCase()}_${Date.now()}_${i}`,
        street_name: name,
        city,
        drug_focus: drugFocus,
        cash_dirty: STARTING.cash,
        lifestyle_tier: 'crash_pad',
      });

      await initializeNewPlayer(playerId, city, drugFocus);
      playerIds.push(playerId);
      trackers.push({
        id: playerId,
        name,
        startCity: city,
        drugFocus,
        strategy,
        actionCounts: {},
        lastStatus: 'active',
        totalBuys: 0,
        totalSells: 0,
        totalRevenue: 0,
        totalSpent: 0,
        peakHeat: 0,
        peakCash: STARTING.cash,
        peakReputation: 0,
        timesArrested: 0,
        timesBailed: 0,
        timesConvicted: 0,
        citiesVisited: new Set([city]),
        diedOnTick: null,
        travelCount: 0,
        shipmentsOrdered: 0,
        hitsOrdered: 0,
      });
      log('quiet', `  Registered player "${name}" in ${city} (${drugFocus}, ${strategy})`);
    } catch (err: any) {
      log('error', `  Failed to register player "${name}": ${err.message}`);
    }
  }

  if (playerIds.length === 0) {
    throw new Error('No players could be registered. Check database connection.');
  }

  log('quiet', '');
  log('quiet', 'Starting simulation...');
  log('quiet', '');

  // Global tracking
  let totalEvents = 0;
  let totalAgentActions = 0;
  let deaths = 0;
  let arrests = 0;
  let interrupted = false;
  let lastSnapshotDate = new Date(Date.now() - 86400000); // 1 day ago for first snapshot
  const dailySnapshots: DaySnapshot[] = [];

  const onInterrupt = () => {
    interrupted = true;
    log('event', '\n  Ctrl+C received — finishing current tick and generating report...');
  };
  process.on('SIGINT', onInterrupt);

  const tickDelay = Math.max(1, Math.floor(30000 / config.speedMultiplier));

  for (let tick = 1; tick <= config.ticksToRun; tick++) {
    if (interrupted) break;

    const tickStart = Date.now();
    const currentDay = Math.ceil(tick / TICKS_PER_DAY);

    // 1. Run the game tick
    try {
      await onSlowTick(Date.now());
    } catch (err: any) {
      log('full', `  Tick ${tick} error: ${err.message}`);
    }

    // 2. Count events
    try {
      const events = await Q.pollEvents(0);
      totalEvents += events.length;
    } catch { /* ignore */ }

    // 3. Synthetic players make decisions
    for (let pi = 0; pi < playerIds.length; pi++) {
      const playerId = playerIds[pi];
      const tracker = trackers[pi];

      if (tracker.diedOnTick !== null) continue;

      try {
        const player = await Q.getPlayer(playerId);
        if (!player || !player.is_alive) {
          if (player && !player.is_alive && tracker.diedOnTick === null) {
            tracker.diedOnTick = tick;
            deaths++;
            log('quiet', `[D:${currentDay} T:${tick}] DEATH: "${tracker.name}" died! (cause:${player.death_cause ?? 'unknown'} heat:${player.heat})`);
          }
          continue;
        }

        // Track peaks
        if (player.heat > tracker.peakHeat) tracker.peakHeat = player.heat;
        const totalCash = player.cash_dirty + player.cash_clean;
        if (totalCash > tracker.peakCash) tracker.peakCash = totalCash;
        if (player.street_reputation > tracker.peakReputation) tracker.peakReputation = player.street_reputation;

        // Check for arrest
        if ((player.status === 'in_jail' || player.status === 'in_prison') && tracker.lastStatus === 'active') {
          tracker.timesArrested++;
          arrests++;
          log('quiet', `[D:${currentDay} T:${tick}] ARREST: "${tracker.name}" arrested! (heat:${player.heat} city:${player.city})`);
        }
        // Check for conviction
        if (player.status === 'in_prison' && tracker.lastStatus === 'in_jail') {
          tracker.timesConvicted++;
          log('quiet', `[D:${currentDay} T:${tick}] CONVICTED: "${tracker.name}" sent to prison!`);
        }
        // Check for probation
        if (player.status === 'probation' as any && tracker.lastStatus !== 'probation') {
          log('event', `[D:${currentDay} T:${tick}] PROBATION: "${tracker.name}" on probation until ${player.probation_ends}`);
        }
        tracker.lastStatus = player.status;

        if (player.city) tracker.citiesVisited.add(player.city);

        // Fetch city heats for smart travel decision
        let cityHeatMap: Record<string, number> = {};
        try {
          const heats = await Q.getAllCityHeats(playerId);
          for (const h of heats) cityHeatMap[h.city] = h.heat;
        } catch { /* ignore */ }

        const inventory = await Q.getInventory(playerId);
        const connections = await Q.getConnections(playerId);
        const spots = player.city
          ? await Q.getDiscoveredSpots(playerId, player.city)
          : [];

        const action = makePlayerDecision({
          player,
          inventory,
          connections,
          spots,
          tickNumber: tick,
          strategy: tracker.strategy,
          cityHeats: cityHeatMap,
        });

        const revenue = await executePlayerAction(playerId, action, player.city);
        tracker.actionCounts[action.type] = (tracker.actionCounts[action.type] ?? 0) + 1;

        if (action.type === 'buy') {
          tracker.totalBuys++;
          tracker.totalSpent += action.details.quantity * (action.details.price ?? 0);
        } else if (action.type === 'sell') {
          tracker.totalSells++;
          tracker.totalRevenue += revenue;
        } else if (action.type === 'bail') {
          tracker.timesBailed++;
        } else if (action.type === 'travel') {
          tracker.travelCount++;
        }

        if (action.type !== 'idle') {
          const heatStr = cityHeatMap[player.city!] !== undefined
            ? `cityHeat:${cityHeatMap[player.city!]?.toFixed(1)} global:${player.heat.toFixed(1)}`
            : `heat:${player.heat.toFixed(1)}`;
          log('verbose', `[D:${currentDay} T:${tick}] "${tracker.name}" — ${player.city} ${heatStr} cash:$${player.cash_dirty} rep:${player.street_reputation.toFixed(0)} | ${formatAction(action)}`);
        }
      } catch (err: any) {
        log('full', `  Player action error (${tracker.name}): ${err.message}`);
      }
    }

    // 4. Progress display
    const progressInterval = config.ticksToRun > 50000 ? TICKS_PER_DAY :
                             config.ticksToRun > 5000 ? 100 :
                             10;

    if (tick % progressInterval === 0) {
      const elapsed = Date.now() - startTime;
      const ticksPerSec = tick / (elapsed / 1000);
      const remaining = (config.ticksToRun - tick) / ticksPerSec;
      const etaStr = remaining > 3600 ? `${(remaining / 3600).toFixed(1)}h`
                   : remaining > 60 ? `${(remaining / 60).toFixed(1)}m`
                   : `${remaining.toFixed(0)}s`;

      log('quiet', `--- Day ${currentDay} | Tick ${tick}/${config.ticksToRun} (${(tick / config.ticksToRun * 100).toFixed(1)}%) | ${ticksPerSec.toFixed(0)} ticks/s | ETA: ${etaStr} ---`);

      for (let pi = 0; pi < playerIds.length; pi++) {
        const p = await Q.getPlayer(playerIds[pi]);
        const t = trackers[pi];
        if (p) {
          const inv = await Q.getInventory(playerIds[pi]);
          const invQty = inv.reduce((s, i) => s + i.quantity, 0);
          const crew = await Q.getCrew(playerIds[pi]);
          let cityHeatStr = '';
          try {
            const heats = await Q.getAllCityHeats(playerIds[pi]);
            const hotCities = heats.filter(h => h.heat > 0);
            if (hotCities.length > 0) {
              cityHeatStr = ` heat[${hotCities.map(h => `${h.city}:${h.heat.toFixed(0)}`).join(',')}]`;
            }
          } catch { /* ignore */ }
          log('event', `  ${t.name} [${t.strategy}]: ${p.city} | heat:${p.heat.toFixed(1)}${cityHeatStr} addict:${p.addiction_level} rep:${p.street_reputation.toFixed(0)} mode:${(p as any).player_mode ?? 'business'} | $${p.cash_dirty} dirty $${p.cash_clean} clean | stash:${invQty} crew:${crew.length} | status:${p.status} | buys:${t.totalBuys} sells:${t.totalSells} arrests:${t.timesArrested} travel:${t.travelCount}`);
        }
      }

      // World summary
      try {
        const copData = await Q.getActiveCopCases();
        const pendingTrials = await Q.getPendingTrialCount();
        const statusCounts = await Q.getPlayerStatusCounts();
        log('event', `  World: events:${totalEvents} | cops[cases:${copData.count} avg:${copData.avgStrength.toFixed(1)} max:${copData.highestStrength.toFixed(1)}] | trials:${pendingTrials} | deaths:${deaths} arrests:${arrests} | statuses:${JSON.stringify(statusCounts)}`);
      } catch {
        log('event', `  World: events:${totalEvents} | deaths:${deaths} | arrests:${arrests}`);
      }
    }

    // 5. Daily snapshot
    if (tick % TICKS_PER_DAY === 0) {
      const snapshot = await takeDailySnapshot(currentDay, tick, playerIds, trackers, totalEvents, totalAgentActions, deaths, arrests, lastSnapshotDate);
      dailySnapshots.push(snapshot);
      lastSnapshotDate = new Date(Date.now());

      log('quiet', '');
      log('quiet', `═══ END OF DAY ${currentDay} ═══════════════════════════════════`);
      for (const ps of snapshot.players) {
        const heatParts = Object.entries(ps.cityHeats).filter(([, v]) => v > 0).map(([k, v]) => `${k}:${v.toFixed(0)}`).join(',');
        log('quiet', `  ${ps.name}: ${ps.city} | status:${ps.status} | heat:${ps.globalHeat.toFixed(1)} [${heatParts || 'clean'}] | ring:${ps.ring}`);
        log('quiet', `    $${ps.cashDirty} dirty $${ps.cashClean} clean | assets:$${ps.totalAssetValue} (visible:$${ps.visibleAssetValue}) | inv:${ps.inventoryQty} ($${ps.inventoryValue})`);
        log('quiet', `    rep:${ps.streetReputation.toFixed(0)} social:${ps.socialReputation.toFixed(0)} | addict:${ps.addiction.toFixed(0)} mode:${ps.mode} | crew:${ps.crewCount} venues:${ps.venueCount}`);
        log('quiet', `    conns:${ps.activeConnections} (max tier:${ps.maxConnectionTier}) | production:${ps.activeProductionJobs} shipping:${ps.activeShipments} | intel:${ps.activeIntelCount}`);
        if (ps.activeCaseStage) log('quiet', `    LEGAL: ${ps.activeCaseStage} (strength:${ps.activeCaseStrength?.toFixed(1)})`);
        if (ps.probationEnds) log('quiet', `    PROBATION until ${ps.probationEnds}`);
        const factions = Object.entries(ps.factionStandings).filter(([, v]) => v > 0);
        if (factions.length > 0) log('quiet', `    factions: ${factions.map(([k, v]) => `${k}:${v.toFixed(0)}`).join(', ')}`);
        const sk = Object.entries(ps.skills).filter(([, v]) => v > 0);
        if (sk.length > 0) log('quiet', `    skills: ${sk.map(([k, v]) => `${k}:${v}`).join(', ')}`);
      }
      const ws = snapshot.worldState;
      log('quiet', `  World: events:${ws.totalEvents} | cops[${ws.activeCopCases} cases, avg:${ws.avgCaseStrength.toFixed(1)}, max:${ws.highestCaseStrength.toFixed(1)}] | trials:${ws.pendingTrials} | venues:${ws.totalActiveVenues} | AI dealers:${ws.aiDealerCount}`);
      log('quiet', `  Deaths: ${deaths} | Arrests: ${arrests} | Statuses: ${JSON.stringify(ws.playerStatusCounts)}`);
      log('quiet', '═══════════════════════════════════════════════════════');
      log('quiet', '');
    }

    // 6. Speed control
    const tickDuration = Date.now() - tickStart;
    const rem = tickDelay - tickDuration;
    if (rem > 0) {
      await sleep(rem);
    }
  }

  process.removeListener('SIGINT', onInterrupt);

  // ── Generate Final Report ───────────────────────────────

  const playerReports: SimPlayerReport[] = [];
  for (let pi = 0; pi < playerIds.length; pi++) {
    const p = await Q.getPlayer(playerIds[pi]);
    const t = trackers[pi];
    if (!p) continue;

    // Fetch comprehensive final state
    const [assets, visibleVal, totalVal, crew, venues, skills, conns, cityHeats, factionStandings, lifetimeStats] = await Promise.all([
      Q.getPlayerAssets(playerIds[pi]),
      safe(() => Q.getVisibleAssetValue(playerIds[pi]), 0),
      safe(() => Q.getTotalAssetValue(playerIds[pi]), 0),
      Q.getCrew(playerIds[pi]),
      safe(() => Q.getPlayerVenues(playerIds[pi]), []),
      Q.getPlayerSkills(playerIds[pi]),
      Q.getConnections(playerIds[pi]),
      safe(() => Q.getAllCityHeats(playerIds[pi]), []),
      Q.getAllFactionStandings(playerIds[pi]),
      Q.getPlayerLifetimeStats(playerIds[pi]),
    ]);

    const skillMap: Record<string, number> = {};
    for (const s of skills) skillMap[s.skill_name] = s.level;

    const heatMap: Record<string, number> = {};
    for (const h of cityHeats) heatMap[h.city] = h.heat;

    const factionMap: Record<string, number> = {};
    for (const f of factionStandings) factionMap[f.city] = f.standing;

    const maxTier = conns.length > 0 ? Math.max(...conns.map(c => c.tier)) : 0;

    playerReports.push({
      id: p.id,
      name: t.name,
      startCity: t.startCity,
      drugFocus: t.drugFocus,
      strategy: t.strategy,
      finalCity: p.city,
      finalStatus: p.status,
      finalHeat: p.heat,
      finalCashDirty: p.cash_dirty,
      finalCashClean: p.cash_clean,
      peakHeat: t.peakHeat,
      peakCash: t.peakCash,
      peakReputation: t.peakReputation,
      totalBuys: t.totalBuys,
      totalSells: t.totalSells,
      totalRevenue: t.totalRevenue,
      totalSpent: t.totalSpent,
      timesArrested: t.timesArrested,
      timesConvicted: t.timesConvicted,
      citiesVisited: [...t.citiesVisited],
      actionCounts: t.actionCounts,
      diedOnDay: t.diedOnTick ? Math.ceil(t.diedOnTick / TICKS_PER_DAY) : null,
      finalStreetRep: p.street_reputation,
      finalSocialRep: p.street_reputation, // merged into street_reputation
      finalAddiction: p.addiction_level,
      finalMode: (p as any).player_mode ?? 'business',
      finalLifestyle: p.lifestyle_tier,
      finalRing: getRingFromValue(totalVal),
      finalTotalAssetValue: totalVal,
      finalVisibleAssetValue: visibleVal,
      finalAssetCount: assets.filter(a => a.status === 'owned').length,
      finalCrewCount: crew.length,
      finalVenueCount: venues.length,
      finalConnectionCount: conns.filter(c => c.status === 'active').length,
      finalMaxTier: maxTier,
      finalSkills: skillMap,
      finalCityHeats: heatMap,
      finalFactionStandings: factionMap,
      lifetimeStats,
      travelCount: t.travelCount,
      shipmentsOrdered: t.shipmentsOrdered,
      hitsOrdered: t.hitsOrdered,
    });
  }

  // World final snapshot
  const worldFinal = await gatherWorldFinal();

  const ticksCompleted = interrupted ? dailySnapshots.length * TICKS_PER_DAY : config.ticksToRun;
  const report: SimReport = {
    ticksCompleted,
    gameDays: Math.ceil(ticksCompleted / TICKS_PER_DAY),
    players: playerReports,
    dailySnapshots,
    totalEvents,
    totalAgentActions,
    deaths,
    arrests,
    durationMs: Date.now() - startTime,
    interrupted,
    worldFinal,
  };

  writeReports(config.outputDir, report);
  printFinalReport(log, report);

  await engine.stop();
  return report;
}

// ── Player Action Executor ────────────────────────────────

async function executePlayerAction(
  playerId: string,
  action: ReturnType<typeof makePlayerDecision>,
  playerCity: string | null,
): Promise<number> {
  let revenue = 0;

  switch (action.type) {
    case 'buy': {
      const { connection_id, drug_type, quantity, city } = action.details;
      const conn = await Q.getConnection(connection_id);
      if (!conn) return 0;
      const drugConfig = DRUGS[drug_type as keyof typeof DRUGS];
      if (!drugConfig) return 0;
      const tiers = drugConfig.buy_price;
      const price = tiers[conn.tier as keyof typeof tiers] ?? tiers[1 as keyof typeof tiers] ?? 100;
      const totalCost = price * quantity;

      const player = await Q.getPlayer(playerId);
      if (!player || player.cash_dirty < totalCost) return 0;

      await Q.adjustCash(playerId, -totalCost, 0);
      await Q.addInventory({
        player_id: playerId,
        drug_type: drug_type as any,
        quantity,
        unit: 'g',
        buy_price_per_unit: price,
        connection_tier: conn.tier,
      });
      await Q.adjustHeat(playerId, 1 + Math.random() * 2, playerCity ?? undefined);
      action.details.price = price;
      break;
    }

    case 'sell': {
      const { drug_type, quantity, spot_id } = action.details;
      const spot = await Q.getSpot(spot_id);
      if (!spot) return 0;
      const inv = await Q.getInventoryByDrug(playerId, drug_type);
      if (!inv || inv.quantity < quantity) return 0;

      const city = playerCity as City;
      const sellRange = CITY_SELL_PRICES[city]?.[drug_type as Drug];
      let sellPrice: number;
      if (sellRange) {
        sellPrice = sellRange[0] + Math.random() * (sellRange[1] - sellRange[0]);
        sellPrice *= spot.demand_multiplier;
      } else {
        sellPrice = inv.buy_price_per_unit * (1.3 + Math.random() * 0.7);
      }

      revenue = Math.floor(sellPrice * quantity);
      await Q.reduceInventory(inv.id, quantity);
      await Q.adjustCash(playerId, revenue, 0);
      await Q.adjustHeat(playerId, 0.5 + Math.random(), playerCity ?? undefined);
      break;
    }

    case 'travel': {
      const { destination } = action.details;
      const player = await Q.getPlayer(playerId);
      if (!player) return 0;
      await Q.updatePlayer(playerId, { city: destination } as any);
      try {
        const citySpots = await Q.getPublicSpotsInCity(destination, 10);
        const discovered = await Q.getDiscoveredSpots(playerId, destination);
        const discoveredIds = new Set(discovered.map(s => s.id));
        const undiscovered = citySpots.filter(s => !discoveredIds.has(s.id));
        const toDiscover = undiscovered.slice(0, 2 + Math.floor(Math.random() * 2));
        for (const spot of toDiscover) {
          await Q.discoverSpot(playerId, spot.id);
        }
      } catch { /* ignore */ }
      break;
    }

    case 'bail': {
      await Q.adjustCash(playerId, -action.details.amount, 0);
      await Q.updatePlayer(playerId, { status: 'active' } as any);
      break;
    }

    case 'explore': {
      const player = await Q.getPlayer(playerId);
      if (!player?.city) return 0;
      const citySpots = await Q.getPublicSpotsInCity(player.city, 10);
      if (citySpots.length > 0) {
        const randomSpot = citySpots[Math.floor(Math.random() * citySpots.length)];
        const alreadyDiscovered = await Q.hasDiscoveredSpot(playerId, randomSpot.id);
        if (!alreadyDiscovered) {
          await Q.discoverSpot(playerId, randomSpot.id);
        }
      }
      break;
    }

    case 'idle':
    default:
      break;
  }

  return revenue;
}

// ── Daily Snapshot (comprehensive) ────────────────────────

async function takeDailySnapshot(
  day: number,
  tick: number,
  playerIds: string[],
  trackers: PlayerTracker[],
  totalEvents: number,
  totalAgentActions: number,
  deaths: number,
  arrests: number,
  lastSnapshotDate: Date,
): Promise<DaySnapshot> {
  const players: DayPlayerSnapshot[] = [];

  for (let i = 0; i < playerIds.length; i++) {
    const pid = playerIds[i];
    const p = await Q.getPlayer(pid);
    const t = trackers[i];
    if (!p) continue;

    // Parallel fetch all player data
    const [inv, crew, delegations, venues, skills, conns, buyerConns, cityHeats,
           factions, activeCase, prodJobs, shipments, intelCount, spots] = await Promise.all([
      Q.getInventory(pid),
      Q.getCrew(pid),
      safe(() => Q.getDelegations(pid), []),
      safe(() => Q.getPlayerVenues(pid), []),
      Q.getPlayerSkills(pid),
      Q.getConnections(pid),
      safe(() => Q.getBuyerConnections(pid), []),
      safe(() => Q.getAllCityHeats(pid), []),
      Q.getAllFactionStandings(pid),
      safe(() => Q.getActiveCase(pid), null),
      safe(() => Q.getActiveProductionJobs(pid), []),
      safe(() => Q.getActiveShipments(pid), []),
      safe(() => Q.getActiveIntelCount(pid, p.city ?? undefined), 0),
      p.city ? Q.getDiscoveredSpots(pid, p.city) : Promise.resolve([]),
    ]);

    const [totalVal, visibleVal] = await Promise.all([
      safe(() => Q.getTotalAssetValue(pid), 0),
      safe(() => Q.getVisibleAssetValue(pid), 0),
    ]);

    const invValue = inv.reduce((s, item) => s + item.quantity * item.buy_price_per_unit, 0);
    const invQty = inv.reduce((s, item) => s + item.quantity, 0);
    const totalActions = Object.values(t.actionCounts).reduce((s, v) => s + v, 0);
    const maxTier = conns.length > 0 ? Math.max(...conns.map(c => c.tier)) : 0;

    const skillMap: Record<string, number> = {};
    for (const s of skills) skillMap[s.skill_name] = s.level;

    const heatMap: Record<string, number> = {};
    for (const h of cityHeats) heatMap[h.city] = h.heat;

    const factionMap: Record<string, number> = {};
    for (const f of factions) factionMap[f.city] = f.standing;

    const txCount = await safe(() => Q.getPlayerTransactionCount(pid), 0);
    const totalVolume = await safe(() => Q.getPlayerTotalVolume(pid), 0);

    const assets = await Q.getPlayerAssets(pid);
    const assetCount = assets.filter(a => a.status === 'owned').length;

    players.push({
      name: t.name,
      city: p.city,
      status: p.status,
      globalHeat: p.heat,
      peakHeat: t.peakHeat,
      cityHeats: heatMap,
      cashDirty: p.cash_dirty,
      cashClean: p.cash_clean,
      inventoryValue: invValue,
      inventoryQty: invQty,
      totalAssetValue: totalVal,
      visibleAssetValue: visibleVal,
      assetCount,
      ring: getRingFromValue(totalVal),
      streetReputation: p.street_reputation,
      socialReputation: p.street_reputation, // merged into street_reputation
      factionStandings: factionMap,
      crewCount: crew.length,
      crewTotalLoyalty: crew.reduce((s, c) => s + c.loyalty, 0),
      activeDelegations: delegations.length,
      venueCount: venues.length,
      activeConnections: conns.filter(c => c.status === 'active').length,
      maxConnectionTier: maxTier,
      buyerConnections: buyerConns.length,
      skills: skillMap,
      addiction: p.addiction_level,
      mode: (p as any).player_mode ?? 'business',
      hunger: p.hunger,
      lifestyleTier: p.lifestyle_tier,
      activeCaseStage: activeCase?.stage ?? null,
      activeCaseStrength: activeCase?.case_strength ?? null,
      probationEnds: p.probation_ends ? new Date(p.probation_ends).toISOString() : null,
      totalConvictions: p.total_convictions,
      activeProductionJobs: prodJobs.length,
      activeShipments: shipments.length,
      activeIntelCount: intelCount,
      actionCount: totalActions,
      totalTransactions: txCount,
      totalVolume,
      spotsDiscovered: spots.length,
    });
  }

  // World state
  const [copData, pendingTrials, statusCounts, aiDealerCount, allMarkets, allVenues, eventCounts] = await Promise.all([
    safe(() => Q.getActiveCopCases(), { count: 0, avgStrength: 0, highestStrength: 0 }),
    safe(() => Q.getPendingTrialCount(), 0),
    safe(() => Q.getPlayerStatusCounts(), {}),
    safe(() => Q.getAliveAIDealerCount(), 0),
    safe(() => Q.getAllMarketStates(), []),
    safe(() => Q.getAllActiveVenues(), []),
    safe(() => Q.getWorldEventCountsSince(lastSnapshotDate), {}),
  ]);

  const marketStates = allMarkets.map(m => ({
    city: m.city,
    drug: m.drug_type,
    saturation: m.saturation,
    priceModifier: m.price_modifier,
  }));

  return {
    day,
    tick,
    players,
    worldState: {
      totalEvents,
      totalAgentActions,
      activeCopCases: copData.count,
      avgCaseStrength: copData.avgStrength,
      highestCaseStrength: copData.highestStrength,
      pendingTrials,
      deaths,
      arrests,
      playerStatusCounts: statusCounts,
      aiDealerCount,
      marketStates,
      totalActiveVenues: allVenues.length,
      eventCounts,
    },
  };
}

// ── World Final Snapshot ─────────────────────────────────

async function gatherWorldFinal(): Promise<WorldFinalSnapshot> {
  const [leaderboardRaw, allMarkets, copData, statusCounts, aiDealerCount, allVenues, pendingTrials] = await Promise.all([
    safe(() => Q.getLeaderboard(20), []),
    safe(() => Q.getAllMarketStates(), []),
    safe(() => Q.getActiveCopCases(), { count: 0, avgStrength: 0, highestStrength: 0 }),
    safe(() => Q.getPlayerStatusCounts(), {}),
    safe(() => Q.getAliveAIDealerCount(), 0),
    safe(() => Q.getAllActiveVenues(), []),
    safe(() => Q.getPendingTrialCount(), 0),
  ]);

  return {
    leaderboard: leaderboardRaw.map(l => ({
      name: l.street_name,
      city: l.city,
      visibleValue: l.visible_value,
      cashClean: l.cash_clean,
    })),
    marketStates: allMarkets.map(m => ({
      city: m.city,
      drug: m.drug_type,
      saturation: m.saturation,
      priceModifier: m.price_modifier,
      demand: m.daily_demand,
      supply: m.daily_supply,
    })),
    activeCopCases: copData,
    playerStatusCounts: statusCounts,
    aiDealerCount,
    totalActiveVenues: allVenues.length,
    pendingTrials,
  };
}

// ── Report Writing ────────────────────────────────────────

function writeReports(outputDir: string, report: SimReport): void {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  // Full JSON report
  const jsonPath = path.join(outputDir, `sim-${timestamp}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));

  // CSV — daily player snapshots (comprehensive)
  if (report.dailySnapshots.length > 0) {
    const csvPath = path.join(outputDir, `sim-${timestamp}-daily.csv`);
    const headers = [
      'day', 'player', 'city', 'status', 'ring',
      'global_heat', 'peak_heat', 'city_heats',
      'cash_dirty', 'cash_clean', 'inventory_value', 'inventory_qty',
      'total_asset_value', 'visible_asset_value', 'asset_count',
      'street_rep', 'social_rep', 'faction_standings',
      'crew_count', 'crew_loyalty', 'delegations', 'venue_count',
      'connections', 'max_tier', 'buyer_connections',
      'addiction', 'energy', 'fatigue', 'hunger', 'lifestyle',
      'case_stage', 'case_strength', 'probation', 'convictions',
      'production_jobs', 'shipments', 'intel_count',
      'actions', 'transactions', 'total_volume', 'spots_discovered',
      'skills',
      'world_events', 'cop_cases', 'avg_case_strength', 'max_case_strength',
      'pending_trials', 'total_deaths', 'total_arrests', 'ai_dealers', 'venues_world',
    ];
    const rows = [headers.join(',')];

    for (const snap of report.dailySnapshots) {
      for (const ps of snap.players) {
        const cityHeatStr = Object.entries(ps.cityHeats).map(([k, v]) => `${k}:${v.toFixed(1)}`).join(';');
        const factionStr = Object.entries(ps.factionStandings).map(([k, v]) => `${k}:${v.toFixed(1)}`).join(';');
        const skillStr = Object.entries(ps.skills).map(([k, v]) => `${k}:${v}`).join(';');
        rows.push([
          snap.day, esc(ps.name), esc(ps.city ?? 'none'), ps.status, ps.ring,
          ps.globalHeat.toFixed(2), ps.peakHeat.toFixed(2), esc(cityHeatStr),
          ps.cashDirty, ps.cashClean, ps.inventoryValue, ps.inventoryQty,
          ps.totalAssetValue, ps.visibleAssetValue, ps.assetCount,
          ps.streetReputation.toFixed(2), ps.socialReputation.toFixed(2), esc(factionStr),
          ps.crewCount, ps.crewTotalLoyalty.toFixed(0), ps.activeDelegations, ps.venueCount,
          ps.activeConnections, ps.maxConnectionTier, ps.buyerConnections,
          ps.addiction.toFixed(1), ps.mode ?? 'business', ps.hunger.toFixed(1), ps.lifestyleTier,
          ps.activeCaseStage ?? '', ps.activeCaseStrength?.toFixed(1) ?? '', ps.probationEnds ?? '', ps.totalConvictions,
          ps.activeProductionJobs, ps.activeShipments, ps.activeIntelCount,
          ps.actionCount, ps.totalTransactions, ps.totalVolume, ps.spotsDiscovered,
          esc(skillStr),
          snap.worldState.totalEvents, snap.worldState.activeCopCases,
          snap.worldState.avgCaseStrength.toFixed(1), snap.worldState.highestCaseStrength.toFixed(1),
          snap.worldState.pendingTrials, snap.worldState.deaths, snap.worldState.arrests,
          snap.worldState.aiDealerCount, snap.worldState.totalActiveVenues,
        ].join(','));
      }
    }
    fs.writeFileSync(csvPath, rows.join('\n'));
  }

  // Player summary CSV
  const summaryPath = path.join(outputDir, `sim-${timestamp}-players.csv`);
  const pHeaders = [
    'name', 'drug_focus', 'strategy', 'start_city', 'final_city', 'status', 'ring',
    'heat', 'peak_heat', 'cash_dirty', 'cash_clean', 'peak_cash',
    'total_asset_value', 'visible_asset_value', 'asset_count',
    'street_rep', 'social_rep', 'peak_rep', 'addiction', 'energy', 'lifestyle',
    'crew', 'venues', 'connections', 'max_tier',
    'buys', 'sells', 'revenue', 'spent', 'profit',
    'arrests', 'convictions', 'travels', 'shipments', 'hits',
    'cities_visited', 'city_heats', 'faction_standings', 'skills',
    'lifetime_revenue', 'lifetime_transactions', 'lifetime_connections', 'lifetime_cities',
    'died_on_day',
  ];
  const pRows = [pHeaders.join(',')];
  for (const p of report.players) {
    const cityHeatStr = Object.entries(p.finalCityHeats).map(([k, v]) => `${k}:${v.toFixed(1)}`).join(';');
    const factionStr = Object.entries(p.finalFactionStandings).map(([k, v]) => `${k}:${v.toFixed(1)}`).join(';');
    const skillStr = Object.entries(p.finalSkills).map(([k, v]) => `${k}:${v}`).join(';');
    pRows.push([
      esc(p.name), p.drugFocus, p.strategy, p.startCity, p.finalCity ?? 'none', p.finalStatus, p.finalRing,
      p.finalHeat.toFixed(2), p.peakHeat.toFixed(2), p.finalCashDirty, p.finalCashClean, p.peakCash,
      p.finalTotalAssetValue, p.finalVisibleAssetValue, p.finalAssetCount,
      p.finalStreetRep.toFixed(2), p.finalSocialRep.toFixed(2), p.peakReputation.toFixed(2),
      p.finalAddiction.toFixed(1), p.finalMode, p.finalLifestyle,
      p.finalCrewCount, p.finalVenueCount, p.finalConnectionCount, p.finalMaxTier,
      p.totalBuys, p.totalSells, p.totalRevenue, p.totalSpent,
      p.totalRevenue - p.totalSpent,
      p.timesArrested, p.timesConvicted, p.travelCount, p.shipmentsOrdered, p.hitsOrdered,
      esc(p.citiesVisited.join(';')), esc(cityHeatStr), esc(factionStr), esc(skillStr),
      p.lifetimeStats.totalRevenue, p.lifetimeStats.totalTransactions,
      p.lifetimeStats.connectionCount, p.lifetimeStats.citiesActive,
      p.diedOnDay ?? 'alive',
    ].join(','));
  }
  fs.writeFileSync(summaryPath, pRows.join('\n'));

  // Market state CSV
  if (report.worldFinal.marketStates.length > 0) {
    const marketPath = path.join(outputDir, `sim-${timestamp}-markets.csv`);
    const mHeaders = ['city', 'drug', 'saturation', 'price_modifier', 'daily_demand', 'daily_supply'];
    const mRows = [mHeaders.join(',')];
    for (const m of report.worldFinal.marketStates) {
      mRows.push([m.city, m.drug, m.saturation.toFixed(3), m.priceModifier.toFixed(3), m.demand, m.supply].join(','));
    }
    fs.writeFileSync(marketPath, mRows.join('\n'));
  }
}

// ── Final Report ──────────────────────────────────────────

function printFinalReport(log: ReturnType<typeof makeLogger>, report: SimReport): void {
  log('quiet', '');
  log('quiet', '═══════════════════════════════════════════════════════');
  log('quiet', ` SIMULATION ${report.interrupted ? 'INTERRUPTED' : 'COMPLETE'}`);
  log('quiet', `  Game Days: ${report.gameDays}`);
  log('quiet', `  Ticks: ${report.ticksCompleted}`);
  log('quiet', `  Wall-clock: ${formatDuration(report.durationMs)}`);
  log('quiet', `  Deaths: ${report.deaths} | Arrests: ${report.arrests}`);
  log('quiet', `  Total Events: ${report.totalEvents}`);
  log('quiet', `  Cop Cases: ${report.worldFinal.activeCopCases.count} (avg:${report.worldFinal.activeCopCases.avgStrength.toFixed(1)} max:${report.worldFinal.activeCopCases.highestStrength.toFixed(1)})`);
  log('quiet', `  Pending Trials: ${report.worldFinal.pendingTrials}`);
  log('quiet', `  AI Dealers: ${report.worldFinal.aiDealerCount}`);
  log('quiet', `  Active Venues: ${report.worldFinal.totalActiveVenues}`);
  log('quiet', '');

  for (const p of report.players) {
    const profit = p.totalRevenue - p.totalSpent;
    const profitStr = profit >= 0 ? `+$${profit}` : `-$${Math.abs(profit)}`;
    log('quiet', `  ${p.name} (${p.drugFocus}, ${p.strategy}, started ${p.startCity}):`);
    log('quiet', `    Status: ${p.finalStatus} | Ring: ${p.finalRing} | Lifestyle: ${p.finalLifestyle}`);
    log('quiet', `    City: ${p.finalCity} | Heat: ${p.finalHeat.toFixed(1)} (peak:${p.peakHeat.toFixed(1)})`);

    const hotCities = Object.entries(p.finalCityHeats).filter(([, v]) => v > 0);
    if (hotCities.length > 0) {
      log('quiet', `    City Heats: ${hotCities.map(([k, v]) => `${k}:${v.toFixed(0)}`).join(', ')}`);
    }

    log('quiet', `    Cash: $${p.finalCashDirty} dirty $${p.finalCashClean} clean (peak:$${p.peakCash})`);
    log('quiet', `    Assets: $${p.finalTotalAssetValue} total ($${p.finalVisibleAssetValue} visible) — ${p.finalAssetCount} items`);
    log('quiet', `    Rep: street:${p.finalStreetRep.toFixed(0)} social:${p.finalSocialRep.toFixed(0)} (peak:${p.peakReputation.toFixed(0)})`);
    log('quiet', `    Trading: ${p.totalBuys} buys, ${p.totalSells} sells, ${profitStr} profit`);
    log('quiet', `    Lifetime: $${p.lifetimeStats.totalRevenue} revenue, ${p.lifetimeStats.totalTransactions} txns, ${p.lifetimeStats.connectionCount} conns, ${p.lifetimeStats.citiesActive} cities`);
    log('quiet', `    Crew: ${p.finalCrewCount} | Venues: ${p.finalVenueCount} | Conns: ${p.finalConnectionCount} (max tier:${p.finalMaxTier})`);
    log('quiet', `    Law: ${p.timesArrested} arrests, ${p.timesConvicted} convictions | Addiction: ${p.finalAddiction.toFixed(0)}`);
    log('quiet', `    Travel: ${p.travelCount} trips | Shipped: ${p.shipmentsOrdered} | Hits: ${p.hitsOrdered}`);
    log('quiet', `    Cities: ${p.citiesVisited.join(', ')}`);

    const factions = Object.entries(p.finalFactionStandings).filter(([, v]) => v > 0);
    if (factions.length > 0) {
      log('quiet', `    Factions: ${factions.map(([k, v]) => `${k}:${v.toFixed(0)}`).join(', ')}`);
    }

    const sk = Object.entries(p.finalSkills).filter(([, v]) => v > 0);
    if (sk.length > 0) {
      log('quiet', `    Skills: ${sk.map(([k, v]) => `${k}:${v}`).join(', ')}`);
    }

    if (p.diedOnDay) log('quiet', `    DIED on day ${p.diedOnDay}`);

    const actionSummary = Object.entries(p.actionCounts)
      .sort(([, a], [, b]) => (b as number) - (a as number))
      .map(([k, v]) => `${k}:${v}`)
      .join(' ');
    log('quiet', `    Actions: ${actionSummary}`);
    log('quiet', '');
  }

  // Leaderboard
  if (report.worldFinal.leaderboard.length > 0) {
    log('quiet', '  LEADERBOARD:');
    for (let i = 0; i < Math.min(10, report.worldFinal.leaderboard.length); i++) {
      const l = report.worldFinal.leaderboard[i];
      log('quiet', `    #${i + 1} ${l.name ?? 'Unknown'} (${l.city}) — visible:$${l.visibleValue} clean:$${l.cashClean}`);
    }
    log('quiet', '');
  }

  log('quiet', '═══════════════════════════════════════════════════════');
}

// ── Utilities ─────────────────────────────────────────────

type MsgLevel = 'quiet' | 'event' | 'verbose' | 'full' | 'error';

function makeLogger(level: SimConfig['logLevel']) {
  const levels: Record<string, number> = { quiet: 0, error: 0, event: 1, events: 1, verbose: 2, full: 3 };
  const threshold = levels[level] ?? 1;

  return (msgLevel: MsgLevel, msg: string) => {
    if (msgLevel === 'error' || (levels[msgLevel] ?? 1) <= threshold) {
      console.log(msg);
    }
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function formatDuration(ms: number): string {
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3600000) return `${(ms / 60000).toFixed(1)}m`;
  return `${(ms / 3600000).toFixed(1)}h`;
}

/** Safe wrapper — returns default on error */
async function safe<T>(fn: () => Promise<T>, defaultVal: T): Promise<T> {
  try { return await fn(); } catch { return defaultVal; }
}

/** Escape CSV value — wrap in quotes if contains comma/semicolon */
function esc(val: string): string {
  if (val.includes(',') || val.includes(';') || val.includes('"')) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

/**
 * Parse command-line arguments into SimConfig.
 */
export function parseArgs(argv: string[]): SimConfig {
  const config: SimConfig = {
    playerCount: 3,
    ticksToRun: 100,
    speedMultiplier: 100,
    logLevel: 'events',
    enableLLM: false,
    cities: [],
    outputDir: './sim-output',
  };

  for (const arg of argv) {
    if (arg.startsWith('--players=')) config.playerCount = parseInt(arg.split('=')[1], 10);
    else if (arg.startsWith('--ticks=')) config.ticksToRun = parseInt(arg.split('=')[1], 10);
    else if (arg.startsWith('--days=')) config.ticksToRun = parseInt(arg.split('=')[1], 10) * TICKS_PER_DAY;
    else if (arg.startsWith('--speed=')) config.speedMultiplier = parseInt(arg.split('=')[1], 10);
    else if (arg.startsWith('--log=')) config.logLevel = arg.split('=')[1] as SimConfig['logLevel'];
    else if (arg === '--llm') config.enableLLM = true;
    else if (arg.startsWith('--cities=')) config.cities = arg.split('=')[1].split(',');
    else if (arg.startsWith('--output=')) config.outputDir = arg.split('=')[1];
  }

  return config;
}

/**
 * Lifecycle tick — runs every slow tick (30s).
 * Thin orchestrator that delegates to domain-specific handlers.
 */

import { processWarrantExpiry, processArrestTriggers, processTrialPipeline, processProbationExpiry } from './prison-tick.js';
import { processPrisonReleasesWithPayoff, processPrisonGameplay } from './prison-gameplay-tick.js';
import { processCopCaseBuilding, processCopIntelSharing, processIAInvestigations } from './cop-tick.js';
import { processTravelArrivals, processShipmentArrivals } from './travel-tick.js';
import { processAssetHeat, processAssetMaintenance, processVenueRevenue } from './asset-tick.js';
import { processLifestylePayments, processCrewWages, decayCustomsScrutiny, expireTempSoldiers, cleanupPlaceMessages } from './economy-lifecycle.js';
import { processAddictionEffects, checkCrewFlips } from './pitfalls-tick.js';
import { processIntelDiscovery } from './intel-tick.js';
import { processDeathTriggers, processGirlfriendDeathConsequences } from './death-tick.js';
import { processSubordinateTick } from './subordinate-tick.js';
import { spawnReplacements } from './replacement-tick.js';
import { cleanExpiredIntel } from '../engine/intel.js';
import { detectCityEncounters, generatePlayerAwarenessIntel, processAllianceEffects } from '../sim/player-social.js';
import { clearStaleSpotPresence } from '../db/queries.js';
import { processConnectionFormation } from '../engine/connection-formation.js';
import { processProductionTick } from './production-tick.js';
import { processSupplyDisruptions } from './supply-disruption-tick.js';
import { processOrgSkillTransfer, processAgentSkillDecay } from '../engine/skills.js';
import { processPlayerAwareness } from './player-awareness-tick.js';
import { processRentAndExpenses, processOfflineVulnerability, processHotelCharges, processCompanionHousing, processHungerDeath } from './cost-of-living-tick.js';
import { processDailyFood } from './food-tick.js';
import { processDynamicSpots } from './dynamic-spot-tick.js';
import { processEarTick } from './ear-tick.js';
import { processAgentInteractionTick } from './agent-interaction-tick.js';
import { processRobberyTick } from './robbery-tick.js';
import { processVenueHarassment } from './venue-harassment-tick.js';
import { checkSnitchDetection } from '../engine/snitch-detection.js';
import { processCompanionTravelNudges } from './companion-travel-nudge.js';
import { processCityEventsTick } from './city-events-tick.js';
import { processDealerAiTick } from './dealer-ai-tick.js';
import { processPoolScaling } from './pool-scaler-tick.js';
import { processLeaderboardPerksTick } from './leaderboard-perks-tick.js';
import { processGirlfriendMissions } from './girlfriend-mission-tick.js';
import { processGirlfriendRespawnTick } from './girlfriend-respawn-tick.js';
import { processParoleOfficerTick } from './po-tick.js';
import { processLocationTick } from './location-tick.js';
import { processAgentApproachTick } from './agent-approach-tick.js';
import { advanceVisibilityTick } from '../engine/co-location.js';
import { processCrimeNetworkTick } from './crime-network-tick.js';
import * as Q from '../db/queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { getVirtualDate } from '../sim/sim-clock.js';
import { checkTierUpEligibility, executeTierUp } from '../engine/girlfriend-tiers.js';
import { calculatePlayerRing } from '../engine/ring.js';
import { processCrewDrama } from './crew-drama-tick.js';
import { processGirlfriendDangerEvents, processExGirlfriendGrudges } from './girlfriend-danger-tick.js';
import { processSnitchInvestigations } from './snitch-investigation-tick.js';
import { processFinancialInvestigation } from './financial-investigation-tick.js';
import { processInformants } from './informant-tick.js';
import { processWitnessTestimony } from '../engine/witnesses.js';
import { decaySpotReputations } from '../engine/spot-reputation.js';
import { processFederalTaskForces } from './federal-task-force-tick.js';
import { processCartelTributes } from './cartel-tribute-tick.js';
import { processBountyTick } from './bounty-tick.js';
import { processCartelWars } from './cartel-war-tick.js';
import { processDeployedCompanion } from '../sim/companion-ai.js';
import { processWUExpiryTick } from './wu-expiry-tick.js';
import * as fs from 'fs';
import { simLogger } from '../sim/sim-logger.js';

// Debt aging constants
const DEBT_DEFAULT_TICKS = 336; // ~7 game-days (336 × 30s = 168 min, one game-week)
const DEBT_DEFAULT_TRUST_HIT = -15;

/** Age active debts — default old debts and penalize trust */
async function processDebtAging(): Promise<void> {
  const now = Date.now();

  // Find debts older than threshold
  const staleDebts = await rawQuery<any>(
    `SELECT * FROM player_debts WHERE status = 'active' AND created_tick > 0 AND (? - created_tick) > ?`,
    [now, DEBT_DEFAULT_TICKS * 30_000] // convert ticks to ms approximation
  );

  for (const debt of staleDebts) {
    await Q.defaultDebt(debt.id);
    simLogger.tickCounters.debtDefaults++;

    // Trust penalty — creditor loses trust in debtor
    try {
      const rel = await Q.getRelationship(debt.debtor_id, debt.creditor_id);
      const trust = rel?.trust_score ?? 30;
      await Q.upsertRelationship(debt.debtor_id, debt.creditor_id,
        Math.max(-100, trust + DEBT_DEFAULT_TRUST_HIT), getVirtualDate(), rel?.status ?? 'associate');
    } catch {}

    // Send SMS warning from creditor to debtor
    try {
      const creditor = await Q.getPlayer(debt.creditor_id);
      if (creditor) {
        await Q.sendMessage(debt.creditor_id, 'player', debt.debtor_id, 'player',
          `You owe me $${debt.remaining_amount} and you haven't paid. We're done.`);
      }
    } catch {}
  }
}

// Track weekly processing (every ~2880 slow ticks at 30s = 24h; we use 336 = ~2.8h for weekly/7)
let lifecycleCounter = 0;

// Wrap each handler so one failure doesn't kill the rest of the tick
async function safe(fn: () => Promise<any>, label: string, timeoutMs: number = 15000): Promise<void> {
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`TIMEOUT after ${timeoutMs}ms`)), timeoutMs)),
    ]);
  } catch (err: any) {
    try {
      fs.appendFileSync('./sim-output/agent-debug.log', `[safe] ${label} FAILED: ${err.message}\n`);
    } catch {}
    if (!safe._warned.has(label)) {
      console.warn(`[lifecycle] ${label} failed: ${err.message}`);
      safe._warned.add(label);
    }
  }
}
safe._warned = new Set<string>();

/** Check girlfriend tier-up eligibility for all active players. */
async function processGirlfriendGrowth(): Promise<void> {
  const players = await Q.getAlivePlayers();

  for (const player of players) {
    if (!player.is_alive || player.status !== 'active') continue;

    const gfs = await Q.getPlayerGirlfriends(player.id);
    for (const gf of gfs) {
      if (gf.status !== 'active') continue;
      const agent = await Q.getAgent(gf.agent_id);
      if (!agent) continue;

      const currentTier = (agent as any).girlfriend_tier ?? 1;
      if (currentTier >= 4) continue;

      const state = agent.agent_state ? JSON.parse(agent.agent_state) : {};

      // Determine player ring from total asset value (use canonical ring engine)
      const ringInfo = await calculatePlayerRing(player.id);
      const ring = ringInfo.ring;

      const result = checkTierUpEligibility(
        currentTier,
        state.looks ?? 50,
        state.style ?? 50,
        state.discretion ?? 50,
        gf.loyalty,
        ring,
      );

      if (result.eligible) {
        await executeTierUp(agent.id, currentTier + 1);
        // Notify player via companion
        try {
          if (player.companion_player_id) {
            await Q.sendMessage(player.companion_player_id, 'player', player.id, 'player',
              `${agent.name} is leveling up. She's growing with you — more confident, more connected. She's tier ${currentTier + 1} material now.`);
          }
        } catch {}
      }
    }
  }
}

export async function runLifecycleTick(): Promise<void> {
  lifecycleCounter++;
  const tickStart = Date.now();
  // (lifecycle counter tracking — Phase B may hang, see handlers/index.ts for girlfriend handler)

  // ── Phase A: Prison pipeline (sequential — releases must happen before gameplay) ──
  await safe(processPrisonReleasesWithPayoff, 'prisonReleases');
  await safe(processProbationExpiry, 'probationExpiry');
  await safe(processPrisonGameplay, 'prisonGameplay');

  // ── Phase B: Independent per-player handlers ──
  // Run sequentially — parallel execution causes disk I/O contention with 16MB buffer pool
  await safe(processWarrantExpiry, 'warrantExpiry');
  await safe(processAddictionEffects, 'addictionEffects');
  await safe(checkCrewFlips, 'crewFlips');
  await safe(processAssetHeat, 'assetHeat');
  await safe(processTravelArrivals, 'travelArrivals');
  await safe(processShipmentArrivals, 'shipmentArrivals');
  await safe(processConnectionFormation, 'connectionFormation');
  await safe(processAllianceEffects, 'allianceEffects');
  await safe(processSubordinateTick, 'subordinateChains');
  await safe(processProductionTick, 'productionTick');
  // processHungerDeath removed — starvation death is handled once per day in food-tick.
  // The per-tick 2% check was killing players way faster than intended.
  if (lifecycleCounter % 31 === 0) {
    await safe(processIntelDiscovery, 'intelDiscovery');
  }

  // ── Girlfriend fondness + AI decisions (every 11 ticks) ──
  if (lifecycleCounter % 11 === 0) {
    await safe(() => processGirlfriendMissions(lifecycleCounter), 'girlfriendMissions');
  }

  // ── Phase C: Law enforcement (sequential — cases must build before arrests) ──
  await safe(processCopCaseBuilding, 'copCaseBuilding');
  await Promise.allSettled([
    safe(processCopIntelSharing, 'copIntelSharing'),
    safe(processIAInvestigations, 'iaInvestigations'),
    safe(detectCityEncounters, 'cityEncounters'),
    safe(generatePlayerAwarenessIntel, 'playerAwareness'),
  ]);
  await safe(processArrestTriggers, 'arrestTriggers');
  await safe(processTrialPipeline, 'trialPipeline');

  // ── Phase D: Death checks (after arrests/trials) ──
  await safe(processDeathTriggers, 'deathTriggers');
  // Legacy delegation-tick kept as fallback (subordinate-tick handles crew internally)
  // await safe(processDelegations, 'delegations');
  // Daily food — auto-deduction for all alive players (every 48 ticks ≈ 1 game day)
  if (lifecycleCounter % 48 === 0) {
    await safe(processDailyFood, 'dailyFood');
  }

  // Offline vulnerability check (every 48 ticks ≈ 24 min, checks 6h+ inactive players)
  if (lifecycleCounter % 48 === 0) {
    await safe(processOfflineVulnerability, 'offlineVulnerability');
    await safe(processHotelCharges, 'hotelCharges');
    await safe(processCompanionHousing, 'companionHousing');
  }

  // Weekly processes (every ~336 ticks ≈ 2.8 hours, simulating 1/7 of a week)
  if (lifecycleCounter % 336 === 0) {
    await safe(processVenueRevenue, 'venueRevenue');
    // processLifestylePayments removed — replaced by processRentAndExpenses (was double-charging rent)
    await safe(processCrewWages, 'crewWages');
    await safe(processAssetMaintenance, 'assetMaintenance');
    await safe(decayCustomsScrutiny, 'customsScrutiny');
    await safe(processRentAndExpenses, 'rentAndExpenses');
    await safe(processWUExpiryTick, 'wuExpiry');
  }

  // Replacement check (every 20 ticks ≈ 10 min — frequent to avoid economy gaps)
  if (lifecycleCounter % 20 === 0) {
    await spawnReplacements();
    // Phase 4: Crew drama + girlfriend danger events
    await safe(processCrewDrama, 'crewDrama');
    await safe(processGirlfriendDangerEvents, 'girlfriendDanger');
    await safe(processExGirlfriendGrudges, 'exGirlfriendGrudges');
    await safe(processSnitchInvestigations, 'snitchInvestigation');
  }

  // Supply disruption check (every 127 ticks — prime to avoid overlap)
  if (lifecycleCounter % 127 === 0) {
    await safe(processSupplyDisruptions, 'supplyDisruptions');
  }

  // Financial investigation — IRS heat tracking (every 131 ticks — prime, offset from 127)
  if (lifecycleCounter % 131 === 0) {
    await safe(processFinancialInvestigation, 'financialInvestigation');
  }

  // Informant intel generation + discovery risk (every 59 ticks — prime, offset from 61 group)
  if (lifecycleCounter % 59 === 0) {
    await safe(processInformants, 'informantTick');
  }

  // Witness auto-testimony — unaddressed witnesses talk to cops (every 31 ticks — prime to avoid overlap)
  if (lifecycleCounter % 31 === 0) {
    await safe(processWitnessTestimony, 'witnessTestimony');
  }

  // Spot reputation decay — drift toward 50 over time (every 137 ticks — prime, offset from 127)
  if (lifecycleCounter % 137 === 0) {
    await safe(decaySpotReputations, 'spotReputationDecay');
  }

  // Federal task force — endgame case building (every 139 ticks — prime, offset)
  if (lifecycleCounter % 139 === 0) {
    await safe(processFederalTaskForces, 'federalTaskForce');
  }

  // Cartel tribute — debt tracking and enforcer events (every 149 ticks — prime, offset)
  if (lifecycleCounter % 149 === 0) {
    await safe(processCartelTributes, 'cartelTribute');
  }

  // Bounty system — leaderboard bounties, hitman acceptance (every 53 ticks — prime, offset from 61 group)
  if (lifecycleCounter % 53 === 0) {
    await safe(processBountyTick, 'bountyTick');
  }

  // Cartel wars — supplier conflicts, supply disruption (every 360 ticks ≈ 3 hours)
  if (lifecycleCounter % 360 === 0) {
    await safe(processCartelWars, 'cartelWar');
  }

  // Org-wide skill transfer (every 31 ticks — prime to avoid overlap)
  if (lifecycleCounter % 31 === 0) {
    await safe(processOrgSkillTransfer, 'orgSkillTransfer');
  }

  // Agent skill decay + tenure tracking (every 100 ticks ≈ 50 min)
  if (lifecycleCounter % 100 === 0) {
    await safe(processAgentSkillDecay, 'agentSkillDecay');
  }

  // Spot presence cleanup (every 7 ticks — prime to avoid overlap)
  if (lifecycleCounter % 7 === 0) {
    await clearStaleSpotPresence();
    await safe(processDynamicSpots, 'dynamicSpots');
    await safe(processLocationTick, 'locationTick');
  }

  // Intel cleanup (every 31 ticks — prime to avoid overlap)
  if (lifecycleCounter % 31 === 0) {
    await cleanExpiredIntel();
  }

  // Player awareness — surface hidden game state (every 11 ticks — prime to avoid overlap)
  if (lifecycleCounter % 11 === 0) {
    await safe(processPlayerAwareness, 'playerAwareness');
  }


  // The Ear — connection-aware intel generation (every 7 ticks — prime to avoid overlap)
  if (lifecycleCounter % 7 === 0) {
    await safe(processEarTick, 'earTick');
  }

  // Agent-to-agent interactions feeding The Ear (every 11 ticks — prime to avoid overlap)
  if (lifecycleCounter % 11 === 0) {
    await safe(async () => { await processAgentInteractionTick(); }, 'agentInteractions');
  }

  // Agent cold approaches — NPCs approach players at their location (every 11 ticks — prime to avoid overlap)
  if (lifecycleCounter % 11 === 0) {
    await safe(processAgentApproachTick, 'agentApproach');
  }

  // Advance visibility tick counter (every tick — for cache management)
  advanceVisibilityTick();

  // Street robbery / ambush events (every 11 ticks — prime to avoid overlap)
  if (lifecycleCounter % 11 === 0) {
    await safe(processRobberyTick, 'robberyTick');
  }

  // Snitch detection (every 11 ticks — prime to avoid overlap)
  if (lifecycleCounter % 11 === 0) {
    await safe(checkSnitchDetection, 'snitchDetection');
  }

  // Temp soldiers expiry — kingpin_daughter ability (every 11 ticks — prime to avoid overlap)
  if (lifecycleCounter % 11 === 0) {
    await safe(expireTempSoldiers, 'expireTempSoldiers');
  }

  // Cleanup expired place messages (every 10 ticks)
  if (lifecycleCounter % 10 === 0) {
    await safe(cleanupPlaceMessages, 'cleanupPlaceMessages');
  }

  // Venue harassment — competing dealers attack player venues (every 31 ticks — prime to avoid overlap)
  if (lifecycleCounter % 31 === 0) {
    await safe(processVenueHarassment, 'venueHarassment');
  }

  // Companion deployment missions (every 11 ticks — prime to avoid overlap)
  if (lifecycleCounter % 11 === 0) {
    await safe(async () => {
      const deployed = await Q.getPlayersWithDeployedCompanions();
      for (const p of deployed) {
        if (p.companion_player_id && p.companion_mission && p.companion_deployed_city) {
          await processDeployedCompanion(p.companion_player_id, p.id, p.companion_mission, p.companion_deployed_city);
        }
      }
    }, 'companionDeployment');
  }

  // Companion travel nudges — context-aware SMS about vehicles, travel, housing (every 31 ticks — prime to avoid overlap)
  if (lifecycleCounter % 31 === 0) {
    await safe(processCompanionTravelNudges, 'companionTravelNudges');
  }

  // Debt aging (every 96 ticks ≈ 48 game-hours)
  if (lifecycleCounter % 96 === 0) {
    await safe(processDebtAging, 'debtAging');
  }

  // City events — dynamic world events that change prices/heat/demand (every 61 ticks — prime to avoid overlap)
  if (lifecycleCounter % 61 === 0) {
    await safe(processCityEventsTick, 'cityEvents');
  }

  // Dealer AI — strategic decisions, antagonism, inter-dealer dynamics (every 13 ticks ≈ 6.5 min)
  // Reduced from 30 to 13 (prime) — rivals must react faster to player dominance
  if (lifecycleCounter % 13 === 0) {
    await safe(processDealerAiTick, 'dealerAiTick');
  }

  // Pool scaling — dynamic workforce sizing based on player count (every 61 ticks — prime to avoid overlap)
  if (lifecycleCounter % 61 === 0) {
    await safe(processPoolScaling, 'poolScaling');
  }

  // Girlfriend missions + AI decisions (every 11 ticks — prime to avoid overlap)
  if (lifecycleCounter % 11 === 0) {
    await safe(() => processGirlfriendMissions(lifecycleCounter), 'girlfriendMissions');
  }

  // Girlfriend growth — tier-up eligibility check (every 61 ticks — prime to avoid overlap)
  if (lifecycleCounter % 61 === 0) {
    await safe(processGirlfriendGrowth, 'girlfriendGrowth');
  }

  // Girlfriend respawn queue — scan populations + process pending spawns (every 67 ticks — prime, offset from 61)
  if (lifecycleCounter % 67 === 0) {
    await safe(processGirlfriendRespawnTick, 'girlfriendRespawn');
  }

  // Girlfriend death consequences — family retaliation cascade (every 31 ticks — prime to avoid overlap)
  if (lifecycleCounter % 31 === 0) {
    await safe(processGirlfriendDeathConsequences, 'girlfriendDeathConsequences');
  }

  // Leaderboard perks — top player benefits + pressure (every 29 ticks — prime, offset from 31 group)
  if (lifecycleCounter % 29 === 0) {
    await safe(processLeaderboardPerksTick, 'leaderboardPerks');
  }

  // Parole officer check-ins — PO monitors supervised players (every 37 ticks — prime, offset from 31 group)
  if (lifecycleCounter % 37 === 0) {
    await safe(processParoleOfficerTick, 'paroleOfficerTick');
  }

  // Crime network tick — org behavior, Ear scan, rivalry, approaches, tribute (every 17 ticks — prime to avoid overlap)
  if (lifecycleCounter % 17 === 0) {
    await safe(processCrimeNetworkTick, 'crimeNetworkTick');
  }

  const tickMs = Date.now() - tickStart;
  if (lifecycleCounter % 10 === 0) {
    console.log(`[lifecycle] tick #${lifecycleCounter} completed in ${tickMs}ms`);
  }
}

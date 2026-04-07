/**
 * Sim Logger — Comprehensive data capture for every game system.
 * Writes to sim-output/ with structured JSONL files.
 *
 * Log categories (25 total):
 *   tick-summary:      Per-tick overview of all systems + all counters
 *   player-states:     Full player state snapshots (every field)
 *   economy:           Market prices, supply/demand, territory, city events
 *   agents:            Agent decisions, interactions, outcomes
 *   ear-intel:         Intel generated, propagated, received
 *   law:               Cases, arrests, trials, releases, bribes, federal
 *   subordinates:      Orders, compliance, grievances
 *   robberies:         Street crime events
 *   combat:            Hits ordered/executed, bounties
 *   connections:       New connections, tier-ups, trust changes
 *   world-snapshot:    Full world state (expanded with all new tables)
 *   crime-network:     Org attention, disposition, approaches, tribute, rivalry
 *   endgame:           Federal task forces, cartel tributes, bounties, cartel wars
 *   financial:         IRS investigation, financial heat, dirty cash tracking
 *   production:        Drug manufacturing jobs, purity, yields, skill checks
 *   travel:            Departures, arrivals, intercepts, costs, smuggling
 *   crew-drama:        Crew events, girlfriend events, danger triggers
 *   informants:        Informant intel, discovery, recruitment
 *   witnesses:         Witness creation, bribery, intimidation, testimony
 *   conflicts:         Player-vs-player conflicts, sympathy, retaliation
 *   addiction:         Drug use, addiction changes, rehab, mode switches
 *   property:          Rent, evictions, hotel stays, stash operations
 *   venues:            Revenue, harassment, laundry, org control
 *   skills:            Skill transfers, decay, learning boosts
 *   companions:        Deployment, missions, travel nudges, authority changes
 */

import * as fs from 'fs';
import * as path from 'path';
import { getVirtualDate, formatVirtualTime } from './sim-clock.js';

const OUTPUT_DIR = './sim-output';

const LOG_CATEGORIES = [
  'tick-summary',
  'player-states',
  'economy',
  'agents',
  'ear-intel',
  'law',
  'subordinates',
  'robberies',
  'combat',
  'connections',
  'world-snapshot',
  // ── New categories for Phase 3-8 systems ──
  'crime-network',
  'endgame',
  'financial',
  'production',
  'travel',
  'crew-drama',
  'informants',
  'witnesses',
  'conflicts',
  'addiction',
  'property',
  'venues',
  'skills',
  'companions',
] as const;

type LogCategory = typeof LOG_CATEGORIES[number];

export interface TickSummary {
  tick: number;
  gameTime: string;
  activePlayers: number;
  jailedPlayers: number;
  deadPlayers: number;
  totalAgentsProcessed: number;
  eventsProcessed: number;
  // ── Original counters ──
  intelGenerated: number;
  interactionsProcessed: number;
  arrestsMade: number;
  robberiesOccurred: number;
  robberiesPrevented: number;
  ordersIssued: number;
  orderRefusals: number;
  coldApproaches: number;
  lawyerJailApproaches: number;
  tickDurationMs: number;
  // ── Expanded counters (all new systems) ──
  casesBuilt: number;
  intelShared: number;
  travelDepartures: number;
  travelArrivals: number;
  transitBusts: number;
  shipmentsIntercepted: number;
  shipmentsDelivered: number;
  travelCostsTotal: number;
  probationViolations: number;
  poReportsFiled: number;
  goodTimeDaysEarned: number;
  prisonDaysProcessed: number;
  crewHired: number;
  crewDeserted: number;
  addictionEvents: number;
  modeChanges: number;
  venueHarassments: number;
  connectionsBridged: number;
  productionCompleted: number;
  laundered: number;
  bribesAttempted: number;
  dealsCompleted: number;
  // ── Crime network counters ──
  orgApproaches: number;
  orgTributeDemands: number;
  orgTributePaid: number;
  orgDispositionChanges: number;
  orgRivalryEvents: number;
  orgOffensiveActions: number;
  orgBuyerDemands: number;
  // ── Endgame counters ──
  federalTaskForcesCreated: number;
  federalCaseBuilds: number;
  federalConvictions: number;
  cartelTributesDemanded: number;
  cartelEnforcerVisits: number;
  bountiesPlaced: number;
  bountiesAccepted: number;
  bountiesExpired: number;
  cartelWarsStarted: number;
  cartelWarsEnded: number;
  // ── Financial counters ──
  financialHeatGained: number;
  irsInvestigationsOpened: number;
  irsDEACoordinations: number;
  // ── Informant/witness/conflict counters ──
  informantIntelGenerated: number;
  informantsBurned: number;
  witnessesCreated: number;
  witnessesBribed: number;
  witnessesIntimidated: number;
  witnessesEliminated: number;
  conflictsStarted: number;
  sympathyApplied: number;
  // ── Drama counters ──
  crewDramaEvents: number;
  girlfriendDangerEvents: number;
  snitchInvestigationsResolved: number;
  // ── Companion counters ──
  companionMissionsStarted: number;
  companionMissionsCompleted: number;
  companionDeployments: number;
  // ── Skill counters ──
  skillTransfers: number;
  skillDecays: number;
  // ── Property counters ──
  rentPayments: number;
  evictions: number;
  hotelCheckIns: number;
  // ── Venue counters ──
  venueRevenue: number;
  venuelaundryOps: number;
  // ── Death / lifecycle counters ──
  playerDeaths: number;
  prisonReleases: number;
  bailPosted: number;
  trialsCompleted: number;
  convictions: number;
  acquittals: number;
  // ── Deal counters ──
  drugsBought: number;
  drugsSold: number;
  // ── Hit counters ──
  hitsOrdered: number;
  hitsExecuted: number;
  hitsFailed: number;
  // ── Asset counters ──
  assetsPurchased: number;
  assetsSeized: number;
  // ── Connection counters ──
  connectionTierUps: number;
  connectionsBurned: number;
  // ── Crew lifecycle ──
  crewPromoted: number;
  crewDisbanded: number;
  // ── Girlfriend lifecycle ──
  girlfriendTierUps: number;
  girlfriendDeaths: number;
  // ── Economy lifecycle ──
  debtDefaults: number;
  foodPurchases: number;
  // ── Pool / spawning ──
  poolSpawns: number;
  replacementSpawns: number;
  // ── Trait drift ──
  traitDrifts: number;
  // ── Spot activity ──
  spotDiscoveries: number;
  spotReputationChanges: number;
}

interface SimLogEntry {
  tick: number;
  gameTime: string;
  ts: string;
  category: string;
  data: any;
}

class SimLogger {
  private fds: Map<string, number> = new Map();
  private _tickCounter = 0;
  private _initialized = false;
  private writeErrors = 0;

  // Per-tick accumulators (reset each tick via resetTickCounters)
  public tickCounters = {
    // ── Original counters ──
    intelGenerated: 0,
    interactionsProcessed: 0,
    arrestsMade: 0,
    robberiesOccurred: 0,
    robberiesPrevented: 0,
    ordersIssued: 0,
    orderRefusals: 0,
    casesBuilt: 0,
    intelShared: 0,
    travelDepartures: 0,
    travelArrivals: 0,
    transitBusts: 0,
    shipmentsIntercepted: 0,
    shipmentsDelivered: 0,
    travelCostsTotal: 0,
    probationViolations: 0,
    poReportsFiled: 0,
    goodTimeDaysEarned: 0,
    prisonDaysProcessed: 0,
    crewHired: 0,
    crewDeserted: 0,
    addictionEvents: 0,
    modeChanges: 0,
    venueHarassments: 0,
    connectionsBridged: 0,
    productionCompleted: 0,
    laundered: 0,
    bribesAttempted: 0,
    dealsCompleted: 0,
    coldApproaches: 0,
    lawyerJailApproaches: 0,
    // ── Crime network counters ──
    orgApproaches: 0,
    orgTributeDemands: 0,
    orgTributePaid: 0,
    orgDispositionChanges: 0,
    orgRivalryEvents: 0,
    orgOffensiveActions: 0,
    orgBuyerDemands: 0,
    // ── Endgame counters ──
    federalTaskForcesCreated: 0,
    federalCaseBuilds: 0,
    federalConvictions: 0,
    cartelTributesDemanded: 0,
    cartelEnforcerVisits: 0,
    bountiesPlaced: 0,
    bountiesAccepted: 0,
    bountiesExpired: 0,
    cartelWarsStarted: 0,
    cartelWarsEnded: 0,
    // ── Financial counters ──
    financialHeatGained: 0,
    irsInvestigationsOpened: 0,
    irsDEACoordinations: 0,
    // ── Informant/witness/conflict counters ──
    informantIntelGenerated: 0,
    informantsBurned: 0,
    witnessesCreated: 0,
    witnessesBribed: 0,
    witnessesIntimidated: 0,
    witnessesEliminated: 0,
    conflictsStarted: 0,
    sympathyApplied: 0,
    // ── Drama counters ──
    crewDramaEvents: 0,
    girlfriendDangerEvents: 0,
    snitchInvestigationsResolved: 0,
    // ── Companion counters ──
    companionMissionsStarted: 0,
    companionMissionsCompleted: 0,
    companionDeployments: 0,
    // ── Skill counters ──
    skillTransfers: 0,
    skillDecays: 0,
    // ── Property counters ──
    rentPayments: 0,
    evictions: 0,
    hotelCheckIns: 0,
    // ── Venue counters ──
    venueRevenue: 0,
    venuelaundryOps: 0,
    // ── Death / lifecycle counters ──
    playerDeaths: 0,
    prisonReleases: 0,
    bailPosted: 0,
    trialsCompleted: 0,
    convictions: 0,
    acquittals: 0,
    // ── Deal counters ──
    drugsBought: 0,
    drugsSold: 0,
    // ── Hit counters ──
    hitsOrdered: 0,
    hitsExecuted: 0,
    hitsFailed: 0,
    // ── Asset counters ──
    assetsPurchased: 0,
    assetsSeized: 0,
    // ── Connection counters ──
    connectionTierUps: 0,
    connectionsBurned: 0,
    // ── Crew lifecycle ──
    crewPromoted: 0,
    crewDisbanded: 0,
    // ── Girlfriend lifecycle ──
    girlfriendTierUps: 0,
    girlfriendDeaths: 0,
    // ── Economy lifecycle ──
    debtDefaults: 0,
    foodPurchases: 0,
    // ── Pool / spawning ──
    poolSpawns: 0,
    replacementSpawns: 0,
    // ── Trait drift ──
    traitDrifts: 0,
    // ── Spot activity ──
    spotDiscoveries: 0,
    spotReputationChanges: 0,
  };

  get tickCounter(): number {
    return this._tickCounter;
  }

  set tickCounter(val: number) {
    this._tickCounter = val;
  }

  /** Create output dir and open all log files (truncate on fresh start, append on resume). */
  init(resume = false): void {
    if (this._initialized) return;
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });

    const mode = resume ? 'a' : 'w';
    for (const cat of LOG_CATEGORIES) {
      const filePath = path.join(OUTPUT_DIR, `${cat}.jsonl`);
      const fd = fs.openSync(filePath, mode);
      this.fds.set(cat, fd);
    }
    this._initialized = true;
    this.writeErrors = 0;
  }

  /** Close all open file descriptors. */
  close(): void {
    for (const [, fd] of this.fds) {
      try { fs.closeSync(fd); } catch { /* best effort */ }
    }
    this.fds.clear();
    this._initialized = false;
  }

  /** Reset per-tick accumulators — call at start of each tick. */
  resetTickCounters(): void {
    for (const key of Object.keys(this.tickCounters) as (keyof typeof this.tickCounters)[]) {
      this.tickCounters[key] = 0;
    }
  }

  /** Write a structured JSONL line to the given category file. */
  log(category: string, data: any): void {
    const fd = this.fds.get(category);
    if (fd === undefined) return;

    try {
      const entry: SimLogEntry = {
        tick: this._tickCounter,
        gameTime: formatVirtualTime(),
        ts: new Date().toISOString(),
        category,
        data,
      };
      fs.writeSync(fd, JSON.stringify(entry) + '\n');
    } catch (err: any) {
      this.writeErrors++;
      if (this.writeErrors <= 5) {
        console.error(`[SimLogger] write to ${category} failed (${this.writeErrors}): ${err.message}`);
      }
    }
  }

  // ── Original Convenience Methods ──────────────────────────

  logTickSummary(summary: TickSummary): void {
    this.log('tick-summary', summary);
  }

  async logPlayerStates(players: any[]): Promise<void> {
    try {
      const Q = await import('../db/queries.js');
      const { query: rawQuery } = await import('../db/mysql.js');

      const playerIds = players.map(p => p.id);

      // Batch-fetch per-player detail data in parallel
      const [
        allInventory,
        allCrew,
        allConnections,
        allCityHeats,
        allFactionStandings,
        allAssets,
        allSkills,
        allGirlfriends,
        allDebts,
        allActiveTravel,
        allStashedInv,
        allPropertyCash,
      ] = await Promise.all([
        rawQuery<any>(`SELECT player_id, drug_type, quantity, purity, stash_location FROM player_inventory WHERE quantity > 0`).catch(() => []),
        Q.getAllActiveCrew(),
        rawQuery<any>(`SELECT dc.player_id, dc.drug_type, dc.tier, dc.reliability, dc.agent_id, dc.source_player_id, a.name as agent_name
          FROM drug_connections dc LEFT JOIN agents a ON a.id = dc.agent_id WHERE dc.status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT player_id, city, heat FROM player_city_heat`).catch(() => []),
        rawQuery<any>(`SELECT player_id, city, standing FROM faction_connections`).catch(() => []),
        rawQuery<any>(`SELECT player_id, asset_type, name, current_value, ownership_status, category FROM player_assets WHERE ownership_status = 'owned'`).catch(() => []),
        rawQuery<any>(`SELECT player_id, skill_name, level FROM player_skills`).catch(() => []),
        rawQuery<any>(`SELECT pg.player_id, pg.loyalty, pg.status, a.name as gf_name, a.agent_state
          FROM player_girlfriends pg JOIN agents a ON a.id = pg.agent_id WHERE pg.status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT debtor_id as player_id, remaining_amount, status, creditor_id FROM player_debts WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT player_id, destination_city, method, status FROM player_travel WHERE status = 'in_transit'`).catch(() => Q.batchGetAllActiveTravel(playerIds).catch(() => [])),
        rawQuery<any>(`SELECT player_id, drug_type, SUM(quantity) as total FROM stashed_inventory WHERE quantity > 0 GROUP BY player_id, drug_type`).catch(() => []),
        rawQuery<any>(`SELECT pa.player_id, pc.property_asset_id, pc.amount FROM property_cash pc JOIN player_assets pa ON pa.id = pc.property_asset_id WHERE pc.amount > 0`).catch(() => []),
      ]);

      // Index by player_id for O(1) lookup
      const indexByPlayer = <T extends { player_id: string }>(rows: T[]): Map<string, T[]> => {
        const m = new Map<string, T[]>();
        for (const r of rows) {
          const list = m.get(r.player_id) ?? [];
          list.push(r);
          m.set(r.player_id, list);
        }
        return m;
      };

      const invByPlayer = indexByPlayer(allInventory);
      const crewByPlayer = indexByPlayer(allCrew);
      const connByPlayer = indexByPlayer(allConnections);
      const heatByPlayer = indexByPlayer(allCityHeats);
      const factionByPlayer = indexByPlayer(allFactionStandings);
      const assetByPlayer = indexByPlayer(allAssets);
      const skillByPlayer = indexByPlayer(allSkills);
      const gfByPlayer = indexByPlayer(allGirlfriends);
      const debtByPlayer = indexByPlayer(allDebts);
      const travelByPlayer = indexByPlayer(allActiveTravel);
      const stashInvByPlayer = indexByPlayer(allStashedInv);
      const propCashByPlayer = indexByPlayer(allPropertyCash);

      const snapshot = players.map(p => {
        const inv = invByPlayer.get(p.id) ?? [];
        const crew = crewByPlayer.get(p.id) ?? [];
        const conns = connByPlayer.get(p.id) ?? [];
        const cityHeats = heatByPlayer.get(p.id) ?? [];
        const factions = factionByPlayer.get(p.id) ?? [];
        const assets = assetByPlayer.get(p.id) ?? [];
        const skills = skillByPlayer.get(p.id) ?? [];
        const gfs = gfByPlayer.get(p.id) ?? [];
        const debts = debtByPlayer.get(p.id) ?? [];
        const travels = travelByPlayer.get(p.id) ?? [];
        const stashInv = stashInvByPlayer.get(p.id) ?? [];
        const propCash = propCashByPlayer.get(p.id) ?? [];

        // Parse GF tiers
        const gfSummary = gfs.map((g: any) => {
          let tier = 1;
          try { const st = typeof g.agent_state === 'string' ? JSON.parse(g.agent_state) : g.agent_state; tier = st?.girlfriend_tier ?? 1; } catch {}
          return { name: g.gf_name, loyalty: g.loyalty, tier };
        });

        return {
          // ── Core fields ──
          id: p.id,
          name: p.name ?? p.username,
          street_name: p.street_name,
          status: p.status,
          city: p.city,
          cash_dirty: p.cash_dirty,
          cash_clean: p.cash_clean,
          cash_total: (p.cash_dirty ?? 0) + (p.cash_clean ?? 0),
          heat: p.heat,
          mode: p.player_mode ?? 'business',
          addiction: p.addiction_level,
          hunger: p.hunger,
          is_alive: p.is_alive,
          reputation: p.street_reputation,
          social_reputation: p.street_reputation ?? 0, // merged into street_reputation
          convictions: p.total_convictions ?? 0,
          probation_ends: p.probation_ends ?? null,
          prison_sentence_ends: p.prison_sentence_ends ?? null,
          prison_type: p.prison_type ?? null,
          po_agent_id: p.po_agent_id ?? null,
          player_role: p.player_role ?? 'human',
          drug_focus: p.drug_focus ?? null,
          offensive_heat: p.offensive_heat ?? 0,
          sympathy_score: p.sympathy_score ?? 0,
          active_conflict_id: p.active_conflict_id ?? null,
          lay_low_until: p.lay_low_until ?? null,
          investigating_snitch_id: p.investigating_snitch_id ?? null,
          lifestyle_tier: p.lifestyle_tier ?? 'homeless',
          housing_source: p.housing_source ?? 'homeless',
          rent_debt: p.rent_debt ?? 0,
          customs_scrutiny_pct: p.customs_scrutiny_pct ?? 0,
          rehab_count: p.rehab_count ?? 0,
          current_location_type: p.current_location_type ?? 'street',
          fatigue: p.fatigue ?? 0,
          ghb_leverage: p.ghb_leverage ?? 0,
          last_offensive_action: p.last_offensive_action ?? null,
          offensive_action_count: p.offensive_action_count ?? 0,

          // ── Inventory (drugs on hand) ──
          inventory: inv.map((i: any) => ({
            drug: i.drug_type,
            qty: i.quantity,
            purity: i.purity ?? null,
            stash: i.stash_location ?? 'on_person',
          })),
          inventory_total_units: inv.reduce((s: number, i: any) => s + (i.quantity ?? 0), 0),

          // ── Crew ──
          crew: crew.map((c: any) => ({
            role: c.role,
            loyalty: c.loyalty,
            skill: c.skill_level ?? 0,
            wage: c.weekly_wage ?? 0,
          })),
          crew_count: crew.length,

          // ── Supplier connections ──
          connections: conns.map((c: any) => ({
            drug: c.drug_type,
            tier: c.tier,
            reliability: c.reliability,
            source: c.source_player_id ? 'player' : 'agent',
            name: c.agent_name ?? 'player-source',
          })),
          connection_count: conns.length,

          // ── Per-city heat ──
          city_heats: Object.fromEntries(cityHeats.map((h: any) => [h.city, h.heat])),

          // ── Faction standings ──
          factions: Object.fromEntries(factions.map((f: any) => [f.city, f.standing])),

          // ── Assets ──
          assets: assets.map((a: any) => ({
            type: a.asset_type,
            name: a.name,
            value: a.current_value ?? 0,
            category: a.category ?? null,
          })),
          asset_count: assets.length,
          asset_total_value: assets.reduce((s: number, a: any) => s + (a.current_value ?? 0), 0),

          // ── Skills ──
          skills: Object.fromEntries(skills.map((s: any) => [s.skill_name, s.level])),

          // ── Girlfriends ──
          girlfriends: gfSummary,

          // ── Debts ──
          debts: debts.map((d: any) => ({ amount: d.remaining_amount, status: d.status })),
          debt_total: debts.reduce((s: number, d: any) => s + (d.remaining_amount ?? 0), 0),

          // ── Travel ──
          traveling: travels.length > 0 ? {
            destination: travels[0].destination_city,
            method: travels[0].method,
          } : null,

          // ── Stashes ──
          stashed_drugs: stashInv.map((s: any) => ({ drug: s.drug_type, qty: Number(s.total) })),
          stashed_cash: propCash.reduce((s: number, pc: any) => s + (pc.amount ?? 0), 0),
        };
      });

      this.log('player-states', { count: snapshot.length, players: snapshot });
    } catch (err: any) {
      // Fallback: log basic player data without enrichment
      const snapshot = players.map(p => ({
        id: p.id, name: p.name ?? p.username, street_name: p.street_name,
        status: p.status, city: p.city, cash_dirty: p.cash_dirty, cash_clean: p.cash_clean,
        heat: p.heat, is_alive: p.is_alive, _error: 'enrichment_failed',
      }));
      this.log('player-states', { count: snapshot.length, players: snapshot, error: err.message });
    }
  }

  logEconomySnapshot(markets: any[]): void {
    this.log('economy', {
      marketCount: markets.length,
      markets: markets.map(m => ({
        city: m.city,
        drug_type: m.drug_type,
        price_modifier: m.price_modifier,
        daily_supply: m.daily_supply,
        daily_demand: m.daily_demand,
        saturation: m.saturation,
      })),
    });
  }

  logAgentAction(agentId: string, action: string, outcome: any): void {
    this.log('agents', { agentId, action, outcome });
  }

  logEarIntel(playerId: string, intel: any): void {
    this.tickCounters.intelGenerated++;
    this.log('ear-intel', { playerId, ...intel });
  }

  logLawEvent(type: string, data: any): void {
    if (type === 'arrest') this.tickCounters.arrestsMade++;
    if (type === 'case_build') this.tickCounters.casesBuilt++;
    if (type === 'intel_share') this.tickCounters.intelShared++;
    this.log('law', { type, ...data });
  }

  logSubordinateOrder(order: any, response: any): void {
    this.tickCounters.ordersIssued++;
    if (response === 'refuse' || response === 'ghost') {
      this.tickCounters.orderRefusals++;
    }
    this.log('subordinates', { order, response });
  }

  logRobbery(playerId: string, data: any): void {
    if (data.prevented) {
      this.tickCounters.robberiesPrevented++;
    } else {
      this.tickCounters.robberiesOccurred++;
    }
    this.log('robberies', { playerId, ...data });
  }

  logCombat(type: string, data: any): void {
    this.log('combat', { type, ...data });
  }

  logConnection(type: string, data: any): void {
    this.log('connections', { type, ...data });
  }

  logColdApproach(agentType: string, agentName: string, playerId: string, playerName: string, city: string, locationType: string): void {
    this.tickCounters.coldApproaches++;
    this.log('connections', {
      type: 'cold_approach',
      agentType, agentName, playerId, playerName, city, locationType,
    });
  }

  // ── Crime Network Logging ─────────────────────────────────

  logOrgApproach(data: { playerId: string; orgName: string; approacherRank: string; city: string; offerQuality?: number; volumeCap?: number; priceDiscount?: number }): void {
    this.tickCounters.orgApproaches++;
    this.log('crime-network', { type: 'approach', ...data });
  }

  logOrgTribute(data: { playerId: string; orgName: string; action: string; amount?: number; status?: string; city?: string }): void {
    if (data.action === 'demand') this.tickCounters.orgTributeDemands++;
    if (data.action === 'paid') this.tickCounters.orgTributePaid++;
    this.log('crime-network', { type: 'tribute', ...data });
  }

  logOrgDisposition(data: { playerId: string; orgName: string; oldDisposition?: string; newDisposition?: string; scoreChange?: number; reason?: string }): void {
    this.tickCounters.orgDispositionChanges++;
    this.log('crime-network', { type: 'disposition_change', ...data });
  }

  logOrgRivalry(data: { org1?: string; org2?: string; action: string; city?: string; outcome?: string }): void {
    this.tickCounters.orgRivalryEvents++;
    this.log('crime-network', { type: 'rivalry', ...data });
  }

  logOrgOffensive(data: { playerId: string; orgName: string; action: string; severity?: string; cashLoss?: number; heatGain?: number }): void {
    this.tickCounters.orgOffensiveActions++;
    this.log('crime-network', { type: 'offensive', ...data });
  }

  logOrgBuyerDemand(data: { playerId: string; orgName: string; drugType: string; quantity: number; premium: number; rank?: string }): void {
    this.tickCounters.orgBuyerDemands++;
    this.log('crime-network', { type: 'buyer_demand', ...data });
  }

  logCrimeNetworkSummary(data: { playersScanned: number; attentionDecays: number; dispositionsEvaluated: number; approachesMade: number; tributeActions: number; protectionDelivered: number; rivalryEvents: number; offensiveActions: number; buyerDemands: number }): void {
    this.log('crime-network', { type: 'tick_summary', ...data });
  }

  // ── Endgame Logging ───────────────────────────────────────

  logFederalTaskForce(data: { type: string; playerId?: string; taskForceId?: string; caseStrength?: number; agents?: number; trigger?: string }): void {
    if (data.type === 'created') this.tickCounters.federalTaskForcesCreated++;
    if (data.type === 'case_build') this.tickCounters.federalCaseBuilds++;
    if (data.type === 'conviction') this.tickCounters.federalConvictions++;
    this.log('endgame', { subtype: 'federal_task_force', ...data });
  }

  logCartelTribute(data: { type: string; playerId?: string; city?: string; amount?: number; cartel?: string; status?: string }): void {
    if (data.type === 'demand') this.tickCounters.cartelTributesDemanded++;
    if (data.type === 'enforcer') this.tickCounters.cartelEnforcerVisits++;
    this.log('endgame', { subtype: 'cartel_tribute', ...data });
  }

  logBounty(data: { type: string; targetPlayerId?: string; amount?: number; source?: string; hitmanId?: string }): void {
    if (data.type === 'placed') this.tickCounters.bountiesPlaced++;
    if (data.type === 'accepted') this.tickCounters.bountiesAccepted++;
    if (data.type === 'expired') this.tickCounters.bountiesExpired++;
    this.log('endgame', { subtype: 'bounty', ...data });
  }

  logCartelWar(data: { type: string; factions?: string[]; cities?: string[]; duration?: number; supplyDisruption?: number; priceIncrease?: number }): void {
    if (data.type === 'started') this.tickCounters.cartelWarsStarted++;
    if (data.type === 'ended') this.tickCounters.cartelWarsEnded++;
    this.log('endgame', { subtype: 'cartel_war', ...data });
  }

  // ── Financial Investigation Logging ───────────────────────

  logFinancialEvent(data: { type: string; playerId: string; financialHeat?: number; delta?: number; trigger?: string; threshold?: string; irsActive?: boolean; caseStrength?: number }): void {
    if (data.delta && data.delta > 0) this.tickCounters.financialHeatGained++;
    if (data.type === 'investigation_opened') this.tickCounters.irsInvestigationsOpened++;
    if (data.type === 'irs_dea_coordination') this.tickCounters.irsDEACoordinations++;
    this.log('financial', data);
  }

  // ── Production Logging ────────────────────────────────────

  logProduction(data: { type: string; playerId: string; drugType: string; quantity?: number; purity?: number; ticks?: number; skillCheck?: boolean; cost?: number; city?: string }): void {
    if (data.type === 'completed') this.tickCounters.productionCompleted++;
    this.log('production', data);
  }

  // ── Travel Logging ────────────────────────────────────────

  logTravel(data: { type: string; playerId: string; fromCity?: string; toCity?: string; method?: string; cost?: number; intercepted?: boolean; smuggling?: any }): void {
    if (data.type === 'departure') this.tickCounters.travelDepartures++;
    if (data.type === 'arrival') this.tickCounters.travelArrivals++;
    if (data.type === 'transit_bust') this.tickCounters.transitBusts++;
    if (data.cost) this.tickCounters.travelCostsTotal += data.cost;
    this.log('travel', data);
  }

  // ── Crew Drama / Girlfriend Danger Logging ────────────────

  logCrewDrama(data: { type: string; playerId: string; agentId?: string; eventType: string; severity?: string; expiresAt?: string }): void {
    this.tickCounters.crewDramaEvents++;
    this.log('crew-drama', { subtype: 'crew', ...data });
  }

  logGirlfriendDanger(data: { type: string; playerId: string; agentId?: string; eventType: string; trigger?: string }): void {
    this.tickCounters.girlfriendDangerEvents++;
    this.log('crew-drama', { subtype: 'girlfriend_danger', ...data });
  }

  logSnitchInvestigation(data: { type: string; playerId: string; snitchId?: string; success?: boolean; method?: string }): void {
    if (data.type === 'resolved') this.tickCounters.snitchInvestigationsResolved++;
    this.log('crew-drama', { subtype: 'snitch_investigation', ...data });
  }

  // ── Informant Logging ─────────────────────────────────────

  logInformant(data: { type: string; playerId: string; targetId?: string; informantId?: string; intelQuality?: number; discovered?: boolean }): void {
    if (data.type === 'intel') this.tickCounters.informantIntelGenerated++;
    if (data.discovered) this.tickCounters.informantsBurned++;
    this.log('informants', data);
  }

  // ── Witness Logging ───────────────────────────────────────

  logWitness(data: { type: string; playerId: string; witnessId?: string; eventType?: string; courage?: number; bribability?: number; status?: string; testimonyStrength?: number }): void {
    if (data.type === 'created') this.tickCounters.witnessesCreated++;
    if (data.type === 'bribed') this.tickCounters.witnessesBribed++;
    if (data.type === 'intimidated') this.tickCounters.witnessesIntimidated++;
    if (data.type === 'eliminated') this.tickCounters.witnessesEliminated++;
    this.log('witnesses', data);
  }

  // ── Conflict Logging ──────────────────────────────────────

  logConflict(data: { type: string; aggressorId?: string; defenderId?: string; action?: string; city?: string; ringDiff?: number; sympathyScore?: number; offensiveHeat?: number }): void {
    if (data.type === 'started') this.tickCounters.conflictsStarted++;
    if (data.type === 'sympathy_applied') this.tickCounters.sympathyApplied++;
    this.log('conflicts', data);
  }

  // ── Addiction / Mode Logging ──────────────────────────────

  logAddiction(data: { type: string; playerId: string; level?: number; delta?: number; drugUsed?: string; rehabCost?: number; threshold?: string }): void {
    this.tickCounters.addictionEvents++;
    this.log('addiction', data);
  }

  logModeChange(data: { playerId: string; oldMode: string; newMode: string; transitionUntil?: string }): void {
    this.tickCounters.modeChanges++;
    this.log('addiction', { type: 'mode_change', ...data });
  }

  // ── Property / Housing Logging ────────────────────────────

  logProperty(data: { type: string; playerId: string; city?: string; amount?: number; assetId?: string; propertyRole?: string; hotelRate?: number }): void {
    if (data.type === 'rent_paid') this.tickCounters.rentPayments++;
    if (data.type === 'eviction') this.tickCounters.evictions++;
    if (data.type === 'hotel_checkin') this.tickCounters.hotelCheckIns++;
    this.log('property', data);
  }

  // ── Venue Logging ─────────────────────────────────────────

  logVenue(data: { type: string; venueId?: string; playerId?: string; city?: string; revenue?: number; harassmentType?: string; launderedAmount?: number; orgControl?: string }): void {
    if (data.type === 'revenue') this.tickCounters.venueRevenue++;
    if (data.type === 'laundry') this.tickCounters.venuelaundryOps++;
    if (data.type === 'harassment') this.tickCounters.venueHarassments++;
    this.log('venues', data);
  }

  // ── Skill Logging ─────────────────────────────────────────

  logSkill(data: { type: string; entityId: string; entityType: string; skillName: string; oldLevel?: number; newLevel?: number; delta?: number; source?: string }): void {
    if (data.type === 'transfer') this.tickCounters.skillTransfers++;
    if (data.type === 'decay') this.tickCounters.skillDecays++;
    this.log('skills', data);
  }

  // ── Companion Logging ─────────────────────────────────────

  logCompanion(data: { type: string; playerId: string; companionId?: string; mission?: string; city?: string; outcome?: string; authority?: string }): void {
    if (data.type === 'mission_start') this.tickCounters.companionMissionsStarted++;
    if (data.type === 'mission_complete') this.tickCounters.companionMissionsCompleted++;
    if (data.type === 'deployed') this.tickCounters.companionDeployments++;
    this.log('companions', data);
  }

  // ── World Snapshot (called every N ticks) ─────────────────

  async captureWorldSnapshot(): Promise<void> {
    try {
      const Q = await import('../db/queries.js');
      const { query: rawQuery } = await import('../db/mysql.js');

      // ── Parallel fetch: ALL tables for comprehensive snapshot ──
      const [
        players,
        markets,
        copCases,
        crew,
        venues,
        // Endgame / law enforcement
        federalTaskForces,
        activeBounties,
        activeCartelWars,
        activeInformants,
        financialHeatRows,
        activeConflicts,
        activeWitnesses,
        orgAttention,
        organizations,
        activeHotels,
        cityEvents,
        productionJobs,
        cartelTributes,
        // ── NEW: Previously missing tables ──
        inventory,
        drugConnections,
        unifiedConnections,
        playerAssets,
        streetIntel,
        cityHeats,
        playerSkills,
        factionStandings,
        activeShipping,
        activeTravel,
        activeHits,
        subordinateOrders,
        playerDebts,
        stashedInventory,
        propertyCash,
        spotReputations,
        playerGirlfriends,
        crewEvents,
        girlfriendEvents,
        connectionOffers,
        territoryControl,
        rentDebts,
        prisonInmates,
        prisonCases,
        phoneUnread,
        recentTransactions,
        playerRelationships,
        orgTradePatterns,
        pillStamps,
        connectionMemoryCount,
      ] = await Promise.all([
        Q.getAlivePlayers(),
        Q.getAllMarketStates(),
        Q.getActiveCopCases(),
        Q.getAllActiveCrew(),
        Q.getAllActiveVenues(),
        rawQuery<any>(`SELECT id, target_player_id, case_strength, financial_evidence, status, created_at FROM federal_task_forces WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT id, target_player_id, bounty_amount, source_type, status FROM bounties WHERE status IN ('active', 'claimed')`).catch(() => []),
        rawQuery<any>(`SELECT id, faction_a, faction_b, status, affected_cities, supply_disruption, price_modifier FROM cartel_wars WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT id, player_id, target_player_id, target_agent_id, status, intel_quality FROM informants WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT player_id, financial_heat, irs_investigation_active, irs_case_strength, unexplained_wealth_weeks FROM financial_heat WHERE financial_heat > 0`).catch(() => []),
        rawQuery<any>(`SELECT id, aggressor_id, defender_id, status, first_blood_action, ring_diff FROM player_conflicts WHERE status IN ('active', 'cooling')`).catch(() => []),
        rawQuery<any>(`SELECT id, player_id, status, testimony_strength, courage FROM witnesses WHERE status = 'alive'`).catch(() => []),
        rawQuery<any>(`SELECT poa.player_id, poa.org_id, poa.attention_level, poa.tribute_status, poa.protection_active, poa.disposition, poa.disposition_score, o.name as org_name FROM player_org_attention poa JOIN organizations o ON o.id = poa.org_id WHERE poa.attention_level > 0`).catch(() => []),
        rawQuery<any>(`SELECT id, name, city, org_type, status, supply_level, demand_level FROM organizations WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT player_id, city, daily_rate, status FROM hotel_stays WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT id, city, event_type, severity, title, affected_drugs, price_modifier, heat_modifier, demand_modifier FROM city_events WHERE ends_at > datetime('now') OR ends_at IS NULL`).catch(() => []),
        rawQuery<any>(`SELECT id, player_id, drug_type, status, ticks_remaining, purity FROM production_jobs WHERE status = 'in_progress'`).catch(() => []),
        rawQuery<any>(`SELECT id, player_id, status, tribute_pct, debt FROM cartel_tributes WHERE status IN ('active', 'delinquent')`).catch(() => []),
        // ── NEW queries ──
        rawQuery<any>(`SELECT player_id, drug_type, SUM(quantity) as total_qty, AVG(purity) as avg_purity FROM player_inventory WHERE quantity > 0 GROUP BY player_id, drug_type`).catch(() => []),
        rawQuery<any>(`SELECT player_id, drug_type, tier, reliability, status, agent_id, source_player_id FROM drug_connections WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT entity_a_id, entity_b_id, entity_a_type, entity_b_type, connection_type, trust_score, status, city FROM connections WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT player_id, asset_type, name, current_value, category, ownership_status FROM player_assets WHERE ownership_status = 'owned'`).catch(() => []),
        rawQuery<any>(`SELECT player_id, intel_category, intel_type, city, accuracy, title FROM street_intel WHERE expires_at > datetime('now') OR expires_at IS NULL ORDER BY created_at DESC LIMIT 200`).catch(() => []),
        rawQuery<any>(`SELECT player_id, city, heat FROM player_city_heat`).catch(() => []),
        rawQuery<any>(`SELECT player_id, skill_name, level FROM player_skills WHERE level > 0`).catch(() => []),
        rawQuery<any>(`SELECT player_id, city, standing FROM faction_connections`).catch(() => []),
        rawQuery<any>(`SELECT id, player_id, destination_city, method, drug_type, quantity, status FROM shipping WHERE status = 'in_transit'`).catch(() => []),
        rawQuery<any>(`SELECT player_id, destination_city, method, status, departure_time FROM player_travel WHERE status = 'in_transit'`).catch(() => []),
        rawQuery<any>(`SELECT id, orderer_id, target_id, hitman_id, status, price FROM hits WHERE status IN ('active', 'accepted', 'in_progress')`).catch(() => []),
        rawQuery<any>(`SELECT id, issuer_id, issuer_type, target_id, target_type, order_type, status FROM subordinate_orders WHERE status IN ('pending', 'in_progress')`).catch(() => []),
        rawQuery<any>(`SELECT debtor_id, creditor_id, remaining_amount, status FROM player_debts WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT player_id, drug_type, SUM(quantity) as total FROM stashed_inventory WHERE quantity > 0 GROUP BY player_id, drug_type`).catch(() => []),
        rawQuery<any>(`SELECT pc.property_asset_id, pc.amount, pa.player_id FROM property_cash pc JOIN player_assets pa ON pa.id = pc.property_asset_id WHERE pc.amount > 0`).catch(() => []),
        rawQuery<any>(`SELECT spot_id, city, reputation FROM spot_reputation WHERE reputation != 50 LIMIT 100`).catch(() => []),
        rawQuery<any>(`SELECT pg.player_id, pg.loyalty, pg.status, a.name as gf_name, a.id as agent_id FROM player_girlfriends pg JOIN agents a ON a.id = pg.agent_id WHERE pg.status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT id, player_id, event_type, severity, status FROM crew_events WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT id, player_id, event_type, trigger_type, status FROM girlfriend_events WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT id, offerer_id, target_id, drug_type, status FROM connection_offers WHERE status = 'pending'`).catch(() => []),
        rawQuery<any>(`SELECT agent_id, spot_id, city, market_share, control_strength FROM territory_control WHERE market_share > 0`).catch(() => []),
        rawQuery<any>(`SELECT player_id, city, amount, status FROM rent_debts WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT pi.player_id, pi.facility_id, pi.total_days_served, pi.good_behavior_days, pi.good_time_earned, pi.commissary_balance, pf.name as facility_name, pf.facility_type
          FROM prison_inmates pi JOIN prison_facilities pf ON pf.id = pi.facility_id WHERE pi.status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT player_id, stage, case_strength, court_type, bail_type, bail_amount, charges FROM prison_cases WHERE status = 'active'`).catch(() => []),
        rawQuery<any>(`SELECT receiver_id, COUNT(*) as unread FROM phone_messages WHERE is_read = 0 GROUP BY receiver_id`).catch(() => []),
        rawQuery<any>(`SELECT player_id, transaction_type, drug_type, COUNT(*) as cnt, SUM(quantity) as total_qty, SUM(total_price) as total_value
          FROM transaction_log WHERE created_at > datetime('now', '-1 hours') GROUP BY player_id, transaction_type, drug_type`).catch(() => []),
        rawQuery<any>(`SELECT entity_a_id, entity_b_id, relationship_type, trust_score FROM player_relationships WHERE status = 'active' LIMIT 200`).catch(() => []),
        rawQuery<any>(`SELECT player_id, org_id, total_volume, avg_price, favorite_drug FROM player_org_trade_patterns`).catch(() => []),
        rawQuery<any>(`SELECT id, name, city, quality FROM pill_stamps`).catch(() => []),
        rawQuery<any>(`SELECT connection_id, COUNT(*) as memory_count FROM connection_memories GROUP BY connection_id`).catch(() => []),
      ]);

      const active = players.filter(p => p.status === 'active' || p.status === 'probation');
      const jailed = players.filter(p => p.status === 'in_jail' || p.status === 'in_prison');
      const dead = players.filter(p => !p.is_alive);
      const onProbation = players.filter(p => p.status === 'probation');
      const withPO = players.filter(p => p.po_agent_id);
      const layingLow = players.filter(p => p.lay_low_until);
      const withConflicts = players.filter(p => p.active_conflict_id);

      // Aggregate cash/heat across active players
      let totalDirtyCash = 0;
      let totalCleanCash = 0;
      let avgHeat = 0;
      let maxHeat = 0;
      let totalReputation = 0;
      let totalAddiction = 0;
      let totalOffensiveHeat = 0;
      let totalSympathy = 0;
      for (const p of active) {
        totalDirtyCash += p.cash_dirty ?? 0;
        totalCleanCash += p.cash_clean ?? 0;
        const h = p.heat ?? 0;
        avgHeat += h;
        if (h > maxHeat) maxHeat = h;
        totalReputation += p.street_reputation ?? 0;
        totalAddiction += p.addiction_level ?? 0;
        totalOffensiveHeat += p.offensive_heat ?? 0;
        totalSympathy += p.sympathy_score ?? 0;
      }
      if (active.length > 0) {
        avgHeat /= active.length;
        totalReputation /= active.length;
        totalAddiction /= active.length;
        totalOffensiveHeat /= active.length;
      }

      // City distribution
      const cityDistribution: Record<string, number> = {};
      for (const p of players.filter(pp => pp.is_alive)) {
        const c = p.city ?? 'unknown';
        cityDistribution[c] = (cityDistribution[c] ?? 0) + 1;
      }

      // Mode distribution
      const modeDistribution: Record<string, number> = {};
      for (const p of active) {
        const m = p.player_mode ?? 'business';
        modeDistribution[m] = (modeDistribution[m] ?? 0) + 1;
      }

      // Lifestyle distribution
      const lifestyleDistribution: Record<string, number> = {};
      for (const p of active) {
        const l = p.lifestyle_tier ?? 'homeless';
        lifestyleDistribution[l] = (lifestyleDistribution[l] ?? 0) + 1;
      }

      // Market summary
      const avgPrice: Record<string, number> = {};
      const supplyByDrug: Record<string, number> = {};
      const demandByDrug: Record<string, number> = {};
      const marketsByDrug = new Map<string, any[]>();
      for (const m of markets) {
        const arr = marketsByDrug.get(m.drug_type) ?? [];
        arr.push(m);
        marketsByDrug.set(m.drug_type, arr);
      }
      for (const [drug, mrows] of marketsByDrug) {
        avgPrice[drug] = mrows.reduce((a, b) => a + (b.price_modifier ?? 0), 0) / mrows.length;
        supplyByDrug[drug] = mrows.reduce((a, b) => a + (b.daily_supply ?? 0), 0);
        demandByDrug[drug] = mrows.reduce((a, b) => a + (b.daily_demand ?? 0), 0);
      }

      // Crew role distribution
      const crewRoles: Record<string, number> = {};
      for (const c of crew) {
        const role = c.role ?? 'unknown';
        crewRoles[role] = (crewRoles[role] ?? 0) + 1;
      }

      // Org attention summary
      const orgAttentionSummary: Record<string, { players: number; avgAttention: number; tributing: number; protected: number }> = {};
      for (const oa of orgAttention) {
        const name = oa.org_name ?? oa.org_id;
        if (!orgAttentionSummary[name]) orgAttentionSummary[name] = { players: 0, avgAttention: 0, tributing: 0, protected: 0 };
        orgAttentionSummary[name].players++;
        orgAttentionSummary[name].avgAttention += oa.attention_level ?? 0;
        if (oa.tribute_status === 'paying') orgAttentionSummary[name].tributing++;
        if (oa.protection_active) orgAttentionSummary[name].protected++;
      }
      for (const [, v] of Object.entries(orgAttentionSummary)) {
        if (v.players > 0) v.avgAttention = Math.round(v.avgAttention / v.players * 10) / 10;
      }

      // Financial heat summary
      const financialSummary = {
        playersWithHeat: financialHeatRows.length,
        avgFinancialHeat: financialHeatRows.length > 0
          ? Math.round(financialHeatRows.reduce((s: number, r: any) => s + (r.financial_heat ?? 0), 0) / financialHeatRows.length * 10) / 10
          : 0,
        irsInvestigations: financialHeatRows.filter((r: any) => r.irs_investigation_active).length,
        maxFinancialHeat: financialHeatRows.reduce((m: number, r: any) => Math.max(m, r.financial_heat ?? 0), 0),
      };

      // ── NEW: Aggregate inventory across all players ──
      const invByDrug: Record<string, number> = {};
      for (const row of inventory) {
        invByDrug[row.drug_type] = (invByDrug[row.drug_type] ?? 0) + Number(row.total_qty ?? 0);
      }

      // ── NEW: Drug connection tier distribution ──
      const connTierDist: Record<number, number> = {};
      for (const dc of drugConnections) {
        connTierDist[dc.tier ?? 1] = (connTierDist[dc.tier ?? 1] ?? 0) + 1;
      }

      // ── NEW: Asset value by category ──
      const assetsByCategory: Record<string, { count: number; totalValue: number }> = {};
      for (const a of playerAssets) {
        const cat = a.category ?? a.asset_type ?? 'unknown';
        if (!assetsByCategory[cat]) assetsByCategory[cat] = { count: 0, totalValue: 0 };
        assetsByCategory[cat].count++;
        assetsByCategory[cat].totalValue += Number(a.current_value ?? 0);
      }

      // ── NEW: Skill distribution ──
      const skillDist: Record<string, { players: number; avgLevel: number; maxLevel: number }> = {};
      for (const s of playerSkills) {
        if (!skillDist[s.skill_name]) skillDist[s.skill_name] = { players: 0, avgLevel: 0, maxLevel: 0 };
        skillDist[s.skill_name].players++;
        skillDist[s.skill_name].avgLevel += Number(s.level ?? 0);
        skillDist[s.skill_name].maxLevel = Math.max(skillDist[s.skill_name].maxLevel, Number(s.level ?? 0));
      }
      for (const [, v] of Object.entries(skillDist)) {
        if (v.players > 0) v.avgLevel = Math.round(v.avgLevel / v.players * 10) / 10;
      }

      // ── NEW: Territory control summary ──
      const territoryByCity: Record<string, { controllers: number; avgShare: number }> = {};
      for (const t of territoryControl) {
        const c = t.city ?? 'unknown';
        if (!territoryByCity[c]) territoryByCity[c] = { controllers: 0, avgShare: 0 };
        territoryByCity[c].controllers++;
        territoryByCity[c].avgShare += Number(t.market_share ?? 0);
      }
      for (const [, v] of Object.entries(territoryByCity)) {
        if (v.controllers > 0) v.avgShare = Math.round(v.avgShare / v.controllers * 100) / 100;
      }

      this.log('world-snapshot', {
        players: {
          total: players.length,
          active: active.length,
          jailed: jailed.length,
          dead: dead.length,
          onProbation: onProbation.length,
          withParoleOfficer: withPO.length,
          layingLow: layingLow.length,
          inConflicts: withConflicts.length,
          traveling: activeTravel.length,
          totalDirtyCash: Math.round(totalDirtyCash),
          totalCleanCash: Math.round(totalCleanCash),
          avgHeat: Math.round(avgHeat * 10) / 10,
          maxHeat,
          avgReputation: Math.round(totalReputation * 10) / 10,
          avgAddiction: Math.round(totalAddiction * 10) / 10,
          avgOffensiveHeat: Math.round(totalOffensiveHeat * 10) / 10,
          totalSympathy: Math.round(totalSympathy),
          cityDistribution,
          modeDistribution,
          lifestyleDistribution,
        },
        inventory: {
          totalUnitsByDrug: invByDrug,
          playersWithInventory: new Set(inventory.map((i: any) => i.player_id)).size,
          stashedDrugEntries: stashedInventory.length,
          stashedCashTotal: propertyCash.reduce((s: number, pc: any) => s + (pc.amount ?? 0), 0),
        },
        connections: {
          activeDrugConnections: drugConnections.length,
          tierDistribution: connTierDist,
          avgReliability: drugConnections.length > 0
            ? Math.round(drugConnections.reduce((s: number, c: any) => s + (c.reliability ?? 0), 0) / drugConnections.length)
            : 0,
          unifiedConnections: unifiedConnections.length,
          connectionsByType: unifiedConnections.reduce((acc: Record<string, number>, c: any) => {
            acc[c.connection_type ?? 'unknown'] = (acc[c.connection_type ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
          pendingOffers: connectionOffers.length,
          totalConnectionMemories: connectionMemoryCount.reduce((s: number, r: any) => s + (r.memory_count ?? 0), 0),
        },
        assets: {
          totalOwned: playerAssets.length,
          byCategory: assetsByCategory,
          totalValue: playerAssets.reduce((s: number, a: any) => s + (a.current_value ?? 0), 0),
        },
        skills: skillDist,
        factions: {
          totalEntries: factionStandings.length,
          avgStanding: factionStandings.length > 0
            ? Math.round(factionStandings.reduce((s: number, f: any) => s + (f.standing ?? 0), 0) / factionStandings.length)
            : 0,
        },
        economy: {
          marketRows: markets.length,
          avgPriceModByDrug: avgPrice,
          totalSupplyByDrug: supplyByDrug,
          totalDemandByDrug: demandByDrug,
          activeCityEvents: cityEvents.length,
          cityEventsBySeverity: cityEvents.reduce((acc: Record<string, number>, e: any) => {
            acc[e.severity ?? 'unknown'] = (acc[e.severity ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
          cityEventDetails: cityEvents.map((e: any) => ({
            city: e.city, type: e.event_type, severity: e.severity, title: e.title,
            priceMod: e.price_modifier ?? null, heatMod: e.heat_modifier ?? null, demandMod: e.demand_modifier ?? null,
          })),
          territory: territoryByCity,
          spotReputationOutliers: spotReputations.length,
          recentTransactions: {
            totalEntries: recentTransactions.length,
            byType: recentTransactions.reduce((acc: Record<string, number>, t: any) => {
              acc[t.transaction_type ?? 'unknown'] = (acc[t.transaction_type ?? 'unknown'] ?? 0) + Number(t.cnt ?? 0); return acc;
            }, {}),
            totalVolume: recentTransactions.reduce((s: number, t: any) => s + Number(t.total_qty ?? 0), 0),
            totalValue: recentTransactions.reduce((s: number, t: any) => s + Number(t.total_value ?? 0), 0),
          },
          pillStamps: pillStamps.length,
        },
        law: {
          activeCopCases: copCases.count,
          avgCaseStrength: Math.round(copCases.avgStrength * 10) / 10,
          highestCaseStrength: Math.round(copCases.highestStrength * 10) / 10,
          activePrisonCases: prisonCases.length,
          prisonCasesByStage: prisonCases.reduce((acc: Record<string, number>, c: any) => {
            acc[c.stage ?? 'unknown'] = (acc[c.stage ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
          federalTaskForces: federalTaskForces.length,
          federalAvgStrength: federalTaskForces.length > 0
            ? Math.round(federalTaskForces.reduce((s: number, f: any) => s + (f.case_strength ?? 0), 0) / federalTaskForces.length * 10) / 10
            : 0,
          activeWitnesses: activeWitnesses.length,
          avgTestimonyStrength: activeWitnesses.length > 0
            ? Math.round(activeWitnesses.reduce((s: number, w: any) => s + (w.testimony_strength ?? 0), 0) / activeWitnesses.length * 10) / 10
            : 0,
          financialInvestigation: financialSummary,
        },
        crimeNetwork: {
          activeOrgs: organizations.length,
          orgsByType: organizations.reduce((acc: Record<string, number>, o: any) => {
            acc[o.org_type ?? 'unknown'] = (acc[o.org_type ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
          orgDetails: organizations.map((o: any) => ({
            name: o.name, city: o.city, type: o.org_type, supply: o.supply_level, demand: o.demand_level,
          })),
          playerOrgAttention: orgAttentionSummary,
          dispositionBreakdown: orgAttention.reduce((acc: Record<string, number>, oa: any) => {
            acc[oa.disposition ?? 'unknown'] = (acc[oa.disposition ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
          tradePatterns: orgTradePatterns.length,
        },
        endgame: {
          federalTaskForces: federalTaskForces.length,
          federalDetails: federalTaskForces.map((f: any) => ({
            id: f.id, target: f.target_player_id, strength: f.case_strength, financialEvidence: f.financial_evidence,
          })),
          activeBounties: activeBounties.length,
          totalBountyValue: activeBounties.reduce((s: number, b: any) => s + (b.bounty_amount ?? 0), 0),
          bountyDetails: activeBounties.map((b: any) => ({
            target: b.target_player_id, amount: b.bounty_amount, source: b.source_type, status: b.status,
          })),
          activeCartelWars: activeCartelWars.length,
          cartelWarCities: activeCartelWars.flatMap((w: any) => {
            try { return JSON.parse(w.affected_cities ?? '[]'); } catch { return []; }
          }),
          activeCartelTributes: cartelTributes.length,
          delinquentTributes: cartelTributes.filter((t: any) => t.status === 'delinquent').length,
          totalTributeDebt: cartelTributes.reduce((s: number, t: any) => s + (t.debt ?? 0), 0),
        },
        espionage: {
          activeInformants: activeInformants.length,
          activeConflicts: activeConflicts.length,
          conflictsByStatus: activeConflicts.reduce((acc: Record<string, number>, c: any) => {
            acc[c.status ?? 'unknown'] = (acc[c.status ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
          conflictDetails: activeConflicts.map((c: any) => ({
            aggressor: c.aggressor_id, defender: c.defender_id, status: c.status, ringDiff: c.ring_diff,
          })),
        },
        crew: {
          totalActive: crew.length,
          roleDistribution: crewRoles,
          crewEvents: crewEvents.length,
          crewEventsByType: crewEvents.reduce((acc: Record<string, number>, e: any) => {
            acc[e.event_type ?? 'unknown'] = (acc[e.event_type ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
        },
        girlfriends: {
          activeRelationships: playerGirlfriends.length,
          activeEvents: girlfriendEvents.length,
          eventsByType: girlfriendEvents.reduce((acc: Record<string, number>, e: any) => {
            acc[e.event_type ?? 'unknown'] = (acc[e.event_type ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
        },
        venues: {
          totalActive: venues.length,
          venuesByCity: venues.reduce((acc: Record<string, number>, v: any) => {
            acc[v.city ?? 'unknown'] = (acc[v.city ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
          playerOwned: venues.filter((v: any) => v.player_id).length,
        },
        housing: {
          activeHotelStays: activeHotels.length,
          activeRentDebts: rentDebts.length,
          totalRentDebt: rentDebts.reduce((s: number, d: any) => s + (d.amount ?? 0), 0),
          activeProductionJobs: productionJobs.length,
          productionByDrug: productionJobs.reduce((acc: Record<string, number>, j: any) => {
            acc[j.drug_type ?? 'unknown'] = (acc[j.drug_type ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
        },
        shipping: {
          inTransit: activeShipping.length,
          byMethod: activeShipping.reduce((acc: Record<string, number>, s: any) => {
            acc[s.method ?? 'unknown'] = (acc[s.method ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
        },
        hits: {
          active: activeHits.length,
          byStatus: activeHits.reduce((acc: Record<string, number>, h: any) => {
            acc[h.status ?? 'unknown'] = (acc[h.status ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
          totalValue: activeHits.reduce((s: number, h: any) => s + (h.price ?? 0), 0),
        },
        subordinates: {
          pendingOrders: subordinateOrders.length,
          byType: subordinateOrders.reduce((acc: Record<string, number>, o: any) => {
            acc[o.order_type ?? 'unknown'] = (acc[o.order_type ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
        },
        debts: {
          activeDebts: playerDebts.length,
          totalOwed: playerDebts.reduce((s: number, d: any) => s + (d.remaining_amount ?? 0), 0),
        },
        prison: {
          activeInmates: prisonInmates.length,
          inmateDetails: prisonInmates.map((i: any) => ({
            playerId: i.player_id, facility: i.facility_name, type: i.facility_type,
            daysServed: i.total_days_served, goodTime: Math.floor(i.good_time_earned ?? 0),
            commissary: i.commissary_balance,
          })),
        },
        intel: {
          activeStreetIntel: streetIntel.length,
          byCategory: streetIntel.reduce((acc: Record<string, number>, i: any) => {
            acc[i.intel_category ?? 'unknown'] = (acc[i.intel_category ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
        },
        relationships: {
          total: playerRelationships.length,
          byType: playerRelationships.reduce((acc: Record<string, number>, r: any) => {
            acc[r.relationship_type ?? 'unknown'] = (acc[r.relationship_type ?? 'unknown'] ?? 0) + 1; return acc;
          }, {}),
        },
        communications: {
          unreadMessages: phoneUnread.reduce((s: number, m: any) => s + (m.unread ?? 0), 0),
          playersWithUnread: phoneUnread.length,
        },
        cityHeats: {
          entries: cityHeats.length,
          byCity: cityHeats.reduce((acc: Record<string, { players: number; avgHeat: number }>, h: any) => {
            const c = h.city ?? 'unknown';
            if (!acc[c]) acc[c] = { players: 0, avgHeat: 0 };
            acc[c].players++;
            acc[c].avgHeat += Number(h.heat ?? 0);
            return acc;
          }, {}),
        },
        tickCounterTotals: { ...this.tickCounters },
      });

      // Finalize city heat averages
      // (logged inline above — averages computed from accumulated sums)
    } catch (err: any) {
      this.writeErrors++;
      if (this.writeErrors <= 5) {
        console.error(`[SimLogger] captureWorldSnapshot failed: ${err.message}`);
      }
    }
  }
}

/** Singleton sim logger instance. */
export const simLogger = new SimLogger();

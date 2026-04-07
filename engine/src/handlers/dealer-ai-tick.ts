/**
 * Dealer AI Tick — strategic intelligence for AI dealers and NPC rivals.
 *
 * Runs every 30 ticks (~15 min). Makes AI dealers behave like real competitors:
 *   - Analyze market conditions (saturation, prices, player dominance)
 *   - Adjust strategy (undercut dominant player, move to better city, form alliances)
 *   - Territorial defense (respond when territory is threatened)
 *   - Inter-dealer dynamics (rivalry, cooperation, supply chains)
 *   - City-specific behavior via LLM-generated flavor
 *
 * The economy is the ceiling — demand pools (~$7M/day across 9 cities) are finite.
 * AI dealers compete for the same pie as human players.
 *
 * Called from lifecycle tick every 30 ticks.
 */

import { query as rawQuery, execute } from '../db/sqlite.js';
import * as Q from '../db/queries.js';
import { CITIES, DRUG_TYPES, DEMAND_POOLS, CITY_SELL_PRICES } from '../config/game.js';
import type { City, Drug } from '../config/game.js';
import { analyzeDominance, applyAntagonism } from '../engine/dealer-antagonism.js';

// ════════════════════════════════════════════════════════════
// CONFIG
// ════════════════════════════════════════════════════════════

/** Max AI dealers to process per tick (performance cap) */
const MAX_DEALERS_PER_TICK = 20;  // raised from 10 — rivals must react faster

/** Chance an AI dealer considers a strategic pivot per tick */
const STRATEGY_REVIEW_CHANCE = 0.40;  // raised from 0.20 — avg review ~18 min (was ~75 min)

/** Chance of inter-dealer interaction (alliance/rivalry) per tick */
const INTER_DEALER_CHANCE = 0.15;  // raised from 0.10

/** Minimum ticks between strategic actions for same dealer */
const MIN_ACTION_INTERVAL_TICKS = 10;  // reduced from 20 — faster reactions

// City-specific dealer behavior profiles
const CITY_DEALER_PROFILES: Record<string, {
  aggression: number;     // 0-1, how territorial
  cooperation: number;    // 0-1, likelihood of alliances
  mobility: number;       // 0-1, willingness to travel
  sophistication: number; // 0-1, smart vs brute force
  flavor: string;         // 90s city flavor for LLM prompts
}> = {
  amsterdam:   { aggression: 0.3, cooperation: 0.7, mobility: 0.5, sophistication: 0.9, flavor: 'European sophistication, coffee shop culture, ecstasy labs, global connections' },
  medellin:    { aggression: 0.9, cooperation: 0.4, mobility: 0.3, sophistication: 0.6, flavor: 'Cartel loyalty, extreme violence, cocaine kingpin culture, bribes over bullets if possible' },
  tijuana:     { aggression: 0.8, cooperation: 0.3, mobility: 0.4, sophistication: 0.5, flavor: 'Border hustle, Arellano-Félix enforcement, tunnel networks, ruthless efficiency' },
  miami:       { aggression: 0.6, cooperation: 0.5, mobility: 0.6, sophistication: 0.7, flavor: 'Flashy lifestyle, Cuban connections, port city imports, cocaine cowboys legacy' },
  houston:     { aggression: 0.5, cooperation: 0.6, mobility: 0.7, sophistication: 0.5, flavor: 'Border proximity, sprawl anonymity, truck stop distribution, oil money laundering' },
  new_york:    { aggression: 0.7, cooperation: 0.4, mobility: 0.3, sophistication: 0.8, flavor: 'Five boroughs turf, bodega networks, subway dead drops, Giuliani-era pressure' },
  chicago:     { aggression: 0.8, cooperation: 0.5, mobility: 0.4, sophistication: 0.5, flavor: 'Gang sets control blocks, Midwest clearing house, cold-weather indoor trade' },
  los_angeles: { aggression: 0.6, cooperation: 0.5, mobility: 0.7, sophistication: 0.6, flavor: 'Rave scene MDMA, Crip/Blood territories, highway distribution, Hollywood money' },
  detroit:     { aggression: 0.9, cooperation: 0.3, mobility: 0.2, sophistication: 0.4, flavor: 'Desperate streets, abandoned buildings as stash houses, BMF territory, highest margins lowest volume' },
};

// ════════════════════════════════════════════════════════════
// MAIN TICK
// ════════════════════════════════════════════════════════════

/** Tracks dealer actions during this tick for logging */
const dealerTickLog = {
  aiDealersProcessed: 0,
  aiDealerActions: {} as Record<string, number>,
  interDealerEvents: [] as string[],
  significantEvents: [] as string[],
};

function resetDealerTickLog() {
  dealerTickLog.aiDealersProcessed = 0;
  dealerTickLog.aiDealerActions = {};
  dealerTickLog.interDealerEvents = [];
  dealerTickLog.significantEvents = [];
}

export async function processDealerAiTick(): Promise<void> {
  resetDealerTickLog();

  // 1. Analyze player dominance and apply antagonism
  const reports = await analyzeDominance();
  if (reports.length > 0) {
    await applyAntagonism(reports);
    for (const r of reports) {
      if ((r as any).tier && (r as any).tier >= 3) {
        dealerTickLog.significantEvents.push(`dominance tier ${(r as any).tier} in ${(r as any).city}`);
      }
    }
  }

  // 2. Process AI dealer strategic decisions
  await processAIDealerStrategy();

  // 3. Inter-dealer dynamics (AI dealers compete with each other organically)
  await processInterDealerDynamics();

  // Summary log
  const actionParts = Object.entries(dealerTickLog.aiDealerActions)
    .map(([type, count]) => `${count} ${type}`)
    .join(', ');
  const interPart = dealerTickLog.interDealerEvents.length > 0 ? ` | inter-dealer: ${dealerTickLog.interDealerEvents.join(', ')}` : '';
  const sigPart = dealerTickLog.significantEvents.length > 0 ? ` | ${dealerTickLog.significantEvents.join(', ')}` : '';
  console.log(`[dealer-ai] ${dealerTickLog.aiDealersProcessed} AI dealers acted: ${actionParts || 'none'}${interPart}${sigPart}`);
}

// ════════════════════════════════════════════════════════════
// AI DEALER STRATEGY
// ════════════════════════════════════════════════════════════

async function processAIDealerStrategy(): Promise<void> {
  // Get active AI dealers
  const dealers = await rawQuery<any>(
    `SELECT id, COALESCE(street_name, username) AS player_name, city, cash_dirty, cash_clean,
            street_reputation, heat, ai_state
     FROM players
     WHERE is_ai_dealer = 1 AND is_alive = 1 AND status = 'active'
     ORDER BY RANDOM()
     LIMIT ?`,
    [MAX_DEALERS_PER_TICK]
  );

  for (const dealer of dealers) {
    const state = dealer.ai_state ? JSON.parse(dealer.ai_state) : {};

    // Skip if acted recently
    const lastAction = state.last_strategic_action ?? 0;
    if (Date.now() - lastAction < MIN_ACTION_INTERVAL_TICKS * 30_000) continue;

    // Only review strategy sometimes (not every tick)
    if (Math.random() > STRATEGY_REVIEW_CHANCE) continue;

    const profile = CITY_DEALER_PROFILES[dealer.city] ?? CITY_DEALER_PROFILES.new_york;
    const action = await decideStrategicAction(dealer, state, profile);

    if (action) {
      await executeStrategicAction(dealer, action, state);
      state.last_strategic_action = Date.now();
      await rawQuery(
        `UPDATE players SET ai_state = ? WHERE id = ?`,
        [JSON.stringify(state), dealer.id]
      );
      dealerTickLog.aiDealersProcessed++;
      dealerTickLog.aiDealerActions[action.type] = (dealerTickLog.aiDealerActions[action.type] ?? 0) + 1;
      if (action.type === 'escalate' || action.type === 'relocate') {
        dealerTickLog.significantEvents.push(`${dealer.player_name} ${action.type} in ${dealer.city}`);
      }
    }
  }
}

interface StrategicAction {
  type: 'undercut' | 'expand' | 'relocate' | 'escalate' | 'defend' | 'poach_crew' | 'pursue_girlfriend';
  target?: string;
  city?: string;
  drug?: string;
  detail: string;
}

async function decideStrategicAction(
  dealer: any,
  state: any,
  profile: typeof CITY_DEALER_PROFILES[string],
): Promise<StrategicAction | null> {
  const city = dealer.city as City;
  const drugFocus = state.drug_focus ?? state.persona?.primary_drug ?? 'cocaine';

  // Check if we have an antagonism target
  if (state.antagonism_target) {
    // Aggressive cities: escalate, others: undercut
    if (profile.aggression > 0.7 && Math.random() < profile.aggression) {
      return {
        type: 'escalate',
        target: state.antagonism_target,
        drug: state.antagonism_drug ?? drugFocus,
        detail: `Escalating against dominant player in ${city}`,
      };
    }
    return {
      type: 'undercut',
      target: state.antagonism_target,
      drug: state.antagonism_drug ?? drugFocus,
      detail: `Undercutting dominant player's prices in ${city}`,
    };
  }

  // Check market opportunity — find best city to sell in
  const markets = await rawQuery<any>(
    `SELECT city, drug_type, price_modifier, saturation
     FROM city_market_state
     WHERE drug_type = ?
     ORDER BY price_modifier DESC
     LIMIT 3`,
    [drugFocus]
  );

  // If another city has much better prices and we're mobile enough
  if (markets.length > 0 && markets[0].city !== city && profile.mobility > 0.5) {
    const bestCity = markets[0];
    if (bestCity.price_modifier > 1.15) {
      return {
        type: 'relocate',
        city: bestCity.city,
        drug: drugFocus,
        detail: `Prices ${Math.round((bestCity.price_modifier - 1) * 100)}% higher in ${bestCity.city}`,
      };
    }
  }

  // Territorial expansion if aggressive
  if (profile.aggression > 0.5 && Math.random() < profile.aggression * 0.3) {
    return {
      type: 'expand',
      drug: drugFocus,
      detail: `Expanding territory in ${city}`,
    };
  }

  // Try to poach crew from weaker dealers
  if (profile.sophistication > 0.6 && Math.random() < 0.05) {
    return {
      type: 'poach_crew',
      detail: `Looking to recruit from the pool in ${city}`,
    };
  }

  // Try to pursue a girlfriend (10% chance, only if no GF)
  if (!state.has_girlfriend && Math.random() < 0.10) {
    return {
      type: 'pursue_girlfriend',
      detail: `Looking for a girlfriend in ${city}`,
    };
  }

  return null;
}

async function executeStrategicAction(dealer: any, action: StrategicAction, state: any): Promise<void> {
  switch (action.type) {
    case 'undercut': {
      // AI dealers use the SAME undercut logic as human players
      const drug = action.drug ?? 'cocaine';
      try {
        const { executeUndercutMarket } = await import('../engine/offensive-actions.js');
        await executeUndercutMarket(dealer.id, drug, dealer.city, 'subtle');
      } catch { /* best-effort */ }
      break;
    }

    case 'expand': {
      // Claim a new spot via territory_control
      const spots = await Q.getSpotsByCity(dealer.city);
      const existing = await rawQuery<any>(
        `SELECT spot_id FROM territory_control WHERE agent_id = ?`,
        [dealer.id]
      );
      const controlledIds = new Set(existing.map((r: any) => r.spot_id));
      const available = spots.filter(s => !controlledIds.has(s.id) && s.status === 'active');
      if (available.length > 0) {
        const target = available[Math.floor(Math.random() * available.length)];
        const control = 15 + Math.floor(Math.random() * 20); // 15-34%
        await Q.createTerritoryControl({
          agent_id: dealer.id,
          spot_id: target.id,
          control_pct: control,
          status: 'active' as any,
        });
      }
      break;
    }

    case 'relocate': {
      // AI dealer decides to move cities for better opportunity
      if (action.city && action.city !== dealer.city) {
        // Create travel record (same as player travel)
        const travelTime = 12 + Math.floor(Math.random() * 12); // 12-24 ticks
        await Q.updatePlayer(dealer.id, { city: action.city });
        state.relocated_from = dealer.city;
        state.relocated_at = Date.now();
      }
      break;
    }

    case 'escalate': {
      // AI dealers use the SAME offensive actions as human players
      // This ensures 1:1 game balance — same consequences, same risks
      if (action.target) {
        try {
          const { executeIntimidatePlayer } = await import('../engine/offensive-actions.js');
          await executeIntimidatePlayer(dealer.id, action.target);
        } catch { /* best-effort */ }
      }
      break;
    }

    case 'defend': {
      // Boost own territory control
      const territories = await rawQuery<any>(
        `SELECT id, control_pct FROM territory_control WHERE agent_id = ?`,
        [dealer.id]
      );
      for (const tc of territories) {
        if (tc.control_pct < 50) {
          await rawQuery(
            `UPDATE territory_control SET control_pct = MIN(60, control_pct + 5) WHERE id = ?`,
            [tc.id]
          );
        }
      }
      break;
    }

    case 'poach_crew': {
      // Hire from the pool (similar to player hiring)
      const available = await rawQuery<any>(
        `SELECT id FROM agents
         WHERE city = ? AND agent_type = 'crew_member' AND status = 'active'
         AND primary_player_id IS NULL
         LIMIT 1`,
        [dealer.city]
      );
      if (available.length > 0) {
        await rawQuery(
          `UPDATE agents SET primary_player_id = ? WHERE id = ?`,
          [dealer.id, available[0].id]
        );
      }
      break;
    }

    case 'pursue_girlfriend': {
      // Find available girlfriends in this city that match dealer's tier
      try {
        const gfs = await Q.getAvailableGirlfriends(dealer.city);
        if (gfs.length > 0) {
          // Pick a random one
          const target = gfs[Math.floor(Math.random() * gfs.length)];
          // Set her as dating_npc
          await Q.updateAgent(target.id, {
            availability_status: 'dating_npc',
            dating_agent_id: dealer.id,
            primary_player_id: dealer.id,
          } as any);
          state.has_girlfriend = true;
          state.girlfriend_agent_id = target.id;
        }
      } catch { /* best-effort */ }
      break;
    }
  }
}

// All competition comes from crime_boss agents and AI dealer players
// using the same offensive action routes as human players.

// ════════════════════════════════════════════════════════════
// INTER-DEALER DYNAMICS
// ════════════════════════════════════════════════════════════

async function processInterDealerDynamics(): Promise<void> {
  if (Math.random() > INTER_DEALER_CHANCE) return;

  // Find pairs of AI dealers in the same city
  const pairs = await rawQuery<any>(
    `SELECT p1.id AS dealer1_id, COALESCE(p1.street_name, p1.username) AS dealer1_name, p1.city,
            p2.id AS dealer2_id, COALESCE(p2.street_name, p2.username) AS dealer2_name,
            p1.ai_state AS state1, p2.ai_state AS state2
     FROM players p1
     JOIN players p2 ON p1.city = p2.city AND p1.id < p2.id
     WHERE p1.is_ai_dealer = 1 AND p2.is_ai_dealer = 1
       AND p1.is_alive = 1 AND p2.is_alive = 1
       AND p1.status = 'active' AND p2.status = 'active'
     ORDER BY RANDOM()
     LIMIT 3`,
    []
  );

  for (const pair of pairs) {
    const state1 = pair.state1 ? JSON.parse(pair.state1) : {};
    const state2 = pair.state2 ? JSON.parse(pair.state2) : {};
    const drug1 = state1.drug_focus ?? state1.persona?.primary_drug ?? 'cocaine';
    const drug2 = state2.drug_focus ?? state2.persona?.primary_drug ?? 'cocaine';
    const profile = CITY_DEALER_PROFILES[pair.city] ?? CITY_DEALER_PROFILES.new_york;

    // Same drug = rivalry, different drug = potential cooperation
    if (drug1 === drug2) {
      // Rivalry — compete for the same market
      if (Math.random() < profile.aggression * 0.3) {
        // Territorial dispute: one steals from the other
        const aggressor = Math.random() > 0.5 ? pair.dealer1_id : pair.dealer2_id;
        const victim = aggressor === pair.dealer1_id ? pair.dealer2_id : pair.dealer1_id;

        const victimTerritories = await rawQuery<any>(
          `SELECT id, control_pct FROM territory_control WHERE agent_id = ? AND control_pct > 5 LIMIT 1`,
          [victim]
        );
        if (victimTerritories.length > 0) {
          const tc = victimTerritories[0];
          const stolen = Math.min(tc.control_pct, 5 + Math.floor(Math.random() * 10));
          await rawQuery(
            `UPDATE territory_control SET control_pct = control_pct - ? WHERE id = ?`,
            [stolen, tc.id]
          );
          dealerTickLog.interDealerEvents.push(`rivalry (territory theft) in ${pair.city}`);

          // Create intel about the conflict
          try {
            const players = await rawQuery<any>(
              `SELECT id FROM players WHERE city = ? AND is_ai_dealer = 0 AND is_alive = 1 AND status = 'active'`,
              [pair.city]
            );
            for (const p of players) {
              if (Math.random() > 0.30) continue; // 30% hear about it
              await Q.createIntel({
                player_id: p.id,
                intel_category: 'people_movement',
                intel_type: 'dealer_conflict',
                city: pair.city,
                title: 'Dealers beefing on the block',
                detail: `Word is ${pair.dealer1_name} and ${pair.dealer2_name} are fighting over ${drug1} territory. Could be an opening.`,
                data: JSON.stringify({ dealer1: pair.dealer1_id, dealer2: pair.dealer2_id, drug: drug1 }),
                source_ring: 'street',
                accuracy: 0.7 + Math.random() * 0.2,
                modifier_value: null,
                expires_at: new Date(Date.now() + 12 * 3600_000), // 12h
              });
            }
          } catch { /* intel is best-effort */ }
        }
      }
    } else {
      // Different drugs = potential cooperation
      if (Math.random() < profile.cooperation * 0.2) {
        // Form a temporary alliance — share territory
        // Mark each other as allies in state
        state1.allies = state1.allies ?? [];
        state2.allies = state2.allies ?? [];
        if (!state1.allies.includes(pair.dealer2_id)) {
          state1.allies.push(pair.dealer2_id);
          state1.alliance_formed = Date.now();
        }
        if (!state2.allies.includes(pair.dealer1_id)) {
          state2.allies.push(pair.dealer1_id);
          state2.alliance_formed = Date.now();
        }

        await rawQuery(
          `UPDATE players SET ai_state = ? WHERE id = ?`,
          [JSON.stringify(state1), pair.dealer1_id]
        );
        await rawQuery(
          `UPDATE players SET ai_state = ? WHERE id = ?`,
          [JSON.stringify(state2), pair.dealer2_id]
        );
        dealerTickLog.interDealerEvents.push(`alliance formed in ${pair.city}`);

        // Create intel for nearby players
        try {
          const players = await rawQuery<any>(
            `SELECT id FROM players WHERE city = ? AND is_ai_dealer = 0 AND is_alive = 1 AND status = 'active'`,
            [pair.city]
          );
          for (const p of players) {
            if (Math.random() > 0.20) continue; // 20% hear about it
            await Q.createIntel({
              player_id: p.id,
              intel_category: 'people_movement',
              intel_type: 'dealer_alliance',
              city: pair.city,
              title: 'Two dealers linking up',
              detail: `Heard ${pair.dealer1_name} and ${pair.dealer2_name} are working together now. ${pair.dealer1_name} handles ${drug1}, ${pair.dealer2_name} handles ${drug2}. Harder to move in on either.`,
              data: JSON.stringify({ dealer1: pair.dealer1_id, dealer2: pair.dealer2_id }),
              source_ring: 'street',
              accuracy: 0.6 + Math.random() * 0.3,
              modifier_value: null,
              expires_at: new Date(Date.now() + 24 * 3600_000), // 24h
            });
          }
        } catch { /* intel is best-effort */ }
      }
    }
  }
}

/**
 * Synthetic Player AI — a simple state machine that plays the game.
 *
 * NOT LLM-powered. This exercises all game systems by making rational
 * buy/sell/travel decisions based on player state. Used by the simulation
 * harness to stress-test the world simulation.
 *
 * Strategy profiles:
 *   aggressive — buys big, sells fast, takes risks, doesn't travel much
 *   cautious   — buys small, sells slow, lays low early, manages addiction
 *   traveler   — focuses on arbitrage, moves between cities frequently
 *
 * Core rules:
 *   1. If in jail → post bail if affordable
 *   2. If dead → idle
 *   3. If addiction > 60 → dump inventory fast, stop buying
 *   4. If heat > 60 → lay low
 *   5. If heat > 40 → consider traveling to cool off
 *   6. If has inventory → sell at best spot
 *   7. If no inventory and has cash → buy (capped to avoid addiction)
 *   8. Every ~20 ticks → travel for arbitrage
 *   9. Explore for new spots if few known
 *  10. If enough cash → buy an asset
 */

import { CITIES, DRUGS, CITY_SELL_PRICES } from '../config/game.js';
import type { City, Drug } from '../config/game.js';
import type { Player, PlayerInventory, DrugConnection, Spot } from '../db/models.js';
// planning-engine imports removed — getNextFallbackAction/advancePlanStep/setNotebookInAiState were deprecated, rest unused

export interface PlayerAction {
  type:
    | 'buy' | 'sell' | 'travel' | 'bail' | 'buy_asset' | 'explore' | 'idle' | 'message' | 'approach'
    | 'sell_asset' | 'upgrade_lifestyle' | 'hire_lawyer' | 'snitch'
    | 'hire_crew' | 'buy_venue' | 'ship_drugs' | 'order_hit'
    | 'delegate' | 'cancel_delegation'
    | 'prison_buy_protection' | 'prison_buy_commissary' | 'prison_make_connection'
    | 'produce' | 'scout_talent' | 'transfer_cash' | 'transfer_inventory'
    | 'girlfriend_pursue' | 'girlfriend_breakup'
    | 'bail_boss' | 'call_for_help' | 'respond_to_help'
    | 'pay_companion' | 'direct_companion'
    | 'bribe_cop' | 'eat' | 'rest' | 'use_drugs' | 'manual_launder'
    | 'lay_low'
    | 'toggle_mode' | 'check_rehab' | 'check_into_hotel' | 'set_property_role'
    | 'source_buy' | 'smuggle_return' | 'buy_passport' | 'visit_lab'
    | 'girlfriend_gift' | 'girlfriend_mission'
    | 'order_subordinate' | 'address_grievance'
    | 'pay_rent_debt' | 'move_into_property'
    | 'stash_drugs' | 'designate_home_stash' | 'go_home'
    | 'go_to_venue' | 'send_sms' | 'accept_offer'
    | 'house_companion'
    | 'deploy_companion' | 'recall_companion' | 'set_companion_authority'
    | 'wu_launder' | 'set_companion_housing';
  details: Record<string, any>;
}

export type PlayerStrategy = 'aggressive' | 'cautious' | 'traveler' | 'volume' | 'underground' | 'steady';

interface PlayerContext {
  player: Player;
  inventory: PlayerInventory[];
  connections: DrugConnection[];
  spots: Spot[];
  tickNumber: number;
  strategy?: PlayerStrategy;
  aiState?: any;  // ai_state JSON for notebook-aware fallback
  cityHeats?: Record<string, number>;  // per-city heat map for smart travel
  hasLawyer?: boolean;       // whether player currently has a lawyer
  hasCrew?: boolean;         // whether player has crew members
  crew?: any[];              // crew member details for role-aware hiring
  hasActiveCase?: boolean;   // whether player has pending court case
  isImprisoned?: boolean;    // serving sentence vs awaiting trial
  activeCaseBailAmount?: number;  // actual bail amount from case
  activeCaseBailType?: string;    // 'ror' | 'cash' | 'denied'
  activeCaseBailPosted?: boolean; // whether bail has been posted
  robberyCount?: number;          // recent robbery count for protection decisions
}

const STRATEGY_PARAMS: Record<PlayerStrategy, {
  buyBudgetPct: number;     // % of dirty cash to spend on product
  maxInventory: number;     // Don't hold more than this (addiction safety)
  heatLayLow: number;       // Heat threshold to stop all activity
  heatTravelCool: number;   // Heat threshold to consider traveling
  travelCoolChance: number; // Probability to travel when heat > threshold
  travelInterval: number;   // Ticks between arbitrage travel
  addictionPanic: number;   // Addiction level to start dumping inventory
  exploreThreshold: number; // Need at least this many spots before comfortable
  assetThreshold: number;   // Cash needed before considering asset purchase
  lawyerHeatThreshold: number; // Heat level to consider hiring a lawyer
  crewThreshold: number;    // Cash needed before hiring crew
  venueThreshold: number;   // Cash needed before buying a venue
}> = {
  aggressive: {
    buyBudgetPct: 0.5,
    maxInventory: 400,    // Stay under 500 addiction threshold
    heatLayLow: 35,
    heatTravelCool: 25,
    travelCoolChance: 0.2,
    travelInterval: 30,
    addictionPanic: 50,
    exploreThreshold: 2,
    assetThreshold: 50000,
    lawyerHeatThreshold: 50,
    crewThreshold: 10000,
    venueThreshold: 50000,
  },
  cautious: {
    buyBudgetPct: 0.25,
    maxInventory: 200,    // Well under addiction threshold
    heatLayLow: 25,
    heatTravelCool: 15,
    travelCoolChance: 0.4,
    travelInterval: 15,
    addictionPanic: 30,
    exploreThreshold: 4,
    assetThreshold: 30000,
    lawyerHeatThreshold: 25,
    crewThreshold: 15000,
    venueThreshold: 60000,
  },
  traveler: {
    buyBudgetPct: 0.4,
    maxInventory: 350,
    heatLayLow: 30,
    heatTravelCool: 20,
    travelCoolChance: 0.5,
    travelInterval: 10,
    addictionPanic: 40,
    exploreThreshold: 2,
    assetThreshold: 40000,
    lawyerHeatThreshold: 35,
    crewThreshold: 12000,
    venueThreshold: 55000,
  },
  volume: {
    buyBudgetPct: 0.45,
    maxInventory: 350,
    heatLayLow: 28,
    heatTravelCool: 18,
    travelCoolChance: 0.35,
    travelInterval: 15,
    addictionPanic: 45,
    exploreThreshold: 3,
    assetThreshold: 35000,
    lawyerHeatThreshold: 40,
    crewThreshold: 10000,
    venueThreshold: 45000,
  },
  underground: {
    buyBudgetPct: 0.2,
    maxInventory: 150,
    heatLayLow: 20,
    heatTravelCool: 12,
    travelCoolChance: 0.5,
    travelInterval: 12,
    addictionPanic: 25,
    exploreThreshold: 4,
    assetThreshold: 25000,
    lawyerHeatThreshold: 20,
    crewThreshold: 8000,
    venueThreshold: 40000,
  },
  steady: {
    buyBudgetPct: 0.3,
    maxInventory: 250,
    heatLayLow: 28,
    heatTravelCool: 18,
    travelCoolChance: 0.3,
    travelInterval: 20,
    addictionPanic: 35,
    exploreThreshold: 3,
    assetThreshold: 40000,
    lawyerHeatThreshold: 35,
    crewThreshold: 12000,
    venueThreshold: 50000,
  },
};

/**
 * Decide what a synthetic player should do this tick.
 */
export function makePlayerDecision(ctx: PlayerContext): PlayerAction {
  const { player, inventory, connections, spots, tickNumber } = ctx;
  const strategy = ctx.strategy ?? 'aggressive';
  // Merge trait-driven fallback params over strategy defaults (AI dealers get unique behavior)
  const baseParams = STRATEGY_PARAMS[strategy] ?? STRATEGY_PARAMS['cautious'];
  const params = ctx.aiState?.fallbackParams
    ? { ...baseParams, ...ctx.aiState.fallbackParams }
    : baseParams;

  // Companion travel guard — companions at low authority can't travel independently
  // (boss auto-brings them via companion auto-follow in the travel executor)
  const isCompanionFB = !!((player as any).player_role === 'companion' || (player as any).boss_player_id || ctx.aiState?.bossPlayerId);

  // In prison (serving sentence) — different from in_jail awaiting trial
  if (player.status === 'in_prison' || ctx.isImprisoned) {
    // Buy protection if we can afford it and don't have it
    if (player.cash_dirty >= 50) {
      if (Math.random() < 0.3) {
        return { type: 'prison_buy_protection', details: {} };
      }
    }
    // Try to make connections in prison (networking)
    if (Math.random() < 0.2) {
      return { type: 'prison_make_connection', details: {} };
    }
    // Buy commissary items
    if (player.cash_dirty >= 10 && Math.random() < 0.15) {
      return { type: 'prison_buy_commissary', details: { item: 'cigarettes' } };
    }
    return { type: 'idle', details: { reason: 'serving_time' } };
  }

  // In jail? Try to post bail
  if (player.status === 'in_jail') {
    const totalCash = player.cash_dirty + player.cash_clean;
    const bailAmount = ctx.activeCaseBailAmount ?? 5000;
    const bailDenied = ctx.activeCaseBailType === 'denied';
    const alreadyPosted = ctx.activeCaseBailPosted ?? false;

    if (!bailDenied && !alreadyPosted && totalCash >= bailAmount) {
      return { type: 'bail', details: { amount: bailAmount } };
    }
    // Call for help if can't afford bail
    if (!bailDenied && !alreadyPosted && totalCash < bailAmount && Math.random() < 0.25) {
      return { type: 'call_for_help', details: { help_type: 'bail', amount_needed: bailAmount - totalCash } };
    }
    // Consider snitching to reduce sentence (desperate move)
    if (totalCash < bailAmount && Math.random() < 0.15) {
      return { type: 'snitch', details: {} };
    }
    // Prison activities while waiting
    if (totalCash >= 50 && Math.random() < 0.3) {
      return { type: 'prison_buy_protection', details: {} };
    }
    return { type: 'idle', details: { reason: 'in_jail_no_money' } };
  }

  // Dead? Nothing to do
  if (player.status === 'dead' || !player.is_alive) {
    return { type: 'idle', details: { reason: 'dead' } };
  }

  // Legacy notebook fallback removed — strategic notebook v2 uses observations, not steps.
  // The LLM now decides all actions; rule-based fallback below is the safety net.

  const totalInventory = inventory.reduce((sum, i) => sum + i.quantity, 0);
  const totalCash = player.cash_dirty + player.cash_clean;

  // Addiction panic — dump inventory fast, stop buying
  if (player.addiction_level >= params.addictionPanic && totalInventory > 0 && spots.length > 0) {
    const bestItem = inventory.sort((a, b) => b.quantity - a.quantity)[0];
    const spot = spots[Math.floor(Math.random() * spots.length)];
    const sellQty = Math.min(bestItem.quantity, spot.max_sell_per_visit);
    return {
      type: 'sell',
      details: {
        drug_type: bestItem.drug_type,
        quantity: sellQty,
        spot_id: spot.id,
        inventory_id: bestItem.id,
        reason: 'addiction_panic',
      },
    };
  }

  // Legal defense — hire a lawyer if heat is rising and we don't have one
  if (!ctx.hasLawyer && player.heat >= params.lawyerHeatThreshold && totalCash >= 5000 && Math.random() < 0.4) {
    return { type: 'hire_lawyer', details: { tier: totalCash >= 20000 ? 2 : 1 } };
  }

  // Heat > layLow → stop activity, let heat decay
  if (player.heat >= params.heatLayLow) {
    // But if we have inventory, still try to sell (carefully)
    if (totalInventory > 0 && spots.length > 0 && Math.random() < 0.3) {
      const bestItem = inventory.sort((a, b) => b.quantity - a.quantity)[0];
      const spot = spots[Math.floor(Math.random() * spots.length)];
      const sellQty = Math.min(bestItem.quantity, spot.max_sell_per_visit);
      return {
        type: 'sell',
        details: {
          drug_type: bestItem.drug_type,
          quantity: sellQty,
          spot_id: spot.id,
          inventory_id: bestItem.id,
          reason: 'selling_while_hot',
        },
      };
    }
    return { type: 'idle', details: { reason: 'laying_low', heat: player.heat } };
  }

  // Heat > travelCool → consider traveling to a city where heat is lowest
  if (!isCompanionFB && player.heat >= params.heatTravelCool && Math.random() < params.travelCoolChance) {
    const safeCities = CITIES.filter(c => c !== player.city);
    // Pick city with lowest heat (from cityHeats context, or random if unavailable)
    const cityHeatMap: Record<string, number> = (ctx as any).cityHeats ?? {};
    const destination = safeCities.sort((a, b) =>
      (cityHeatMap[a] ?? 0) - (cityHeatMap[b] ?? 0)
    )[0] ?? safeCities[0];
    return {
      type: 'travel',
      details: { destination, method: 'drive', reason: 'cooling_off' },
    };
  }

  // Hire crew — context-aware with role selection based on threats
  const crewCount = ctx.crew?.length ?? 0;
  const robberyCount = ctx.robberyCount ?? 0; // recent robbery count
  // Lower rep threshold if being robbed (even new players need protection)
  const repOk = player.street_reputation >= 10 || (robberyCount >= 2 && player.street_reputation >= 5);
  if (crewCount < 6 && totalCash >= Math.min(params.crewThreshold, robberyCount >= 2 ? 500 : params.crewThreshold) && repOk) {
    // Higher chance when: being robbed (50%), no crew (25%), heat rising + no crew (40%), or growing (10%)
    let hireChance: number;
    if (robberyCount >= 2 && crewCount === 0) {
      hireChance = 0.60; // urgent — getting robbed with no protection
    } else if (crewCount === 0) {
      hireChance = player.heat >= 30 ? 0.40 : 0.25;
    } else if (robberyCount >= 2 && crewCount < 3) {
      hireChance = 0.40; // stack crew after robberies
    } else {
      hireChance = crewCount < 3 ? 0.15 : 0.10;
    }

    if (Math.random() < hireChance) {
      const existingRoles = (ctx.crew ?? []).map((c: any) => c.role);
      let role: string;

      // Priority 1: Muscle if being robbed or carrying value
      if (!existingRoles.includes('muscle') && (robberyCount >= 1 || totalCash > 5000 || totalInventory > 100)) {
        role = 'muscle';
      // Priority 2: Lookout if heat is building
      } else if (!existingRoles.includes('lookout') && player.heat >= 15) {
        role = 'lookout';
      // Priority 3: Runner for operations
      } else if (!existingRoles.includes('runner')) {
        role = 'runner';
      // Priority 4: Fill remaining roles
      } else {
        const available = ['muscle', 'runner', 'lookout', 'fixer'].filter(r => !existingRoles.includes(r));
        role = available.length > 0 ? available[Math.floor(Math.random() * available.length)] : 'muscle';
      }
      return { type: 'hire_crew', details: { role } };
    }
  }

  // Ship drugs instead of traveling with them (safer at scale)
  if (totalInventory > 100 && totalCash >= 500 && Math.random() < 0.2) {
    const bestItem = inventory.sort((a, b) => b.quantity - a.quantity)[0];
    const otherCities = CITIES.filter(c => c !== player.city);
    const dest = otherCities[Math.floor(Math.random() * otherCities.length)];
    const methods: Array<'usps' | 'fedex' | 'courier'> = ['usps', 'fedex', 'courier'];
    return {
      type: 'ship_drugs',
      details: {
        drug_type: bestItem.drug_type,
        quantity: Math.min(bestItem.quantity, 100),
        to_city: dest,
        method: methods[Math.floor(Math.random() * methods.length)],
      },
    };
  }

  // Has inventory → try to sell
  if (totalInventory > 0 && spots.length > 0) {
    const bestItem = inventory.sort((a, b) => b.quantity - a.quantity)[0];
    // Pick the best spot (highest demand multiplier)
    const spot = spots.sort((a, b) => b.demand_multiplier - a.demand_multiplier)[0];
    const sellQty = Math.min(bestItem.quantity, spot.max_sell_per_visit);
    return {
      type: 'sell',
      details: {
        drug_type: bestItem.drug_type,
        quantity: sellQty,
        spot_id: spot.id,
        inventory_id: bestItem.id,
      },
    };
  }

  // No inventory, has cash → buy (but cap to avoid addiction)
  // Only consider connections in the player's current city that are off cooldown
  const COOLDOWN_MINS: Record<number, number> = { 1: 240, 2: 180, 3: 120, 4: 90, 5: 60 };
  const now = Date.now();
  const localConnections = connections.filter(c => {
    if (c.city !== player.city) return false;
    if (c.last_transaction) {
      const cdMs = (COOLDOWN_MINS[c.tier] ?? 240) * 60 * 1000;
      if (now - new Date(c.last_transaction).getTime() < cdMs) return false;
    }
    return true;
  });
  if (totalInventory === 0 && totalCash >= 500 && localConnections.length > 0) {
    // Pick best connection (highest tier = cheapest)
    const conn = localConnections.sort((a, b) => b.tier - a.tier)[0];
    const budget = Math.floor(player.cash_dirty * params.buyBudgetPct);
    const drugConfig = DRUGS[conn.drug_type as keyof typeof DRUGS];
    if (drugConfig && budget > 0) {
      const tiers = drugConfig.buy_price;
      const pricePerUnit = tiers[conn.tier as keyof typeof tiers] ?? tiers[1 as keyof typeof tiers] ?? 100;
      let quantity = Math.max(1, Math.floor(budget / pricePerUnit));

      // Cap quantity to stay under maxInventory (addiction safety)
      quantity = Math.min(quantity, params.maxInventory);

      return {
        type: 'buy',
        details: {
          connection_id: conn.id,
          drug_type: conn.drug_type,
          quantity,
          city: conn.city,
        },
      };
    }
  }

  // If no local connections and no inventory, travel to a city where we have connections
  if (!isCompanionFB && totalInventory === 0 && localConnections.length === 0 && connections.length > 0) {
    const connCities = [...new Set(connections.map(c => c.city))].filter(c => c !== player.city);
    if (connCities.length > 0) {
      const destination = connCities[Math.floor(Math.random() * connCities.length)];
      return {
        type: 'travel',
        details: { destination, method: 'drive', reason: 'return_to_supplier' },
      };
    }
  }

  // Periodic travel for arbitrage — use random chance instead of tick modulo
  // (tick modulo was broken because tickNumber is global harness tick, not per-player action count)
  if (!isCompanionFB && Math.random() < (1 / params.travelInterval) && totalCash >= 1000 && totalInventory > 0) {
    const otherCities = CITIES.filter(c => c !== player.city);
    // Traveler strategy: pick city with best sell price for our drug focus
    const destination = otherCities[Math.floor(Math.random() * otherCities.length)];
    return {
      type: 'travel',
      details: {
        destination,
        method: totalCash >= 5000 ? 'fly' : 'drive',
        reason: 'arbitrage',
      },
    };
  }

  // Production — make drugs if we have cash, rep, and low inventory
  if (totalCash >= 5000 && player.street_reputation >= 40 && totalInventory < 50 && Math.random() < 0.1) {
    const producible: Array<'ghb' | 'ketamine' | 'benzos' | 'steroids'> = ['ghb', 'ketamine', 'benzos', 'steroids'];
    return {
      type: 'produce',
      details: {
        drug_type: producible[Math.floor(Math.random() * producible.length)],
        quantity: 20,
      },
    };
  }

  // Stranded rescue: no inventory, no local connections, has cash → explore to find connections
  if (totalInventory === 0 && localConnections.length === 0 && connections.length === 0 && totalCash >= 100) {
    return { type: 'explore', details: { city: player.city } };
  }

  // Explore for new spots if we have few
  if (spots.length < params.exploreThreshold && Math.random() < 0.3) {
    return { type: 'explore', details: { city: player.city } };
  }

  // Approach another player if sociability allows (loaded traits via aiState)
  if (ctx.aiState?.persona?.traits?.sociability > 30) {
    const sociability = ctx.aiState.persona.traits.sociability ?? 50;
    if (Math.random() < sociability / 100) {
      // Try approach — details will be filled in by executor using getApproachablePlayers
      return {
        type: 'approach',
        details: { city: player.city, auto_intent: true },
      };
    }
  }

  // Order a hit on a rival (high-rep, high-cash players only)
  if (totalCash >= 25000 && player.street_reputation >= 50 && Math.random() < 0.03) {
    return { type: 'order_hit', details: { tier: 'standard' } };
  }

  // Buy a venue (major investment, high rep required)
  if (totalCash >= params.venueThreshold && player.street_reputation >= 30 && Math.random() < 0.05) {
    const venueTypes = ['nightclub', 'bar', 'warehouse', 'restaurant'];
    return {
      type: 'buy_venue',
      details: {
        venue_type: venueTypes[Math.floor(Math.random() * venueTypes.length)],
        city: player.city,
      },
    };
  }

  // If enough cash, buy an asset
  if (totalCash >= params.assetThreshold && Math.random() < 0.1) {
    return {
      type: 'buy_asset',
      details: { budget: Math.floor(totalCash * 0.2) },
    };
  }

  // Pursue a girlfriend (social, low priority)
  if (player.street_reputation >= 15 && Math.random() < 0.05) {
    return { type: 'girlfriend_pursue', details: {} };
  }

  // Transfer cash to a nearby player (very low priority)
  if (totalCash >= 2000 && Math.random() < 0.02) {
    return { type: 'transfer_cash', details: { amount: Math.floor(totalCash * 0.1), city: player.city } };
  }

  return { type: 'idle', details: { reason: 'waiting' } };
}

/**
 * Format a player action for logging.
 */
export function formatAction(action: PlayerAction): string {
  switch (action.type) {
    case 'buy':
      return `buying ${action.details.quantity} ${action.details.drug_type} from connection`;
    case 'sell': {
      const reason = action.details.reason ? ` (${action.details.reason})` : '';
      return `selling ${action.details.quantity} ${action.details.drug_type} at spot${reason}`;
    }
    case 'travel':
      return `traveling to ${action.details.destination} (${action.details.reason})`;
    case 'bail':
      return `posting bail ($${action.details.amount})`;
    case 'buy_asset':
      return `buying asset (budget $${action.details.budget})`;
    case 'explore':
      return `exploring ${action.details.city} for spots`;
    case 'idle':
      return `idle (${action.details.reason})`;
    case 'message':
      return `sending message to ${action.details.target}`;
    case 'approach':
      return `approaching ${action.details.target_name ?? 'a dealer'} (${action.details.intent ?? 'auto'})`;
    case 'sell_asset':
      return `selling asset`;
    case 'upgrade_lifestyle':
      return `upgrading lifestyle`;
    case 'hire_lawyer':
      return `hiring lawyer (tier ${action.details.tier})`;
    case 'snitch':
      return `snitching (desperate)`;
    case 'hire_crew':
      return `hiring crew (${action.details.role})`;
    case 'buy_venue':
      return `buying ${action.details.venue_type} in ${action.details.city}`;
    case 'ship_drugs':
      return `shipping ${action.details.quantity} ${action.details.drug_type} to ${action.details.to_city} via ${action.details.method}`;
    case 'order_hit':
      return `ordering hit (${action.details.tier})`;
    case 'delegate':
      return `delegating task to crew`;
    case 'cancel_delegation':
      return `canceling delegation`;
    case 'prison_buy_protection':
      return `buying protection in prison`;
    case 'prison_buy_commissary':
      return `buying commissary (${action.details.item})`;
    case 'prison_make_connection':
      return `making prison connection`;
    case 'produce':
      return `producing ${action.details.quantity} ${action.details.drug_type}`;
    case 'scout_talent':
      return `scouting talent`;
    case 'transfer_cash':
      return `transferring $${action.details.amount}`;
    case 'transfer_inventory':
      return `transferring inventory`;
    case 'girlfriend_pursue':
      return `pursuing girlfriend`;
    case 'girlfriend_breakup':
      return `breaking up with girlfriend`;
    case 'pay_companion':
      return `paying companion $${action.details.amount}`;
    case 'direct_companion':
      return `directing companion: ${action.details.directive_type}`;
    case 'toggle_mode':
      return `toggling to ${action.details.mode ?? 'other'} mode`;
    case 'check_rehab':
      return `checking into rehab`;
    case 'set_property_role':
      return `setting property role: ${action.details.role ?? 'unknown'}`;
    case 'source_buy':
      return `buying from source in ${action.details.city ?? '?'}`;
    case 'smuggle_return':
      return `smuggling back to US`;
    case 'buy_passport':
      return `buying passport`;
    case 'visit_lab':
      return `visiting lab`;
    case 'girlfriend_gift':
      return `gifting girlfriend`;
    case 'girlfriend_mission':
      return `sending girlfriend on mission`;
    case 'order_subordinate':
      return `ordering subordinate: ${action.details.order_type ?? '?'}`;
    case 'address_grievance':
      return `addressing crew grievance`;
    case 'pay_rent_debt':
      return `paying rent debt`;
    case 'move_into_property':
      return `moving into property`;
    case 'lay_low':
      return `laying low`;
    case 'deploy_companion':
      return `deploying companion to ${action.details.destination ?? '?'}`;
    case 'recall_companion':
      return `recalling companion`;
    case 'set_companion_authority':
      return `promoting companion to authority ${action.details.level ?? '?'}`;
    default:
      return `unknown action`;
  }
}

/**
 * Branch Builder — generates follow-up branching paths for the LLM prompt.
 *
 * After the LLM picks an action, this shows 2-4 follow-up plays with
 * projected consequences (cost, heat, risk, timing).
 *
 * Constraints:
 *   - Max 3 follow-up steps per path
 *   - Max 4 paths per action (A/B/C/D)
 *   - Every step includes projected consequences
 *   - Only shows paths that are actually executable
 */

import type { BranchingPath, PlanStep } from './types.js';
import { CITY_SELL_PRICES, CITIES } from '../config/game.js';
import type { City, Drug } from '../config/game.js';
import { CONNECTION_COOLDOWN } from '../config/economy.js';

/**
 * Build branching paths for a specific action given current state.
 * Returns 0-4 paths with consequences.
 */
export function buildBranchingPaths(
  action: string,
  state: any,
  _persona: any,
): BranchingPath[] {
  const { player, inventory, connections, spots, crew } = state;
  const totalInventory = inventory?.reduce((s: any, i: any) => s + i.quantity, 0) ?? 0;
  const totalCash = (player?.cash_dirty ?? 0) + (player?.cash_clean ?? 0);
  const cityHeat = state.currentCityHeat ?? player?.heat ?? 0;
  const ownedVenues = state.ownedVenues?.length ?? 0;
  const paths: BranchingPath[] = [];
  const now = Date.now();

  // Helper: check if a connection is off cooldown
  const isReady = (c: any) => {
    if (!c.last_transaction) return true;
    const cooldownMs = (CONNECTION_COOLDOWN.base_minutes[c.tier as keyof typeof CONNECTION_COOLDOWN.base_minutes] ?? 240) * 60 * 1000;
    return now - new Date(c.last_transaction).getTime() >= cooldownMs;
  };

  const localConns = connections?.filter((c: any) => c.city === player?.city && c.status !== 'burned') ?? [];
  const readyConns = localConns.filter(isReady);

  switch (action) {
    case 'sell': {
      // A) Restock — if connection ready
      if (readyConns.length > 0 && totalCash > 500) {
        const conn = readyConns[0];
        paths.push({
          id: 'A',
          label: 'Restock from connection',
          description: `Buy from ${conn.agent_name ?? conn.drug_type} (tier ${conn.tier}, ready now) → rebuild inventory → sell again`,
          steps: [
            step('buy', 'Restock inventory', 'pending'),
            step('sell', 'Sell restocked product', 'pending'),
          ],
        });
      }

      // B) Travel to better market
      const playerDrug = _persona?.drug as Drug;
      const hereRange = CITY_SELL_PRICES[player?.city as City]?.[playerDrug];
      const hereMid = hereRange ? (hereRange[0] + hereRange[1]) / 2 : 0;
      let bestCity = '', bestMid = 0;
      for (const c of CITIES) {
        if (c === player?.city) continue;
        const range = CITY_SELL_PRICES[c as City]?.[playerDrug];
        if (range) {
          const mid = (range[0] + range[1]) / 2;
          if (mid > bestMid) { bestMid = mid; bestCity = c; }
        }
      }
      if (bestCity && bestMid > hereMid * 1.2) {
        const priceDiff = Math.round(((bestMid - hereMid) / hereMid) * 100);
        paths.push({
          id: 'B',
          label: `Travel to ${bestCity} for +${priceDiff}% margins`,
          description: `${playerDrug} sells for $${Math.round(bestMid)} in ${bestCity} vs $${Math.round(hereMid)} here. Heat decays during travel.`,
          steps: [
            step('travel', `Travel to ${bestCity}`, 'pending'),
            step('sell', `Sell at better prices in ${bestCity}`, 'pending'),
          ],
        });
      }

      // C) Launder — if venue available
      if (ownedVenues > 0 && player?.cash_dirty > 5000) {
        paths.push({
          id: 'C',
          label: 'Launder dirty cash through venue',
          description: `Convert dirty cash to clean → buy visible assets → climb leaderboard`,
          steps: [
            step('manual_launder', 'Launder cash through venue', 'pending'),
            step('buy_asset', 'Buy visible assets with clean cash', 'pending'),
          ],
        });
      }

      // D) Lay low — if heat building
      if (cityHeat >= 35) {
        paths.push({
          id: 'D',
          label: 'Lay low and let heat decay',
          description: `Heat at ${cityHeat.toFixed(0)} — cool off before next deal. Heat decays ~${cityHeat >= 80 ? '0.3' : cityHeat >= 50 ? '0.5' : '0.8'}/tick.`,
          steps: [
            step('lay_low', 'Lay low to reduce heat', 'pending'),
          ],
        });
      }
      break;
    }

    case 'buy': {
      // A) Sell at best spot
      if (spots?.length > 0) {
        paths.push({
          id: 'A',
          label: 'Sell at best spot',
          description: `You have ${spots.length} spot(s). Sell product for immediate revenue.`,
          steps: [
            step('sell', 'Sell at best available spot', 'pending'),
          ],
        });
      }

      // B) Travel to higher-paying market
      const drug = _persona?.drug as Drug;
      let bestTravel = '', bestPrice = 0;
      for (const c of CITIES) {
        if (c === player?.city) continue;
        const range = CITY_SELL_PRICES[c as City]?.[drug];
        if (range) {
          const mid = (range[0] + range[1]) / 2;
          if (mid > bestPrice) { bestPrice = mid; bestTravel = c; }
        }
      }
      if (bestTravel) {
        paths.push({
          id: 'B',
          label: `Travel to ${bestTravel} for better margins`,
          description: `${drug} pays $${Math.round(bestPrice)} in ${bestTravel}. Travel + sell = max profit.`,
          steps: [
            step('travel', `Travel to ${bestTravel}`, 'pending'),
            step('sell', 'Sell at destination', 'pending'),
          ],
        });
      }

      // C) Stash and build — if low heat
      if (cityHeat < 30 && ownedVenues === 0 && totalCash > 5000) {
        paths.push({
          id: 'C',
          label: 'Build infrastructure — buy a venue',
          description: `Low heat, good cash. Get a venue for laundering → convert dirty cash → climb leaderboard.`,
          steps: [
            step('buy_venue', 'Buy a venue for laundering', 'pending'),
            step('manual_launder', 'Start laundering cash', 'pending'),
          ],
        });
      }
      break;
    }

    case 'buy_venue': {
      // A) Launder → buy assets
      paths.push({
        id: 'A',
        label: 'Start laundering immediately',
        description: `Convert dirty cash to clean → buy visible assets → climb the leaderboard`,
        steps: [
          step('manual_launder', 'Launder cash through new venue', 'pending'),
          step('buy_asset', 'Buy visible asset with clean cash', 'pending'),
        ],
      });

      // B) Hire money handler
      if ((!crew || crew.length === 0) && totalCash > 1000) {
        paths.push({
          id: 'B',
          label: 'Hire crew for the venue',
          description: `Get a money handler to automate laundering, or muscle for protection.`,
          steps: [
            step('hire_crew', 'Hire a crew member', 'pending'),
          ],
        });
      }
      break;
    }

    case 'hire_crew': {
      // A) Hire second role
      if (totalCash > 1500) {
        paths.push({
          id: 'A',
          label: 'Hire another crew member',
          description: `Double up on protection or get a different role (muscle, lookout, runner).`,
          steps: [
            step('hire_crew', 'Hire second crew member', 'pending'),
          ],
        });
      }

      // B) Delegate
      if (totalInventory > 0) {
        paths.push({
          id: 'B',
          label: 'Put crew to work selling',
          description: `Delegate product to crew for automatic sales. You focus on buying.`,
          steps: [
            step('delegate', 'Delegate selling to crew', 'pending'),
          ],
        });
      }

      // C) Lay low with protection
      if (cityHeat >= 30) {
        paths.push({
          id: 'C',
          label: 'Lay low — now you have protection',
          description: `Let heat decay while crew protects you. Safer position than before.`,
          steps: [
            step('lay_low', 'Lay low with crew protection', 'pending'),
          ],
        });
      }
      break;
    }

    case 'travel': {
      // A) Sell at destination
      paths.push({
        id: 'A',
        label: 'Sell at destination',
        description: `Arrive and sell inventory at new market prices.`,
        steps: [
          step('sell', 'Sell at destination', 'pending'),
        ],
      });

      // B) Scout connections
      paths.push({
        id: 'B',
        label: 'Find new connections at destination',
        description: `New city = new suppliers. Better prices long-term.`,
        steps: [
          step('explore', 'Scout the new city', 'pending'),
          step('approach', 'Find a new connection', 'pending'),
        ],
      });
      break;
    }

    case 'transfer_cash': {
      // A) Give companion own place — unlocks connections + crew hiring for the org
      if (state.companionState?.housing_source === 'with_boss') {
        paths.push({
          id: 'A',
          label: 'Give companion their own place',
          description: `Own place unlocks finding connections for the org and hiring crew. Different city = even stronger discovery.`,
          steps: [
            step('set_companion_housing', 'Set up companion with own place', 'pending'),
            step('set_companion_authority', 'Promote to authority 2 for crew hiring', 'pending'),
          ],
        });
      }

      // B) Deploy companion to another city (if already has own place)
      if (state.companionState?.housing_source === 'own_property' && (state.companionState?.authorityLevel ?? 0) >= 2) {
        paths.push({
          id: 'B',
          label: 'Deploy companion to another city',
          description: `Companion in a different city finds connections faster — expands the org's reach.`,
          steps: [
            step('deploy_companion', 'Deploy to another city', 'pending'),
          ],
        });
      }
      break;
    }

    case 'set_companion_housing': {
      // After giving companion own place, next steps
      paths.push({
        id: 'A',
        label: 'Fund companion to start dealing',
        description: `Give them cash to buy product — they sell and you get your cut.`,
        steps: [
          step('transfer_cash', 'Fund companion with startup cash', 'pending'),
          step('set_companion_authority', 'Promote authority for more autonomy', 'pending'),
        ],
      });
      if ((state.companionState?.authorityLevel ?? 0) >= 3) {
        paths.push({
          id: 'B',
          label: 'Send companion to another city',
          description: `Different city = strongest connection discovery for the org.`,
          steps: [
            step('deploy_companion', 'Deploy to expand org reach', 'pending'),
          ],
        });
      }
      break;
    }

    case 'manual_launder': {
      // A) Buy assets
      if (player?.cash_clean > 1000) {
        paths.push({
          id: 'A',
          label: 'Buy visible assets',
          description: `Convert clean cash to leaderboard-counting assets.`,
          steps: [
            step('buy_asset', 'Buy a visible asset', 'pending'),
          ],
        });
      }

      // B) Restock
      if (readyConns.length > 0 && totalInventory === 0) {
        paths.push({
          id: 'B',
          label: 'Restock inventory',
          description: `Laundered your cash, now re-up on product.`,
          steps: [
            step('buy', 'Buy from connection', 'pending'),
          ],
        });
      }
      break;
    }

    case 'ship_drugs': {
      // A) Travel to destination to sell
      paths.push({
        id: 'A',
        label: 'Travel to destination and sell',
        description: `Go where you shipped the product. Sell at destination prices.`,
        steps: [
          step('travel', 'Travel to destination', 'pending'),
          step('sell', 'Sell shipped product', 'pending'),
        ],
      });

      // B) Restock locally
      if (readyConns.length > 0 && totalCash > 500) {
        paths.push({
          id: 'B',
          label: 'Restock locally while product ships',
          description: `Buy more product while the shipment is in transit.`,
          steps: [
            step('buy', 'Buy from local connection', 'pending'),
          ],
        });
      }
      break;
    }

    case 'buy_passport': {
      // A) Source buy
      paths.push({
        id: 'A',
        label: 'Travel to source country and buy cheap',
        description: `Passport unlocks Amsterdam/Medellin/Tijuana. Buy at source prices, sell at demand cities.`,
        steps: [
          step('travel', 'Travel to source country', 'pending'),
          step('source_buy', 'Buy at source prices', 'pending'),
        ],
      });
      break;
    }

    case 'delegate': {
      // A) Buy more product to keep crew supplied
      if (readyConns.length > 0 && totalCash > 500) {
        paths.push({
          id: 'A',
          label: 'Restock — keep crew supplied',
          description: `Crew is working. Buy more product so they don't run dry.`,
          steps: [
            step('buy', 'Buy from connection', 'pending'),
          ],
        });
      }

      // B) Hire more crew
      if (totalCash > 1000) {
        paths.push({
          id: 'B',
          label: 'Hire another crew member',
          description: `More crew = more sales capacity + better protection.`,
          steps: [
            step('hire_crew', 'Hire crew member', 'pending'),
          ],
        });
      }

      // C) Lay low
      if (cityHeat >= 15) {
        paths.push({
          id: 'C',
          label: 'Lay low while crew works',
          description: `Let crew handle sales while your heat decays. Smart play.`,
          steps: [
            step('lay_low', 'Lay low and let heat decay', 'pending'),
          ],
        });
      }
      break;
    }

    case 'lay_low': {
      // A) Sell when heat drops
      if (totalInventory > 0 && spots?.length > 0) {
        paths.push({
          id: 'A',
          label: 'Sell once heat cools',
          description: `Heat decaying. Once it drops, sell your ${totalInventory} units.`,
          steps: [
            step('sell', 'Sell inventory', 'pending'),
          ],
        });
      }

      // B) Restock while cooling off
      if (readyConns.length > 0 && totalInventory === 0 && totalCash > 500) {
        paths.push({
          id: 'B',
          label: 'Restock while heat decays',
          description: `Buying doesn't generate heat. Restock now, sell later.`,
          steps: [
            step('buy', 'Restock from connection', 'pending'),
          ],
        });
      }

      // C) Travel to fresh city
      if (cityHeat >= 30) {
        paths.push({
          id: 'C',
          label: 'Travel to a fresh city',
          description: `Leave the heat behind. Start clean somewhere else.`,
          steps: [
            step('travel', 'Travel to lower-heat city', 'pending'),
          ],
        });
      }
      break;
    }

    case 'buy_asset': {
      // A) Launder more
      if (ownedVenues > 0 && player?.cash_dirty > 5000) {
        paths.push({
          id: 'A',
          label: 'Launder more dirty cash',
          description: `Convert more dirty cash to clean → buy another asset → climb leaderboard.`,
          steps: [
            step('manual_launder', 'Launder through venue', 'pending'),
            step('buy_asset', 'Buy another asset', 'pending'),
          ],
        });
      }

      // B) Restock
      if (readyConns.length > 0 && totalInventory === 0 && totalCash > 500) {
        paths.push({
          id: 'B',
          label: 'Get back to dealing',
          description: `Asset bought. Now restock and keep the money flowing.`,
          steps: [
            step('buy', 'Buy from connection', 'pending'),
          ],
        });
      }
      break;
    }

    default:
      // No branching paths for this action
      break;
  }

  return paths.slice(0, 4);
}

/**
 * Format branching paths as lettered options for the LLM prompt.
 */
export function formatBranchesForPrompt(
  action: string,
  paths: BranchingPath[],
): string {
  if (paths.length === 0) return '';

  const lines: string[] = [];
  lines.push('=== AFTER YOUR ACTION ===');
  lines.push(`If you ${action.toUpperCase()}, here are your follow-up plays:`);

  for (const path of paths) {
    lines.push(`  ${path.id}) ${path.label}`);
    lines.push(`     ${path.description}`);
    if (path.steps.length > 0) {
      const stepStr = path.steps.map(s => s.label).join(' → ');
      lines.push(`     Steps: ${stepStr}`);
    }
  }

  lines.push('');
  lines.push('Pick a path (A/B/C/D) after choosing your action, or ignore to act without a plan.');

  return lines.join('\n');
}

// ── Helper ──

function step(action: string, label: string, status: 'pending' | 'completed' = 'pending'): PlanStep {
  return { action, label, status };
}

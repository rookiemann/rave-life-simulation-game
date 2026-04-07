/**
 * Realistic Action Executor — extracts action logic from routes/actions.ts
 * into callable functions (no HTTP). Preserves ALL game mechanics:
 *
 *   - Ripoff checks (connection unreliability)
 *   - Flake checks (shorted quantities)
 *   - Heat surcharges (15%+ above heat 50, refused above 75)
 *   - Bulk discounts (5% at 2x, 10% at 5x)
 *   - Time-of-day pricing (party drugs +50% at night)
 *   - Market saturation modifiers
 *   - Intel modifiers (hot_sell bonus)
 *   - Spot max_sell_per_visit caps
 *   - Connection tier progression (checkIntroductionEligibility)
 *   - Real travel durations (getTravelTime — 3-40 hours)
 *   - Faction standing updates
 *   - Transaction logging
 *   - Energy costs
 */

import { randomUUID } from 'crypto';
import * as Q from '../db/queries.js';
import * as CQ from '../db/connection-queries.js';
import { query as rawQuery, execute as rawExecute } from '../db/sqlite.js';
import {
  DRUGS, DRUG_RISK_HEAT, SELL_HEAT_FACTOR, SELL_HEAT_BASE, DRUG_SELL_HEAT_MULT,
  SOURCE_CITY_HEAT_MULT,
  CITY_SELL_PRICES,
  BULK_DISCOUNTS, HEAT_SURCHARGE, PITFALLS, FACTION,
  getTravelTime, CITIES,
  CREW, VENUES, SHIPPING, HIT, PRISON, getMaxCrewSize,
} from '../config/game.js';
import type { City, Drug, CrewRole, VenueType } from '../config/game.js';
import type { PlayerAction } from './player-ai.js';
import { getTimePriceModifier, getTimePeriod } from '../engine/time-of-day.js';
import { checkIntroductionEligibility } from '../engine/tier-up.js';
import { getHour, isWeekend as clockIsWeekend } from './sim-clock.js';
import { detectSpotOverlap, executeApproach, getApproachablePlayers } from './player-social.js';
import { getSkillLevels, grantActionXP, processSkillTransfer, checkProductionGate } from '../engine/skills.js';
import {
  getBuyDiscount, getSellBoost, getHeatReduction,
  getRipoffReduction, getFlakeReduction, getDiscoveryBoost,
} from '../config/skills.js';
import { buyAssetExec, sellAssetExec, upgradeLifestyleExec } from '../tools/player-actions.js';
import { calculatePlayerRing } from '../engine/ring.js';
import { PRODUCTION_LOCKS, PRODUCTION_TICKS, calculatePurity, COMPANION_SCOUT } from '../config/production.js';
import type { ProducibleDrug } from '../config/production.js';
import { PRODUCTION } from '../config/production.js';
import { getAgentState, setAgentState } from '../db/agent-state.js';
import type { CopState, CopAttitude } from '../db/agent-state.js';
import { VENUES as VENUE_CONFIGS } from '../config/economy.js';
import type { VenueConfig } from '../config/economy.js';
import { simLogger } from './sim-logger.js';

// ── Per-Spot Demand Decay ────────────────────────────────
// Tracks recent sales per spot to reduce demand for subsequent sellers.
// Creates competition incentive: find new spots, travel, or sell P2P.
const spotRecentSales = new Map<string, { count: number; lastSaleMs: number }>();

export function getSpotDemandMod(spotId: string): number {
  const entry = spotRecentSales.get(spotId);
  if (!entry) return 1.0;
  const hoursSince = (Date.now() - entry.lastSaleMs) / 3_600_000;
  // Decay: reset counter if last sale was 4+ hours ago
  if (hoursSince >= 4) {
    spotRecentSales.delete(spotId);
    return 1.0;
  }
  // Each recent sale reduces demand by 10%, floor at 50%
  return Math.max(0.5, 1.0 - (entry.count * 0.10));
}

// ── Fuzzy UUID Helper ────────────────────────────────────
// Safety net for minor ID mismatches. AI path now uses short IDs (C1, S1)
// LLM picks a number from a choice list — IDs are pre-baked in options.
// No fuzzy matching needed. If an ID doesn't match, the action fails cleanly.

// ── Result Types ─────────────────────────────────────────

export interface ActionResult {
  success: boolean;
  action: string;
  revenue: number;       // cash gained (sell) or 0
  spent: number;         // cash spent (buy/bail/fly) or 0
  heatGenerated: number;
  details: Record<string, any>;
}

// ── Main Dispatch ────────────────────────────────────────

/**
 * Execute a player action with full game mechanics.
 * Returns a structured result for tracking.
 */
export async function executeRealisticAction(
  playerId: string,
  action: PlayerAction,
): Promise<ActionResult> {
  switch (action.type) {
    case 'buy':    return executeBuy(playerId, action);
    case 'sell':   return executeSell(playerId, action);
    case 'travel': return executeTravel(playerId, action);
    case 'bail':   return executeBail(playerId);
    case 'explore': return executeExplore(playerId);
    case 'approach': return executeApproachAction(playerId, action);
    case 'buy_asset': return executeBuyAsset(playerId, action);
    case 'sell_asset': return executeSellAsset(playerId, action);
    case 'upgrade_lifestyle': return executeUpgradeLifestyle(playerId, action);
    case 'hire_lawyer': return executeHireLawyer(playerId, action);
    case 'snitch': return executeSnitch(playerId, action);
    case 'hire_crew': return executeHireCrew(playerId, action);
    case 'buy_venue': return executeBuyVenue(playerId, action);
    case 'ship_drugs': return executeShipDrugs(playerId, action);
    case 'order_hit': return executeOrderHit(playerId, action);
    case 'delegate': return executeDelegate(playerId, action);
    case 'cancel_delegation': return executeCancelDelegation(playerId, action);
    case 'prison_buy_protection': return executePrisonBuyProtection(playerId);
    case 'prison_buy_commissary': return executePrisonBuyCommissary(playerId, action);
    case 'prison_make_connection': return executePrisonMakeConnection(playerId);
    case 'produce': return executeProduce(playerId, action);
    case 'scout_talent': return executeScoutTalent(playerId);
    case 'transfer_cash': return executeTransferCash(playerId, action);
    case 'transfer_inventory': return executeTransferInventory(playerId, action);
    case 'girlfriend_pursue': return executeGirlfriendPursue(playerId, action);
    case 'girlfriend_breakup': return executeGirlfriendBreakup(playerId, action);
    case 'bail_boss': return executeBailBoss(playerId, action);
    case 'call_for_help': return executeCallForHelp(playerId, action);
    case 'respond_to_help': return executeRespondToHelp(playerId, action);
    case 'pay_companion': return executePayCompanion(playerId, action);
    case 'direct_companion': return executeDirectCompanion(playerId, action);
    case 'eat':    return { success: true, action: 'eat', revenue: 0, spent: 0, heatGenerated: 0, details: { note: 'food handled by daily food-tick' } }; // no-op — food is auto-deducted
    case 'rest':   return executeRest(playerId);
    case 'use_drugs': return executeUseDrugs(playerId, action);
    case 'bribe_cop': return executeBribeCop(playerId, action);
    case 'manual_launder': return executeManualLaunder(playerId, action);
    case 'wu_launder': return executeWuLaunder(playerId, action);
    case 'go_to_venue': return executeGoToVenue(playerId, action);
    case 'send_sms': return executeSendSms(playerId, action);
    case 'accept_offer': return executeAcceptOffer(playerId, action);
    case 'house_companion': return executeHouseCompanion(playerId, action);
    case 'set_companion_housing': return executeSetCompanionHousing(playerId, action);
    case 'deploy_companion': return executeDeployCompanion(playerId, action);
    case 'recall_companion': return executeRecallCompanion(playerId, action);
    case 'set_companion_authority': return executeSetCompanionAuthority(playerId, action);
    // ── New Phase B action handlers ──────────────────────
    case 'toggle_mode': {
      const p = await Q.getPlayer(playerId);
      const was = (p as any)?.player_mode ?? 'business';
      // Enforce 12-hour cooldown — prevent flip-flopping
      const modeChangedAt = (p as any)?.mode_changed_at ? new Date((p as any).mode_changed_at).getTime() : 0;
      if (Date.now() - modeChangedAt < 12 * 3600_000) {
        return fail('toggle_mode', 'cooldown_active');
      }
      const newMode = was === 'party' ? 'business' : 'party';
      try {
        await rawExecute(`UPDATE players SET player_mode = ?, mode_changed_at = datetime('now') WHERE id = ?`, [newMode, playerId]);
      } catch (err: any) { console.warn('[action-executor] toggle_mode failed:', err.message); }
      try { simLogger.logModeChange({ playerId, oldMode: was, newMode }); } catch {}
      return { success: true, action: 'toggle_mode', revenue: 0, spent: 0, heatGenerated: 0, details: { switched_from: was, mode: newMode } };
    }
    case 'check_into_hotel': {
      const p = await Q.getPlayer(playerId);
      if (!p || !p.is_alive || p.status !== 'active') return fail('check_into_hotel', 'player_unavailable');
      const { HOTEL_RATES } = await import('../config/economy.js');
      const dailyRate = HOTEL_RATES[p.city ?? 'miami'] ?? 30;
      const prepayDays = 3;
      const totalCost = dailyRate * prepayDays;
      const playerCash = p.cash_dirty + p.cash_clean;
      if (playerCash < totalCost) return fail('check_into_hotel', 'insufficient_funds');
      // Deduct dirty first
      const fromDirty = Math.min(p.cash_dirty, totalCost);
      const fromClean = totalCost - fromDirty;
      await Q.adjustCash(playerId, -fromDirty, -fromClean);
      await Q.createHotelStay({ id: randomUUID(), player_id: playerId, city: p.city ?? 'miami', daily_rate: dailyRate, balance_prepaid: totalCost });
      await Q.updatePlayer(playerId, { housing_source: 'hotel' as any, lifestyle_tier: 'crash_pad' as any } as any);
      try { simLogger.logProperty({ type: 'hotel_checkin', playerId, city: p.city ?? 'miami', hotelRate: dailyRate }); } catch {}
      return { success: true, action: 'check_into_hotel', revenue: 0, spent: totalCost, heatGenerated: 0, details: { city: p.city, daily_rate: dailyRate, prepaid_days: prepayDays } };
    }
    case 'check_rehab': {
      const p = await Q.getPlayer(playerId);
      if (!p) return fail('check_rehab', 'player_not_found');
      if ((p.addiction_level ?? 0) <= 25) return fail('check_rehab', 'addiction_already_low');
      if (p.cash_dirty + p.cash_clean < 5000) return fail('check_rehab', 'insufficient_funds');
      try {
        // Deduct from dirty first, remainder from clean
        const fromDirty = Math.min(p.cash_dirty, 5000);
        const fromClean = 5000 - fromDirty;
        await rawQuery(
          'UPDATE players SET addiction_level = MIN(25, addiction_level), cash_dirty = cash_dirty - ?, cash_clean = cash_clean - ? WHERE id = ?',
          [fromDirty, fromClean, playerId],
        );
      } catch (e: any) { return fail('check_rehab', e.message); }
      return { success: true, action: 'check_rehab', revenue: 0, spent: 5000, heatGenerated: 0, details: { new_addiction: 25 } };
    }
    case 'pay_rent_debt': {
      const amount = action.details?.amount ?? 0;
      if (amount <= 0) return fail('pay_rent_debt', 'invalid_amount');
      const rentPlayer = await Q.getPlayer(playerId);
      if (!rentPlayer) return fail('pay_rent_debt', 'player_not_found');
      if ((rentPlayer.cash_dirty ?? 0) < amount) return fail('pay_rent_debt', 'insufficient_funds');
      if ((rentPlayer as any).rent_debt <= 0) return fail('pay_rent_debt', 'no_debt');
      try {
        const result = await rawExecute('UPDATE players SET rent_debt = MAX(0, rent_debt - ?), cash_dirty = cash_dirty - ? WHERE id = ? AND cash_dirty >= ?',
          [amount, amount, playerId, amount]);
        if ((result as any).affectedRows === 0) return fail('pay_rent_debt', 'insufficient_funds');
      } catch (e: any) { return fail('pay_rent_debt', e.message); }
      return { success: true, action: 'pay_rent_debt', revenue: 0, spent: amount, heatGenerated: 0, details: { paid: amount } };
    }
    case 'move_into_property': {
      let assetId = action.details?.asset_id;
      if (!assetId) return fail('move_into_property', 'no_asset');
      const moveAssets = await Q.getPlayerAssets(playerId);
      try {
        const { moveIntoOwnedProperty } = await import('../handlers/cost-of-living-tick.js');
        const result = await moveIntoOwnedProperty(playerId, assetId);
        if (!result.success) return fail('move_into_property', result.error ?? 'failed');
      } catch (e: any) { return fail('move_into_property', e.message); }
      return { success: true, action: 'move_into_property', revenue: 0, spent: 0, heatGenerated: 0, details: { asset_id: assetId } };
    }
    case 'set_property_role': {
      let { asset_id, role } = action.details ?? {};
      // Auto-fill missing params from player's actual assets
      if (!role) role = 'stash_house';
      if (!asset_id) {
        const ownedProps = (await Q.getPlayerAssets(playerId)).filter(a => a.asset_category === 'real_estate' && !a.operational_role);
        if (ownedProps.length > 0) {
          asset_id = ownedProps[0].id;
        } else {
          return { success: true, action: 'idle', revenue: 0, spent: 0, heatGenerated: 0, details: { reason: 'no_property_to_set_role' } };
        }
      }
      const validRoles = ['stash_house', 'safe_house'];
      if (!validRoles.includes(role)) return fail('set_property_role', 'invalid_role');
      // Fuzzy UUID recovery for asset_id
      const allAssets = await Q.getPlayerAssets(playerId);
      const exactAsset = allAssets.find(a => a.id === asset_id);
      try {
        await rawExecute('UPDATE player_assets SET operational_role = ? WHERE id = ? AND player_id = ?', [role, asset_id, playerId]);
      } catch (e: any) { return fail('set_property_role', e.message); }
      return { success: true, action: 'set_property_role', revenue: 0, spent: 0, heatGenerated: 0, details: { asset_id, role } };
    }
    case 'buy_passport': {
      if (!await Q.atomicDeductDirty(playerId, 2000)) return fail('buy_passport', 'insufficient_funds');
      try {
        const aiState = await Q.getPlayerAiState(playerId) ?? {};
        aiState.hasPassport = true;
        await Q.setPlayerAiState(playerId, aiState);
      } catch (e: any) { return fail('buy_passport', e.message); }
      return { success: true, action: 'buy_passport', revenue: 0, spent: 2000, heatGenerated: 0, details: {} };
    }
    case 'source_buy': {
      // Simplified source buy — stores in sourceInventory (ai_state), must smuggle_return to move to player_inventory
      const { drug_type, quantity } = action.details ?? {};
      if (!drug_type || !quantity) return fail('source_buy', 'missing_params');
      const p = await Q.getPlayer(playerId);
      if (!p) return fail('source_buy', 'player_not_found');
      // Passport check — must have passport to buy at source
      const srcAiState = await Q.getPlayerAiState(playerId) ?? {};
      if (!srcAiState.hasPassport) return fail('source_buy', 'no_passport');
      // City check — must be in a source city
      const SOURCE_CITIES = ['amsterdam', 'medellin', 'tijuana'];
      if (!SOURCE_CITIES.includes(p.city ?? '')) return { success: true, action: 'idle', revenue: 0, spent: 0, heatGenerated: 0, details: { reason: 'not_in_source_city' } };
      const drug = DRUGS[drug_type as Drug];
      if (!drug) return fail('source_buy', 'unknown_drug');
      const sourcePrice = (drug.buy_price[4] ?? drug.buy_price[1] ?? 10) * 0.5; // 50% of tier 4
      const cost = sourcePrice * quantity;
      if (!await Q.atomicDeductDirty(playerId, cost)) return fail('source_buy', 'insufficient_funds');
      try {
        // Store in ai_state.sourceInventory — requires smuggle_return to move to regular inventory
        const aiSt = await Q.getPlayerAiState(playerId) ?? {};
        const sourceInv: Record<string, { quantity: number; purity: number; price: number }> = aiSt.sourceInventory ?? {};
        if (sourceInv[drug_type]) {
          sourceInv[drug_type].quantity += quantity;
          sourceInv[drug_type].price = sourcePrice; // update to latest price
        } else {
          sourceInv[drug_type] = { quantity, purity: 85, price: sourcePrice };
        }
        aiSt.sourceInventory = sourceInv;
        await Q.setPlayerAiState(playerId, aiSt);
      } catch (e: any) { return fail('source_buy', e.message); }
      return { success: true, action: 'source_buy', revenue: 0, spent: cost, heatGenerated: 2, details: { drug_type, quantity, price_per_unit: sourcePrice } };
    }
    case 'smuggle_return': {
      // Simplified smuggle — move source inventory to regular inventory with customs risk
      // Must be in a source city to smuggle out
      const smgPlayer = await Q.getPlayer(playerId);
      const SMUGGLE_SOURCE_CITIES = ['amsterdam', 'medellin', 'tijuana'];
      if (!smgPlayer || !SMUGGLE_SOURCE_CITIES.includes(smgPlayer.city ?? '')) {
        return fail('smuggle_return', 'not_in_source_city');
      }
      const interceptChance = 0.15; // 15% customs interception
      if (Math.random() < interceptChance) {
        // Intercepted — lose all source inventory
        try {
          const aiSt = await Q.getPlayerAiState(playerId) ?? {};
          if (aiSt.sourceInventory) {
            aiSt.sourceInventory = {};
            await Q.setPlayerAiState(playerId, aiSt);
          }
        } catch { /* best effort */ }
        return { success: false, action: 'smuggle_return', revenue: 0, spent: 0, heatGenerated: 20, details: { error: 'intercepted_by_customs' } };
      }
      // Success — move source inventory to regular player_inventory
      try {
        const aiSt = await Q.getPlayerAiState(playerId) ?? {};
        const sourceInv: Record<string, { quantity: number; purity: number; price: number }> = aiSt.sourceInventory ?? {};
        let totalSmuggled = 0;
        for (const [drugType, info] of Object.entries(sourceInv)) {
          if (!info || info.quantity <= 0) continue;
          const drugUnit = DRUGS[drugType as Drug]?.unit ?? 'gram';
          await rawExecute(
            `INSERT INTO player_inventory (id, player_id, drug_type, quantity, unit, purity, buy_price_per_unit)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(player_id, drug_type) DO UPDATE SET quantity = quantity + ?, buy_price_per_unit = ?`,
            [randomUUID(), playerId, drugType, info.quantity, drugUnit, info.purity ?? 85, info.price ?? 10, info.quantity, info.price ?? 10],
          );
          totalSmuggled += info.quantity;
        }
        // Clear source inventory
        aiSt.sourceInventory = {};
        await Q.setPlayerAiState(playerId, aiSt);
        if (totalSmuggled === 0) {
          return fail('smuggle_return', 'no_source_inventory');
        }
        return { success: true, action: 'smuggle_return', revenue: 0, spent: 0, heatGenerated: 5, details: { smuggled: true, total_quantity: totalSmuggled } };
      } catch (e: any) { return fail('smuggle_return', e.message); }
    }
    case 'visit_lab': {
      // Grant small production skill XP via produce action key
      try {
        await grantActionXP(playerId, 'produce_success', 1);
      } catch (err: any) { console.warn('[action-executor] visit_lab XP grant failed:', err.message); }
      return { success: true, action: 'visit_lab', revenue: 0, spent: 0, heatGenerated: 1, details: { skill_gained: 'chemistry' } };
    }
    case 'girlfriend_gift': {
      const budget = Math.min(action.details?.budget ?? 500, 2000);
      if (!await Q.atomicDeductDirty(playerId, budget)) return fail('girlfriend_gift', 'insufficient_funds');
      return { success: true, action: 'girlfriend_gift', revenue: 0, spent: budget, heatGenerated: 0, details: { gift_value: budget } };
    }
    case 'girlfriend_mission': {
      const missionType = action.details?.mission_type ?? 'scout_spot';
      const gfAgentId = action.details?.agent_id;
      try {
        // Find the girlfriend relationship
        const gfs = await Q.getPlayerGirlfriends(playerId);
        const gf = gfAgentId ? gfs.find(g => g.agent_id === gfAgentId) : gfs[0];
        if (!gf) return fail('girlfriend_mission', 'no_girlfriend');
        // Store mission in girlfriend's agent_state
        const agent = await Q.getAgent(gf.agent_id);
        if (!agent) return fail('girlfriend_mission', 'girlfriend_agent_not_found');
        const state = agent.agent_state ? (typeof agent.agent_state === 'string' ? JSON.parse(agent.agent_state) : agent.agent_state) : {};
        if (state.mission_active) return fail('girlfriend_mission', 'already_on_mission');
        state.mission_active = {
          type: missionType,
          started_tick: Date.now(),
          duration_ticks: 360, // ~6 hours default
          success_chance: 0.6,
          player_id: playerId,
        };
        await Q.updateAgent(gf.agent_id, { agent_state: JSON.stringify(state) } as any);
        return { success: true, action: 'girlfriend_mission', revenue: 0, spent: 0, heatGenerated: 0, details: { mission_type: missionType, agent_id: gf.agent_id, loyalty: gf.loyalty } };
      } catch (e: any) { return fail('girlfriend_mission', e.message); }
    }
    case 'order_subordinate': {
      let { crew_id, order_type } = action.details ?? {};
      if (!crew_id) return fail('order_subordinate', 'no_crew_specified');
      // Fuzzy UUID recovery for crew_id
      const crewCheck = await Q.getCrewMember(crew_id);
      if (!crewCheck || crewCheck.player_id !== playerId) {
        return fail('order_subordinate', 'invalid_crew_member');
      }
      try {
        await rawExecute(
          `INSERT INTO subordinate_orders (id, issuer_type, issuer_id, subordinate_id, subordinate_type, order_type, response, created_at)
           VALUES (?, 'player', ?, ?, 'crew', ?, 'comply', datetime('now'))`,
          [randomUUID(), playerId, crew_id, order_type ?? 'sell'],
        );
      } catch (e: any) { return fail('order_subordinate', e.message); }
      return { success: true, action: 'order_subordinate', revenue: 0, spent: 0, heatGenerated: 0, details: { crew_id, order_type } };
    }
    case 'address_grievance': {
      try {
        await rawExecute(
          `UPDATE subordinate_orders SET response = 'comply' WHERE issuer_id = ? AND response = 'refuse' LIMIT 1`,
          [playerId],
        );
      } catch (err: any) { console.warn('[action-executor] address_grievance failed:', err.message); }
      return { success: true, action: 'address_grievance', revenue: 0, spent: 0, heatGenerated: 0, details: { resolved: true } };
    }
    case 'lay_low': {
      // Active heat management — skip dealing for a turn, reduce heat
      // Update location — player is hiding at home
      try {
        const layLowPlayer = await Q.getPlayer(playerId);
        const homeId = layLowPlayer?.living_in_asset_id ?? null;
        await Q.updatePlayer(playerId, { current_location_type: 'home', current_location_id: homeId } as any);
      } catch {}
      const heatReduction = 3 + Math.random() * 2; // 3-5 points
      try {
        await rawExecute('UPDATE players SET heat = MAX(0, heat - ?) WHERE id = ?', [heatReduction, playerId]);
        // Also reduce city heat slightly
        const playerRow = await rawQuery<any>('SELECT city FROM players WHERE id = ?', [playerId]);
        if (playerRow?.[0]?.city) {
          await rawExecute(
            'UPDATE player_city_heat SET heat = MAX(0, heat - ?) WHERE player_id = ? AND city = ?',
            [heatReduction, playerId, playerRow[0].city],
          );
        }
      } catch (err: any) { console.warn('[action-executor] lay_low heat reduction failed:', err.message); }
      return { success: true, action: 'lay_low', revenue: 0, spent: 0, heatGenerated: -heatReduction, details: { heat_reduced: heatReduction } };
    }
    case 'stash_drugs': {
      // Stash inventory at current residence to reduce seizure risk
      try {
        const player = await Q.getPlayer(playerId);
        if (!player || !player.city) return { success: false, action: 'stash_drugs', revenue: 0, spent: 0, heatGenerated: 0, details: { error: 'no_player' } };
        if ((player.lifestyle_tier as string) === 'homeless') return { success: false, action: 'stash_drugs', revenue: 0, spent: 0, heatGenerated: 0, details: { error: 'homeless' } };
        const inv = await Q.getInventory(playerId);
        if (!inv || inv.length === 0) return { success: false, action: 'stash_drugs', revenue: 0, spent: 0, heatGenerated: 0, details: { error: 'no_inventory' } };
        let totalStashed = 0;
        for (const item of inv) {
          if (item.quantity <= 0) continue;
          await Q.depositToStash(playerId, 'current_residence', item.drug_type, item.quantity);
          await rawExecute(
            `UPDATE stashed_inventory SET location_type = 'rented_residence', city = ? WHERE player_id = ? AND property_asset_id = 'current_residence' AND drug_type = ?`,
            [player.city, playerId, item.drug_type]
          );
          totalStashed += item.quantity;
        }
        // Clean up zero-quantity inventory rows
        await rawExecute('DELETE FROM player_inventory WHERE player_id = ? AND quantity <= 0', [playerId]);
        return { success: true, action: 'stash_drugs', revenue: 0, spent: 0, heatGenerated: 0, details: { stashed: totalStashed, city: player.city } };
      } catch (err: any) {
        return { success: false, action: 'stash_drugs', revenue: 0, spent: 0, heatGenerated: 0, details: { error: err.message } };
      }
    }
    case 'designate_home_stash': {
      // Mark player's home as a stash house (reduces seizure risk)
      try {
        const player = await Q.getPlayer(playerId);
        if (!player) return fail('designate_home_stash', 'player_not_found');
        // Check if player has a property via housing_source or owned property
        const assets = await Q.getPlayerAssets(playerId);
        const property = action.details?.asset_id
          ? assets.find(a => a.id === action.details.asset_id)
          : assets.find(a => a.asset_category === 'real_estate');
        if (property) {
          // Set property role to stash_house
          await rawExecute('UPDATE player_assets SET operational_role = ? WHERE id = ? AND player_id = ?', ['stash_house', property.id, playerId]);
          return { success: true, action: 'designate_home_stash', revenue: 0, spent: 0, heatGenerated: 0, details: { asset_id: property.id, role: 'stash_house' } };
        }
        // Fallback: use home_is_stash flag for rented residence
        if ((player.lifestyle_tier as string) === 'homeless') return fail('designate_home_stash', 'homeless');
        await rawExecute('UPDATE players SET home_is_stash = 1 WHERE id = ?', [playerId]);
        return { success: true, action: 'designate_home_stash', revenue: 0, spent: 0, heatGenerated: 0, details: { home_is_stash: true } };
      } catch (e: any) { return fail('designate_home_stash', e.message); }
    }
    case 'go_home': {
      // Update player's current location to home
      try {
        const player = await Q.getPlayer(playerId);
        if (!player) return fail('go_home', 'player_not_found');
        if ((player.lifestyle_tier as string) === 'homeless') return fail('go_home', 'homeless');
        await rawExecute('UPDATE players SET current_location_type = ?, current_location_id = NULL WHERE id = ?', ['home', playerId]);
        return { success: true, action: 'go_home', revenue: 0, spent: 0, heatGenerated: 0, details: { location: 'home' } };
      } catch (e: any) { return fail('go_home', e.message); }
    }
    case 'idle': {
      // Update location — idle = at home
      try {
        const idlePlayer = await Q.getPlayer(playerId);
        const idleHomeId = idlePlayer?.living_in_asset_id ?? null;
        if (idlePlayer && (idlePlayer as any).lifestyle_tier !== 'homeless') {
          await Q.updatePlayer(playerId, { current_location_type: 'home', current_location_id: idleHomeId } as any);
        }
      } catch {}
      // Debt collection demand — send SMS if flagged
      if (action.details?._debtDemand) {
        const { debtor_id, amount } = action.details._debtDemand;
        try {
          await Q.sendMessage(playerId, 'player', debtor_id, 'player',
            `You owe me $${amount}. When am I getting paid?`);
        } catch (err: any) { console.warn('[action-executor] debt demand SMS failed:', err.message); }
      }
      return { success: true, action: 'idle', revenue: 0, spent: 0, heatGenerated: 0, details: action.details };
    }
    default: {
      // Last-resort remap for LLM hallucinations that slip through strategy layer
      const lastResortRemap: Record<string, string> = {
        'pay': 'pay_companion', 'hire': 'hire_crew', 'pursue': 'girlfriend_pursue',
        'breakup': 'girlfriend_breakup', 'hit': 'order_hit', 'ship': 'ship_drugs',
        'scout': 'scout_talent', 'protection': 'prison_buy_protection',
        'commissary': 'prison_buy_commissary', 'transfer': 'transfer_cash',
        'hit_the_street': 'explore',
        'stash_home': 'designate_home_stash', 'home_stash': 'designate_home_stash',
        'home': 'go_home', 'go_to_home': 'go_home', 'return_home': 'go_home',
      };
      const remapped = lastResortRemap[action.type];
      if (remapped) {
        return executeRealisticAction(playerId, { type: remapped as PlayerAction['type'], details: action.details });
      }
      return { success: false, action: action.type, revenue: 0, spent: 0, heatGenerated: 0, details: { error: 'unknown_action', attempted: action.type } };
    }
  }
}

// ── Buy Drugs ────────────────────────────────────────────

async function executeBuy(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { connection_id, quantity } = action.details;
  if (!connection_id || !quantity) {
    return fail('buy', 'missing_params');
  }

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') {
    return fail('buy', 'player_unavailable');
  }

  // Block while traveling
  const activeTravel = await Q.getActiveTravel(playerId);
  if (activeTravel) return fail('buy', 'traveling');

  // Update location — buying is a street meet-up
  try { await Q.updatePlayer(playerId, { current_location_type: 'street', current_location_id: null } as any); } catch {}

  let connection = await Q.getConnection(connection_id);
  // Org-level connection sharing: boss can use companion's connections and vice versa
  const orgIds = await Q.getOrgPlayerIds(playerId);
  if (!connection || !orgIds.includes(connection.player_id) || connection.status !== 'active') {
    return fail('buy', 'invalid_connection');
  }
  if (connection.city !== player.city) {
    return { success: true, action: 'idle', revenue: 0, spent: 0, heatGenerated: 0, details: { reason: 'connection_wrong_city' } };
  }

  // If connection drug_type is null/missing, try to recover from player's drug_focus
  let drugType: string | null = connection.drug_type;
  if (!drugType || !DRUGS[drugType as Drug]) {
    drugType = player.drug_focus ?? null;
    if (drugType && DRUGS[drugType as Drug]) {
      // Fix the connection in DB so this doesn't happen again
      try {
        const { execute: dbExec } = await import('../db/mysql.js');
        await dbExec('UPDATE drug_connections SET drug_type = ? WHERE id = ?', [drugType, connection_id]);
      } catch (err: any) { console.warn('[action-executor] fix connection drug_type failed:', err.message); }
    }
  }

  const drug = DRUGS[drugType as Drug];
  if (!drug) return fail('buy', 'unknown_drug');

  // Fetch player skills for modifiers
  const skills = await getSkillLevels(playerId);

  // Get paranoia + buyBudgetPct from ai_state traits (0-100, default 50)
  let paranoia = 50;
  let buyBudgetPct = 1.0; // default: no cap (human players / missing data)
  try {
    const aiState = await Q.getPlayerAiState(playerId);
    paranoia = aiState?.persona?.traits?.paranoia ?? aiState?.traits?.paranoia ?? 50;
    if (aiState?.fallbackParams?.buyBudgetPct) {
      buyBudgetPct = aiState.fallbackParams.buyBudgetPct;
    }
  } catch { /* non-critical */ }

  // Auto-clamp to minimum order instead of rejecting
  const minOrder = drug.min_order[connection.tier] ?? drug.min_order[1];
  let buyQuantity = quantity;
  if (buyQuantity < minOrder) {
    buyQuantity = minOrder;
  }

  // Connection cooldown — same constraint as human players.
  // Supplier is unavailable after a deal.
  if (connection.last_transaction) {
    try {
      const { CONNECTION_COOLDOWN } = await import('../config/economy.js');
      const { isSimMode, getVirtualNow } = await import('./sim-clock.js');
      const nowMs = isSimMode() ? getVirtualNow() : Date.now();
      const cooldownMinutes = CONNECTION_COOLDOWN.base_minutes[connection.tier] ?? CONNECTION_COOLDOWN.base_minutes[1];
      const cooldownMs = cooldownMinutes * 60 * 1000;
      const elapsed = nowMs - new Date(connection.last_transaction).getTime();
      if (elapsed < cooldownMs) return fail('buy', 'connection_cooldown');

      // Pattern heat for AI players too
      if (elapsed < 24 * 60 * 60 * 1000) {
        const { query: rawQ } = await import('../db/mysql.js');
        const rows = await rawQ<{ cnt: number }>(
          `SELECT COUNT(*) as cnt FROM transaction_log
           WHERE player_id = ? AND connection_id = ? AND action = 'buy'
           AND created_at >= datetime('now', '-24 hours')`,
          [playerId, connection.id],
        );
        const recentBuys = rows[0]?.cnt ?? 0;
        if (recentBuys > 0) {
          await Q.adjustHeat(playerId, recentBuys * CONNECTION_COOLDOWN.pattern_heat_per_buy);
        }
      }
    } catch { /* non-critical */ }
  }

  // Supplier inventory gate — same constraint as human players.
  // Supplier must have enough drug_inventory to fulfill the order.
  if (connection.agent_id && !connection.source_player_id) {
    try {
      const supplierAgent = await Q.getAgent(connection.agent_id);
      if (supplierAgent) {
        const supplierInv = supplierAgent.drug_inventory ?? 0;
        if (supplierInv <= 0) return { success: true, action: 'idle', revenue: 0, spent: 0, heatGenerated: 0, details: { reason: 'supplier_out_of_stock' } };
        if (supplierInv < buyQuantity) {
          // Clamp to what's available instead of failing outright for AI players
          // (AI can't adjust their order dynamically like humans)
          buyQuantity = Math.max(minOrder, supplierInv);
        }
      }
    } catch { /* fail open if agent lookup errors */ }
  }

  // Intel modifiers for buying (moved before budget clamp so clamp uses real price)
  let buyIntelMod = 1.0;
  try {
    const buyIntel = await Q.getActiveIntelByCity(playerId, player.city!);
    for (const intel of buyIntel) {
      if (intel.intel_category === 'drug_market' && intel.modifier_value && !intel.is_acted_on) {
        if (intel.intel_type === 'cheap_buy' || intel.intel_type === 'bulk_opportunity') {
          buyIntelMod += intel.modifier_value;
          buyIntelMod = Math.max(0.10, buyIntelMod); // floor: intel can't make drugs free
          await Q.markIntelActedOn(intel.id);
          break;
        }
      }
    }
  } catch { /* intel may not exist */ }

  // Base price (with negotiation skill discount + city coefficient + source-price floor)
  const { getCityAdjustedBuyPrice } = await import('../config/drugs.js');
  const basePrice = drug.buy_price[connection.tier] ?? drug.buy_price[1];
  const adjustedBase = getCityAdjustedBuyPrice(player.city!, drugType!, basePrice);
  let pricePerUnit = adjustedBase * buyIntelMod * (1 - getBuyDiscount(skills.negotiation));
  // Trust discount: up to 20% off at max trust (reliability_score 100)
  const trustDiscount = Math.min(0.20, (connection.reliability_score ?? 0) / 500);
  pricePerUnit *= (1 - trustDiscount);
  if (pricePerUnit <= 0) {
    console.warn(`[buy-debug] $0 BUY DETECTED: player=${player.street_name} drug=${drugType} tier=${connection.tier} basePrice=${basePrice} adjustedBase=${adjustedBase} buyIntelMod=${buyIntelMod} negotiation=${skills.negotiation} discount=${getBuyDiscount(skills.negotiation)} city=${player.city} connId=${connection_id}`);
    pricePerUnit = Math.max(pricePerUnit, adjustedBase * 0.10);
  }

  // Budget discipline: clamp quantity using the REAL adjusted price (city coeff + intel + negotiation)
  // This is the single authoritative budget check — upstream layers inform the LLM but this enforces.
  const budgetCap = Math.floor(player.cash_dirty * buyBudgetPct);
  const maxByBudget = pricePerUnit > 0 ? Math.floor(budgetCap / pricePerUnit) : buyQuantity;
  const clampedQty = Math.max(minOrder, Math.min(buyQuantity, maxByBudget));

  // Bulk discount
  const bulkMultiple = Math.floor(clampedQty / minOrder);
  if (bulkMultiple >= 5 && BULK_DISCOUNTS[5]) {
    pricePerUnit *= (1 - BULK_DISCOUNTS[5]);
  } else if (bulkMultiple >= 2 && BULK_DISCOUNTS[2]) {
    pricePerUnit *= (1 - BULK_DISCOUNTS[2]);
  }

  // Heat surcharge / refusal — walk thresholds highest-first
  {
    const thresholds = Object.keys(HEAT_SURCHARGE).map(Number).sort((a, b) => b - a);
    for (const t of thresholds) {
      if (player.heat >= t) {
        const val = HEAT_SURCHARGE[t];
        if (val === 'refused') return { success: true, action: 'idle', revenue: 0, spent: 0, heatGenerated: 0, details: { reason: 'heat_too_high_to_buy' } };
        pricePerUnit *= (1 + val);
        break;
      }
    }
  }

  let finalQty = clampedQty;
  let totalCost = Math.round(pricePerUnit * finalQty * 100) / 100;

  // Auto-clamp quantity if player can't afford — don't hard-fail
  if (player.cash_dirty < totalCost && pricePerUnit > 0) {
    finalQty = Math.floor(player.cash_dirty / pricePerUnit);
    const minOrderCheck = drug.min_order[connection.tier] ?? drug.min_order[1];
    if (finalQty < minOrderCheck) {
      return fail('buy', 'insufficient_funds');
    }
    totalCost = Math.round(pricePerUnit * finalQty * 100) / 100;
  }

  // Final funds check (shouldn't trigger after clamp, but safety)
  if (player.cash_dirty < totalCost) {
    return fail('buy', 'insufficient_funds');
  }

  // ── Ripoff Check ───────────────────────────────────
  const rawRipoffChance = Math.min(
    PITFALLS.ripoff_max_chance,
    PITFALLS.ripoff_base_chance * (1 - connection.reliability_score / 100),
  );
  let ripoffChance = rawRipoffChance * (1 - getRipoffReduction(skills.evasion));
  // High paranoia (>60) reduces ripoff chance — you're more careful
  if (paranoia > 60) ripoffChance *= (1 - (paranoia - 60) / 200);
  if (Math.random() < ripoffChance) {
    await Q.adjustCash(playerId, -totalCost, 0);
    await Q.adjustHeat(playerId, PITFALLS.ripoff_heat);
    await Q.burnConnection(connection_id);

    // Learn from getting ripped off
    await grantActionXP(playerId, 'survived_ripoff');

    await Q.dispatchEvent('transaction.routine', {
      player_id: playerId, action: 'buy', drug_type: drugType,
      quantity: 0, total_cost: totalCost, city: player.city, ripoff: true,
    }, { targetPlayerId: playerId });

    // TRAUMATIC MEMORY — getting ripped off is devastating and must be remembered
    try {
      const otherEntityId = connection.agent_id ?? connection.source_player_id;
      const unifiedConn = otherEntityId ? await CQ.getConnectionBetween(playerId, otherEntityId) : null;
      if (!unifiedConn) throw new Error('no unified connection found');
      await CQ.createConnectionMemory({
        connection_id: unifiedConn.id,
        event_type: 'bad_deal',
        content: `Got RIPPED OFF buying ${drugType} — lost $${totalCost.toFixed(0)} and got NOTHING. Connection was only ${connection.reliability_score}% reliable (tier ${connection.tier}). Should have tested with a smaller buy first or gotten muscle for protection. Connection burned.`,
        trust_delta: -10,
        importance: 9,
        is_traumatic: true,
        actor_id: playerId,
        city: player.city,
      });
    } catch (err: any) {
      console.warn(`[memory] Failed to record ripoff memory: ${err.message}`);
    }

    return {
      success: true, action: 'buy', revenue: 0, spent: totalCost,
      heatGenerated: PITFALLS.ripoff_heat,
      details: { ripoff: true, connection_burned: true, drug_type: drugType },
    };
  }

  // ── Flake Check ────────────────────────────────────
  const rawFlakeChance = Math.max(0,
    PITFALLS.flake_base_chance - connection.reliability_score / PITFALLS.flake_reliability_div,
  );
  let flakeChance = rawFlakeChance * (1 - getFlakeReduction(skills.evasion));
  // High paranoia (>60) reduces flake chance — you check the product
  if (paranoia > 60) flakeChance *= (1 - (paranoia - 60) / 200);
  let actualQuantity = finalQty;
  let flaked = false;
  if (Math.random() < flakeChance) {
    const flakeRatio = 0.5 + Math.random() * 0.4;
    actualQuantity = Math.max(1, Math.round(finalQty * flakeRatio));
    flaked = true;
  }

  // Execute transaction
  await Q.adjustCash(playerId, -totalCost, 0);
  await Q.addInventory({
    player_id: playerId,
    drug_type: drugType!,
    quantity: actualQuantity,
    unit: drug.unit,
    buy_price_per_unit: pricePerUnit,
    connection_tier: connection.tier,
  });

  // Heat (reduced by evasion skill, increased by high paranoia)
  const buyBaseHeat = 0.15; // every buy transaction draws some attention
  let riskHeat = (DRUG_RISK_HEAT[drugType as Drug] ?? 0.001) * finalQty;
  if (flaked) riskHeat += PITFALLS.flake_heat;
  riskHeat *= (1 - getHeatReduction(skills.evasion));
  // High paranoia (>70) increases heat — nervous behavior draws eyes
  if (paranoia > 70) riskHeat *= (1 + (paranoia - 70) / 300);
  await Q.adjustHeat(playerId, buyBaseHeat + riskHeat);

  // Update connection stats + trust growth
  const { isSimMode: isSimModeNow, getVirtualNow: getVNowForTx } = await import('./sim-clock.js');
  const txNow = isSimModeNow() ? new Date(getVNowForTx()) : new Date();
  const connUpdate: Record<string, any> = {
    total_volume: connection.total_volume + actualQuantity,
    last_transaction: txNow,
  };
  // Trust grows on successful deals, tapering at high trust. Flakes lose trust.
  const currentTrust = connection.reliability_score ?? 50;
  if (flaked) {
    connUpdate.reliability_score = Math.max(0, currentTrust - 5);
  } else {
    const trustGain = Math.max(0.5, 3 - (currentTrust / 30)); // ~3 at low trust, ~0.5 at high
    connUpdate.reliability_score = Math.min(100, currentTrust + trustGain);
  }
  await Q.updateConnection(connection_id, connUpdate);

  // Log transaction
  await Q.logTransaction({
    player_id: playerId,
    connection_id,
    drug_type: drugType as any,
    city: player.city!,
    action: 'buy',
    quantity: actualQuantity,
    price_per_unit: pricePerUnit,
    total_cost: totalCost,
    heat_generated: riskHeat,
    tier_at_time: connection.tier,
  });

  // Faction standing
  await Q.upsertFactionStanding(playerId, player.city!, FACTION.standing_per_buy);

  // Introduction check — trust-based progression to higher-tier suppliers
  const intro = await checkIntroductionEligibility(playerId, connection_id);

  // Skill XP grants
  await grantActionXP(playerId, 'buy_success');
  if (bulkMultiple >= 5) await grantActionXP(playerId, 'buy_bulk');

  // Skill transfer from connection's agent
  if (connection.agent_id) {
    try { await processSkillTransfer(playerId, connection.agent_id, connection.reliability_score); } catch { /* non-critical */ }
  }

  // Reputation gain — diminishing returns: harder to gain as you climb
  // Early deals give easy rep (street cred), but becoming legendary takes sustained dominance.
  const baseRepGain = 0.5 + (connection.tier * 0.25);
  const repDiminish = 1 - (player.street_reputation / 100); // 1.0 at rep 0, 0.0 at rep 100
  const repGain = baseRepGain * repDiminish * repDiminish; // squared curve — steep dropoff above 50
  await Q.updatePlayer(playerId, {
    street_reputation: Math.min(100, player.street_reputation + repGain),
  });

  // Event
  await Q.dispatchEvent('transaction.routine', {
    player_id: playerId, action: 'buy', drug_type: drugType,
    quantity: actualQuantity, total_cost: totalCost, city: player.city,
    flaked, introduced: intro.introduced, new_tier: intro.newTier,
  }, { targetPlayerId: playerId });

  // Connection memory — record the deal (need unified connection id, not drug_connection id)
  try {
    const otherEntityId = connection.agent_id ?? connection.source_player_id;
    const unifiedConn = otherEntityId ? await CQ.getConnectionBetween(playerId, otherEntityId) : null;
    if (!unifiedConn) throw new Error('no unified connection found');
    await CQ.createConnectionMemory({
      connection_id: unifiedConn.id,
      event_type: flaked ? 'bad_deal' : 'good_deal',
      content: flaked
        ? `Bought ${actualQuantity}/${finalQty} ${drugType} for $${totalCost.toFixed(0)} — got flaked, short ${finalQty - actualQuantity} units.`
        : `Bought ${actualQuantity} ${drugType} for $${totalCost.toFixed(0)} at $${pricePerUnit.toFixed(2)}/unit from T${connection.tier} supplier.`,
      trust_delta: flaked ? -2 : 1,
      importance: intro.introduced ? 8 : (flaked ? 7 : 4),
      is_traumatic: flaked,
      actor_id: playerId,
      city: player.city,
    });
  } catch (err: any) {
    console.warn(`[memory] Failed to create connection memory for buy: ${err.message}`);
  }

  // GAP 2: Supplier agent remembers the transaction
  if (connection.agent_id) {
    try {
      const { createMemory } = await import('../services/memory-service.js');
      const prevTxs = connection.total_volume ?? 0;
      const isMilestone = prevTxs === 0 || (prevTxs > 0 && prevTxs < 10 && (prevTxs + actualQuantity) >= 10);
      const isHighVolume = actualQuantity >= 100;
      const importance = prevTxs === 0 ? 5 : isMilestone ? 6 : isHighVolume ? 7 : 4;

      await createMemory({
        entityId: connection.agent_id,
        entityType: 'agent',
        targetId: playerId,
        eventType: 'drug_sale_to_buyer',
        content: `Sold ${actualQuantity} ${drugType} to a buyer at tier ${connection.tier} pricing. Total: $${totalCost.toFixed(0)}.${prevTxs === 0 ? ' First deal together.' : ''}`,
        emotionalWeight: flaked ? 'negative' : 'neutral',
        importance,
        isTraumatic: false,
        city: player.city,
      });
    } catch (err: any) {
      console.warn(`[memory] Failed to create supplier memory: ${err.message}`);
    }
  }

  // Trait drift: buyer influenced by supplier through business interaction
  if (connection.agent_id) {
    try {
      const { applyTraitDrift, applyPlayerTraitDrift } = await import('../engine/trait-drift.js');
      const supplierAgent = await Q.getAgent(connection.agent_id);
      if (supplierAgent) {
        const supplierState = supplierAgent.agent_state ? JSON.parse(supplierAgent.agent_state as string) : {};
        const supplierTraits = supplierState.persona?.traits ?? supplierState.traits;
        const playerState = player.ai_state ? JSON.parse(player.ai_state as string) : {};
        const playerTraits = playerState.persona?.traits ?? playerState.traits;
        if (supplierTraits && playerTraits) {
          // Player drifts toward supplier's personality
          await applyPlayerTraitDrift(playerId, supplierTraits, 'business_deal', 0.3);
          // Supplier drifts slightly toward player
          await applyTraitDrift(connection.agent_id, playerTraits, 'business_deal', 0.2);
        }
      }
    } catch { /* trait drift is non-critical */ }
  }

  simLogger.tickCounters.drugsBought++;
  if (totalCost <= 0) {
    console.warn(`[buy-debug] $0 TOTAL at return: player=${player.street_name} drug=${drugType} tier=${connection.tier} pricePerUnit=${pricePerUnit} finalQty=${finalQty} totalCost=${totalCost} cash_dirty=${player.cash_dirty} basePrice=${drug.buy_price[connection.tier]} adjustedBase=${adjustedBase} buyIntelMod=${buyIntelMod} city=${player.city}`);
  }
  return {
    success: true, action: 'buy', revenue: 0, spent: totalCost,
    heatGenerated: riskHeat,
    details: {
      drug_type: drugType, ordered: finalQty, received: actualQuantity,
      price_per_unit: pricePerUnit, flaked, introduced: intro.introduced,
      new_tier: intro.introduced ? intro.newTier : undefined,
    },
  };
}

// ── Sell Drugs ───────────────────────────────────────────

async function executeSell(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { drug_type, quantity, spot_id } = action.details;
  if (!drug_type || !quantity || !spot_id) {
    return fail('sell', 'missing_params');
  }

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') {
    return fail('sell', 'player_unavailable');
  }

  const activeTravel = await Q.getActiveTravel(playerId);
  if (activeTravel) return fail('sell', 'traveling');

  // Update location — player is physically at the spot to sell
  try { await Q.updatePlayer(playerId, { current_location_type: 'spot', current_location_id: spot_id } as any); } catch {}

  // Inventory — sum all rows for this drug (FIFO deduction)
  const allInv = await Q.getInventory(playerId);
  const drugRows = allInv.filter(r => r.drug_type === drug_type && r.quantity > 0);
  const totalDrugQty = drugRows.reduce((s, r) => s + r.quantity, 0);
  if (totalDrugQty < 1) return fail('sell', 'no_inventory');

  // Spot lookup
  let spot = await Q.getSpot(spot_id);
  if (!spot || spot.status !== 'active' || spot.city !== player.city) {
    return fail('sell', 'invalid_spot');
  }

  // Fetch player skills
  const skills = await getSkillLevels(playerId);

  // Clamp quantity to total inventory and per-drug spot max (falls back to generic max)
  const { SPOT_TYPE_DEFAULTS } = await import('../db/spot-templates.js');
  const spotDefaults = SPOT_TYPE_DEFAULTS[spot.spot_type];
  const drugSellLimit = spotDefaults?.drug_sell_limits?.[drug_type] ?? spot.max_sell_per_visit;
  const clampedQty = Math.min(quantity, totalDrugQty, drugSellLimit);

  // Calculate sell price with full mechanics
  const cityPrices = CITY_SELL_PRICES[player.city as City];
  const drugPriceRange = cityPrices?.[drug_type as Drug];
  if (!drugPriceRange) return fail('sell', 'no_price_data');

  // Market saturation modifier
  const market = await Q.getMarketState(player.city!, drug_type);
  const priceMod = market?.price_modifier ?? 1.0;

  // Intel modifier
  let intelMod = 1.0;
  try {
    const activeIntel = await Q.getActiveIntelByCity(playerId, player.city!);
    for (const intel of activeIntel) {
      if (intel.intel_category === 'drug_market' && intel.modifier_value && !intel.is_acted_on) {
        if (intel.intel_type === 'hot_sell' || intel.intel_type === 'bulk_opportunity') {
          intelMod += intel.modifier_value;
          await Q.markIntelActedOn(intel.id);
          break;
        }
      }
    }
  } catch { /* intel may not exist */ }

  // Time-of-day pricing (city-timezone-aware)
  const hour = getHour(player.city);
  const period = getTimePeriod(hour);
  const weekend = clockIsWeekend(player.city);
  const timeMod = getTimePriceModifier(drug_type, period, weekend, player.city);

  // Calculate final price (with distribution skill boost)
  // Cap: final price never exceeds 1.5x the city's configured max (prevents scarcity modifier runaway)
  const [priceMin, priceMax] = drugPriceRange;
  const basePrice = priceMin + (priceMax - priceMin) * 0.5;
  const spotDemandMod = getSpotDemandMod(spot_id);
  const rawPrice = basePrice * spot.price_multiplier * priceMod * timeMod * intelMod * spotDemandMod * (1 + getSellBoost(skills.distribution));
  const pricePerUnit = Math.round(Math.min(rawPrice, priceMax * 1.5) * 100) / 100;
  let totalRevenue = Math.round(pricePerUnit * clampedQty * 100) / 100;

  // Venue owner connection bonus: higher revenue share
  if (spot.venue_id) {
    try {
      const venueOwners = await rawQuery<any>(
        `SELECT id FROM agents WHERE venue_id = ? AND status = 'active'
         AND JSON_EXTRACT(agent_state, '$.connection_tier_value') >= 5`,
        [spot.venue_id]
      );
      for (const owner of venueOwners) {
        const ownerConn = await CQ.getConnectionBetween(playerId, owner.id);
        if (ownerConn && ownerConn.trust_score >= 40) {
          totalRevenue = Math.round(totalRevenue * 1.15); // 15% revenue bonus
          break;
        }
      }
    } catch { /* non-critical */ }
  }

  // Execute sale
  await Q.adjustCash(playerId, totalRevenue, 0);
  // FIFO deduction across multiple inventory rows
  let remaining = clampedQty;
  for (const row of drugRows) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, row.quantity);
    await Q.reduceInventory(row.id, take);
    remaining -= take;
  }
  // Clean up zero-quantity inventory rows left by FIFO deduction
  await rawExecute('DELETE FROM player_inventory WHERE player_id = ? AND quantity <= 0', [playerId]);

  // Heat — base per-transaction + quantity-scaled with drug risk multiplier (reduced by evasion)
  const drugSellMult = DRUG_SELL_HEAT_MULT[drug_type as Drug] ?? 1.0;
  // Source city multiplier: selling exotic drugs in source countries draws extra attention
  const sourceMult = SOURCE_CITY_HEAT_MULT[player.city as City]?.[drug_type as Drug] ?? 1.0;
  const sellHeat = SELL_HEAT_BASE + (SELL_HEAT_FACTOR * clampedQty * drugSellMult * sourceMult * spot.heat_multiplier);
  const copRisk = spot.cop_presence / 100;
  let totalHeat = sellHeat * (1 + copRisk) * (1 - getHeatReduction(skills.evasion));
  // High paranoia (>70) increases heat — nervous behavior draws attention
  let sellParanoia = 50;
  try {
    const aiState = await Q.getPlayerAiState(playerId);
    sellParanoia = aiState?.persona?.traits?.paranoia ?? aiState?.traits?.paranoia ?? 50;
  } catch { /* non-critical */ }
  if (sellParanoia > 70) totalHeat *= (1 + (sellParanoia - 70) / 300);
  await Q.adjustHeat(playerId, totalHeat);

  // Transaction log
  await Q.logTransaction({
    player_id: playerId,
    connection_id: null,
    drug_type: drug_type as any,
    city: player.city!,
    action: 'sell',
    quantity: clampedQty,
    price_per_unit: pricePerUnit,
    total_cost: totalRevenue,
    heat_generated: totalHeat,
    tier_at_time: 1,
  });

  // Spot sales log — feeds territory system market share calculations
  try {
    await Q.logSpotSale({
      player_id: playerId, spot_id: spot.id, drug_type: drug_type as any,
      quantity: clampedQty, price_per_unit: pricePerUnit,
      total_revenue: totalRevenue, heat_generated: totalHeat,
    });
  } catch { /* non-critical */ }

  // Faction standing
  await Q.upsertFactionStanding(playerId, player.city!, FACTION.standing_per_sell);

  // Skill XP grants
  await grantActionXP(playerId, 'sell_success');
  if (clampedQty >= 20) await grantActionXP(playerId, 'sell_high_volume');

  // Reputation gain — diminishing returns: harder to gain as you climb
  const baseSellRepGain = 1.0 + (clampedQty * 0.01);
  const sellRepDiminish = 1 - (player.street_reputation / 100);
  const sellRepGain = baseSellRepGain * sellRepDiminish * sellRepDiminish;
  await Q.updatePlayer(playerId, {
    street_reputation: Math.min(100, player.street_reputation + sellRepGain),
  });

  // Event
  await Q.dispatchEvent('transaction.routine', {
    player_id: playerId, action: 'sell', drug_type, quantity: clampedQty,
    total_revenue: totalRevenue, spot_id, city: player.city,
  }, { targetPlayerId: playerId });

  // Player memory — record the sale for proprioception context
  try {
    const { createPlayerMemoryFull } = await import('../db/queries.js');
    await createPlayerMemoryFull({
      subject_id: playerId,
      target_id: spot_id,
      event_type: 'drug_sale',
      content: `Sold ${clampedQty} ${drug_type} at ${spot.name} for $${totalRevenue.toFixed(0)} ($${pricePerUnit.toFixed(2)}/unit). Time: ${period}, Heat: +${totalHeat.toFixed(1)}.`,
      trust_delta: 0,
      importance: totalRevenue > 5000 ? 7 : 4,
      is_traumatic: false,
      city: player.city,
      embedding: null,
    });
  } catch (err: any) { console.warn('[action-executor] sell memory creation failed:', err.message); }

  // GAP 2: Spot/venue agent remembers someone dealing at their location
  try {
    const { createMemory } = await import('../services/memory-service.js');
    if (spot.venue_id) {
      const venueManagers = await rawQuery<any>(
        'SELECT id, name FROM agents WHERE venue_id = ? AND status = \'active\' LIMIT 1',
        [spot.venue_id]
      );
      if (venueManagers.length > 0) {
        await createMemory({
          entityId: venueManagers[0].id,
          entityType: 'agent',
          targetId: playerId,
          eventType: 'player_sold_at_venue',
          content: `A dealer moved ${clampedQty} ${drug_type} through my venue. Revenue: $${totalRevenue.toFixed(0)}.`,
          emotionalWeight: 'neutral',
          importance: 3,
          city: player.city,
        });
      }
    }
  } catch (err: any) { console.warn('[action-executor] venue agent memory failed:', err.message); }

  // Also log connection memory if player has a unified connection for this drug's supplier
  try {
    const conns = await CQ.getConnectionsByEntity(playerId, 'player', { city: player.city!, status: 'active' });
    if (conns.length > 0) {
      await CQ.createConnectionMemory({
        connection_id: conns[0].id,
        event_type: 'good_deal',
        content: `Sold ${clampedQty} ${drug_type} at ${spot.name} for $${totalRevenue.toFixed(0)}. Profitable operation in ${player.city}.`,
        trust_delta: 0.5,
        importance: 3,
        actor_id: playerId,
        city: player.city,
      });
    }
  } catch (err: any) { console.warn('[action-executor] connection memory failed:', err.message); }

  // Set current spot presence (for player-to-player awareness)
  try {
    await Q.updatePlayer(playerId, { current_spot_id: spot_id });
  } catch (err: any) { console.warn('[action-executor] set current_spot_id failed:', err.message); }

  // Spot overlap detection — check if other players sold in same city recently
  try {
    await detectSpotOverlap(playerId, player.city!);
  } catch { /* social system is non-critical */ }

  // Trait drift: selling builds business-oriented personality
  try {
    const { applyPlayerTraitDrift } = await import('../engine/trait-drift.js');
    const playerState = player.ai_state ? JSON.parse(player.ai_state as string) : {};
    const playerTraits = playerState.persona?.traits ?? playerState.traits;
    if (playerTraits) await applyPlayerTraitDrift(playerId, playerTraits, 'business_deal', 0.2);
  } catch { /* trait drift is non-critical */ }

  simLogger.tickCounters.drugsSold++;

  // Record spot sale for demand decay
  const prevSales = spotRecentSales.get(spot_id) ?? { count: 0, lastSaleMs: 0 };
  const hoursSinceLast = prevSales.lastSaleMs > 0 ? (Date.now() - prevSales.lastSaleMs) / 3_600_000 : 999;
  spotRecentSales.set(spot_id, {
    count: hoursSinceLast >= 4 ? 1 : prevSales.count + 1,
    lastSaleMs: Date.now(),
  });

  return {
    success: true, action: 'sell', revenue: totalRevenue, spent: 0,
    heatGenerated: totalHeat,
    details: {
      drug_type, quantity: clampedQty, price_per_unit: pricePerUnit,
      spot_name: spot.name, time_modifier: timeMod, intel_modifier: intelMod,
    },
  };
}

// ── Travel ───────────────────────────────────────────────

async function executeTravel(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { destination, method } = action.details;
  if (!destination) return fail('travel', 'no_destination');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') {
    return fail('travel', 'player_unavailable');
  }
  if (player.city === destination) return fail('travel', 'already_there');

  // Companion travel restriction — smart check, not blanket block
  // NOTE: housing_source lives in ai_state JSON, NOT the DB column.
  // DB column only has rented/owned/homeless/hotel. 'with_boss' is ai_state only.
  if ((player as any).player_role === 'companion') {
    const aiSt = await Q.getPlayerAiState(playerId).catch(() => null);
    const companionHousing = aiSt?.housing_source ?? 'with_boss';
    const isDeployed = ['traveling', 'deployed'].includes((player as any).companion_status ?? '');
    const hasOwnPlace = companionHousing !== 'with_boss';
    const hasAuthority = (aiSt?.authorityLevel ?? aiSt?.authority ?? 1) >= 3;

    if (!isDeployed && !hasOwnPlace && !hasAuthority) {
      // Reset location if stuck at 'traveling' from a previous failed attempt
      if ((player as any).current_location_type === 'traveling') {
        try { await Q.updatePlayer(playerId, { current_location_type: 'street', current_location_id: null } as any); } catch {}
      }
      return fail('travel', 'companion_needs_independence_to_travel');
    }
  }

  const activeTravel = await Q.getActiveTravel(playerId);
  if (activeTravel) return fail('travel', 'already_traveling');

  // Per-city heat: travel blocking at high heat
  const { TRAVEL_SUSPICION } = await import('../config/law.js');
  const departureCityHeat = await Q.getCityHeat(playerId, player.city!);
  if (departureCityHeat >= TRAVEL_SUSPICION.travel_block_heat && Math.random() < TRAVEL_SUSPICION.travel_block_chance) {
    return fail('travel', 'cops_watching_exits');
  }

  // Real travel time
  const hours = getTravelTime(player.city as City, destination as City);
  const travelMs = hours * 60 * 60 * 1000;
  let actualMs = travelMs;
  let flyCost = 0;

  // Flight blocking: can't fly from city with heat 70+
  if (method === 'fly' && departureCityHeat >= TRAVEL_SUSPICION.fly_block_heat) {
    // Force drive — too hot to fly
  } else if (method === 'fly') {
    actualMs = Math.round(travelMs / 3);
    // 90s flight pricing: $50/flight-hour
    // International routes (Amsterdam/Medellin/Tijuana↔US) already use flight hours in TRAVEL_TIMES
    // Domestic US routes use driving hours — convert to flight hours (÷3)
    const INTERNATIONAL_CITIES = ['amsterdam', 'medellin', 'tijuana'];
    const isInternational = INTERNATIONAL_CITIES.includes(player.city!) || INTERNATIONAL_CITIES.includes(destination);
    const flightHours = isInternational ? hours : hours / 3;
    flyCost = Math.round(flightHours * 50);
    const totalCash = player.cash_dirty + player.cash_clean;
    if (totalCash < flyCost) {
      // Fall back to driving
      actualMs = travelMs;
      flyCost = 0;
    } else {
      // Pay for flight
      if (player.cash_clean >= flyCost) {
        await Q.adjustCash(playerId, 0, -flyCost);
      } else {
        const fromClean = player.cash_clean;
        const fromDirty = flyCost - fromClean;
        await Q.adjustCash(playerId, -fromDirty, -fromClean);
      }
      await Q.logCashFlow(playerId, 'travel', -flyCost, `flight ${player.city}->${destination}`, player.city);
    }
  }

  // Create travel record with virtual timestamps
  // In sim mode, use virtual time so travel completes in game-time, not wall-clock time
  const { isSimMode, getVirtualNow } = await import('./sim-clock.js');
  const nowMs = isSimMode() ? getVirtualNow() : Date.now();
  const departsAt = new Date(nowMs);
  const arrivesAt = new Date(nowMs + actualMs);

  // Update location — player is now traveling
  try { await Q.updatePlayer(playerId, { current_location_type: 'traveling', current_location_id: null } as any); } catch {}

  const travelId = await Q.createTravel({
    player_id: playerId,
    from_city: player.city!,
    to_city: destination,
    method: flyCost > 0 ? 'fly' : 'drive',
    departs_at: departsAt,
    arrives_at: arrivesAt,
  });

  // Per-city heat: NO instant heat reduction on departure
  const actualHours = actualMs / 3600000;
  await Q.updatePlayer(playerId, { last_action_at: new Date(Date.now()) as any });

  // Skill XP for travel
  await grantActionXP(playerId, 'travel');

  await Q.dispatchEvent('travel.departure', {
    player_id: playerId, from_city: player.city, to_city: destination,
    method: flyCost > 0 ? 'fly' : 'drive', travel_id: travelId,
  }, { targetPlayerId: playerId });

  // Companion auto-follow: if companion lives with boss, they travel too
  if (player.companion_player_id) {
    try {
      const companion = await Q.getPlayer(player.companion_player_id);
      if (companion && companion.is_alive && (companion as any).companion_status === 'with_boss') {
        // Cancel any existing companion travel before creating new one
        // Prevents stacking of in_transit records when boss travels multiple times
        const existingTravel = await Q.getActiveTravel(companion.id);
        if (existingTravel) {
          await Q.completeTravel(existingTravel.id);
        }
        await Q.updatePlayer(companion.id, { current_location_type: 'traveling', current_location_id: null } as any);
        await Q.createTravel({
          player_id: companion.id,
          from_city: player.city!,
          to_city: destination,
          method: flyCost > 0 ? 'fly' : 'drive',
          departs_at: departsAt,
          arrives_at: arrivesAt,
        });
        try {
          await Q.sendMessage(companion.id, 'player', playerId, 'player',
            `On the road with you boss. ${destination} here we come.`);
        } catch {}
      }
    } catch { /* companion follow is non-critical */ }
  }

  simLogger.tickCounters.travelDepartures++;
  try { simLogger.logTravel({ type: 'departure', playerId, fromCity: player.city ?? undefined, toCity: destination, method: flyCost > 0 ? 'fly' : 'drive', cost: flyCost }); } catch {}
  // Trait drift: travel broadens personality
  try {
    const { applyPlayerTraitDrift } = await import('../engine/trait-drift.js');
    const pState = player.ai_state ? JSON.parse(player.ai_state as string) : {};
    const pTraits = pState.persona?.traits ?? pState.traits;
    if (pTraits) await applyPlayerTraitDrift(playerId, pTraits, 'travel', 0.15);
  } catch { /* non-critical */ }
  return {
    success: true, action: 'travel', revenue: 0, spent: flyCost,
    heatGenerated: 0,
    details: {
      from: player.city, to: destination,
      method: flyCost > 0 ? 'fly' : 'drive',
      duration_hours: actualHours,
      arrives_at: arrivesAt.toISOString(),
      flight_cost: flyCost || undefined,
      companion_following: !!player.companion_player_id,
    },
  };
}

// ── Bail ─────────────────────────────────────────────────

async function executeBail(playerId: string): Promise<ActionResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'in_jail') {
    return fail('bail', 'not_in_jail');
  }

  // Update location — released from jail to street
  try { await Q.updatePlayer(playerId, { current_location_type: 'street', current_location_id: null } as any); } catch {}

  const activeCase = await Q.getActiveCase(playerId);
  if (!activeCase || activeCase.bail_posted) {
    return fail('bail', 'no_case_or_already_bailed');
  }

  // Bail denied — cannot post bail at all
  if ((activeCase as any).bail_type === 'denied') {
    return fail('bail', 'bail_denied');
  }

  const bailAmount = activeCase.bail_amount ?? 5000;
  // Self-bail requires CLEAN CASH ONLY. Dirty money can't post bail from inside.
  // Players can SMS WU to convert dirty→clean (future feature), or have outside
  // connections post bail with any cash via respond_to_help / bail_boss.
  if (player.cash_clean < bailAmount) {
    return fail('bail', 'insufficient_clean_cash');
  }

  // Pay bail — clean cash only for self-bail
  await Q.adjustCash(playerId, 0, -bailAmount);
  await Q.logCashFlow(playerId, 'bail', -bailAmount, 'self bail', player.city ?? undefined);

  await Q.updateCase(activeCase.id, { bail_posted: true as any });
  await Q.updatePlayer(playerId, { status: 'active' as any, active_case_id: null });

  // Set arrest cooldown to prevent bail-arrest loops (24 game-hours)
  try {
    const { getVirtualNow: getVNow } = await import('./sim-clock.js');
    const now = getVNow();
    const aiState = await Q.getPlayerAiState(playerId) ?? {};
    aiState.arrestCooldownUntil = now + 24 * 3_600_000; // 24 game-hours
    await Q.setPlayerAiState(playerId, aiState);
  } catch { /* cooldown is defensive, not critical */ }

  // Reduce heat by 5 on bail posting (cooperating with system)
  await Q.adjustHeat(playerId, -5, player.city ?? undefined);

  await Q.dispatchEvent('prison.bail_posted', {
    player_id: playerId, case_id: activeCase.id,
    bail_amount: bailAmount, charges: activeCase.charges,
  }, { targetPlayerId: playerId });

  return {
    success: true, action: 'bail', revenue: 0, spent: bailAmount,
    heatGenerated: -5,
    details: { bail_amount: bailAmount, charges: activeCase.charges },
  };
}

// ── Explore ──────────────────────────────────────────────

async function executeExplore(playerId: string): Promise<ActionResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active' || !player.city) {
    return fail('explore', 'player_unavailable');
  }

  const activeTravel = await Q.getActiveTravel(playerId);
  if (activeTravel) return fail('explore', 'traveling');

  // Update location — player is walking the streets exploring
  try { await Q.updatePlayer(playerId, { current_location_type: 'street', current_location_id: null } as any); } catch {}

  // Fetch player skills for discovery boost
  const skills = await getSkillLevels(playerId);
  const discoveryBoost = getDiscoveryBoost(skills.streetwise);

  // Get undiscovered spots
  const allSpots = await Q.getSpotsByCity(player.city);
  const undiscovered: typeof allSpots = [];
  const playerRep = Number(player.street_reputation) || 0; // MySQL decimal returns string
  let knownCount = 0;
  for (const spot of allSpots) {
    const known = await Q.hasDiscoveredSpot(playerId, spot.id);
    if (known) { knownCount++; continue; }
    const repGap = Number(spot.discovery_rep_min) - playerRep;
    if (repGap <= 0) {
      undiscovered.push(spot);
    } else if (repGap <= 10 && Math.random() < (0.15 + discoveryBoost)) {
      undiscovered.push(spot); // stumble chance boosted by streetwise
    }
  }

  // ── Connection Discovery ─────────────────────────────
  // If the player has no active connections in this city, exploring can
  // lead to finding a new supplier. Prevents the "connection death spiral"
  // where a burned connection permanently locks a player out of buying.
  const allConns = await Q.getConnections(playerId);
  const localActiveConns = allConns.filter(
    (c: any) => c.city === player.city && c.status === 'active',
  );

  let connectionFound = false;
  let connectionDrug = '';

  // Use player's drug_focus from DB as primary source (set at creation)
  const drugFocus: string = player.drug_focus
    || (await Q.getInventory(playerId))[0]?.drug_type
    || allConns.find((c: any) => c.status === 'active')?.drug_type
    || 'cocaine';

  // Check if player has an active connection for their SPECIALTY drug (not just any drug)
  const specialtyConns = localActiveConns.filter((c: any) => c.drug_type === drugFocus);

  if (specialtyConns.length === 0) {
    // Base 40% chance per explore to find a new connection for their specialty.
    // Companions with own place in a DIFFERENT city from boss get boosted discovery (60%)
    // because they're expanding the org's geographic reach.
    let discoveryChance = 0.40;
    const pAiState = await Q.getPlayerAiState(playerId);
    if (pAiState?.isCompanion && pAiState?.bossPlayerId) {
      const housing = pAiState.housing_source ?? 'homeless';
      if (housing === 'own_property' || housing === 'hotel') {
        const boss = await Q.getPlayer(pAiState.bossPlayerId);
        if (boss && boss.city !== player.city) {
          discoveryChance = 0.60; // 60% — different city companion bonus
        }
      }
    }
    if (Math.random() < discoveryChance) {
      // Find suppliers of the player's specialty drug in this city
      let suppliers = await Q.getSuppliersInCity(player.city!, drugFocus);
      if (suppliers.length === 0) {
        // No specialty suppliers — try any supplier but still create specialty connection
        suppliers = await Q.getSuppliersInCity(player.city!);
      }

      if (suppliers.length > 0) {
        const supplier = suppliers[Math.floor(Math.random() * suppliers.length)];
        const { getNpcWorldTier } = await import('../engine/tier-up.js');
        const npcTier = await getNpcWorldTier(supplier.id);
        await Q.createConnection({
          player_id: playerId,
          drug_type: drugFocus as any,
          city: player.city!,
          tier: npcTier,  // NPC's world-tier, not player progression
          reliability_score: 40, // lower than starting 50 — found on street
          total_volume: 0,
          status: 'active',
          agent_id: supplier.id,
        });
        connectionFound = true;
        connectionDrug = drugFocus;
      }
    }
  }

  // If all spots known and no connection found, return minimal result
  if (undiscovered.length === 0 && !connectionFound) {
    return {
      success: true, action: 'explore', revenue: 0, spent: 0, heatGenerated: 0.1,
      details: { discovered: 0, all_known: true, connection_found: false },
    };
  }

  // Discover spots (if any available)
  let spotsDiscovered = 0;
  const discoveredSpots: Array<{ name: string; type: string }> = [];
  if (undiscovered.length > 0) {
    const discoveryCount = playerRep >= 20 ? 2 : 1;
    const toDiscover = undiscovered
      .sort(() => Math.random() - 0.5)
      .slice(0, discoveryCount);

    for (const spot of toDiscover) {
      await Q.discoverSpot(playerId, spot.id);
    }
    spotsDiscovered = toDiscover.length;
    simLogger.tickCounters.spotDiscoveries += spotsDiscovered;
    discoveredSpots.push(...toDiscover.map(s => ({ name: s.name, type: s.spot_type })));
  }

  // Skill XP grants
  await grantActionXP(playerId, 'explore_success');
  for (let i = 0; i < spotsDiscovered; i++) {
    await grantActionXP(playerId, 'spot_discovered');
  }
  if (connectionFound) {
    await grantActionXP(playerId, 'connection_formed');
  }

  // Small heat cost
  const heatGain = 0.1 * Math.max(1, spotsDiscovered);
  await Q.adjustHeat(playerId, heatGain);

  // Broke recovery: players below $500 find a small hustle while exploring.
  // Scales with desperation — totally broke players earn more (survival instinct).
  // This prevents the $0 dead-end where players have no way to bootstrap.
  const totalCash = player.cash_dirty + player.cash_clean;
  let hustleCash = 0;
  if (totalCash < 500) {
    if (totalCash < 50) {
      hustleCash = 200 + Math.round(Math.random() * 600); // $200-$800 — desperate hustle
    } else if (totalCash < 200) {
      hustleCash = 100 + Math.round(Math.random() * 400); // $100-$500
    } else {
      hustleCash = 50 + Math.round(Math.random() * 200);  // $50-$250 — mild hustle
    }
    await Q.adjustCash(playerId, hustleCash, 0);
  }

  await Q.updatePlayer(playerId, {
    last_action_at: new Date(Date.now()) as any,
  });

  return {
    success: true, action: 'explore', revenue: hustleCash, spent: 0,
    heatGenerated: heatGain,
    details: {
      discovered: spotsDiscovered,
      spots: discoveredSpots,
      connection_found: connectionFound,
      connection_drug: connectionFound ? connectionDrug : undefined,
      hustle_cash: hustleCash > 0 ? hustleCash : undefined,
    },
  };
}

// ── Approach ────────────────────────────────────────────

async function executeApproachAction(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { target_player_id, intent, auto_intent } = action.details;

  let approachResult: any;
  let targetId: string | null = null;

  // If auto_intent (rule-based AI), pick a random approachable player
  if (auto_intent) {
    const player = await Q.getPlayer(playerId);
    if (!player || !player.is_alive || player.status !== 'active') {
      return fail('approach', 'player_unavailable');
    }
    const approachable = await getApproachablePlayers(playerId, player.city);
    if (approachable.length === 0) {
      return { success: true, action: 'approach', revenue: 0, spent: 0, heatGenerated: 0, details: { skipped: true, reason: 'no_approachable_players' } };
    }
    const atSpot = approachable.filter(p => p.spotName !== null);
    const pool = atSpot.length > 0 && Math.random() < 0.7 ? atSpot : approachable;
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    targetId = chosen.id;
    approachResult = await executeApproach(playerId, chosen.id, null, player.current_spot_id);
  } else {
    // Explicit target (LLM or human API)
    if (!target_player_id) return fail('approach', 'missing_target');
    targetId = target_player_id;
    approachResult = await executeApproach(playerId, target_player_id, intent ?? null, action.details.spot_id ?? null);
  }

  // Auto-offer: on any successful friendly approach, offer to supply your drug
  // Uses player's drug specialty, not current inventory — the offer is intent to trade
  if (approachResult.success && (approachResult.trustDelta ?? 0) > 0 && targetId) {
    try {
      const player = await Q.getPlayer(playerId);
      const drugFocus = player?.drug_focus;
      if (player && drugFocus) {
        const { CITY_SELL_PRICES } = await import('../config/drugs.js');
        const cityPrices = CITY_SELL_PRICES[(player.city ?? 'miami') as keyof typeof CITY_SELL_PRICES];
        const drugRange = cityPrices?.[drugFocus as keyof typeof cityPrices] as [number, number] | undefined;
        if (drugRange) {
          const midPrice = (drugRange[0] + drugRange[1]) / 2;
          const offerPrice = Math.round(midPrice * 0.8);
          const { query: rawQ } = await import('../db/mysql.js');
          const existing = await rawQ<any>(
            `SELECT id FROM connection_offers WHERE offerer_id = ? AND target_id = ? AND status = 'pending'`,
            [playerId, targetId]
          );
          if (existing.length === 0) {
            await Q.createConnectionOffer({
              offerer_id: playerId,
              target_id: targetId,
              drug_type: drugFocus as any,
              price_per_unit: offerPrice,
              message: `I got ${drugFocus}, $${offerPrice}/unit. You want in?`,
            });
          }
        }
      }
    } catch { /* offer creation is best-effort */ }
  }

  return {
    success: approachResult.success,
    action: 'approach',
    revenue: 0,
    spent: 0,
    heatGenerated: approachResult.outcomeKey === 'hostile_hostile' ? 2.0 : 0,
    details: approachResult,
  };
}

// ── Buy Asset ───────────────────────────────────────────

async function executeBuyAsset(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { asset_name, pay_with } = action.details;

  const activeTravel = await Q.getActiveTravel(playerId);
  if (activeTravel) return fail('buy_asset', 'traveling');

  const player = await Q.getPlayer(playerId);
  if (!player) return fail('buy_asset', 'player_unavailable');

  // Resolve asset name — use LLM generation for variety if name is missing/generic
  let resolvedAssetName = asset_name;
  if (!resolvedAssetName || resolvedAssetName === 'unknown') {
    try {
      const { generateAssetName } = await import('../brain/asset-generator.js');
      const { getRingFromValue } = await import('../engine/ring.js');
      const totalVal = await Q.getTotalAssetValue(playerId);
      const ring = getRingFromValue(totalVal);
      const categories: Array<'vehicle' | 'status_item'> = ['vehicle', 'status_item'];
      const cat = categories[Math.floor(Math.random() * categories.length)];
      const generated = await generateAssetName(cat, ring, (player.city ?? 'miami') as any, []);
      resolvedAssetName = generated.name;
    } catch {
      return fail('buy_asset', 'no_asset_specified');
    }
  }

  const result = await buyAssetExec({
    player_id: playerId,
    asset_name: resolvedAssetName,
    city: player.city ?? '',
    paid_with: pay_with ?? (player.cash_clean > 0 && player.cash_dirty > 0 ? 'mixed' : player.cash_clean > 0 ? 'clean' : 'dirty'),
  }) as any;

  if (!result.success) {
    return fail('buy_asset', String(result.result ?? result.error ?? 'failed'));
  }

  const effectData = (result.sideEffects?.[0] as any)?.data ?? {};

  simLogger.tickCounters.assetsPurchased++;
  return {
    success: true, action: 'buy_asset', revenue: 0,
    spent: effectData.price ?? 0,
    heatGenerated: effectData.heatGenerated ?? 0,
    details: { result: String(result.result ?? ''), asset_name, price: effectData.price },
  };
}

// ── Sell Asset ──────────────────────────────────────────

async function executeSellAsset(playerId: string, action: PlayerAction): Promise<ActionResult> {
  let { asset_id } = action.details;

  if (!asset_id) {
    const assets = await rawQuery<{id: string}>(
      `SELECT id FROM player_assets WHERE player_id = ? AND status = 'owned' ORDER BY purchase_price ASC LIMIT 1`,
      [playerId]
    );
    if (!assets || assets.length === 0) return fail('sell_asset', 'no_assets_to_sell');
    asset_id = assets[0].id;
  }

  const activeTravel = await Q.getActiveTravel(playerId);
  if (activeTravel) return fail('sell_asset', 'traveling');

  const result = await sellAssetExec({
    player_id: playerId,
    asset_id,
  }) as any;

  if (!result.success) {
    return fail('sell_asset', String(result.result ?? result.error ?? 'failed'));
  }

  const effectData = (result.sideEffects?.[0] as any)?.data ?? {};

  return {
    success: true, action: 'sell_asset',
    revenue: effectData.salePrice ?? 0, spent: 0,
    heatGenerated: 0,
    details: { result: String(result.result ?? ''), asset_id, sale_price: effectData.salePrice },
  };
}

// ── Upgrade Lifestyle ───────────────────────────────────

async function executeUpgradeLifestyle(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const TIERS = ['homeless', 'crash_pad', 'studio', 'apartment', 'condo', 'penthouse'];
  let newTier = action.details?.new_tier ?? action.details?.tier;
  // Auto-fill: upgrade one level from current
  if (!newTier || typeof newTier === 'number') {
    const p = await Q.getPlayer(playerId);
    const currentTier = p?.lifestyle_tier ?? 'crash_pad';
    const currentIdx = TIERS.indexOf(currentTier);
    newTier = TIERS[Math.min(currentIdx + 1, TIERS.length - 1)];
  }

  const result = await upgradeLifestyleExec({
    player_id: playerId,
    new_tier: newTier,
  }) as any;

  if (!result.success) {
    return fail('upgrade_lifestyle', String(result.result ?? result.error ?? 'failed'));
  }

  const effectData = (result.sideEffects?.[0] as any)?.data ?? {};

  return {
    success: true, action: 'upgrade_lifestyle', revenue: 0,
    spent: effectData.cost ?? 0,
    heatGenerated: 0,
    details: { tier: newTier, result: String(result.result ?? ''), cost: effectData.cost },
  };
}

// ── Hire Lawyer ─────────────────────────────────────────

async function executeHireLawyer(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const requestedTier = action.details.tier ?? 4;

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('hire_lawyer', 'player_unavailable');

  const activeCase = await Q.getActiveCase(playerId);
  if (!activeCase) return fail('hire_lawyer', 'no_active_case');

  // Find lawyers in player's city
  const cityLawyers = await Q.getAgentsByTypeAndCity('lawyer', player.city ?? '');
  if (cityLawyers.length === 0) return fail('hire_lawyer', 'no_lawyers_available');

  // Find best available lawyer at or below requested tier
  const sorted = cityLawyers
    .map(l => {
      const ls = l.agent_state ? JSON.parse(l.agent_state) : {};
      return { agent: l, tier: ls.lawyer_tier ?? 1 };
    })
    .filter(l => l.tier <= requestedTier)
    .sort((a, b) => b.tier - a.tier);

  if (sorted.length === 0) return fail('hire_lawyer', `no_tier_${requestedTier}_or_lower_lawyers`);

  const chosen = sorted[0];
  const retainerCost = chosen.tier * 5000;
  const totalCash = player.cash_dirty + player.cash_clean;

  if (totalCash < retainerCost) return fail('hire_lawyer', 'insufficient_funds');

  // Pay retainer — clean first, then dirty
  if (player.cash_clean >= retainerCost) {
    await Q.adjustCash(playerId, 0, -retainerCost);
  } else {
    const fromClean = player.cash_clean;
    const fromDirty = retainerCost - fromClean;
    await Q.adjustCash(playerId, -fromDirty, -fromClean);
  }

  // Update case with lawyer tier
  await Q.updateCase(activeCase.id, { lawyer_tier: chosen.tier as any });

  return {
    success: true, action: 'hire_lawyer', revenue: 0, spent: retainerCost,
    heatGenerated: 0,
    details: {
      lawyer_name: chosen.agent.name,
      lawyer_tier: chosen.tier,
      retainer_cost: retainerCost,
    },
  };
}

// ── Snitch ──────────────────────────────────────────────

async function executeSnitch(playerId: string, action: PlayerAction): Promise<ActionResult> {
  let { target_player_id } = action.details;

  const player = await Q.getPlayer(playerId);
  if (!target_player_id) {
    if (!player) return fail('snitch', 'player_unavailable');
    const others = await rawQuery<{id: string}>(
      `SELECT id FROM players WHERE city = ? AND id != ? AND is_alive = 1 ORDER BY street_reputation DESC LIMIT 5`,
      [player.city, playerId]
    );
    if (!others || others.length === 0) return fail('snitch', 'no_targets');
    target_player_id = others[Math.floor(Math.random() * others.length)].id;
  }
  if (!player || !player.is_alive) return fail('snitch', 'player_unavailable');
  if (!target_player_id) return fail('snitch', 'missing_target');

  // Companion/boss pairs can never snitch on each other
  if (player.companion_player_id === target_player_id) return fail('snitch', 'cannot_snitch_on_own_people');
  if (player.boss_player_id === target_player_id) return fail('snitch', 'cannot_snitch_on_own_people');

  if (player.status !== 'in_jail' && player.status !== 'in_prison') {
    return fail('snitch', 'not_incarcerated');
  }

  const activeCase = await Q.getActiveCase(playerId);
  if (!activeCase) return fail('snitch', 'no_active_case');
  if ((activeCase as any).cooperated) return fail('snitch', 'already_cooperated');

  // Process snitch info
  const { processSnitchInfo } = await import('../handlers/prison-tick.js');
  const result = await processSnitchInfo(playerId, target_player_id);
  if (!result) return fail('snitch', 'nothing_useful');

  // Mark cooperation
  await Q.updateCase(activeCase.id, { cooperated: true as any });

  // Apply sentence reduction if already sentenced
  if (activeCase.final_sentence_days && activeCase.sentence_end) {
    const reducedDays = Math.round(activeCase.final_sentence_days * (1 - result.reduction_pct));
    const newEnd = new Date(
      new Date(activeCase.sentence_start || Date.now()).getTime() + reducedDays * 24 * 60 * 60 * 1000,
    );
    await Q.updateCase(activeCase.id, {
      final_sentence_days: reducedDays,
      sentence_end: newEnd as any,
    });
    await Q.updatePlayer(playerId, { prison_sentence_ends: newEnd as any });
  }

  // Event
  await Q.dispatchEvent('snitch.cooperated', {
    snitch_player_id: playerId,
    target_player_id,
    case_id: activeCase.id,
    case_boost: Math.round(result.case_boost),
    heat_boost: result.heat_boost,
    reduction_pct: Math.round(result.reduction_pct * 100),
  }, { priority: 'high', targetPlayerId: playerId, energy: 0.8 });

  return {
    success: true, action: 'snitch', revenue: 0, spent: 0,
    heatGenerated: 0,
    details: {
      reduction_pct: Math.round(result.reduction_pct * 100),
      target_player_id,
    },
  };
}

// ── Hire Crew ───────────────────────────────────────────

async function executeHireCrew(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { role, on_behalf_of } = action.details;
  if (!role) return fail('hire_crew', 'missing_role');

  // Companion can hire on behalf of boss
  const effectiveId = on_behalf_of ?? playerId;
  const player = await Q.getPlayer(effectiveId);
  if (!player || !player.is_alive || player.status !== 'active') {
    return fail('hire_crew', 'player_unavailable');
  }

  const activeTravel = await Q.getActiveTravel(effectiveId);
  if (activeTravel) return fail('hire_crew', 'traveling');

  // Rep gate removed — money talks. Cash >= hiring fee is enough.

  const currentCrew = await Q.getCrew(effectiveId);
  const ringInfo = await calculatePlayerRing(effectiveId);
  const maxCrew = getMaxCrewSize(ringInfo.ring);
  if (currentCrew.length >= maxCrew) return fail('hire_crew', 'crew_full');

  if (player.cash_dirty < CREW.hiring_fee) return { success: true, action: 'idle', revenue: 0, spent: 0, heatGenerated: 0, details: { reason: 'cant_afford_crew' } };

  // Find available pool agents
  let available = await Q.getAvailablePoolAgents(player.city!, role);
  if (available.length === 0) {
    available = await Q.getAvailableCrewAgents(player.city!);
  }
  if (available.length === 0) return fail('hire_crew', 'no_crew_available');

  const agent = available[Math.floor(Math.random() * available.length)];
  const agentState = agent.agent_state ? JSON.parse(agent.agent_state) : {};

  const wage = agentState.pool_wage ?? Math.round(
    ((CREW.wage_ranges[role as CrewRole]?.[0] ?? 250) + (CREW.wage_ranges[role as CrewRole]?.[1] ?? 500)) * 0.5
  );
  const skill = agentState.skill_level ?? (CREW.skill_range[0] + Math.round(Math.random() * (CREW.skill_range[1] - CREW.skill_range[0])));

  // Deduct hiring fee from the effective player (boss if on_behalf_of)
  await Q.adjustCash(effectiveId, -CREW.hiring_fee, 0);

  // Create crew member under the effective player
  const crewId = await Q.createCrewMember({
    player_id: effectiveId,
    agent_id: agent.id,
    role: role as any,
    weekly_wage: wage,
    loyalty: 50 + Math.round(Math.random() * 20),
    skill_level: skill,
    status: 'active' as any,
    city: player.city,
  });

  await Q.markAgentHired(agent.id, effectiveId);
  await Q.adjustHeat(effectiveId, 0.5);
  await grantActionXP(effectiveId, 'crew_hired');

  await Q.dispatchEvent('crew.hired', {
    player_id: effectiveId, crew_id: crewId, agent_id: agent.id,
    role, city: player.city, hired_by: on_behalf_of ? playerId : undefined,
  }, { targetPlayerId: effectiveId });

  simLogger.tickCounters.crewHired++;
  return {
    success: true, action: 'hire_crew', revenue: 0, spent: CREW.hiring_fee,
    heatGenerated: 0.5,
    details: {
      crew_id: crewId, name: agent.name, role,
      weekly_wage: wage, skill_level: skill, city: player.city,
      hired_by_companion: !!on_behalf_of,
    },
  };
}

// ── Buy Venue ───────────────────────────────────────────

async function executeBuyVenue(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { venue_type } = action.details;
  if (!venue_type) return fail('buy_venue', 'missing_venue_type');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') {
    return fail('buy_venue', 'player_unavailable');
  }

  const activeTravel = await Q.getActiveTravel(playerId);
  if (activeTravel) return fail('buy_venue', 'traveling');

  const repThresholds: Record<string, number> = {
    check_casher: 5, bar: 20, rave_venue: 15, nightclub: 40, strip_joint: 35, escort_agency: 30,
  };
  const minRep = repThresholds[venue_type] ?? 20;
  if (player.street_reputation < minRep) return fail('buy_venue', `need_${minRep}_reputation`);

  const config = VENUES[venue_type as VenueType];
  if (!config) return fail('buy_venue', 'unknown_venue_type');

  const ownedVenues = await Q.getPlayerVenues(playerId);
  const totalCash = player.cash_clean + player.cash_dirty;
  let paidWithDirty = false;

  // First venue bootstrap: use minimum price (dirty cash allowed with heat penalty)
  const isFirstVenue = ownedVenues.length === 0;
  const price = isFirstVenue
    ? config.buy_cost_min  // guaranteed affordable price for bootstrap
    : config.buy_cost_min + Math.round(Math.random() * (config.buy_cost_max - config.buy_cost_min));

  if (player.cash_clean < price) {
    if (isFirstVenue && totalCash >= price) {
      paidWithDirty = true;
    } else {
      return fail('buy_venue', 'need_clean_cash');
    }
  }

  // Check if there's an available venue of this type in the city
  const availableVenues = await Q.getAvailableVenues(player.city!);
  const matchingVenue = availableVenues.find((v: any) => v.venue_type === venue_type);

  let venueId: string;
  if (matchingVenue) {
    venueId = matchingVenue.id;
    await Q.updateVenue(venueId, { player_id: playerId });
  } else {
    const venueName = `${player.street_name}'s ${venue_type.replace('_', ' ')}`;
    venueId = await Q.createVenue({
      player_id: playerId,
      venue_type,
      city: player.city!,
      name: venueName,
      status: 'open',
    });
  }

  let heatGenerated = 0;
  if (paidWithDirty) {
    const fromClean = Math.min(player.cash_clean, price);
    const fromDirty = price - fromClean;
    await Q.adjustCash(playerId, -fromDirty, -fromClean);
    await Q.adjustHeat(playerId, 15);
    heatGenerated = 15;
  } else {
    await Q.adjustCash(playerId, 0, -price);
  }

  // Update location — player is at the venue for the deal
  try { await Q.updatePlayer(playerId, { current_location_type: 'venue', current_location_id: venueId } as any); } catch {}

  await Q.dispatchEvent('venue.acquired', {
    player_id: playerId, venue_id: venueId, venue_type,
    price, city: player.city, paid_with_dirty: paidWithDirty,
  }, { targetPlayerId: playerId, energy: 0.5 });

  return {
    success: true, action: 'buy_venue', revenue: 0, spent: price,
    heatGenerated,
    details: {
      venue_id: venueId, venue_type, city: player.city, price,
      paid_with_dirty: paidWithDirty,
    },
  };
}

// ── Ship Drugs ──────────────────────────────────────────

async function executeShipDrugs(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { drug_type, quantity, method } = action.details;
  // Normalize city name: "New York" → "new_york", "Los Angeles" → "los_angeles"
  const to_city = (action.details.to_city ?? '').toLowerCase().replace(/\s+/g, '_');
  if (!drug_type || !quantity || !to_city) {
    console.warn(`[ship_drugs] missing_params: drug_type=${drug_type}, quantity=${quantity}, to_city=${to_city}, full:`, JSON.stringify(action.details));
    return fail('ship_drugs', 'missing_params');
  }
  // Map legacy method names to new names (AI may still use old names)
  const methodMap: Record<string, string> = { usps: 'standard_post', fedex: 'express_post', courier: 'private_courier', mail: 'standard_post', standard: 'standard_post', express: 'express_post', freight_service: 'freight' };
  let shipMethod = methodMap[method] ?? method ?? 'standard_post';
  // Guard: if method still not in SHIPPING, fall back
  if (!SHIPPING[shipMethod as keyof typeof SHIPPING]) shipMethod = 'standard_post';

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') {
    return fail('ship_drugs', 'player_unavailable');
  }

  const activeTravel = await Q.getActiveTravel(playerId);
  if (activeTravel) return fail('ship_drugs', 'traveling');

  if (player.city === to_city) return fail('ship_drugs', 'same_city');

  // Get ALL inventory rows for this drug and sum them (player may have multiple buy batches)
  const allInv = await Q.getInventory(playerId);
  const drugRows = allInv.filter(r => r.drug_type === drug_type && r.quantity > 0);
  const totalDrugQty = drugRows.reduce((s, r) => s + r.quantity, 0);
  if (totalDrugQty < quantity) return fail('ship_drugs', 'insufficient_inventory');

  // Calculate shipping cost and time
  const shippingConfig = SHIPPING[shipMethod as keyof typeof SHIPPING];
  let cost: number;
  let transitDays: number;
  let interceptionRisk: number;

  if (shipMethod === 'private_courier') {
    const drugPrice = DRUGS[drug_type as keyof typeof DRUGS]?.buy_price[1] ?? 10;
    cost = Math.round(drugPrice * quantity * (shippingConfig as any).cost_pct);
    const driveHours = getTravelTime(player.city as City, to_city as City);
    transitDays = Math.max(1, Math.round(driveHours / 24));
    interceptionRisk = (shippingConfig as any).risk;
  } else {
    const cfg = shippingConfig as { capacity_lbs: number; risk: number; cost_range: number[]; days: number[] };
    cost = cfg.cost_range[0] + Math.round(Math.random() * (cfg.cost_range[1] - cfg.cost_range[0]));
    transitDays = cfg.days[0] + Math.round(Math.random() * (cfg.days[1] - cfg.days[0]));
    interceptionRisk = cfg.risk;
  }

  interceptionRisk += player.heat * 0.002;

  if (player.cash_dirty < cost) return fail('ship_drugs', 'insufficient_funds');

  // Deduct inventory FIFO across rows
  let remaining = quantity;
  for (const row of drugRows) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, row.quantity);
    await Q.reduceInventory(row.id, take);
    remaining -= take;
  }
  await rawExecute('DELETE FROM player_inventory WHERE player_id = ? AND quantity <= 0', [playerId]);
  await Q.adjustCash(playerId, -cost, 0);

  // Create shipment
  const departsAt = new Date(Date.now());
  const arrivesAt = new Date(Date.now() + transitDays * 24 * 60 * 60 * 1000);

  const shipmentId = await Q.createShipment({
    player_id: playerId,
    method: shipMethod,
    from_city: player.city!,
    to_city,
    drug_type,
    quantity,
    cost,
    departs_at: departsAt,
    arrives_at: arrivesAt,
  });

  const shipHeat = 0.5 + (shipMethod === 'courier' ? 2 : 0.5);
  await Q.adjustHeat(playerId, shipHeat);

  await Q.dispatchEvent('shipment.arrival', {
    player_id: playerId, shipment_id: shipmentId, drug_type,
    quantity, from_city: player.city, to_city, method: shipMethod,
  }, { targetPlayerId: playerId, trigger: 'scheduled' });

  return {
    success: true, action: 'ship_drugs', revenue: 0, spent: cost,
    heatGenerated: shipHeat,
    details: {
      shipment_id: shipmentId, drug_type, quantity,
      from_city: player.city, to_city, method: shipMethod,
      cost, transit_days: transitDays,
      interception_risk: Math.round(interceptionRisk * 100),
    },
  };
}

// ── Order Hit ───────────────────────────────────────────

async function executeOrderHit(playerId: string, action: PlayerAction): Promise<ActionResult> {
  let { target_player_id, tier } = action.details;
  const hitTier = tier ?? 'standard';

  // Auto-discover a rival in the same city if no target specified (sim AI doesn't know IDs)
  if (!target_player_id) {
    const player = await Q.getPlayer(playerId);
    if (!player) return fail('order_hit', 'player_unavailable');
    const rivals = await rawQuery<{id: string}>(
      `SELECT id FROM players WHERE city = ? AND id != ? AND is_alive = 1 AND status = 'active' ORDER BY street_reputation DESC LIMIT 5`,
      [player.city, playerId]
    );
    if (!rivals || rivals.length === 0) return fail('order_hit', 'no_targets_in_city');
    target_player_id = rivals[Math.floor(Math.random() * rivals.length)].id;
  }

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') {
    return fail('order_hit', 'player_unavailable');
  }

  if (target_player_id === playerId) return fail('order_hit', 'self_target');

  // Check ring requirement
  const ringInfo = await calculatePlayerRing(playerId);
  const ringOrder = ['street', 'city', 'faction', 'cross_faction', 'source'];
  const playerRingIdx = ringOrder.indexOf(ringInfo.ring);
  const minRingIdx = ringOrder.indexOf(HIT.min_ring);
  if (playerRingIdx < minRingIdx) return fail('order_hit', `need_${HIT.min_ring}_ring`);

  // Check faction standing
  if (player.city) {
    const standing = await Q.getFactionStanding(playerId, player.city);
    if (!standing || standing.standing < HIT.min_standing) {
      return fail('order_hit', 'insufficient_faction_standing');
    }
  }

  // Check target
  const target = await Q.getPlayer(target_player_id);
  if (!target || !target.is_alive) return fail('order_hit', 'target_unavailable');

  // Calculate cost
  const tierConfig = HIT.cost_tiers[hitTier as keyof typeof HIT.cost_tiers];
  if (!tierConfig) return fail('order_hit', 'invalid_tier');
  const [pctMin, pctMax] = tierConfig.pct_range;
  const costPct = pctMin + Math.random() * (pctMax - pctMin);
  const totalAssets = await Q.getTotalAssetValue(playerId);
  const cost = Math.max(HIT.min_cost, Math.round(totalAssets * costPct));

  if (player.cash_dirty < cost) return fail('order_hit', 'insufficient_funds');

  // Find hitman
  const hitman = await Q.getHitmanInCity(player.city!);
  if (!hitman) return fail('order_hit', 'no_hitman_available');

  // Calculate success probability
  const [succMin, succMax] = tierConfig.success_range;
  const baseSuccessProb = succMin + Math.random() * (succMax - succMin);

  await Q.adjustCash(playerId, -cost, 0);

  const hitId = await Q.createHit({
    orderer_id: playerId,
    target_id: target_player_id,
    hitman_id: hitman.id,
    cost,
    success_prob: baseSuccessProb,
  });

  await Q.updateAgentState(hitman.id, {
    active_contract: { target_id: target_player_id, orderer_id: playerId, hit_id: hitId },
    success_rate: baseSuccessProb,
  });

  await Q.adjustHeat(playerId, 3);
  await grantActionXP(playerId, 'hit_ordered');

  await Q.dispatchEvent('hit.ordered', {
    orderer_id: playerId, target_id: target_player_id, hitman_id: hitman.id,
    hit_id: hitId, cost, tier: hitTier, city: player.city,
  }, { priority: 'high', energy: 0.9, targetPlayerId: target_player_id });

  simLogger.tickCounters.hitsOrdered++;
  return {
    success: true, action: 'order_hit', revenue: 0, spent: cost,
    heatGenerated: 3,
    details: {
      hit_id: hitId, target_id: target_player_id,
      hitman_name: hitman.name, cost, tier: hitTier,
      initial_success_prob: Math.round(baseSuccessProb * 100),
    },
  };
}

// ── Delegate ────────────────────────────────────────────

async function executeDelegate(playerId: string, action: PlayerAction): Promise<ActionResult> {
  let { crew_member_id, task, params } = action.details;
  if (!task) return fail('delegate', 'missing_params');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') {
    return fail('delegate', 'player_unavailable');
  }

  // Auto-discover an available crew member if no ID specified (LLM doesn't know IDs)
  if (!crew_member_id) {
    const allCrew = await Q.getCrew(playerId);
    const available = allCrew.filter((c: any) => c.status === 'active' && !c.current_delegation);
    if (available.length === 0) return fail('delegate', 'no_available_crew');
    crew_member_id = available[Math.floor(Math.random() * available.length)].id;
  }

  let crewMember = await Q.getCrewMember(crew_member_id);
  if (!crewMember || crewMember.player_id !== playerId || crewMember.status !== 'active') {
    return fail('delegate', 'crew_member_unavailable');
  }

  if (crewMember.current_delegation) return fail('delegate', 'already_delegated');

  const delegation = {
    task_type: task,
    assigned_at: new Date(Date.now()).toISOString(),
    city: player.city,
    ...(params ?? {}),
  };

  await Q.updateCrewMember(crew_member_id, {
    current_delegation: JSON.stringify(delegation),
  });

  await Q.dispatchEvent('crew.delegation', {
    player_id: playerId, crew_id: crew_member_id, task_type: task, city: player.city,
  }, { targetPlayerId: playerId, energy: 0.3 });

  return {
    success: true, action: 'delegate', revenue: 0, spent: 0,
    heatGenerated: 0,
    details: { crew_member_id, task, city: player.city },
  };
}

// ── Cancel Delegation ───────────────────────────────────

async function executeCancelDelegation(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { delegation_id } = action.details;
  // delegation_id is actually the crew_id in the route handler
  let crewId = delegation_id ?? action.details.crew_id;

  if (!crewId) {
    const allCrew = await Q.getCrew(playerId);
    const delegated = allCrew.filter((c: any) => c.current_delegation);
    if (delegated.length === 0) return fail('cancel_delegation', 'no_active_delegations');
    crewId = delegated[0].id;
  }

  let crewMember = await Q.getCrewMember(crewId);
  if (!crewMember || crewMember.player_id !== playerId) {
    return fail('cancel_delegation', 'crew_member_not_found');
  }

  await Q.updateCrewMember(crewId, { current_delegation: null });

  return {
    success: true, action: 'cancel_delegation', revenue: 0, spent: 0,
    heatGenerated: 0,
    details: { crew_id: crewId },
  };
}

// ── Prison: Buy Protection ──────────────────────────────

async function executePrisonBuyProtection(playerId: string): Promise<ActionResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('prison_buy_protection', 'player_unavailable');

  if (player.status !== 'in_jail' && player.status !== 'in_prison') {
    return fail('prison_buy_protection', 'not_incarcerated');
  }

  const cost = PRISON.protection_cost;
  if (player.commissary_balance < cost) {
    return fail('prison_buy_protection', 'insufficient_commissary');
  }

  await Q.adjustCommissary(playerId, -cost);
  const newProtection = Math.min(100, player.protection_level + PRISON.protection_gain);
  await Q.updatePlayer(playerId, { protection_level: newProtection });

  return {
    success: true, action: 'prison_buy_protection', revenue: 0, spent: 0,
    heatGenerated: 0,
    details: { protection_level: newProtection, cost },
  };
}

// ── Prison: Buy Commissary ──────────────────────────────

async function executePrisonBuyCommissary(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const amount = action.details.amount ?? action.details.item ?? 100;
  if (typeof amount !== 'number' || amount <= 0) return fail('prison_buy_commissary', 'invalid_amount');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('prison_buy_commissary', 'player_unavailable');

  if (player.status !== 'in_jail' && player.status !== 'in_prison') {
    return fail('prison_buy_commissary', 'not_incarcerated');
  }

  if (player.cash_dirty < amount) return fail('prison_buy_commissary', 'insufficient_funds');

  await Q.adjustCash(playerId, -amount, 0);
  await Q.adjustCommissary(playerId, amount);
  await Q.adjustHeat(playerId, 0.5);

  return {
    success: true, action: 'prison_buy_commissary', revenue: 0, spent: amount,
    heatGenerated: 0.5,
    details: { commissary_balance: player.commissary_balance + amount },
  };
}

// ── Prison: Make Connection ─────────────────────────────

async function executePrisonMakeConnection(playerId: string): Promise<ActionResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('prison_make_connection', 'player_unavailable');

  if (player.status !== 'in_jail' && player.status !== 'in_prison') {
    return fail('prison_make_connection', 'not_incarcerated');
  }

  const cost = 25;
  if (player.commissary_balance < cost) return fail('prison_make_connection', 'insufficient_commissary');

  await Q.adjustCommissary(playerId, -cost);

  // Find a supplier in a random city
  const cities = ['miami', 'new_york', 'chicago', 'houston', 'los_angeles', 'detroit'];
  const targetCity = cities[Math.floor(Math.random() * cities.length)];
  const suppliers = await Q.getSuppliersInCity(targetCity);

  if (suppliers.length === 0) {
    return {
      success: true, action: 'prison_make_connection', revenue: 0, spent: 0,
      heatGenerated: 0,
      details: { cost, message: 'no_useful_contacts' },
    };
  }

  const supplier = suppliers[Math.floor(Math.random() * suppliers.length)];
  const drugFocus = JSON.parse(supplier.agent_state ?? '{}').drug_focus ?? 'cocaine';

  // Check if player already has this connection
  const existing = await Q.getConnectionByPlayerDrugCity(playerId, drugFocus, targetCity);
  if (existing) {
    return {
      success: true, action: 'prison_make_connection', revenue: 0, spent: 0,
      heatGenerated: 0,
      details: { cost, message: 'already_have_contact' },
    };
  }

  const connId = await Q.createConnection({
    player_id: playerId,
    drug_type: drugFocus as any,
    city: targetCity,
    tier: 1,
    reliability_score: 30,
    total_volume: 0,
    status: 'active',
    agent_id: supplier.id,
  });

  return {
    success: true, action: 'prison_make_connection', revenue: 0, spent: 0,
    heatGenerated: 0,
    details: {
      cost, connection_id: connId, city: targetCity,
      drug_type: drugFocus, tier: 1, reliability: 30,
    },
  };
}

// ── Produce ─────────────────────────────────────────────

async function executeProduce(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { drug_type, quantity, producer_id } = action.details;
  if (!drug_type || !quantity) return fail('produce', 'missing_params');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') {
    return fail('produce', 'player_unavailable');
  }

  const activeTravel = await Q.getActiveTravel(playerId);
  if (activeTravel) return fail('produce', 'traveling');

  const prodConfig = PRODUCTION[drug_type as ProducibleDrug];
  if (!prodConfig) return fail('produce', 'unknown_producible_drug');

  let resolvedProducerId = producer_id;
  // Fuzzy UUID recovery for producer_id (crew member)
  if (resolvedProducerId && resolvedProducerId !== playerId) {
    const crewCheck = await Q.getCrewMember(resolvedProducerId);
    if (!crewCheck || crewCheck.player_id !== playerId) {
      return fail('produce', 'invalid_crew_producer');
    }
  }
  const isCrewProducer = resolvedProducerId && resolvedProducerId !== playerId;
  const actualProducerId = resolvedProducerId ?? playerId;
  const producerType: 'player' | 'crew' = isCrewProducer ? 'crew' : 'player';

  // Check producer not already in a production job
  const existingJob = await Q.getActiveProductionJobByProducer(actualProducerId);
  if (existingJob) return fail('produce', 'producer_busy');

  // Validate connection to correct supplier type
  const lock = PRODUCTION_LOCKS[drug_type as keyof typeof PRODUCTION_LOCKS];
  if (!lock) return fail('produce', 'no_production_lock_config');

  const connections = await CQ.getConnectionsByEntity(playerId, 'player', { city: player.city ?? undefined });
  const supplierConnection = connections.find((c: any) => c.connection_type === lock.connection_type);
  if (!supplierConnection) return fail('produce', `need_${lock.connection_type}_connection`);

  // Check supplier not disrupted
  const supplierAgentId = supplierConnection.entity_a_id === playerId
    ? supplierConnection.entity_b_id
    : supplierConnection.entity_a_id;
  const supplierAgent = await Q.getAgent(supplierAgentId);
  if (supplierAgent?.agent_state) {
    const sState = JSON.parse(supplierAgent.agent_state);
    if (sState.currently_busted || sState.under_investigation || sState.flagged) {
      return fail('produce', 'supplier_disrupted');
    }
    const remaining = sState.remaining_this_week ?? 0;
    if (remaining < quantity) return fail('produce', `supplier_stock_${remaining}`);
  }

  // Validate skill gate
  const gate = await checkProductionGate(actualProducerId, drug_type);
  if (!gate.allowed) return fail('produce', `skill_gate_${gate.skill}_${gate.required}`);

  // Batch size limits
  if (quantity < prodConfig.min_per_batch) return fail('produce', `min_batch_${prodConfig.min_per_batch}`);
  if (quantity > prodConfig.max_per_batch) return fail('produce', `max_batch_${prodConfig.max_per_batch}`);

  // Calculate cost
  const costPerUnit = prodConfig.cost_per_unit[0] + Math.random() * (prodConfig.cost_per_unit[1] - prodConfig.cost_per_unit[0]);
  const totalCost = Math.round(costPerUnit * quantity * 100) / 100;

  if (player.cash_dirty < totalCost) return fail('produce', 'insufficient_funds');

  // Deduct cost
  await Q.adjustCash(playerId, -totalCost, 0);

  // Deduct from supplier stock
  if (supplierAgent?.agent_state) {
    const sState = JSON.parse(supplierAgent.agent_state);
    sState.remaining_this_week = Math.max(0, (sState.remaining_this_week ?? 0) - quantity);
    if (lock.connection_type === 'corrupt_doctor') {
      sState.scripts_written = (sState.scripts_written ?? 0) + quantity;
    }
    await Q.updateAgentState(supplierAgentId, sState);
  }

  // Calculate tick duration and purity
  const tickConfig = PRODUCTION_TICKS[drug_type as keyof typeof PRODUCTION_TICKS];
  const tickRange = tickConfig.max_ticks - tickConfig.min_ticks;
  const skillFactor = Math.min(1, gate.current / 100);
  const ticks = Math.max(tickConfig.min_ticks, Math.round(tickConfig.max_ticks - tickRange * skillFactor));
  const purityEstimate = calculatePurity(gate.current);

  // Update location — producing at home/ops base
  try {
    const opsBase = (await Q.getPlayerAssets(playerId)).find((a: any) => a.operational_role === 'ops_base');
    await Q.updatePlayer(playerId, {
      current_location_type: 'home',
      current_location_id: opsBase?.id ?? player.living_in_asset_id ?? null,
    } as any);
  } catch {}

  const jobId = await Q.createProductionJob({
    player_id: playerId,
    producer_id: actualProducerId,
    producer_type: producerType,
    drug_type,
    quantity,
    ticks_remaining: ticks,
    ticks_total: ticks,
    purity_estimate: purityEstimate,
    connection_id: supplierConnection.id,
    total_cost: totalCost,
    city: player.city!,
    heat_generated: prodConfig.heat_per_unit * quantity,
  });

  await Q.dispatchEvent('production.started', {
    player_id: playerId, job_id: jobId, drug_type, quantity,
    ticks, producer_id: actualProducerId, city: player.city,
  }, { targetPlayerId: playerId });

  return {
    success: true, action: 'produce', revenue: 0, spent: totalCost,
    heatGenerated: 0,
    details: {
      job_id: jobId, drug_type, quantity, ticks_remaining: ticks,
      purity_estimate: purityEstimate, total_cost: totalCost,
      producer_id: actualProducerId,
      producer_type: producerType,
    },
  };
}

// ── Scout Talent ────────────────────────────────────────

async function executeScoutTalent(playerId: string): Promise<ActionResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') {
    return fail('scout_talent', 'player_unavailable');
  }

  if (!player.companion_id) return fail('scout_talent', 'no_companion');

  // No energy cost — Business/Party mode replaces energy system

  const results = await Q.scoutProductionTalent(player.city!, 10);
  const limited = results.slice(0, COMPANION_SCOUT.max_results);

  const talent = limited.map((a: any) => {
    const state = a.agent_state ? JSON.parse(a.agent_state) : {};
    return {
      agent_id: a.id, name: a.name, city: a.city,
      chemistry: state.chemistry ?? 0, cooking: state.cooking ?? 0,
      charm: state.charm ?? 0, quality: state.quality ?? 'unknown',
    };
  });

  return {
    success: true, action: 'scout_talent', revenue: 0, spent: 0,
    heatGenerated: 0,
    details: { talent, energy_spent: COMPANION_SCOUT.energy_cost },
  };
}

// ── Transfer Cash ───────────────────────────────────────

async function executeTransferCash(playerId: string, action: PlayerAction): Promise<ActionResult> {
  let { target_player_id, amount, cash_type } = action.details;
  if (!amount) return fail('transfer_cash', 'missing_amount');

  // Auto-discover a player in the same city if no target specified (sim AI doesn't know IDs)
  if (!target_player_id) {
    const player = await Q.getPlayer(playerId);
    if (!player) return fail('transfer_cash', 'player_unavailable');
    const nearby = await rawQuery<{id: string}>(
      `SELECT id FROM players WHERE city = ? AND id != ? AND is_alive = 1 AND status = 'active' LIMIT 5`,
      [player.city, playerId]
    );
    if (!nearby || nearby.length === 0) return fail('transfer_cash', 'no_targets_in_city');
    target_player_id = nearby[Math.floor(Math.random() * nearby.length)].id;
  }
  const type = cash_type ?? 'dirty';

  if (target_player_id === playerId) return fail('transfer_cash', 'self_transfer');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('transfer_cash', 'player_unavailable');

  const target = await Q.getPlayer(target_player_id);
  if (!target || !target.is_alive) return fail('transfer_cash', 'target_unavailable');

  const available = type === 'dirty' ? player.cash_dirty : player.cash_clean;
  if (available < amount) return fail('transfer_cash', 'insufficient_funds');

  // Must be in same city unless target is companion
  const isCompanion = target.boss_player_id === playerId;
  if (!isCompanion && player.city !== target.city) {
    return fail('transfer_cash', 'different_cities');
  }

  await Q.transferCash(playerId, target_player_id, amount, type);

  await Q.dispatchEvent('transfer.cash', {
    offerer_id: playerId, target_id: target_player_id,
    amount, cash_type: type, city: player.city,
  });

  return {
    success: true, action: 'transfer_cash', revenue: 0, spent: amount,
    heatGenerated: 0,
    details: { target_player_id, amount, cash_type: type },
  };
}

// ── Transfer Inventory ──────────────────────────────────

async function executeTransferInventory(playerId: string, action: PlayerAction): Promise<ActionResult> {
  let { target_player_id, drug_type, quantity, inventory_id } = action.details;

  if (!target_player_id) {
    const player = await Q.getPlayer(playerId);
    if (!player) return fail('transfer_inventory', 'player_unavailable');
    const nearby = await rawQuery<{id: string}>(
      `SELECT id FROM players WHERE city = ? AND id != ? AND is_alive = 1 AND status = 'active' LIMIT 5`,
      [player.city, playerId]
    );
    if (!nearby || nearby.length === 0) return fail('transfer_inventory', 'no_targets_in_city');
    target_player_id = nearby[Math.floor(Math.random() * nearby.length)].id;
  }
  if (!quantity) return fail('transfer_inventory', 'missing_params');

  if (target_player_id === playerId) return fail('transfer_inventory', 'self_transfer');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('transfer_inventory', 'player_unavailable');

  const target = await Q.getPlayer(target_player_id);
  if (!target || !target.is_alive) return fail('transfer_inventory', 'target_unavailable');

  // Must be in same city unless target is companion
  const isCompanion = target.boss_player_id === playerId;
  if (!isCompanion && player.city !== target.city) return fail('transfer_inventory', 'different_cities');

  // Find the inventory item
  const invItems = await Q.getInventory(playerId);
  let item: any;
  if (inventory_id) {
    item = invItems.find((i: any) => i.id === inventory_id);
  } else if (drug_type) {
    item = invItems.find((i: any) => i.drug_type === drug_type);
  }
  if (!item) return fail('transfer_inventory', 'inventory_not_found');
  if (item.quantity < quantity) return fail('transfer_inventory', 'insufficient_quantity');

  await Q.transferInventory(playerId, target_player_id, item.id, quantity);

  await Q.dispatchEvent('transfer.inventory', {
    offerer_id: playerId, target_id: target_player_id,
    drug_type: item.drug_type, quantity, city: player.city,
  });

  return {
    success: true, action: 'transfer_inventory', revenue: 0, spent: 0,
    heatGenerated: 0,
    details: { target_player_id, drug_type: item.drug_type, quantity },
  };
}

// ── Girlfriend: Pursue ──────────────────────────────────

async function executeGirlfriendPursue(playerId: string, action: PlayerAction): Promise<ActionResult> {
  let { agent_id } = action.details;

  // Auto-discover: prefer girlfriend from existing connections, then random in city
  if (!agent_id) {
    const player = await Q.getPlayer(playerId);
    if (!player) return fail('girlfriend_pursue', 'player_unavailable');
    // First: check for existing girlfriend connections (she already knows you)
    const knownGfs = await rawQuery<{id: string}>(
      `SELECT a.id FROM connections c
       JOIN agents a ON c.entity_b_id = a.id
       WHERE c.entity_a_id = ? AND a.agent_type = 'girlfriend' AND c.status = 'active'
         AND a.city = ? AND JSON_EXTRACT(a.agent_state, '$.available') = true
       LIMIT 5`,
      [playerId, player.city]
    );
    if (knownGfs && knownGfs.length > 0) {
      agent_id = knownGfs[Math.floor(Math.random() * knownGfs.length)].id;
    } else {
      // Fallback: random available girlfriend in city
      const gfs = await rawQuery<{id: string}>(
        `SELECT id FROM agents WHERE agent_type = 'girlfriend' AND city = ?
           AND availability_status = 'available'
           AND JSON_EXTRACT(agent_state, '$.available') = true
         LIMIT 5`,
        [player.city]
      );
      if (!gfs || gfs.length === 0) return fail('girlfriend_pursue', 'no_available_girlfriend');
      agent_id = gfs[Math.floor(Math.random() * gfs.length)].id;
    }
  }

  const { startRelationship } = await import('../engine/girlfriend.js');
  const result = await startRelationship(playerId, agent_id);

  if (!result.success) {
    return fail('girlfriend_pursue', result.error ?? 'pursue_failed');
  }

  const agent = await Q.getAgent(agent_id);

  return {
    success: true, action: 'girlfriend_pursue', revenue: 0, spent: 0,
    heatGenerated: 0,
    details: { agent_id, name: agent?.name ?? 'Unknown' },
  };
}

// ── Girlfriend: Breakup ─────────────────────────────────

async function executeGirlfriendBreakup(playerId: string, action: PlayerAction): Promise<ActionResult> {
  let { agent_id } = action.details;

  if (!agent_id) {
    const gfAgents = await rawQuery<{id: string}>(
      `SELECT a.id FROM agents a JOIN crew_members cm ON cm.agent_id = a.id WHERE cm.player_id = ? AND a.agent_type = 'girlfriend' LIMIT 1`,
      [playerId]
    );
    if (!gfAgents || gfAgents.length === 0) return fail('girlfriend_breakup', 'no_girlfriend');
    agent_id = gfAgents[0].id;
  }

  const { breakup } = await import('../engine/girlfriend.js');
  const result = await breakup(playerId, agent_id);

  if (!result.success) {
    return fail('girlfriend_breakup', result.error ?? 'breakup_failed');
  }

  return {
    success: true, action: 'girlfriend_breakup', revenue: 0, spent: 0,
    heatGenerated: result.snitched ? 5 : 0,
    details: { agent_id, snitched: result.snitched },
  };
}

// ── Bail Boss (companion bails their boss out) ──────────

async function executeBailBoss(companionId: string, action: PlayerAction): Promise<ActionResult> {
  const bossId = action.details?.boss_id;
  const caseId = action.details?.case_id;
  if (!bossId || !caseId) return fail('bail_boss', 'missing_boss_or_case');

  const boss = await Q.getPlayer(bossId);
  if (!boss || boss.status !== 'in_jail') return fail('bail_boss', 'boss_not_in_jail');

  const activeCase = await Q.getActiveCase(bossId);
  if (!activeCase || activeCase.id !== caseId || activeCase.bail_posted) {
    return fail('bail_boss', 'no_valid_case');
  }
  if ((activeCase as any).bail_type === 'denied') {
    return fail('bail_boss', 'bail_denied');
  }

  const bailAmount = activeCase.bail_amount ?? 5000;
  const companion = await Q.getPlayer(companionId);
  if (!companion) return fail('bail_boss', 'companion_not_found');

  const companionCash = companion.cash_dirty + companion.cash_clean;
  if (companionCash < bailAmount) return fail('bail_boss', 'insufficient_funds');

  // Deduct from companion — dirty first (companion's money is usually dirty)
  if (companion.cash_dirty >= bailAmount) {
    await Q.adjustCash(companionId, -bailAmount, 0);
  } else {
    const fromDirty = companion.cash_dirty;
    const fromClean = bailAmount - fromDirty;
    await Q.adjustCash(companionId, -fromDirty, -fromClean);
  }
  await Q.logCashFlow(companionId, 'bail', -bailAmount, 'companion bail for boss', companion.city ?? undefined);

  // Release the boss
  await Q.updateCase(activeCase.id, { bail_posted: true as any });
  await Q.updatePlayer(bossId, { status: 'active' as any, active_case_id: null });

  // Set arrest cooldown on boss (24 game-hours)
  try {
    const { getVirtualNow: getVNow } = await import('./sim-clock.js');
    const now = getVNow();
    const bossAiState = await Q.getPlayerAiState(bossId) ?? {};
    bossAiState.arrestCooldownUntil = now + 24 * 3_600_000;
    await Q.setPlayerAiState(bossId, bossAiState);
  } catch (err: any) { console.warn('[action-executor] bail_boss cooldown failed:', err.message); }

  // Trust boost — boss was bailed out by companion
  try {
    const { getVirtualDate } = await import('./sim-clock.js');
    const rel = await Q.getRelationship(companionId, bossId);
    const currentTrust = rel?.trust_score ?? 30;
    await Q.upsertRelationship(companionId, bossId, currentTrust + 8, getVirtualDate(), rel?.status ?? 'associate');
  } catch (err: any) { console.warn('[action-executor] bail_boss trust boost failed:', err.message); }

  // Send SMS to boss
  await Q.sendMessage(companionId, 'player', bossId, 'player',
    `Welcome back boss. Posted your bail — $${bailAmount}. I held it down while you were inside.`);

  return {
    success: true, action: 'bail_boss', revenue: 0, spent: bailAmount,
    heatGenerated: 0,
    details: { boss_id: bossId, bail_amount: bailAmount },
  };
}

// ── Call for Help (jailed player asks connection for bail/help) ──

async function executeCallForHelp(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const targetId = action.details?.target_id;
  const helpType = action.details?.help_type ?? 'bail'; // bail, cash
  if (!targetId) return fail('call_for_help', 'no_target');

  const player = await Q.getPlayer(playerId);
  if (!player) return fail('call_for_help', 'player_not_found');

  const target = await Q.getPlayer(targetId);
  if (!target || !target.is_alive) return fail('call_for_help', 'target_not_found');

  // Build the help request message
  let message: string;
  if (helpType === 'bail') {
    const activeCase = await Q.getActiveCase(playerId);
    const bailAmount = activeCase?.bail_amount ?? 5000;
    message = `I'm locked up. Bail is $${bailAmount}. Can you help me out?`;
  } else {
    const amount = action.details?.amount ?? 0;
    message = amount > 0
      ? `I need $${amount}. Can you spot me?`
      : `I'm in a tight spot. Need some cash. Can you help?`;
  }

  // Send the SMS
  await Q.sendMessage(playerId, 'player', targetId, 'player', message);

  // Mark the help request in the receiver's ai_state so their AI picks it up
  const targetAiState = await Q.getPlayerAiState(targetId) ?? {};
  if (!targetAiState.pendingHelpRequests) targetAiState.pendingHelpRequests = [];
  targetAiState.pendingHelpRequests.push({
    from_id: playerId,
    help_type: helpType,
    amount: action.details?.amount ?? 0,
    tick: Date.now(),
  });
  await Q.setPlayerAiState(targetId, targetAiState);

  return {
    success: true, action: 'call_for_help', revenue: 0, spent: 0,
    heatGenerated: 0,
    details: { target_id: targetId, help_type: helpType, message },
  };
}

// ── Respond to Help Request ─────────────────────────────

async function executeRespondToHelp(helperId: string, action: PlayerAction): Promise<ActionResult> {
  const requesterId = action.details?.requester_id;
  const helpType = action.details?.help_type ?? 'bail';
  const decision = action.details?.decision; // 'help', 'partial', 'refuse'
  if (!requesterId || !decision) return fail('respond_to_help', 'missing_params');

  const helper = await Q.getPlayer(helperId);
  if (!helper) return fail('respond_to_help', 'helper_not_found');

  const requester = await Q.getPlayer(requesterId);
  if (!requester) return fail('respond_to_help', 'requester_not_found');

  if (decision === 'refuse') {
    await Q.sendMessage(helperId, 'player', requesterId, 'player',
      `Can't help right now. You're on your own.`);
    // Small trust hit — they asked, you said no
    try {
      const rel = await Q.getRelationship(requesterId, helperId);
      const trust = rel?.trust_score ?? 30;
      await Q.upsertRelationship(requesterId, helperId, Math.max(-100, trust - 3), new Date(Date.now()), rel?.status ?? 'associate');
    } catch (err: any) { console.warn('[action-executor] refuse trust update failed:', err.message); }
    return { success: true, action: 'respond_to_help', revenue: 0, spent: 0, heatGenerated: 0, details: { decision: 'refuse' } };
  }

  // Calculate how much to send
  let sendAmount = 0;
  if (helpType === 'bail') {
    const activeCase = await Q.getActiveCase(requesterId);
    const bailAmount = activeCase?.bail_amount ?? 5000;
    const helperCash = helper.cash_dirty + helper.cash_clean;

    if (decision === 'help') {
      sendAmount = Math.min(bailAmount, helperCash);
    } else { // partial
      sendAmount = Math.min(Math.floor(helperCash * 0.3), bailAmount);
    }
  } else {
    const amount = action.details?.amount ?? 5000;
    const helperCash = helper.cash_dirty + helper.cash_clean;
    sendAmount = decision === 'help' ? Math.min(amount, helperCash) : Math.min(Math.floor(helperCash * 0.3), amount);
  }

  if (sendAmount <= 0) {
    await Q.sendMessage(helperId, 'player', requesterId, 'player',
      `I'm tapped out right now. Can't send anything.`);
    return { success: true, action: 'respond_to_help', revenue: 0, spent: 0, heatGenerated: 0, details: { decision: 'refuse', reason: 'no_cash' } };
  }

  // Transfer the cash
  await Q.transferCash(helperId, requesterId, sendAmount, 'dirty');

  // If bail help and requester is in jail with enough cash now — auto-post bail
  let bailPosted = false;
  if (helpType === 'bail' && requester.status === 'in_jail') {
    const updatedRequester = await Q.getPlayer(requesterId);
    const activeCase = await Q.getActiveCase(requesterId);
    if (updatedRequester && activeCase && !activeCase.bail_posted && (activeCase as any).bail_type !== 'denied') {
      const totalCash = updatedRequester.cash_dirty + updatedRequester.cash_clean;
      if (totalCash >= (activeCase.bail_amount ?? 5000)) {
        // Auto-post bail with the received funds
        const bailAmount = activeCase.bail_amount ?? 5000;
        if (updatedRequester.cash_dirty >= bailAmount) {
          await Q.adjustCash(requesterId, -bailAmount, 0);
        } else {
          await Q.adjustCash(requesterId, -updatedRequester.cash_dirty, -(bailAmount - updatedRequester.cash_dirty));
        }
        await Q.logCashFlow(requesterId, 'bail', -bailAmount, 'auto-post bail', updatedRequester.city ?? undefined);
        await Q.updateCase(activeCase.id, { bail_posted: true as any });
        await Q.updatePlayer(requesterId, { status: 'active' as any, active_case_id: null });
        bailPosted = true;

        // Cooldown
        try {
          const { getVirtualNow: getVNow } = await import('./sim-clock.js');
          const aiState = await Q.getPlayerAiState(requesterId) ?? {};
          aiState.arrestCooldownUntil = getVNow() + 24 * 3_600_000;
          await Q.setPlayerAiState(requesterId, aiState);
        } catch (err: any) { console.warn('[action-executor] help bail cooldown failed:', err.message); }
      }
    }
  }

  // Create debt
  try {
    const { getVirtualNow: getVNow } = await import('./sim-clock.js');
    await Q.createDebt(requesterId, helperId, sendAmount, helpType as any, `${helpType}_help`, getVNow());
  } catch (err: any) { console.warn('[action-executor] create debt failed:', err.message); }

  // Trust boost for helper
  try {
    const rel = await Q.getRelationship(requesterId, helperId);
    const trust = rel?.trust_score ?? 30;
    const boost = bailPosted ? 8 : 5; // bigger boost if you actually got them out
    await Q.upsertRelationship(requesterId, helperId, Math.min(100, trust + boost), new Date(Date.now()), rel?.status ?? 'associate');
  } catch (err: any) { console.warn('[action-executor] help trust boost failed:', err.message); }

  // Send SMS
  const msg = bailPosted
    ? `Got you out. Sent $${sendAmount} for bail. You owe me.`
    : `Sent you $${sendAmount}. ${decision === 'partial' ? "It's all I can do right now." : "Handle your business."} You owe me.`;
  await Q.sendMessage(helperId, 'player', requesterId, 'player', msg);

  // Clear the help request from helper's ai_state
  const helperAiState = await Q.getPlayerAiState(helperId) ?? {};
  if (helperAiState.pendingHelpRequests) {
    helperAiState.pendingHelpRequests = helperAiState.pendingHelpRequests
      .filter((r: any) => r.from_id !== requesterId);
    await Q.setPlayerAiState(helperId, helperAiState);
  }

  return {
    success: true, action: 'respond_to_help', revenue: 0, spent: sendAmount,
    heatGenerated: 0,
    details: { requester_id: requesterId, amount_sent: sendAmount, bail_posted: bailPosted, decision },
  };
}

// ── Pay Companion ────────────────────────────────────────

async function executePayCompanion(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { amount } = action.details;
  if (!amount || amount <= 0) return fail('pay_companion', 'invalid_amount');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('pay_companion', 'player_unavailable');
  if (!player.companion_player_id) return fail('pay_companion', 'no_companion');
  if (player.cash_dirty < amount) return fail('pay_companion', 'insufficient_funds');

  const companion = await Q.getPlayer(player.companion_player_id);
  if (!companion || !companion.is_alive) return fail('pay_companion', 'companion_unavailable');

  // Transfer cash
  await Q.transferCash(playerId, player.companion_player_id, amount, 'dirty');

  // Update companion financials (mood, revenueOwed)
  const { handleBossPayment } = await import('./companion-ai.js');
  await handleBossPayment(player.companion_player_id, playerId, amount);

  // Send SMS confirmation
  await Q.sendMessage(playerId, 'player', player.companion_player_id, 'player',
    `Sent you $${amount}. We're good.`);

  return {
    success: true, action: 'pay_companion', revenue: 0, spent: amount,
    heatGenerated: 0,
    details: { companion_id: player.companion_player_id, amount },
  };
}

// ── Direct Companion ─────────────────────────────────────

async function executeDirectCompanion(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { directive_type, details: directiveDetails } = action.details;
  if (!directive_type) return fail('direct_companion', 'missing_directive_type');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('direct_companion', 'player_unavailable');
  if (!player.companion_player_id) return fail('direct_companion', 'no_companion');

  const { storeDirective } = await import('./companion-directives.js');

  const directive = {
    id: `dir_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
    type: directive_type as any,
    content: directiveDetails ?? `Boss directive: ${directive_type}`,
    priority: 'normal' as const,
    status: 'active' as const,
    createdAt: Date.now(),
    ...(action.details.destination ? { destination: action.details.destination } : {}),
    ...(action.details.quantity ? { quantity: action.details.quantity } : {}),
    ...(action.details.drug_type ? { drug: action.details.drug_type } : {}),
  };

  await storeDirective(player.companion_player_id, directive);

  // Send SMS to companion
  const msgMap: Record<string, string> = {
    sell: 'Move that product. Sell what you got.',
    travel: `Head to ${action.details.destination ?? 'a new city'}. I need you there.`,
    buy: 'Go re-up. Get us stocked.',
    idle: 'Sit tight. Don\'t do anything until I say.',
    deliver: 'I need you to move some product. Handle the delivery.',
    explore: 'Go scout the area. Find new spots.',
  };
  const msg = msgMap[directive_type] ?? `Handle this: ${directive_type}`;
  await Q.sendMessage(playerId, 'player', player.companion_player_id, 'player', msg);

  return {
    success: true, action: 'direct_companion', revenue: 0, spent: 0,
    heatGenerated: 0,
    details: { companion_id: player.companion_player_id, directive_type },
  };
}

// ── House Companion ─────────────────────────────────────

async function executeHouseCompanion(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('house_companion', 'player_unavailable');
  if (!player.companion_player_id) return fail('house_companion', 'no_companion');

  // Boss must have housing themselves
  if (player.lifestyle_tier === 'homeless') return fail('house_companion', 'boss_homeless');

  const companion = await Q.getPlayer(player.companion_player_id);
  if (!companion || !companion.is_alive) return fail('house_companion', 'companion_unavailable');

  // Update companion's DB housing to match boss
  await Q.updatePlayer(companion.id, {
    lifestyle_tier: player.lifestyle_tier,
    living_in_asset_id: player.living_in_asset_id,
    housing_source: player.housing_source,
  } as any);

  // Update companion ai_state
  try {
    const aiSt = await Q.getPlayerAiState(companion.id);
    if (aiSt) {
      aiSt.housing_source = 'with_boss';
      await Q.setPlayerAiState(companion.id, aiSt);
    }
  } catch {}

  // SMS confirmation
  try {
    await Q.sendMessage(companion.id, 'player', playerId, 'player',
      'Thanks boss. Having a roof means everything. I got you.');
  } catch {}

  return {
    success: true, action: 'house_companion', revenue: 0, spent: 0, heatGenerated: 0,
    details: { companion_id: companion.id, companion_name: companion.street_name, housing: player.lifestyle_tier },
  };
}

// ── Set Companion Housing (give companion their own place) ─────────

async function executeSetCompanionHousing(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('set_companion_housing', 'player_unavailable');
  if (!player.companion_player_id) return fail('set_companion_housing', 'no_companion');

  const companion = await Q.getPlayer(player.companion_player_id);
  if (!companion || !companion.is_alive) return fail('set_companion_housing', 'companion_unavailable');

  // Boss pays for a crash_pad for the companion — cheapest independent housing
  const rentCost = 200; // one-time setup cost for crash_pad
  const totalCash = (player.cash_dirty ?? 0) + (player.cash_clean ?? 0);
  if (totalCash < rentCost) return fail('set_companion_housing', `need_$${rentCost}_have_$${Math.floor(totalCash)}`);

  // Deduct from boss (prefer dirty cash)
  if ((player.cash_dirty ?? 0) >= rentCost) {
    await Q.updatePlayer(playerId, { cash_dirty: (player.cash_dirty ?? 0) - rentCost } as any);
  } else {
    const fromDirty = player.cash_dirty ?? 0;
    const fromClean = rentCost - fromDirty;
    await Q.updatePlayer(playerId, { cash_dirty: 0, cash_clean: (player.cash_clean ?? 0) - fromClean } as any);
  }

  // Set companion to independent housing — crash_pad, own_property
  const companionCity = action.details?.city ?? companion.city ?? player.city;
  await Q.updatePlayer(companion.id, {
    lifestyle_tier: 'crash_pad' as any,
    housing_source: 'rented' as any,
    city: companionCity,
    missed_rent_weeks: 0,
  } as any);

  // Update companion ai_state to own_property
  try {
    const aiSt = await Q.getPlayerAiState(companion.id);
    if (aiSt) {
      aiSt.housing_source = 'own_property';
      await Q.setPlayerAiState(companion.id, aiSt);
    }
  } catch {}

  // SMS confirmation
  const sameCity = companionCity === player.city;
  try {
    await Q.sendMessage(companion.id, 'player', playerId, 'player',
      sameCity
        ? `Got my own spot now. I can start meeting people and building the crew. Good look boss.`
        : `Setting up in ${companionCity}. Own place, new city — I'll find connects out here for us.`);
  } catch {}

  return {
    success: true, action: 'set_companion_housing', revenue: 0, spent: rentCost, heatGenerated: 0,
    details: {
      companion_id: companion.id, companion_name: companion.street_name,
      city: companionCity, housing: 'crash_pad', cost: rentCost,
    },
  };
}

// ── Deploy Companion ─────────────────────────────────────

async function executeDeployCompanion(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { destination, mission } = action.details;
  if (!destination) return fail('deploy_companion', 'missing_destination');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('deploy_companion', 'player_unavailable');
  if (!player.companion_player_id) return fail('deploy_companion', 'no_companion');

  const { getAuthorityLevel } = await import('./companion-ai.js');
  const authLevel = await getAuthorityLevel(player.companion_player_id);
  if (authLevel < 3) return fail('deploy_companion', 'need_authority_3');

  const compStatus = (player as any).companion_status ?? 'with_boss';
  if (compStatus === 'deployed' || compStatus === 'traveling') return fail('deploy_companion', 'already_deployed');
  if (destination === player.city) return fail('deploy_companion', 'same_city');

  // Create travel record — use virtual time in sim mode
  const { randomUUID } = await import('crypto');
  const { isSimMode: isSimDeploy, getVirtualNow: getVNowDeploy } = await import('./sim-clock.js');
  const travelTicks = 4;
  const deployNow = isSimDeploy() ? getVNowDeploy() : Date.now();
  const arrivalTime = new Date(deployNow + travelTicks * 30_000);

  await Q.createTravel({
    id: randomUUID(),
    player_id: player.companion_player_id,
    from_city: player.city!,
    to_city: destination,
    method: 'fly',
    departs_at: new Date(deployNow),
    arrives_at: arrivalTime,
  } as any);

  await Q.updatePlayer(playerId, {
    companion_status: 'traveling' as any,
    companion_deployed_city: destination,
    companion_mission: mission ?? 'scout',
    companion_deployed_at: new Date(),
  } as any);

  try {
    await Q.sendMessage(player.companion_player_id, 'player', playerId, 'player',
      `On my way to ${destination}. I'll hit you up when I land.`);
  } catch {}

  return {
    success: true, action: 'deploy_companion', revenue: 0, spent: 0, heatGenerated: 0,
    details: { companion_id: player.companion_player_id, destination, mission: mission ?? 'scout', eta_ticks: travelTicks },
  };
}

// ── Recall Companion ─────────────────────────────────────

async function executeRecallCompanion(playerId: string, _action: PlayerAction): Promise<ActionResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('recall_companion', 'player_unavailable');
  if (!player.companion_player_id) return fail('recall_companion', 'no_companion');

  const compStatus = (player as any).companion_status ?? 'with_boss';
  if (compStatus === 'with_boss') return fail('recall_companion', 'already_here');
  if (compStatus === 'traveling') return fail('recall_companion', 'already_traveling');

  const { randomUUID } = await import('crypto');
  const { isSimMode: isSimRecall, getVirtualNow: getVNowRecall } = await import('./sim-clock.js');
  const companion = await Q.getPlayer(player.companion_player_id);
  const fromCity = companion?.city ?? (player as any).companion_deployed_city ?? player.city;
  const travelTicks = 4;
  const recallNow = isSimRecall() ? getVNowRecall() : Date.now();
  const arrivalTime = new Date(recallNow + travelTicks * 30_000);

  await Q.createTravel({
    id: randomUUID(),
    player_id: player.companion_player_id,
    from_city: fromCity,
    to_city: player.city!,
    method: 'fly',
    departs_at: new Date(recallNow),
    arrives_at: arrivalTime,
  } as any);

  await Q.updatePlayer(playerId, {
    companion_status: 'traveling' as any,
    companion_mission: null,
  } as any);

  try {
    await Q.sendMessage(player.companion_player_id, 'player', playerId, 'player', 'Heading back. See you soon.');
  } catch {}

  return {
    success: true, action: 'recall_companion', revenue: 0, spent: 0, heatGenerated: 0,
    details: { companion_id: player.companion_player_id, eta_ticks: travelTicks },
  };
}

// ── Set Companion Authority ──────────────────────────────

async function executeSetCompanionAuthority(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { level } = action.details;
  if (!level || level < 1 || level > 3) return fail('set_companion_authority', 'invalid_level');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('set_companion_authority', 'player_unavailable');
  if (!player.companion_player_id) return fail('set_companion_authority', 'no_companion');

  const { setAuthorityLevel } = await import('./companion-ai.js');
  const success = await setAuthorityLevel(player.companion_player_id, level);
  if (!success) return fail('set_companion_authority', 'trust_too_low');

  const labels: Record<number, string> = { 1: 'Restricted', 2: 'Trusted', 3: 'Strategist' };
  try {
    await Q.sendMessage(playerId, 'player', player.companion_player_id, 'player',
      `You're ${labels[level] ?? 'promoted'} now. I trust you.`);
  } catch {}

  return {
    success: true, action: 'set_companion_authority', revenue: 0, spent: 0, heatGenerated: 0,
    details: { companion_id: player.companion_player_id, level, label: labels[level] },
  };
}

// ── Helpers ──────────────────────────────────────────────

// ── Eat ─────────────────────────────────────────────────

const EAT_CONFIG: Record<string, { label: string; cost: number; hunger_reduction: number }> = {
  street_food:  { label: 'Street Food', cost: 3, hunger_reduction: 30 },
  diner:        { label: 'Diner Meal',  cost: 8, hunger_reduction: 50 },
  restaurant:   { label: 'Restaurant',  cost: 12, hunger_reduction: 70 },
};

async function executeEat(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const mealType = action.details?.meal_type ?? 'street_food';
  const mealConfig = EAT_CONFIG[mealType] ?? EAT_CONFIG.street_food;

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('eat', 'player_unavailable');
  if (player.status !== 'active' && player.status !== 'probation') return fail('eat', 'wrong_status');

  const isFree = action.details?.free === true;
  const totalCash = player.cash_dirty + player.cash_clean;

  if (!isFree) {
    if (totalCash < mealConfig.cost) return fail('eat', 'not_enough_cash');
    // Pay from dirty first
    const dirtyPay = Math.min(player.cash_dirty, mealConfig.cost);
    const cleanPay = mealConfig.cost - dirtyPay;
    await Q.adjustCash(playerId, -dirtyPay, -cleanPay);
  }

  const currentHunger = (player as any).hunger ?? 0;
  // Free meals are smaller (soup kitchen) — only reduce 10 hunger vs normal 15-50
  const reduction = isFree ? 10 : mealConfig.hunger_reduction;
  const newHunger = Math.max(0, currentHunger - reduction);
  await Q.updatePlayer(playerId, { hunger: newHunger, current_location_type: 'street', current_location_id: null } as any);

  return {
    success: true, action: 'eat', revenue: 0, spent: isFree ? 0 : mealConfig.cost, heatGenerated: 0,
    details: { meal: isFree ? 'Soup Kitchen' : mealConfig.label, hunger_before: currentHunger, hunger_after: newHunger, free: isFree || undefined },
  };
}

// ── Rest (legacy no-op) ─────────────────────────────────

async function executeRest(playerId: string): Promise<ActionResult> {
  // Rest action removed — Business/Party mode replaces energy/fatigue system.
  // Returns success no-op for backward compatibility with AI decisions.
  return {
    success: true, action: 'rest', revenue: 0, spent: 0, heatGenerated: 0,
    details: { message: 'Rest is no longer needed — mode system handles lifestyle.' },
  };
}

// ── Use Drugs ───────────────────────────────────────────

const RECOVERY_DRUGS = new Set(['benzos', 'ghb']);

async function executeUseDrugs(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const drug = action.details?.drug ?? action.details?.drug_type;
  const quantity = action.details?.quantity ?? 1;
  if (!drug) return fail('use_drugs', 'missing_drug');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('use_drugs', 'player_unavailable');
  if (player.status !== 'active' && player.status !== 'probation') return fail('use_drugs', 'wrong_status');

  const inv = await Q.getInventoryByDrug(playerId, drug);
  if (!inv || inv.quantity < quantity) return fail('use_drugs', 'not_enough_inventory');

  await Q.reduceInventory(inv.id, quantity);
  if (inv.quantity <= quantity) {
    await rawExecute('DELETE FROM player_inventory WHERE id = ? AND quantity <= 0', [inv.id]);
  }

  const currentAddiction = (player as any).addiction_level ?? 0;
  const { MODE_ADDICTION } = await import('../config/mode.js');

  let newAddiction: number;
  if (RECOVERY_DRUGS.has(drug)) {
    const reduction = 3 + Math.floor(Math.random() * 6);
    newAddiction = Math.max(0, currentAddiction - reduction);
  } else {
    const drugMult = MODE_ADDICTION.drug_multiplier[drug] ?? 1.0;
    newAddiction = Math.min(MODE_ADDICTION.max, currentAddiction + quantity * drugMult);
  }

  await Q.updatePlayer(playerId, {
    addiction_level: newAddiction,
  } as any);

  await Q.dispatchEvent('drug.comedown', {
    player_id: playerId, drug, quantity,
  }, { trigger: 'scheduled', priority: 'normal', energy: 0.3, targetPlayerId: playerId,
    scheduledAt: new Date(Date.now() + 2 * 60_000) });

  return {
    success: true, action: 'use_drugs', revenue: 0, spent: 0, heatGenerated: 0,
    details: { drug, quantity, addiction: newAddiction },
  };
}

// ── Bribe Cop ───────────────────────────────────────────

async function executeBribeCop(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const amount = action.details?.amount ?? 1000;

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('bribe_cop', 'player_unavailable');
  if (player.status !== 'active' && player.status !== 'probation') return fail('bribe_cop', 'wrong_status');
  if ((player.cash_dirty + player.cash_clean) < amount) return fail('bribe_cop', 'not_enough_cash');

  // Find a cop with active case, or any cop in city
  const caseCops = await rawQuery<any>(
    `SELECT pc.id AS case_id, pc.arresting_agent_id AS cop_id, pc.case_strength
     FROM prison_cases pc
     WHERE pc.player_id = ? AND pc.stage IN ('arraignment','pre_trial','trial')
     ORDER BY pc.case_strength DESC LIMIT 1`,
    [playerId]
  );

  let cop: any = null;
  let caseRecord: any = null;

  if (caseCops.length > 0) {
    caseRecord = caseCops[0];
    if (caseRecord.cop_id) cop = await Q.getAgent(caseRecord.cop_id);
  }

  if (!cop && player.city) {
    const cityCops = await Q.getAgentsByArchetypeInCity('cop', player.city);
    if (cityCops.length > 0) {
      cop = cityCops[Math.floor(Math.random() * cityCops.length)];
    }
  }

  if (!cop) return fail('bribe_cop', 'no_cops_available');

  // Calculate success chance based on cop attitude
  const copState = getAgentState<CopState>(cop);
  const attitude: CopAttitude = copState.attitude ?? 'by_the_book';
  const baseChances: Record<CopAttitude, number> = {
    by_the_book: 5, ambitious: 15, corrupt: 60, sympathetic: 30,
  };
  const baseChance = baseChances[attitude] ?? 10;
  const moneyBonus = Math.min(20, Math.floor(amount / 1000));
  const successChance = Math.min(95, baseChance + moneyBonus);

  const success = Math.random() * 100 < successChance;

  // Deduct cash (gone either way, prefer dirty)
  if (player.cash_dirty >= amount) {
    await Q.adjustCash(playerId, -amount, 0);
  } else {
    const fromDirty = player.cash_dirty;
    await Q.adjustCash(playerId, -fromDirty, -(amount - fromDirty));
  }

  let heatChange = 0;
  if (success) {
    const caseReduction = 10 + Math.floor(Math.random() * 16);
    const heatReduction = 3 + Math.floor(Math.random() * 6);

    if (caseRecord) {
      const newStrength = Math.max(0, (caseRecord.case_strength ?? 0) - caseReduction);
      await rawExecute('UPDATE prison_cases SET case_strength = ? WHERE id = ?', [newStrength, caseRecord.id]);
    }

    if (copState.active_case_target === playerId) {
      copState.case_strength = Math.max(0, (copState.case_strength ?? 0) - caseReduction);
      copState.ia_heat = Math.min(100, (copState.ia_heat ?? 0) + 8);
      copState.corruption_level = Math.min(100, (copState.corruption_level ?? 0) + 5);
      await Q.updateAgent(cop.id, { agent_state: setAgentState(copState) });
    }

    await Q.adjustHeat(playerId, -heatReduction, player.city ?? undefined);
    heatChange = -heatReduction;

    try {
      await Q.sendMessage(cop.id, 'agent', playerId, 'player',
        `We never had this conversation. Your situation just got a little easier.`);
    } catch (err: any) { console.warn('[action-executor] bribe_cop SMS failed:', err.message); }
  } else {
    await Q.adjustHeat(playerId, 5, player.city ?? undefined);
    heatChange = 5;

    if (Math.random() < 0.20 && caseRecord) {
      const newStrength = Math.min(100, (caseRecord.case_strength ?? 0) + 5);
      await rawExecute('UPDATE prison_cases SET case_strength = ? WHERE id = ?', [newStrength, caseRecord.id]);
    }

    try {
      await Q.sendMessage(cop.id, 'agent', playerId, 'player',
        `You just made a big mistake. Attempted bribery. I'm adding this to your file.`);
    } catch (err: any) { console.warn('[action-executor] bribe_cop rejection SMS failed:', err.message); }
  }

  return {
    success: true, action: 'bribe_cop', revenue: 0, spent: amount, heatGenerated: heatChange,
    details: { bribe_accepted: success, cop_name: cop.name, amount },
  };
}

// ── Manual Launder ──────────────────────────────────────

const LAUNDER_FEE_RATES: Record<string, number> = {
  bar: 0.20, rave_venue: 0.15, nightclub: 0.15, strip_joint: 0.18,
  escort_agency: 0.12, mega_club: 0.15, mid_club: 0.18, after_hours: 0.15,
  coffee_shop: 0.20, barbershop: 0.20, auto_shop: 0.20, car_wash: 0.20, pawn_shop: 0.18, bodega: 0.20,
};

async function executeManualLaunder(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('manual_launder', 'player_unavailable');
  if (player.status !== 'active' && player.status !== 'probation') return fail('manual_launder', 'wrong_status');
  if (player.cash_dirty < 100) return fail('manual_launder', 'not_enough_dirty_cash');

  // Find a venue owned by this player
  let venueId = action.details?.venue_id;
  let venue: any = null;

  if (venueId) {
    const venues = await rawQuery<any>(
      `SELECT * FROM venues WHERE id = ? AND player_id = ?`, [venueId, playerId]);
    if (venues.length > 0) venue = venues[0];
  }

  // Auto-select first owned venue if none specified
  if (!venue) {
    const ownedVenues = await rawQuery<any>(
      `SELECT * FROM venues WHERE player_id = ? LIMIT 1`, [playerId]);
    if (ownedVenues.length > 0) venue = ownedVenues[0];
  }

  if (!venue) return fail('manual_launder', 'no_venue_owned');

  const amount = action.details?.amount ?? Math.min(5000, player.cash_dirty);
  const venueType = venue.venue_type as string;
  const venueConfig = (VENUE_CONFIGS as Record<string, VenueConfig>)[venueType];
  const weeklyLaunderCap = venueConfig?.weekly_launder_cap ?? 15000;
  const perTransactionCap = Math.min(50000, Math.floor(weeklyLaunderCap / 4));

  const effectiveAmount = Math.min(amount, perTransactionCap, player.cash_dirty);
  if (effectiveAmount < 100) return fail('manual_launder', 'amount_too_small');

  const feeRate = LAUNDER_FEE_RATES[venueType] ?? 0.20;
  const fee = Math.ceil(effectiveAmount * feeRate);
  const cleanAmount = effectiveAmount - fee;

  // Heat risk
  let heatGenerated = 0;
  const heatRiskChance = Math.min(0.50, 0.02 * (effectiveAmount / 10000));
  if (Math.random() < heatRiskChance) {
    heatGenerated = 3;
    await Q.adjustHeat(playerId, 3, player.city ?? undefined);
  }

  // Convert dirty → clean
  await Q.adjustCash(playerId, -effectiveAmount, cleanAmount);

  // Update location — player is at their venue to launder
  try { await Q.updatePlayer(playerId, { current_location_type: 'venue', current_location_id: venue.id } as any); } catch {}

  await Q.dispatchEvent('launder.complete', {
    player_id: playerId, venue_id: venue.id, venue_name: venue.name,
    dirty_amount: effectiveAmount, fee, clean_amount: cleanAmount, fee_rate: feeRate,
  }, { energy: 0.1 });

  simLogger.tickCounters.laundered++;
  return {
    success: true, action: 'manual_launder', revenue: cleanAmount, spent: effectiveAmount, heatGenerated,
    details: { venue_name: venue.name, dirty_in: effectiveAmount, fee, clean_out: cleanAmount },
  };
}

// ── WU Launder (Western Union smurfing) ──────────────────

async function executeWuLaunder(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { WU_LAUNDER } = await import('../config/western-union.js');
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('wu_launder', 'player_unavailable');
  if (player.status !== 'active' && player.status !== 'probation') return fail('wu_launder', 'wrong_status');
  if ((player.cash_dirty ?? 0) < WU_LAUNDER.min_amount) return fail('wu_launder', 'not_enough_dirty_cash');

  // Cap at per-visit max and daily limit
  const requestedAmount = action.details?.amount ?? Math.min(WU_LAUNDER.max_per_visit, player.cash_dirty ?? 0);
  const effectiveAmount = Math.min(requestedAmount, WU_LAUNDER.max_per_visit, player.cash_dirty ?? 0);
  if (effectiveAmount < WU_LAUNDER.min_amount) return fail('wu_launder', 'amount_too_small');

  // Calculate fee and clean output
  const fee = Math.ceil(effectiveAmount * WU_LAUNDER.fee_rate);
  const cleanAmount = effectiveAmount - fee;

  // Convert dirty → clean
  await Q.adjustCash(playerId, -effectiveAmount, cleanAmount);
  await Q.logCashFlow(playerId, 'launder_fee', -fee, `WU launder $${effectiveAmount} (fee: $${fee})`, player.city ?? undefined);

  // Heat from structuring
  let heatGenerated = WU_LAUNDER.heat_per_launder;
  if (effectiveAmount > 2000) heatGenerated += WU_LAUNDER.heat_bonus_over_2k;
  await Q.adjustHeat(playerId, heatGenerated, player.city ?? undefined);

  // Cop spot check — random chance a cop at WU notices you
  if (Math.random() < WU_LAUNDER.cop_spot_chance) {
    heatGenerated += 1;
    await Q.adjustHeat(playerId, 1, player.city ?? undefined);
  }

  // WU laundering is not a drug transaction — skip transaction_log, use event dispatch only
  await Q.dispatchEvent('launder.wu', {
    player_id: playerId, city: player.city,
    dirty_amount: effectiveAmount, fee, clean_amount: cleanAmount,
  }, { energy: 0.1 });

  return {
    success: true, action: 'wu_launder', revenue: cleanAmount, spent: effectiveAmount, heatGenerated,
    details: { dirty_in: effectiveAmount, fee, clean_out: cleanAmount, city: player.city },
  };
}

// ── Accept Connection Offer ──────────────────────────────

async function executeAcceptOffer(playerId: string, action: PlayerAction): Promise<ActionResult> {
  let offerId = action.details?.offer_id;
  if (!offerId) return fail('accept_offer', 'missing_offer_id');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') return fail('accept_offer', 'player_unavailable');

  // Fetch offer
  const offers = await rawQuery<any>(
    `SELECT * FROM connection_offers WHERE id = ? AND target_id = ? AND status = 'pending'`,
    [offerId, playerId],
  );
  // Fuzzy UUID recovery
  if (offers.length === 0) {
    const allOffers = await rawQuery<any>(
      `SELECT * FROM connection_offers WHERE target_id = ? AND status = 'pending'`,
      [playerId],
    );
    return fail('accept_offer', 'offer_not_found');
  }

  const offer = (offers.length > 0 ? offers[0] : null) ?? (await rawQuery<any>(
    `SELECT * FROM connection_offers WHERE id = ? AND target_id = ? AND status = 'pending'`,
    [offerId, playerId],
  ))[0];
  if (!offer) return fail('accept_offer', 'offer_not_found');

  // Accept the offer — create drug_connection with source_player_id
  try {
    await rawExecute(
      `UPDATE connection_offers SET status = 'accepted', updated_at = datetime('now') WHERE id = ?`,
      [offerId],
    );

    // Create the drug_connection
    const connId = randomUUID();
    await rawExecute(
      `INSERT INTO drug_connections (id, player_id, source_player_id, drug_type, city, tier, reliability_score, status)
       VALUES (?, ?, ?, ?, ?, 1, 70, 'active')`,
      [connId, playerId, offer.offerer_id, offer.drug_type, player.city],
    );

    // Bilateral memory
    try {
      const fromPlayer = await Q.getPlayer(offer.offerer_id);
      await Q.sendMessage(playerId, 'player', offer.offerer_id, 'player',
        `Deal. I'll take ${offer.drug_type} from you at $${offer.price_per_unit}/unit. Let's get money.`);
    } catch {}
  } catch (err: any) {
    return fail('accept_offer', err.message);
  }

  return {
    success: true, action: 'accept_offer', revenue: 0, spent: 0, heatGenerated: 0,
    details: { offer_id: offerId, drug_type: offer.drug_type, from_player_id: offer.offerer_id },
  };
}

// ── Go To Venue ─────────────────────────────────────────

async function executeGoToVenue(playerId: string, action: PlayerAction): Promise<ActionResult> {
  let venueId = action.details?.venue_id;
  if (!venueId) return fail('go_to_venue', 'missing_venue_id');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') return fail('go_to_venue', 'player_unavailable');

  const activeTravel = await Q.getActiveTravel(playerId);
  if (activeTravel) return fail('go_to_venue', 'traveling');

  // Fuzzy UUID recovery for venue_id
  const cityVenues = await rawQuery<any>(
    `SELECT id, name, venue_type, city FROM venues WHERE city = ? AND status = 'open'`,
    [player.city],
  );
  if (!cityVenues.find((v: any) => v.id === venueId)) {
    return { success: true, action: 'idle', revenue: 0, spent: 0, heatGenerated: 0, details: { reason: 'venue_not_in_city' } };
  }
  const venue = cityVenues.find((v: any) => v.id === venueId);
  if (!venue) return { success: true, action: 'idle', revenue: 0, spent: 0, heatGenerated: 0, details: { reason: 'venue_not_in_city' } };

  // Update location to the venue
  await Q.updatePlayer(playerId, { current_location_type: 'venue', current_location_id: venueId } as any);

  return {
    success: true, action: 'go_to_venue', revenue: 0, spent: 0, heatGenerated: 0,
    details: { venue_id: venueId, venue_name: venue.name, venue_type: venue.venue_type },
  };
}

// ── Send SMS ────────────────────────────────────────────

async function executeSendSms(playerId: string, action: PlayerAction): Promise<ActionResult> {
  const { target_id, content } = action.details ?? {};
  if (!content) return fail('send_sms', 'missing_content');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return fail('send_sms', 'player_unavailable');

  // Auto-find target: companion if none specified
  let targetId = target_id;
  if (!targetId && player.companion_player_id) {
    targetId = player.companion_player_id;
  }
  if (!targetId) return fail('send_sms', 'missing_target');

  // Validate target exists
  const target = await Q.getPlayer(targetId);
  if (!target || !target.is_alive) return fail('send_sms', 'target_unavailable');

  try {
    await Q.sendMessage(playerId, 'player', targetId, 'player', content);
  } catch (err: any) {
    return fail('send_sms', err.message);
  }

  return {
    success: true, action: 'send_sms', revenue: 0, spent: 0, heatGenerated: 0,
    details: { target_id: targetId, target_name: target.street_name, message_sent: true },
  };
}

// ── Helpers ─────────────────────────────────────────────

function fail(action: string, reason: string): ActionResult {
  return { success: false, action, revenue: 0, spent: 0, heatGenerated: 0, details: { error: reason } };
}

/**
 * Cost of Living Tick — rent, living expenses, hunger, eviction, offline vulnerability.
 *
 * Weekly processes:
 *   1. Rent deduction (lifestyle tier × city cost)
 *   2. Living expenses deduction (food/transport/basics per city)
 *   3. Hunger adjustment (up when broke, down when fed)
 *   4. Missed rent tracking → eviction chain
 *   5. Homeless penalties (heat, cred loss)
 *
 * Per-tick processes:
 *   6. Offline vulnerability (robbery, cop hassle based on shelter tier)
 *   7. Hunger death trigger (at 100, same pattern as addiction)
 */

import * as Q from '../db/queries.js';
import { logCashFlow } from '../db/queries.js';
import type { Player } from '../db/models.js';
import type { City } from '../config/cities.js';
import {
  LIFESTYLE, LIVING_EXPENSES, SHELTER_PROTECTION, DIRTY_RENT_HEAT,
  EVICTION_CONFIG, HUNGER, getOwnedPropertyTier,
} from '../config/economy.js';
import type { LifestyleTier } from '../config/economy.js';
import { killPlayer } from './death-tick.js';
import { SYSTEM_SENDER_ID } from '../config/constants.js';

// ════════════════════════════════════════════════════════════
// WEEKLY: RENT + LIVING EXPENSES
// ════════════════════════════════════════════════════════════

/**
 * Process rent and living expenses for all alive players.
 * Replaces the old processLifestylePayments() with full cost-of-living logic.
 * Called once per weekly tick (~336 lifecycle ticks).
 */
export async function processRentAndExpenses(): Promise<{
  rentPaid: number;
  rentMissed: number;
  evicted: number;
  hungerIncreased: number;
  hungerDecreased: number;
}> {
  const players = await Q.getAlivePlayers();
  const stats = { rentPaid: 0, rentMissed: 0, evicted: 0, hungerIncreased: 0, hungerDecreased: 0 };

  for (const p of players) {
    // Skip incarcerated (prison provides food/shelter)
    if (p.status === 'in_jail' || p.status === 'in_prison') continue;

    // Skip rent for companions living with boss
    if (p.player_role === 'companion' && p.boss_player_id) {
      try {
        const aiState = await Q.getPlayerAiState(p.id);
        if (aiState?.housing_source === 'with_boss') continue;
      } catch {}
    }

    const city = p.city as City;
    if (!city) continue;

    const tier = p.lifestyle_tier as LifestyleTier;
    const totalCash = p.cash_dirty + p.cash_clean;

    // ── 1. Calculate costs ──
    const isOwned = p.housing_source === 'owned' && p.living_in_asset_id;
    const rentCost = isOwned ? 0 : (LIFESTYLE[tier]?.weekly_cost[city] ?? 0);
    const livingCost = tier === 'homeless'
      ? Math.round((LIVING_EXPENSES[city] ?? 100) * 0.6) // Homeless: 60% of city rate (scrounging)
      : (LIVING_EXPENSES[city] ?? 100);
    const totalCost = rentCost + livingCost;

    // ── 2. Attempt payment ──
    if (totalCash >= totalCost) {
      // Full payment — deduct (dirty cash first for rent, it's fine)
      await deductCost(p, totalCost);
      if (rentCost > 0) await logCashFlow(p.id, 'rent', -rentCost, `${tier} rent`, city);
      if (livingCost > 0) await logCashFlow(p.id, 'food', -livingCost, `weekly living expenses`, city);

      // Heat from dirty rent at upper tiers
      const dirtyUsed = Math.min(p.cash_dirty, totalCost);
      if (dirtyUsed > 0 && DIRTY_RENT_HEAT[tier]) {
        await Q.adjustHeat(p.id, DIRTY_RENT_HEAT[tier]!);
      }

      // Reset missed rent counter — instantly restores full safety
      if ((p.missed_rent_weeks ?? 0) > 0 || (p.rent_debt ?? 0) > 0) {
        await Q.updatePlayer(p.id, { missed_rent_weeks: 0, rent_debt: 0 } as any);
      }

      stats.rentPaid++;
    } else if (totalCash >= totalCost * HUNGER.partial_payment_threshold) {
      // Partial payment (>50%) — pay what we can, hunger stays flat
      await deductCost(p, totalCash); // spend everything
      await logCashFlow(p.id, 'rent', -totalCash, `partial rent+living (${tier})`, city);
      stats.rentPaid++;
    } else {
      // Can't pay — NO eviction. Place degrades instead.
      // Safety progressively drops toward homeless level (0.35) making the place
      // unbearable. Paying rent at any point resets everything instantly.
      // No back rent — just pay current week and it's all good.
      const missedWeeks = (p.missed_rent_weeks ?? 0) + 1;

      await Q.updatePlayer(p.id, {
        missed_rent_weeks: missedWeeks,
      } as any);

      stats.rentMissed++;

      // Pay whatever cash we have left toward living expenses
      if (totalCash > 0) {
        await deductCost(p, totalCash);
      }

      // ── 3. Degradation warnings ──
      if (missedWeeks === 1) {
        try {
          await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, p.id, 'player',
            `Rent's overdue on your ${LIFESTYLE[tier]?.label ?? tier}. Place is getting sketchy — lock's getting loose, neighbors notice. Pay up to fix it.`);
        } catch {}
      } else if (missedWeeks === 2) {
        try {
          await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, p.id, 'player',
            `Second week no rent. Your ${LIFESTYLE[tier]?.label ?? tier} is falling apart — door doesn't lock right, people know you're broke. Robbery risk is climbing. Pay rent or find somewhere cheaper.`);
        } catch {}
      } else if (missedWeeks >= 3 && missedWeeks % 2 === 1) {
        try {
          await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, p.id, 'player',
            `Your place is trashed. No security, no safety. Might as well be sleeping on the street. Pay rent to fix it or downgrade.`);
        } catch {}
      }
    }

    // ── Landlord drug discovery check (rented residences only) ──
    if (tier !== 'homeless' && !isOwned) {
      try {
        const { STASH_CONFIG } = await import('../config/stash.js');
        const stash = await Q.getStash(p.id);
        const homeDrugs = stash.filter((s: any) => s.location_type === 'rented_residence' || s.property_asset_id === 'current_residence');
        if (homeDrugs.length > 0) {
          const isDesignatedStash = (p as any).home_is_stash === 1;
          const discoveryChance = isDesignatedStash
            ? STASH_CONFIG.rented_stash_landlord_discovery
            : STASH_CONFIG.rented_landlord_discovery;

          if (Math.random() < discoveryChance) {
            // Landlord found drugs — confiscation + heat but NO eviction.
            // Stash is seized and place degrades (missed_rent_weeks bumped).
            await Q.updatePlayer(p.id, {
              home_is_stash: 0,
              missed_rent_weeks: Math.max(p.missed_rent_weeks ?? 0, 2), // safety degrades
            } as any);

            // Seize home drugs
            for (const item of homeDrugs) {
              await Q.withdrawFromStash(p.id, item.property_asset_id, item.drug_type, item.quantity);
            }

            // Heat + notification
            await Q.adjustHeat(p.id, 5);
            try {
              await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, p.id, 'player',
                `Your landlord found your stash. Drugs seized, heat's up. Place is compromised — security is shot. Pay rent to reset or find somewhere safer.`);
            } catch {}

            await Q.dispatchEvent('housing.landlord_discovery', {
              player_id: p.id, city, drugs_seized: homeDrugs.length,
            }, { priority: 'high', targetPlayerId: p.id, energy: 0.7 });
          }
        }
      } catch { /* non-critical */ }
    }

    // ── 4. Homeless penalties ──
    if ((p.lifestyle_tier as string) === 'homeless') {
      // Street cred loss
      const newRep = Math.max(0, p.street_reputation - EVICTION_CONFIG.homeless_cred_loss);
      if (newRep !== p.street_reputation) {
        await Q.updatePlayer(p.id, { street_reputation: newRep } as any);
      }
      // Heat from cops hassling you
      await Q.adjustHeat(p.id, EVICTION_CONFIG.homeless_heat_gain);
    }

    // ── 5. Hunger cred penalty (at 50+ hunger) ──
    if (p.hunger >= HUNGER.cred_loss_threshold) {
      const newRep = Math.max(0, p.street_reputation - 1);
      if (newRep !== p.street_reputation) {
        await Q.updatePlayer(p.id, { street_reputation: newRep } as any);
      }
    }

    // ── 6. Phone bill (auto-pay, suspend on miss) ──
    try {
      const { PHONE_PLANS } = await import('../config/phone.js');
      type PhonePlan = import('../config/phone.js').PhonePlan;
      const plan = ((p as any).phone_plan ?? 'contract') as PhonePlan;
      const planConfig = PHONE_PLANS[plan];
      const billAmount = planConfig.monthly_cost;
      if (billAmount > 0) { // all plans have a cost
        const phoneCash = p.cash_clean + p.cash_dirty;
        if (phoneCash >= billAmount) {
          // Pay with clean first, then dirty — it's the 90s
          if (p.cash_clean >= billAmount) {
            await Q.adjustCash(p.id, 0, -billAmount);
          } else {
            const fromClean = p.cash_clean;
            const fromDirty = billAmount - fromClean;
            await Q.adjustCash(p.id, -fromDirty, -fromClean);
          }
          await logCashFlow(p.id, 'rent', -billAmount, `phone bill (${plan})`, p.city ?? undefined);
          await Q.updatePlayer(p.id, { phone_bill_paid_at: new Date() } as any);
        } else {
          // Can't pay — suspend service (limited rate until paid)
          const wasPaid = !!(p as any).phone_bill_paid_at;
          if (wasPaid) {
            await Q.updatePlayer(p.id, { phone_bill_paid_at: null } as any);
            try {
              const SYSTEM_ID = '00000000-0000-0000-0000-000000000000';
              await Q.sendMessage(SYSTEM_ID, 'agent' as any, p.id, 'player',
                `Your ${planConfig.name} phone service is suspended. $${billAmount} past due. Limited texting until you pay up.`);
            } catch { /* non-critical */ }
          }
        }
      }
    } catch { /* non-critical */ }
  }

  // Summary log
  const totalRentAmount = stats.rentPaid; // count, not dollars — we'll log the count
  console.log(`[cost-of-living] Rent: ${stats.rentPaid} paid, ${stats.rentMissed} missed. Evictions: ${stats.evicted}. Hunger: ${stats.hungerIncreased} increased, ${stats.hungerDecreased} decreased.`);
  try {
    const { simLogger } = await import('../sim/sim-logger.js');
    simLogger.tickCounters.rentPayments += stats.rentPaid;
    simLogger.tickCounters.evictions += stats.evicted;
    simLogger.logProperty({ type: 'rent_summary', playerId: '', amount: stats.rentPaid, city: `paid:${stats.rentPaid} missed:${stats.rentMissed} evicted:${stats.evicted}` });
  } catch {}

  return stats;
}

// ════════════════════════════════════════════════════════════
// PER-TICK: HUNGER DEATH CHECK
// ════════════════════════════════════════════════════════════

/**
 * Check for starvation death. Called every lifecycle tick (same as death triggers).
 */
export async function processHungerDeath(): Promise<number> {
  const players = await Q.getAlivePlayers();
  let deaths = 0;

  for (const p of players) {
    if (p.status !== 'active') continue;
    if (p.hunger >= HUNGER.death_threshold) {
      if (Math.random() < HUNGER.death_chance_per_tick) {
        console.log(`[cost-of-living] STARVATION DEATH: ${p.street_name} (hunger=${p.hunger}).`);
        await killPlayer(p.id, 'Starvation — couldn\'t keep body and soul together');
        deaths++;
      }
    }
  }

  if (deaths > 0) {
    console.log(`[cost-of-living] Hunger deaths this tick: ${deaths}.`);
  }
  return deaths;
}

// ════════════════════════════════════════════════════════════
// OFFLINE VULNERABILITY — robbery, attack, cop hassle
// ════════════════════════════════════════════════════════════

/**
 * Process offline vulnerability checks. Called every ~48 ticks (~24 min real time).
 * Players who haven't acted in 6+ hours are considered "offline" (sleeping/away).
 */
export async function processOfflineVulnerability(): Promise<{
  robberies: number;
  copHassles: number;
  attacks: number;
}> {
  const players = await Q.getAlivePlayers();
  const stats = { robberies: 0, copHassles: 0, attacks: 0 };
  const now = Date.now();
  const OFFLINE_THRESHOLD_MS = 6 * 60 * 60 * 1000; // 6 hours
  const { HOTEL_CONFIG } = await import('../config/economy.js'); // hoisted out of loop (#21)

  for (const p of players) {
    if (p.status !== 'active') continue;

    // Check if player is offline (no action in 6+ hours)
    const lastAction = p.last_action_at ? new Date(p.last_action_at).getTime() : 0;
    if (now - lastAction < OFFLINE_THRESHOLD_MS) continue; // player is active, skip

    // Determine shelter tier — owned property uses equivalent tier
    let shelterTier: LifestyleTier = p.lifestyle_tier as LifestyleTier;
    if (p.housing_source === 'owned' && p.living_in_asset_id) {
      try {
        const asset = await Q.getPlayerAsset(p.living_in_asset_id);
        if (asset && asset.status === 'owned') {
          shelterTier = getOwnedPropertyTier(asset.current_value);
        }
      } catch { /* use lifestyle_tier */ }
    }

    // Hotel uses specific vulnerability (between crash_pad and studio)
    // Missed rent degrades safety — each missed week pushes protection toward homeless (0.35).
    // At 4+ missed weeks, even a penthouse has homeless-level robbery risk.
    const baseVuln = (p.housing_source as string) === 'hotel'
      ? HOTEL_CONFIG.offline_vulnerability
      : (SHELTER_PROTECTION[shelterTier] ?? 0.15);
    const missedWeeks = (p as any).missed_rent_weeks ?? 0;
    const degradation = Math.min(1.0, missedWeeks / 4); // 0 at 0 weeks, 1.0 at 4+ weeks
    const homelessVuln = SHELTER_PROTECTION.homeless ?? 0.35;
    const vulnerability = baseVuln + (homelessVuln - baseVuln) * degradation;
    if (Math.random() >= vulnerability) continue; // safe this check

    // Something happened — roll for what
    const roll = Math.random();
    const city = p.city ?? 'unknown';

    if (roll < 0.50) {
      // ROBBERY — lose 5-20% of carried cash
      const totalCash = p.cash_dirty + p.cash_clean;
      if (totalCash <= 0) continue;
      const lossPercent = 0.05 + Math.random() * 0.15;
      const loss = Math.round(totalCash * lossPercent);
      // Take from dirty first
      const dirtyLoss = Math.min(p.cash_dirty, loss);
      const cleanLoss = loss - dirtyLoss;
      await Q.adjustCash(p.id, -dirtyLoss, -cleanLoss);
      await logCashFlow(p.id, 'robbery_loss', -loss, `housing robbery`, city);

      try {
        await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, p.id, 'player', `You got robbed while you were out. Lost $${loss.toLocaleString()}.`);
      } catch { /* non-critical */ }

      await Q.dispatchEvent('housing.robbery', {
        player_id: p.id, city, loss, shelterTier,
      }, { priority: 'normal', targetPlayerId: p.id, energy: 0.5 });

      stats.robberies++;
    } else if (roll < 0.80) {
      // COP HASSLE — small heat increase
      const heatGain = 2 + Math.floor(Math.random() * 3);
      await Q.adjustHeat(p.id, heatGain);

      try {
        await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, p.id, 'player', `Cops rousted you${shelterTier === 'homeless' ? ' off the bench' : ''}. They're keeping an eye on you.`);
      } catch { /* non-critical */ }

      stats.copHassles++;
    } else {
      // ATTACK — heat spike, possible inventory loss
      const heatGain = 3 + Math.floor(Math.random() * 5);
      await Q.adjustHeat(p.id, heatGain);

      // Lose some inventory if carrying
      const inventory = await Q.getInventory(p.id);
      const totalStash = inventory.reduce((s, i) => s + i.quantity, 0);
      if (totalStash > 0) {
        const lossQty = Math.min(totalStash, Math.floor(totalStash * 0.1) + 1);
        // Reduce first item
        if (inventory.length > 0 && lossQty > 0) {
          const item = inventory[0];
          const newQty = Math.max(0, item.quantity - lossQty);
          await Q.reduceInventory(item.id, lossQty);
        }
      }

      try {
        await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, p.id, 'player', `You got jumped${shelterTier === 'homeless' ? ' on the street' : ' near your place'}. ${totalStash > 0 ? 'They took some of your stash.' : 'Watch your back.'}`);
      } catch { /* non-critical */ }

      await Q.dispatchEvent('housing.attack', {
        player_id: p.id, city, shelterTier,
      }, { priority: 'high', targetPlayerId: p.id, energy: 0.7 });

      stats.attacks++;
    }
  }

  if (stats.robberies > 0 || stats.copHassles > 0 || stats.attacks > 0) {
    console.log(`[cost-of-living] Offline vulnerability: ${stats.robberies} robberies, ${stats.copHassles} cop hassles, ${stats.attacks} attacks.`);
  }
  return stats;
}

// ════════════════════════════════════════════════════════════
// MOVE INTO OWNED PROPERTY
// ════════════════════════════════════════════════════════════

/**
 * Player moves into an owned real estate asset — no more rent.
 */
export async function moveIntoOwnedProperty(
  playerId: string,
  assetId: string,
): Promise<{ success: boolean; tier: LifestyleTier; error?: string }> {
  const player = await Q.getPlayer(playerId);
  if (!player) return { success: false, tier: 'crash_pad', error: 'Player not found' };
  if (!player.is_alive) return { success: false, tier: 'crash_pad', error: 'Player is dead' };

  const asset = await Q.getPlayerAsset(assetId);
  if (!asset) return { success: false, tier: 'crash_pad', error: 'Asset not found' };
  if (asset.player_id !== playerId) return { success: false, tier: 'crash_pad', error: 'You don\'t own this' };
  if (asset.status !== 'owned') return { success: false, tier: 'crash_pad', error: 'Asset is not owned' };
  if (asset.asset_category !== 'real_estate') return { success: false, tier: 'crash_pad', error: 'Not a property' };
  if (asset.city !== player.city) return { success: false, tier: 'crash_pad', error: 'Property is in a different city' };

  const tier = getOwnedPropertyTier(asset.current_value);

  await Q.updatePlayer(playerId, {
    lifestyle_tier: tier as any,
    housing_source: 'owned' as any,
    living_in_asset_id: assetId,
    missed_rent_weeks: 0,
  } as any);

  return { success: true, tier };
}

/**
 * Pay off rent debt in a city to re-enable renting.
 */
export async function payRentDebt(
  playerId: string,
  city: string,
): Promise<{ success: boolean; amount: number; error?: string }> {
  const player = await Q.getPlayer(playerId);
  if (!player) return { success: false, amount: 0, error: 'Player not found' };

  // Find active debt for this city
  const debts = await Q.getRentDebts(playerId, city);
  const activeDebt = debts.find(d => d.status === 'active');
  if (!activeDebt) return { success: false, amount: 0, error: 'No outstanding debt in this city' };

  const totalCash = player.cash_dirty + player.cash_clean;
  if (totalCash < activeDebt.amount) {
    return { success: false, amount: activeDebt.amount, error: `Need $${activeDebt.amount.toLocaleString()}, have $${totalCash.toLocaleString()}` };
  }

  // Deduct
  await deductCost(player, activeDebt.amount);

  // Mark debt paid
  await Q.updateRentDebt(activeDebt.id, { status: 'paid', resolved_at: new Date(Date.now()) });

  // Clear player debt tracking
  await Q.updatePlayer(playerId, { rent_debt: 0 } as any);

  return { success: true, amount: activeDebt.amount };
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════
// DAILY: HOTEL CHARGES
// ════════════════════════════════════════════════════════════

/**
 * Process hotel daily charges. Deduct from prepaid balance.
 * Warn when balance low, evict when empty.
 * Called every 48 ticks (~24 min, represents 1 game day).
 */
export async function processHotelCharges(): Promise<{
  charged: number;
  warnings: number;
  evictions: number;
}> {
  const stays = await Q.getAllActiveHotelStays();
  const stats = { charged: 0, warnings: 0, evictions: 0 };

  for (const stay of stays) {
    const newBalance = stay.balance_prepaid - stay.daily_rate;

    if (newBalance <= 0) {
      // Hotel balance depleted — drop to crash_pad (cheapest floor), not homeless
      await Q.updateHotelStay(stay.id, { status: 'evicted', checked_out_at: new Date(), balance_prepaid: 0 });
      await Q.updatePlayer(stay.player_id, {
        housing_source: 'rented' as any,
        lifestyle_tier: 'crash_pad' as any,
        living_in_asset_id: null,
        missed_rent_weeks: 0,
      } as any);

      try {
        await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, stay.player_id, 'player',
          `Hotel balance ran out in ${stay.city}. Moved you to a crash pad — cheapest spot available. Pay rent to keep it.`);
      } catch { /* non-critical */ }

      stats.evictions++;
    } else {
      // Charge the day
      await Q.updateHotelStay(stay.id, { balance_prepaid: newBalance });
      stats.charged++;

      // Warning if balance < 2 days
      if (newBalance < stay.daily_rate * 2) {
        try {
          await Q.sendMessage(SYSTEM_SENDER_ID, 'agent' as any, stay.player_id, 'player',
            `Hotel warning: Only $${Math.floor(newBalance)} left on your room in ${stay.city}. That's ${Math.floor(newBalance / stay.daily_rate)} more days. Pay up or you're out.`);
        } catch { /* non-critical */ }
        stats.warnings++;
      }
    }
  }

  if (stats.charged > 0 || stats.evictions > 0) {
    console.log(`[cost-of-living] Hotels: ${stats.charged} charged, ${stats.warnings} warned, ${stats.evictions} evicted.`);
    try {
      const { simLogger } = await import('../sim/sim-logger.js');
      simLogger.tickCounters.hotelCheckIns += stats.charged;
      simLogger.logProperty({ type: 'hotel_summary', playerId: '', amount: stats.charged, hotelRate: stats.evictions });
    } catch {}
  }
  return stats;
}

// ════════════════════════════════════════════════════════════
// COMPANION HOUSING CHECK — homeless companions deteriorate fast
// ════════════════════════════════════════════════════════════

/**
 * Process companion housing state each daily tick.
 *
 * Housing states (stored in ai_state.housing_source):
 *   'with_boss'    — living with player, no rent, strength in numbers, can't find connections
 *   'own_property'  — own rented/bought place, pays own rent, CAN find connections
 *   'hotel'         — in a hotel, daily rate, can work but can't find connections
 *   'homeless'      — on the street, rapid trust decay (2 days to fully angry)
 *
 * Homeless = 2 game-days to fully angry:
 *   Trust drops -35/day when homeless (from starting 60 → -10 hostile in ~2 days).
 *   SMS warnings sent to boss.
 */
const COMPANION_HOMELESS = {
  trust_decay_per_daily_tick: -35,   // 2 days: 60 → -10 (hostile)
  sms_cooldown_key: 'companion_homeless_sms',
};

export async function processCompanionHousing(): Promise<{ processed: number; homelessDecayed: number }> {
  const stats = { processed: 0, homelessDecayed: 0 };

  // Find all companions
  const allPlayers = await Q.getAlivePlayers();
  const companions = allPlayers.filter(p => p.player_role === 'companion' && p.boss_player_id);

  for (const comp of companions) {
    stats.processed++;

    const aiState = await Q.getPlayerAiState(comp.id);
    if (!aiState) continue;

    const housing = aiState.housing_source ?? 'homeless';

    // Skip non-homeless — they're fine
    if (housing === 'with_boss' || housing === 'own_property' || housing === 'hotel') continue;

    // ── HOMELESS: rapid trust decay ──
    const bossId = comp.boss_player_id!;
    const rel = await Q.getRelationship(comp.id, bossId);
    if (!rel) continue;

    const newTrust = Math.max(-100, rel.trust_score + COMPANION_HOMELESS.trust_decay_per_daily_tick);
    const newStatus = newTrust < -10 ? 'hostile' as any : newTrust < 10 ? 'cold' as any : rel.status;
    await Q.updateRelationshipTrust(rel.id, newTrust, newStatus);
    try { const { simLogger } = await import('../sim/sim-logger.js'); simLogger.logCompanion({ type: 'homeless_decay', playerId: bossId, companionId: comp.id, outcome: `trust:${newTrust}` }); } catch {}
    stats.homelessDecayed++;

    // SMS warning to boss (once per day)
    try {
      if (newTrust > 0) {
        await Q.sendMessage(comp.id, 'player', bossId, 'player',
          `Boss I'm sleeping on the street. This ain't right. You gotta get me a place or let me crash with you. I'm losing it out here.`);
      } else if (newTrust > -30) {
        await Q.sendMessage(comp.id, 'player', bossId, 'player',
          `I'm done. You left me on the street like a dog. I don't even know why I'm still here.`);
      }
    } catch { /* sms non-critical */ }
  }

  if (stats.homelessDecayed > 0) {
    console.log(`[cost-of-living] Companion housing: ${stats.processed} checked, ${stats.homelessDecayed} homeless (trust decayed).`);
  }
  return stats;
}

async function deductCost(player: Player, amount: number): Promise<void> {
  // Dirty cash first (rent/food in the 90s — landlords and bodegas take cash)
  const dirtyPortion = Math.min(player.cash_dirty, amount);
  const cleanPortion = amount - dirtyPortion;
  await Q.adjustCash(player.id, -dirtyPortion, -cleanPortion);
}

// createRentDebt removed — no back rent system. Miss rent = place degrades, pay current week = reset.

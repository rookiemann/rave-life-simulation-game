/**
 * Robbery tick — street robbery + property break-in events.
 *
 * Runs every 10 ticks (~5 min). Two robbery types:
 * 1. STREET ROBBERY: targets cash ON PERSON (cash_dirty - stashed).
 *    Higher cash = higher chance. Crew protection has diminishing
 *    returns at high amounts — guarding $10K easy, $500K nearly impossible.
 * 2. PROPERTY BREAK-IN: rare, targets cash stashed at a property.
 *    Much lower chance than street robbery.
 *
 * Dirty cash generates NO heat. The pressure is LOSING IT.
 */

import * as Q from '../db/queries.js';
import { getCurrentTimePeriod, type TimePeriod } from '../engine/time-of-day.js';
import type { Player, CrewMember, PlayerInventory } from '../db/models.js';
import { simLogger } from '../sim/sim-logger.js';
import { PARTY_MODE, BUSINESS_MODE } from '../config/mode.js';
import { DIRTY_CASH_RISK } from '../config/economy.js';
import { isInTransition } from '../config/mode.js';
import { LOCATION_VISIBILITY, CO_LOCATION_BONUSES } from '../config/location.js';
import { getCoLocatedAllies } from '../engine/co-location.js';
import { hasGirlfriendAbility } from '../engine/girlfriend.js';
import { createMemory } from '../services/memory-service.js';
import { generateWitnesses } from '../engine/witnesses.js';
import * as fs from 'fs';

// ── Config ───────────────────────────────────────────────

const ROBBERY = {
  base_chance: 0.008,  // Reduced from 0.025 — was ~1 robbery every 3.7 days, now ~1 every 11 days

  // Additive modifiers
  high_inventory_threshold: 100,
  high_inventory_bonus: 0.03,

  // Time multipliers (applied after additive mods)
  time_multipliers: {
    the_fade: 3.0,
    the_dawn: 2.0,
  } as Partial<Record<TimePeriod, number>>,

  // Crew protection (base values — subject to diminishing returns)
  muscle_chance_reduction: 0.50,   // -50% chance (before diminishing)
  lookout_chance_reduction: 0.30,  // -30% chance
  lookout_prevent_chance: 0.50,    // 50% full prevention
  muscle_loss_reduction: 0.50,     // losses halved

  // Steeper crew deterrence curve (before diminishing returns)
  // 0 crew = 0%, 1 = 15%, 2 = 28%, 3 = 40%, 4 = 50%, 5 = 55%, 6 = 55%
  crew_deterrence: [0, 0.15, 0.28, 0.40, 0.50, 0.55, 0.55] as number[],

  // Role-specific mitigation
  money_handler_cash_loss_reduction: 0.25,
  fixer_identify_robber_chance: 0.15,

  // Heat from being robbed (the event itself, not from cash)
  heat_min: 1,
  heat_max: 3,

  // Cascade
  cop_interest_chance: 0.30,
};

// Skippable statuses — players not on the street
const SKIP_STATUSES = new Set(['in_jail', 'in_prison', 'dead', 'traveling']);

// ── SMS flavor ───────────────────────────────────────────

const ROBBERY_SMS = [
  'Yo boss, I heard someone just ran up on you. You good?',
  'Shit, word on the street is you got hit. Stay sharp out there.',
  'Boss — heard you got robbed. Want me to ask around?',
  'Damn, somebody caught you slipping. Need anything?',
];

const LOOKOUT_PREVENTED_SMS = [
  'Heads up boss, someone was watching you but my guy spotted them. They bounced.',
  'My lookout clocked some dudes scoping you out. They backed off when they saw us.',
  'Almost got ugly — my boy on the corner saw them coming. They dipped.',
];

const MUSCLE_REDUCED_SMS = [
  'Some fools tried to run up on you but my muscle was right there. They only got a little.',
  'Somebody tried to rob you but your crew stepped in. Could have been worse.',
];

const BREAKIN_SMS = [
  'Boss, somebody hit one of your spots. Cash is missing.',
  'Bad news — someone broke into your place and took some cash.',
  'Your stash got hit. Looks like someone knew where the money was.',
];

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function randBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/**
 * Apply diminishing returns to crew protection based on cash amount.
 * crew_effectiveness = base / (1 + cashOnPerson / threshold)
 */
function applyDiminishingReturns(baseReduction: number, cashOnPerson: number): number {
  const threshold = DIRTY_CASH_RISK.crew_diminishing_threshold;
  return baseReduction / (1 + cashOnPerson / threshold);
}

// ── Main handler ─────────────────────────────────────────

export async function processRobberyTick(): Promise<void> {
  // 1. Batch-fetch all live data
  const players = await Q.getAlivePlayers();
  if (players.length === 0) return;

  const playerIds = players.map(p => p.id);
  const [allCrew, allInventory] = await Promise.all([
    Q.getAllActiveCrew(),
    Q.batchGetAllInventories(playerIds),
  ]);

  // 2. Index crew and inventory by player_id for O(1) lookup
  const crewByPlayer = new Map<string, CrewMember[]>();
  for (const cm of allCrew) {
    const list = crewByPlayer.get(cm.player_id) ?? [];
    list.push(cm);
    crewByPlayer.set(cm.player_id, list);
  }

  const invByPlayer = new Map<string, PlayerInventory[]>();
  for (const inv of allInventory) {
    const list = invByPlayer.get(inv.player_id) ?? [];
    list.push(inv);
    invByPlayer.set(inv.player_id, list);
  }

  // 3. Evaluate each player for STREET ROBBERY
  const writes: Array<() => Promise<void>> = [];

  for (const p of players) {
    // Skip non-street players
    if (SKIP_STATUSES.has(p.status) || !p.city) continue;

    const timePeriod = getCurrentTimePeriod(p.city);

    const inventory = invByPlayer.get(p.id) ?? [];
    const totalUnits = inventory.reduce((sum, i) => sum + i.quantity, 0);
    const crew = crewByPlayer.get(p.id) ?? [];
    const hasMuscle = crew.some(c => c.role === 'muscle');
    const hasLookout = crew.some(c => c.role === 'lookout');

    // Calculate cash on person (dirty cash minus what's stashed in properties)
    let totalStashed = 0;
    try {
      totalStashed = await Q.getTotalStashedCash(p.id);
    } catch { /* non-critical */ }
    const cashOnPerson = Math.max(0, p.cash_dirty - totalStashed);

    // ── Calculate robbery chance ──
    let chance = ROBBERY.base_chance;

    // Cash modifier — scales with dirty cash ON PERSON only
    const cashBonus = Math.min(
      DIRTY_CASH_RISK.robbery_cash_cap,
      (cashOnPerson / 10000) * DIRTY_CASH_RISK.robbery_per_10k
    );
    chance += cashBonus;

    // Inventory modifier
    if (totalUnits > ROBBERY.high_inventory_threshold) {
      chance += ROBBERY.high_inventory_bonus;
    }

    // Time-of-day multiplier
    const timeMult = ROBBERY.time_multipliers[timePeriod] ?? 1.0;
    chance *= timeMult;

    // Crew reduction with DIMINISHING RETURNS based on cash carried
    if (hasMuscle) {
      const effectiveMuscle = applyDiminishingReturns(ROBBERY.muscle_chance_reduction, cashOnPerson);
      chance *= (1 - effectiveMuscle);
    }
    if (hasLookout) {
      chance *= (1 - ROBBERY.lookout_chance_reduction); // lookout not affected by amount
    }

    // Strength in numbers — deterrence with diminishing returns
    const crewCount = crew.length;
    if (crewCount > 0) {
      const baseDeterrence = ROBBERY.crew_deterrence[Math.min(crewCount, 6)];
      const effectiveDeterrence = applyDiminishingReturns(baseDeterrence, cashOnPerson);
      chance *= (1 - effectiveDeterrence);
    }

    // Companion living with player = strength in numbers
    if (p.companion_player_id) {
      try {
        const compAi = await Q.getPlayerAiState(p.companion_player_id);
        if (compAi?.housing_source === 'with_boss') {
          chance *= 0.80;
        }
      } catch { /* non-critical */ }
    }

    // Mode multiplier — party mode = easy mark, business mode = alert
    const playerMode = (p as any).player_mode ?? 'business';
    if (isInTransition(p as any)) {
      // neutral — no multiplier during transition
    } else if (playerMode === 'party') {
      chance *= PARTY_MODE.robbery_chance_multiplier;
    } else {
      chance *= BUSINESS_MODE.robbery_chance_multiplier;
    }

    // Location vulnerability modifier
    const locType = (p as any).current_location_type ?? 'street';
    const locVuln = LOCATION_VISIBILITY[locType as keyof typeof LOCATION_VISIBILITY]?.robbery_vulnerability ?? 1.0;
    chance *= locVuln;

    // Co-location bonus
    try {
      const allies = await getCoLocatedAllies(p.id, p.city ?? '', locType, (p as any).current_location_id ?? null);
      if (allies.length > 0 && CO_LOCATION_BONUSES[locType]) {
        chance *= CO_LOCATION_BONUSES[locType].robbery_reduction;
      }
    } catch { /* co-location check non-critical */ }

    // Clamp
    chance = Math.min(chance, 0.50);

    // ── Build robbery context for logging/stats (production-ready) ──
    const robberyContext = {
      base_chance: ROBBERY.base_chance,
      final_chance: Math.round(chance * 10000) / 10000,
      location: locType,
      location_mult: locVuln,
      time_period: timePeriod,
      time_mult: timeMult,
      mode: playerMode,
      crew_count: crew.length,
      has_muscle: hasMuscle,
      has_lookout: hasLookout,
      cash_on_person: Math.round(cashOnPerson),
      total_units: totalUnits,
      city: p.city,
    };

    // ── Roll ──
    if (Math.random() >= chance) continue;

    // ── Lookout prevention check ──
    if (hasLookout && Math.random() < ROBBERY.lookout_prevent_chance) {
      simLogger.logRobbery(p.id, { prevented: true, preventedBy: 'lookout', ...robberyContext });
      writes.push(async () => {
        if (p.companion_id) {
          await Q.sendMessage(p.companion_id, 'agent', p.id, 'player', pick(LOOKOUT_PREVENTED_SMS));
        }
        await Q.dispatchEvent('robbery.prevented', {
          player_id: p.id,
          prevented_by: 'lookout',
          ...robberyContext,
        }, {
          priority: 'normal',
          targetPlayerId: p.id,
          energy: 0.3,
        });
      });
      continue;
    }

    // ── Calculate losses (from cash ON PERSON only) ──
    const lossTier = DIRTY_CASH_RISK.loss_tiers
      .slice().reverse()
      .find(t => cashOnPerson >= t.threshold) ?? DIRTY_CASH_RISK.loss_tiers[0];
    let cashLossPct = randBetween(lossTier.min, lossTier.max);
    // Inventory theft scales with cash tier (at half rate)
    let invLossPct = randBetween(lossTier.min * 0.5, lossTier.max * 0.5);

    // Muscle reduces losses (with diminishing returns)
    if (hasMuscle) {
      const effectiveMuscle = applyDiminishingReturns(ROBBERY.muscle_loss_reduction, cashOnPerson);
      cashLossPct *= (1 - effectiveMuscle);
      invLossPct *= (1 - effectiveMuscle);
    }

    // Money handler — cash diversified/hidden, harder to find
    const hasMoneyHandler = crew.some(c => c.role === 'money_handler');
    if (hasMoneyHandler) {
      cashLossPct *= (1 - ROBBERY.money_handler_cash_loss_reduction);
    }

    // Girlfriend ability: injury_healing_boost (doctor_daughter — halve robbery losses)
    let hasHealingBoost = false;
    try {
      if (await hasGirlfriendAbility(p.id, 'injury_healing_boost')) {
        cashLossPct *= 0.5;
        invLossPct *= 0.5;
        hasHealingBoost = true;
      }
    } catch { /* non-critical */ }

    // Party mode = impaired defense, higher losses
    if (playerMode === 'party' && !isInTransition(p as any)) {
      cashLossPct *= PARTY_MODE.robbery_loss_multiplier;
      invLossPct *= PARTY_MODE.robbery_loss_multiplier;
    }

    // Loss is from cash ON PERSON, not total dirty cash
    const cashLoss = Math.floor(cashOnPerson * cashLossPct);
    let heatGain = Math.floor(randBetween(ROBBERY.heat_min, ROBBERY.heat_max + 1));
    if (hasHealingBoost) heatGain = Math.max(1, Math.floor(heatGain * 0.5));

    // Pick a random inventory item to lose
    const lossableInv = inventory.filter(i => i.quantity > 0);
    let invLossItem: PlayerInventory | null = null;
    let invLossQty = 0;
    if (lossableInv.length > 0) {
      invLossItem = pick(lossableInv);
      invLossQty = Math.max(1, Math.floor(invLossItem.quantity * invLossPct));
    }

    // ── Log robbery ──
    simLogger.logRobbery(p.id, {
      prevented: false,
      ...robberyContext,
      cash_lost: cashLoss,
      heat_gained: heatGain,
      drug_lost: invLossItem ? { drug_type: invLossItem.drug_type, quantity: invLossQty } : null,
      muscle_reduced_losses: hasMuscle,
      money_handler_present: hasMoneyHandler,
      healing_boost: hasHealingBoost,
    });

    // Assign a crime boss or AI dealer as perpetrator
    let robberAgent: any = null;
    try {
      const cityBosses = await Q.getAgentsByArchetypeInCity('crime_boss', p.city!);
      if (cityBosses.length > 0) {
        robberAgent = cityBosses[Math.floor(Math.random() * cityBosses.length)];
      }
    } catch {}

    // Fixer works contacts — chance to identify the robber
    const hasFixer = crew.some(c => c.role === 'fixer');
    if (hasFixer && robberAgent && Math.random() < ROBBERY.fixer_identify_robber_chance) {
      try {
        await Q.createIntel({
          player_id: p.id,
          intel_category: 'people_movement',
          intel_type: 'robber_identity',
          city: p.city!,
          title: 'Robber Identified',
          detail: `Your fixer identified ${robberAgent.name} as the one who robbed you.`,
          data: JSON.stringify({ robber_agent_id: robberAgent.id }),
          source_ring: 'street',
          accuracy: 85 + Math.floor(Math.random() * 15),
          modifier_value: null,
          expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        });
      } catch {}
    }
    const capturedRobber = robberAgent;

    // ── Queue writes ──
    const capturedPlayer = p;
    const capturedCashLoss = cashLoss;
    const capturedHeatGain = heatGain;
    const capturedInvItem = invLossItem;
    const capturedInvQty = invLossQty;
    const capturedHasMuscle = hasMuscle;
    const capturedHasHealingBoost = hasHealingBoost;
    const capturedTimePeriod = timePeriod;

    writes.push(async () => {
      // Deduct cash (from dirty cash — this is on-person cash)
      if (capturedCashLoss > 0) {
        await Q.adjustCash(capturedPlayer.id, -capturedCashLoss, 0);
        await Q.logCashFlow(capturedPlayer.id, 'robbery_loss', -capturedCashLoss, `street robbery`, capturedPlayer.city ?? undefined);
      }

      // Deduct inventory
      if (capturedInvItem && capturedInvQty > 0) {
        await Q.reduceInventory(capturedInvItem.id, capturedInvQty);
      }

      // Add heat (from the robbery event, not from having cash)
      await Q.adjustHeat(capturedPlayer.id, capturedHeatGain, capturedPlayer.city ?? undefined);

      // SMS notification
      if (capturedPlayer.companion_id && (!(capturedPlayer as any).companion_status || (capturedPlayer as any).companion_status === 'with_boss')) {
        const sms = capturedHasMuscle ? pick(MUSCLE_REDUCED_SMS) : pick(ROBBERY_SMS);
        await Q.sendMessage(capturedPlayer.companion_id, 'agent', capturedPlayer.id, 'player', sms);
      }

      // Dispatch event
      await Q.dispatchEvent('robbery.street', {
        player_id: capturedPlayer.id,
        ...robberyContext,
        cash_lost: capturedCashLoss,
        drug_lost: capturedInvItem ? { drug_type: capturedInvItem.drug_type, quantity: capturedInvQty } : null,
        heat_gained: capturedHeatGain,
        muscle_reduced_losses: capturedHasMuscle,
      }, {
        priority: 'high',
        targetPlayerId: capturedPlayer.id,
        energy: 0.7,
      });

      // Bilateral memories
      try {
        if (capturedRobber) {
          await createMemory({
            entityId: capturedRobber.id,
            entityType: 'agent',
            targetId: capturedPlayer.id,
            eventType: 'robbery_committed',
            content: `Robbed a dealer on the street. Got $${capturedCashLoss} cash${capturedInvItem ? ` and some ${capturedInvItem.drug_type}` : ''}.`,
            emotionalWeight: 'positive',
            importance: 5,
            city: capturedPlayer.city,
          });
        }
        await createMemory({
          entityId: capturedPlayer.id,
          entityType: 'player',
          targetId: capturedRobber?.id ?? null,
          eventType: 'robbery_victim',
          content: `Got robbed on the street${capturedRobber ? ` by ${capturedRobber.name}` : ''}. Lost $${capturedCashLoss} cash.${!hasMuscle && !hasLookout ? ' Had NO crew protection — need muscle and lookouts.' : !hasMuscle ? ' Had a lookout but no muscle to fight back.' : !hasLookout ? ' Had muscle but no lookout to spot them coming.' : ' Had crew but they couldn\'t stop it.'}`,
          emotionalWeight: 'negative',
          importance: 6,
          isTraumatic: capturedCashLoss > 2000,
          city: capturedPlayer.city,
        });
      } catch (err: any) {
        console.warn(`[memory] Failed to create robbery memory: ${err.message}`);
      }

      // Crew loyalty hit (halved by doctor_daughter healing boost)
      try {
        const crew = await Q.getCrew(capturedPlayer.id);
        for (const c of crew) {
          let loyaltyHit = Math.floor(Math.random() * 3) + 1;
          if (capturedHasHealingBoost) loyaltyHit = Math.max(1, Math.floor(loyaltyHit * 0.5));
          await Q.updateCrewMember(c.id, { loyalty: Math.max(0, (c.loyalty ?? 50) - loyaltyHit) });
        }
      } catch {}

      // Faction standing hit
      try {
        if (capturedPlayer.city) {
          await Q.upsertFactionStanding(capturedPlayer.id, capturedPlayer.city, -2);
        }
      } catch {}

      // Generate witnesses
      try {
        await generateWitnesses('robbery', capturedPlayer.id, capturedPlayer.id, capturedPlayer.city ?? null);
      } catch {}

      // Cascade: chance of cop interest
      if (Math.random() < ROBBERY.cop_interest_chance) {
        await Q.dispatchEvent('cop.interest', {
          player_id: capturedPlayer.id,
          city: capturedPlayer.city,
          source: 'robbery_report',
          heat_at_time: capturedPlayer.heat + capturedHeatGain,
        }, {
          priority: 'normal',
          targetPlayerId: capturedPlayer.id,
          energy: 0.4,
        });
      }
    });
  }

  // 4. PROPERTY BREAK-INS — rare, targets stashed cash
  for (const p of players) {
    if (SKIP_STATUSES.has(p.status) || !p.city) continue;

    const breakinTimePeriod = getCurrentTimePeriod(p.city);

    let cashDist: any[] = [];
    try {
      cashDist = await Q.getPlayerCashDistribution(p.id);
    } catch { continue; }

    for (const stash of cashDist) {
      if (Number(stash.amount) <= 0) continue;

      // Base break-in chance (very low)
      let breakinChance = DIRTY_CASH_RISK.property_breakin_base;

      // Time-of-day — break-ins more likely at night
      const timeMult = ROBBERY.time_multipliers[breakinTimePeriod] ?? 1.0;
      breakinChance *= timeMult;

      // Roll
      if (Math.random() >= breakinChance) continue;

      const stashAmount = Number(stash.amount);
      const lossPct = randBetween(DIRTY_CASH_RISK.property_breakin_loss_min, DIRTY_CASH_RISK.property_breakin_loss_max);
      const breakinLoss = Math.floor(stashAmount * lossPct);
      if (breakinLoss <= 0) continue;

      const capturedP = p;
      const capturedLoss = breakinLoss;
      const capturedPropertyId = stash.property_asset_id;
      const capturedPropertyName = stash.asset_name ?? 'property';

      writes.push(async () => {
        // Deduct from property stash
        await Q.retrieveCash(capturedPropertyId, capturedLoss);
        // Also deduct from player's dirty cash (property cash is a subset of dirty cash)
        await Q.adjustCash(capturedP.id, -capturedLoss, 0);

        // SMS notification
        if (capturedP.companion_id) {
          await Q.sendMessage(capturedP.companion_id, 'agent', capturedP.id, 'player', pick(BREAKIN_SMS));
        }

        // Dispatch event
        await Q.dispatchEvent('robbery.breakin', {
          player_id: capturedP.id,
          city: capturedP.city,
          property_asset_id: capturedPropertyId,
          cash_lost: capturedLoss,
        }, {
          priority: 'normal',
          targetPlayerId: capturedP.id,
          energy: 0.4,
        });

        // Memory
        try {
          await createMemory({
            entityId: capturedP.id,
            entityType: 'player',
            targetId: null,
            eventType: 'property_breakin',
            content: `Someone broke into ${capturedPropertyName} and stole $${capturedLoss.toLocaleString()} in cash.`,
            emotionalWeight: 'negative',
            importance: 5,
            isTraumatic: capturedLoss > 5000,
            city: capturedP.city,
          });
        } catch {}
      });

      simLogger.logRobbery(p.id, {
        prevented: false, city: p.city, timePeriod: breakinTimePeriod,
        cashLoss: breakinLoss, heatGain: 0,
        drugLost: null, hasMuscle: false,
      });
    }
  }

  // 5. Execute all writes (sequentially to avoid deadlocks)
  let writeErrors = 0;
  for (const writeFn of writes) {
    try {
      await writeFn();
    } catch (err: any) {
      writeErrors++;
      try {
        fs.appendFileSync('./sim-output/agent-debug.log', `[robbery-tick] write error: ${err.message}\n`);
      } catch {}
    }
  }

  if (writes.length > 0) {
    console.log(`[robbery] ${writes.length} robbery events processed${writeErrors > 0 ? `, ${writeErrors} write errors` : ''}`);
  }
}

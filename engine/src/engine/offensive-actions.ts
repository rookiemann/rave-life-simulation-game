/**
 * Offensive Actions Engine — shared logic for competitive player-vs-player actions.
 *
 * Both human players and AI dealers call the SAME functions here.
 * Every offensive action has REAL consequences:
 *   - Heat (draws law enforcement attention)
 *   - Bilateral memories (both sides remember — grudges compound)
 *   - Witnesses (info propagates through the social graph)
 *   - Reputation effects (street cred shifts)
 *   - Escalation risk (offensive_heat accumulates, scaling future consequences)
 *
 * These are NOT first-move plays. They're escalation tools for when
 * competition turns hostile. Smart players hold them back until the
 * situation demands it.
 */

import * as Q from '../db/queries.js';
import { query as rawQuery, execute as rawExecute } from '../db/sqlite.js';
import { randomUUID } from 'crypto';

// ════════════════════════════════════════════════════════════
// CONSEQUENCE SCALING
// ════════════════════════════════════════════════════════════

/**
 * The more dirty plays you make, the worse each subsequent consequence gets.
 * This is the core deterrent — first intimidation costs +3 heat,
 * but a player known for dirty play gets +6, +9...
 */
function getConsequenceMultiplier(offensiveHeat: number): number {
  if (offensiveHeat < 10) return 1.0;
  if (offensiveHeat < 25) return 1.3;
  if (offensiveHeat < 50) return 1.6;
  if (offensiveHeat < 75) return 2.0;
  return 2.5; // notorious — everything costs double+
}

/** Record that an offensive action was taken */
async function recordOffensiveAction(playerId: string, actionType: string, heatCost: number): Promise<void> {
  await rawExecute(
    `UPDATE players SET
       offensive_heat = MIN(100, offensive_heat + ?),
       last_offensive_action = datetime('now'),
       offensive_action_count = offensive_action_count + 1
     WHERE id = ?`,
    [heatCost, playerId]
  );
}

// ════════════════════════════════════════════════════════════
// CONFLICT CONSEQUENCES — first blood, sympathy, retaliation
// ════════════════════════════════════════════════════════════

export interface ConflictResult {
  isRetaliation: boolean;
  isFirstBlood: boolean;
  isBullying: boolean;
  heatMultiplier: number;
  offensiveHeatMultiplier: number;
  consequences: string[];
}

/**
 * Process conflict consequences when a player attacks another player.
 * Called BEFORE the main action executes. Returns modifiers that the
 * action should apply to its costs.
 *
 * Core rules:
 *   - First blood against weaker = bullying → high social cost
 *   - Retaliation = justified → reduced costs
 *   - Victim gains sympathy edges (better prices, new connections)
 *   - Aggressor loses org disposition citywide
 */
export async function processConflictConsequences(
  actorId: string,
  targetId: string,
  actionType: string,
  city: string,
): Promise<ConflictResult> {
  const result: ConflictResult = {
    isRetaliation: false,
    isFirstBlood: false,
    isBullying: false,
    heatMultiplier: 1.0,
    offensiveHeatMultiplier: 1.0,
    consequences: [],
  };

  try {
    const { CONFLICT_CONSEQUENCES: CC } = await import('../config/crime-networks.js');
    const { calculatePlayerRing, compareRings } = await import('./ring.js');

    // Get both players' rings for strength comparison
    const [actorRing, targetRing] = await Promise.all([
      calculatePlayerRing(actorId),
      calculatePlayerRing(targetId),
    ]);
    const ringDiff = compareRings(actorRing.ring, targetRing.ring); // positive = actor stronger

    // Check for existing conflict between these two players
    const existingConflict = await rawQuery<any>(
      `SELECT * FROM player_conflicts
       WHERE status IN ('active', 'cooling')
       AND ((aggressor_id = ? AND defender_id = ?) OR (aggressor_id = ? AND defender_id = ?))
       ORDER BY started_at DESC LIMIT 1`,
      [actorId, targetId, targetId, actorId]
    );

    if (existingConflict.length > 0) {
      const conflict = existingConflict[0];

      if (conflict.defender_id === actorId) {
        // ── RETALIATION — the defender is hitting back ──
        result.isRetaliation = true;
        result.heatMultiplier = CC.retaliation.heat_multiplier;
        result.offensiveHeatMultiplier = CC.retaliation.offensive_heat_multiplier;
        result.consequences.push('RETALIATION: justified response — reduced consequences');

        // Update conflict: defender fought back
        await rawExecute(
          `UPDATE player_conflicts SET
             defender_offensive_count = defender_offensive_count + 1,
             last_action_at = datetime('now')
           WHERE id = ?`,
          [conflict.id]
        );

        // No disposition penalty for retaliation — orgs respect fair play

      } else {
        // ── REPEAT AGGRESSION — aggressor hitting again ──
        const repeatMult = CC.aggressor.repeat_aggression_mult;
        result.offensiveHeatMultiplier = repeatMult;
        result.consequences.push(`REPEAT AGGRESSION: ${Math.round((repeatMult - 1) * 100)}% more offensive heat`);

        await rawExecute(
          `UPDATE player_conflicts SET
             aggressor_offensive_count = aggressor_offensive_count + 1,
             last_action_at = datetime('now')
           WHERE id = ?`,
          [conflict.id]
        );

        // Each repeat hit gives victim more sympathy
        const extraSympathy = 5;
        await rawExecute(
          `UPDATE players SET
             sympathy_score = MIN(100, COALESCE(sympathy_score, 0) + ?),
             sympathy_expires_at = datetime('now', '+' || ? || ' hours')
           WHERE id = ?`,
          [extraSympathy, CC.sympathy_duration_hours, targetId]
        );
        result.consequences.push(`victim sympathy +${extraSympathy} (repeat attack)`);
      }
    } else {
      // ── FIRST BLOOD — new conflict ──
      result.isFirstBlood = true;
      result.consequences.push('FIRST BLOOD: you started this conflict');

      // Create conflict record
      const conflictId = randomUUID();
      await rawExecute(
        `INSERT INTO player_conflicts
         (id, aggressor_id, defender_id, city, first_blood_action, aggressor_ring, defender_ring, ring_diff)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [conflictId, actorId, targetId, city, actionType, actorRing.ring, targetRing.ring, ringDiff]
      );

      // Link both players to the conflict
      await rawExecute(
        `UPDATE players SET active_conflict_id = ? WHERE id IN (?, ?)`,
        [conflictId, actorId, targetId]
      );

      // ── STRENGTH-BASED CONSEQUENCES ──

      if (ringDiff > 0) {
        // BULLYING — aggressor is stronger
        result.isBullying = true;
        result.consequences.push(`BULLYING: attacking a weaker player (${actorRing.ring} vs ${targetRing.ring})`);

        // Heavy disposition hit with all orgs in city
        await applyAggressorDispositionPenalty(actorId, city, CC.aggressor.disposition_hit_bully);
        result.consequences.push(`all orgs: ${CC.aggressor.disposition_hit_bully} disposition (bully penalty)`);

        // Rep loss for being a bully
        await rawExecute(
          `UPDATE players SET street_reputation = MAX(0, street_reputation - ?) WHERE id = ?`,
          [CC.aggressor.rep_loss_bully, actorId]
        );
        result.consequences.push(`-${CC.aggressor.rep_loss_bully} street reputation (bullying)`);

        // Victim gets high sympathy
        await applyVictimSympathy(targetId, actorId, city, CC.sympathy_score.weaker_victim, CC.sympathy_duration_hours);
        result.consequences.push(`victim gains ${CC.sympathy_score.weaker_victim} sympathy (underdog)`);

      } else if (ringDiff === 0) {
        // EQUAL — first blood is risky but not as bad
        result.consequences.push(`FIRST BLOOD against equal (both ${actorRing.ring} ring)`);

        await applyAggressorDispositionPenalty(actorId, city, CC.aggressor.disposition_hit_equal);
        result.consequences.push(`all orgs: ${CC.aggressor.disposition_hit_equal} disposition (started it)`);

        await rawExecute(
          `UPDATE players SET street_reputation = MAX(0, street_reputation - ?) WHERE id = ?`,
          [CC.aggressor.rep_loss_equal_first_blood, actorId]
        );
        result.consequences.push(`-${CC.aggressor.rep_loss_equal_first_blood} street reputation (first blood)`);

        await applyVictimSympathy(targetId, actorId, city, CC.sympathy_score.equal_victim, CC.sympathy_duration_hours);
        result.consequences.push(`victim gains ${CC.sympathy_score.equal_victim} sympathy`);

      } else {
        // PUNCHING UP — aggressor is weaker, attacking stronger
        result.consequences.push(`PUNCHING UP: attacking a stronger player (${actorRing.ring} vs ${targetRing.ring})`);

        // Minimal disposition hit — orgs see it as bold/foolish
        await applyAggressorDispositionPenalty(actorId, city, CC.aggressor.disposition_hit_underdog);

        // No rep loss for punching up
        result.consequences.push('no reputation loss (underdog move)');

        // Minimal sympathy for a stronger player getting hit
        await applyVictimSympathy(targetId, actorId, city, CC.sympathy_score.stronger_victim, CC.sympathy_duration_hours);
      }

      // Victim always gets disposition boost with orgs (they sympathize)
      await applyVictimDispositionBoost(targetId, city, CC.victim.disposition_boost);
      result.consequences.push(`victim org disposition +${CC.victim.disposition_boost} citywide`);

      // Victim gets rep boost (surviving an attack)
      await rawExecute(
        `UPDATE players SET street_reputation = MIN(100, street_reputation + ?) WHERE id = ?`,
        [CC.victim.rep_gain, targetId]
      );
      result.consequences.push(`victim +${CC.victim.rep_gain} street reputation (survivor)`);

      // Victim gets chance at higher-tier source connections
      if (Math.random() < CC.victim.source_connection_chance) {
        await unlockSympathyConnection(targetId, city);
        result.consequences.push('victim unlocked a new connection (sympathy)');
      }
    }
  } catch (err: any) {
    console.warn('[offensive] conflict processing error:', err.message);
  }

  return result;
}

/** Apply disposition penalty to aggressor across all orgs in city */
async function applyAggressorDispositionPenalty(
  aggressorId: string,
  city: string,
  penalty: number,
): Promise<void> {
  try {
    const { adjustDispositionScore } = await import('../handlers/crime-network-tick.js');

    const orgs = await rawQuery<any>(
      `SELECT id FROM organizations WHERE city = ? AND status = 'active'`,
      [city]
    );

    for (const org of orgs) {
      await adjustDispositionScore(aggressorId, org.id, penalty);
    }
  } catch { /* best effort */ }
}

/** Apply disposition boost to victim across all orgs in city */
async function applyVictimDispositionBoost(
  victimId: string,
  city: string,
  boost: number,
): Promise<void> {
  try {
    const { adjustDispositionScore } = await import('../handlers/crime-network-tick.js');

    const orgs = await rawQuery<any>(
      `SELECT id FROM organizations WHERE city = ? AND status = 'active'`,
      [city]
    );

    for (const org of orgs) {
      await adjustDispositionScore(victimId, org.id, boost);
    }
  } catch { /* best effort */ }
}

/** Apply sympathy score + timer to victim */
async function applyVictimSympathy(
  victimId: string,
  aggressorId: string,
  city: string,
  score: number,
  durationHours: number,
): Promise<void> {
  try {
    await rawExecute(
      `UPDATE players SET
         sympathy_score = MIN(100, COALESCE(sympathy_score, 0) + ?),
         sympathy_expires_at = datetime('now', '+' || ? || ' hours')
       WHERE id = ?`,
      [score, durationHours, victimId]
    );
  } catch { /* best effort */ }
}

/** Unlock a higher-tier connection for the victim via sympathy */
async function unlockSympathyConnection(victimId: string, city: string): Promise<void> {
  try {
    // Find an org agent one rank higher than the player's current best connection
    const bestConn = await rawQuery<any>(
      `SELECT MAX(dc.tier) as max_tier FROM drug_connections dc
       WHERE dc.player_id = ? AND dc.city = ? AND dc.status = 'active'`,
      [victimId, city]
    );
    const currentMaxTier = bestConn[0]?.max_tier ?? 1;
    const targetTier = Math.min(4, currentMaxTier + 1);

    // Find a supplier agent at a higher tier in this city
    const suppliers = await rawQuery<any>(
      `SELECT a.id, a.name, a.drug_inventory_type FROM agents a
       WHERE a.city = ? AND a.status = 'active'
       AND a.agent_type = 'supplier'
       AND JSON_EXTRACT(a.agent_state, '$.supplier_tier') >= ?
       AND a.id NOT IN (SELECT agent_id FROM drug_connections WHERE player_id = ? AND agent_id IS NOT NULL)
       ORDER BY RANDOM() LIMIT 1`,
      [city, targetTier, victimId]
    );

    if (suppliers.length === 0) return;

    const supplier = suppliers[0];
    const drugType = supplier.drug_inventory_type ?? 'cocaine';

    // Create the connection
    await rawExecute(
      `INSERT INTO drug_connections (id, player_id, agent_id, drug_type, city, tier, reliability_score, status)
       VALUES (?, ?, ?, ?, ?, ?, 60, 'active')`,
      [randomUUID(), victimId, supplier.id, drugType, city, targetTier]
    );

    // SMS from the supplier — they heard what happened
    const messages = [
      `Heard you caught some heat. That's not right. I can help you out — I got product if you need it.`,
      `Word travels fast. What happened to you wasn't cool. Come see me, I'll set you up.`,
      `I don't like bullies. You need a connect? I got you.`,
    ];
    try {
      await Q.sendMessage(supplier.id, 'agent', victimId, 'player',
        messages[Math.floor(Math.random() * messages.length)]);
    } catch { /* best effort */ }

    // Memory for the supplier
    try {
      const { createMemory } = await import('../services/memory-service.js');
      await createMemory({
        entityId: supplier.id,
        entityType: 'agent',
        targetId: victimId,
        eventType: 'sympathy_connection',
        content: `Reached out to a dealer who got hit by a competitor. Offering to supply them — they deserve a fair shot.`,
        emotionalWeight: 'positive',
        importance: 5,
        city,
      });
    } catch { /* non-critical */ }
  } catch { /* best effort */ }
}

/** Check if an active sympathy discount applies for this player */
export async function getSympathyDiscount(playerId: string): Promise<number> {
  try {
    const rows = await rawQuery<any>(
      `SELECT sympathy_score, sympathy_expires_at FROM players WHERE id = ?`,
      [playerId]
    );
    if (rows.length === 0) return 0;
    const { sympathy_score, sympathy_expires_at } = rows[0];
    if (!sympathy_score || sympathy_score <= 0) return 0;
    if (sympathy_expires_at && new Date(sympathy_expires_at) < new Date()) return 0;

    // Scale discount: max 10% at sympathy_score 30+
    const { CONFLICT_CONSEQUENCES } = await import('../config/crime-networks.js');
    return Math.min(CONFLICT_CONSEQUENCES.victim.buy_discount, (sympathy_score / 30) * CONFLICT_CONSEQUENCES.victim.buy_discount);
  } catch {
    return 0;
  }
}

/** Create bilateral memories — both sides remember the encounter */
async function createBilateralMemories(
  actorId: string, actorType: 'player' | 'agent',
  targetId: string, targetType: 'player' | 'agent',
  eventType: string,
  actorContent: string,
  targetContent: string,
  city: string | null,
  importance: number = 6,
): Promise<void> {
  try {
    const { createMemory } = await import('../services/memory-service.js');

    // Actor remembers what they did
    await createMemory({
      entityId: actorId,
      entityType: actorType,
      targetId: targetId,
      eventType,
      content: actorContent,
      emotionalWeight: 'negative',
      importance,
      city: city ?? undefined,
    });

    // Target remembers what was done to them
    await createMemory({
      entityId: targetId,
      entityType: targetType,
      targetId: actorId,
      eventType,
      content: targetContent,
      emotionalWeight: 'negative',
      importance: importance + 1, // victims remember harder
      city: city ?? undefined,
    });
  } catch { /* non-critical */ }
}

/** Generate witnesses who may spread info */
async function rollWitnesses(eventType: string, locationId: string, actorId: string, city: string | null): Promise<void> {
  try {
    const { generateWitnesses } = await import('../engine/witnesses.js');
    await generateWitnesses(eventType, locationId, actorId, city);
  } catch { /* non-critical */ }
}

/** Send threatening/warning SMS */
async function sendWarningMessage(
  fromId: string, fromType: 'player' | 'agent',
  toId: string, toType: 'player' | 'agent',
  message: string,
): Promise<void> {
  try {
    await Q.sendMessage(fromId, fromType, toId, toType, message);
  } catch { /* best-effort */ }
}

// ════════════════════════════════════════════════════════════
// OFFENSIVE ACTION IMPLEMENTATIONS
// ════════════════════════════════════════════════════════════

export interface OffensiveResult {
  success: boolean;
  message: string;
  heat_gained?: number;
  consequences?: string[];
}

/**
 * UNDERCUT MARKET — flood a drug market to crash prices.
 * Cost: inventory consumed at loss + heat + witnesses
 */
export async function executeUndercutMarket(
  playerId: string,
  drugType: string,
  city: string,
  intensity: 'subtle' | 'aggressive',
): Promise<OffensiveResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return { success: false, message: 'Player not found or dead' };
  if (player.city?.toLowerCase() !== city.toLowerCase()) return { success: false, message: 'Must be in the target city' };

  // Check inventory
  const inv = await rawQuery<any>(
    `SELECT id, quantity FROM player_inventory WHERE player_id = ? AND drug_type = ? AND quantity > 0 LIMIT 1`,
    [playerId, drugType]
  );
  if (inv.length === 0) return { success: false, message: 'No inventory of that drug to dump' };

  const consumed = intensity === 'subtle'
    ? Math.min(inv[0].quantity, 5 + Math.floor(Math.random() * 11)) // 5-15
    : Math.min(inv[0].quantity, 15 + Math.floor(Math.random() * 16)); // 15-30

  // Consume inventory (dumped at loss — no revenue)
  await rawExecute(
    `UPDATE player_inventory SET quantity = quantity - ? WHERE id = ?`,
    [consumed, inv[0].id]
  );

  // Crash the market price
  const reduction = intensity === 'subtle'
    ? 0.03 + Math.random() * 0.05 // 3-8%
    : 0.08 + Math.random() * 0.07; // 8-15%

  const market = await Q.getMarketState(city, drugType);
  if (market) {
    const newMod = Math.max(0.50, (market.price_modifier ?? 1.0) - reduction);
    await Q.updateMarketState(city, drugType, { price_modifier: newMod });
  }

  // Consequences scale with offensive_heat
  const mult = getConsequenceMultiplier(Number(player.offensive_heat ?? 0));
  const baseHeat = intensity === 'subtle' ? 2 : 5;
  const heatGain = Math.round(baseHeat * mult);

  await Q.adjustHeat(playerId, heatGain, city);
  await recordOffensiveAction(playerId, 'undercut_market', baseHeat);

  // Intel for other players in the city
  try {
    const cityPlayers = await rawQuery<any>(
      `SELECT id FROM players WHERE city = ? AND id != ? AND is_alive = 1 AND status = 'active'`,
      [city, playerId]
    );
    for (const p of cityPlayers) {
      if (Math.random() > 0.40) continue;
      await Q.createIntel({
        player_id: p.id,
        intel_category: 'drug_market',
        intel_type: 'price_war',
        city,
        title: `${drugType} prices crashing`,
        detail: `Someone's flooding the ${city} ${drugType} market. Prices dropped ${Math.round(reduction * 100)}%.`,
        data: JSON.stringify({ drug: drugType }),
        source_ring: 'street',
        accuracy: 75 + Math.round(Math.random() * 15),
        modifier_value: -reduction,
        expires_at: new Date(Date.now() + 8 * 3600_000),
      });
    }
  } catch { /* non-critical */ }

  await rollWitnesses('market_manipulation', playerId, playerId, city);

  const consequences = [`+${heatGain} heat`, `${consumed} units consumed at loss`, `${Math.round(reduction * 100)}% price drop`];
  if (mult > 1.0) consequences.push(`consequence multiplier: ${mult.toFixed(1)}x (offensive reputation)`);

  return { success: true, message: `Dumped ${consumed} units of ${drugType}. Market crashed ${Math.round(reduction * 100)}%.`, heat_gained: heatGain, consequences };
}

/**
 * INTIMIDATE PLAYER — send crew to raise a rival's heat.
 * Cost: heat to self + potential retaliation + bilateral memories
 */
export async function executeIntimidatePlayer(
  playerId: string,
  targetPlayerId: string,
): Promise<OffensiveResult> {
  const [player, target] = await Promise.all([Q.getPlayer(playerId), Q.getPlayer(targetPlayerId)]);
  if (!player || !player.is_alive) return { success: false, message: 'Player not found' };
  if (!target || !target.is_alive) return { success: false, message: 'Target not found or dead' };
  if (player.city?.toLowerCase() !== target.city?.toLowerCase()) return { success: false, message: 'Must be in the same city' };
  if (playerId === targetPlayerId) return { success: false, message: 'Cannot intimidate yourself' };

  // Need rep >= 20 OR 2+ crew
  const crewCount = await rawQuery<any>(
    `SELECT COUNT(*) as cnt FROM agents WHERE primary_player_id = ? AND agent_type = 'crew_member' AND status = 'active'`,
    [playerId]
  );
  const hasCrewMuscle = Number(crewCount[0]?.cnt ?? 0) >= 2;
  if (Number(player.street_reputation ?? 0) < 20 && !hasCrewMuscle) {
    return { success: false, message: 'Need street reputation >= 20 or at least 2 crew members' };
  }

  const city = player.city ?? '';

  // ── Conflict consequences — first blood, retaliation, bullying ──
  const conflict = await processConflictConsequences(playerId, targetPlayerId, 'intimidate', city);

  const mult = getConsequenceMultiplier(Number(player.offensive_heat ?? 0));

  // Target gets heat
  const targetHeatGain = 3 + Math.floor(Math.random() * 5); // 3-7
  await Q.adjustHeat(targetPlayerId, targetHeatGain, city);

  // Self heat — modified by conflict status (retaliation = half heat)
  const selfHeat = Math.round(2 * mult * conflict.heatMultiplier);
  await Q.adjustHeat(playerId, selfHeat, city);
  await recordOffensiveAction(playerId, 'intimidate', Math.round(3 * conflict.offensiveHeatMultiplier));

  // Reputation shift (conflict may override)
  if (!conflict.isRetaliation) {
    try {
      await rawExecute(`UPDATE players SET street_reputation = MIN(100, street_reputation + 1) WHERE id = ?`, [playerId]);
      await rawExecute(`UPDATE players SET street_reputation = MAX(0, street_reputation - 2) WHERE id = ?`, [targetPlayerId]);
    } catch { /* non-critical */ }
  }

  // Bilateral memories — this is what makes it sting
  await createBilateralMemories(
    playerId, 'player', targetPlayerId, 'player',
    'intimidation',
    `Sent crew to intimidate ${target.username ?? 'a rival'}. ${conflict.isRetaliation ? 'Payback.' : 'Establishing dominance.'}`,
    `Got intimidated by ${player.username ?? 'someone'}. Their crew showed up at my spot.`,
    city, 7,
  );

  // Crew retaliation chance — target's crew fights back
  const targetCrewCount = await rawQuery<any>(
    `SELECT COUNT(*) as cnt FROM agents WHERE primary_player_id = ? AND agent_type = 'crew_member' AND status = 'active'`,
    [targetPlayerId]
  );
  const consequences = [`+${selfHeat} heat to you`, `+${targetHeatGain} heat to target`, ...conflict.consequences];

  if (Number(targetCrewCount[0]?.cnt ?? 0) > 0 && Math.random() < 0.20) {
    const retaliationHeat = 3 + Math.floor(Math.random() * 3);
    await Q.adjustHeat(playerId, retaliationHeat, city);
    consequences.push(`target's crew retaliated: +${retaliationHeat} extra heat`);
  }

  // SMS warning to target
  const threats = [
    `You need to watch your back. This is your only warning.`,
    `Nice spot you got there. Would be a shame if something happened to it.`,
    `We need to talk about who runs things around here. And it ain't you.`,
  ];
  await sendWarningMessage(playerId, 'player', targetPlayerId, 'player', threats[Math.floor(Math.random() * threats.length)]);

  await rollWitnesses('intimidation', playerId, playerId, city);

  if (mult > 1.0) consequences.push(`consequence multiplier: ${mult.toFixed(1)}x`);

  return { success: true, message: `Intimidated ${target.username ?? 'target'}. Their heat +${targetHeatGain}.`, heat_gained: selfHeat, consequences };
}

/**
 * SNITCH ON PLAYER — anonymous tip to cops. Devastating if you're caught.
 * Cost: if discovered, massive rep/trust destruction + bilateral memory
 */
export async function executeSnitchOnPlayer(
  playerId: string,
  targetPlayerId: string,
  anonymous: boolean = true,
): Promise<OffensiveResult> {
  const [player, target] = await Promise.all([Q.getPlayer(playerId), Q.getPlayer(targetPlayerId)]);
  if (!player || !player.is_alive) return { success: false, message: 'Player not found' };
  if (!target || !target.is_alive) return { success: false, message: 'Target not found or dead' };
  if (playerId === targetPlayerId) return { success: false, message: 'Cannot snitch on yourself' };

  const city = target.city ?? player.city ?? '';

  // ── Conflict consequences ──
  const conflict = await processConflictConsequences(playerId, targetPlayerId, 'snitch', city);
  const mult = getConsequenceMultiplier(Number(player.offensive_heat ?? 0));

  // Build case against target
  const caseStrength = 8 + Math.floor(Math.random() * 11); // 8-18 evidence points

  // Find or create a case
  const existingCase = await rawQuery<any>(
    `SELECT id FROM prison_cases WHERE player_id = ? AND status IN ('building','investigating') LIMIT 1`,
    [targetPlayerId]
  );

  if (existingCase.length > 0) {
    await rawExecute(
      `UPDATE prison_cases SET case_strength = MIN(100, case_strength + ?) WHERE id = ?`,
      [caseStrength, existingCase[0].id]
    );
  }

  // Cop gets memory of the tip
  const cops = await rawQuery<any>(
    `SELECT id FROM agents WHERE city = ? AND agent_type = 'cop' AND status = 'active' LIMIT 1`,
    [city]
  );
  if (cops.length > 0) {
    try {
      const { createMemory } = await import('../services/memory-service.js');
      await createMemory({
        entityId: cops[0].id,
        entityType: 'agent',
        targetId: targetPlayerId,
        eventType: 'received_anonymous_tip',
        content: `Anonymous tip: a dealer is moving weight in ${city}. Evidence points to ${target.username ?? 'unknown'}.`,
        emotionalWeight: 'positive',
        importance: 8,
        city,
      });
    } catch { /* non-critical */ }
  }

  // Non-anonymous: snitch gets heat reduction but is more exposed
  const consequences: string[] = [`+${caseStrength} evidence against target`];
  let selfHeat = 0;

  if (!anonymous) {
    await Q.adjustHeat(playerId, -3, city);
    consequences.push('-3 heat (cop reward)');
  }

  // DISCOVERY RISK — the core deterrent (retaliation reduces risk)
  const discoveryChance = (anonymous ? 0.10 * mult : 0.25 * mult) * conflict.heatMultiplier;
  let discovered = false;

  if (Math.random() < discoveryChance) {
    discovered = true;
    // Devastating consequences
    const repLoss = Math.round(15 * mult);
    await rawExecute(
      `UPDATE players SET street_reputation = MAX(0, street_reputation - ?) WHERE id = ?`,
      [repLoss, playerId]
    );
    selfHeat = Math.round(5 * mult);
    await Q.adjustHeat(playerId, selfHeat, city);

    consequences.push(`DISCOVERED as snitch: -${repLoss} reputation, +${selfHeat} heat`);
    consequences.push('connections in city may go cold');

    // All connections in city get snitch_suspected memory
    try {
      const connections = await rawQuery<any>(
        `SELECT c.agent_id FROM drug_connections c
         JOIN agents a ON a.id = c.agent_id
         WHERE c.player_id = ? AND a.city = ? AND c.status = 'active'`,
        [playerId, city]
      );
      for (const conn of connections) {
        // 40% of connections hear about it and go cold
        if (Math.random() < 0.40) {
          await rawExecute(
            `UPDATE drug_connections SET reliability_score = MAX(10, reliability_score - 20) WHERE player_id = ? AND agent_id = ?`,
            [playerId, conn.agent_id]
          );
        }
      }
    } catch { /* non-critical */ }

    // Target knows who snitched
    await createBilateralMemories(
      playerId, 'player', targetPlayerId, 'player',
      'snitching_discovered',
      `Got caught snitching on ${target.username ?? 'a rival'}. Word is out. This was a mistake.`,
      `Found out ${player.username ?? 'someone'} snitched on me to the cops. They're dead to me.`,
      city, 9, // very high importance — traumatic
    );

    await sendWarningMessage(targetPlayerId, 'player', playerId, 'player',
      `I know what you did, rat. Watch your back.`);
  } else {
    // Not discovered — actor still remembers privately
    try {
      const { createMemory } = await import('../services/memory-service.js');
      await createMemory({
        entityId: playerId,
        entityType: 'player',
        targetId: targetPlayerId,
        eventType: 'snitched_anonymously',
        content: `Tipped off the cops about ${target.username ?? 'a rival'}. Nobody knows... yet.`,
        emotionalWeight: 'negative',
        importance: 5,
        city,
      });
    } catch { /* non-critical */ }
  }

  await recordOffensiveAction(playerId, 'snitch', Math.round(2 * conflict.offensiveHeatMultiplier));
  consequences.push(...conflict.consequences);
  if (mult > 1.0) consequences.push(`consequence multiplier: ${mult.toFixed(1)}x`);

  return {
    success: true,
    message: discovered
      ? `Snitched on ${target.username ?? 'target'} but GOT CAUGHT. Word is out.`
      : `Anonymous tip sent. Case evidence +${caseStrength}.`,
    heat_gained: selfHeat,
    consequences,
  };
}

/**
 * POACH CREW — steal a crew member from another player.
 * Cost: signing bonus + heat + reputation risk on failure
 */
export async function executePoachCrew(
  playerId: string,
  targetPlayerId: string,
  crewMemberId?: string,
): Promise<OffensiveResult> {
  const [player, target] = await Promise.all([Q.getPlayer(playerId), Q.getPlayer(targetPlayerId)]);
  if (!player || !player.is_alive) return { success: false, message: 'Player not found' };
  if (!target || !target.is_alive) return { success: false, message: 'Target not found or dead' };
  if (player.city?.toLowerCase() !== target.city?.toLowerCase()) return { success: false, message: 'Must be in the same city' };

  // Find target crew member
  let crewQuery = `SELECT id, name, loyalty_to_player, cash FROM agents
    WHERE primary_player_id = ? AND agent_type = 'crew_member' AND status = 'active'`;
  const params: any[] = [targetPlayerId];

  if (crewMemberId) {
    crewQuery += ` AND id = ?`;
    params.push(crewMemberId);
  } else {
    crewQuery += ` ORDER BY loyalty_to_player ASC LIMIT 1`; // pick least loyal
  }

  const crewMembers = await rawQuery<any>(crewQuery, params);
  if (crewMembers.length === 0) return { success: false, message: 'Target has no crew to poach' };

  const crew = crewMembers[0];
  const signingBonus = Math.round(Number(crew.cash ?? 2000) * 3); // 3x their cash as bonus

  if (Number(player.cash_dirty ?? 0) < signingBonus) {
    return { success: false, message: `Need $${signingBonus.toLocaleString()} signing bonus (3x crew wage)` };
  }

  const city = player.city ?? '';

  // ── Conflict consequences ──
  const conflict = await processConflictConsequences(playerId, targetPlayerId, 'poach_crew', city);
  const mult = getConsequenceMultiplier(Number(player.offensive_heat ?? 0));
  const loyalty = Number(crew.loyalty_to_player ?? 50);

  // Success chance based on crew loyalty to current boss
  let successChance: number;
  if (loyalty < 40) successChance = 0.40;
  else if (loyalty < 60) successChance = 0.20;
  else successChance = 0.05;

  // Player rep bonus
  const repDiff = Number(player.street_reputation ?? 0) - Number(target.street_reputation ?? 0);
  if (repDiff > 20) successChance += 0.10;

  const success = Math.random() < successChance;
  const consequences: string[] = [...conflict.consequences];

  // Pay signing bonus regardless
  await rawExecute(
    `UPDATE players SET cash_dirty = cash_dirty - ? WHERE id = ?`,
    [signingBonus, playerId]
  );
  consequences.push(`-$${signingBonus.toLocaleString()} signing bonus`);

  // Heat — modified by conflict status
  const heatGain = Math.round(3 * mult * conflict.heatMultiplier);
  await Q.adjustHeat(playerId, heatGain, city);
  consequences.push(`+${heatGain} heat`);

  await recordOffensiveAction(playerId, 'poach_crew', Math.round(3 * conflict.offensiveHeatMultiplier));

  if (success) {
    // Reassign crew member
    await rawExecute(
      `UPDATE agents SET primary_player_id = ?, loyalty_to_player = 30 WHERE id = ?`,
      [playerId, crew.id]
    );

    await createBilateralMemories(
      playerId, 'player', targetPlayerId, 'player',
      'crew_poached',
      `Poached ${crew.name} from ${target.username ?? 'a rival'}. They work for me now.`,
      `Lost ${crew.name} — they were poached by ${player.username ?? 'another dealer'}. Can't trust anyone.`,
      city, 7,
    );

    await sendWarningMessage(playerId, 'player', targetPlayerId, 'player',
      `Your boy ${crew.name}? Works for me now. Maybe treat your people better.`);

    consequences.push(`SUCCESS: ${crew.name} joins your crew (loyalty: 30)`);
  } else {
    // Failed — target gets warned, poacher loses rep
    const repLoss = Math.round(5 * mult);
    await rawExecute(
      `UPDATE players SET street_reputation = MAX(0, street_reputation - ?) WHERE id = ?`,
      [repLoss, playerId]
    );

    await sendWarningMessage(targetPlayerId, 'player', playerId, 'player',
      `Somebody tried to turn ${crew.name}. They stayed loyal. You should watch yourself.`);

    // Crew loyalty to current boss INCREASES (they proved themselves)
    await rawExecute(
      `UPDATE agents SET loyalty_to_player = MIN(100, loyalty_to_player + 10) WHERE id = ?`,
      [crew.id]
    );

    consequences.push(`FAILED: ${crew.name} stayed loyal. -${repLoss} reputation.`);
  }

  await rollWitnesses('crew_poaching', playerId, playerId, city);
  if (mult > 1.0) consequences.push(`consequence multiplier: ${mult.toFixed(1)}x`);

  return {
    success: true, // action executed, even if poach failed
    message: success
      ? `Poached ${crew.name} from ${target.username ?? 'target'}.`
      : `Failed to poach ${crew.name}. They stayed loyal. Word is out.`,
    heat_gained: heatGain,
    consequences,
  };
}

/**
 * HARASS VENUE — attack a rival's venue (bribe inspector, scare customers, trash it, poach manager).
 * Cost: cash + heat + witnesses + possible mob retaliation
 */
export async function executeHarassVenue(
  playerId: string,
  venueId: string,
  method: 'bribe_inspector' | 'scare_customers' | 'trash_venue' | 'poach_manager',
): Promise<OffensiveResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return { success: false, message: 'Player not found' };

  const venues = await rawQuery<any>(`SELECT * FROM venues WHERE id = ? AND status = 'open'`, [venueId]);
  if (venues.length === 0) return { success: false, message: 'Venue not found or inactive' };
  const venue = venues[0];

  if (venue.player_id === playerId) return { success: false, message: 'Cannot harass your own venue' };
  if (player.city?.toLowerCase() !== venue.city?.toLowerCase()) return { success: false, message: 'Must be in the same city' };

  const city = player.city ?? '';

  // ── Conflict consequences (if venue has a player owner) ──
  let conflict: ConflictResult | null = null;
  if (venue.player_id) {
    conflict = await processConflictConsequences(playerId, venue.player_id, 'harass_venue', city);
  }
  const conflictHeatMult = conflict?.heatMultiplier ?? 1.0;
  const conflictOffMult = conflict?.offensiveHeatMultiplier ?? 1.0;

  const mult = getConsequenceMultiplier(Number(player.offensive_heat ?? 0));
  const consequences: string[] = conflict?.consequences ? [...conflict.consequences] : [];

  // Method-specific costs and effects
  let cashCost = 0;
  let heatGain = 0;
  let harassmentIncrease = 0;
  let effectDescription = '';

  switch (method) {
    case 'bribe_inspector':
      cashCost = 2000 + Math.floor(Math.random() * 3001); // $2000-5000
      heatGain = Math.round(2 * mult);
      harassmentIncrease = 15;
      effectDescription = 'Health inspector tipped off — +10% closure risk next week';
      break;
    case 'scare_customers':
      heatGain = Math.round(3 * mult);
      harassmentIncrease = 20;
      effectDescription = 'Customers scared away — -20% revenue next week';
      break;
    case 'trash_venue':
      cashCost = 1000;
      heatGain = Math.round(5 * mult);
      harassmentIncrease = 30;
      effectDescription = 'Venue trashed — -30% revenue, major heat';
      // Need crew with muscle
      const muscleCheck = await rawQuery<any>(
        `SELECT COUNT(*) as cnt FROM agents WHERE primary_player_id = ? AND agent_type = 'crew_member' AND status = 'active'`,
        [playerId]
      );
      if (Number(muscleCheck[0]?.cnt ?? 0) === 0) {
        return { success: false, message: 'Need at least 1 crew member to trash a venue' };
      }
      break;
    case 'poach_manager':
      cashCost = 3000 + Math.floor(Math.random() * 5001); // $3000-8000
      heatGain = Math.round(2 * mult);
      harassmentIncrease = 10;
      effectDescription = 'Manager approached — loyalty under pressure';
      break;
  }

  // Pay costs — atomic deduct
  if (cashCost > 0) {
    if (!await Q.atomicDeductDirty(playerId, cashCost)) {
      return { success: false, message: `Need $${cashCost.toLocaleString()} cash` };
    }
    consequences.push(`-$${cashCost.toLocaleString()} cash`);
  }

  // Apply heat — modified by conflict status
  heatGain = Math.round(heatGain * conflictHeatMult);
  await Q.adjustHeat(playerId, heatGain, city);
  consequences.push(`+${heatGain} heat`);

  // Apply harassment to venue
  const newHarassment = Math.min(100, Number(venue.harassment_level ?? 0) + harassmentIncrease);
  await rawExecute(`UPDATE venues SET harassment_level = ? WHERE id = ?`, [newHarassment, venueId]);

  // Poach manager special: reduce manager loyalty
  if (method === 'poach_manager' && venue.manager_id) {
    const manager = await Q.getAgent(venue.manager_id);
    if (manager) {
      const newLoyalty = Math.max(0, Number(manager.loyalty_to_player ?? 50) - 15);
      await Q.updateAgent(manager.id, { loyalty_to_player: newLoyalty });
      consequences.push(`manager loyalty -15 (now ${newLoyalty})`);
    }
  }

  await recordOffensiveAction(playerId, 'harass_venue', Math.round(heatGain * conflictOffMult));

  // Notify venue owner
  if (venue.player_id) {
    const owner = await Q.getPlayer(venue.player_id);
    const messages: Record<string, string[]> = {
      bribe_inspector: ['Heard the health inspector got a little envelope about your spot. Watch yourself.'],
      scare_customers: ['Word on the street — somebody\'s been warning people away from your venue.'],
      trash_venue: ['Your spot got hit last night. Broken windows, graffiti — somebody sent a message.'],
      poach_manager: ['Your manager\'s been getting offers from another crew. Keep an eye on loyalty.'],
    };
    const msg = messages[method][0];
    // Send anonymously (from a random agent, not directly from attacker)
    try {
      const anon = await rawQuery<any>(
        `SELECT id FROM agents WHERE city = ? AND status = 'active' LIMIT 1`, [city]
      );
      if (anon.length > 0) {
        await sendWarningMessage(anon[0].id, 'agent', venue.player_id, 'player', msg);
      }
    } catch { /* best-effort */ }

    // Bilateral memories
    await createBilateralMemories(
      playerId, 'player', venue.player_id, 'player',
      'venue_harassment',
      `Harassed ${venue.name} (${method.replace(/_/g, ' ')}). Targeting a competitor's business.`,
      `My venue "${venue.name}" was attacked (${method.replace(/_/g, ' ')}). Someone is after my business.`,
      city, 7,
    );

    // Mob protection retaliation
    if (venue.org_id && Math.random() < 0.30 * mult) {
      const mobHeat = Math.round(5 * mult);
      await Q.adjustHeat(playerId, mobHeat, city);
      consequences.push(`MOB RETALIATION: +${mobHeat} extra heat (venue has org protection)`);
    }
  }

  // Intel for venue owner
  if (venue.player_id) {
    try {
      await Q.createIntel({
        player_id: venue.player_id,
        intel_category: 'market_prices' as any,
        intel_type: 'venue_harassment',
        city,
        title: `${venue.name} targeted: ${method.replace(/_/g, ' ')}`,
        detail: `Your venue "${venue.name}" was hit. Harassment level now at ${newHarassment}.`,
        data: JSON.stringify({ venue_id: venueId, attack_type: method, harassment_level: newHarassment }),
        source_ring: 'street',
        accuracy: 70 + Math.round(Math.random() * 20),
        modifier_value: null,
        expires_at: new Date(Date.now() + 7 * 24 * 3600_000),
      });
    } catch { /* non-critical */ }
  }

  await rollWitnesses('venue_harassment', venueId, playerId, city);
  if (mult > 1.0) consequences.push(`consequence multiplier: ${mult.toFixed(1)}x`);
  consequences.push(effectDescription);

  return { success: true, message: `${method.replace(/_/g, ' ')} on ${venue.name}. Harassment level: ${newHarassment}.`, heat_gained: heatGain, consequences };
}

/**
 * CONTEST TERRITORY — muscle into a rival's spot, stealing market share.
 * Cost: heat + violence risk + bilateral memory + crew required
 */
export async function executeContestTerritory(
  playerId: string,
  spotId: string,
): Promise<OffensiveResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return { success: false, message: 'Player not found' };

  // Need at least 1 crew member for backup
  const crewCount = await rawQuery<any>(
    `SELECT COUNT(*) as cnt FROM agents WHERE primary_player_id = ? AND agent_type = 'crew_member' AND status = 'active'`,
    [playerId]
  );
  if (Number(crewCount[0]?.cnt ?? 0) === 0) {
    return { success: false, message: 'Need at least 1 crew member as backup' };
  }

  // Verify spot exists in player's city
  const spots = await rawQuery<any>(
    `SELECT * FROM spots WHERE id = ? AND city = ?`, [spotId, player.city ?? '']
  );
  if (spots.length === 0) return { success: false, message: 'Spot not found in your city' };

  // Find current territory holders
  const territories = await rawQuery<any>(
    `SELECT * FROM territory_control WHERE spot_id = ? AND status = 'active' AND player_id != ?`,
    [spotId, playerId]
  );

  const city = player.city ?? '';

  // ── Conflict consequences for each territory holder ──
  let bestConflict: ConflictResult | null = null;
  for (const t of territories) {
    if (t.player_id) {
      const conflict = await processConflictConsequences(playerId, t.player_id, 'contest_territory', city);
      if (!bestConflict || conflict.consequences.length > bestConflict.consequences.length) {
        bestConflict = conflict;
      }
    }
  }
  const conflictHeatMult = bestConflict?.heatMultiplier ?? 1.0;
  const conflictOffMult = bestConflict?.offensiveHeatMultiplier ?? 1.0;

  const mult = getConsequenceMultiplier(Number(player.offensive_heat ?? 0));
  const heatGain = Math.round(4 * mult * conflictHeatMult);
  const consequences: string[] = bestConflict?.consequences ? [...bestConflict.consequences, `+${heatGain} heat`] : [`+${heatGain} heat`];

  await Q.adjustHeat(playerId, heatGain, city);
  await recordOffensiveAction(playerId, 'contest_territory', Math.round(4 * conflictOffMult));

  // Take territory
  const controlGain = 10 + Math.floor(Math.random() * 11); // 10-20%

  // Reduce existing controllers
  for (const t of territories) {
    const newControl = Math.max(0, Number(t.control_pct) - controlGain);
    await rawExecute(`UPDATE territory_control SET control_pct = ? WHERE id = ?`, [newControl, t.id]);

    // Notify the player who lost territory
    if (t.player_id) {
      await createBilateralMemories(
        playerId, 'player', t.player_id, 'player',
        'territory_contested',
        `Took ${controlGain}% control of ${spots[0].name} from ${t.player_id}.`,
        `Lost ${controlGain}% of ${spots[0].name}. Someone muscled in on my territory.`,
        city, 6,
      );

      await sendWarningMessage(playerId, 'player', t.player_id, 'player',
        `${spots[0].name}? I sell there now. Deal with it.`);
    }
  }

  // Add/increase player's own control
  const existingControl = await rawQuery<any>(
    `SELECT id, control_pct FROM territory_control WHERE spot_id = ? AND player_id = ?`,
    [spotId, playerId]
  );
  if (existingControl.length > 0) {
    const newPct = Math.min(100, Number(existingControl[0].control_pct) + controlGain);
    await rawExecute(`UPDATE territory_control SET control_pct = ? WHERE id = ?`, [newPct, existingControl[0].id]);
  } else {
    await rawExecute(
      `INSERT INTO territory_control (id, spot_id, player_id, control_pct, status) VALUES (?, ?, ?, ?, 'active')`,
      [randomUUID(), spotId, playerId, controlGain]
    );
  }

  // Violence risk — 15% chance of violent encounter
  if (Math.random() < 0.15 * mult) {
    const violenceHeat = 3 + Math.floor(Math.random() * 6); // 3-8
    await Q.adjustHeat(playerId, violenceHeat, city);
    consequences.push(`VIOLENT ENCOUNTER: +${violenceHeat} extra heat`);
  }

  await rollWitnesses('territory_contest', spotId, playerId, city);
  consequences.push(`+${controlGain}% territory control`);
  if (mult > 1.0) consequences.push(`consequence multiplier: ${mult.toFixed(1)}x`);

  return { success: true, message: `Took ${controlGain}% control of ${spots[0].name}.`, heat_gained: heatGain, consequences };
}

/**
 * START PRICE WAR — bigger than undercut. Dumps heavy inventory, creates citywide intel.
 * Cost: 30 units + high heat + everyone in city knows
 */
export async function executeStartPriceWar(
  playerId: string,
  drugType: string,
  city: string,
): Promise<OffensiveResult> {
  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive) return { success: false, message: 'Player not found' };
  if (player.city?.toLowerCase() !== city.toLowerCase()) return { success: false, message: 'Must be in the target city' };
  if (Number(player.street_reputation ?? 0) < 30) return { success: false, message: 'Need street reputation >= 30 to start a price war' };

  // Need 50+ units
  const inv = await rawQuery<any>(
    `SELECT id, quantity FROM player_inventory WHERE player_id = ? AND drug_type = ? AND quantity >= 50 LIMIT 1`,
    [playerId, drugType]
  );
  if (inv.length === 0) return { success: false, message: 'Need 50+ units of this drug to start a price war' };

  // Consume 30 units
  await rawExecute(`UPDATE player_inventory SET quantity = quantity - 30 WHERE id = ?`, [inv[0].id]);

  // Major price crash
  const reduction = 0.08 + Math.random() * 0.07; // 8-15%
  const market = await Q.getMarketState(city, drugType);
  if (market) {
    const newMod = Math.max(0.40, (market.price_modifier ?? 1.0) - reduction);
    await Q.updateMarketState(city, drugType, { price_modifier: newMod });
  }

  const mult = getConsequenceMultiplier(Number(player.offensive_heat ?? 0));
  const heatGain = Math.round(5 * mult);
  await Q.adjustHeat(playerId, heatGain, city);
  await recordOffensiveAction(playerId, 'price_war', 5);

  // Chaos heat — +2 to ALL dealers in city
  try {
    const cityPlayers = await rawQuery<any>(
      `SELECT id FROM players WHERE city = ? AND id != ? AND is_alive = 1 AND status = 'active'`,
      [city, playerId]
    );
    for (const p of cityPlayers) {
      await Q.adjustHeat(p.id, 2, city);
    }
  } catch { /* non-critical */ }

  // Intel for EVERYONE in the city
  try {
    const allPlayers = await rawQuery<any>(
      `SELECT id FROM players WHERE city = ? AND is_alive = 1 AND status = 'active'`,
      [city]
    );
    for (const p of allPlayers) {
      await Q.createIntel({
        player_id: p.id,
        intel_category: 'drug_market',
        intel_type: 'price_war',
        city,
        title: `${drugType} price war erupts`,
        detail: `Someone's dumping ${drugType} at rock-bottom prices. Market crashed ${Math.round(reduction * 100)}%. Margins are razor thin.`,
        data: JSON.stringify({ drug: drugType, reduction }),
        source_ring: 'street',
        accuracy: 90,
        modifier_value: -reduction,
        expires_at: new Date(Date.now() + 24 * 3600_000),
      });
    }
  } catch { /* non-critical */ }

  await rollWitnesses('price_war', playerId, playerId, city);

  const consequences = [
    `+${heatGain} heat`, '30 units consumed', `${Math.round(reduction * 100)}% price crash`,
    '+2 heat to all dealers in city (chaos)', 'everyone in city alerted',
  ];
  if (mult > 1.0) consequences.push(`consequence multiplier: ${mult.toFixed(1)}x`);

  return { success: true, message: `Price war started. ${drugType} crashed ${Math.round(reduction * 100)}% in ${city}.`, heat_gained: heatGain, consequences };
}

// ════════════════════════════════════════════════════════════
// ORDER HIT — nuclear option, top of the escalation ladder
// ════════════════════════════════════════════════════════════

export interface HitOrderResult extends OffensiveResult {
  hit_id?: string;
  hitman_name?: string;
  cost?: number;
  initial_success_prob?: number;
}

/**
 * ORDER HIT — the nuclear option.
 *
 * Flows through the full conflict consequence engine:
 *   - processConflictConsequences (first blood / retaliation / bullying)
 *   - recordOffensiveAction (offensive_heat accumulation)
 *   - Bilateral memories + witnesses
 *   - Standing DEDUCTED (not just checked)
 *   - Cooldown enforced (7 days between orders)
 *   - Max 1 concurrent active hit
 *   - Massive offensive_heat cost — pushes you deep into consequence scaling
 */
export async function executeOrderHit(
  playerId: string,
  targetId: string,
  tier: 'warning' | 'cheap' | 'standard' | 'serious' | 'premium',
): Promise<HitOrderResult> {
  const { HIT } = await import('../config/law.js');
  const { calculatePlayerRing } = await import('./ring.js');

  const player = await Q.getPlayer(playerId);
  if (!player || !player.is_alive || player.status !== 'active') {
    return { success: false, message: 'Player not available' };
  }
  if (targetId === playerId) return { success: false, message: 'Cannot order a hit on yourself' };

  const target = await Q.getPlayer(targetId);
  if (!target || !target.is_alive) return { success: false, message: 'Target not available' };

  const city = player.city ?? '';

  // ── Ring requirement ──
  const ringInfo = await calculatePlayerRing(playerId);
  const ringOrder = ['street', 'city', 'faction', 'cross_faction', 'source'];
  if (ringOrder.indexOf(ringInfo.ring) < ringOrder.indexOf(HIT.min_ring)) {
    return { success: false, message: `Need at least ${HIT.min_ring} ring. You are ${ringInfo.ring}.` };
  }

  // ── Standing requirement + DEDUCTION ──
  const standing = player.city ? await Q.getFactionStanding(playerId, player.city) : null;
  if (!standing || standing.standing < HIT.min_standing) {
    return { success: false, message: `Need ${HIT.min_standing}+ faction standing. Have ${standing?.standing ?? 0}.` };
  }

  // ── Cooldown check (7 days between hit orders) ──
  const lastHit = await rawQuery<any>(
    `SELECT created_at FROM hits WHERE orderer_id = ? ORDER BY created_at DESC LIMIT 1`,
    [playerId]
  );
  if (lastHit.length > 0) {
    const elapsed = Date.now() - new Date(lastHit[0].created_at).getTime();
    const cooldownMs = (HIT as any).cooldown_days * 24 * 3600_000;
    if (elapsed < cooldownMs) {
      const daysLeft = Math.ceil((cooldownMs - elapsed) / (24 * 3600_000));
      return { success: false, message: `Hit cooldown — wait ${daysLeft} more day(s). This isn't something you do casually.` };
    }
  }

  // ── Max concurrent active hits ──
  const activeHits = await rawQuery<any>(
    `SELECT COUNT(*) as cnt FROM hits WHERE orderer_id = ? AND status IN ('pending', 'in_progress')`,
    [playerId]
  );
  if (Number(activeHits[0]?.cnt ?? 0) >= (HIT as any).max_concurrent) {
    return { success: false, message: 'Already have an active hit. One at a time.' };
  }

  // ── Calculate cost ──
  const tierConfig = HIT.cost_tiers[tier];
  const [pctMin, pctMax] = tierConfig.pct_range;
  const costPct = pctMin + Math.random() * (pctMax - pctMin);
  const totalAssets = await Q.getTotalAssetValue(playerId);
  const cost = Math.max(HIT.min_cost, Math.round(totalAssets * costPct));

  // ── Find available hitman ──
  const hitman = await Q.getHitmanInCity(player.city!);
  if (!hitman) {
    return { success: false, message: 'No hitman available in this city right now.' };
  }

  // ── Can afford? ──
  if (!await Q.atomicDeductDirty(playerId, cost)) {
    return { success: false, message: `Hit costs $${cost.toLocaleString()}. Not enough cash.` };
  }

  // ── DEDUCT standing (spending a major favor) ──
  const standingCost = (HIT as any).standing_cost ?? 20;
  try {
    const { execute: dbExec } = await import('../db/mysql.js');
    await dbExec(
      `UPDATE faction_connections SET standing = MAX(0, standing - ?) WHERE id = ?`,
      [standingCost, standing.id]
    );
  } catch { /* best-effort */ }

  // ── CONFLICT CONSEQUENCES — first blood, retaliation, bullying ──
  const conflict = await processConflictConsequences(playerId, targetId, 'order_hit', city);

  // ── Offensive heat — massive ──
  const mult = getConsequenceMultiplier(Number(player.offensive_heat ?? 0));
  const offensiveHeatCost = Math.round(((HIT as any).offensive_heat_cost ?? 20) * conflict.offensiveHeatMultiplier);
  await recordOffensiveAction(playerId, 'order_hit', offensiveHeatCost);

  // ── Order heat — scaled by consequence multiplier ──
  const orderHeat = Math.round(((HIT as any).order_heat ?? 10) * mult * conflict.heatMultiplier);
  await Q.adjustHeat(playerId, orderHeat, city);

  // ── Calculate initial success probability ──
  const [succMin, succMax] = tierConfig.success_range;
  const baseSuccessProb = succMin + Math.random() * (succMax - succMin);

  // ── Create hit record ──
  const hitId = await Q.createHit({
    orderer_id: playerId,
    target_id: targetId,
    hitman_id: hitman.id,
    cost,
    success_prob: baseSuccessProb,
  });

  // ── Set hitman's active contract ──
  await Q.updateAgentState(hitman.id, {
    active_contract: { target_id: targetId, orderer_id: playerId, hit_id: hitId },
    success_rate: baseSuccessProb,
    contract_payment: cost,
    patron_id: playerId,
  });

  // ── Bilateral memories — both sides know ──
  await createBilateralMemories(
    playerId, 'player', targetId, 'player',
    'hit_ordered',
    `Ordered a hit on ${target.street_name ?? target.username ?? 'a rival'}. ${tier} tier. Cost: $${cost.toLocaleString()}. This is the nuclear option.`,
    `Someone put a hit on me. A hitman has been asking around about my movements.`,
    city, 9, // very high importance — life-threatening
  );

  // ── Witnesses — word travels when someone hires a hitman ──
  await rollWitnesses('hit_ordered', playerId, playerId, city);

  // ── Consequences summary ──
  const consequences = [
    `$${cost.toLocaleString()} paid`,
    `-${standingCost} faction standing (favor called in)`,
    `+${orderHeat} heat`,
    `+${offensiveHeatCost} offensive heat`,
    ...conflict.consequences,
  ];
  if (conflict.isBullying) consequences.push('BULLYING: ordering a hit on a weaker player — massive social cost');
  if (mult > 1.0) consequences.push(`consequence multiplier: ${mult.toFixed(1)}x (prior offensive actions)`);

  return {
    success: true,
    message: `Hit ordered on ${target.street_name ?? target.username ?? 'target'}. ${hitman.name} is on it. This can't be undone.`,
    heat_gained: orderHeat,
    consequences,
    hit_id: hitId,
    hitman_name: hitman.name,
    cost,
    initial_success_prob: Math.round(baseSuccessProb * 100),
  };
}

/**
 * PROCESS HIT RESOLUTION — called when the hitman resolves the contract.
 *
 * On SUCCESS: patron gets massive heat, crew/connections get nervous, bilateral memories.
 * On FAILURE: patron exposed (75%), target gets justified retaliation window,
 *   patron loses rep/standing/connection reliability, target gets sympathy.
 */
export async function processHitResolution(
  patronId: string,
  targetId: string,
  hitmanId: string,
  success: boolean,
  city: string,
): Promise<{ consequences: string[] }> {
  const { HIT } = await import('../config/law.js');
  const consequences: string[] = [];

  const patron = await Q.getPlayer(patronId);
  const target = await Q.getPlayer(targetId);
  const mult = getConsequenceMultiplier(Number(patron?.offensive_heat ?? 0));

  if (success) {
    // ── TARGET KILLED ──
    const successHeat = Math.round(HIT.success_heat * mult);
    if (patron) await Q.adjustHeat(patronId, successHeat, city);
    consequences.push(`+${successHeat} heat (you killed someone)`);

    // Connections get nervous — reliability drop
    try {
      const conns = await rawQuery<any>(
        `SELECT id, reliability_score FROM drug_connections WHERE player_id = ? AND status = 'active'`,
        [patronId]
      );
      const reliabilityLoss = (HIT as any).success_connection_reliability_loss ?? 10;
      for (const c of conns) {
        if (Math.random() < 0.50) { // 50% of connections hear about it
          await rawExecute(
            `UPDATE drug_connections SET reliability_score = MAX(10, reliability_score - ?) WHERE id = ?`,
            [reliabilityLoss, c.id]
          );
        }
      }
      consequences.push(`connections reliability -${reliabilityLoss} (word travels)`);
    } catch { /* best-effort */ }

    // Crew gets nervous — loyalty drop
    try {
      const crewLoyaltyLoss = (HIT as any).success_crew_loyalty_loss ?? 5;
      const crew = await Q.getCrew(patronId);
      for (const cm of crew) {
        const newLoyalty = Math.max(0, cm.loyalty - crewLoyaltyLoss);
        await Q.updateCrewMember(cm.id, { loyalty: newLoyalty });
      }
      if (crew.length > 0) consequences.push(`crew loyalty -${crewLoyaltyLoss} ("am I next?")`);
    } catch { /* best-effort */ }

    // Minor standing boost from fear
    if (patron?.city) {
      try {
        const faction = await Q.getFactionStanding(patronId, patron.city);
        if (faction) {
          const { execute: dbExec } = await import('../db/mysql.js');
          await dbExec(
            `UPDATE faction_connections SET standing = MIN(100, standing + ?) WHERE id = ?`,
            [HIT.success_standing_boost, faction.id]
          );
        }
      } catch { /* best-effort */ }
      consequences.push(`+${HIT.success_standing_boost} standing (fear)`);
    }

    // Rep — reduced, killing isn't respected
    try {
      await rawExecute(
        `UPDATE players SET street_reputation = MIN(100, street_reputation + ?) WHERE id = ?`,
        [HIT.success_rep_boost, patronId]
      );
      consequences.push(`+${HIT.success_rep_boost} reputation (feared)`);
    } catch { /* best-effort */ }

    // Bilateral memory — patron remembers the kill
    await createBilateralMemories(
      patronId, 'player', targetId, 'player',
      'hit_successful',
      `Had ${target?.street_name ?? 'a rival'} killed. It's done. No going back from this.`,
      `I was murdered. Someone ordered a hit on me. Everything is gone.`,
      city, 10, // maximum importance
    );

    await rollWitnesses('hit_success', patronId, patronId, city);

  } else {
    // ── HIT FAILED — patron faces severe consequences ──

    // Patron heat — massive (was 0 before, only target got heat)
    const patronHeat = Math.round(((HIT as any).fail_patron_heat ?? 30) * mult);
    if (patron) await Q.adjustHeat(patronId, patronHeat, city);
    consequences.push(`+${patronHeat} heat to patron (failed hit draws attention)`);

    // Target heat — reduced (they're the victim, but cops notice attempted murder)
    const targetHeat = (HIT as any).fail_target_heat ?? 15;
    if (target) await Q.adjustHeat(targetId, targetHeat, city);
    consequences.push(`+${targetHeat} heat to target (cops investigate)`);

    // Standing loss
    const standingLoss = (HIT as any).fail_standing_loss ?? 25;
    if (patron?.city) {
      try {
        const faction = await Q.getFactionStanding(patronId, patron.city);
        if (faction) {
          const { execute: dbExec } = await import('../db/mysql.js');
          await dbExec(
            `UPDATE faction_connections SET standing = MAX(0, standing - ?) WHERE id = ?`,
            [standingLoss, faction.id]
          );
        }
      } catch { /* best-effort */ }
      consequences.push(`-${standingLoss} faction standing (wasted a favor and failed)`);
    }

    // Rep loss — you tried to kill someone and couldn't even do that right
    const repLoss = (HIT as any).fail_patron_rep_loss ?? 15;
    try {
      await rawExecute(
        `UPDATE players SET street_reputation = MAX(0, street_reputation - ?) WHERE id = ?`,
        [repLoss * mult, patronId]
      );
      consequences.push(`-${Math.round(repLoss * mult)} reputation (botched hit)`);
    } catch { /* best-effort */ }

    // Connections lose reliability — they heard you order kills and fail
    try {
      const reliabilityLoss = (HIT as any).fail_connection_reliability_loss ?? 15;
      const conns = await rawQuery<any>(
        `SELECT id FROM drug_connections WHERE player_id = ? AND status = 'active'`,
        [patronId]
      );
      for (const c of conns) {
        if (Math.random() < 0.60) { // 60% of connections hear about failed hit
          await rawExecute(
            `UPDATE drug_connections SET reliability_score = MAX(10, reliability_score - ?) WHERE id = ?`,
            [reliabilityLoss, c.id]
          );
        }
      }
      consequences.push(`connections reliability -${reliabilityLoss} (botched hit is bad for business)`);
    } catch { /* best-effort */ }

    // ── PATRON EXPOSURE — the big one ──
    const exposureChance = (HIT as any).fail_exposure_chance ?? 0.75;
    const patronExposed = Math.random() < (exposureChance * mult);

    if (patronExposed && target) {
      consequences.push('PATRON EXPOSED — target knows who ordered the hit');

      // Create conflict record where TARGET is the justified retaliator
      // This gives them reduced-consequence offensive actions against the patron
      try {
        const retaliationHours = (HIT as any).fail_retaliation_window_hours ?? 168;
        const conflictId = randomUUID();
        await rawExecute(
          `INSERT INTO player_conflicts
           (id, aggressor_id, defender_id, city, first_blood_action, aggressor_ring, defender_ring, ring_diff, status)
           VALUES (?, ?, ?, ?, 'order_hit', ?, ?, 0, 'active')
           ON CONFLICT(aggressor_id, defender_id) DO UPDATE SET last_action_at = datetime('now')`,
          [conflictId, patronId, targetId, city, 'unknown', 'unknown']
        );
        // Update both players' active conflict
        await rawExecute(
          `UPDATE players SET active_conflict_id = ? WHERE id IN (?, ?)`,
          [conflictId, patronId, targetId]
        );
        consequences.push(`target has ${Math.round(retaliationHours / 24)} days of justified retaliation`);
      } catch { /* best-effort */ }

      // Target gets sympathy — the full victim package
      try {
        const { CONFLICT_CONSEQUENCES: CC } = await import('../config/crime-networks.js');
        // Max sympathy — someone tried to KILL them
        await rawExecute(
          `UPDATE players SET
             sympathy_score = MIN(100, COALESCE(sympathy_score, 0) + 50),
             sympathy_expires_at = datetime('now', '+' || ? || ' hours')
           WHERE id = ?`,
          [CC.sympathy_duration_hours * 2, targetId]  // double normal sympathy duration
        );
        consequences.push('target gains 50 sympathy (survived assassination attempt)');

        // Victim org disposition boost — all orgs sympathize heavily
        await applyVictimDispositionBoost(targetId, city, CC.victim.disposition_boost * 2);
        consequences.push(`target org disposition +${CC.victim.disposition_boost * 2} (assassination survivor)`);

        // Victim rep boost — surviving a hit is legendary
        await rawExecute(
          `UPDATE players SET street_reputation = MIN(100, street_reputation + 15) WHERE id = ?`,
          [targetId]
        );
        consequences.push('+15 target reputation (survived a hit — legendary)');

        // Sympathy connection unlock — high chance
        if (Math.random() < 0.50) {
          await unlockSympathyConnection(targetId, city);
          consequences.push('target unlocked a new connection (sympathy)');
        }
      } catch { /* best-effort */ }

      // Bilateral memories — target knows exactly who did it
      await createBilateralMemories(
        patronId, 'player', targetId, 'player',
        'hit_failed_exposed',
        `Hit on ${target.street_name ?? 'a rival'} FAILED. They know it was me. I'm exposed.`,
        `${patron?.street_name ?? 'Someone'} tried to have me killed. The hit failed. I know who did it. This isn't over.`,
        city, 10, // maximum importance
      );

      // SMS — target lets patron know they know
      await sendWarningMessage(targetId, 'player', patronId, 'player',
        `I know what you did. You tried to have me killed. You failed. Now it's my turn.`);

      // Aggressor disposition penalty with all orgs — attempted murder
      try {
        await applyAggressorDispositionPenalty(patronId, city, -20);
        consequences.push('-20 org disposition citywide (attempted murder)');
      } catch { /* best-effort */ }

    } else if (!patronExposed) {
      consequences.push('patron NOT exposed — target doesn\'t know who ordered it (yet)');

      // Target still knows someone tried — they just don't know who
      if (target) {
        await createBilateralMemories(
          patronId, 'player', targetId, 'player',
          'hit_failed_anonymous',
          `Hit on ${target.street_name ?? 'a rival'} failed. They don't know it was me.`,
          `Someone tried to have me killed. The hit failed. I don't know who ordered it. Watching everyone now.`,
          city, 9,
        );
      }
    }

    await rollWitnesses('hit_failed', patronId, patronId, city);
  }

  return { consequences };
}

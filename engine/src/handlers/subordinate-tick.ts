/**
 * Subordinate Tick — Processes crew delegations with compliance checks,
 * mob boss chain commands, cop hierarchy orders, and supplier runner dispatches.
 *
 * Replaces the simple delegation-tick with intelligent subordinate behavior.
 * Called every tick as part of lifecycle.
 */

import * as Q from '../db/queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { randomUUID } from 'crypto';
import { CREW, COMPANION_SOCIAL } from '../config/social.js';
import {
  evaluateOrder, executeOrder, addGrievance,
  type OrderContext, type OrderEvaluation,
} from '../engine/subordinate-chains.js';
import { simLogger } from '../sim/sim-logger.js';
import { CITY_SELL_PRICES, type Drug } from '../config/drugs.js';
import type { City } from '../config/cities.js';

// ════════════════════════════════════════════════════════════
// MAIN TICK
// ════════════════════════════════════════════════════════════

/** Tick-level logging state */
const subLog = {
  crewProcessed: 0,
  crewComplied: 0,
  crewRefused: 0,
  crewNegotiated: 0,
  crewGhosted: 0,
  crewArrested: 0,
  crewSkimmed: 0,
  crewRevenue: 0,
  mobOrders: 0,
  mobRefusals: 0,
  companionActions: 0,
  significantEvents: [] as string[],
};

function resetSubLog() {
  subLog.crewProcessed = 0;
  subLog.crewComplied = 0;
  subLog.crewRefused = 0;
  subLog.crewNegotiated = 0;
  subLog.crewGhosted = 0;
  subLog.crewArrested = 0;
  subLog.crewSkimmed = 0;
  subLog.crewRevenue = 0;
  subLog.mobOrders = 0;
  subLog.mobRefusals = 0;
  subLog.companionActions = 0;
  subLog.significantEvents = [];
}

export async function processSubordinateTick(): Promise<void> {
  resetSubLog();
  await processCrewDelegations();
  await processMobChainCommands();
  await processOrgChainCommands();
  // Summary log
  const parts: string[] = [];
  if (subLog.crewProcessed > 0) {
    parts.push(`${subLog.crewProcessed} crew (${subLog.crewComplied} complied, ${subLog.crewRefused} refused, ${subLog.crewNegotiated} negotiated, ${subLog.crewGhosted} ghosted)`);
  }
  if (subLog.crewArrested > 0) parts.push(`${subLog.crewArrested} crew arrested`);
  if (subLog.crewRevenue > 0) parts.push(`$${subLog.crewRevenue} revenue`);
  if (subLog.crewSkimmed > 0) parts.push(`${subLog.crewSkimmed} skimmed`);
  if (subLog.mobOrders > 0) parts.push(`${subLog.mobOrders} mob orders (${subLog.mobRefusals} refused)`);
  if (subLog.companionActions > 0) parts.push(`${subLog.companionActions} companion actions`);
  const sigPart = subLog.significantEvents.length > 0 ? ` | ${subLog.significantEvents.join(', ')}` : '';
  console.log(`[subordinate] ${parts.length > 0 ? parts.join(', ') : 'no activity'}${sigPart}`);
}

// ════════════════════════════════════════════════════════════
// CREW DELEGATIONS — Enhanced with compliance checks
// ════════════════════════════════════════════════════════════

async function processCrewDelegations(): Promise<void> {
  const allCrew = await Q.getAllActiveCrew();

  for (const cm of allCrew) {
    if (!cm.current_delegation) continue;

    let delegation: any;
    try {
      delegation = JSON.parse(cm.current_delegation);
    } catch { continue; }

    const player = await Q.getPlayer(cm.player_id);
    if (!player || !player.is_alive) {
      await Q.updateCrewMember(cm.id, { current_delegation: null });
      continue;
    }

    // Get the agent behind this crew member
    const agent = cm.agent_id ? await Q.getAgent(cm.agent_id) : null;
    const agentState = agent?.agent_state ? JSON.parse(agent.agent_state) : {};
    const loyalty = cm.loyalty ?? 50;
    const skillLevel = cm.skill_level ?? 30;

    // Build order context
    const order: OrderContext = {
      orderType: delegation.task_type,
      issuerType: 'player',
      issuerId: cm.player_id,
      subordinateId: cm.agent_id ?? cm.id,
      subordinateType: 'crew',
      city: delegation.city ?? player.city ?? undefined,
      riskLevel: (player.heat ?? 0) + ((cm as any).wage_satisfaction < 20 ? 20 : 0), // crew risk perception based on boss's heat + underpaid penalty
    };

    // Evaluate compliance (check periodically, not every tick)
    // Re-evaluate every ~10 ticks using order process count
    const processCount = agentState._complianceProcessCount ?? 0;
    agentState._complianceProcessCount = processCount + 1;
    const shouldReeval = (processCount % 10 === 0) || agentState._lastComplianceCheck == null;

    if (shouldReeval) {
      const evaluation = evaluateOrder(order, loyalty, skillLevel, agentState);

      // Store evaluation result
      agentState._lastComplianceCheck = Date.now();
      agentState._lastCompliance = evaluation.response;
      agentState._workQuality = evaluation.workQuality;
      simLogger.logSubordinateOrder({ taskType: delegation.task_type, crewId: cm.id, playerId: cm.player_id, loyalty, skillLevel }, evaluation.response);

      if (agent) {
        await Q.updateAgent(agent.id, { agent_state: JSON.stringify(agentState) });
      }

      // Track compliance type
      if (evaluation.response === 'comply' || evaluation.response === 'comply_reluctantly') subLog.crewComplied++;
      else if (evaluation.response === 'negotiate') subLog.crewNegotiated++;

      // Handle non-compliance
      if (evaluation.response === 'refuse' || evaluation.response === 'ghost') {
        if (evaluation.response === 'refuse') subLog.crewRefused++;
        else subLog.crewGhosted++;
        // Clear delegation — they stopped working
        await Q.updateCrewMember(cm.id, { current_delegation: null });

        // Send refusal SMS
        if (evaluation.response === 'refuse') {
          try {
            await Q.sendMessage(
              cm.agent_id ?? cm.id, 'agent',
              cm.player_id, 'player',
              getRefusalMessage(delegation.task_type, loyalty)
            );
          } catch { /* best effort */ }
        }

        // Low loyalty crew may generate a grievance
        if (loyalty < 30) {
          await addGrievance(cm.agent_id ?? cm.id, 'crew', 'overworked', 5);
        }
        continue;
      }

      // Handle negotiation — pause delegation, send message
      if (evaluation.response === 'negotiate') {
        try {
          await Q.sendMessage(
            cm.agent_id ?? cm.id, 'agent',
            cm.player_id, 'player',
            getNegotiateMessage(delegation.task_type)
          );
        } catch { /* best effort */ }
        // Don't clear delegation — they'll comply next check if ignored
        continue;
      }
    }

    // Execute the delegation with work quality modifier
    let workQuality = agentState._workQuality ?? 1.0;


    subLog.crewProcessed++;
    await executeCrewTask(cm, delegation, player, workQuality);
  }
}

async function executeCrewTask(
  cm: any, delegation: any, player: any, workQuality: number,
): Promise<void> {
  switch (delegation.task_type) {
    case 'sell': {
      const spots = await Q.getDiscoveredSpots(cm.player_id, delegation.city ?? player.city!);
      if (spots.length === 0) break;

      // Crew must have a loaded quantity to sell from (set by delegate route)
      const remainingQty = delegation.remaining_qty ?? 0;
      const drugType = delegation.drug_type as Drug;
      if (!drugType || remainingQty <= 0) {
        // Load exhausted or legacy delegation with no load — clear it
        // Transfer any accumulated earnings back to boss
        const earned = delegation.earnings ?? 0;
        if (earned > 0) {
          await Q.adjustCash(cm.player_id, earned, 0);
          subLog.crewRevenue += earned;
          try {
            const agent = cm.agent_id ? await Q.getAgent(cm.agent_id) : null;
            const crewName = agent?.name ?? 'Your crew';
            await Q.sendMessage(
              cm.agent_id ?? cm.id, 'agent',
              cm.player_id, 'player',
              `${crewName} sold out. Brought back $${Math.round(earned)}.`
            );
          } catch { /* best effort */ }
        }
        await Q.updateCrewMember(cm.id, { current_delegation: null });
        break;
      }

      // Calculate how much crew sells this tick (2-8 base, scaled by skill)
      const sellQty = Math.min(
        remainingQty,
        Math.max(1, Math.round((2 + Math.random() * 6) * (cm.skill_level / 100) * workQuality)),
      );

      // Get realistic sell price from city price tables
      const city = (delegation.city ?? player.city!) as City;
      const priceRange = CITY_SELL_PRICES[city]?.[drugType] ?? [10, 30];
      const midPrice = (priceRange[0] + priceRange[1]) / 2;
      const crewPrice = midPrice * CREW.sell_price_factor; // crew sells at 85% of street price
      const revenue = Math.round(sellQty * crewPrice * workQuality);

      // Skimming check — disloyal crew skim profits
      let skimmed = 0;
      if ((cm.loyalty ?? 50) < CREW.skim_loyalty_threshold) {
        const skimRate = CREW.skim_rate_range[0] +
          Math.random() * (CREW.skim_rate_range[1] - CREW.skim_rate_range[0]);
        skimmed = Math.round(revenue * skimRate);
      }

      // Update delegation state: reduce remaining, accumulate earnings
      const newRemaining = remainingQty - sellQty;
      const newEarnings = (delegation.earnings ?? 0) + (revenue - skimmed);
      delegation.remaining_qty = newRemaining;
      delegation.earnings = newEarnings;

      // If load is exhausted, transfer all earnings to boss and clear
      if (newRemaining <= 0) {
        await Q.adjustCash(cm.player_id, newEarnings, 0);
        subLog.crewRevenue += newEarnings;
        await Q.updateCrewMember(cm.id, { current_delegation: null });
        try {
          const agent = cm.agent_id ? await Q.getAgent(cm.agent_id) : null;
          const crewName = agent?.name ?? 'Your crew';
          await Q.sendMessage(
            cm.agent_id ?? cm.id, 'agent',
            cm.player_id, 'player',
            `Sold out. Got $${Math.round(newEarnings)} for you.`
          );
        } catch { /* best effort */ }
      } else {
        // Still has product — save updated delegation state
        await Q.updateCrewMember(cm.id, {
          current_delegation: JSON.stringify(delegation),
        });
        if (skimmed > 0) subLog.crewSkimmed++;
      }

      // Heat from crew selling — small per unit moved (skip if boss is jailed)
      const bossJailed = player.status === 'in_jail' || player.status === 'in_prison';
      if (!bossJailed) await Q.adjustHeat(cm.player_id, sellQty * 0.003);

      // Arrest chance — if arrested while carrying, lose remaining load + earnings
      const arrestChance = CREW.sell_arrest_chance * (2 - workQuality);
      if (Math.random() < arrestChance) {
        // Drugs confiscated, earnings gone — crew had it all on them
        await Q.updateCrewMember(cm.id, { status: 'arrested' as any, current_delegation: null });
        if (!bossJailed) await Q.adjustHeat(cm.player_id, 3);
        subLog.crewArrested++;
        subLog.significantEvents.push(`crew arrested carrying ${newRemaining} ${drugType}, $${Math.round(newEarnings)} seized`);

        try {
          await Q.sendMessage(
            cm.agent_id ?? cm.id, 'agent',
            cm.player_id, 'player',
            `Boss I got pinched. They took everything — the product and the cash.`
          );
        } catch { /* best effort */ }
      }
      break;
    }

    case 'lookout': {
      if (player.status !== 'in_jail' && player.status !== 'in_prison')
        await Q.adjustHeat(cm.player_id, -0.3 * workQuality);
      break;
    }

    case 'protect': {
      if (player.status !== 'in_jail' && player.status !== 'in_prison')
        await Q.adjustHeat(cm.player_id, -0.2 * workQuality);
      break;
    }

    case 'deliver': {
      // Delivery is logistics — crew moves product between locations.
      // No revenue generated, just a small heat cost for being on the street.
      if (player.status !== 'in_jail' && player.status !== 'in_prison')
        await Q.adjustHeat(cm.player_id, 0.3);
      break;
    }
  }
}

// ════════════════════════════════════════════════════════════
// MOB BOSS CHAIN COMMANDS — Boss → Lieutenant → Venue Manager
// ════════════════════════════════════════════════════════════

async function processMobChainCommands(): Promise<void> {
  // Process venue managers under org bosses
  // Mob bosses periodically issue orders to venue managers
  try {
    const orgs = await rawQuery<any>(
      `SELECT o.*, a.id as boss_agent_id, a.loyalty_to_player as boss_loyalty, a.agent_state as boss_state
       FROM organizations o
       LEFT JOIN agents a ON a.org_id = o.id AND a.agent_type = 'supplier'
       WHERE o.status = 'active'
       LIMIT 20`
    );

    for (const org of orgs) {
      if (!org.boss_agent_id) continue;
      if (Math.random() > 0.10) continue; // 10% chance per tick per org

      // Find venue managers under this org
      const managers = await rawQuery<any>(
        `SELECT a.* FROM agents a
         JOIN venues v ON v.id = a.venue_id
         WHERE v.org_id = ? AND a.status = 'active'
         LIMIT 3`,
        [org.id]
      );

      for (const manager of managers) {
        const mState = manager.agent_state ? JSON.parse(manager.agent_state) : {};
        const order: OrderContext = {
          orderType: 'sell', // boss wants venue to push product
          issuerType: 'agent',
          issuerId: org.boss_agent_id,
          subordinateId: manager.id,
          subordinateType: 'venue_manager',
          city: manager.city,
        };

        const evaluation = evaluateOrder(order, manager.loyalty_to_player ?? 50, mState.skill_level ?? 40, mState);
        subLog.mobOrders++;

        // Non-compliance in mob structures is dangerous
        if (evaluation.response === 'refuse' || evaluation.response === 'ghost') {
          subLog.mobRefusals++;
          // Boss may retaliate — reduce manager loyalty further
          const newLoyalty = Math.max(-100, (manager.loyalty_to_player ?? 50) - 5);
          await Q.updateAgent(manager.id, { loyalty_to_player: newLoyalty });
        }
      }
    }
  } catch { /* org chain processing is best-effort */ }
}

// ════════════════════════════════════════════════════════════
// ORG CHAIN COMMANDS — Boss → Underboss → Lieutenant → Captain → Soldier
// ════════════════════════════════════════════════════════════

async function processOrgChainCommands(): Promise<void> {
  try {
    const orgs = await rawQuery<any>(
      `SELECT o.* FROM organizations o WHERE o.status = 'active' LIMIT 30`
    );

    for (const org of orgs) {
      // 10% chance per tick per org (same as mob chain)
      if (Math.random() > 0.10) continue;

      // Find boss agent for this org
      const bosses = await rawQuery<any>(
        `SELECT a.* FROM agents a
         WHERE a.org_id = ? AND a.status = 'active'
         AND JSON_EXTRACT(a.agent_state, '$.org_rank') IN ('boss', 'underboss')
         LIMIT 1`,
        [org.id]
      );

      if (bosses.length === 0) continue;
      const boss = bosses[0];

      // Boss evaluates org state and issues 0-2 orders
      // Pick order type based on current needs
      const orderTypes = ['approach_prospect', 'expand_territory', 'collect_tribute', 'share_intel_down'];
      const orderType = orderTypes[Math.floor(Math.random() * orderTypes.length)];

      // Find subordinate (lieutenant or captain)
      const subordinates = await rawQuery<any>(
        `SELECT a.* FROM agents a
         WHERE a.org_id = ? AND a.status = 'active'
         AND JSON_EXTRACT(a.agent_state, '$.org_rank') IN ('lieutenant', 'captain')
         AND a.city = ?
         LIMIT 2`,
        [org.id, org.city]
      );

      for (const sub of subordinates) {
        const subState = sub.agent_state ? JSON.parse(sub.agent_state) : {};

        const order: OrderContext = {
          orderType,
          issuerType: 'agent',
          issuerId: boss.id,
          subordinateId: sub.id,
          subordinateType: 'org_member',
          city: org.city,
        };

        const evaluation = evaluateOrder(order, sub.loyalty_to_player ?? 60, subState.skill_level ?? 50, subState);

        // Record the order
        try {
          await rawQuery(
            `INSERT INTO subordinate_orders (id, issuer_type, issuer_id, subordinate_id, subordinate_type, order_type, response, work_quality, reason, city, created_at)
             VALUES (?, 'agent', ?, ?, 'org_member', ?, ?, ?, ?, ?, datetime('now'))`,
            [randomUUID(), boss.id, sub.id, orderType, evaluation.response, evaluation.workQuality, evaluation.reason, org.city]
          );
        } catch { /* best effort */ }

        subLog.mobOrders++; // reuse mob counter for org orders
        if (evaluation.response === 'refuse' || evaluation.response === 'ghost') {
          subLog.mobRefusals++;
          // Org doesn't tolerate refusals — loyalty penalty
          const newLoyalty = Math.max(-100, (sub.loyalty_to_player ?? 60) - 5);
          await Q.updateAgent(sub.id, { loyalty_to_player: newLoyalty });
        }
      }
    }
  } catch { /* org chain processing is best-effort */ }
}

// ════════════════════════════════════════════════════════════
// SMS TEMPLATES
// ════════════════════════════════════════════════════════════

function getRefusalMessage(taskType: string, loyalty: number): string {
  if (loyalty < 10) {
    const msgs = [
      "I'm done. Find someone else.",
      "Nah. We're through.",
      "Don't hit me up for this anymore.",
    ];
    return msgs[Math.floor(Math.random() * msgs.length)];
  }

  const msgs: Record<string, string[]> = {
    sell: [
      "I can't move anything right now. Too hot.",
      "Spot's burned. I'm not going back there.",
    ],
    intimidate: [
      "That's not what I signed up for.",
      "You want someone dead, hire a hitman.",
    ],
    deliver: [
      "Roads are watched. Not worth the risk.",
      "I need a break. I've been running nonstop.",
    ],
  };

  const pool = msgs[taskType] ?? ["I can't do that right now."];
  return pool[Math.floor(Math.random() * pool.length)];
}

function getNegotiateMessage(taskType: string): string {
  const msgs: Record<string, string[]> = {
    sell: [
      "I'll do it, but I want a bigger cut this time.",
      "How about you throw in some extra for the risk?",
    ],
    intimidate: [
      "I need backup if I'm doing this.",
      "Double pay or I'm sitting this one out.",
    ],
    lookout: [
      "I've been on lookout all week. Give me something better.",
    ],
  };

  const pool = msgs[taskType] ?? ["Let's talk about the terms."];
  return pool[Math.floor(Math.random() * pool.length)];
}

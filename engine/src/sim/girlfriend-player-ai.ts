/**
 * Girlfriend Player Decision Engine — ONE-SHOT task execution.
 *
 * Unlike the companion (autonomous lieutenant who runs things when you're offline),
 * the girlfriend is YOUR GIRL. You text her, she does ONE thing, reports back, idles.
 *
 * Design:
 *   - Player texts girlfriend via SMS → parsed into a GirlfriendTask
 *   - On next tick, she executes that ONE task through the real action pipeline
 *   - After execution, she reports back via SMS, clears the task, goes idle
 *   - She can do ANYTHING the player can do — but only when asked
 *   - Risks and benefits are archetype-specific (cop's daughter buying = risky)
 *   - She does NOT make autonomous buy/sell/travel decisions
 *   - Self-preservation only: bail herself, lay low on heat, bail boss if in jail
 *
 * Revenue: All money goes to the boss (no cut — she does it for love).
 */

import * as Q from '../db/queries.js';
import { CITIES } from '../config/cities.js';
import { DRUGS } from '../config/drugs.js';
import type { Drug } from '../config/game.js';
import type { Player, PlayerInventory, DrugConnection, Spot } from '../db/models.js';
import type { PlayerAction } from './player-ai.js';
import {
  GIRLFRIEND_AUTHORITY_LOYALTY,
  GIRLFRIEND_CONFIG,
} from '../config/girlfriend.js';
import type { GirlfriendArchetype, GirlfriendAuthority } from '../config/girlfriend.js';
import type { Directive } from './companion-directives.js';

// ════════════════════════════════════════════════════════════
// GIRLFRIEND TASK — one-shot, stored in ai_state.pendingTask
// ════════════════════════════════════════════════════════════

export interface GirlfriendTask {
  id: string;
  type: Directive['type'];
  content: string;           // original SMS text
  destination?: string;
  quantity?: number;
  drug?: string;
  createdAt: number;
  status: 'pending' | 'executing' | 'completed' | 'failed';
}

// ════════════════════════════════════════════════════════════
// BOSS CONTEXT
// ════════════════════════════════════════════════════════════

export interface GirlfriendBossContext {
  boss: Player;
  bossInventory: PlayerInventory[];
  bossCity: string | null;
  bossHeat: number;
  bossCash: number;
  bossConnectionCount: number;
}

export async function buildGirlfriendBossContext(bossPlayerId: string): Promise<GirlfriendBossContext | null> {
  const boss = await Q.getPlayer(bossPlayerId);
  if (!boss || !boss.is_alive) return null;

  const bossInventory = await Q.getInventory(bossPlayerId);
  let connectionCount = 0;
  try {
    const conns = await Q.getConnections(bossPlayerId);
    connectionCount = conns.filter((c: any) => c.status === 'active').length;
  } catch {}

  return {
    boss,
    bossInventory,
    bossCity: boss.city,
    bossHeat: boss.heat,
    bossCash: boss.cash_dirty + boss.cash_clean,
    bossConnectionCount: connectionCount,
  };
}

// ════════════════════════════════════════════════════════════
// TASK STORAGE — store/clear one-shot tasks in ai_state
// ════════════════════════════════════════════════════════════

/** Store a one-shot task from a parsed SMS directive */
export async function storeGirlfriendTask(
  girlfriendPlayerId: string,
  directive: Directive,
): Promise<void> {
  const aiState = await Q.getPlayerAiState(girlfriendPlayerId);
  if (!aiState) return;

  const task: GirlfriendTask = {
    id: directive.id,
    type: directive.type,
    content: directive.content,
    destination: directive.destination,
    quantity: directive.quantity,
    drug: directive.drug,
    createdAt: directive.createdAt,
    status: 'pending',
  };

  // One task at a time — new task replaces old
  aiState.pendingTask = task;
  await Q.setPlayerAiState(girlfriendPlayerId, aiState);
}

/** Clear the pending task after execution */
async function clearTask(girlfriendPlayerId: string, aiState: any): Promise<void> {
  aiState.pendingTask = null;
  await Q.setPlayerAiState(girlfriendPlayerId, aiState);
}

// ════════════════════════════════════════════════════════════
// RISK SYSTEM — archetype-specific danger when doing tasks
// ════════════════════════════════════════════════════════════

interface TaskRisk {
  riskPct: number;          // 0-1, chance something goes wrong
  riskType: string;         // what kind of problem
  riskMessage: string;      // SMS she sends if risk triggers
}

function getTaskRisk(archetype: GirlfriendArchetype, taskType: string): TaskRisk | null {
  // Cop/chief/lawyer daughters are at risk when doing street-level crime
  if (['cops_daughter', 'chiefs_daughter', 'lawyer_daughter'].includes(archetype)) {
    if (['buy', 'sell', 'courier_drugs'].includes(taskType)) {
      return {
        riskPct: archetype === 'chiefs_daughter' ? 0.15 : 0.10,
        riskType: 'father_suspicion',
        riskMessage: archetype === 'chiefs_daughter'
          ? "Baby, daddy's aide saw me in that neighborhood. I made an excuse but he looked suspicious."
          : archetype === 'cops_daughter'
            ? "I think one of dad's cop friends saw me. I'm scared. Be careful."
            : "Someone from dad's firm saw me near the spot. I played it cool.",
      };
    }
  }

  // Cartel/narco/kingpin daughters risk cartel attention
  if (['cartel_daughter', 'narco_princess', 'kingpin_daughter'].includes(archetype)) {
    if (['sell', 'explore'].includes(taskType)) {
      return {
        riskPct: 0.08,
        riskType: 'cartel_attention',
        riskMessage: archetype === 'cartel_daughter'
          ? "Papi's men are asking where I've been. I told them shopping. Don't text me for a while."
          : archetype === 'narco_princess'
            ? "One of the corridor boys recognized me at that spot. They'll tell my father."
            : "Daddy's people are watching. Lay low for a bit.",
      };
    }
    // But smuggling/travel is SAFER for them — it's their world
    if (['courier_drugs', 'travel'].includes(taskType)) {
      return null; // no risk — this is their element
    }
  }

  // Vet/chemist/doctor daughters risk exposure during non-supply tasks
  if (['vet_daughter', 'chemist_daughter', 'doctor_daughter'].includes(archetype)) {
    if (['sell'].includes(taskType)) {
      return {
        riskPct: 0.12,
        riskType: 'exposure',
        riskMessage: "I'm not built for the street like that. Someone hassled me. I'm OK but... be careful what you ask me to do.",
      };
    }
    // Buy/produce is their element — no risk
  }

  // Street archetypes have lower risk for everything
  if (['stripper', 'survivor', 'scene_girl', 'party_girl', 'bartender'].includes(archetype)) {
    return null; // street-smart, this is their world
  }

  // Default modest risk for unfamiliar archetypes doing dangerous tasks
  if (['buy', 'sell', 'courier_drugs'].includes(taskType)) {
    return {
      riskPct: 0.05,
      riskType: 'general_danger',
      riskMessage: "That was sketchy. I did it but... just be careful sending me out like that.",
    };
  }

  return null;
}

// ════════════════════════════════════════════════════════════
// ARCHETYPE BENEFITS — perks when doing specific tasks
// ════════════════════════════════════════════════════════════

interface TaskBenefit {
  bonusPct: number;       // multiplier bonus (e.g., 0.15 = +15% revenue)
  benefitType: string;
  benefitMessage: string;
}

function getTaskBenefit(archetype: GirlfriendArchetype, taskType: string): TaskBenefit | null {
  // Cop/chief/lawyer daughters get intel benefits
  if (['cops_daughter', 'chiefs_daughter', 'lawyer_daughter'].includes(archetype) && taskType === 'explore') {
    return {
      bonusPct: 0.30,
      benefitType: 'intel_bonus',
      benefitMessage: "I got extra info from dad's files while I was out. Check your intel.",
    };
  }

  // Cartel/narco daughters get better buy prices
  if (['cartel_daughter', 'narco_princess', 'kingpin_daughter'].includes(archetype) && taskType === 'buy') {
    return {
      bonusPct: 0.15,
      benefitType: 'price_discount',
      benefitMessage: "Used papi's name. Got us a better price. 😘",
    };
  }

  // Chemist/doctor daughters get production benefits
  if (['chemist_daughter', 'doctor_daughter'].includes(archetype) && taskType === 'produce') {
    return {
      bonusPct: 0.20,
      benefitType: 'purity_boost',
      benefitMessage: "I tweaked the formula. Purity is way up.",
    };
  }

  // Social archetypes are better sellers
  if (['stripper', 'party_girl', 'socialite', 'club_promoter', 'scene_girl'].includes(archetype) && taskType === 'sell') {
    return {
      bonusPct: 0.10,
      benefitType: 'social_sell_bonus',
      benefitMessage: "Everybody wanted to buy from me. Made a little extra. 💋",
    };
  }

  // Bartender/waitress know the venues — better exploring
  if (['bartender', 'waitress'].includes(archetype) && taskType === 'explore') {
    return {
      bonusPct: 0.20,
      benefitType: 'venue_knowledge',
      benefitMessage: "I know every back room in this city. Found some good spots for you.",
    };
  }

  return null;
}

// ════════════════════════════════════════════════════════════
// MAIN DECISION FUNCTION — task-driven, not autonomous
// ════════════════════════════════════════════════════════════

/**
 * Girlfriend decision engine. Checks for a pending task from the boss,
 * executes it as a one-shot, then goes idle. Self-preservation only.
 */
export async function makeGirlfriendDecision(
  player: Player,
  inventory: PlayerInventory[],
  connections: DrugConnection[],
  spots: Spot[],
  bossCtx: GirlfriendBossContext | null,
): Promise<PlayerAction> {
  const aiState = await Q.getPlayerAiState(player.id);
  const bossId = aiState?.bossPlayerId ?? player.boss_player_id;
  const loyalty = aiState?.girlfriendLoyalty ?? 50;
  const archetype: GirlfriendArchetype = aiState?.girlfriendArchetype ?? 'scene_girl';
  const pendingTask: GirlfriendTask | null = aiState?.pendingTask ?? null;

  const localConnections = connections.filter(c => c.city === player.city);
  const sellableInv = inventory.filter(i => i.quantity > 0);
  const totalCash = player.cash_dirty + player.cash_clean;

  // ── 1. Self-preservation: in jail → bail self ──
  if (player.status === 'in_jail') {
    if (totalCash >= 5000) {
      return { type: 'bail', details: { amount: 5000, reason: 'girlfriend_auto_bail' } };
    }
    // Can't do tasks from jail
    if (pendingTask && bossId) {
      await clearTask(player.id, aiState);
      try {
        await Q.sendMessage(player.id, 'player', bossId, 'player',
          "Baby I'm locked up. I can't do that right now. Get me out. 😢");
      } catch {}
    }
    return { type: 'idle', details: { reason: 'in_jail_no_bail' } };
  }

  // ── 2. Self-preservation: boss in jail → try to bail him ──
  if (bossCtx && bossCtx.boss.status === 'in_jail' && !pendingTask) {
    const caseInfo = await Q.getActiveCase(bossCtx.boss.id);
    if (caseInfo && !caseInfo.bail_posted && (caseInfo as any).bail_type !== 'denied') {
      const bailAmount = caseInfo.bail_amount ?? 5000;
      if (totalCash >= bailAmount) {
        return { type: 'bail_boss', details: { boss_id: bossCtx.boss.id, amount: bailAmount, case_id: caseInfo.id } };
      }
    }
  }

  // ── 3. Self-preservation: very high heat → lay low (ignore task) ──
  if (player.heat > 70) {
    if (pendingTask && bossId) {
      await clearTask(player.id, aiState);
      try {
        await Q.sendMessage(player.id, 'player', bossId, 'player',
          "I can't go out right now baby, too hot. The cops are everywhere. I'll do it when things cool down.");
      } catch {}
    }
    return { type: 'idle', details: { reason: 'laying_low_heat' } };
  }

  // ── 4. Execute pending task from boss ──
  if (pendingTask && pendingTask.status === 'pending') {
    const action = await convertTaskToAction(
      pendingTask, player, inventory, connections, spots, localConnections,
      sellableInv, totalCash, archetype, bossId, aiState,
    );

    if (action) {
      // Mark task as executing (will be cleared in post-action hook)
      aiState.pendingTask = { ...pendingTask, status: 'executing' };
      await Q.setPlayerAiState(player.id, aiState);
      return action;
    }

    // Task couldn't be converted — tell boss why
    await clearTask(player.id, aiState);
    if (bossId) {
      try {
        await Q.sendMessage(player.id, 'player', bossId, 'player',
          getCannotDoMessage(pendingTask.type, archetype));
      } catch {}
    }
  }

  // ── 5. Transfer excess cash to boss (passive, not a task) ──
  // Only transfer if no pending task (she may need cash for the task)
  // Keep $2000 reserve for bail/emergencies, transfer once per ~10 ticks
  if (bossCtx && !pendingTask && totalCash > 2000 && Math.random() < 0.10) {
    const reserve = 2000;
    const transferAmount = Math.floor((totalCash - reserve) * 0.8);
    if (transferAmount > 200) {
      try {
        await Q.transferCash(player.id, bossCtx.boss.id, transferAmount, 'dirty');
        await Q.sendMessage(player.id, 'player', bossCtx.boss.id, 'player',
          `Here baby, I made $${transferAmount.toLocaleString()} for you. 💋`);
      } catch {}
    }
  }

  // ── 6. Archetype-specific passive intel (no task needed) ──
  if (bossCtx && Math.random() < 0.08) {
    if (['chemist_daughter', 'vet_daughter', 'doctor_daughter'].includes(archetype)) {
      try {
        await Q.sendMessage(player.id, 'player', bossCtx.boss.id, 'player',
          getProductionIntelMessage(archetype));
      } catch {}
    }
    if (['cops_daughter', 'chiefs_daughter', 'lawyer_daughter'].includes(archetype)) {
      try {
        await Q.sendMessage(player.id, 'player', bossCtx.boss.id, 'player',
          getLawIntelMessage(archetype, bossCtx.bossHeat));
      } catch {}
    }
  }

  // ── 7. Default: idle, waiting for boss to text ──
  const consecutiveIdle = aiState?.consecutiveIdleTicks ?? 0;
  const updatedAiState = aiState ?? {};
  updatedAiState.consecutiveIdleTicks = (consecutiveIdle ?? 0) + 1;

  // After many idle ticks, send a "miss you" text (girlfriend flavor)
  if (consecutiveIdle > 0 && consecutiveIdle % 20 === 0 && bossCtx) {
    try {
      await Q.sendMessage(player.id, 'player', bossCtx.boss.id, 'player',
        getIdleMessage(archetype, consecutiveIdle));
    } catch {}
  }

  await Q.setPlayerAiState(player.id, updatedAiState);
  return { type: 'idle', details: { reason: 'girlfriend_waiting' } };
}

// ════════════════════════════════════════════════════════════
// TASK → ACTION CONVERSION
// ════════════════════════════════════════════════════════════

async function convertTaskToAction(
  task: GirlfriendTask,
  player: Player,
  inventory: PlayerInventory[],
  connections: DrugConnection[],
  spots: Spot[],
  localConnections: DrugConnection[],
  sellableInv: PlayerInventory[],
  totalCash: number,
  archetype: GirlfriendArchetype,
  bossId: string | undefined,
  aiState: any,
): Promise<PlayerAction | null> {
  switch (task.type) {
    case 'travel': {
      if (!task.destination) return null;
      if (task.destination === player.city) return null;
      const method = player.heat > 40 ? 'drive' : (Math.random() < 0.5 ? 'fly' : 'drive');
      return { type: 'travel', details: { destination: task.destination, method, reason: 'boss_ordered' } };
    }

    case 'buy': {
      if (localConnections.length === 0) return null;
      // Find matching connection by drug type if specified
      let conn = localConnections[0];
      if (task.drug) {
        const match = localConnections.find(c => c.drug_type === task.drug);
        if (match) conn = match;
      }
      const drugConfig = DRUGS[conn.drug_type as Drug];
      const estimatedPrice = drugConfig?.buy_price?.[conn.tier] ?? drugConfig?.buy_price?.[1] ?? 15;
      const minOrder = drugConfig?.min_order?.[conn.tier] ?? drugConfig?.min_order?.[1] ?? 10;
      const qty = task.quantity
        ? Math.max(minOrder, task.quantity)
        : Math.max(minOrder, Math.min(Math.floor(totalCash * 0.6 / estimatedPrice), 150));
      if (totalCash < qty * estimatedPrice) return null;
      return { type: 'buy', details: { connection_id: conn.id, quantity: qty, drug_type: conn.drug_type } };
    }

    case 'sell': {
      if (sellableInv.length === 0 || spots.length === 0) return null;
      const item = sellableInv[0];
      const spot = spots[Math.floor(Math.random() * spots.length)];
      const qty = task.quantity ? Math.min(item.quantity, task.quantity) : item.quantity;
      return { type: 'sell', details: { drug_type: item.drug_type, quantity: qty, spot_id: spot.id } };
    }

    case 'explore': {
      return { type: 'explore', details: { city: player.city, reason: 'boss_ordered' } };
    }

    case 'courier_drugs': {
      if (!task.destination) return null;
      if (sellableInv.length === 0) return null;
      const item = sellableInv[0];
      const qty = task.quantity ? Math.min(item.quantity, task.quantity) : item.quantity;
      return { type: 'ship_drugs', details: { drug_type: item.drug_type, quantity: qty, destination: task.destination, method: 'fedex' } };
    }

    case 'courier_cash': {
      if (!task.destination || totalCash < 500) return null;
      return { type: 'travel', details: { destination: task.destination, method: 'drive', reason: 'courier_cash', _carryingCash: true } };
    }

    case 'deliver': {
      // Bring product to boss's city
      const bossPlayer = bossId ? await Q.getPlayer(bossId) : null;
      const dest = task.destination ?? bossPlayer?.city;
      if (!dest || dest === player.city) return null;
      return { type: 'travel', details: { destination: dest, method: 'drive', reason: 'delivering_to_boss' } };
    }

    case 'hire': {
      return { type: 'hire_crew', details: { reason: 'boss_ordered' } };
    }

    case 'idle': {
      return { type: 'idle', details: { reason: 'boss_ordered_laylow' } };
    }

    case 'brief': {
      // Generate a status report SMS to boss
      if (bossId) {
        const invSummary = sellableInv.map(i => `${i.quantity} ${i.drug_type}`).join(', ') || 'nothing';
        const report = `Status: ${player.city}, $${totalCash.toLocaleString()}, holding ${invSummary}. Heat ${player.heat}. ${spots.length} spots known.`;
        try {
          await Q.sendMessage(player.id, 'player', bossId, 'player', report);
        } catch {}
      }
      await clearTask(player.id, aiState);
      return { type: 'idle', details: { reason: 'briefed_boss' } };
    }

    case 'general': {
      // General/chat message — not an actionable task, just clear it
      await clearTask(player.id, aiState);
      return null;
    }

    default:
      return null;
  }
}

// ════════════════════════════════════════════════════════════
// POST-ACTION HOOK — report results, clear task, risk check
// ════════════════════════════════════════════════════════════

export async function handleGirlfriendPostAction(
  girlfriendPlayerId: string,
  action: PlayerAction,
  result: any,
): Promise<void> {
  const aiState = await Q.getPlayerAiState(girlfriendPlayerId);
  const bossId = aiState?.bossPlayerId;
  if (!bossId) return;

  const archetype: GirlfriendArchetype = aiState?.girlfriendArchetype ?? 'scene_girl';
  const task: GirlfriendTask | null = aiState?.pendingTask ?? null;

  // Reset idle counter on non-idle actions
  if (action.type !== 'idle' && aiState) {
    aiState.consecutiveIdleTicks = 0;
  }

  // Clear the pending task (one-shot complete)
  if (task && task.status === 'executing') {
    aiState.pendingTask = null;
  }
  await Q.setPlayerAiState(girlfriendPlayerId, aiState);

  // Report results to boss via SMS
  if (result?.success) {
    try {
      const msg = getSuccessReport(action, result, archetype);
      if (msg) await Q.sendMessage(girlfriendPlayerId, 'player', bossId, 'player', msg);
    } catch {}

    // Benefit check — archetype perks
    const benefit = getTaskBenefit(archetype, action.type);
    if (benefit) {
      try {
        await Q.sendMessage(girlfriendPlayerId, 'player', bossId, 'player', benefit.benefitMessage);
      } catch {}
    }

    // Risk check — archetype-specific danger
    const risk = getTaskRisk(archetype, action.type);
    if (risk && Math.random() < risk.riskPct) {
      try {
        await Q.sendMessage(girlfriendPlayerId, 'player', bossId, 'player', risk.riskMessage);
        // Risk events could escalate (future: wire into girlfriend-danger-tick)
      } catch {}
    }
  } else if (action.type !== 'idle') {
    // Failed action — report failure
    try {
      const failMsg = getFailureReport(action, archetype);
      await Q.sendMessage(girlfriendPlayerId, 'player', bossId, 'player', failMsg);
    } catch {}
  }
}

// ════════════════════════════════════════════════════════════
// SMS REPORTS — girlfriend-flavored
// ════════════════════════════════════════════════════════════

function getSuccessReport(action: PlayerAction, result: any, archetype: GirlfriendArchetype): string | null {
  switch (action.type) {
    case 'sell':
      return `Sold ${action.details?.quantity ?? '?'} ${action.details?.drug_type ?? 'product'} — made $${result.revenue?.toLocaleString() ?? '?'} for us. 💋`;
    case 'buy':
      return `Picked up ${action.details?.quantity ?? '?'} ${action.details?.drug_type ?? 'product'}. I got this baby.`;
    case 'travel':
      return `On my way to ${action.details?.destination ?? 'another city'}. Miss you already.`;
    case 'explore':
      return `Found ${result.spotsFound ?? 'some'} new spots in ${action.details?.city ?? 'the city'}. Scouted it all out for you.`;
    case 'hire_crew':
      return `Found someone for you. They look solid.`;
    case 'ship_drugs':
      return `Shipped ${action.details?.quantity ?? '?'} ${action.details?.drug_type ?? 'product'} to ${action.details?.destination ?? '?'}. It's on the way.`;
    case 'bail_boss':
      return `I posted your bail baby. Come home. 😘`;
    default:
      return `Done. Handled it for you.`;
  }
}

function getFailureReport(action: PlayerAction, archetype: GirlfriendArchetype): string {
  const msgs: Partial<Record<string, string[]>> = {
    buy: [
      "Couldn't get the product baby. Connection wasn't around.",
      "The deal fell through. I'm sorry. I tried.",
    ],
    sell: [
      "Nobody was buying today. I'll try again if you want.",
      "Spot was too hot. Couldn't sell. I got scared.",
    ],
    travel: [
      "I couldn't make it. Something came up on the road.",
      "Travel got blocked. Too much heat out there.",
    ],
    explore: [
      "Didn't find anything new. This city is tapped out.",
      "I looked everywhere. Nothing worth reporting.",
    ],
    hire_crew: [
      "Couldn't find anyone good. Slim pickings out there.",
    ],
  };
  const lines = msgs[action.type] ?? ["I couldn't do it. I'm sorry baby. 😢"];
  return lines[Math.floor(Math.random() * lines.length)];
}

function getCannotDoMessage(taskType: string, archetype: GirlfriendArchetype): string {
  const msgs: Partial<Record<string, string>> = {
    buy: "I don't have the connections or cash to buy right now. Can you set me up?",
    sell: "I don't have anything to sell baby. Give me something first.",
    travel: "I can't go there right now. Where did you want me to go?",
    courier_drugs: "I don't have product to courier. And I need a destination.",
    courier_cash: "I don't have enough cash to courier anywhere.",
    hire: "I can try but I don't think I have the pull for that yet.",
  };
  return msgs[taskType] ?? "I can't do that right now baby. Tell me what you need and I'll figure it out.";
}

function getIdleMessage(archetype: GirlfriendArchetype, idleTicks: number): string {
  if (idleTicks >= 60) {
    const lonely: Partial<Record<GirlfriendArchetype, string>> = {
      cops_daughter: "Are you avoiding me? Dad keeps asking if I'm seeing someone...",
      chiefs_daughter: "I haven't heard from you in days. Everything OK?",
      cartel_daughter: "Mi amor, where are you? Papi is starting to ask questions.",
      narco_princess: "You disappeared on me. The corridor boys are talking.",
      kingpin_daughter: "Daddy asks about you. I don't know what to tell him anymore.",
      stripper: "I'm at the club thinking about you. Text me back.",
      survivor: "You ghosting me? After everything?",
    };
    return lonely[archetype] ?? "Where have you been? I miss you... 😢";
  }

  const missYou: Partial<Record<GirlfriendArchetype, string>> = {
    cops_daughter: "Miss you. Be safe out there. Dad's working late tonight.",
    chiefs_daughter: "Thinking about you. I have some news from the office when you're free.",
    cartel_daughter: "Te extraño. When am I going to see you?",
    narco_princess: "Missing you from across the border. Come see me soon.",
    kingpin_daughter: "Daddy's having a dinner party. Wish you were here.",
    chemist_daughter: "I learned something new in the lab today. Want to hear about it?",
    vet_daughter: "Dad's clinic was slow today. I grabbed something for you. 😉",
    doctor_daughter: "Long day at the hospital with dad. Got us some supplies though.",
    lawyer_daughter: "Reviewed some case files today. Got intel for you when you're free.",
    stripper: "Slow night at the club. Thinking about you. 💋",
    scene_girl: "This party is boring without you.",
    party_girl: "Come out tonight! I know a spot.",
    survivor: "You good? Haven't heard from you.",
    bartender: "Bar is dead tonight. Come see me.",
    waitress: "Saved you a piece of pie from work. 😘",
  };
  return missYou[archetype] ?? "Miss you baby. Text me when you're free. 💋";
}

// ════════════════════════════════════════════════════════════
// PASSIVE INTEL — archetype-specific, no task required
// ════════════════════════════════════════════════════════════

function getProductionIntelMessage(archetype: string): string {
  const msgs: Record<string, string[]> = {
    chemist_daughter: [
      'Dad mentioned a new synthesis route. Could improve purity by 10%. Want me to explain?',
      'Precursor prices dropped at the university supply store. Good time to stock up.',
    ],
    vet_daughter: [
      'Dad got a new ketamine shipment in. More than usual. Want me to grab some?',
      'The clinic is overstocked on tranquilizers. Nobody will notice if some walk out.',
    ],
    doctor_daughter: [
      'Dad signed off on a batch of scripts today. I can get you benzos at cost.',
      'A pharma rep left samples at the hospital. Steroids, pharmaceutical grade.',
    ],
  };
  const lines = msgs[archetype] ?? ['I heard something useful about the supply chain.'];
  return lines[Math.floor(Math.random() * lines.length)];
}

function getLawIntelMessage(archetype: string, bossHeat: number): string {
  const urgent = bossHeat > 50;
  const msgs: Record<string, string[]> = {
    cops_daughter: urgent ? [
      'Baby, dad is working late tonight. Your name is on the whiteboard. LAY LOW.',
      'I saw a file on dad\'s desk. They have surveillance photos. Please be careful.',
    ] : [
      'Dad\'s department is focused on the east side this week. You\'re clear.',
      'Overheard dad on the phone — they\'re short-staffed. Less patrols this weekend.',
    ],
    chiefs_daughter: urgent ? [
      'Federal task force is meeting tomorrow about your district. This is serious.',
      'Daddy\'s office is coordinating a sweep. I\'ll try to get you the target list.',
    ] : [
      'The chief\'s budget got cut. Fewer undercover ops this quarter.',
      'Cross-agency memo says they\'re focused on the ports, not street-level. You\'re good.',
    ],
    lawyer_daughter: urgent ? [
      'Dad says the DA has enough for a warrant. You need to move NOW.',
      'Father\'s firm got word — a grand jury is being convened. Your area.',
    ] : [
      'The DA\'s office is backed up. Cases are getting dismissed left and right.',
      'Dad says Judge Martinez is hearing drug cases this month. He\'s lenient.',
    ],
  };
  const lines = msgs[archetype] ?? ['Stay safe out there.'];
  return lines[Math.floor(Math.random() * lines.length)];
}

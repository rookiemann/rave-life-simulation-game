/**
 * Girlfriend Upgrade System — evolves girlfriend agents through authority tiers.
 *
 * Unlike companions (which are spawned as player rows), girlfriends remain agents
 * but gain increasing autonomy through the authority system:
 *
 *   observe (0 loyalty)  → passive intel, warnings, messages
 *   assist  (40 loyalty) → can sell, explore, scout, approach
 *   act     (65 loyalty) → full autonomy: buy, travel, hire, ship
 *
 * The upgrade system handles:
 *   - Authority level transitions (with events + messages)
 *   - Loyalty milestones (unlock new capabilities)
 *   - Archetype-specific unlock bonuses
 *   - Leaderboard status value updates
 *   - Girlfriend "personality evolution" as loyalty deepens
 */

import * as Q from '../db/queries.js';
import { execute, query as rawQuery } from '../db/sqlite.js';
import { randomUUID } from 'crypto';
import {
  GIRLFRIEND_CONFIG,
  GIRLFRIEND_AUTHORITY_LOYALTY,
  GIRLFRIEND_RELATIONSHIP,
  getGirlfriendStatusValue,
  getArchetypeBenefits,
} from '../config/girlfriend.js';
import type {
  GirlfriendArchetype,
  GirlfriendAuthority,
  GirlfriendAttributes,
  GirlfriendBenefits,
} from '../config/girlfriend.js';
import { resolveAuthority } from '../sim/girlfriend-ai.js';
import { promoteGirlfriendToPlayer } from './girlfriend-player-spawner.js';

// ════════════════════════════════════════════════════════════
// LOYALTY MILESTONES
// ════════════════════════════════════════════════════════════

export interface LoyaltyMilestone {
  threshold: number;
  label: string;
  description: string;
  unlocks: string[];
}

export const LOYALTY_MILESTONES: LoyaltyMilestone[] = [
  {
    threshold: 20,
    label: 'Trust',
    description: 'She trusts you enough to share what she hears.',
    unlocks: ['spot_discovery_bonus', 'basic_intel'],
  },
  {
    threshold: 40,
    label: 'Ride or Die',
    description: 'She\'ll put in work for you. Selling, scouting, approaching.',
    unlocks: ['sell_at_spots', 'explore_city', 'approach_connections'],
  },
  {
    threshold: 55,
    label: 'Inner Circle',
    description: 'She introduces you to her connections. Full networking access.',
    unlocks: ['connection_introductions', 'social_rep_bonus'],
  },
  {
    threshold: 65,
    label: 'Partner',
    description: 'Full autonomy. She acts on your behalf — buying, traveling, hiring.',
    unlocks: ['buy_drugs', 'travel', 'hire_crew', 'ship_drugs'],
  },
  {
    threshold: 80,
    label: 'Bonnie & Clyde',
    description: 'Peak loyalty. Maximum benefits, strategic advisor, independent operations.',
    unlocks: ['max_benefits', 'strategic_advisor', 'independent_ops'],
  },
];

// ════════════════════════════════════════════════════════════
// UPGRADE CHECK — called on loyalty changes
// ════════════════════════════════════════════════════════════

export interface UpgradeResult {
  upgraded: boolean;
  previousAuthority: GirlfriendAuthority;
  newAuthority: GirlfriendAuthority;
  milestonesReached: LoyaltyMilestone[];
  statusValue: number;
  message?: string;
}

/**
 * Check if a girlfriend has reached a new authority level or milestone.
 * Called whenever loyalty changes (gifts, missions, time, events).
 */
export async function checkGirlfriendUpgrade(
  playerId: string,
  agentId: string,
): Promise<UpgradeResult> {
  const rel = await Q.getPlayerGirlfriendByAgent(playerId, agentId);
  if (!rel) {
    return { upgraded: false, previousAuthority: 'observe', newAuthority: 'observe', milestonesReached: [], statusValue: 0 };
  }

  const agent = await Q.getAgent(agentId);
  if (!agent) {
    return { upgraded: false, previousAuthority: 'observe', newAuthority: 'observe', milestonesReached: [], statusValue: 0 };
  }

  const state = parseState(agent.agent_state) as (GirlfriendAttributes & { previous_loyalty?: number }) | null;
  if (!state?.archetype) {
    return { upgraded: false, previousAuthority: 'observe', newAuthority: 'observe', milestonesReached: [], statusValue: 0 };
  }

  const loyalty = rel.loyalty;
  const newAuthority = resolveAuthority(loyalty);

  // Check previous authority from stored state
  const previousAuthority = resolveAuthority(state.previous_loyalty ?? 0);
  const upgraded = newAuthority !== previousAuthority && authorityRank(newAuthority) > authorityRank(previousAuthority);

  // Check milestones
  const previousLoyalty = state.previous_loyalty ?? 0;
  const milestonesReached = LOYALTY_MILESTONES.filter(
    m => loyalty >= m.threshold && previousLoyalty < m.threshold
  );

  // Calculate status value for leaderboard
  const statusValue = getGirlfriendStatusValue(state);

  // Update stored state with new loyalty level
  const updatedState = { ...state, previous_loyalty: loyalty };
  await Q.updateAgent(agentId, {
    agent_state: JSON.stringify(updatedState),
  } as any);

  // Generate upgrade message
  let message: string | undefined;
  if (upgraded) {
    message = getUpgradeMessage(state.archetype, newAuthority);
  } else if (milestonesReached.length > 0) {
    message = milestonesReached[milestonesReached.length - 1].description;
  }

  // ── PROMOTION: when reaching assist or act, promote agent → player row ──
  // This gives the girlfriend access to the real action pipeline (buy, sell, travel, etc.)
  if (upgraded && (newAuthority === 'assist' || newAuthority === 'act')) {
    try {
      const existingGfPlayer = await Q.getGirlfriendPlayer(playerId);
      if (!existingGfPlayer) {
        await promoteGirlfriendToPlayer(playerId, agentId, loyalty, state.archetype);
      }
    } catch (err: any) {
      // Promotion failure is non-fatal — she continues as agent
      console.error(`[girlfriend-upgrade] Promotion failed for agent ${agentId}: ${err.message}`);
    }
  }

  // ── MILESTONE ABILITIES: one-time archetype-specific effects ──
  if (milestonesReached.length > 0) {
    try {
      await triggerMilestoneAbilities(playerId, agentId, state.archetype, milestonesReached);
    } catch (err: any) {
      console.error(`[girlfriend-upgrade] Milestone ability failed for agent ${agentId}: ${err.message}`);
    }
  }

  return {
    upgraded,
    previousAuthority,
    newAuthority,
    milestonesReached,
    statusValue,
    message,
  };
}

// ════════════════════════════════════════════════════════════
// LOYALTY ADJUSTMENT — gifts, quality time, missions
// ════════════════════════════════════════════════════════════

/**
 * Give a cash gift to a girlfriend to boost loyalty.
 */
export async function giftGirlfriend(
  playerId: string,
  agentId: string,
  amount: number,
): Promise<{ success: boolean; loyaltyGain: number; error?: string; upgrade?: UpgradeResult }> {
  const player = await Q.getPlayer(playerId);
  if (!player) return { success: false, loyaltyGain: 0, error: 'Player not found' };
  if (!player.is_alive) return { success: false, loyaltyGain: 0, error: 'Player is dead' };

  const totalCash = player.cash_dirty + player.cash_clean;
  if (totalCash < amount) {
    return { success: false, loyaltyGain: 0, error: `Insufficient cash. Have $${totalCash.toLocaleString()}` };
  }

  const rel = await Q.getPlayerGirlfriendByAgent(playerId, agentId);
  if (!rel) return { success: false, loyaltyGain: 0, error: 'No active relationship' };

  // Deduct cash (clean first)
  if (player.cash_clean >= amount) {
    await Q.adjustCash(playerId, 0, -amount);
  } else {
    const remainder = amount - player.cash_clean;
    await Q.adjustCash(playerId, -remainder, -player.cash_clean);
  }

  // Loyalty gain scales with gift size but with diminishing returns
  // $500 = ~5 loyalty, $2000 = ~12 loyalty, $5000 = ~18 loyalty
  const loyaltyGain = Math.round(Math.sqrt(Math.max(0, amount) / 20));
  const newLoyalty = Math.min(100, rel.loyalty + loyaltyGain);
  await Q.updatePlayerGirlfriend(rel.id, { loyalty: newLoyalty });

  // Jealousy reduction from gifts — she feels valued, insecurity drops
  let jealousyReduced = 0;
  try {
    const agent = await Q.getAgent(agentId);
    if (agent?.agent_state) {
      const state = JSON.parse(agent.agent_state);
      const currentJealousy = state.jealousy ?? 50;
      const factor = GIRLFRIEND_RELATIONSHIP.gift_jealousy_reduction_factor ?? 500;
      const reduction = Math.sqrt(Math.max(0, amount) / factor); // $500=-1, $2000=-2, $5000=-3.2
      const floor = GIRLFRIEND_RELATIONSHIP.jealousy_floor ?? 10;
      const newJealousy = Math.max(floor, currentJealousy - reduction);
      jealousyReduced = Math.round((currentJealousy - newJealousy) * 10) / 10;
      if (jealousyReduced > 0) {
        state.jealousy = Math.round(newJealousy * 10) / 10;
        await Q.updateAgent(agentId, { agent_state: JSON.stringify(state) } as any);
      }
    }
  } catch { /* jealousy reduction is non-critical */ }

  // Check for upgrade
  const upgrade = await checkGirlfriendUpgrade(playerId, agentId);

  return { success: true, loyaltyGain, upgrade };
}

/**
 * Set the authority level for a girlfriend (player can restrict below max).
 */
export async function setGirlfriendAuthority(
  playerId: string,
  agentId: string,
  targetAuthority: GirlfriendAuthority,
): Promise<{ success: boolean; error?: string }> {
  const rel = await Q.getPlayerGirlfriendByAgent(playerId, agentId);
  if (!rel) return { success: false, error: 'No active relationship' };

  const maxAuthority = resolveAuthority(rel.loyalty);
  if (authorityRank(targetAuthority) > authorityRank(maxAuthority)) {
    return { success: false, error: `Loyalty ${rel.loyalty} not high enough for ${targetAuthority} (need ${GIRLFRIEND_AUTHORITY_LOYALTY[targetAuthority]})` };
  }

  const agent = await Q.getAgent(agentId);
  if (!agent) return { success: false, error: 'Agent not found' };

  const state = parseState(agent.agent_state) ?? {};
  state.authority_override = targetAuthority;
  await Q.updateAgent(agentId, { agent_state: JSON.stringify(state) } as any);

  return { success: true };
}

// ════════════════════════════════════════════════════════════
// GROWTH-AWARE STATUS VALUE
// ════════════════════════════════════════════════════════════

/**
 * Calculate growth-aware status value for leaderboard.
 * Accounts for skill growth, loyalty, and tier scaling.
 * A maxed tier 1 party girl can be worth ~$6K (up from $3K base).
 * A maxed tier 4 socialite can reach ~$55K+.
 */
export function getGrowthAwareStatusValue(
  attrs: GirlfriendAttributes,
  skills: Record<string, number>,
  loyalty: number,
): number {
  // Base value from archetype (same as config version)
  const base = getGirlfriendStatusValue(attrs);

  // Skill bonus: sum of all skills / 200 (up to +0.5x at 100 total skill points)
  const totalSkill = Object.values(skills).reduce((s, v) => s + v, 0);
  const skillBonus = totalSkill / 200;

  // Loyalty multiplier: 0.5x at 0, 1.5x at 100
  const loyaltyMult = 0.5 + (loyalty / 100);

  return Math.round(base * (1 + skillBonus) * loyaltyMult);
}

// ════════════════════════════════════════════════════════════
// STATUS VALUE — for leaderboard visibility
// ════════════════════════════════════════════════════════════

/**
 * Get the total girlfriend status value for a player (visible on leaderboard).
 */
export async function getPlayerGirlfriendStatusValue(playerId: string): Promise<number> {
  const gfs = await Q.getPlayerGirlfriends(playerId);
  let total = 0;

  for (const gf of gfs) {
    if (gf.status !== 'active') continue;
    const agent = await Q.getAgent(gf.agent_id);
    if (!agent) continue;
    const state = parseState(agent.agent_state) as GirlfriendAttributes | null;
    if (!state?.archetype) continue;
    total += getGirlfriendStatusValue(state);
  }

  return total;
}

// ════════════════════════════════════════════════════════════
// ARCHETYPE-SPECIFIC UPGRADE MESSAGES
// ════════════════════════════════════════════════════════════

function getUpgradeMessage(archetype: GirlfriendArchetype, authority: GirlfriendAuthority): string {
  const messages: Record<GirlfriendAuthority, Record<GirlfriendArchetype, string>> = {
    observe: {
      stripper: 'She notices you. You\'re on her radar now.',
      socialite: 'She acknowledges your presence at the party.',
      biz_daughter: 'Her father mentioned you. She\'s curious.',
      overseas: 'She watches from across the room.',
      scene_girl: 'She asked your DJ friend about you.',
      survivor: 'She nods at you on the block. Respect.',
      party_girl: 'She sees you across the dance floor. Cute smile.',
      waitress: 'She brings your coffee and remembers your order.',
      bartender: 'She pours your drink and holds eye contact a beat too long.',
      club_promoter: 'She puts you on the guest list without being asked.',
      model: 'She glances your way at the party. You\'re noticed.',
      boutique_owner: 'She recognizes you from the neighborhood. Nods.',
      heiress: 'She overhears your name at the gala. Intrigued.',
      cops_daughter: 'She smiles nervously. She knows who you are — and what her father would think.',
      chiefs_daughter: 'She studies you from across the room. The chief\'s daughter is calculating.',
      cartel_daughter: 'She watches you with dark, knowing eyes. La hija del patrón is curious.',
      narco_princess: 'She noticed you at the cantina. The corridor boss\'s daughter doesn\'t miss much.',
      kingpin_daughter: 'She raises an eyebrow. Daddy\'s little girl knows who the players are.',
      chemist_daughter: 'She adjusts her glasses and smiles. Smart and curious about you.',
      vet_daughter: 'She\'s carrying a bag of dog food. Catches your eye and blushes.',
      doctor_daughter: 'She looks up from her textbook. Pre-med student with a knowing look.',
      lawyer_daughter: 'She watches you with the precision of someone raised by a trial lawyer.',
    },
    assist: {
      stripper: '"I got you, baby. Tell me what you need." She\'s ready to put in work.',
      socialite: '"Let me introduce you to some people." She opens doors for you.',
      biz_daughter: '"I can help with the business side." She offers her family\'s connections.',
      overseas: '"My people can help. But be careful." She connects you to her network.',
      scene_girl: '"I know every party in this city. Let\'s move." She\'s your eyes and ears.',
      survivor: '"I\'ve been through worse. Let me handle some things." She\'s got your back.',
      party_girl: '"I know everyone here. Let me introduce you around."',
      waitress: '"I hear things at work. Let me keep my ears open for you."',
      bartender: '"People tell me everything after a few drinks. I\'ll pass it along."',
      club_promoter: '"I can get you into any room in this city. Say the word."',
      model: '"Let me take you to the right parties. People need to see us together."',
      boutique_owner: '"I can move some money through the shop. Quietly."',
      heiress: '"My family has connections. Let me make some calls."',
      cops_daughter: '"I can read dad\'s case files when he falls asleep. I\'ll tell you everything."',
      chiefs_daughter: '"I have access to the federal building. Let me dig around for you."',
      cartel_daughter: '"Papi\'s couriers answer to me too. I can move things for you."',
      narco_princess: '"I know every tunnel and crossing. Let me handle the border."',
      kingpin_daughter: '"Daddy\'s soldiers respect me. I can get them to do things for you."',
      chemist_daughter: '"I grew up in the lab. Let me improve your formulas."',
      vet_daughter: '"Dad trusts me with the inventory. I can get you more supply."',
      doctor_daughter: '"I can get you scripts and supplies. Dad won\'t even notice."',
      lawyer_daughter: '"I know the legal system inside out. Let me work your angles."',
    },
    act: {
      stripper: '"I\'m all in. Whatever you need, I\'m there." Full partner mode.',
      socialite: '"We\'re a power couple now. Let me manage some things." She runs operations.',
      biz_daughter: '"I\'m taking over the books. Trust me." She handles business.',
      overseas: '"My family trusts you now. Full access." International connections unlocked.',
      scene_girl: '"This is our scene. I\'ll run it while you handle the supply." She owns the nightlife.',
      survivor: '"Ride or die. You know that." She\'ll do anything for you.',
      party_girl: '"This city is ours. Every party, every club. I\'m running it."',
      waitress: '"I quit the diner. I\'m all in with you now."',
      bartender: '"I own the night shift now. Nothing moves without me knowing."',
      club_promoter: '"Every door in this city opens for us. Let\'s move."',
      model: '"We\'re the power couple. I\'ll handle the public side."',
      boutique_owner: '"The shop is our front now. I\'ll handle all the books."',
      heiress: '"My family is behind you now. Full access to everything."',
      cops_daughter: '"I\'m betraying my father for you. His entire investigation is yours."',
      chiefs_daughter: '"I can bury cases, delay warrants, leak target lists. I\'m yours."',
      cartel_daughter: '"Mi padre trusts you now. The cartel\'s resources are open. Full access."',
      narco_princess: '"The border is ours. Tunnels, crossings, customs — all of it."',
      kingpin_daughter: '"You\'re family now. Daddy made you underboss. The org is yours."',
      chemist_daughter: '"I unlocked a new synthesis. Pure crystal MDMA. We\'re going to be rich."',
      vet_daughter: '"Dad made you his exclusive. No one else gets what we get."',
      doctor_daughter: '"Pharmaceutical-grade product. Fake medical records. I handle everything."',
      lawyer_daughter: '"One phone call and cases disappear. My father owns this courthouse."',
    },
  };

  return messages[authority]?.[archetype] ?? `Authority upgraded to ${authority}.`;
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function authorityRank(auth: GirlfriendAuthority): number {
  return auth === 'act' ? 2 : auth === 'assist' ? 1 : 0;
}

function parseState(agentState: string | null | undefined): any {
  if (!agentState) return null;
  try { return JSON.parse(agentState); } catch { return null; }
}

// ════════════════════════════════════════════════════════════
// MILESTONE ABILITIES — one-time effects triggered by loyalty threshold
// ════════════════════════════════════════════════════════════

/**
 * Fire one-time archetype-specific abilities when loyalty crosses a threshold.
 * Each ability fires ONCE because milestones are only included when
 * loyalty crosses from below to at-or-above the threshold.
 */
async function triggerMilestoneAbilities(
  playerId: string,
  agentId: string,
  archetype: string,
  milestonesReached: LoyaltyMilestone[],
): Promise<void> {
  const thresholds = new Set(milestonesReached.map(m => m.threshold));

  if (thresholds.has(80)) {
    // ── cartel_daughter: father introduces tier 5 cocaine supplier ──
    if (archetype === 'cartel_daughter') {
      try {
        const player = await Q.getPlayer(playerId);
        if (player) {
          const connId = randomUUID();
          await execute(
            `INSERT INTO drug_connections (id, player_id, drug_type, city, tier, reliability_score, total_volume, status, agent_id)
             VALUES (?, ?, 'cocaine', ?, 5, 95, 0, 'active', ?)`,
            [connId, playerId, player.city, agentId],
          );
          // Notify via companion SMS
          if (player.companion_id) {
            await Q.sendMessage(player.companion_id, 'agent', playerId, 'player',
              'Boss — your girl\'s father just introduced us to his main cocaine connect. Tier 5. This is the real deal.');
          }
        }
      } catch { /* non-critical — connection may already exist */ }
    }

    // ── vet_daughter: father becomes exclusive supplier ──
    if (archetype === 'vet_daughter') {
      try {
        const vetConns = await rawQuery<any>(
          `SELECT dc.id, dc.agent_id FROM drug_connections dc
           JOIN agents a ON a.id = dc.agent_id
           WHERE dc.player_id = ? AND a.agent_type = 'corrupt_vet' AND dc.status = 'active'`,
          [playerId],
        );
        for (const vc of vetConns) {
          await execute(
            `UPDATE drug_connections SET reliability_score = 95 WHERE id = ?`,
            [vc.id],
          );
          // Mark agent as exclusive (immune to disruption)
          const agent = await Q.getAgent(vc.agent_id);
          if (agent?.agent_state) {
            const state = parseState(agent.agent_state);
            if (state) {
              state.exclusive_for = playerId;
              state.disruption_immune = true;
              await Q.updateAgent(vc.agent_id, { agent_state: JSON.stringify(state) } as any);
            }
          }
        }
        const player = await Q.getPlayer(playerId);
        if (player?.companion_id) {
          await Q.sendMessage(player.companion_id, 'agent', playerId, 'player',
            'Your girl\'s father is now our exclusive vet supplier. No more disruptions, top reliability.');
        }
      } catch { /* non-critical */ }
    }

    // ── kingpin_daughter: father promotes you — +30 faction standing ──
    if (archetype === 'kingpin_daughter') {
      try {
        const player = await Q.getPlayer(playerId);
        if (player?.city) {
          await Q.upsertFactionStanding(playerId, player.city, 30);
          if (player.companion_id) {
            await Q.sendMessage(player.companion_id, 'agent', playerId, 'player',
              'Big news — your girl\'s father just promoted you in the org. +30 standing. You\'re family now.');
          }
        }
      } catch { /* non-critical */ }
    }
  }
}

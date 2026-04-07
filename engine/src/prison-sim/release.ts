/**
 * Prison Release Payoff — bridges prison simulation results back to the main game.
 *
 * Extracted from harness.ts so it can be called by both the standalone sim
 * and the live game tick handler on prison release.
 */

import { v4 as uuid } from 'uuid';
import * as Q from '../db/queries.js';
import type { ReleasePayoff } from './engines.js';

// Prison Skill -> Main Game Skill Mapping
export const PRISON_TO_GAME_SKILL: Record<string, string> = {
  fighting: 'intimidation',
  intimidation: 'intimidation',
  networking: 'streetwise',
  hustle: 'negotiation',
  chemistry: 'chemistry',
  cooking: 'chemistry',
  legal_knowledge: 'evasion',
  languages: 'negotiation',
  patience: 'evasion',
};

/**
 * Write prison payoff results back to the real player record.
 * Creates connections, crew, grants skill XP, updates rep/heat/status.
 */
export async function writePayoffToPlayer(
  playerId: string,
  city: string,
  payoff: ReleasePayoff,
  log?: (msg: string) => void,
): Promise<void> {
  const _log = log ?? (() => {});
  const player = await Q.getPlayer(playerId);
  if (!player) return;

  // 1. Create drug_connections for each prison connection earned
  for (const conn of payoff.connections) {
    const agentId = uuid();
    await Q.createAgent({
      id: agentId,
      agent_type: 'supplier',
      name: `${conn.agentName} (Prison Contact)`,
      city: conn.city !== 'unknown' ? conn.city : city,
      faction: null,
      personality_summary: `Prison contact met during ${payoff.totalDaysServed}-day sentence`,
      character_summary: null,
      backstory: `Connected through ${conn.agentName} in ${city} facility`,
      motivation: null,
      status: 'active',
      heat: 0,
      cash: 0,
      loyalty_to_player: conn.relationshipStage === 'locked_in' ? 70 : 50,
      agent_state: null,
    });
    if (conn.drug) {
      await Q.createConnection({
        player_id: playerId,
        drug_type: conn.drug as any,
        city: conn.city !== 'unknown' ? conn.city : city,
        tier: Math.min(conn.tier, 4),
        reliability_score: conn.relationshipStage === 'locked_in' ? 75 : 60,
        agent_id: agentId,
        status: 'active' as any,
        total_volume: 0,
        last_transaction: null,
      });
    }
    _log(`  [PAYOFF] Connection -> ${conn.agentName} (${conn.city}, ${conn.drug || 'general'}, T${conn.tier})`);
  }

  // 2. Create crew_members for each recruit
  for (const recruit of payoff.crewRecruits) {
    const crewAgentId = uuid();
    await Q.createAgent({
      id: crewAgentId,
      agent_type: 'crew_member',
      name: `${recruit.agentName} (Prison Recruit)`,
      city,
      faction: null,
      personality_summary: `Recruited in prison as ${recruit.role}`,
      character_summary: null,
      backstory: `Met during ${payoff.totalDaysServed}-day sentence`,
      motivation: null,
      status: 'active',
      heat: 0,
      cash: 0,
      loyalty_to_player: 50 + recruit.loyaltyBonus,
      agent_state: null,
    });
    await Q.createCrewMember({
      player_id: playerId,
      agent_id: crewAgentId,
      role: recruit.role as any,
      hired_at: new Date(Date.now()),
      weekly_wage: 500,
      loyalty: 50 + recruit.loyaltyBonus,
      skill_level: 1,
      status: 'active' as any,
      current_delegation: null,
      heat_exposure: 0,
      city,
    });
    _log(`  [PAYOFF] Crew -> ${recruit.agentName} as ${recruit.role} (loyalty +${recruit.loyaltyBonus})`);
  }

  // 3. Grant skill XP from prison to the real player
  for (const skill of payoff.skills) {
    const gameSkill = PRISON_TO_GAME_SKILL[skill.skill];
    if (gameSkill) {
      const xpGrant = skill.level * 25;
      await Q.grantSkillXP(playerId, gameSkill, xpGrant);
      _log(`  [PAYOFF] Skill -> ${skill.skill} L${skill.level} -> ${gameSkill} +${xpGrant}XP`);
    }
  }

  // 4. Update player rep, heat, and status
  // Diminishing returns on rep gain
  const repDiminish = 1 - ((player.street_reputation || 0) / 100);
  const newRep = Math.min(100, (player.street_reputation || 0) + payoff.reputation.streetRepBoost * repDiminish * repDiminish);
  const newHeat = Math.max(0, (player.heat || 0) - payoff.reputation.heatReduction);
  await Q.updatePlayer(playerId, {
    status: 'active' as any,
    street_reputation: newRep,
    heat: newHeat,
    prison_sentence_ends: null as any,
    prison_type: null as any,
    active_case_id: null as any,
  });
  _log(`  [PAYOFF] Rep ${player.street_reputation}->${newRep}, Heat ${player.heat}->${newHeat}, Status -> active`);
}

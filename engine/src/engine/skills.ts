/**
 * Skill Engine — core logic for player skill progression.
 *
 * Functions:
 *   - getSkillLevel / getSkillLevels — read current levels
 *   - grantActionXP — grant XP for a gameplay action
 *   - checkProductionGate — verify chemistry requirement for production
 *   - processSkillTransfer — learn skills from high-skill connections
 */

import * as Q from '../db/queries.js';
import {
  SKILL_NAMES, XP_GRANTS, PRODUCTION_GATES, PRODUCTION_SKILL_GATES,
  SKILL_TRANSFER, SKILL_DECAY, AGENT_TEACHABLE_SKILLS, PLAYER_TEACHABLE_SKILLS,
  getTransferEfficiency, getCrewLearningMultiplier, calculateLevel,
  type SkillName, type ActionKey,
} from '../config/skills.js';

// ── Read Skills ──────────────────────────────────────────

/** Get a single skill level for a player. Returns 0 if not found. */
export async function getSkillLevel(playerId: string, skillName: SkillName): Promise<number> {
  const skill = await Q.getPlayerSkill(playerId, skillName);
  return skill?.level ?? 0;
}

/** Get all skill levels for a player as a record. */
export async function getSkillLevels(playerId: string): Promise<Record<SkillName, number>> {
  const skills = await Q.getPlayerSkills(playerId);
  const result: Record<string, number> = {};
  for (const name of SKILL_NAMES) {
    result[name] = 0;
  }
  for (const s of skills) {
    if (s.skill_name in result) {
      result[s.skill_name] = s.level;
    }
  }
  return result as Record<SkillName, number>;
}

// ── Grant XP ─────────────────────────────────────────────

/**
 * Grant XP for a gameplay action. Looks up XP_GRANTS and applies
 * to all relevant skills.
 *
 * @param multiplier — optional multiplier (e.g. 2.0 for double XP events)
 * @returns map of skill → { newLevel, leveledUp }
 */
export async function grantActionXP(
  playerId: string,
  actionKey: ActionKey,
  multiplier: number = 1.0,
): Promise<Record<string, { newLevel: number; leveledUp: boolean }>> {
  const grants = XP_GRANTS[actionKey];
  if (!grants) return {};

  const results: Record<string, { newLevel: number; leveledUp: boolean }> = {};

  for (const [skill, baseXP] of Object.entries(grants)) {
    if (baseXP === undefined || baseXP <= 0) continue;
    const xpDelta = baseXP * multiplier;
    const result = await Q.grantSkillXP(playerId, skill, xpDelta);
    results[skill] = { newLevel: result.newLevel, leveledUp: result.leveledUp };
  }

  return results;
}

// ── Production Gate ──────────────────────────────────────

export interface ProductionGateResult {
  allowed: boolean;
  required: number;
  current: number;
  skill: SkillName;
}

/**
 * Check if a player/producer meets the drug-specific skill gate.
 * Each drug requires a different skill: ghb→chemistry, ketamine→cooking, pharma→charm.
 */
export async function checkProductionGate(
  playerId: string,
  drugType: string,
): Promise<ProductionGateResult> {
  const gate = PRODUCTION_SKILL_GATES[drugType];
  if (!gate) {
    // Fallback to legacy flat gates
    const required = PRODUCTION_GATES[drugType];
    if (required === undefined) {
      return { allowed: true, required: 0, current: 0, skill: 'chemistry' };
    }
    const current = await getSkillLevel(playerId, 'chemistry');
    return { allowed: current >= required, required, current, skill: 'chemistry' };
  }

  const current = await getSkillLevel(playerId, gate.skill);
  return {
    allowed: current >= gate.level,
    required: gate.level,
    current,
    skill: gate.skill,
  };
}

// ── Skill Transfer ───────────────────────────────────────

/**
 * Process skill transfer from a high-skill agent to a player
 * during an interaction (buy/sell).
 *
 * Only transfers skills the agent archetype can teach,
 * and only if trust >= minTrust.
 */
export async function processSkillTransfer(
  playerId: string,
  agentId: string,
  trustScore: number,
): Promise<Record<string, number>> {
  if (trustScore < SKILL_TRANSFER.minTrust) return {};

  const agent = await Q.getAgent(agentId);
  if (!agent) return {};

  const agentType = agent.agent_type;
  const teachableSkills = AGENT_TEACHABLE_SKILLS[agentType];
  if (!teachableSkills || teachableSkills.length === 0) return {};

  // Get agent's skill levels from agent_state
  let agentSkills: Record<string, number> = {};
  try {
    const agentState = await Q.getAgentState(agentId);
    if (agentState?.skills) {
      agentSkills = agentState.skills;
    }
  } catch { /* agent may not have skills */ }

  const playerLevels = await getSkillLevels(playerId);
  const transferred: Record<string, number> = {};

  for (const skill of teachableSkills) {
    const agentLevel = agentSkills[skill] ?? 0;
    const playerLevel = playerLevels[skill] ?? 0;

    if (agentLevel <= playerLevel) continue;

    const gap = agentLevel - playerLevel;
    const transferXP = Math.min(
      SKILL_TRANSFER.maxXpPerInteraction,
      gap * SKILL_TRANSFER.rate * (trustScore / 100),
    );

    if (transferXP > 0.01) {
      await Q.grantSkillXP(playerId, skill, transferXP);
      transferred[skill] = transferXP;
    }
  }

  return transferred;
}

// ── Org-Wide Skill Transfer ─────────────────────────────

/**
 * Transfer production skills across org members in the same city.
 * Player + crew + production connections all share skills bidirectionally.
 * Called every ~30 ticks from lifecycle.
 */
export async function processOrgSkillTransfer(): Promise<void> {
  const players = await Q.getAlivePlayers();

  for (const player of players) {
    if (player.status !== 'active' || !player.city) continue;

    // Get crew in same city
    const crew = await Q.getCrew(player.id);
    const sameCityCrew = crew.filter(c => c.city === player.city && c.status === 'active');

    // Get production connections (chemical_supplier, corrupt_vet, corrupt_doctor)
    const allConnections = await Q.getAgentsByPlayer(player.id);
    const productionAgents = allConnections.filter(a =>
      ['chemical_supplier', 'corrupt_vet', 'corrupt_doctor'].includes(a.agent_type) &&
      a.city === player.city && a.status === 'active'
    );

    // Transfer skills from production agents to player
    for (const agent of productionAgents) {
      const teachable = AGENT_TEACHABLE_SKILLS[agent.agent_type];
      if (!teachable) continue;

      let agentSkills: Record<string, number> = {};
      try {
        const state = await Q.getAgentState(agent.id);
        if (state) agentSkills = {
          chemistry: state.chemistry_skill ?? 0,
          cooking: state.cooking_skill ?? 0,
          charm: state.charm_skill ?? 0,
        };
      } catch { /* */ }

      const playerLevels = await getSkillLevels(player.id);
      for (const skill of teachable) {
        const agentLevel = agentSkills[skill] ?? 0;
        const playerLevel = playerLevels[skill] ?? 0;
        if (agentLevel <= playerLevel) continue;

        const gap = agentLevel - playerLevel;
        const xp = Math.min(SKILL_TRANSFER.maxXpPerInteraction, gap * SKILL_TRANSFER.rate * 0.5);
        if (xp > 0.01) {
          await Q.grantSkillXP(player.id, skill, xp);
          try { const { simLogger } = await import('../sim/sim-logger.js'); simLogger.logSkill({ type: 'transfer', entityId: player.id, entityType: 'player', skillName: skill, delta: xp, source: `agent:${agent.id}` }); } catch {}
        }
      }
    }

    // Transfer between crew members (crew with production skills teach each other)
    for (const cm of sameCityCrew) {
      const cmAgent = await Q.getAgent(cm.agent_id);
      if (!cmAgent?.agent_state) continue;

      let cmState: Record<string, any>;
      try { cmState = JSON.parse(cmAgent.agent_state); } catch { continue; }

      const cmSkills = {
        chemistry: cmState.chemistry ?? 0,
        cooking: cmState.cooking ?? 0,
        charm: cmState.charm ?? 0,
      };

      // Crew teaches player — boosted by crew loyalty & tenure
      const playerLevels = await getSkillLevels(player.id);
      const tenureTicks = cmState.tenure_ticks ?? 0;
      const learningMult = getCrewLearningMultiplier(cm.loyalty, tenureTicks);

      for (const [skill, level] of Object.entries(cmSkills)) {
        if (level <= (playerLevels[skill as SkillName] ?? 0)) continue;
        const gap = level - (playerLevels[skill as SkillName] ?? 0);
        const xp = Math.min(SKILL_TRANSFER.maxXpPerInteraction * 0.5, gap * SKILL_TRANSFER.rate * 0.3 * learningMult);
        if (xp > 0.01) {
          await Q.grantSkillXP(player.id, skill, xp);
        }
      }

      // Player teaches crew (BIDIRECTIONAL — boosted by loyalty & tenure)
      for (const skill of PLAYER_TEACHABLE_SKILLS) {
        const playerLevel = playerLevels[skill] ?? 0;
        const crewLevel = cmSkills[skill as keyof typeof cmSkills] ?? 0;
        if (playerLevel <= crewLevel) continue;

        const gap = playerLevel - crewLevel;
        const efficiency = getTransferEfficiency(crewLevel);
        const xp = Math.min(
          SKILL_TRANSFER.maxXpPerInteraction * 0.3,
          gap * SKILL_TRANSFER.rate * 0.2 * efficiency * learningMult,
        );
        if (xp > 0.01) {
          // Update crew agent's skill in agent_state
          cmState[skill] = (cmState[skill] ?? 0) + xp;
          await Q.updateAgent(cmAgent.id, {
            agent_state: JSON.stringify(cmState),
          } as any);
        }
      }
    }

    // Transfer skills to/from girlfriends (they learn from the player)
    const gfs = await Q.getPlayerGirlfriends(player.id);
    for (const gf of gfs) {
      const gfAgent = await Q.getAgent(gf.agent_id);
      if (!gfAgent?.agent_state || gfAgent.city !== player.city) continue;

      let gfState: Record<string, any>;
      try { gfState = JSON.parse(gfAgent.agent_state); } catch { continue; }

      // Determine skill ceiling from tier
      const gfTier = (gfAgent as any).girlfriend_tier ?? 1;
      const tierCeilings: Record<number, number> = { 1: 40, 2: 55, 3: 70, 4: 85 };
      const ceiling = tierCeilings[gfTier] ?? 40;

      // Girlfriend can learn: charm, streetcraft, cooking
      const gfLearnableSkills = ['charm', 'streetcraft', 'cooking'];
      const loyaltyMult = 0.5 + (gf.loyalty / 100) * 0.5; // 0.5-1.0 based on loyalty

      const playerLevels = await getSkillLevels(player.id);
      for (const skill of gfLearnableSkills) {
        const playerLevel = playerLevels[skill as SkillName] ?? 0;
        const gfLevel = gfState[`skill_${skill}`] ?? 0;

        if (playerLevel <= gfLevel || gfLevel >= ceiling) continue;

        const gap = playerLevel - gfLevel;
        const efficiency = getTransferEfficiency(gfLevel);
        const xp = Math.min(
          SKILL_TRANSFER.maxXpPerInteraction * 0.2,
          gap * SKILL_TRANSFER.rate * 0.15 * efficiency * loyaltyMult,
        );
        if (xp > 0.01) {
          gfState[`skill_${skill}`] = Math.min(ceiling, gfLevel + xp);
          await Q.updateAgent(gfAgent.id, {
            agent_state: JSON.stringify(gfState),
          });
        }
      }
    }
  }
}

// ── Player → Agent Skill Transfer ───────────────────────

/**
 * Transfer skills from a player to an agent during an interaction.
 * Players with high skill levels can teach their contacts.
 *
 * Uses diminishing returns: efficiency = 1 / (1 + learnerLevel / 50)
 */
export async function processPlayerToAgentTransfer(
  playerId: string,
  agentId: string,
  trustScore: number,
): Promise<Record<string, number>> {
  if (trustScore < SKILL_TRANSFER.minTrust) return {};

  const agent = await Q.getAgent(agentId);
  if (!agent) return {};

  const agentType = agent.agent_type;
  // Only transfer skills the agent type can learn (reverse of what they can teach)
  const learnable = AGENT_TEACHABLE_SKILLS[agentType];
  if (!learnable || learnable.length === 0) return {};

  const playerLevels = await getSkillLevels(playerId);

  let agentState: Record<string, any> = {};
  try {
    if (agent.agent_state) agentState = JSON.parse(agent.agent_state);
  } catch { /* */ }

  const transferred: Record<string, number> = {};

  for (const skill of learnable) {
    const playerLevel = playerLevels[skill] ?? 0;
    // Agent skills stored as skill_level, chemistry_skill, cooking_skill, etc.
    const agentLevel = agentState[`${skill}_skill`] ?? agentState[skill] ?? 0;

    if (playerLevel <= agentLevel) continue;

    const gap = playerLevel - agentLevel;
    const efficiency = getTransferEfficiency(agentLevel);
    const transferXP = Math.min(
      SKILL_TRANSFER.maxXpPerInteraction * 0.5,
      gap * SKILL_TRANSFER.rate * (trustScore / 100) * efficiency,
    );

    if (transferXP > 0.01) {
      // Update agent's skill in agent_state
      const stateKey = `${skill}_skill` in agentState ? `${skill}_skill` : skill;
      agentState[stateKey] = (agentState[stateKey] ?? 0) + transferXP;
      transferred[skill] = transferXP;
    }
  }

  if (Object.keys(transferred).length > 0) {
    await Q.updateAgent(agentId, {
      agent_state: JSON.stringify(agentState),
    } as any);
  }

  return transferred;
}

// ── Agent → Agent Skill Transfer ────────────────────────

/**
 * Transfer skills between two agents during an interaction.
 * Higher-skilled agent teaches the lower-skilled one.
 *
 * Use cases:
 * - Senior cop teaches junior cop (evasion, streetwise)
 * - Supplier mentors crime boss (negotiation, distribution)
 * - Crew members share skills with each other
 */
export async function processAgentToAgentTransfer(
  teacherAgentId: string,
  learnerAgentId: string,
  interactionStrength: number = 50, // 0-100: how significant the interaction was
): Promise<Record<string, number>> {
  const teacher = await Q.getAgent(teacherAgentId);
  const learner = await Q.getAgent(learnerAgentId);
  if (!teacher || !learner) return {};

  const teachable = AGENT_TEACHABLE_SKILLS[teacher.agent_type];
  if (!teachable || teachable.length === 0) return {};

  let teacherState: Record<string, any> = {};
  let learnerState: Record<string, any> = {};
  try {
    if (teacher.agent_state) teacherState = JSON.parse(teacher.agent_state);
    if (learner.agent_state) learnerState = JSON.parse(learner.agent_state);
  } catch { return {}; }

  const transferred: Record<string, number> = {};

  for (const skill of teachable) {
    const tKey = `${skill}_skill` in teacherState ? `${skill}_skill` : skill;
    const lKey = `${skill}_skill` in learnerState ? `${skill}_skill` : skill;
    const teacherLevel = teacherState[tKey] ?? 0;
    const learnerLevel = learnerState[lKey] ?? 0;

    if (teacherLevel <= learnerLevel) continue;

    const gap = teacherLevel - learnerLevel;
    const efficiency = getTransferEfficiency(learnerLevel);
    const xp = Math.min(
      SKILL_TRANSFER.maxXpPerInteraction * 0.3,
      gap * SKILL_TRANSFER.rate * (interactionStrength / 100) * efficiency,
    );

    if (xp > 0.01) {
      learnerState[lKey] = (learnerState[lKey] ?? 0) + xp;
      transferred[skill] = xp;
    }
  }

  if (Object.keys(transferred).length > 0) {
    await Q.updateAgent(learnerAgentId, {
      agent_state: JSON.stringify(learnerState),
    } as any);
  }

  return transferred;
}

// ── Agent Skill Decay ──────────────────────────────────

/**
 * Decay unused agent skills slowly over time.
 * Skills above SKILL_DECAY.decayFloor lose a small amount each check.
 * Only applies to crew members (active agents assigned to a player).
 * Called every SKILL_DECAY.tickInterval ticks from lifecycle.
 */
export async function processAgentSkillDecay(): Promise<void> {
  const players = await Q.getAlivePlayers();
  const PRODUCTION_SKILLS = ['chemistry', 'cooking', 'charm'] as const;

  for (const player of players) {
    const crew = await Q.getCrew(player.id);

    for (const cm of crew) {
      if (cm.status !== 'active') continue;

      const agent = await Q.getAgent(cm.agent_id);
      if (!agent?.agent_state) continue;

      let state: Record<string, any>;
      try { state = JSON.parse(agent.agent_state); } catch { continue; }

      let changed = false;

      // Track tenure (ticks this agent has been on crew)
      state.tenure_ticks = (state.tenure_ticks ?? 0) + SKILL_DECAY.tickInterval;
      changed = true;

      // Track which skills were used recently (set by action executors)
      const recentlyUsed: Set<string> = new Set(state.recently_used_skills ?? []);

      for (const skill of PRODUCTION_SKILLS) {
        const level = state[skill] ?? 0;
        if (level <= SKILL_DECAY.decayFloor) continue;
        if (recentlyUsed.has(skill)) continue; // skill was used — no decay

        // Decay: lose a fraction of excess above floor
        const excess = level - SKILL_DECAY.decayFloor;
        const decay = Math.min(excess, SKILL_DECAY.decayRate);
        state[skill] = Math.round((level - decay) * 100) / 100;
        changed = true;
      }

      // Clear the recently-used set for next interval
      state.recently_used_skills = [];

      if (changed) {
        await Q.updateAgent(agent.id, {
          agent_state: JSON.stringify(state),
        } as any);
      }
    }
  }
}

/**
 * Prison Sim Engines — core gameplay logic.
 *
 * Engines:
 *   1. Time Block Engine — processes a single time block for an inmate
 *   2. Relationship Engine — builds/decays relationships based on interactions
 *   3. Event Engine — generates random events per day
 *   4. Economy Engine — handles transactions
 *   5. Phone Engine — SMS limits, tier upgrades, shakedown risk
 *   6. Release Engine — handles release payoff calculations
 */

import {
  FACILITY_PROFILES, LOCATION_CONFIG, RELATIONSHIP_STAGES,
  RELATIONSHIP_STAGE_CONFIG, SKILL_LEVELS, PRISON_ECONOMY,
  PRISON_EVENT_WEIGHTS, SHOT_CALLER, TIME_BLOCKS,
  type FacilityProfile, type PrisonLocation, type RelationshipStage,
  type PrisonSkillName, type TimeBlock, type FacilityType,
} from './config.js';
import type {
  PrisonInmate, PrisonAgent, PrisonRelationship, PrisonFacility,
  PrisonEvent, PrisonEventType, EventSeverity,
} from './models.js';
import * as PQ from './queries.js';

// ════════════════════════════════════════════════════════════
// 1. TIME BLOCK ENGINE
// ════════════════════════════════════════════════════════════

export interface TimeBlockResult {
  location: PrisonLocation;
  agentMet: PrisonAgent | null;
  xpGained: Record<string, number>;
  relationshipDelta: { agentId: string; trustDelta: number; newStage?: RelationshipStage } | null;
  eventTriggered: PrisonEvent | null;
  commissaryDelta: number;
  narrative: string;
}

/**
 * Process a single time block for an inmate.
 * AI-driven player chooses location; this resolves what happens there.
 */
export async function processTimeBlock(
  inmate: PrisonInmate,
  facility: PrisonFacility,
  gameDay: number,
  timeBlock: TimeBlock,
  locationChoice: PrisonLocation,
  agents: PrisonAgent[],
): Promise<TimeBlockResult> {
  const profile = FACILITY_PROFILES[facility.facility_type];
  const locConfig = LOCATION_CONFIG[locationChoice];
  const result: TimeBlockResult = {
    location: locationChoice,
    agentMet: null,
    xpGained: {},
    relationshipDelta: null,
    eventTriggered: null,
    commissaryDelta: 0,
    narrative: '',
  };

  // 1. Grant location XP
  for (const [skill, amount] of Object.entries(locConfig.xpGrants)) {
    const xp = Math.round(amount * (0.8 + Math.random() * 0.4)); // ±20% variance
    if (xp > 0) {
      const { leveled, newLevel } = await PQ.addSkillXP(inmate.player_id, skill as PrisonSkillName, xp, facility.id);
      result.xpGained[skill] = xp;
      if (leveled) {
        result.narrative += `Leveled up ${skill} to ${newLevel}! `;
      }
    }
  }

  // 2. Agent interaction — pick a random agent present at this location
  const eligibleAgents = pickAgentsForLocation(locationChoice, agents, locConfig.maxAgentsPresent);
  if (eligibleAgents.length > 0) {
    const agent = eligibleAgents[Math.floor(Math.random() * eligibleAgents.length)];
    result.agentMet = agent;

    // Build relationship
    const relResult = await advanceRelationship(inmate, agent, profile);
    result.relationshipDelta = relResult;

    if (relResult.newStage) {
      result.narrative += `Relationship with ${agent.name} advanced to ${relResult.newStage}. `;
    }
  }

  // 3. Check for random event at this location
  const event = await rollLocationEvent(inmate, facility, profile, locationChoice, gameDay);
  if (event) {
    result.eventTriggered = event;
    result.commissaryDelta += event.commissary_delta;
    result.narrative += event.description || '';
  }

  // 4. Commissary earning from location activity
  if (locationChoice === 'commissary' || locationChoice === 'workshop') {
    const earn = locationChoice === 'workshop' ? Math.floor(3 + Math.random() * 5) : Math.floor(2 + Math.random() * 3);
    result.commissaryDelta += earn;
    await PQ.updateInmate(inmate.id, { commissary_balance: inmate.commissary_balance + earn });
  }

  // 5. Record the choice
  await PQ.recordDailyChoice({
    inmate_id: inmate.id,
    game_day: gameDay,
    time_block: timeBlock,
    location_chosen: locationChoice,
    activity: result.narrative.trim() || 'routine',
    agent_interacted: result.agentMet?.id,
    xp_gained: result.xpGained,
    event_triggered: result.eventTriggered?.id,
  });

  // 5. Update inmate location
  await PQ.updateInmate(inmate.id, { current_location: locationChoice });

  return result;
}

function pickAgentsForLocation(location: PrisonLocation, agents: PrisonAgent[], max: number): PrisonAgent[] {
  // Guards are at yard, commissary, cell_block
  // Inmates go everywhere except visiting_room (that's for visitors)
  const eligible = agents.filter(a => {
    if (location === 'visiting_room') return false; // visitors are separate
    if (a.role === 'guard') return ['yard', 'commissary', 'cell_block'].includes(location);
    return true; // inmates can be anywhere
  });

  // Shuffle and take up to max
  const shuffled = eligible.sort(() => Math.random() - 0.5);
  return shuffled.slice(0, max);
}

// ════════════════════════════════════════════════════════════
// 2. RELATIONSHIP ENGINE
// ════════════════════════════════════════════════════════════

export async function advanceRelationship(
  inmate: PrisonInmate,
  agent: PrisonAgent,
  profile: FacilityProfile,
): Promise<{ agentId: string; trustDelta: number; newStage?: RelationshipStage }> {
  let rel = await PQ.getRelationship(inmate.id, agent.id);
  if (!rel) {
    await PQ.createRelationship(inmate.id, agent.id);
    rel = await PQ.getRelationship(inmate.id, agent.id);
    if (!rel) return { agentId: agent.id, trustDelta: 0 };
  }

  const stageConfig = RELATIONSHIP_STAGE_CONFIG[rel.stage];
  const [minGain, maxGain] = stageConfig.trustGainPerInteraction;
  const trustDelta = Math.floor(minGain + Math.random() * (maxGain - minGain + 1));

  const newTrust = Math.min(100, rel.trust + trustDelta);
  const newInteractions = rel.total_interactions + 1;

  // Check for stage advancement
  const currentIdx = RELATIONSHIP_STAGES.indexOf(rel.stage);
  const maxIdx = profile.max_relationship_stage;
  let newStage: RelationshipStage | undefined;

  if (currentIdx < maxIdx && currentIdx < RELATIONSHIP_STAGES.length - 1) {
    const nextStage = RELATIONSHIP_STAGES[currentIdx + 1];
    const nextConfig = RELATIONSHIP_STAGE_CONFIG[nextStage];
    if (newTrust >= nextConfig.trustMin && newInteractions >= nextConfig.interactionsMin) {
      newStage = nextStage;
    }
  }

  // Check unlock conditions at bonding+
  const updates: Partial<PrisonRelationship> = {
    trust: newTrust,
    total_interactions: newInteractions,
    last_interaction: new Date(Date.now()),
  };

  if (newStage) updates.stage = newStage;

  // Unlock connection intros at bonding stage
  const effectiveStage = newStage || rel.stage;
  if (!rel.intro_unlocked && agent.connection_tier > 0 &&
      RELATIONSHIP_STAGES.indexOf(effectiveStage) >= RELATIONSHIP_STAGES.indexOf('bonding')) {
    updates.intro_unlocked = true;
  }
  if (!rel.skill_unlocked && agent.skill_teaches &&
      RELATIONSHIP_STAGES.indexOf(effectiveStage) >= RELATIONSHIP_STAGES.indexOf('building')) {
    updates.skill_unlocked = true;
  }
  if (!rel.crew_offered && agent.crew_potential &&
      RELATIONSHIP_STAGES.indexOf(effectiveStage) >= RELATIONSHIP_STAGES.indexOf('bonding')) {
    updates.crew_offered = true;
  }

  await PQ.updateRelationship(rel.id, updates);

  return { agentId: agent.id, trustDelta, newStage };
}

// ════════════════════════════════════════════════════════════
// 3. EVENT ENGINE
// ════════════════════════════════════════════════════════════

/**
 * Roll for a random event at a location during a time block.
 */
async function rollLocationEvent(
  inmate: PrisonInmate,
  facility: PrisonFacility,
  profile: FacilityProfile,
  location: PrisonLocation,
  gameDay: number,
): Promise<PrisonEvent | null> {
  const locConfig = LOCATION_CONFIG[location];
  const baseRisk = locConfig.riskLevel * profile.violence_base;

  // Protection reduces event chance
  const protectionMod = inmate.protection_level > 0
    ? (1 - PRISON_EVENT_WEIGHTS.protection_prevents_fight * (inmate.protection_level / 3))
    : 1.0;

  const eventRoll = Math.random();

  // Fight
  if (eventRoll < baseRisk * protectionMod * 0.5 && location !== 'library' && location !== 'chapel') {
    const involved = Math.random() < 0.3; // 30% chance player is directly involved
    const severity: EventSeverity = involved ? 'moderate' : 'minor';
    const desc = involved
      ? 'Got into a fight in the ' + location
      : 'Witnessed a fight in the ' + location;

    const ev = await PQ.recordEvent({
      inmate_id: inmate.id, facility_id: facility.id,
      event_type: involved ? 'fight' : 'fight',
      severity,
      description: desc,
      outcome: involved ? 'Took some hits. Incident on record.' : 'Kept your head down.',
      xp_gained: involved ? { fighting: 8, intimidation: 3 } : undefined,
      commissary_delta: involved ? -5 : 0,
    });

    if (involved) {
      await PQ.updateInmate(inmate.id, { incident_count: inmate.incident_count + 1 });
    }

    return { id: ev, inmate_id: inmate.id, facility_id: facility.id, event_type: 'fight', severity, description: desc, outcome: null, affected_relationships: null, xp_gained: null, commissary_delta: involved ? -5 : 0, created_at: new Date(Date.now()) };
  }

  // Shakedown (cell_block only, or random)
  if (location === 'cell_block' && Math.random() < profile.shakedown_chance * 0.15) {
    const hasContraband = inmate.phone_tier === 'smuggled';
    const found = hasContraband && Math.random() < 0.40;

    if (found) {
      const ev = await PQ.recordEvent({
        inmate_id: inmate.id, facility_id: facility.id,
        event_type: 'phone_confiscated', severity: 'major',
        description: 'Cell shakedown — smuggled phone found and confiscated!',
        outcome: 'Phone tier downgraded to payphone. Incident on record.',
      });
      await PQ.updateInmate(inmate.id, {
        phone_tier: 'payphone', sms_max: 3, sms_remaining: Math.min(inmate.sms_remaining, 3),
        incident_count: inmate.incident_count + 1,
      });
      return { id: ev, inmate_id: inmate.id, facility_id: facility.id, event_type: 'phone_confiscated', severity: 'major', description: 'Phone confiscated!', outcome: null, affected_relationships: null, xp_gained: null, commissary_delta: 0, created_at: new Date(Date.now()) };
    } else {
      const ev = await PQ.recordEvent({
        inmate_id: inmate.id, facility_id: facility.id,
        event_type: 'shakedown', severity: 'minor',
        description: 'Cell shakedown — nothing found.',
        outcome: 'Guards found nothing. Routine search.',
      });
      return { id: ev, inmate_id: inmate.id, facility_id: facility.id, event_type: 'shakedown', severity: 'minor', description: 'Cell shakedown — clean.', outcome: null, affected_relationships: null, xp_gained: null, commissary_delta: 0, created_at: new Date(Date.now()) };
    }
  }

  return null;
}

/**
 * Generate daily events that happen regardless of location choice.
 * Called once per game day.
 */
export async function generateDailyEvents(
  inmate: PrisonInmate,
  facility: PrisonFacility,
  gameDay: number,
  agents: PrisonAgent[],
): Promise<PrisonEvent[]> {
  const profile = FACILITY_PROFILES[facility.facility_type];
  const events: PrisonEvent[] = [];

  // Lockdown
  if (Math.random() < PRISON_EVENT_WEIGHTS.lockdown) {
    const id = await PQ.recordEvent({
      inmate_id: inmate.id, facility_id: facility.id,
      event_type: 'lockdown', severity: 'moderate',
      description: 'Facility on lockdown. No movement today.',
      outcome: 'All time blocks restricted to cell_block.',
      xp_gained: { patience: 5 },
    });
    events.push({ id, inmate_id: inmate.id, facility_id: facility.id, event_type: 'lockdown', severity: 'moderate', description: 'Lockdown', outcome: null, affected_relationships: null, xp_gained: null, commissary_delta: 0, created_at: new Date(Date.now()) });
  }

  // New inmate arrival (potential new relationship)
  if (Math.random() < PRISON_EVENT_WEIGHTS.new_inmate) {
    const id = await PQ.recordEvent({
      inmate_id: inmate.id, facility_id: facility.id,
      event_type: 'new_inmate_arrival', severity: 'minor',
      description: 'New inmate arrived on the block.',
    });
    events.push({ id, inmate_id: inmate.id, facility_id: facility.id, event_type: 'new_inmate_arrival', severity: 'minor', description: 'New arrival', outcome: null, affected_relationships: null, xp_gained: null, commissary_delta: 0, created_at: new Date(Date.now()) });
  }

  // Court bus encounter (county jail only)
  if (facility.facility_type === 'county_jail' && Math.random() < PRISON_EVENT_WEIGHTS.court_bus) {
    // Rare chance to meet a high-value federal detainee
    const isHighValue = Math.random() < 0.15; // 15% chance of meeting someone important
    const desc = isHighValue
      ? 'Court bus trip — sat next to a federal detainee with serious connections.'
      : 'Court bus trip — met some people heading to arraignment.';
    const id = await PQ.recordEvent({
      inmate_id: inmate.id, facility_id: facility.id,
      event_type: 'court_bus_encounter', severity: isHighValue ? 'moderate' : 'minor',
      description: desc,
      xp_gained: { networking: isHighValue ? 8 : 3 },
    });
    events.push({ id, inmate_id: inmate.id, facility_id: facility.id, event_type: 'court_bus_encounter', severity: isHighValue ? 'moderate' : 'minor', description: desc, outcome: null, affected_relationships: null, xp_gained: null, commissary_delta: 0, created_at: new Date(Date.now()) });
  }

  // Protection payment check
  if (inmate.protection_level > 0) {
    const weekDay = gameDay % 7;
    if (weekDay === 0) { // weekly payment
      const cost = inmate.protection_level === 1
        ? PRISON_ECONOMY.protection_cost.basic
        : PRISON_ECONOMY.protection_cost.connected;
      if (inmate.commissary_balance >= cost) {
        await PQ.updateInmate(inmate.id, {
          commissary_balance: inmate.commissary_balance - cost,
        });
        await PQ.recordTransaction({
          inmate_id: inmate.id, transaction_type: 'protection_payment',
          amount: cost, item: `protection_level_${inmate.protection_level}`,
        });
      } else {
        // Can't pay — lose protection
        await PQ.updateInmate(inmate.id, { protection_level: 0 });
        const id = await PQ.recordEvent({
          inmate_id: inmate.id, facility_id: facility.id,
          event_type: 'protection_failure', severity: 'major',
          description: "Can't afford protection payment. You're on your own now.",
        });
        events.push({ id, inmate_id: inmate.id, facility_id: facility.id, event_type: 'protection_failure', severity: 'major', description: 'Lost protection', outcome: null, affected_relationships: null, xp_gained: null, commissary_delta: 0, created_at: new Date(Date.now()) });
      }
    }
  }

  // Good behavior tracking
  if (inmate.incident_count === 0 || (gameDay - inmate.incident_count) > PRISON_EVENT_WEIGHTS.good_behavior_threshold) {
    await PQ.updateInmate(inmate.id, { good_behavior_days: inmate.good_behavior_days + 1 });
  }

  // Drug test (facilities with testing)
  if (facility.drug_testing && Math.random() < PRISON_EVENT_WEIGHTS.drug_test) {
    const id = await PQ.recordEvent({
      inmate_id: inmate.id, facility_id: facility.id,
      event_type: 'drug_test', severity: 'minor',
      description: 'Random drug test administered.',
      outcome: 'Clean.',
    });
    events.push({ id, inmate_id: inmate.id, facility_id: facility.id, event_type: 'drug_test', severity: 'minor', description: 'Drug test', outcome: null, affected_relationships: null, xp_gained: null, commissary_delta: 0, created_at: new Date(Date.now()) });
  }

  // Daily passive income (odd jobs, kitchen duty)
  const passiveIncome = PRISON_ECONOMY.daily_passive_income;

  // Good behavior bonus cigs
  const goodBehaviorBonus = (inmate.good_behavior_days > 0 && inmate.good_behavior_days % 5 === 0) ? 10 : 0;

  // SMS reset at start of day
  const phoneCfg = PRISON_ECONOMY.phone_tiers[inmate.phone_tier];
  await PQ.updateInmate(inmate.id, {
    sms_remaining: phoneCfg.sms_per_day,
    sms_max: phoneCfg.sms_per_day,
    total_days_served: inmate.total_days_served + 1,
    commissary_balance: inmate.commissary_balance + passiveIncome + goodBehaviorBonus,
  });

  return events;
}

// ════════════════════════════════════════════════════════════
// 4. PHONE ENGINE
// ════════════════════════════════════════════════════════════

export async function upgradePhoneTier(
  inmate: PrisonInmate,
  newTier: 'commissary' | 'smuggled',
  facility: PrisonFacility,
): Promise<{ success: boolean; reason?: string }> {
  const profile = FACILITY_PROFILES[facility.facility_type];

  if (newTier === 'smuggled') {
    const cost = Math.round(PRISON_ECONOMY.contraband_prices.smuggled_phone * profile.contraband_price_mult);
    if (inmate.commissary_balance < cost) {
      return { success: false, reason: `Need ${cost} cigs, have ${inmate.commissary_balance}` };
    }
    // Availability check
    if (Math.random() > profile.phone_smuggle_chance) {
      return { success: false, reason: 'No phones available right now. Try again later.' };
    }
    await PQ.updateInmate(inmate.id, {
      phone_tier: 'smuggled',
      sms_max: 999,
      sms_remaining: 999,
      commissary_balance: inmate.commissary_balance - cost,
    });
    await PQ.recordTransaction({
      inmate_id: inmate.id, transaction_type: 'phone_purchase',
      amount: cost, item: 'smuggled_phone',
    });
    return { success: true };
  }

  if (newTier === 'commissary') {
    const cost = PRISON_ECONOMY.phone_tiers.commissary.cost;
    if (inmate.commissary_balance < cost) {
      return { success: false, reason: `Need ${cost} cigs/day for commissary phone time` };
    }
    await PQ.updateInmate(inmate.id, {
      phone_tier: 'commissary',
      sms_max: PRISON_ECONOMY.phone_tiers.commissary.sms_per_day,
    });
    return { success: true };
  }

  return { success: false, reason: 'Invalid tier' };
}

export async function useSMS(inmate: PrisonInmate): Promise<{ allowed: boolean; remaining: number }> {
  if (inmate.sms_remaining <= 0) {
    return { allowed: false, remaining: 0 };
  }
  await PQ.updateInmate(inmate.id, { sms_remaining: inmate.sms_remaining - 1 });
  return { allowed: true, remaining: inmate.sms_remaining - 1 };
}

// ════════════════════════════════════════════════════════════
// 5. RELEASE ENGINE — Calculate "come out stronger" payoff
// ════════════════════════════════════════════════════════════

export interface ReleasePayoff {
  connections: Array<{
    city: string; drug: string | null; tier: number;
    agentName: string; relationshipStage: RelationshipStage;
  }>;
  crewRecruits: Array<{
    agentName: string; role: string; loyaltyBonus: number;
  }>;
  skills: Array<{
    skill: PrisonSkillName; level: number; outsideBenefit: string;
  }>;
  reputation: {
    streetRepBoost: number;
    heatReduction: number;
    prisonSurvivorBonus: boolean;
  };
  obligations: Array<{
    type: string; description: string;
  }>;
  totalDaysServed: number;
}

export async function calculateReleasePayoff(inmate: PrisonInmate): Promise<ReleasePayoff> {
  const relationships = await PQ.getRelationships(inmate.id);
  const skills = await PQ.getPlayerSkills(inmate.player_id);
  const agents: PrisonAgent[] = [];

  // Gather agent data for each relationship
  for (const rel of relationships) {
    const agent = await PQ.getPrisonAgent(rel.agent_id);
    if (agent) agents.push(agent);
  }

  // Connections earned
  const connections = relationships
    .filter(r => r.intro_unlocked)
    .map(r => {
      const agent = agents.find(a => a.id === r.agent_id);
      return {
        city: agent?.connection_city || 'unknown',
        drug: agent?.connection_drug || null,
        tier: agent?.connection_tier || 0,
        agentName: agent?.name || 'Unknown',
        relationshipStage: r.stage,
      };
    })
    .filter(c => c.tier > 0);

  // Crew recruits
  const crewRecruits = relationships
    .filter(r => r.crew_offered)
    .map(r => {
      const agent = agents.find(a => a.id === r.agent_id);
      const loyaltyBonus = RELATIONSHIP_STAGES.indexOf(r.stage) >= 4 ? 15 : 10;
      return {
        agentName: agent?.name || 'Unknown',
        role: agent?.crew_role || 'muscle',
        loyaltyBonus,
      };
    });

  // Skills
  const skillPayoff = skills
    .filter(s => s.level > 0)
    .map(s => ({
      skill: s.skill_name,
      level: s.level,
      outsideBenefit: `Level ${s.level} ${s.skill_name}`,
    }));

  // Reputation
  const daysServed = inmate.total_days_served;
  const streetRepBoost = Math.min(25, Math.floor(daysServed * 0.5)); // 0.5 rep per day, max 25
  const heatReduction = daysServed * 0.5; // from PRISON.release_heat_reduction_per_day

  // Obligations from shot-caller relationship
  const obligations: ReleasePayoff['obligations'] = [];
  if (inmate.is_shot_caller) {
    // Shot-callers leave with influence, not obligations
  } else {
    const shotCallerRels = relationships.filter(r => {
      const agent = agents.find(a => a.id === r.agent_id);
      return agent?.role === 'shot_caller' && RELATIONSHIP_STAGES.indexOf(r.stage) >= 3;
    });
    if (shotCallerRels.length > 0 && Math.random() < SHOT_CALLER.obligations_on_release.favor_chance) {
      const favorType = SHOT_CALLER.obligations_on_release.favor_types[
        Math.floor(Math.random() * SHOT_CALLER.obligations_on_release.favor_types.length)
      ];
      obligations.push({
        type: favorType,
        description: `Shot-caller expects you to ${favorType.replace(/_/g, ' ')} when you get out.`,
      });
    }
  }

  return {
    connections,
    crewRecruits,
    skills: skillPayoff,
    reputation: {
      streetRepBoost,
      heatReduction,
      prisonSurvivorBonus: daysServed >= 14,
    },
    obligations,
    totalDaysServed: daysServed,
  };
}

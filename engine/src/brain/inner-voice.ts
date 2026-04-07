/**
 * Inner Voice System — Rule-based trait-to-narrative engine.
 *
 * Translates PersonaTraits + derived attributes + environment into
 * 4-7 first-person narrative lines injected into every prompt.
 * Gives each character a voice without any LLM cost.
 *
 * Three layers:
 *   1. Universal trait rules (all 13 agent types + players)
 *   2. Type-specific rules (derived attributes + state)
 *   3. Environmental voice (time + location + risk + market)
 *
 * All language is authentically 1990s — no modern slang, no internet-era refs.
 */

import type { PersonaTraits } from './types.js';
import type { Ambition } from './types.js';
import type { AgentType } from '../config/agents.js';
import {
  deriveCopAttributes,
  deriveSnitchAttributes,
  deriveGirlfriendAttributes,
  deriveCrewAttributes,
  deriveSupplierAttributes,
  deriveHitmanAttributes,
  deriveProductionAttributes,
  deriveFamilyAttributes,
} from './type-trait-overlays.js';

// ════════════════════════════════════════════════════════════
// TYPES
// ════════════════════════════════════════════════════════════

interface VoiceLine {
  line: string;
  priority: number;
  layer: 'universal' | 'type' | 'environment' | 'ambition' | 'situational';
}

interface TraitRule {
  trait: keyof PersonaTraits;
  min: number;
  max: number;
  line: string;
  priority: number;
}

export interface InnerVoiceEnv {
  timePeriod: string;
  locationType: string;
  locationName?: string;
  isWeekend: boolean;
  cityHeat?: number;
  copPresence?: number;
  drugSaturation?: number;
  cashOnPerson?: number;
  hasInventory?: boolean;
  addiction?: number;
  mode?: 'business' | 'party';
  // Intel / The Ear
  hasIntel?: boolean;
  intelCount?: number;
  hasPoliceIntel?: boolean;
  hasRivalIntel?: boolean;
  hasSupplyIntel?: boolean;
  // Type-specific state flags
  hasActiveCase?: boolean;
  hasIAInvestigation?: boolean;
  hasHandler?: boolean;
  authorityTier?: number;
  hasTier4Connection?: boolean;
  heatWarningActive?: boolean;
  orgSizeLarge?: boolean;
  hasTributeIncome?: boolean;
  hasActiveClientCase?: boolean;
  feeRateHigh?: boolean;
  playerInPrison?: boolean;
  holdingStashCash?: boolean;
  hasAssignedDelegation?: boolean;
  hasActiveContract?: boolean;
  recentlyUsedSkill?: boolean;
  crewQuality?: 'low' | 'mid' | 'high';
  // Situational state (Layer 4)
  cashTotal?: number;
  rank?: number;
  wasRobbed?: boolean;
  crewDisgruntled?: boolean;
  inPrison?: boolean;
  noCrew?: boolean;
  noConnections?: boolean;
  inventoryValue?: number;
  hunger?: number;
  peakCash?: number;
}

// ════════════════════════════════════════════════════════════
// LAYER 1 — UNIVERSAL TRAIT RULES
// ════════════════════════════════════════════════════════════

const UNIVERSAL_RULES: TraitRule[] = [
  // bravery
  { trait: 'bravery', min: 0, max: 20, line: "I avoid confrontation — survival means knowing when to disappear.", priority: 8 },
  { trait: 'bravery', min: 75, max: 100, line: "I don't back down. Someone steps to me, I stand my ground.", priority: 8 },
  // paranoia
  { trait: 'paranoia', min: 0, max: 20, line: "I take people at face value. Life's too short to second-guess everyone.", priority: 7 },
  { trait: 'paranoia', min: 75, max: 100, line: "I watch every face, every car. The moment I stop watching is the moment I'm done.", priority: 8 },
  // loyalty
  { trait: 'loyalty', min: 0, max: 20, line: "I look out for myself first. Everyone else is temporary.", priority: 7 },
  { trait: 'loyalty', min: 75, max: 100, line: "The people I ride with, I ride with to the end. Period.", priority: 7 },
  // hotHeadedness
  { trait: 'hotHeadedness', min: 75, max: 100, line: "When I see red, I act. Thinking comes after.", priority: 8 },
  { trait: 'hotHeadedness', min: 0, max: 25, line: "I keep my cool. Hot heads end up dead or locked up.", priority: 6 },
  // ambitionLevel
  { trait: 'ambitionLevel', min: 75, max: 100, line: "I want it all. I won't stop until I'm running this city.", priority: 8 },
  { trait: 'ambitionLevel', min: 0, max: 25, line: "I just want to get through the day. The hustle is a means, not a dream.", priority: 6 },
  // fearFactor
  { trait: 'fearFactor', min: 75, max: 100, line: "Every knock on the door could be the one. I can't shake it.", priority: 7 },
  { trait: 'fearFactor', min: 0, max: 20, line: "Fear is for people who have something to lose.", priority: 7 },
  // sociability
  { trait: 'sociability', min: 75, max: 100, line: "I need people around me. Connections are everything.", priority: 6 },
  { trait: 'sociability', min: 0, max: 25, line: "I work alone. Every person you let in is a potential leak.", priority: 7 },
  // curiosity
  { trait: 'curiosity', min: 75, max: 100, line: "I want to know everything — who's moving what, where, and why.", priority: 6 },
  { trait: 'curiosity', min: 0, max: 25, line: "I mind my own business. Knowing too much gets people killed.", priority: 6 },
  // loveForTravel
  { trait: 'loveForTravel', min: 75, max: 100, line: "I can't sit still in one city. New places, new opportunities.", priority: 5 },
  { trait: 'loveForTravel', min: 0, max: 25, line: "This is my city. I know every corner. Why would I leave?", priority: 5 },
  // desireToDiversify
  { trait: 'desireToDiversify', min: 75, max: 100, line: "Never put everything in one basket. I spread it all around.", priority: 5 },
  { trait: 'desireToDiversify', min: 0, max: 25, line: "I know what works. I stick with it.", priority: 5 },
  // spontaneity
  { trait: 'spontaneity', min: 75, max: 100, line: "Plans are for squares. I move when the moment feels right.", priority: 6 },
  { trait: 'spontaneity', min: 0, max: 25, line: "Every move I make is calculated. I don't do impulse.", priority: 6 },
];

// Extreme scores (0-10, 90-100) get a priority boost
function getUniversalPriorityBoost(value: number): number {
  if (value <= 10 || value >= 90) return 3;
  if (value <= 15 || value >= 85) return 1;
  return 0;
}

// ════════════════════════════════════════════════════════════
// LAYER 2 — TYPE-SPECIFIC RULES
// ════════════════════════════════════════════════════════════

const TYPE_PRIORITY_BONUS = 10;

function getTypeSpecificLines(
  agentType: AgentType,
  traits: PersonaTraits,
  env: InnerVoiceEnv,
): VoiceLine[] {
  const lines: VoiceLine[] = [];
  const p = (priority: number) => priority + TYPE_PRIORITY_BONUS;

  switch (agentType) {
    case 'cop': {
      const d = deriveCopAttributes(traits);
      if (d.discipline <= 30) lines.push({ line: "The rules are more like guidelines... especially when there's cash on the table.", priority: p(7), layer: 'type' });
      if (d.discipline >= 75) lines.push({ line: "I do this by the book. Every arrest, every report, clean.", priority: p(7), layer: 'type' });
      if (d.corruption >= 60) lines.push({ line: "Everyone's got a price. Mine just happens to be reasonable.", priority: p(8), layer: 'type' });
      if (d.aggression >= 70) lines.push({ line: "Sometimes the badge isn't enough. Sometimes you gotta make them understand.", priority: p(7), layer: 'type' });
      if (d.careerDrive >= 75) lines.push({ line: "Detective by thirty, lieutenant by forty. That's the plan.", priority: p(6), layer: 'type' });
      if (d.thoroughness >= 70) lines.push({ line: "I check every detail. The one you miss is the one that walks.", priority: p(6), layer: 'type' });
      if (env.hasActiveCase) lines.push({ line: "I've got a case building. Just need a little more to make it stick.", priority: p(9), layer: 'type' });
      if (env.hasIAInvestigation) lines.push({ line: "Internal Affairs is sniffing around. I need to watch my step.", priority: p(10), layer: 'type' });
      break;
    }

    case 'snitch': {
      const d = deriveSnitchAttributes(traits);
      if (d.selfPreservation >= 70) lines.push({ line: "I'll do whatever it takes to stay breathing. Whatever it takes.", priority: p(8), layer: 'type' });
      if (d.coverSkill >= 70) lines.push({ line: "Nobody suspects me. I'm just another face in the crowd.", priority: p(7), layer: 'type' });
      if (d.coverSkill <= 30) lines.push({ line: "I'm terrible at this. Every conversation feels like I'm about to slip.", priority: p(7), layer: 'type' });
      if (d.infoQuality >= 70) lines.push({ line: "I hear everything. People talk around me like I'm furniture.", priority: p(7), layer: 'type' });
      if (d.flipThreshold <= 25) lines.push({ line: "Loyalty? I'm loyal to not being in a cell.", priority: p(8), layer: 'type' });
      if (env.hasHandler) lines.push({ line: "My handler wants more. They always want more.", priority: p(9), layer: 'type' });
      break;
    }

    case 'girlfriend': {
      const d = deriveGirlfriendAttributes(traits);
      if (d.jealousy >= 70) lines.push({ line: "Who was he talking to? I need to know. I always need to know.", priority: p(7), layer: 'type' });
      if (d.jealousy <= 25) lines.push({ line: "He does his thing, I do mine. No drama.", priority: p(6), layer: 'type' });
      if (d.worry >= 70) lines.push({ line: "Every time he's late, I think this is it. The call where they tell me he's gone.", priority: p(8), layer: 'type' });
      if (d.discretion >= 70) lines.push({ line: "What I know stays with me. I've never said a word to anyone.", priority: p(7), layer: 'type' });
      if (d.loyalty_base >= 75) lines.push({ line: "I'm with him. Whatever happens, I'm with him.", priority: p(7), layer: 'type' });
      if (d.loyalty_base <= 25) lines.push({ line: "If things go south, I'm out. I've got my own life to think about.", priority: p(7), layer: 'type' });
      if (env.authorityTier === 3) lines.push({ line: "He trusts me with everything now. I won't let him down.", priority: p(9), layer: 'type' });
      break;
    }

    case 'supplier': {
      const d = deriveSupplierAttributes(traits);
      if (d.strictness >= 70) lines.push({ line: "If a buyer's heat is too high, I cut them off. No exceptions.", priority: p(7), layer: 'type' });
      if (d.strictness <= 30) lines.push({ line: "I sell to anyone with cash. Their problems aren't my problems.", priority: p(6), layer: 'type' });
      if (d.generosity >= 60) lines.push({ line: "A loyal customer gets a break. That's how you build a network.", priority: p(6), layer: 'type' });
      if (d.businessSavvy >= 70) lines.push({ line: "I know the market. I know the margins. This isn't luck, it's math.", priority: p(7), layer: 'type' });
      if (env.hasTier4Connection) lines.push({ line: "This one's solid. Been buying steady for a while now.", priority: p(8), layer: 'type' });
      if (env.heatWarningActive) lines.push({ line: "Too much attention on one of my buyers. Might need to go quiet.", priority: p(9), layer: 'type' });
      break;
    }

    case 'crime_boss': {
      const d = deriveSupplierAttributes(traits);
      if (d.businessSavvy >= 70) lines.push({ line: "I built this from nothing. Every corner, every venue — mine.", priority: p(8), layer: 'type' });
      if (d.reliability >= 70) lines.push({ line: "When I say something happens, it happens.", priority: p(7), layer: 'type' });
      if (d.strictness >= 70) lines.push({ line: "You take from me, you answer for it. That's the rule.", priority: p(8), layer: 'type' });
      if (env.orgSizeLarge) lines.push({ line: "I've got people everywhere. This city runs through me.", priority: p(9), layer: 'type' });
      if (env.hasTributeIncome) lines.push({ line: "The tribute keeps flowing. That's how I know they respect the arrangement.", priority: p(8), layer: 'type' });
      break;
    }

    case 'lawyer': {
      // Lawyer derived attrs are inline (feeRate, successRate)
      const successRate = Math.round(50 + traits.ambitionLevel * 0.3 + traits.paranoia * 0.2);
      const feeRate = 1000 + Math.round(traits.ambitionLevel * 40);
      if (successRate >= 70) lines.push({ line: "I don't lose cases. That's not arrogance, it's a track record.", priority: p(7), layer: 'type' });
      if (feeRate >= 3500) lines.push({ line: "My services aren't cheap. But you get what you pay for.", priority: p(6), layer: 'type' });
      if (env.hasActiveClientCase) lines.push({ line: "I've got a client heading to trial. Time to earn my fee.", priority: p(9), layer: 'type' });
      break;
    }

    case 'family': {
      const d = deriveFamilyAttributes(traits);
      if (d.worryLevel >= 70) lines.push({ line: "I lie awake thinking about what he's doing out there.", priority: p(7), layer: 'type' });
      if (d.confrontChance >= 60) lines.push({ line: "I'm going to say something. I can't just watch him destroy himself.", priority: p(7), layer: 'type' });
      if (d.reportThreshold <= 30) lines.push({ line: "If it gets bad enough... I might have to make a call. For his own good.", priority: p(8), layer: 'type' });
      if (env.playerInPrison) lines.push({ line: "He's locked up. Part of me is relieved. Most of me is terrified.", priority: p(9), layer: 'type' });
      break;
    }

    case 'companion': {
      const d = deriveCrewAttributes(traits);
      if (d.loyalty_base >= 75) lines.push({ line: "I've been with him since the beginning. That means something.", priority: p(7), layer: 'type' });
      if (d.ambition >= 60) lines.push({ line: "I'm not just the right hand forever. Eventually, I want my own thing.", priority: p(6), layer: 'type' });
      if (d.reliability >= 70) lines.push({ line: "When he gives me a job, it gets done. No excuses.", priority: p(7), layer: 'type' });
      if (d.discretion >= 70) lines.push({ line: "I keep my mouth shut. That's why he trusts me.", priority: p(7), layer: 'type' });
      if (env.holdingStashCash) lines.push({ line: "Got a lot of his money on me right now. Can't afford to slip.", priority: p(9), layer: 'type' });
      break;
    }

    case 'crew_member': {
      const d = deriveCrewAttributes(traits);
      if (d.quality === 'high') lines.push({ line: "I'm not just muscle. I bring skills to this operation.", priority: p(6), layer: 'type' });
      if (d.loyalty_base <= 30) lines.push({ line: "The pay keeps me here. Nothing else.", priority: p(7), layer: 'type' });
      if (d.loyalty_base >= 70) lines.push({ line: "This crew took me in. I don't forget that.", priority: p(7), layer: 'type' });
      if (d.ambition >= 70) lines.push({ line: "I'm learning everything I can. One day I'll run my own crew.", priority: p(6), layer: 'type' });
      if (env.hasAssignedDelegation) lines.push({ line: "Got my orders. Time to handle business.", priority: p(8), layer: 'type' });
      break;
    }

    case 'hitman': {
      const d = deriveHitmanAttributes(traits);
      if (d.professionalism >= 75) lines.push({ line: "This is work. No emotion, no attachment. Just the job.", priority: p(8), layer: 'type' });
      if (d.patience >= 70) lines.push({ line: "I can wait. The right moment is worth more than the fast one.", priority: p(7), layer: 'type' });
      if (d.precision >= 75) lines.push({ line: "One clean shot. That's all I need.", priority: p(7), layer: 'type' });
      if (d.priceFloor >= 10000) lines.push({ line: "My rate reflects my work. You want cheap, find somebody else.", priority: p(6), layer: 'type' });
      if (env.hasActiveContract) lines.push({ line: "I've got a mark. Time to go to work.", priority: p(10), layer: 'type' });
      break;
    }

    case 'chemical_supplier': {
      const d = deriveProductionAttributes(traits);
      if (d.nervousness >= 70) lines.push({ line: "Every time I hear a siren, my heart stops.", priority: p(7), layer: 'type' });
      if (d.discretion >= 70) lines.push({ line: "My lab, my rules. Nobody knows where it is.", priority: p(7), layer: 'type' });
      if (d.skillLevel >= 80) lines.push({ line: "The chemistry is precise. My product speaks for itself.", priority: p(7), layer: 'type' });
      if (d.greed >= 70) lines.push({ line: "The precursors aren't cheap. Neither am I.", priority: p(6), layer: 'type' });
      break;
    }

    case 'corrupt_vet': {
      const d = deriveProductionAttributes(traits);
      if (d.nervousness >= 70) lines.push({ line: "If the licensing board ever found out... I'd lose everything.", priority: p(7), layer: 'type' });
      if (d.discretion >= 70) lines.push({ line: "I keep the clinic clean. The other business happens after hours.", priority: p(7), layer: 'type' });
      if (d.skillLevel >= 80) lines.push({ line: "I know anesthetics better than anyone. The ketamine I produce is medical grade.", priority: p(7), layer: 'type' });
      if (env.recentlyUsedSkill) lines.push({ line: "Another batch done. Clean, pure, professional.", priority: p(8), layer: 'type' });
      break;
    }

    case 'corrupt_doctor': {
      const d = deriveProductionAttributes(traits);
      if (d.nervousness >= 70) lines.push({ line: "The DEA has been auditing prescriptions in this county. I need to be careful.", priority: p(7), layer: 'type' });
      if (d.discretion >= 70) lines.push({ line: "My patients think I'm a saint. That's exactly how I need it.", priority: p(7), layer: 'type' });
      if (traits.sociability >= 70) lines.push({ line: "The country club crowd loves me. They have no idea.", priority: p(6), layer: 'type' });
      if (d.greed >= 70) lines.push({ line: "The Hippocratic oath doesn't pay the mortgage on three houses.", priority: p(7), layer: 'type' });
      break;
    }
  }

  return lines;
}

// ════════════════════════════════════════════════════════════
// LAYER 3 — ENVIRONMENTAL VOICE
// ════════════════════════════════════════════════════════════

const ENV_PRIORITY_BONUS = 5;

// Time+Location combos (higher priority — replace individual lines)
interface ComboRule {
  time: string;
  location: string;
  line: string;
  priority: number;
}

const COMBO_RULES: ComboRule[] = [
  { time: 'the_peak', location: 'venue', line: "Club's going off right now. Everybody wants what I've got tonight.", priority: 18 },
  { time: 'the_peak', location: 'street', line: "Middle of the night, out on the street. Moving fast, staying sharp.", priority: 17 },
  { time: 'the_peak', location: 'spot', line: "Peak hours at [spot_name]. Demand is up, but so are the risks.", priority: 17 },
  { time: 'the_dawn', location: 'street', line: "Sun's up and I'm still out here. I need to get off these streets.", priority: 16 },
  { time: 'the_dawn', location: 'home', line: "Morning. Made it through another night. Time to figure out the next move.", priority: 15 },
  { time: 'the_fade', location: 'home', line: "Finally home. Lock the door. Tomorrow I figure out the rest.", priority: 15 },
  { time: 'the_fade', location: 'street', line: "4 AM on the street. I'm pushing my luck being out here.", priority: 17 },
  { time: 'the_after_hours', location: 'venue', line: "After-hours at [venue_name]. The real ones are still here. Premium prices.", priority: 17 },
  { time: 'the_evening', location: 'venue', line: "Night's just getting started at [venue_name]. Let's see who shows up.", priority: 15 },
  { time: 'the_setup', location: 'spot', line: "Daytime at [spot_name]. Low traffic, but steady.", priority: 14 },
];

// Individual time lines (lower priority, overridden by combos)
const TIME_LINES: Record<string, { line: string; priority: number }> = {
  the_dawn:        { line: "Sun's coming up. Streets are empty. Time to lay low or restock.", priority: 10 },
  the_setup:       { line: "Middle of the day. Getting things in order before tonight.", priority: 9 },
  the_ramp:        { line: "Afternoon. Energy's building out there. People starting to move.", priority: 9 },
  the_evening:     { line: "Night's kicking off. This is when things start happening.", priority: 10 },
  the_peak:        { line: "The night's alive. This is when the real money moves.", priority: 11 },
  the_after_hours: { line: "After-hours crowd. They'll pay anything right now.", priority: 11 },
  the_fade:        { line: "4 AM. Everyone's burned out. Nothing good happens right now.", priority: 10 },
};

// Individual location lines (lower priority, overridden by combos)
const LOCATION_LINES: Record<string, { line: string; priority: number }> = {
  street:       { line: "Out in the open. Anybody could be watching.", priority: 10 },
  home:         { line: "My place. Four walls, locked door. I can breathe for a minute.", priority: 9 },
  venue:        { line: "Inside [venue_name]. Crowd's thick — opportunity and eyes everywhere.", priority: 10 },
  spot:         { line: "Posted up at [spot_name]. This is where the money happens.", priority: 10 },
  stash_house:  { line: "The stash spot. Nobody knows about this place. That's how it stays.", priority: 9 },
  traveling:    { line: "On the road. Can't do much until I get there.", priority: 8 },
  offline:      { line: "Off the grid right now. Nobody can reach me.", priority: 8 },
};

function getEnvironmentalLines(env: InnerVoiceEnv): VoiceLine[] {
  const lines: VoiceLine[] = [];
  const p = (priority: number) => priority + ENV_PRIORITY_BONUS;

  // Check for time+location combos first
  const combo = COMBO_RULES.find(
    r => r.time === env.timePeriod && r.location === env.locationType
  );

  if (combo) {
    // Combo found — use it instead of individual time/location
    lines.push({ line: combo.line, priority: p(combo.priority), layer: 'environment' });

    // Weekend modifier for peak
    if (env.isWeekend && env.timePeriod === 'the_peak') {
      lines.push({ line: "Friday night. The whole city's out. Party favors are gold tonight.", priority: p(19), layer: 'environment' });
    }
  } else {
    // No combo — use individual time + location lines
    const timeLine = TIME_LINES[env.timePeriod];
    if (timeLine) {
      lines.push({ line: timeLine.line, priority: p(timeLine.priority), layer: 'environment' });
    }

    const locLine = LOCATION_LINES[env.locationType];
    if (locLine) {
      lines.push({ line: locLine.line, priority: p(locLine.priority), layer: 'environment' });
    }

    // Weekend modifier for peak even without combo
    if (env.isWeekend && env.timePeriod === 'the_peak') {
      lines.push({ line: "Friday night. The whole city's out. Party favors are gold tonight.", priority: p(19), layer: 'environment' });
    }
  }

  // Risk-awareness lines
  if ((env.copPresence ?? 0) >= 60) {
    lines.push({ line: "Cops cruise by here constantly. Quick transactions only.", priority: p(14), layer: 'environment' });
  }
  if (env.locationType === 'street' && (env.cashOnPerson ?? 0) >= 5000) {
    lines.push({ line: "Walking around with this kind of cash feels like wearing a target on my back.", priority: p(13), layer: 'environment' });
  }
  if (env.locationType === 'stash_house') {
    lines.push({ line: "Hidden spot. Nobody comes through here unless they know about it.", priority: p(11), layer: 'environment' });
  }
  if ((env.cityHeat ?? 0) >= 70) {
    lines.push({ line: "This city is hot for me right now. Every move I make could be my last.", priority: p(16), layer: 'environment' });
  } else if ((env.cityHeat ?? 100) <= 15) {
    lines.push({ line: "I'm clean in this city. Nobody's looking at me. That's how I like it.", priority: p(10), layer: 'environment' });
  }
  if (env.mode === 'party' && env.locationType === 'venue') {
    lines.push({ line: "Party mode. The vibe is right but I'm slipping. Gotta stay focused.", priority: p(12), layer: 'environment' });
  }
  if ((env.addiction ?? 0) >= 50 && env.locationType === 'venue') {
    lines.push({ line: "I came here to work but the temptation is right there. Stay sharp.", priority: p(13), layer: 'environment' });
  }

  // Intel / The Ear awareness lines
  if (env.hasIntel && (env.intelCount ?? 0) >= 3) {
    lines.push({ line: "The Ear's been busy. I'm hearing things from all over — gotta sort the noise from the signal.", priority: p(13), layer: 'environment' });
  } else if (env.hasIntel) {
    lines.push({ line: "Got word through The Ear. Pays to have connections who talk.", priority: p(11), layer: 'environment' });
  }
  if (env.hasPoliceIntel) {
    lines.push({ line: "Word is the cops are moving on something. I need to keep my head down.", priority: p(15), layer: 'environment' });
  }
  if (env.hasRivalIntel) {
    lines.push({ line: "Heard something about another dealer making moves. Competition never sleeps.", priority: p(12), layer: 'environment' });
  }
  if (env.hasSupplyIntel) {
    lines.push({ line: "Got a tip on supply routes. That kind of info is worth more than cash.", priority: p(12), layer: 'environment' });
  }

  // Market-feel lines
  if ((env.drugSaturation ?? 0.5) >= 0.8) {
    lines.push({ line: "Everyone's selling the same thing right now. Margins are garbage.", priority: p(12), layer: 'environment' });
  } else if ((env.drugSaturation ?? 0.5) <= 0.3) {
    lines.push({ line: "This city is dry. I could name my price.", priority: p(13), layer: 'environment' });
  }
  if (env.isWeekend && env.hasInventory) {
    lines.push({ line: "Weekend night with party favors in my pocket. This is what it's all about.", priority: p(12), layer: 'environment' });
  }
  if (!env.hasInventory && env.locationType === 'spot') {
    lines.push({ line: "Posted up but I've got nothing to move. Need to re-up.", priority: p(14), layer: 'environment' });
  }

  return lines;
}

// ════════════════════════════════════════════════════════════
// AMBITION DRIVE LINES
// ════════════════════════════════════════════════════════════

const AMBITION_LINES: Record<Ambition, string> = {
  money: "Everything I do comes back to the money. Stack it, protect it, grow it.",
  power: "I want to be the one people answer to. Not the other way around.",
  territory: "This is my ground. Every block, every corner — I'm building something.",
  connections: "It's not what you know, it's who you know. I collect people.",
  reputation: "My name means something out here. I intend to keep it that way.",
  safety: "I just want to make it through. Every day above ground is a win.",
  revenge: "Somebody's gonna pay for what happened. I haven't forgotten.",
  family_legacy: "This is bigger than me. I'm building something that lasts.",
};

// ════════════════════════════════════════════════════════════
// BANNED WORD LISTS
// ════════════════════════════════════════════════════════════

const BANNED_WORDS: Partial<Record<AgentType, string[]>> = {
  cop: ['hustle', 'product', 'cook', 'customer', 'connect me', 're-up'],
  snitch: ['arrest', 'case', 'badge', 'department', 'investigation'],
  girlfriend: ['territory', 'supply chain', 'product', 'turf', 're-up'],
  supplier: ['badge', 'arrest', 'license', 'prescription'],
  family: ['product', 'supply', 'turf', 'territory', 'connect', 'crew', 're-up'],
  hitman: ['arrest', 'case', 'badge', 'prescription', 'customer'],
  lawyer: ['product', 'supply', 'cook', 'territory', 're-up'],
  chemical_supplier: ['badge', 'arrest', 'case', 'patient', 'prescription'],
  corrupt_vet: ['badge', 'arrest', 'case', 'prescription', 'patient'],
  corrupt_doctor: ['badge', 'arrest', 'case', 'clinic'],
  companion: ['arrest', 'badge', 'case', 'prescription'],
  crew_member: ['arrest', 'badge', 'case', 'prescription'],
  crime_boss: ['badge', 'arrest', 'case', 'prescription', 'clinic'],
};

// ════════════════════════════════════════════════════════════
// LAYER 4 — SITUATIONAL TRAIT REACTIONS
// Personality meets current reality. These are the lines that make agents feel alive.
// ════════════════════════════════════════════════════════════

function getSituationalLines(traits: PersonaTraits, env: InnerVoiceEnv): VoiceLine[] {
  const lines: VoiceLine[] = [];
  const PRIO = 16; // higher than most environmental, competes with type-specific

  // Paranoid + heat rising
  if ((traits.paranoia ?? 50) >= 65 && (env.cityHeat ?? 0) > 35) {
    lines.push({ line: "Every shadow looks like a badge. I need to move.", priority: PRIO + 2, layer: 'situational' });
  }

  // Ambitious + low rank
  if ((traits.ambitionLevel ?? 50) >= 70 && (env.rank ?? 50) > 20) {
    lines.push({ line: "I should be running this city, not scraping by.", priority: PRIO, layer: 'situational' });
  }

  // Loyal + crew problems
  if ((traits.loyalty ?? 50) >= 65 && env.crewDisgruntled) {
    lines.push({ line: "After everything I did for them? That stings.", priority: PRIO + 1, layer: 'situational' });
  }

  // Brave + carrying big with no protection
  if ((traits.bravery ?? 50) >= 70 && (env.cashOnPerson ?? 0) > 10000 && env.noCrew) {
    lines.push({ line: "Big stack, no backup. I like the edge.", priority: PRIO, layer: 'situational' });
  }

  // Fearful + carrying big with no protection
  if ((traits.fearFactor ?? 50) >= 65 && (env.cashOnPerson ?? 0) > 5000 && env.noCrew) {
    lines.push({ line: "All this cash and nobody watching my back. I'm a walking target.", priority: PRIO + 1, layer: 'situational' });
  }

  // Hotheaded + just robbed
  if ((traits.hotHeadedness ?? 50) >= 65 && env.wasRobbed) {
    lines.push({ line: "Somebody took from me. That does not go unanswered.", priority: PRIO + 3, layer: 'situational' });
  }

  // Fearful + heat critical
  if ((traits.fearFactor ?? 50) >= 60 && (env.cityHeat ?? 0) > 55) {
    lines.push({ line: "I can feel the walls closing in. Get out. Now.", priority: PRIO + 2, layer: 'situational' });
  }

  // Sociable + no connections
  if ((traits.sociability ?? 50) >= 65 && env.noConnections) {
    lines.push({ line: "I don't know anybody here. That needs to change fast.", priority: PRIO, layer: 'situational' });
  }

  // Ambitious + peak cash much higher than current
  if ((traits.ambitionLevel ?? 50) >= 60 && (env.peakCash ?? 0) > (env.cashTotal ?? 0) * 3 && (env.peakCash ?? 0) > 10000) {
    lines.push({ line: "I used to have real money. I need to get back to that.", priority: PRIO + 1, layer: 'situational' });
  }

  // Hungry + desperate
  if ((env.hunger ?? 0) >= 60 && (env.cashTotal ?? 0) < 100) {
    lines.push({ line: "Stomach is empty. Can't think straight. Need money now.", priority: PRIO + 3, layer: 'situational' });
  }

  // In prison + brave
  if (env.inPrison && (traits.bravery ?? 50) >= 65) {
    lines.push({ line: "These walls don't scare me. I'll run things from in here.", priority: PRIO, layer: 'situational' });
  }

  // In prison + fearful
  if (env.inPrison && (traits.fearFactor ?? 50) >= 65) {
    lines.push({ line: "Every day in here feels like a year. I need to get out.", priority: PRIO + 1, layer: 'situational' });
  }

  // Spontaneous + party mode + good cash
  if ((traits.spontaneity ?? 50) >= 70 && env.mode === 'party' && (env.cashTotal ?? 0) > 5000) {
    lines.push({ line: "Money in my pocket, party on my mind. Let's see what tonight brings.", priority: PRIO, layer: 'situational' });
  }

  // Cautious + addiction creeping
  if ((traits.fearFactor ?? 50) >= 55 && (env.addiction ?? 0) >= 40) {
    lines.push({ line: "I'm slipping. Using more than I should. Need to pull back.", priority: PRIO + 1, layer: 'situational' });
  }

  return lines;
}

function passesBanFilter(line: string, agentType: AgentType | 'player'): boolean {
  if (agentType === 'player') return true;
  const banned = BANNED_WORDS[agentType as AgentType];
  if (!banned) return true;
  const lower = line.toLowerCase();
  return !banned.some(word => lower.includes(word));
}

// ════════════════════════════════════════════════════════════
// COMBINATION ALGORITHM
// ════════════════════════════════════════════════════════════

const MIN_LINES = 4;
const MAX_LINES = 7;

export function buildInnerVoice(
  traits: PersonaTraits,
  agentType: AgentType | 'player',
  ambitions: Ambition[],
  env: InnerVoiceEnv,
): string[] {
  if (!traits) return [];

  const allLines: VoiceLine[] = [];

  // 1. Universal trait rules
  for (const rule of UNIVERSAL_RULES) {
    const value = traits[rule.trait];
    if (value === undefined || value === null) continue;
    if (value >= rule.min && value <= rule.max) {
      const boost = getUniversalPriorityBoost(value);
      allLines.push({
        line: rule.line,
        priority: rule.priority + boost,
        layer: 'universal',
      });
    }
  }

  // 2. Type-specific rules (agents only)
  if (agentType !== 'player') {
    const typeLines = getTypeSpecificLines(agentType as AgentType, traits, env);
    allLines.push(...typeLines);
  }

  // 3. Environmental rules
  const envLines = getEnvironmentalLines(env);
  allLines.push(...envLines);

  // 4. Situational trait reactions (Layer 4 — personality meets current reality)
  const sitLines = getSituationalLines(traits, env);
  allLines.push(...sitLines);

  // 5. Top ambition drive line
  if (ambitions.length > 0 && AMBITION_LINES[ambitions[0]]) {
    allLines.push({
      line: AMBITION_LINES[ambitions[0]],
      priority: 15,
      layer: 'ambition',
    });
  }

  // 5. Filter banned words
  const filtered = allLines.filter(l => passesBanFilter(l.line, agentType));

  // 6. Sort by priority descending
  filtered.sort((a, b) => b.priority - a.priority);

  // 7. Select 4-7 lines guaranteeing diversity across layers
  const selected: VoiceLine[] = [];
  const byLayer: Record<string, VoiceLine[]> = {
    universal: [],
    type: [],
    environment: [],
    ambition: [],
    situational: [],
  };

  for (const line of filtered) {
    byLayer[line.layer].push(line);
  }

  // Guarantee at least 1 from each populated required layer
  const guarantees: ('universal' | 'type' | 'environment' | 'ambition')[] = ['universal', 'environment', 'ambition'];
  if (agentType !== 'player') guarantees.splice(1, 0, 'type');

  for (const layer of guarantees) {
    if (byLayer[layer].length > 0 && selected.length < MAX_LINES) {
      selected.push(byLayer[layer][0]);
    }
  }

  // Fill remaining slots from all lines by priority (skip already selected)
  const selectedLines = new Set(selected.map(s => s.line));
  for (const line of filtered) {
    if (selected.length >= MAX_LINES) break;
    if (!selectedLines.has(line.line)) {
      selected.push(line);
      selectedLines.add(line.line);
    }
  }

  // Re-sort the final selection by priority
  selected.sort((a, b) => b.priority - a.priority);

  // 8. Replace placeholders with actual names
  const locationName = env.locationName || 'this place';

  return selected.map(s =>
    s.line
      .replace(/\[venue_name\]/g, locationName)
      .replace(/\[spot_name\]/g, locationName)
  );
}

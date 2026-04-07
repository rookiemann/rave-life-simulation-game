/**
 * Agent Hangout Configuration — static mapping of where each agent type
 * can naturally be found for the Universal Meeting System.
 *
 * Instead of tracking dynamic locations for 1500+ agents, each agent type
 * has a "hangout profile" that determines where they appear when a player
 * asks "who's here?" Agents with venue_id or owned_spot_id already set
 * are always visible at those locations.
 */

import type { AgentTypeEnum, SpotTypeEnum } from '../db/models.js';
import type { RingLevel } from '../engine/ring.js';

// ── Hangout Profile Interface ────────────────────────────

export interface HangoutProfile {
  /** Location types where this agent type appears (weight 0-1) */
  location_affinities: Partial<Record<'street' | 'venue' | 'spot' | 'home', number>>;
  /** Venue subtypes preferred (weight 0-1) — filters within venue locations */
  venue_type_affinities: Partial<Record<string, number>>;
  /** Time preference: agents appear more at certain times */
  time_preference: 'day' | 'night' | 'all';
  /** Max agents of this type visible at a single location */
  max_visible: number;
  /** Minimum player ring to see this agent type */
  ring_gate: RingLevel;
  /** Chance (0-1) agent approaches an unknown player per tick cycle */
  approach_chance: number;
  /** Never visible (cops, snitches in cover) */
  hidden: boolean;
}

// ── Hangout Profiles Per Agent Type ──────────────────────

export const HANGOUT_PROFILES: Partial<Record<AgentTypeEnum, HangoutProfile>> & Record<string, HangoutProfile> = {
  supplier: {
    location_affinities: { street: 0.4, venue: 0.5, spot: 0.3 },
    venue_type_affinities: { bar: 0.8, diner: 0.7, pool_hall: 0.6 },
    time_preference: 'all',
    max_visible: 2,
    ring_gate: 'street',
    approach_chance: 0.06,
    hidden: false,
  },
  crime_boss: {
    location_affinities: { venue: 0.8, spot: 0.3, street: 0.1 },
    venue_type_affinities: { social_club: 0.9, bar: 0.7, club: 0.6 },
    time_preference: 'night',
    max_visible: 1,
    ring_gate: 'city',
    approach_chance: 0.02,
    hidden: false,
  },
  girlfriend: {
    location_affinities: { venue: 0.8, street: 0.2 },
    venue_type_affinities: { club: 0.9, strip_club: 0.7, rave: 0.8, bar: 0.6 },
    time_preference: 'night',
    max_visible: 2,
    ring_gate: 'street',
    approach_chance: 0.03,
    hidden: false,
  },
  lawyer: {
    location_affinities: { venue: 0.3, street: 0.1 },
    venue_type_affinities: { diner: 0.6, bar: 0.4 },
    time_preference: 'day',
    max_visible: 1,
    ring_gate: 'street',
    approach_chance: 0.02,
    hidden: false,
  },
  hitman: {
    location_affinities: { venue: 0.4 },
    venue_type_affinities: { pool_hall: 0.8, social_club: 0.7, bar: 0.5 },
    time_preference: 'night',
    max_visible: 1,
    ring_gate: 'faction',
    approach_chance: 0.01,
    hidden: false,
  },
  crew_member: {
    location_affinities: { street: 0.5, spot: 0.4, venue: 0.3 },
    venue_type_affinities: { bar: 0.6, diner: 0.5 },
    time_preference: 'all',
    max_visible: 3,
    ring_gate: 'street',
    approach_chance: 0.05,
    hidden: false,
  },
  chemical_supplier: {
    location_affinities: { venue: 0.3 },
    venue_type_affinities: { diner: 0.6, bar: 0.4 },
    time_preference: 'day',
    max_visible: 1,
    ring_gate: 'city',
    approach_chance: 0.02,
    hidden: false,
  },
  corrupt_vet: {
    location_affinities: { venue: 0.2 },
    venue_type_affinities: { diner: 0.5 },
    time_preference: 'day',
    max_visible: 1,
    ring_gate: 'city',
    approach_chance: 0.01,
    hidden: false,
  },
  corrupt_doctor: {
    location_affinities: { venue: 0.2 },
    venue_type_affinities: { diner: 0.5, bar: 0.3 },
    time_preference: 'day',
    max_visible: 1,
    ring_gate: 'city',
    approach_chance: 0.01,
    hidden: false,
  },
  family: {
    location_affinities: { home: 1.0 },
    venue_type_affinities: {},
    time_preference: 'all',
    max_visible: 1,
    ring_gate: 'street',
    approach_chance: 0,
    hidden: false,
  },
  snitch: {
    location_affinities: {},
    venue_type_affinities: {},
    time_preference: 'all',
    max_visible: 0,
    ring_gate: 'street',
    approach_chance: 0,
    hidden: true,
  },
  cop: {
    location_affinities: {},
    venue_type_affinities: {},
    time_preference: 'all',
    max_visible: 0,
    ring_gate: 'street',
    approach_chance: 0,
    hidden: true,
  },
  companion: {
    location_affinities: {},
    venue_type_affinities: {},
    time_preference: 'all',
    max_visible: 0,
    ring_gate: 'street',
    approach_chance: 0,
    hidden: true,  // Handled by existing co-location system
  },
};

// ── Unknown Agent Descriptions ───────────────────────────
// For agents the player doesn't have a connection with

export const UNKNOWN_AGENT_DESCRIPTIONS: Partial<Record<AgentTypeEnum, string[]>> = {
  supplier: [
    'A guy who looks like he moves product',
    'Someone with the look of a businessman — the street kind',
    'A man scanning the room like he\'s sizing up customers',
  ],
  crime_boss: [
    'A heavy hitter in a booth, watching everything with calm authority',
    'Someone powerful — two bodyguards, gold watch, everyone nods to him',
    'A boss type in a leather jacket, running things from the back table',
  ],
  girlfriend: [
    'A well-dressed woman watching the room',
    'A woman with gold earrings and attitude',
    'Someone who looks like she knows everyone here',
  ],
  lawyer: [
    'A sharp-looking man in a suit carrying a briefcase',
    'Someone who looks too clean for this neighborhood',
    'A professional type nursing a coffee and reading papers',
  ],
  hitman: [
    'A quiet man in the corner, watching everything',
    'Someone with cold eyes and patient posture',
    'A man who doesn\'t seem to be here for the food',
  ],
  crew_member: [
    'Someone who looks like they\'re looking for work',
    'A young guy hanging around, restless and available',
    'Someone with street smarts written all over them',
  ],
  chemical_supplier: [
    'A cautious-looking person with a chemistry background vibe',
    'Someone who keeps to themselves but has an air of knowledge',
  ],
  corrupt_vet: [
    'A middle-aged person who looks medical but rough around the edges',
  ],
  corrupt_doctor: [
    'A professional-looking person with nervous energy',
    'Someone who looks like they moonlight from a respectable job',
  ],
  family: [
    'A worried-looking relative',
  ],
};

// ── Approach Flavor Text ─────────────────────────────────
// Location-aware intro messages for cold approaches

export const APPROACH_FLAVOR: Partial<Record<AgentTypeEnum, Record<string, string[]>>> = {
  supplier: {
    bar: [
      'I see you around. You looking for product? I can set you up.',
      'Word is you move weight. Let me buy you a drink — let\'s talk business.',
    ],
    diner: [
      'Mind if I sit? I hear you\'re in the market. I got what you need.',
      'You look like someone who knows opportunity when it walks up.',
    ],
    street: [
      'Yo. You move weight? I got what you need.',
      'Hey — I been watching you work this block. Let\'s talk.',
    ],
    pool_hall: [
      'Nice shot. You as sharp with business as you are at the table?',
    ],
    default: [
      'I heard you\'re making moves. I can get you product.',
    ],
  },
  crime_boss: {
    bar: [
      'You\'re doing business in my territory. You know how this works — tribute or trouble.',
      'Sit down. We need to discuss the arrangement for operating here.',
    ],
    street: [
      'Everything that moves through this city, I get a piece. That includes you.',
    ],
    club: [
      'Nice operation you got. Be a shame if something happened to it. Let\'s talk business.',
    ],
    default: [
      'I run things around here. If you want to operate, we need an understanding.',
    ],
  },
  girlfriend: {
    club: [
      'You got good energy. What\'s your name?',
      'I don\'t usually talk to guys first, but you look interesting.',
    ],
    rave: [
      'You look like you know how to have a good time. Dance with me?',
    ],
    bar: [
      'Buy me a drink and tell me your story.',
    ],
    strip_club: [
      'You don\'t look like the usual crowd. What\'s your deal?',
    ],
    default: [
      'Hey. You seem like someone worth knowing.',
    ],
  },
  lawyer: {
    diner: [
      'You look like someone who could use some insurance. The legal kind.',
      'I see you around the neighborhood. Smart people plan ahead — I can help with that.',
    ],
    bar: [
      'I handle cases for people in your line of work. Here\'s my card.',
    ],
    jail: [
      'I heard you got picked up. I\'m a lawyer. I can help. Say the word.',
    ],
    default: [
      'Everyone needs a lawyer eventually. I\'m available.',
    ],
  },
  hitman: {
    pool_hall: [
      'Word is you might need a problem solved. Quietly.',
    ],
    social_club: [
      'I heard your name around. If you ever need something handled... discreetly... I\'m the one to call.',
    ],
    bar: [
      'I solve problems. Permanently. If you ever need that kind of service, remember my face.',
    ],
    default: [
      'Some problems don\'t go away on their own. I can help with that.',
    ],
  },
  crew_member: {
    diner: [
      'You hiring? I can work. I know the streets.',
      'I been looking for someone to work for. You seem like a real one.',
    ],
    bar: [
      'Word is you\'re building something. I want in.',
    ],
    street: [
      'Yo, I\'m looking for work. I\'m reliable and I don\'t talk to cops.',
    ],
    default: [
      'I\'m available if you need someone on your team.',
    ],
  },
  chemical_supplier: {
    diner: [
      'I heard through a friend you might be looking for certain... ingredients.',
    ],
    bar: [
      'I deal in specialty supplies. The kind you can\'t get at the hardware store.',
    ],
    default: [
      'I can supply what you need for production. Discretion guaranteed.',
    ],
  },
  corrupt_vet: {
    diner: [
      'I heard you might be looking for someone with medical knowledge. Off the books.',
    ],
    default: [
      'I can get you what you need. No prescriptions, no questions.',
    ],
  },
  corrupt_doctor: {
    diner: [
      'I do private consultations. No insurance, no records. You interested?',
    ],
    bar: [
      'I hear things through certain channels. I can help if you need medical supplies... off the record.',
    ],
    default: [
      'I\'m a doctor who believes in patient privacy. Complete privacy.',
    ],
  },
};

// ── Jail-Specific Lawyer Approach Messages ───────────────

export const JAIL_LAWYER_MESSAGES: Record<number, string[]> = {
  1: [
    'Public defender\'s office. I\'ve been assigned to your case. We should talk about your options.',
    'I\'m from the PD\'s office. I can walk you through what you\'re facing. No charge.',
  ],
  2: [
    'I heard you got picked up. I\'m %NAME%. I\'ve handled cases like this before. My retainer is $%COST% but I get results. Call me.',
    'Word travels fast in this town. I\'m %NAME%, criminal defense. $%COST% retainer and I\'ll get to work on your case.',
  ],
  3: [
    'Someone I know mentioned you got jammed up. I\'m %NAME%. I don\'t take many cases, but yours is interesting. Let\'s talk.',
    'I\'m %NAME%. I only take cases worth my time, and from what I hear, yours qualifies. $%COST% retainer.',
  ],
  4: [
    'I\'m %NAME%. The kind of attorney you call when everything is on the line. This is serious — let me handle it.',
  ],
};

/**
 * Get a random approach message for an agent type at a given location.
 */
export function getApproachMessage(
  agentType: AgentTypeEnum,
  locationType: string,
  venueType?: string,
): string {
  const typeMessages = APPROACH_FLAVOR[agentType];
  if (!typeMessages) return 'Hey.';

  // Try venue type first, then location type, then default
  const pool = (venueType && typeMessages[venueType])
    ?? typeMessages[locationType]
    ?? typeMessages['default']
    ?? ['Hey.'];

  return pool[Math.floor(Math.random() * pool.length)];
}

/**
 * Get a random description for an unknown agent.
 */
export function getUnknownDescription(agentType: AgentTypeEnum): string {
  const pool = UNKNOWN_AGENT_DESCRIPTIONS[agentType] ?? ['Someone you don\'t recognize'];
  return pool[Math.floor(Math.random() * pool.length)];
}

/**
 * Get a jail lawyer approach message for a given tier.
 */
export function getJailLawyerMessage(tier: number, name: string, cost: number): string {
  const pool = JAIL_LAWYER_MESSAGES[tier] ?? JAIL_LAWYER_MESSAGES[1];
  const msg = pool[Math.floor(Math.random() * pool.length)];
  return msg.replace('%NAME%', name).replace('%COST%', cost.toString());
}

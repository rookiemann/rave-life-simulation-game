/**
 * Phone / SMS Configuration — 90s carrier plans and messaging limits.
 *
 * The phone is the core UI. Players text agents and other players.
 * Plans gate daily volume. Trust gates per-contact availability.
 * Companion / girlfriend / crew bypass per-contact limits.
 */

// ════════════════════════════════════════════════════════════
// PHONE PLANS — 90s carrier contracts
// ════════════════════════════════════════════════════════════

export type PhonePlan = 'prepaid' | 'contract' | 'premium';

export interface PhonePlanConfig {
  name: string;
  description: string;
  monthly_cost: number;       // clean cash, charged weekly in cost-of-living
  daily_messages: number;     // hard cap per game-day
  per_contact_daily: number;  // base per-contact limit (modified by trust)
  min_cooldown_seconds: number; // anti-spam: min gap between msgs to same contact
}

export const PHONE_PLANS: Record<PhonePlan, PhonePlanConfig> = {
  prepaid: {
    name: 'Prepaid',
    description: 'Pay-as-you-go Nokia. Gets the job done.',
    monthly_cost: 50,
    daily_messages: 30,
    per_contact_daily: 5,
    min_cooldown_seconds: 60,
  },
  contract: {
    name: 'Standard Contract',
    description: 'Motorola StarTAC. Solid monthly plan.',
    monthly_cost: 150,
    daily_messages: 80,
    per_contact_daily: 12,
    min_cooldown_seconds: 30,
  },
  premium: {
    name: 'Premium',
    description: 'Top-tier service. Near-unlimited texting.',
    monthly_cost: 400,
    daily_messages: 200,
    per_contact_daily: 25,
    min_cooldown_seconds: 15,
  },
};

// ════════════════════════════════════════════════════════════
// CONTACT TOLERANCE — trust-based per-contact multiplier
// ════════════════════════════════════════════════════════════

/**
 * Multiplied against per_contact_daily to get actual limit.
 * A stranger on prepaid: floor(5 × 0.2) = 1 message before they stop caring.
 * A partner on premium: floor(25 × 1.0) = 25 messages.
 */
export const CONTACT_TOLERANCE: Record<string, number> = {
  partner:      1.0,
  associate:    0.6,
  acquaintance: 0.4,
  stranger:     0.2,
  rival:        0.15,
  enemy:        0.1,
};

/**
 * Agent types that bypass the per-contact daily limit entirely.
 * These are "your people" — they always pick up.
 * Still subject to plan daily cap and cooldown.
 */
export const UNLIMITED_CONTACT_TYPES = new Set([
  'companion', 'crew_member',
]);

/** Girlfriends get a generous multiplier instead of unlimited */
export const GIRLFRIEND_TOLERANCE_MULT = 2.0;

// ════════════════════════════════════════════════════════════
// SPAM / OVER-TOLERANCE EFFECTS
// ════════════════════════════════════════════════════════════

export const SPAM_EFFECTS = {
  /** Trust penalty per message over the contact's tolerance (per day) */
  trust_penalty_per_excess: -0.3,

  /** Annoyed responses when over tolerance */
  annoyance_messages: [
    'Stop blowing up my phone.',
    'I said what I said. Chill.',
    'You\'re burning my phone up. Relax.',
    'I got other things going on. I\'ll hit you back.',
    'Yo. Chill.',
    'I\'m busy. I\'ll get back to you.',
    'Not right now.',
  ],
};

// ════════════════════════════════════════════════════════════
// PHONE BILL — integrated with cost-of-living
// ════════════════════════════════════════════════════════════

export const PHONE_BILL = {
  /**
   * When a player can't pay their bill, phone is SUSPENDED:
   * - Plan stays the same (they can resume when they pay)
   * - Messaging drops to limited rate while suspended
   */
  suspended_daily_messages: 5,
  suspended_per_contact_daily: 2,
  suspended_cooldown_seconds: 120,
};

/** New players start on contract with first month free */
export const PHONE_STARTING_PLAN: PhonePlan = 'contract';

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

/** Get effective daily message cap (plan or suspended) */
export function getEffectiveDailyCap(plan: PhonePlan, isSuspended: boolean): number {
  if (isSuspended) return PHONE_BILL.suspended_daily_messages;
  return (PHONE_PLANS[plan] ?? PHONE_PLANS.prepaid).daily_messages;
}

/** Get effective cooldown (plan or suspended) */
export function getEffectiveCooldown(plan: PhonePlan, isSuspended: boolean): number {
  if (isSuspended) return PHONE_BILL.suspended_cooldown_seconds;
  return (PHONE_PLANS[plan] ?? PHONE_PLANS.prepaid).min_cooldown_seconds;
}

/** Get the effective per-contact limit for a given plan + relationship */
export function getContactMessageLimit(
  plan: PhonePlan,
  relationshipStatus: string,
  agentType?: string,
  isSuspended?: boolean,
): number {
  if (isSuspended) return PHONE_BILL.suspended_per_contact_daily;

  const planConfig = PHONE_PLANS[plan] ?? PHONE_PLANS.prepaid;

  // Companion and crew: unlimited (well, plan cap still applies)
  if (agentType && UNLIMITED_CONTACT_TYPES.has(agentType)) {
    return planConfig.daily_messages; // effectively unlimited per-contact
  }

  // Girlfriend: generous multiplier
  if (agentType === 'girlfriend') {
    return Math.floor(planConfig.per_contact_daily * GIRLFRIEND_TOLERANCE_MULT);
  }

  const tolerance = CONTACT_TOLERANCE[relationshipStatus] ?? CONTACT_TOLERANCE.stranger;
  return Math.max(1, Math.floor(planConfig.per_contact_daily * tolerance));
}

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function pickAnnoyanceMessage(): string {
  return pick(SPAM_EFFECTS.annoyance_messages);
}

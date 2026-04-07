/**
 * Universal Response Gate Configuration
 *
 * Governs whether and how fast ANY entity responds to messages.
 * Applies universally: agent→player, AI player→player, companion→boss.
 *
 * The two axes:
 *   1. Power gap — sender's ring/role vs receiver's ring/role
 *   2. Relationship — trust score + status between the two
 *
 * A low-level stranger messaging a kingpin → left on read.
 * A low-level partner messaging that same kingpin → eventually responds.
 * Two equals who hate each other → slow, cold, but they respond (business is business).
 */

// ── Power level mapping: players (ring-based) ──

export const RING_POWER: Record<string, number> = {
  street: 1,
  city: 2,
  faction: 3,
  cross_faction: 4,
  source: 5,
};

// ── Power level mapping: agents (role/type-based) ──

export const AGENT_POWER: Record<string, number> = {
  // Supplier hierarchy (from agent_state.role)
  middleman: 1,
  wholesaler: 1,
  distributor: 2,
  importer: 3,

  // Non-supplier agent types
  crew_member: 1,
  companion: 1,         // handled separately (always responds to boss)
  girlfriend: 1,
  snitch: 1,
  family: 1,
  hitman: 3,            // selective about clients
  lawyer: 2,
  corrupt_vet: 2,
  corrupt_doctor: 2,
  chemical_supplier: 2,
  cop: 0,               // cops never respond via SMS
};

// ── The gate ──

export const RESPONSE_GATE = {

  // Base response chance by power gap (receiver_power - sender_power).
  // Positive gap = receiver is MORE powerful than sender.
  base_chance_by_gap: {
    '-4': 1.00,   // You're WAY above them — always respond (authority/curiosity)
    '-3': 1.00,
    '-2': 0.98,
    '-1': 0.95,
    '0':  0.85,   // Same level — natural conversation
    '1':  0.55,   // They're one above you — decent chance
    '2':  0.20,   // Well above — low chance
    '3':  0.06,   // Way above — almost never
    '4':  0.02,   // Kingpin vs street kid — why bother?
  } as Record<string, number>,

  // Relationship status modifiers (added to base chance)
  relationship_modifier: {
    partner:      0.40,   // +40% — partners always have time
    associate:    0.25,   // +25% — solid working relationship
    acquaintance: 0.10,   // +10% — they know your name
    stranger:     0.00,   // baseline
    rival:       -0.05,   // -5% — rivals still respond (keeps enemies close)
    enemy:       -0.25,   // -25% — enemies mostly ignore
  } as Record<string, number>,

  // Trust score as continuous bonus: trust / trust_divisor
  // At trust 100 → +0.50, at trust -100 → -0.50
  trust_divisor: 200,

  // Business interest override — if receiver wants something from sender
  business_interest_bonus: 0.30,

  // ── Response Delay (in ticks, ~30s each) ──

  // Base delay by power gap
  delay_by_gap: {
    '-4': 1,    // Way below you → instant
    '-3': 1,
    '-2': 1,
    '-1': 1,
    '0':  2,    // Same level → ~1 min
    '1':  4,    // Above you → ~2 min
    '2':  8,    // Well above → ~4 min
    '3':  16,   // Way above → ~8 min
    '4':  24,   // Kingpin → ~12 min (if they bother at all)
  } as Record<string, number>,

  // Delay multiplier by relationship (lower = faster)
  delay_relationship_mult: {
    partner:      0.3,    // Partners respond 3x faster
    associate:    0.5,
    acquaintance: 0.8,
    stranger:     1.0,
    rival:        1.5,    // Rivals make you wait
    enemy:        2.0,    // Enemies really make you wait
  } as Record<string, number>,

  // ── Tone (injected into LLM prompt to shape response style) ──

  tones: {
    eager:        'Respond eagerly and warmly. You respect this person and want to help them. Show enthusiasm.',
    friendly:     'Respond in a friendly, natural way. You like this person. Keep it warm but not over the top.',
    businesslike: 'Keep it business. Short, professional, no small talk. You have other things going on.',
    neutral:      'Respond neutrally. No strong feelings either way. Just answering because they asked.',
    cold:         'Keep it cold. Minimum words. You don\'t really care about this conversation.',
    dismissive:   'You barely wanted to respond. One-word answers, clipped tone. You\'re doing them a favor.',
    reluctant:    'You didn\'t want to respond but something made you. Make it clear this is a one-time courtesy.',
    threatening:  'You\'re hostile. Make it clear they should watch their step talking to you.',
  } as Record<string, string>,

  // ── Overrides ──

  // These roles always respond to their boss/owner (no gate check)
  always_respond_to_boss: ['companion'],

  // These agent types NEVER respond via SMS
  never_respond_types: ['cop'],

  // Delay bounds (in ticks)
  min_delay_ticks: 1,
  max_delay_ticks: 32,   // ~16 min max wait
};

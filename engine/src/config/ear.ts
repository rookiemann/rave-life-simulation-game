/**
 * The Ear Configuration — Dynamic, connection-aware intel system.
 *
 * The Ear is the player's information network. What you hear depends on:
 * who you know, where you are, what ring you're in, and what's happening.
 */

// ════════════════════════════════════════════════════════════
// CORE EAR CONFIG
// ════════════════════════════════════════════════════════════

export const EAR_CONFIG = {
  // Tick frequencies
  ear_tick_interval: 6,              // Run ear-tick every N lifecycle ticks (~3 min)
  interaction_tick_interval: 10,     // Run agent interactions every N lifecycle ticks (~5 min)
  legacy_intel_interval: 30,         // Demoted old random system — fallback for connectionless players

  // Per-player limits
  max_intel_per_tick: 2,             // Max new intel items per player per ear tick
  max_active_intel: 15,              // Total active intel cap (was 8)
  max_active_per_city: 8,            // Per-city cap (was 4)

  // Minimum interactions per cycle (world should never be silent)
  min_interactions_per_cycle: 5,
  max_interactions_per_cycle: 20,

  // Deduplication window (ms) — same subject+category won't repeat within this
  dedup_window_ms: 30 * 60 * 1000,  // 30 minutes
};

// ════════════════════════════════════════════════════════════
// CONNECTION-TYPE INTEL GENERATION
// ════════════════════════════════════════════════════════════

/** Probability per connection per tick of generating an intel item */
export const CONNECTION_INTEL_CHANCE: Record<string, number> = {
  supplier: 0.25,
  buyer: 0.08,
  crew: 0.15,
  cop: 0.20,       // corrupt cops only
  snitch: 0.30,
  informant: 0.20,
  girlfriend: 0.12,
  lawyer: 0.10,
  hitman: 0.03,
  family: 0.05,
};

/** Minimum trust before a connection shares intel with you */
export const TRUST_MINIMUM: Record<string, number> = {
  supplier: 20,
  buyer: 10,
  crew: 10,
  cop: 40,          // Corrupt cops need real trust before sharing
  snitch: 0,        // Snitches talk to everyone
  informant: 15,
  girlfriend: 15,
  lawyer: 25,
  hitman: 50,       // Hitmen are very tight-lipped
  family: 0,
};

/** Base accuracy of intel per connection type */
export const BASE_ACCURACY: Record<string, number> = {
  supplier: 0.80,
  buyer: 0.60,
  crew: 0.65,
  cop: 0.85,
  snitch: 0.70,     // Seems accurate, but isTruthful may be false
  informant: 0.75,
  girlfriend: 0.60,
  lawyer: 0.90,
  hitman: 0.85,
  family: 0.50,
};

/** What intel categories each connection type can produce */
export const CONNECTION_INTEL_TYPES: Record<string, string[]> = {
  supplier: ['drug_market', 'asset_opportunity', 'property_listing'],
  buyer: ['drug_market'],
  crew: ['people_movement', 'cop_activity', 'drug_market', 'property_listing'],
  cop: ['cop_activity', 'people_movement'],
  snitch: ['drug_market', 'cop_activity', 'people_movement', 'event_intel'],
  informant: ['cop_activity', 'people_movement'],
  girlfriend: ['people_movement', 'event_intel'],
  lawyer: ['cop_activity'],
  hitman: ['people_movement'],
  family: ['event_intel'],
};

/** Snitch false intel probability */
export const SNITCH_FALSE_INTEL_CHANCE = 0.25;

// ════════════════════════════════════════════════════════════
// TIME-OF-DAY INTEL BOOSTS
// ════════════════════════════════════════════════════════════

/** Boost/suppress intel categories based on time of day */
export const TIME_INTEL_BOOSTS: Record<string, Record<string, number>> = {
  the_peak:        { drug_market: 1.5, event_intel: 2.0, cop_activity: 0.5, people_movement: 1.0, asset_opportunity: 0.5, property_listing: 0.3 },
  the_after_hours: { drug_market: 1.3, event_intel: 1.5, cop_activity: 0.3, people_movement: 1.2, asset_opportunity: 0.3, property_listing: 0.3 },
  the_dawn:        { drug_market: 0.5, event_intel: 0.5, cop_activity: 1.5, people_movement: 1.2, asset_opportunity: 0.8, property_listing: 0.8 },
  the_setup:       { drug_market: 0.8, event_intel: 0.8, cop_activity: 1.0, people_movement: 1.0, asset_opportunity: 1.5, property_listing: 1.5 },
  the_ramp:        { drug_market: 1.2, event_intel: 1.2, cop_activity: 0.8, people_movement: 1.0, asset_opportunity: 1.0, property_listing: 1.2 },
  the_evening:     { drug_market: 1.0, event_intel: 1.0, cop_activity: 1.0, people_movement: 1.0, asset_opportunity: 1.0, property_listing: 1.0 },
  the_fade:        { drug_market: 0.3, event_intel: 0.3, cop_activity: 1.3, people_movement: 0.8, asset_opportunity: 0.5, property_listing: 0.5 },
};

// ════════════════════════════════════════════════════════════
// AGENT INTERACTION TRIGGER THRESHOLDS
// ════════════════════════════════════════════════════════════

export const INTERACTION_TRIGGERS = {
  rival_hostility_min: 20,          // Was 40 — lower so rival clashes happen earlier
  girlfriend_heat_min: 30,          // Was 50 — girlfriends worry sooner
  crew_grievance_min: 40,           // Was 60 — betrayal plots start earlier
  crew_report_chance: 0.10,         // Was 0.05
  betrayal_chance: 0.08,            // Was 0.05
  snitch_tip_chance: 0.15,          // Was 0.10
  supplier_deal_chance: 0.15,       // Was 0.10
  rival_clash_chance: 0.15,         // Was 0.12
  cop_snitch_chance: 0.20,          // cops seeking snitches
  production_supply_chance: 0.12,   // supplier seeking restock
};

// ════════════════════════════════════════════════════════════
// INTEL TTL DEFAULTS (in ticks, 1 tick = 30s)
// ════════════════════════════════════════════════════════════

export const INTEL_TTL: Record<string, number> = {
  drug_market: 96,        // 48 min
  cop_activity: 48,       // 24 min
  people_movement: 72,    // 36 min
  asset_opportunity: 144, // 72 min
  event_intel: 48,        // 24 min
  property_listing: 192,  // 96 min — properties don't change fast
};

// ════════════════════════════════════════════════════════════
// INTEL CONTENT TEMPLATES — Connection-Sourced
// ════════════════════════════════════════════════════════════

/** Drug market intel templates (from suppliers, crew, snitches) */
export const DRUG_MARKET_TEMPLATES = [
  { title: '{drug} prices shifting in {city}', detail: '{source} says {drug} is going for {direction} right now. {qualifier}.' },
  { title: 'Supply {status} for {drug}', detail: 'Word from {source}: {drug} supply is {status} in {city}. {qualifier}.' },
  { title: '{drug} demand {direction} in {city}', detail: '{source} mentioned demand for {drug} is {direction}. Could be a {opportunity}.' },
  { title: 'Bulk {drug} available', detail: '{source} knows someone sitting on weight. {drug} at a discount if you move fast.' },
];

/** Cop activity intel templates (from corrupt cops, lawyers, snitches) */
export const COP_ACTIVITY_TEMPLATES = [
  { title: 'Heat on {area}', detail: '{source} says cops are watching {area}. {qualifier}.' },
  { title: 'Investigation in {city}', detail: '{source} heard detectives are building a case in {city}. {target_hint}.' },
  { title: 'Patrol shift change', detail: '{source} says patrol patterns changing in {city}. {qualifier}.' },
  { title: 'Raid planned', detail: '{source} tipped you off — there\'s a raid being organized in {area}. Stay away.' },
  { title: 'Case going cold', detail: '{source} says the investigation in {city} is losing steam. Good news.' },
];

/** People movement intel templates (from crew, girlfriends, snitches) */
export const PEOPLE_MOVEMENT_TEMPLATES = [
  { title: 'New player in {city}', detail: '{source} spotted someone new making moves in {city}. {qualifier}.' },
  { title: 'Rival activity in {area}', detail: '{source} says a rival is pushing {drug} hard in {area}. {qualifier}.' },
  { title: 'Territory shifting', detail: '{source} heard that control is shifting in {city}. {qualifier}.' },
  { title: 'Someone making noise', detail: '{source} says someone\'s been spending big in {city}. Drawing attention.' },
  { title: 'Crew looking for work', detail: '{source} knows some muscle looking for a new boss in {city}.' },
];

/** Event intel templates (from girlfriends, snitches, family) */
export const EVENT_INTEL_TEMPLATES = [
  { title: 'Party tonight in {city}', detail: '{source} heard about a big event in {city}. Good demand expected.' },
  { title: 'Market window opening', detail: '{source} thinks conditions are lining up for a good run in {city}.' },
  { title: 'Power vacuum in {city}', detail: '{source} says a major player went down in {city}. Opportunity knocking.' },
];

// ════════════════════════════════════════════════════════════
// HEAT INTEL — real data-driven heat visibility on The Ear
// ════════════════════════════════════════════════════════════

/**
 * Ring-gated heat visibility thresholds.
 * own_heat_min: minimum heat before YOUR OWN heat shows on Ear
 * other_heat_min: minimum heat on ANOTHER player before you hear about them
 * other_visibility: 'same_city' | 'any_city' — scope of other-player heat intel
 * max_other_targets: how many other players' heat you can hear about per tick
 */
export const HEAT_INTEL_THRESHOLDS: Record<string, {
  own_heat_min: number;
  other_heat_min: number;
  other_visibility: 'same_city' | 'any_city';
  max_other_targets: number;
}> = {
  street:        { own_heat_min: 50, other_heat_min: 999, other_visibility: 'same_city', max_other_targets: 0 },
  city:          { own_heat_min: 40, other_heat_min: 60,  other_visibility: 'same_city', max_other_targets: 1 },
  faction:       { own_heat_min: 30, other_heat_min: 50,  other_visibility: 'any_city',  max_other_targets: 2 },
  cross_faction: { own_heat_min: 25, other_heat_min: 40,  other_visibility: 'any_city',  max_other_targets: 3 },
  source:        { own_heat_min: 20, other_heat_min: 35,  other_visibility: 'any_city',  max_other_targets: 4 },
};

/** Which connection types can relay heat intel */
export const HEAT_INTEL_SOURCES: Record<string, { own: boolean; others: boolean }> = {
  cop:       { own: true,  others: true },   // corrupt cops tip you about your heat AND others
  lawyer:    { own: true,  others: false },   // lawyers warn about YOUR legal exposure
  snitch:    { own: false, others: true },    // snitches tell you who's hot (may be false)
  crew:      { own: true,  others: true },    // crew reports what they see on the street
  informant: { own: true,  others: true },    // informants hear both sides
  companion: { own: true,  others: false },   // companion watches your back
  girlfriend:{ own: true,  others: false },   // girlfriend worries about you
};

/** Heat severity labels based on actual heat value */
export const HEAT_SEVERITY: { min: number; label: string; urgency: string }[] = [
  { min: 85, label: 'critical',  urgency: 'Get out NOW or you\'re going down' },
  { min: 70, label: 'dangerous', urgency: 'Seriously, you need to cool off' },
  { min: 50, label: 'hot',       urgency: 'You\'re drawing attention' },
  { min: 35, label: 'warm',      urgency: 'Starting to notice some heat' },
  { min: 20, label: 'mild',      urgency: 'Minor attention, nothing serious yet' },
];

/** Templates for own-heat intel (connection warns YOU about YOUR heat) */
export const OWN_HEAT_TEMPLATES: Record<string, { title: string; detail: string }[]> = {
  cop:       [
    { title: 'Your name came up', detail: '{source} says your name is circulating at the precinct in {city}. Heat: {severity}. {urgency}.' },
    { title: 'Case building on you', detail: '{source} tipped you — detectives in {city} have you on their radar. {urgency}.' },
  ],
  lawyer:    [
    { title: 'Legal exposure warning', detail: '{source} advises your legal exposure in {city} is {severity}. {urgency}.' },
    { title: 'Counsel recommends caution', detail: '{source} says the DA\'s office in {city} has been asking questions. {urgency}.' },
  ],
  crew:      [
    { title: 'Crew spotted cops', detail: '{source} says there\'s been unmarked cars near your spots in {city}. Heat: {severity}. {urgency}.' },
    { title: 'Word from the block', detail: '{source} heard people talking about you in {city}. {urgency}.' },
  ],
  informant: [
    { title: 'Intel on your exposure', detail: '{source} says law enforcement in {city} knows about your operation. Heat: {severity}. {urgency}.' },
  ],
  companion: [
    { title: 'Watch yourself', detail: '{source} is worried — things are getting {severity} in {city}. {urgency}.' },
  ],
  girlfriend:[
    { title: 'Baby, be careful', detail: '{source} says she\'s hearing things about you in {city}. {urgency}. She\'s scared.' },
  ],
  snitch:    [], // snitches don't warn you about YOUR heat
};

/** Templates for other-player heat intel (you hear about SOMEONE ELSE being hot) */
export const OTHER_HEAT_TEMPLATES: Record<string, { title: string; detail: string }[]> = {
  cop:       [
    { title: 'Feds watching someone in {city}', detail: '{source} says there\'s a {severity} investigation on a dealer in {city}. Could open up territory.' },
    { title: 'Bust incoming in {city}', detail: '{source} heard someone in {city} is about to go down. Heat is {severity}.' },
  ],
  snitch:    [
    { title: 'Dealer running hot in {city}', detail: '{source} says a dealer in {city} is drawing {severity} heat. Might be an opportunity.' },
    { title: 'Someone sloppy in {city}', detail: '{source} heard someone in {city} is getting careless. Cops are {severity} interested.' },
  ],
  crew:      [
    { title: 'Competition sweating in {city}', detail: '{source} noticed another dealer in {city} looking nervous. Word is their heat is {severity}.' },
  ],
  informant: [
    { title: 'Target under pressure', detail: '{source} says a dealer in {city} has {severity} exposure. Watch for the fallout.' },
  ],
};

/** Cop-perspective heat intel — what cops hear about hot suspects */
export const COP_HEAT_TEMPLATES = [
  { title: 'Suspect with {severity} exposure in {city}', detail: 'Intelligence indicates a dealer in {city} has accumulated {severity} heat. Case potential: {heat_value}/100.' },
  { title: 'Priority target in {city}', detail: 'A suspect in {city} is flagged at {heat_value} heat — {severity} level. Resources should be allocated.' },
  { title: 'Hot lead in {city}', detail: 'Surveillance and street intel place a dealer at {severity} heat in {city}. Recommend active investigation.' },
];

/** Dedup window for heat intel specifically (don't spam "you're hot" every tick) */
export const HEAT_INTEL_DEDUP_MS = 15 * 60 * 1000; // 15 minutes

// ════════════════════════════════════════════════════════════
// COP LLM TOGGLE — set true to route cops through LLM with guardrails
// ════════════════════════════════════════════════════════════

export const COP_USE_LLM = true;

// ════════════════════════════════════════════════════════════
// NARRATIVE LLM — agent types that use narrative roleplaying prompts
// ════════════════════════════════════════════════════════════

/** Agent types routed through narrative LLM instead of rule-based trees.
 *  Add/remove types here to toggle. Fallback is always rule-based.
 *  girlfriend/snitch removed: girlfriends have their own AI (girlfriend-ai.ts),
 *  and both types produce 99% empty/timeout failures on small models (Qwen 4B).
 *  Re-enable when using a larger model or after prompt simplification. */
export const NARRATIVE_LLM_TYPES = new Set<string>([
  'cop',
  'supplier',
  'crime_boss',
  'lawyer',
]);

// ════════════════════════════════════════════════════════════
// ROLE-FILTERED INTEL — what each entity type hears
// ════════════════════════════════════════════════════════════

/** Intel categories each role can receive */
export const ROLE_INTEL_FILTER: Record<string, string[]> = {
  // Criminal roles — hear market + danger
  player:             ['drug_market', 'cop_activity', 'people_movement', 'event_intel', 'asset_opportunity', 'property_listing'],
  crime_boss:         ['drug_market', 'cop_activity', 'people_movement', 'event_intel', 'asset_opportunity'],
  supplier:           ['drug_market', 'people_movement', 'event_intel'],
  chemical_supplier:  ['drug_market', 'people_movement'],
  corrupt_vet:        ['drug_market', 'people_movement'],
  corrupt_doctor:     ['drug_market', 'people_movement'],
  hitman:             ['people_movement', 'cop_activity'],
  crew_member:        ['people_movement', 'drug_market', 'cop_activity'],
  companion:          ['drug_market', 'cop_activity', 'people_movement', 'event_intel'],
  girlfriend:         ['people_movement', 'event_intel', 'cop_activity'],
  family:             ['event_intel', 'people_movement'],
  // Law enforcement — hear criminal activity
  cop:                ['people_movement', 'drug_market', 'event_intel'],
  // Informants — hear both sides
  snitch:             ['drug_market', 'cop_activity', 'people_movement', 'event_intel'],
  // Legal — hear case intel
  lawyer:             ['cop_activity', 'people_movement'],
};

/** How many intel items an agent type gets per ear tick (max) */
export const ROLE_INTEL_WEIGHT: Record<string, number> = {
  cop: 2, snitch: 2, crime_boss: 2, supplier: 1, companion: 2,
  crew_member: 1, girlfriend: 1, hitman: 1, lawyer: 1, family: 1,
  chemical_supplier: 1, corrupt_vet: 1, corrupt_doctor: 1, player: 2,
};

// ════════════════════════════════════════════════════════════
// PERSONA-WEIGHTED CONTENT — intel tailored to recipient
// ════════════════════════════════════════════════════════════

/** Drug focus weight — 60% chance intel is about your focus drug */
export const DRUG_FOCUS_WEIGHT = 0.60;

/** Ring-gated intel depth — higher rings hear more strategic intel */
export const RING_INTEL_DEPTH: Record<string, string[]> = {
  street:        ['local_tip', 'street_rumor'],
  city:          ['local_tip', 'street_rumor', 'supply_chain', 'cross_city_price'],
  faction:       ['local_tip', 'street_rumor', 'supply_chain', 'cross_city_price', 'federal_warning', 'cartel_move'],
  cross_faction: ['local_tip', 'street_rumor', 'supply_chain', 'cross_city_price', 'federal_warning', 'cartel_move', 'international'],
  source:        ['local_tip', 'street_rumor', 'supply_chain', 'cross_city_price', 'federal_warning', 'cartel_move', 'international', 'source_country'],
};

// ════════════════════════════════════════════════════════════
// AMBIENT CITY INTEL — what you hear just by being somewhere
// ════════════════════════════════════════════════════════════

export const AMBIENT_INTEL = {
  /** Intel pieces generated on arrival in a new city */
  on_arrival_count: 3,
  /** Categories available as ambient noise */
  categories: ['drug_market', 'cop_activity', 'event_intel'] as string[],
  /** Accuracy range for ambient intel (street noise, unreliable) */
  accuracy_min: 0.30,
  accuracy_max: 0.55,
  /** TTL for ambient intel (shorter — stale quickly) */
  ttl_ticks: 48,       // 24 min
  /** Cooldown before same city generates ambient intel again (ms) */
  cooldown_ms: 60 * 60 * 1000,  // 1 hour
};

// ════════════════════════════════════════════════════════════
// COP-SPECIFIC INTEL TEMPLATES — what cops hear about criminals
// ════════════════════════════════════════════════════════════

export const COP_INTEL_TEMPLATES = {
  people_movement: [
    { title: 'Suspect spotted in {area}', detail: 'CI reports a known dealer operating near {area} in {city}. Pushing {drug}.' },
    { title: 'New operation in {city}', detail: 'Street informant says someone is setting up a new {drug} operation in {city}.' },
    { title: 'Territory dispute in {area}', detail: 'Multiple dealers fighting over turf in {area}. Could escalate.' },
    { title: 'Crew activity in {city}', detail: 'Reports of organized crew activity in {city}. Multiple suspects involved.' },
  ],
  drug_market: [
    { title: '{drug} flooding {city}', detail: 'Street sources indicate a surge in {drug} supply. Possible new import route.' },
    { title: 'Price spike — {drug}', detail: '{drug} prices jumped in {city}. Could indicate supply disruption or seizure impact.' },
    { title: 'Distribution network active', detail: 'Multiple buy reports for {drug} in {city}. Organized distribution suspected.' },
  ],
  event_intel: [
    { title: 'Underground event in {city}', detail: 'Intel suggests a large gathering planned in {city}. High probability of dealing.' },
    { title: 'Known venue under surveillance', detail: 'A venue in {city} is showing increased criminal traffic. Worth monitoring.' },
  ],
};

/**
 * Character builder — programmatic generation of ~1100 AI characters
 * across 9 cities + prisons + global pool.
 *
 * Each character gets a deterministic ID, name from curated pools,
 * archetype, personality, city, and metadata.
 */

import { createHash } from 'crypto';
import type { CharacterDefinition } from '../engine-shim/index.js';
import { CITIES, type City } from '../config/game.js';
import { SEEDING, CITY_POPULATIONS, GLOBAL_POOL_SIZE } from '../config/agents.js';
import { CITY_DRUG_MIX, MAJOR_DRUGS } from '../config/drugs.js';

// Deterministic UUID from a seed string
function deterministicId(seed: string): string {
  const hash = createHash('sha256').update(seed).digest('hex');
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '4' + hash.slice(13, 16),
    ((parseInt(hash[16], 16) & 0x3) | 0x8).toString(16) + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-');
}

// Pick names from pool without repeating
function pickNames(pool: string[], count: number): string[] {
  const result: string[] = [];
  for (let i = 0; i < count && i < pool.length; i++) {
    result.push(pool[i]);
  }
  // If we need more than the pool has, generate numbered variants
  for (let i = pool.length; i < count; i++) {
    result.push(`${pool[i % pool.length]} #${Math.floor(i / pool.length) + 1}`);
  }
  return result;
}

function makeCharacter(
  seedPrefix: string,
  name: string,
  archetype: string,
  personality: string,
  backstory: string,
  goals: string[],
  traits: string[],
  city: City | 'global',
  metadata: Record<string, unknown> = {},
): CharacterDefinition {
  const id = deterministicId(`${seedPrefix}:${name}:${city}`);
  return {
    id,
    name,
    archetype,
    identity: { personality, backstory, goals, traits },
    metadata: { city, ...metadata },
  };
}

// ── Supply Chain Characters ─────────────────────────────────

function buildSupplyChain(city: City): CharacterDefinition[] {
  const chars: CharacterDefinition[] = [];
  const pop = CITY_POPULATIONS[city];

  // Drug mix for this city — determines what each supplier deals
  const mix = CITY_DRUG_MIX[city] ?? { cocaine: 0.33, ecstasy: 0.34, marijuana: 0.33 };
  let drugSlotIndex = 0;

  // Pick a drug for a supplier slot based on city mix ratios
  function pickDrugForSlot(): string {
    const drugs = MAJOR_DRUGS as readonly string[];
    const weights = drugs.map((d: string) => (mix as Record<string, number>)[d] ?? 0.33);
    const total = weights.reduce((a: number, b: number) => a + b, 0);
    // Round-robin with weighting: cycle through drugs proportionally
    const idx = drugSlotIndex++;
    const cumulative: number[] = [];
    let sum = 0;
    for (const w of weights) { sum += w / total; cumulative.push(sum); }
    const pos = (idx * 0.381966) % 1; // golden ratio distribution for even spread
    for (let i = 0; i < cumulative.length; i++) {
      if (pos < cumulative[i]) return drugs[i];
    }
    return drugs[drugs.length - 1];
  }

  // Source agents (L1/L2/L3 suppliers) — already have drug_focus from config
  const sources = SEEDING.source_agents[city] ?? [];
  for (const src of sources) {
    chars.push(makeCharacter(
      'source', src.name, 'supplier',
      src.personality, `Level ${src.level} supplier in ${city}`,
      ['Maximize profit', 'Minimize exposure', 'Build reliable network'],
      ['businesslike', 'cautious', 'calculating'],
      city,
      { source_level: src.level, drug_focus: src.drug_focus, starting_cash: src.cash },
    ));
  }

  // Importers — assign drug_focus from city mix
  const importerNames = SEEDING.importer_names[city] ?? [];
  for (const name of importerNames) {
    chars.push(makeCharacter(
      'importer', name, 'supplier',
      'Connected importer with international ties. Handles large volume shipments.',
      `Importer operating in ${city}`,
      ['Maintain supply chain', 'Avoid federal attention'],
      ['connected', 'cautious', 'powerful'],
      city,
      { role: 'importer', source_level: 3, drug_focus: pickDrugForSlot() },
    ));
  }

  // Distributors — assign drug_focus from city mix
  const distNames = SEEDING.distributor_names[city] ?? [];
  const distCount = Math.max(0, Math.floor(pop.supply_chain * 0.2) - importerNames.length - sources.length);
  for (const name of pickNames(distNames, distCount)) {
    chars.push(makeCharacter(
      'distributor', name, 'supplier',
      'Multi-neighborhood distributor. Supplies wholesalers across the city.',
      `Distributor in ${city}`,
      ['Expand network', 'Keep supply flowing'],
      ['territorial', 'businesslike', 'organized'],
      city,
      { role: 'distributor', source_level: 2, drug_focus: pickDrugForSlot() },
    ));
  }

  // Wholesalers — assign drug_focus from city mix
  const wholeNames = SEEDING.wholesaler_names[city] ?? [];
  const wholeCount = Math.floor(pop.supply_chain * 0.3);
  for (const name of pickNames(wholeNames, wholeCount)) {
    chars.push(makeCharacter(
      'wholesaler', name, 'supplier',
      'City-level wholesaler who moves volume. Handles 1-2 drug types.',
      `Wholesaler in ${city}`,
      ['Sell volume', 'Stay under the radar'],
      ['careful', 'volume-focused', 'connected'],
      city,
      { role: 'wholesaler', source_level: 1, drug_focus: pickDrugForSlot() },
    ));
  }

  // Middlemen — assign drug_focus from city mix
  const midNames = SEEDING.middleman_names[city] ?? [];
  const midCount = pop.supply_chain - chars.length;
  for (const name of pickNames(midNames, Math.max(0, midCount))) {
    chars.push(makeCharacter(
      'middleman', name, 'supplier',
      'First connection for new players. Tier 1-2, ranges from flaky to reliable.',
      `Middleman in ${city}`,
      ['Make money', 'Build trust', 'Stay safe'],
      ['street-smart', 'opportunistic', 'variable'],
      city,
      { role: 'middleman', source_level: 1, drug_focus: pickDrugForSlot() },
    ));
  }

  return chars;
}

// ── Law Enforcement Characters ──────────────────────────────

function buildLawEnforcement(city: City): CharacterDefinition[] {
  const chars: CharacterDefinition[] = [];

  // Police Chief
  const chiefName = SEEDING.police_chiefs[city];
  if (chiefName) {
    chars.push(makeCharacter(
      'chief', chiefName, 'cop',
      'Sets city priorities. Doesn\'t patrol directly but directs resources.',
      `Police chief of ${city}`,
      ['Reduce crime', 'Direct operations', 'Get results'],
      ['authoritative', 'political', 'results-driven'],
      city,
      { rank: 'chief' },
    ));
  }

  // Lead Detectives
  const leadDets = SEEDING.lead_detectives[city] ?? [];
  for (const name of leadDets) {
    chars.push(makeCharacter(
      'lead_det', name, 'cop',
      'Runs investigations, assigns cases, handles informants.',
      `Lead detective in ${city}`,
      ['Run investigations', 'Build strong cases', 'Manage informant network'],
      ['experienced', 'methodical', 'authoritative'],
      city,
      { rank: 'lead_detective' },
    ));
  }

  // Detectives
  const detNames = SEEDING.detective_names[city] ?? [];
  for (const name of detNames) {
    chars.push(makeCharacter(
      'detective', name, 'cop',
      'Surveillance specialist, informant handler, case builder.',
      `Detective in ${city}`,
      ['Build cases', 'Surveil targets', 'Handle informants'],
      ['methodical', 'patient', 'determined'],
      city,
      { rank: 'detective' },
    ));
  }

  // Beat Cops
  const beatNames = SEEDING.beat_cop_names[city] ?? [];
  for (const name of beatNames) {
    chars.push(makeCharacter(
      'beat_cop', name, 'cop',
      'Street patrol, responds to heat, makes busts.',
      `Beat cop in ${city}`,
      ['Patrol streets', 'Respond to incidents', 'Make arrests'],
      ['vigilant', 'by-the-book', 'street-level'],
      city,
      { rank: 'beat_cop' },
    ));
  }

  // Undercovers (Phase 3)
  const ucNames = SEEDING.undercover_names[city] ?? [];
  for (const name of ucNames) {
    chars.push(makeCharacter(
      'undercover', name, 'cop',
      'Deep cover operative. Lives as a civilian while building cases from the inside.',
      `Undercover officer in ${city}`,
      ['Maintain cover', 'Build case from inside', 'Gather evidence'],
      ['adaptable', 'patient', 'two-faced'],
      city,
      { rank: 'undercover', cross_city: false },
    ));
  }

  return chars;
}

// ── Venue/Nightlife Characters ──────────────────────────────

function buildVenueNightlife(city: City): CharacterDefinition[] {
  const chars: CharacterDefinition[] = [];

  // Mob Boss
  const bossName = SEEDING.mob_boss_names[city];
  if (bossName) {
    chars.push(makeCharacter(
      'mob_boss', bossName, 'crime_boss',
      'Controls the after-hours spots, takes cuts from venue operations. Connected and dangerous.',
      `Mob boss in ${city}`,
      ['Control venues', 'Collect tribute', 'Maintain power'],
      ['powerful', 'ruthless', 'connected'],
      city,
      { role: 'mob_boss' },
    ));
  }

  // Mob Lieutenants
  const ltNames = SEEDING.mob_lieutenant_names[city] ?? [];
  for (const name of ltNames) {
    chars.push(makeCharacter(
      'mob_lt', name, 'crime_boss',
      'Runs specific venues or territories for the boss.',
      `Mob lieutenant in ${city}`,
      ['Manage venues', 'Enforce boss\'s rules', 'Collect payments'],
      ['intimidating', 'loyal', 'organized'],
      city,
      { role: 'mob_lieutenant' },
    ));
  }

  // Venue Managers
  const mgrNames = SEEDING.venue_manager_names[city] ?? [];
  for (const name of mgrNames) {
    chars.push(makeCharacter(
      'venue_mgr', name, 'crime_boss',
      'Controls the door, decides who deals inside, bribeable.',
      `Venue manager in ${city}`,
      ['Run the venue', 'Keep things smooth', 'Make money on the side'],
      ['pragmatic', 'bribeable', 'connected'],
      city,
      { role: 'venue_manager' },
    ));
  }

  // Promoters
  const promoNames = SEEDING.promoter_names[city] ?? [];
  for (const name of promoNames) {
    chars.push(makeCharacter(
      'promoter', name, 'companion',
      'Knows where the parties are. Makes introductions. Knows everyone in the scene.',
      `Promoter in ${city}`,
      ['Build the scene', 'Make connections', 'Throw legendary parties'],
      ['charismatic', 'connected', 'scene-savvy'],
      city,
      { role: 'promoter' },
    ));
  }

  // Bartenders/Staff
  const bartNames = SEEDING.bartender_names[city] ?? [];
  for (const name of bartNames) {
    chars.push(makeCharacter(
      'bartender', name, 'companion',
      'Eyes and ears of the venue. Intel source, bribeable.',
      `Bartender in ${city}`,
      ['Serve drinks', 'Gather intel', 'Stay employed'],
      ['observant', 'discreet', 'pragmatic'],
      city,
      { role: 'bartender' },
    ));
  }

  return chars;
}

// ── AI Dealer Characters ────────────────────────────────────

function buildAIDealers(city: City): CharacterDefinition[] {
  const chars: CharacterDefinition[] = [];
  const drugs = ['ecstasy', 'cocaine', 'marijuana'] as const;

  // Kingpin
  const kingpinName = SEEDING.kingpin_names[city];
  if (kingpinName) {
    chars.push(makeCharacter(
      'kingpin', kingpinName, 'crime_boss',
      'Top dealer in the city. Venues, crew, tier 4-5 connections. The one to beat.',
      `Kingpin of ${city}`,
      ['Maintain dominance', 'Expand empire', 'Crush competition'],
      ['powerful', 'strategic', 'ruthless'],
      city,
      { dealer_rank: 'kingpin', drug_focus: drugs[Math.floor(Math.random() * drugs.length)] },
    ));
  }

  // Established Dealers
  const estNames = SEEDING.established_dealer_names[city] ?? [];
  for (const name of estNames) {
    chars.push(makeCharacter(
      'established', name, 'crime_boss',
      'Multi-spot dealer with a small crew. Tier 3 connections. Serious player.',
      `Established dealer in ${city}`,
      ['Grow operation', 'Build crew', 'Protect territory'],
      ['experienced', 'territorial', 'connected'],
      city,
      { dealer_rank: 'established', drug_focus: drugs[Math.floor(Math.random() * drugs.length)] },
    ));
  }

  // Mid-Level Dealers
  const midNames = SEEDING.mid_level_dealer_names[city] ?? [];
  for (const name of midNames) {
    chars.push(makeCharacter(
      'mid_dealer', name, 'crime_boss',
      '1-2 spots, maybe 1 crew member, tier 2 connections.',
      `Mid-level dealer in ${city}`,
      ['Build reputation', 'Expand spots', 'Make money'],
      ['ambitious', 'hungry', 'street-smart'],
      city,
      { dealer_rank: 'mid_level', drug_focus: drugs[Math.floor(Math.random() * drugs.length)] },
    ));
  }

  // Street Dealers
  const streetNames = SEEDING.street_dealer_names[city] ?? [];
  for (const name of streetNames) {
    chars.push(makeCharacter(
      'street_dealer', name, 'crime_boss',
      'Solo hustle, tier 1, $5-25K. The grind.',
      `Street dealer in ${city}`,
      ['Survive', 'Make money', 'Move up'],
      ['scrappy', 'hungry', 'cautious'],
      city,
      { dealer_rank: 'street', drug_focus: drugs[Math.floor(Math.random() * drugs.length)] },
    ));
  }

  return chars;
}

// ── Social/Support Characters ───────────────────────────────

function buildSocialSupport(city: City): CharacterDefinition[] {
  const chars: CharacterDefinition[] = [];

  // Snitches
  const snitchNames = SEEDING.snitch_names[city] ?? [];
  for (const name of snitchNames) {
    chars.push(makeCharacter(
      'snitch', name, 'snitch',
      'Cunning informant who plays both sides. Sells information to survive.',
      `Informant in ${city}`,
      ['Stay alive', 'Keep heat low', 'Stay useful to cops'],
      ['cunning', 'self-serving', 'paranoid'],
      city,
    ));
  }

  // Lawyers
  const lawyerNames = SEEDING.lawyer_names[city] ?? [];
  for (let i = 0; i < lawyerNames.length; i++) {
    const tier = Math.min(4, i + 1);
    chars.push(makeCharacter(
      'lawyer', lawyerNames[i], 'lawyer',
      `Quality tier ${tier} criminal defense lawyer. ${tier >= 3 ? 'Highly effective.' : 'Gets the job done.'}`,
      `Lawyer in ${city}`,
      ['Protect clients', 'Maximize fees', 'Win cases'],
      ['professional', 'calculating', 'effective'],
      city,
      { lawyer_tier: tier },
    ));
  }

  // Girlfriends
  const gfNames = SEEDING.girlfriend_names[city] ?? [];
  const archetypes = ['stripper', 'socialite', 'biz_daughter', 'overseas', 'scene_girl', 'survivor'];
  for (let i = 0; i < gfNames.length; i++) {
    const archetype = archetypes[i % archetypes.length];
    chars.push(makeCharacter(
      'girlfriend', gfNames[i], 'girlfriend',
      `${archetype} type. Emotional, observant, cares deeply but fears the life.`,
      `Girlfriend in ${city}`,
      ['Keep partner safe', 'Have a good life', 'Be respected'],
      ['emotional', 'observant', archetype === 'survivor' ? 'loyal' : 'complex'],
      city,
      { girlfriend_archetype: archetype },
    ));
  }

  // Hitmen
  const hitmanNames = SEEDING.hitman_names[city] ?? [];
  for (const name of hitmanNames) {
    chars.push(makeCharacter(
      'hitman', name, 'hitman',
      'Contract killer. Professional, precise, no loyalty beyond the paycheck.',
      `Hitman operating in ${city}`,
      ['Complete contracts', 'Get paid', 'Leave no trace'],
      ['ice-cold', 'methodical', 'professional'],
      city,
    ));
  }

  return chars;
}

// ── Prison Characters ───────────────────────────────────────

function buildPrisonPopulation(city: City): CharacterDefinition[] {
  const chars: CharacterDefinition[] = [];
  const pop = CITY_POPULATIONS[city];

  // Prison Boss
  const bossName = SEEDING.prison_boss_names[city];
  if (bossName) {
    chars.push(makeCharacter(
      'prison_boss', bossName, 'crime_boss',
      'Controls the facility. Outside connections still active. The shot-caller.',
      `Prison boss in ${city} facility`,
      ['Control facility', 'Run internal economy', 'Maintain outside connections'],
      ['powerful', 'ruthless', 'connected'],
      city,
      { location: 'prison', role: 'prison_boss' },
    ));
  }

  // Prison population
  const prisonNames = SEEDING.prison_character_names[city] ?? [];
  const prisonCount = Math.min(pop.prison - 1, prisonNames.length);
  const roles = ['block_leader', 'enforcer', 'hustler', 'connected_inmate', 'informant', 'general_pop'];
  for (let i = 0; i < prisonCount; i++) {
    const role = roles[i % roles.length];
    chars.push(makeCharacter(
      'prisoner', prisonNames[i], role === 'informant' ? 'snitch' : 'crime_boss',
      `Prison ${role.replace('_', ' ')}. ${role === 'connected_inmate' ? 'Former distributor with valuable outside connections.' : 'Part of the internal prison economy.'}`,
      `Incarcerated in ${city}`,
      role === 'connected_inmate'
        ? ['Make connections', 'Plan for release', 'Trade information']
        : ['Survive', 'Build standing', 'Run hustles'],
      ['tough', 'street-smart', role === 'informant' ? 'sneaky' : 'resilient'],
      city,
      { location: 'prison', role },
    ));
  }

  // Corrupt Guards
  const guardNames = SEEDING.corrupt_guard_names[city] ?? [];
  for (const name of guardNames) {
    chars.push(makeCharacter(
      'guard', name, 'supplier',
      'Corrupt prison guard. Bribeable, smuggling channel into the facility.',
      `Corrupt guard at ${city} facility`,
      ['Make extra money', 'Stay employed', 'Don\'t get caught'],
      ['corruptible', 'pragmatic', 'two-faced'],
      city,
      { location: 'prison', role: 'corrupt_guard' },
    ));
  }

  return chars;
}

// ── Global Pool Characters ──────────────────────────────────

function buildGlobalPool(): CharacterDefinition[] {
  const chars: CharacterDefinition[] = [];

  // DEA Agents (cross-city) — original 2
  for (const name of SEEDING.dea_agents) {
    chars.push(makeCharacter(
      'dea', name, 'cop',
      'Federal agent targeting kingpins and importers. Works across all cities.',
      'DEA agent working cross-city investigations',
      ['Target kingpins', 'Coordinate cross-city operations', 'Bring down organizations'],
      ['federal', 'relentless', 'methodical'],
      'global',
      { rank: 'dea_agent', cross_city: true },
    ));
  }

  // DEA Case Agents (Phase 3)
  for (const name of SEEDING.dea_case_agents) {
    chars.push(makeCharacter(
      'dea_case', name, 'cop',
      'Manages major DEA investigations. Compiles evidence from multiple field sources into RICO cases.',
      'DEA case agent coordinating multi-city investigation',
      ['Build RICO case', 'Coordinate field agents', 'Target organizations'],
      ['meticulous', 'analytical', 'relentless'],
      'global',
      { rank: 'dea_case_agent', cross_city: true },
    ));
  }

  // DEA Field Agents (Phase 3)
  for (const name of SEEDING.dea_field_agents) {
    chars.push(makeCharacter(
      'dea_field', name, 'cop',
      'Boots-on-the-ground federal operative. Executes surveillance and controlled buys.',
      'DEA field agent conducting ground-level operations',
      ['Execute surveillance', 'Make controlled buys', 'Gather evidence'],
      ['tactical', 'disciplined', 'observant'],
      'global',
      { rank: 'dea_field_agent', cross_city: true },
    ));
  }

  // DEA Undercovers (Phase 3)
  for (const name of SEEDING.dea_undercovers) {
    chars.push(makeCharacter(
      'dea_uc', name, 'cop',
      'Deep cover federal agent embedded in trafficking networks. Federal resources, maximum risk.',
      'DEA undercover agent inside a drug network',
      ['Infiltrate network', 'Gather evidence', 'Survive'],
      ['adaptable', 'fearless', 'committed'],
      'global',
      { rank: 'dea_undercover', cross_city: true },
    ));
  }

  // DEA Director (Phase 3)
  for (const name of SEEDING.dea_director) {
    chars.push(makeCharacter(
      'dea_dir', name, 'cop',
      'Regional director overseeing all DEA operations. Allocates resources and approves major operations.',
      'DEA regional director',
      ['Allocate resources', 'Approve operations', 'Report to Washington'],
      ['political', 'strategic', 'authoritative'],
      'global',
      { rank: 'dea_director', cross_city: true },
    ));
  }

  // Interpol Coordinator (Phase 3)
  for (const name of SEEDING.interpol_coordinator) {
    chars.push(makeCharacter(
      'interpol_coord', name, 'cop',
      'International law enforcement coordinator. Tracks cross-border drug trafficking.',
      'Interpol coordinator for international drug cases',
      ['Coordinate international operations', 'Issue Red Notices', 'Connect agencies'],
      ['diplomatic', 'analytical', 'persistent'],
      'global',
      { rank: 'interpol_coordinator', cross_city: true },
    ));
  }

  // Interpol Liaisons (Phase 3)
  for (const name of SEEDING.interpol_liaisons) {
    chars.push(makeCharacter(
      'interpol_liaison', name, 'cop',
      'Interpol liaison officer bridging local and international intelligence.',
      'Interpol liaison facilitating cross-border cooperation',
      ['Share intelligence', 'Bridge agencies', 'Track cross-border activity'],
      ['connected', 'methodical', 'diplomatic'],
      'global',
      { rank: 'interpol_liaison', cross_city: true },
    ));
  }

  // Interpol Undercovers (Phase 3)
  for (const name of SEEDING.interpol_undercovers) {
    chars.push(makeCharacter(
      'interpol_uc', name, 'cop',
      'International undercover operative tracking trafficking networks across borders.',
      'Interpol undercover operative',
      ['Infiltrate international networks', 'Gather cross-border evidence'],
      ['multilingual', 'adaptable', 'resourceful'],
      'global',
      { rank: 'interpol_undercover', cross_city: true },
    ));
  }

  // Internal Affairs Investigators (Phase 3)
  for (const name of SEEDING.ia_investigators) {
    chars.push(makeCharacter(
      'ia', name, 'cop',
      'Internal Affairs investigator. Watches the watchers — finds dirty cops.',
      'IA investigator targeting corrupt officers',
      ['Investigate corruption', 'Find dirty cops', 'Protect department integrity'],
      ['incorruptible', 'thorough', 'unpopular'],
      'global',
      { rank: 'ia_investigator', cross_city: true },
    ));
  }

  // Companions
  const compNames = SEEDING.companion_names;
  const archetypes = ['rave', 'club', 'strip_joint'];
  for (let i = 0; i < compNames.length; i++) {
    chars.push(makeCharacter(
      'companion', compNames[i], 'companion',
      'Right-hand partner. Loyal but independent. Watches your back.',
      'Companion from the streets',
      ['Support partner', 'Stay alive', 'Keep operations smooth'],
      ['loyal', 'street-smart', 'resourceful'],
      'global',
      { companion_archetype: archetypes[i % archetypes.length] },
    ));
  }

  // Family Members
  for (const name of SEEDING.family_names) {
    chars.push(makeCharacter(
      'family', name, 'family',
      'Family member who worries about their loved one in the drug trade.',
      'Concerned family member',
      ['Keep loved one safe', 'Get them out of the life'],
      ['concerned', 'loving', 'persistent'],
      'global',
    ));
  }

  return chars;
}

// ════════════════════════════════════════════════════════════
// MAIN BUILDER
// ════════════════════════════════════════════════════════════

export function buildInitialCharacters(): CharacterDefinition[] {
  const allCharacters: CharacterDefinition[] = [];

  for (const city of CITIES) {
    allCharacters.push(...buildSupplyChain(city));
    allCharacters.push(...buildLawEnforcement(city));
    allCharacters.push(...buildVenueNightlife(city));
    allCharacters.push(...buildAIDealers(city));
    allCharacters.push(...buildSocialSupport(city));
    allCharacters.push(...buildPrisonPopulation(city));
  }

  allCharacters.push(...buildGlobalPool());

  // Deduplicate names globally — append city suffix to duplicates
  const nameCounts = new Map<string, number>();
  for (const char of allCharacters) {
    const lower = char.name.toLowerCase();
    nameCounts.set(lower, (nameCounts.get(lower) ?? 0) + 1);
  }
  const namesSeen = new Map<string, number>();
  for (const char of allCharacters) {
    const lower = char.name.toLowerCase();
    if ((nameCounts.get(lower) ?? 0) > 1) {
      const seen = (namesSeen.get(lower) ?? 0) + 1;
      namesSeen.set(lower, seen);
      if (seen > 1) {
        const city = (char.metadata?.city as string) ?? '';
        char.name = `${char.name} (${city})`;
      }
    }
  }

  return allCharacters;
}

// Quick summary for logging
export function summarizeCharacters(chars: CharacterDefinition[]): Record<string, number> {
  const summary: Record<string, number> = {};
  for (const c of chars) {
    const city = (c.metadata?.city as string) ?? 'unknown';
    summary[city] = (summary[city] ?? 0) + 1;
    summary[`type:${c.archetype}`] = (summary[`type:${c.archetype}`] ?? 0) + 1;
  }
  summary.total = chars.length;
  return summary;
}

/**
 * Amsterdam Agent Seed -- source country AI characters.
 *
 * Seeds ~58 agents specific to Amsterdam's source country operations:
 *   3 Lab Operators (ecstasy production masters)
 *   5 Dutch Exporters (source-level suppliers, tier 4-5)
 *   8 Couriers (hire-able for international smuggling)
 *   4 Dutch Police (tolerant, higher corruption)
 *   3 Coffee Shop Owners (marijuana source)
 *   5 Amsterdam Dealers (local market presence)
 *   2 Interpol Liaisons (cross-border enforcement)
 *   3 Money Changers (currency exchange / laundering)
 *   5 Club Promoters (venue access, connections)
 *   3 Hotel Fixers (safe houses, hideouts)
 *   2 Customs Officials (bribeable)
 *   15 General Amsterdam NPCs (street life, atmosphere)
 *
 * Run after main seed: npx tsx src/db/seed-amsterdam.ts
 * Or import and call seedAmsterdam() from another script.
 */

import { randomUUID, createHash } from 'crypto';
import { execute, query, getDb, closeDb } from './sqlite.js';

function uuid(): string {
  return randomUUID();
}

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

interface AmsterdamAgent {
  id: string;
  agent_type: string;
  name: string;
  city: string;
  faction: string | null;
  personality_summary: string;
  character_summary: string | null;
  backstory: string;
  motivation: string;
  status: string;
  heat: number;
  cash: number;
  loyalty_to_player: number;
  agent_state: string;
}

// ════════════════════════════════════════════════════════════
// AGENT DEFINITIONS
// ════════════════════════════════════════════════════════════

function buildLabOperators(): AmsterdamAgent[] {
  const names = [
    'Pieter "The Chemist" de Vries',
    'Jan-Willem Bakker',
    'Sven "Professor" Hendriks',
  ];
  return names.map((name, i) => ({
    id: deterministicId(`amsterdam-lab-${i}`),
    agent_type: 'supplier',
    name,
    city: 'amsterdam',
    faction: null,
    personality_summary: 'Meticulous, secretive, proud of their craft. These are the master chemists who cook the purest MDMA in the world.',
    character_summary: null,
    backstory: `One of Amsterdam\'s elite MDMA chemists. Operates a lab in an industrial zone outside the city. Has been producing since the late 80s when the rave scene exploded. Known for consistent purity and reliability.`,
    motivation: 'Produce the highest purity product; protect the operation; maintain relationships with trusted buyers only',
    status: 'active',
    heat: 5 + Math.floor(Math.random() * 10),
    cash: 500000 + Math.floor(Math.random() * 500000),
    loyalty_to_player: 30,
    agent_state: JSON.stringify({
      role: 'lab_operator',
      source_level: 3,
      drug_focus: 'ecstasy',
      inventory: { ecstasy: 5000 + Math.floor(Math.random() * 10000) },
      heat_tolerance: 20,
      lab_purity: 90 + Math.floor(Math.random() * 10),
      weekly_output: 2000 + Math.floor(Math.random() * 3000),
    }),
  }));
}

function buildDutchExporters(): AmsterdamAgent[] {
  const exporters = [
    { name: 'Dirk "Pipeline" van der Berg', drug: 'ecstasy', tier: 5, cash: 800000 },
    { name: 'Ruud Janssen', drug: 'ecstasy', tier: 4, cash: 400000 },
    { name: 'Klaus-Peter Mulder', drug: 'ecstasy', tier: 4, cash: 350000 },
    { name: 'Hendrik "The Dutchman" Visser', drug: 'cocaine', tier: 4, cash: 600000 },
    { name: 'Marco van Dijk', drug: 'marijuana', tier: 4, cash: 300000 },
  ];
  return exporters.map((e, i) => ({
    id: deterministicId(`amsterdam-exporter-${i}`),
    agent_type: 'supplier',
    name: e.name,
    city: 'amsterdam',
    faction: null,
    personality_summary: 'Connected, cautious, professional. International drug exporters who move product across borders with established routes.',
    character_summary: null,
    backstory: `A senior figure in Amsterdam\'s export network. Has connections to labs, shipping routes, and corrupt officials across Europe. Deals with serious buyers only — no tourists, no amateurs.`,
    motivation: 'Move product internationally; maintain supply routes; avoid Interpol attention',
    status: 'active',
    heat: 8 + Math.floor(Math.random() * 12),
    cash: e.cash + Math.floor(Math.random() * 200000),
    loyalty_to_player: 25,
    agent_state: JSON.stringify({
      role: 'exporter',
      source_level: e.tier >= 5 ? 3 : 2,
      drug_focus: e.drug,
      inventory: { [e.drug]: 3000 + Math.floor(Math.random() * 7000) },
      heat_tolerance: 25,
      export_routes: ['us_east', 'us_west', 'uk'],
      tier: e.tier,
    }),
  }));
}

function buildCouriers(): AmsterdamAgent[] {
  const names = [
    'Youssef El-Amrani', 'Katja Brouwer', 'Tomasz Kowalski', 'Fatima Bensalah',
    'Erik Lindqvist', 'Amina Osman', 'Pavel Novak', 'Sophie de Graaf',
  ];
  return names.map((name, i) => ({
    id: deterministicId(`amsterdam-courier-${i}`),
    agent_type: 'companion',
    name,
    city: 'amsterdam',
    faction: null,
    personality_summary: 'Resourceful, discreet, nerve-of-steel. Professional smugglers who move packages across international borders.',
    character_summary: null,
    backstory: `A professional courier operating out of Amsterdam. Has made dozens of international runs. Knows the airports, the customs schedules, the weak points. Works for whoever pays — no loyalty, just money.`,
    motivation: 'Get paid; avoid prison; maintain clean travel documents',
    status: 'active',
    heat: Math.floor(Math.random() * 15),
    cash: 10000 + Math.floor(Math.random() * 40000),
    loyalty_to_player: 40,
    agent_state: JSON.stringify({
      companion_archetype: 'courier',
      skill_level: 50 + Math.floor(Math.random() * 40),
      available: true,
      smuggle_success_rate: 0.85 + Math.random() * 0.10,
      runs_completed: Math.floor(Math.random() * 30),
    }),
  }));
}

function buildDutchPolice(): AmsterdamAgent[] {
  const cops = [
    { name: 'Inspector Willem de Boer', rank: 'detective', attitude: 'by_the_book' },
    { name: 'Sergeant Bas Smit', rank: 'beat_cop', attitude: 'corrupt' },
    { name: 'Inspector Maarten Kok', rank: 'detective', attitude: 'corrupt' },
    { name: 'Commissaris Joost van Leeuwen', rank: 'captain', attitude: 'by_the_book' },
  ];
  return cops.map((c, i) => ({
    id: deterministicId(`amsterdam-cop-${i}`),
    agent_type: 'cop',
    name: c.name,
    city: 'amsterdam',
    faction: null,
    personality_summary: `Dutch police officer. ${c.attitude === 'corrupt' ? 'Known to look the other way for the right price.' : 'Professional but tolerant — focused on violence, not drugs.'}`,
    character_summary: null,
    backstory: `A member of the Amsterdam police. The Netherlands has a tolerant drug policy — soft drugs are practically legal, and even hard drug enforcement is relaxed compared to the US. But violence and large-scale trafficking still draw attention.`,
    motivation: c.attitude === 'corrupt' ? 'Supplement income; maintain cover; avoid internal affairs' : 'Keep the peace; focus on violent crime; follow Dutch drug policy',
    status: 'active',
    heat: 0,
    cash: c.attitude === 'corrupt' ? 50000 + Math.floor(Math.random() * 50000) : 0,
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      rank: c.rank,
      attitude: c.attitude,
      department: 'local',
      case_strength: 0,
      warrant_active: false,
      ia_heat: 0,
      corruption_level: c.attitude === 'corrupt' ? 30 + Math.floor(Math.random() * 30) : 0,
      handler_id: null,
      dutch_tolerance: true, // Special flag: less aggressive enforcement
    }),
  }));
}

function buildCoffeeShopOwners(): AmsterdamAgent[] {
  const names = [
    'Rasta Roel', 'Freek "Greenhouse" van Dam', 'Cees Dekker',
  ];
  return names.map((name, i) => ({
    id: deterministicId(`amsterdam-coffeeshop-${i}`),
    agent_type: 'supplier',
    name,
    city: 'amsterdam',
    faction: null,
    personality_summary: 'Mellow, well-connected, legitimate businessman by Dutch standards. Runs a coffee shop where cannabis is sold openly.',
    character_summary: null,
    backstory: `Owns one of Amsterdam\'s famous coffee shops. Has been in the cannabis business since the early 80s. Can source bulk quantities of high-grade Dutch marijuana at prices Americans can only dream of.`,
    motivation: 'Run the shop; supply wholesale to trusted buyers; stay within Dutch tolerance limits',
    status: 'active',
    heat: 2 + Math.floor(Math.random() * 5),
    cash: 200000 + Math.floor(Math.random() * 200000),
    loyalty_to_player: 40,
    agent_state: JSON.stringify({
      role: 'coffee_shop_owner',
      source_level: 2,
      drug_focus: 'marijuana',
      inventory: { marijuana: 500 + Math.floor(Math.random() * 1000) },
      heat_tolerance: 40, // Very tolerant — it's quasi-legal
    }),
  }));
}

function buildAmsterdamDealers(): AmsterdamAgent[] {
  const dealers = [
    { name: 'Tommy "Tourist Trap" Verstappen', rank: 'mid_level', drug: 'ecstasy' },
    { name: 'Jaap Posthumus', rank: 'established', drug: 'ecstasy' },
    { name: 'Rachid Benali', rank: 'mid_level', drug: 'cocaine' },
    { name: 'Xander de Jong', rank: 'street', drug: 'marijuana' },
    { name: 'Niels "Club King" Hofman', rank: 'established', drug: 'ecstasy' },
  ];
  return dealers.map((d, i) => ({
    id: deterministicId(`amsterdam-dealer-${i}`),
    agent_type: 'crime_boss',
    name: d.name,
    city: 'amsterdam',
    faction: null,
    personality_summary: 'Local Amsterdam dealer. Knows the scene, the clubs, the tourists. Territorial but less violent than American counterparts.',
    character_summary: null,
    backstory: `Works the Amsterdam drug scene. ${d.drug === 'ecstasy' ? 'Moves pills through the club circuit and to tourists.' : d.drug === 'cocaine' ? 'Supplies the upscale bar and restaurant crowd.' : 'Deals out of coffee shops and the Red Light District.'}`,
    motivation: 'Control local territory; make money; avoid the serious trafficking charges',
    status: 'active',
    heat: 3 + Math.floor(Math.random() * 10),
    cash: d.rank === 'established' ? 100000 + Math.floor(Math.random() * 100000) : 25000 + Math.floor(Math.random() * 25000),
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      dealer_rank: d.rank,
      drug_focus: d.drug,
      inventory: { [d.drug]: 200 + Math.floor(Math.random() * 500) },
      territory_strength: Math.floor(Math.random() * 40),
    }),
  }));
}

function buildInterpolLiaisons(): AmsterdamAgent[] {
  return [
    {
      id: deterministicId('amsterdam-interpol-0'),
      agent_type: 'cop',
      name: 'Agent Claude Beaumont',
      city: 'amsterdam',
      faction: null,
      personality_summary: 'Calm, methodical, patient. Interpol agent tracking international drug networks. Builds cases over months.',
      character_summary: null,
      backstory: 'French-born Interpol agent stationed in Amsterdam to monitor drug trafficking routes to the US and UK. Has been tracking the MDMA pipeline for years.',
      motivation: 'Build cases against major international traffickers; coordinate with DEA; dismantle export networks',
      status: 'active',
      heat: 0,
      cash: 0,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'interpol_undercover',
        attitude: 'by_the_book',
        department: 'interpol',
        case_strength: 0,
        warrant_active: false,
        ia_heat: 0,
        corruption_level: 0,
        handler_id: null,
        cover_identity: 'art dealer',
        cover_intact: true,
        cross_city: true,
      }),
    },
    {
      id: deterministicId('amsterdam-interpol-1'),
      agent_type: 'cop',
      name: 'Commissaris Eva Lindgren',
      city: 'amsterdam',
      faction: null,
      personality_summary: 'Sharp, political, connected. Senior Interpol coordinator who manages informant networks.',
      character_summary: null,
      backstory: 'Swedish Interpol coordinator based in Amsterdam. Oversees intelligence sharing between European agencies and the DEA. Has authority to request raids in multiple countries.',
      motivation: 'Coordinate international operations; manage informants; advance career through high-profile busts',
      status: 'active',
      heat: 0,
      cash: 0,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'interpol_undercover',
        attitude: 'by_the_book',
        department: 'interpol',
        case_strength: 0,
        warrant_active: false,
        ia_heat: 0,
        corruption_level: 0,
        handler_id: null,
        cross_city: true,
      }),
    },
  ];
}

function buildMoneyChangers(): AmsterdamAgent[] {
  const names = [
    'Ibrahim "The Exchange" Yilmaz', 'Chen Wei-Lin', 'Dimitri Petrov',
  ];
  return names.map((name, i) => ({
    id: deterministicId(`amsterdam-moneychanger-${i}`),
    agent_type: 'companion',
    name,
    city: 'amsterdam',
    faction: null,
    personality_summary: 'Quiet, efficient, asks no questions. Handles currency exchange and money movement with no paper trail.',
    character_summary: null,
    backstory: `Operates an informal money exchange in Amsterdam. Can convert dollars to guilders, move money between accounts, and launder cash through legitimate-looking transactions. Connected to hawala networks.`,
    motivation: 'Earn commission; avoid scrutiny; maintain network of contacts',
    status: 'active',
    heat: Math.floor(Math.random() * 8),
    cash: 100000 + Math.floor(Math.random() * 200000),
    loyalty_to_player: 35,
    agent_state: JSON.stringify({
      companion_archetype: 'money_changer',
      skill_level: 60 + Math.floor(Math.random() * 30),
      available: true,
      launder_rate: 0.08 + Math.random() * 0.07, // 8-15% fee
    }),
  }));
}

function buildClubPromoters(): AmsterdamAgent[] {
  const names = [
    'DJ Marko', 'Tanja "VIP" Kroes', 'Bram de Wit',
    'Lotte Vermeer', 'Jesse "Backstage" Huisman',
  ];
  return names.map((name, i) => ({
    id: deterministicId(`amsterdam-promoter-${i}`),
    agent_type: 'companion',
    name,
    city: 'amsterdam',
    faction: null,
    personality_summary: 'Charismatic, well-connected, always on. Knows every doorman, every DJ, every club owner in Amsterdam.',
    character_summary: null,
    backstory: `A fixture of Amsterdam\'s legendary club and rave scene. Can get you into any venue, introduce you to the right people, and arrange private parties. The 90s rave explosion made people like this indispensable.`,
    motivation: 'Stay connected; earn through commissions and deals; keep the party going',
    status: 'active',
    heat: Math.floor(Math.random() * 5),
    cash: 15000 + Math.floor(Math.random() * 20000),
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      companion_archetype: 'promoter',
      skill_level: 40 + Math.floor(Math.random() * 40),
      available: true,
      venue_connections: 3 + Math.floor(Math.random() * 5),
    }),
  }));
}

function buildHotelFixers(): AmsterdamAgent[] {
  const names = [
    'Gijs "Safe House" Wolters', 'Annemieke Bos', 'Koen van Vliet',
  ];
  return names.map((name, i) => ({
    id: deterministicId(`amsterdam-fixer-${i}`),
    agent_type: 'companion',
    name,
    city: 'amsterdam',
    faction: null,
    personality_summary: 'Discreet, reliable, knows every back alley and safe house in Amsterdam. Can arrange lodging with no questions asked.',
    character_summary: null,
    backstory: `Operates a network of safe houses, apartments, and hotel rooms across Amsterdam. Can stash people, product, or money. Has connections to the hospitality industry and the underground.`,
    motivation: 'Earn rental income; maintain safe house network; stay invisible',
    status: 'active',
    heat: Math.floor(Math.random() * 5),
    cash: 50000 + Math.floor(Math.random() * 50000),
    loyalty_to_player: 40,
    agent_state: JSON.stringify({
      companion_archetype: 'fixer',
      skill_level: 50 + Math.floor(Math.random() * 30),
      available: true,
      safe_houses: 2 + Math.floor(Math.random() * 4),
    }),
  }));
}

function buildCustomsOfficials(): AmsterdamAgent[] {
  return [
    {
      id: deterministicId('amsterdam-customs-0'),
      agent_type: 'cop',
      name: 'Officer Hans Brinkman',
      city: 'amsterdam',
      faction: null,
      personality_summary: 'Bored, underpaid, open to persuasion. Schiphol Airport customs officer who has seen it all.',
      character_summary: null,
      backstory: 'Works customs at Schiphol Airport. After 15 years of inspecting luggage, he has learned that looking the other way can be very profitable. Has a gambling problem that keeps him in need of cash.',
      motivation: 'Supplement income; avoid internal investigation; retire with a pension',
      status: 'active',
      heat: 0,
      cash: 30000,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'beat_cop',
        attitude: 'corrupt',
        department: 'local',
        case_strength: 0,
        warrant_active: false,
        ia_heat: 0,
        corruption_level: 60,
        handler_id: null,
        customs_officer: true,
        bribe_rate: 5000,
      }),
    },
    {
      id: deterministicId('amsterdam-customs-1'),
      agent_type: 'cop',
      name: 'Officer Petra Scholten',
      city: 'amsterdam',
      faction: null,
      personality_summary: 'Diligent but sympathetic. Can be bribed but it takes more effort and money.',
      character_summary: null,
      backstory: 'Senior customs inspector at Schiphol. Thorough and professional, but understands the economics of the situation. Has helped a few people through — for a significant fee.',
      motivation: 'Do the job; protect career; accept calculated risks for significant payoffs',
      status: 'active',
      heat: 0,
      cash: 15000,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'detective',
        attitude: 'corrupt',
        department: 'local',
        case_strength: 0,
        warrant_active: false,
        ia_heat: 5,
        corruption_level: 35,
        handler_id: null,
        customs_officer: true,
        bribe_rate: 10000,
      }),
    },
  ];
}

function buildGeneralNPCs(): AmsterdamAgent[] {
  const npcs = [
    { name: 'Red Light Ronnie', archetype: 'companion', role: 'street_guide', backstory: 'A street-level hustler who knows every corner of the Red Light District.' },
    { name: 'Anouk "Canal" Peeters', archetype: 'companion', role: 'fixer', backstory: 'Runs errands, delivers messages, knows who to talk to.' },
    { name: 'Big Manu', archetype: 'crime_boss', role: 'bouncer', backstory: 'Works door at multiple clubs. Controls who gets in and who gets dealt with.' },
    { name: 'Tineke Groen', archetype: 'companion', role: 'bartender', backstory: 'Bartender at a popular brown cafe. Hears everything, says nothing.' },
    { name: 'Surinamese Sam', archetype: 'crime_boss', role: 'street', backstory: 'Street dealer from the Bijlmer. Moves cocaine and weed.' },
    { name: 'Moroccan Mike', archetype: 'crime_boss', role: 'street', backstory: 'Sells hash in the Jordaan. Connected to Moroccan import networks.' },
    { name: 'Blonde Birgit', archetype: 'companion', role: 'party_girl', backstory: 'Professional party girl. Knows every after-hours spot in Amsterdam.' },
    { name: 'Turkish Tarkan', archetype: 'companion', role: 'driver', backstory: 'Unlicensed taxi driver who moves people and packages around Amsterdam.' },
    { name: 'Wim "Windmill" Geerts', archetype: 'companion', role: 'lookout', backstory: 'Former junkie turned lookout. Watches the streets for police activity.' },
    { name: 'Antillean Anton', archetype: 'crime_boss', role: 'mid_level', backstory: 'Mid-level dealer from Curacao. Runs a crew in Amsterdam-West.' },
    { name: 'Maaike Jansen', archetype: 'snitch', role: 'informant', backstory: 'Works at a hostel popular with drug tourists. Reports to Dutch police.' },
    { name: 'Ghanaian George', archetype: 'companion', role: 'muscle', backstory: 'Bouncer and enforcer. Available for hire for protection or intimidation.' },
    { name: 'Lucky Lucy', archetype: 'companion', role: 'party_girl', backstory: 'American expat who never went home. Knows the Amsterdam underground intimately.' },
    { name: 'Old Henk', archetype: 'companion', role: 'veteran', backstory: 'Been in the game since the 70s. Mostly retired but still knows everyone.' },
    { name: 'Indonesian Ina', archetype: 'companion', role: 'cook', backstory: 'Runs a late-night food stall near Leidseplein. A neutral meeting point for deals.' },
  ];

  return npcs.map((npc, i) => ({
    id: deterministicId(`amsterdam-npc-${i}`),
    agent_type: npc.archetype === 'snitch' ? 'snitch' : npc.archetype === 'crime_boss' ? 'crime_boss' : 'companion',
    name: npc.name,
    city: 'amsterdam',
    faction: null,
    personality_summary: `Amsterdam street character. ${npc.backstory}`,
    character_summary: null,
    backstory: npc.backstory,
    motivation: 'Survive; make connections; stay in the game',
    status: 'active',
    heat: Math.floor(Math.random() * 8),
    cash: 1000 + Math.floor(Math.random() * 15000),
    loyalty_to_player: 50,
    agent_state: JSON.stringify(
      npc.archetype === 'snitch'
        ? { handler_id: null, cover_intact: true }
        : npc.archetype === 'crime_boss'
          ? { dealer_rank: npc.role === 'mid_level' ? 'mid_level' : 'street', drug_focus: 'ecstasy', inventory: {}, territory_strength: 0 }
          : { companion_archetype: npc.role, skill_level: 30 + Math.floor(Math.random() * 30), available: true }
    ),
  }));
}

// ════════════════════════════════════════════════════════════
// SEED FUNCTION
// ════════════════════════════════════════════════════════════

export async function seedAmsterdam(): Promise<number> {
  const allAgents: AmsterdamAgent[] = [
    ...buildLabOperators(),
    ...buildDutchExporters(),
    ...buildCouriers(),
    ...buildDutchPolice(),
    ...buildCoffeeShopOwners(),
    ...buildAmsterdamDealers(),
    ...buildInterpolLiaisons(),
    ...buildMoneyChangers(),
    ...buildClubPromoters(),
    ...buildHotelFixers(),
    ...buildCustomsOfficials(),
    ...buildGeneralNPCs(),
  ];

  console.log(`  [amsterdam] Seeding ${allAgents.length} Amsterdam agents...`);

  const BATCH = 50;
  const cols = [
    'id', 'agent_type', 'name', 'city', 'faction',
    'personality_summary', 'character_summary', 'backstory', 'motivation',
    'status', 'heat', 'cash', 'loyalty_to_player', 'agent_state',
  ];

  for (let i = 0; i < allAgents.length; i += BATCH) {
    const batch = allAgents.slice(i, i + BATCH);
    const placeholders = batch.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ');
    const sql = `INSERT INTO agents (${cols.join(', ')}) VALUES ${placeholders}`;
    const vals = batch.flatMap(r => cols.map(c => (r as any)[c]));
    await execute(sql, vals);
  }

  console.log(`  [amsterdam] Inserted ${allAgents.length} agents`);

  // Print breakdown
  const breakdown: Record<string, number> = {};
  for (const a of allAgents) {
    breakdown[a.agent_type] = (breakdown[a.agent_type] ?? 0) + 1;
  }
  for (const [type, count] of Object.entries(breakdown)) {
    console.log(`    ${type}: ${count}`);
  }

  return allAgents.length;
}

// ════════════════════════════════════════════════════════════
// STANDALONE EXECUTION
// ════════════════════════════════════════════════════════════

async function main() {
  console.log('\n=== Amsterdam Agent Seed ===\n');
  try {
    const count = await seedAmsterdam();
    console.log(`\nDone. Seeded ${count} Amsterdam agents.\n`);
  } catch (err: any) {
    console.error('Amsterdam seed error:', err.message);
    process.exit(1);
  } finally {
    await closeDb();
  }
}

// Run if invoked directly
const isDirectRun = process.argv[1]?.replace(/\\/g, '/').includes('seed-amsterdam');
if (isDirectRun) {
  main();
}

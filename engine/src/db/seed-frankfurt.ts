/**
 * Frankfurt Agent Seed -- source city for European heroin trade.
 *
 * NOT YET WIRED IN — standalone file for future integration.
 *
 * Seeds ~90 agents specific to Frankfurt's heroin hub operations:
 *   3 Turkish Wholesalers (heroin source, L1-L3 — Balkan Route endpoint)
 *   4 Balkan Route Importers (transit network operators)
 *   6 Bahnhofsviertel Dealers (open drug market, street to established)
 *   4 German Police (harm reduction culture, trafficking-focused)
 *   2 BKA Undercover (federal narcotics — serious threat)
 *   2 Zollkriminalamt / Customs (Rhein-Main airport)
 *   3 Money Launderers (financial center infrastructure)
 *   5 Couriers (Frankfurt ↔ Amsterdam corridor, international runs)
 *   3 Safe House Operators (stash infrastructure)
 *   3 Frankfurt Fixers (logistics, introductions, local knowledge)
 *   9 Girlfriends (6 archetypes — stripper, socialite, biz_daughter, overseas, scene_girl, survivor)
 *   4 Lawyers (tiered 1-4 — Rechtsanwälte)
 *   2 Hitmen (contract killers)
 *   18 Prison Population (1 boss, 15 inmates, 2 corrupt guards — Frankfurt JVA)
 *   15 General Frankfurt NPCs (Bahnhofsviertel street life)
 *
 * Historical basis: Frankfurt's Bahnhofsviertel (train station quarter) was
 * one of Europe's most notorious open drug markets in the 1990s. Turkish
 * trafficking organizations controlled the wholesale heroin trade, sourcing
 * Afghan product via the Balkan Route (Istanbul → Belgrade → Vienna → Frankfurt).
 * Germany had the highest heroin consumption in Western Europe.
 *
 * Run after main seed: npx tsx src/db/seed-frankfurt.ts
 * Or import and call seedFrankfurt() from another script.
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

interface FrankfurtAgent {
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

/**
 * Turkish Wholesalers — the backbone of Frankfurt's heroin trade.
 * Turkish trafficking organizations controlled the Balkan Route endpoint.
 * These are source-level suppliers with direct Istanbul connections.
 */
function buildTurkishWholesalers(): FrankfurtAgent[] {
  const wholesalers = [
    {
      name: 'Mehmet "Bosporus" Yilmaz',
      level: 3,
      cash: 750000,
      personality: 'Old-school Turkish patriarch. Runs the operation like a family business. Ruthless but fair to those who show respect. Has been moving product since the 80s.',
      backstory: 'Senior figure in the Turkish heroin trade in Frankfurt. His family has operated on the Balkan Route for two generations — father ran product through Yugoslavia, son runs it through the successor states. Direct connections to Istanbul wholesalers. Operates from a kebab restaurant in the Bahnhofsviertel that serves as his office.',
    },
    {
      name: 'Osman Karagöz',
      level: 2,
      cash: 300000,
      personality: 'Quiet, careful, deeply connected to the Turkish community. Never meets anyone outside his circle without a referral.',
      backstory: 'Mid-level Turkish wholesaler who handles distribution from the Bahnhofsviertel to other German cities. Came to Frankfurt as a guest worker\'s son in the 70s. Built connections through the community, then into the heroin trade. Supplies established dealers throughout Hesse.',
    },
    {
      name: 'Kemal "The Driver" Demir',
      level: 1,
      cash: 80000,
      personality: 'Street-smart, hungry, eager to prove himself. Does the dirty work — pickups, deliveries, collections.',
      backstory: 'Young Turkish-German who works the lowest rung of the wholesale operation. Drives product from stash houses to dealers. Knows the Bahnhofsviertel like the back of his hand. Ambitious — wants to move up but the old guard keeps him in his place.',
    },
  ];

  return wholesalers.map((w, i) => ({
    id: deterministicId(`frankfurt-wholesaler-${i}`),
    agent_type: 'supplier',
    name: w.name,
    city: 'frankfurt',
    faction: null,
    personality_summary: w.personality,
    character_summary: null,
    backstory: w.backstory,
    motivation: 'Control the wholesale heroin supply; maintain Balkan Route connections; protect the family operation',
    status: 'active',
    heat: 5 + Math.floor(Math.random() * 15),
    cash: w.cash + Math.floor(Math.random() * 100000),
    loyalty_to_player: 20,
    agent_state: JSON.stringify({
      role: 'wholesaler',
      source_level: w.level,
      drug_focus: 'heroin',
      inventory: { heroin: 1000 * w.level + Math.floor(Math.random() * 2000 * w.level) },
      heat_tolerance: 25,
      supply_route: 'balkan',
      origin: 'turkish',
    }),
  }));
}

/**
 * Balkan Route Importers — transit network operators who move
 * heroin from the Balkans into Germany. Serbian, Albanian, and
 * Kosovar networks that exploited Yugoslav Wars chaos.
 */
function buildBalkanImporters(): FrankfurtAgent[] {
  const importers = [
    {
      name: 'Dragan "Belgrade" Petrović',
      drug: 'heroin',
      cash: 500000,
      backstory: 'Serbian organized crime figure who exploited the Yugoslav Wars to build a heroin pipeline. Product moves through Serbia with zero police interference — war chaos is good for business. Has connections from Istanbul to Frankfurt.',
    },
    {
      name: 'Arben Hoxha',
      drug: 'heroin',
      cash: 400000,
      backstory: 'Albanian trafficker operating the southern Balkan route through Albania and Greece into Italy, then north to Germany. Albanian networks are newer but aggressive — undercutting Turkish prices to gain market share.',
    },
    {
      name: 'Zoran Nikolić',
      drug: 'heroin',
      cash: 350000,
      backstory: 'Kosovar-Serbian middleman who handles transit through Hungary and Austria into southern Germany. Works both sides of the ethnic divide — business is business. Runs a used car dealership as cover.',
    },
    {
      name: 'Ayhan "Vienna" Özkan',
      drug: 'heroin',
      cash: 450000,
      backstory: 'Turkish-Austrian importer based in Vienna who supplies Frankfurt through the autobahn corridor. Has been running the Vienna-Frankfurt route for a decade. Connected to Turkish wholesalers on both ends.',
    },
  ];

  return importers.map((imp, i) => ({
    id: deterministicId(`frankfurt-importer-${i}`),
    agent_type: 'supplier',
    name: imp.name,
    city: 'frankfurt',
    faction: null,
    personality_summary: 'International drug importer. Moves product along the Balkan Route into Western Europe. Connected, dangerous, and experienced.',
    character_summary: null,
    backstory: imp.backstory,
    motivation: 'Move product from the Balkans into Germany; maintain transit routes; avoid BKA and Interpol',
    status: 'active',
    heat: 10 + Math.floor(Math.random() * 15),
    cash: imp.cash + Math.floor(Math.random() * 150000),
    loyalty_to_player: 20,
    agent_state: JSON.stringify({
      role: 'importer',
      source_level: 3,
      drug_focus: imp.drug,
      inventory: { heroin: 3000 + Math.floor(Math.random() * 5000) },
      heat_tolerance: 30,
      import_route: 'balkan',
      tier: 4,
    }),
  }));
}

/**
 * Bahnhofsviertel Dealers — the open drug market around
 * Frankfurt Hauptbahnhof (main train station). Internationally
 * notorious. Heroin, crack, sex work all concentrated in a few blocks.
 */
function buildBahnhofsviertelDealers(): FrankfurtAgent[] {
  const dealers = [
    { name: 'Hassan "Taunusstraße" El-Amin', rank: 'established', drug: 'heroin', cash: 120000 },
    { name: 'Fatih Çelik', rank: 'established', drug: 'heroin', cash: 90000 },
    { name: 'Mamadou Diallo', rank: 'mid_level', drug: 'heroin', cash: 40000 },
    { name: 'Nico "Kaiserstraße" Weber', rank: 'mid_level', drug: 'heroin', cash: 35000 },
    { name: 'Aleksei Volkov', rank: 'street', drug: 'heroin', cash: 8000 },
    { name: 'Ismail Güneş', rank: 'street', drug: 'heroin', cash: 6000 },
  ];

  return dealers.map((d, i) => ({
    id: deterministicId(`frankfurt-dealer-${i}`),
    agent_type: 'crime_boss',
    name: d.name,
    city: 'frankfurt',
    faction: null,
    personality_summary: `Bahnhofsviertel dealer. ${d.rank === 'established' ? 'Controls a section of the open market. Experienced, territorial, connected to Turkish wholesalers.' : d.rank === 'mid_level' ? 'Runs a small crew. Knows the police schedules and the safe spots.' : 'Street-level hustler. Desperate, dangerous, expendable.'}`,
    character_summary: null,
    backstory: `Works the open drug market around Frankfurt Hauptbahnhof. The Bahnhofsviertel is a few blocks of concentrated misery — heroin, sex work, homelessness — surrounded by one of Europe\'s richest financial districts. ${d.rank === 'established' ? 'Has earned territorial respect through years of survival.' : 'Trying to survive in one of the most competitive drug markets in Europe.'}`,
    motivation: d.rank === 'established' ? 'Control territory; maintain supplier relationships; avoid BKA attention' : 'Make money; survive; move up',
    status: 'active',
    heat: 5 + Math.floor(Math.random() * 15),
    cash: d.cash + Math.floor(Math.random() * Math.floor(d.cash * 0.5)),
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      dealer_rank: d.rank,
      drug_focus: d.drug,
      inventory: { [d.drug]: d.rank === 'established' ? 500 + Math.floor(Math.random() * 500) : 50 + Math.floor(Math.random() * 200) },
      territory_strength: d.rank === 'established' ? 30 + Math.floor(Math.random() * 20) : Math.floor(Math.random() * 15),
    }),
  }));
}

/**
 * German Police — BKA (federal), Landespolizei (state), and local.
 * German drug enforcement culture is different from US: focus on
 * trafficking networks rather than users. Harm reduction policies
 * mean less street-level enforcement.
 */
function buildGermanPolice(): FrankfurtAgent[] {
  const cops = [
    { name: 'Kriminalhauptkommissar Werner Hoffmann', rank: 'lead_detective', attitude: 'by_the_book' as const, dept: 'local' },
    { name: 'Oberkommissar Jürgen Schäfer', rank: 'detective', attitude: 'corrupt' as const, dept: 'local' },
    { name: 'Polizeihauptmeister Andrea Müller', rank: 'beat_cop', attitude: 'by_the_book' as const, dept: 'local' },
    { name: 'Polizeiobermeister Thomas Braun', rank: 'beat_cop', attitude: 'corrupt' as const, dept: 'local' },
  ];

  return cops.map((c, i) => ({
    id: deterministicId(`frankfurt-cop-${i}`),
    agent_type: 'cop',
    name: c.name,
    city: 'frankfurt',
    faction: null,
    personality_summary: `German police officer. ${c.attitude === 'corrupt' ? 'Bahnhofsviertel has ground down his idealism. Looks the other way for the right price.' : 'Professional, focused on trafficking networks. Tolerates street-level use under harm reduction policy but serious about large-scale operations.'}`,
    character_summary: null,
    backstory: `Member of the Frankfurt police. Germany\'s approach to drugs is pragmatic — supervised injection sites, methadone programs, needle exchanges. Street-level users are largely left alone. But trafficking? The BKA takes that seriously. The Bahnhofsviertel is a political headache — visible misery in a banking capital.`,
    motivation: c.attitude === 'corrupt' ? 'Supplement income; survive the Bahnhofsviertel; avoid internal affairs' : 'Disrupt trafficking networks; keep violence down; follow harm reduction policy',
    status: 'active',
    heat: 0,
    cash: c.attitude === 'corrupt' ? 40000 + Math.floor(Math.random() * 40000) : 0,
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      rank: c.rank,
      attitude: c.attitude,
      department: c.dept,
      case_strength: 0,
      warrant_active: false,
      ia_heat: 0,
      corruption_level: c.attitude === 'corrupt' ? 25 + Math.floor(Math.random() * 35) : 0,
      handler_id: null,
      harm_reduction_tolerance: true,
    }),
  }));
}

/**
 * BKA Undercover — Bundeskriminalamt (German FBI equivalent).
 * These are the serious threat. They run long-term operations
 * targeting trafficking networks, not street dealers.
 */
function buildBKAUndercover(): FrankfurtAgent[] {
  return [
    {
      id: deterministicId('frankfurt-bka-0'),
      agent_type: 'cop',
      name: 'Agent Markus Richter',
      city: 'frankfurt',
      faction: null,
      personality_summary: 'Patient, methodical, speaks fluent Turkish. BKA undercover agent embedded in the Bahnhofsviertel. Builds cases over months.',
      character_summary: null,
      backstory: 'BKA narcotics agent who has spent three years building a cover identity in the Turkish community. Poses as a small-time fence. His real target is the Balkan Route importers — the BKA wants to dismantle the supply chain, not arrest junkies.',
      motivation: 'Build cases against major traffickers; protect cover identity; coordinate with Interpol and DEA',
      status: 'active',
      heat: 0,
      cash: 0,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'undercover',
        attitude: 'by_the_book',
        department: 'federal',
        case_strength: 0,
        warrant_active: false,
        ia_heat: 0,
        corruption_level: 0,
        handler_id: null,
        cover_identity: 'fence',
        cover_intact: true,
        cross_city: false,
        target_level: 'importers',
      }),
    },
    {
      id: deterministicId('frankfurt-bka-1'),
      agent_type: 'cop',
      name: 'Kriminaloberrätin Sabine Fischer',
      city: 'frankfurt',
      faction: null,
      personality_summary: 'Senior BKA coordinator. Runs informant networks across the Bahnhofsviertel. Political, ambitious, effective.',
      character_summary: null,
      backstory: 'Senior BKA officer coordinating narcotics operations in Frankfurt. Has authority to request wiretaps, surveillance, and raids. Works closely with Interpol and the Zollkriminalamt. Her unit has taken down two major Turkish networks in the last five years.',
      motivation: 'Dismantle trafficking networks; advance career through high-profile busts; coordinate international operations',
      status: 'active',
      heat: 0,
      cash: 0,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'lead_detective',
        attitude: 'by_the_book',
        department: 'federal',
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

/**
 * Zollkriminalamt — German customs criminal investigation.
 * Controls Rhein-Main airport. Less drug-focused than Dutch
 * customs at Schiphol, but not asleep.
 */
function buildCustomsOfficials(): FrankfurtAgent[] {
  return [
    {
      id: deterministicId('frankfurt-customs-0'),
      agent_type: 'cop',
      name: 'Zollinspektor Karl-Heinz Neumann',
      city: 'frankfurt',
      faction: null,
      personality_summary: 'Thorough but overwhelmed. Rhein-Main processes millions of packages — he can\'t check them all. Focuses on flagged shipments.',
      character_summary: null,
      backstory: 'Customs inspector at Frankfurt Rhein-Main airport. The airport handles massive international cargo volume — business documents, industrial parts, consumer goods. Drug packages are needles in a haystack here, unlike Schiphol where every Amsterdam-origin package is suspect.',
      motivation: 'Do the job; hit inspection quotas; flag suspicious patterns',
      status: 'active',
      heat: 0,
      cash: 0,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'detective',
        attitude: 'by_the_book',
        department: 'local',
        case_strength: 0,
        warrant_active: false,
        ia_heat: 0,
        corruption_level: 0,
        handler_id: null,
        customs_officer: true,
        bribe_rate: 15000,  // Harder to bribe than Amsterdam customs
      }),
    },
    {
      id: deterministicId('frankfurt-customs-1'),
      agent_type: 'cop',
      name: 'Zollsekretär Uwe Hartmann',
      city: 'frankfurt',
      faction: null,
      personality_summary: 'Underpaid, bored with cargo inspections. Has learned that some packages are better left unopened.',
      character_summary: null,
      backstory: 'Junior customs officer at Rhein-Main. Works the night cargo shift where oversight is minimal. Has been approached by Turkish networks and accepted payments to wave through specific shipments. Tells himself it\'s victimless.',
      motivation: 'Supplement income; avoid getting caught; keep the arrangement quiet',
      status: 'active',
      heat: 0,
      cash: 25000,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'beat_cop',
        attitude: 'corrupt',
        department: 'local',
        case_strength: 0,
        warrant_active: false,
        ia_heat: 0,
        corruption_level: 45,
        handler_id: null,
        customs_officer: true,
        bribe_rate: 8000,
      }),
    },
  ];
}

/**
 * Money Launderers — Frankfurt is Germany's financial capital.
 * Deutsche Börse, Bundesbank, international banks. The contrast
 * between the Bahnhofsviertel and the banking towers creates
 * natural laundering infrastructure.
 */
function buildMoneyLaunderers(): FrankfurtAgent[] {
  const launderers = [
    {
      name: 'Viktor "The Banker" Schreiber',
      method: 'banking',
      fee: 0.10,
      cash: 400000,
      backstory: 'Former Deutsche Bank compliance officer who went private. Knows exactly how to move money through the banking system without triggering alerts. Shell companies in Luxembourg, accounts in Liechtenstein. Expensive but untraceable.',
    },
    {
      name: 'Hüseyin Arslan',
      method: 'hawala',
      fee: 0.06,
      cash: 200000,
      backstory: 'Runs an informal hawala network through Turkish and Kurdish communities across Europe. Money goes in at Frankfurt, comes out in Istanbul, London, or Amsterdam. No paper trail, no banks involved. The traditional way.',
    },
    {
      name: 'Gao Liang',
      method: 'trade_invoice',
      fee: 0.12,
      cash: 350000,
      backstory: 'Chinese businessman who launders money through over-invoiced import/export transactions. Containers of cheap goods from Shenzhen are invoiced at ten times their value — the difference is clean money. Frankfurt\'s cargo hub makes this seamless.',
    },
  ];

  return launderers.map((l, i) => ({
    id: deterministicId(`frankfurt-launderer-${i}`),
    agent_type: 'companion',
    name: l.name,
    city: 'frankfurt',
    faction: null,
    personality_summary: 'Professional money launderer. Frankfurt\'s financial infrastructure makes this city ideal for cleaning drug proceeds.',
    character_summary: null,
    backstory: l.backstory,
    motivation: 'Earn fees; maintain clean front; avoid financial crimes investigation',
    status: 'active',
    heat: Math.floor(Math.random() * 10),
    cash: l.cash + Math.floor(Math.random() * 100000),
    loyalty_to_player: 30,
    agent_state: JSON.stringify({
      companion_archetype: 'money_changer',
      skill_level: 60 + Math.floor(Math.random() * 30),
      available: true,
      launder_rate: l.fee,
      launder_method: l.method,
    }),
  }));
}

/**
 * Couriers — handle the Frankfurt ↔ Amsterdam corridor and
 * international shipping via Rhein-Main airport.
 */
function buildCouriers(): FrankfurtAgent[] {
  const names = [
    'Tarek Hamid',
    'Anna-Lena Vogel',
    'Radoslav Ivanov',
    'Yasemin Öztürk',
    'Piotr Wójcik',
  ];

  return names.map((name, i) => ({
    id: deterministicId(`frankfurt-courier-${i}`),
    agent_type: 'companion',
    name,
    city: 'frankfurt',
    faction: null,
    personality_summary: 'Professional courier. Moves product between Frankfurt and Amsterdam, and internationally via Rhein-Main airport. Knows the Schengen borders and the cargo schedules.',
    character_summary: null,
    backstory: `Courier operating out of Frankfurt. The Frankfurt-Amsterdam corridor is a 4-hour drive through Schengen open borders — no customs, no checkpoints. ${i < 2 ? 'Specializes in the Amsterdam run — MDMA one way, heroin the other.' : 'Handles international shipments through Rhein-Main. Business traveler cover makes airport runs low-profile.'}`,
    motivation: 'Get paid; avoid arrest; maintain clean travel documents',
    status: 'active',
    heat: Math.floor(Math.random() * 12),
    cash: 15000 + Math.floor(Math.random() * 30000),
    loyalty_to_player: 40,
    agent_state: JSON.stringify({
      companion_archetype: 'courier',
      skill_level: 50 + Math.floor(Math.random() * 40),
      available: true,
      smuggle_success_rate: 0.88 + Math.random() * 0.08,
      runs_completed: Math.floor(Math.random() * 40),
      preferred_route: i < 2 ? 'amsterdam_corridor' : 'international',
    }),
  }));
}

/**
 * Safe House Operators — stash houses and hideouts in Frankfurt.
 */
function buildSafeHouseOperators(): FrankfurtAgent[] {
  const operators = [
    { name: 'Dieter "Keller" Fuchs', houses: 4, backstory: 'Owns several basement apartments in Sachsenhausen. Rents to people who don\'t want to be found. No questions, cash only.' },
    { name: 'Leyla Başaran', houses: 3, backstory: 'Turkish-German woman who manages a network of apartments in Gallus and Griesheim. Her tenants include couriers, dealers on the run, and product stashes.' },
    { name: 'Bogdan Tomić', houses: 5, backstory: 'Serbian property manager who bought cheap apartments in the 80s when nobody wanted to live near the Bahnhofsviertel. Now rents them as safe houses at premium rates.' },
  ];

  return operators.map((op, i) => ({
    id: deterministicId(`frankfurt-safehouse-${i}`),
    agent_type: 'companion',
    name: op.name,
    city: 'frankfurt',
    faction: null,
    personality_summary: 'Discreet property operator. Provides safe houses and stash locations throughout Frankfurt. Cash only, no questions.',
    character_summary: null,
    backstory: op.backstory,
    motivation: 'Earn rental income; maintain property network; stay invisible to authorities',
    status: 'active',
    heat: Math.floor(Math.random() * 5),
    cash: 80000 + Math.floor(Math.random() * 60000),
    loyalty_to_player: 35,
    agent_state: JSON.stringify({
      companion_archetype: 'fixer',
      skill_level: 50 + Math.floor(Math.random() * 25),
      available: true,
      safe_houses: op.houses,
    }),
  }));
}

/**
 * Frankfurt Fixers — local knowledge, introductions, logistics.
 */
function buildFixers(): FrankfurtAgent[] {
  const fixers = [
    {
      name: 'Erkan "Bahnhof" Polat',
      backstory: 'Born and raised in the Bahnhofsviertel. Knows every dealer, every cop, every corner. Can make introductions to the Turkish wholesalers — for a price. Nobody gets access to the real suppliers without going through someone like Erkan.',
    },
    {
      name: 'Svetlana Kovalenko',
      backstory: 'Ukrainian woman who runs a translation and logistics service. Officially helps businesses navigate German bureaucracy. Unofficially connects Eastern European networks with German operations. Speaks six languages.',
    },
    {
      name: 'Jens-Peter "JP" Hartmann',
      backstory: 'German lawyer turned fixer. Lost his license after a money laundering conviction. Now uses his legal knowledge and connections to help people navigate the criminal underworld. Knows every judge, every prosecutor, every loophole.',
    },
  ];

  return fixers.map((f, i) => ({
    id: deterministicId(`frankfurt-fixer-${i}`),
    agent_type: 'companion',
    name: f.name,
    city: 'frankfurt',
    faction: null,
    personality_summary: 'Frankfurt fixer. Local knowledge, connections, and logistics. The person you need to know before you can know anyone else.',
    character_summary: null,
    backstory: f.backstory,
    motivation: 'Earn through connections; maintain network; stay useful to all sides',
    status: 'active',
    heat: Math.floor(Math.random() * 8),
    cash: 30000 + Math.floor(Math.random() * 40000),
    loyalty_to_player: 45,
    agent_state: JSON.stringify({
      companion_archetype: 'fixer',
      skill_level: 55 + Math.floor(Math.random() * 35),
      available: true,
    }),
  }));
}

/**
 * Girlfriends — 6 archetypes matching the global pattern.
 * Frankfurt's women reflect its split identity: Bahnhofsviertel
 * survival and Sachsenhausen/Westend sophistication.
 */
function buildGirlfriends(): FrankfurtAgent[] {
  const girlfriends = [
    { name: 'Katja "Kat" Lehmann', archetype: 'stripper',
      backstory: 'Works at Kaiser Kino in the Bahnhofsviertel. Tough, seen everything. Knows the heroin trade intimately from the customer side. Protective but damaged.' },
    { name: 'Elif Yıldırım', archetype: 'stripper',
      backstory: 'Turkish-German dancer in Sachsenhausen clubs. Beautiful, street-smart, connected to both the Turkish community and the nightlife scene. Fiercely independent.' },
    { name: 'Charlotte von Hessen', archetype: 'socialite',
      backstory: 'Old money Frankfurt family. Runs in banking circles, attends gallery openings and opera premieres. Bored with respectable life, drawn to danger. Useful for laundering connections.' },
    { name: 'Maren Engel', archetype: 'socialite',
      backstory: 'PR executive for Frankfurt nightclubs. Knows every promoter, every DJ, every venue owner. Can get you into any room in the city. High maintenance, high value.' },
    { name: 'Ingrid Schäfer', archetype: 'biz_daughter',
      backstory: 'Daughter of a Hessian real estate developer. Family money, family connections, family lawyers. She can open doors that money alone cannot. Naive about the trade but learns fast.' },
    { name: 'Oksana Kovalchuk', archetype: 'overseas',
      backstory: 'Ukrainian woman who came to Frankfurt following the money. Smart, calculating, multilingual. Navigates between the Eastern European networks and German society with ease. Survival instinct honed by growing up in post-Soviet chaos.' },
    { name: 'Tanja "Tanz" Krüger', archetype: 'scene_girl',
      backstory: 'Techno scene fixture. Dorian Gray regular, knows every DJ and dealer in the Frankfurt rave underground. Lives for the music and the nightlife. Connected to the ecstasy pipeline through the club circuit.' },
    { name: 'Sabine Wolff', archetype: 'scene_girl',
      backstory: 'Art student at the Städelschule. Moves between the gallery scene and the underground. Knows the Sachsenhausen crowd and the after-hours spots. Creative, unpredictable, loyal once committed.' },
    { name: 'Fatima El-Amin', archetype: 'survivor',
      backstory: 'Former heroin addict who got clean through the Drogennotdienst program. Now works at the needle exchange. Understands the Bahnhofsviertel better than anyone — she lived it. Toughest woman in Frankfurt.' },
  ];

  return girlfriends.map((gf, i) => ({
    id: deterministicId(`frankfurt-girlfriend-${i}`),
    agent_type: 'girlfriend',
    name: gf.name,
    city: 'frankfurt',
    faction: null,
    personality_summary: `Frankfurt ${gf.archetype}. ${gf.backstory.split('.')[0]}.`,
    character_summary: null,
    backstory: gf.backstory,
    motivation: 'Find security; navigate the life; protect what matters',
    status: 'active',
    heat: Math.floor(Math.random() * 5),
    cash: gf.archetype === 'socialite' || gf.archetype === 'biz_daughter'
      ? 20000 + Math.floor(Math.random() * 30000)
      : 2000 + Math.floor(Math.random() * 8000),
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      girlfriend_archetype: gf.archetype,
      available: true,
    }),
  }));
}

/**
 * Lawyers — German criminal defense attorneys (Strafverteidiger).
 * Tiered 1-4 matching the game's lawyer system.
 */
function buildLawyers(): FrankfurtAgent[] {
  const lawyers = [
    { name: 'Rechtsanwalt Thomas Berger', tier: 1, cash: 30000,
      backstory: 'Low-end criminal defense. Takes legal aid cases. Overworked, underpaid, but knows the system. Your first call when you can\'t afford better.' },
    { name: 'Rechtsanwältin Dr. Petra Richter', tier: 2, cash: 80000,
      backstory: 'Competent Frankfurt defense attorney. Handles drug cases regularly. Knows the prosecutors personally. Can negotiate — won\'t miracle you out, but won\'t let you rot either.' },
    { name: 'Rechtsanwalt Klaus-Dieter Hoffmann', tier: 3, cash: 200000,
      backstory: 'Senior partner at a Frankfurt criminal defense firm. Former prosecutor who switched sides. Knows every procedural trick, every evidentiary weakness. Expensive but worth it for serious charges.' },
    { name: 'Prof. Dr. Hans-Joachim Steinberg', tier: 4, cash: 500000,
      backstory: 'Elite Frankfurt defense attorney. Teaches criminal law at Goethe University. Has gotten cartel figures acquitted on technicalities. His hourly rate is obscene. His results are worth it. Connected to judges, prosecutors, and politicians.' },
  ];

  return lawyers.map((l, i) => ({
    id: deterministicId(`frankfurt-lawyer-${i}`),
    agent_type: 'lawyer',
    name: l.name,
    city: 'frankfurt',
    faction: null,
    personality_summary: `Tier ${l.tier} German criminal defense lawyer. ${l.tier >= 3 ? 'Highly effective, deeply connected.' : 'Gets the job done within budget.'}`,
    character_summary: null,
    backstory: l.backstory,
    motivation: 'Win cases; earn fees; maintain reputation',
    status: 'active',
    heat: 0,
    cash: l.cash,
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      lawyer_tier: l.tier,
    }),
  }));
}

/**
 * Hitmen — contract killers operating in Frankfurt.
 */
function buildHitmen(): FrankfurtAgent[] {
  const hitmen = [
    { name: 'Miroslav "The Serb" Janković',
      backstory: 'Former Yugoslav Wars veteran. Came to Frankfurt as a refugee, brought his skills with him. Cold, professional, speaks little. Works for anyone — Turkish, Albanian, German. Prefers a knife but owns a CZ 75.' },
    { name: 'Torsten "Stille" Engel',
      backstory: 'German ex-soldier, dishonorably discharged. Quiet to the point of unnerving. Lives in a studio apartment in Fechenheim with nothing on the walls. Takes contracts through intermediaries only. Clean work, no witnesses.' },
  ];

  return hitmen.map((h, i) => ({
    id: deterministicId(`frankfurt-hitman-${i}`),
    agent_type: 'hitman',
    name: h.name,
    city: 'frankfurt',
    faction: null,
    personality_summary: 'Contract killer. Professional, precise, no loyalty beyond the paycheck.',
    character_summary: null,
    backstory: h.backstory,
    motivation: 'Complete contracts; get paid; leave no trace',
    status: 'active',
    heat: Math.floor(Math.random() * 10),
    cash: 25000 + Math.floor(Math.random() * 25000),
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      skill: 65 + Math.floor(Math.random() * 25),
      kills: 5 + Math.floor(Math.random() * 15),
      available: true,
    }),
  }));
}

/**
 * Prison Population — Frankfurt JVA (Justizvollzugsanstalt).
 * German prisons are less violent than US but still have an
 * internal economy and hierarchy. Useful for connections.
 */
function buildPrisonPopulation(): FrankfurtAgent[] {
  const agents: FrankfurtAgent[] = [];

  // Prison Boss
  agents.push({
    id: deterministicId('frankfurt-prison-boss'),
    agent_type: 'crime_boss',
    name: 'Murat "Der Pate" Aydın',
    city: 'frankfurt',
    faction: null,
    personality_summary: 'Controls Frankfurt JVA. Turkish organized crime figure serving 12 years for trafficking. Still runs operations from inside through family and lawyers.',
    character_summary: null,
    backstory: 'Former Balkan Route heavyweight who got caught in a BKA sting. Serving 12 years but running the prison like a business. Controls contraband flow, protection, and internal commerce. His outside network is still active — he just manages it through visits and coded letters.',
    motivation: 'Control facility; run internal economy; maintain outside connections; prepare for release',
    status: 'active',
    heat: 0,
    cash: 5000,
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      location: 'prison',
      role: 'prison_boss',
      dealer_rank: 'kingpin',
      drug_focus: 'heroin',
      inventory: {},
      territory_strength: 80,
    }),
  });

  // Prison inmates — rotating roles
  const inmates = [
    { name: 'Albanian Agim', role: 'block_leader' },
    { name: 'Bekir "B-Block" Çetin', role: 'enforcer' },
    { name: 'Ronnie Roth', role: 'hustler' },
    { name: 'Dimitri Kazakov', role: 'connected_inmate' },
    { name: 'Stille Stefan', role: 'informant' },
    { name: 'Günther "Gülle" Brandt', role: 'general_pop' },
    { name: 'Yusuf Kara', role: 'block_leader' },
    { name: 'Polish Pawel', role: 'enforcer' },
    { name: 'Axel Eisenberg', role: 'hustler' },
    { name: 'Enver Hoxha Jr.', role: 'connected_inmate' },
    { name: 'Ratte Rainer', role: 'informant' },
    { name: 'Mohammed Al-Rashid', role: 'general_pop' },
    { name: 'Dietmar Fuchs', role: 'general_pop' },
    { name: 'Kosovar Kastriot', role: 'enforcer' },
    { name: 'Nigerian Nkem', role: 'hustler' },
  ];

  for (const [i, inmate] of inmates.entries()) {
    agents.push({
      id: deterministicId(`frankfurt-prisoner-${i}`),
      agent_type: inmate.role === 'informant' ? 'snitch' : 'crime_boss',
      name: inmate.name,
      city: 'frankfurt',
      faction: null,
      personality_summary: `Prison ${inmate.role.replace(/_/g, ' ')}. ${inmate.role === 'connected_inmate' ? 'Former trafficker with valuable outside connections.' : 'Part of the internal prison economy.'}`,
      character_summary: null,
      backstory: `Incarcerated in Frankfurt JVA. ${inmate.role === 'block_leader' ? 'Runs a section of the prison. Respected and feared.' : inmate.role === 'enforcer' ? 'The muscle. Handles debts and discipline.' : inmate.role === 'hustler' ? 'Trades cigarettes, phone time, drugs, information. The prison economy runs through people like this.' : inmate.role === 'connected_inmate' ? 'Former mid-level trafficker. Still has outside connections that make him valuable.' : inmate.role === 'informant' ? 'Feeds information to guards and BKA in exchange for privileges. Dangerous to trust.' : 'Doing time. Keeping his head down. Available for work.'}`,
      motivation: inmate.role === 'connected_inmate' ? 'Make connections; plan for release; trade information' : 'Survive; build standing; run hustles',
      status: 'active',
      heat: 0,
      cash: Math.floor(Math.random() * 500),
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        location: 'prison',
        role: inmate.role,
        ...(inmate.role !== 'informant' ? { dealer_rank: 'street', drug_focus: 'heroin', inventory: {}, territory_strength: 0 } : { handler_id: null, cover_intact: true }),
      }),
    });
  }

  // Corrupt guards
  const guards = [
    { name: 'Justizvollzugsbeamter Heinz Krug',
      backstory: 'Senior guard at Frankfurt JVA. Thirty years on the job, burned out, underpaid. Smuggles phones and drugs for inmates who can pay. Tells himself he\'s retiring soon anyway.' },
    { name: 'Justizvollzugsbeamtin Silke Braun',
      backstory: 'Younger guard who got drawn into smuggling through a relationship with an inmate. In too deep to get out. Moves smaller items — phones, cigarettes, benzos.' },
  ];

  for (const [i, guard] of guards.entries()) {
    agents.push({
      id: deterministicId(`frankfurt-guard-${i}`),
      agent_type: 'supplier',
      name: guard.name,
      city: 'frankfurt',
      faction: null,
      personality_summary: 'Corrupt prison guard. Bribeable, smuggling channel into the facility.',
      character_summary: null,
      backstory: guard.backstory,
      motivation: 'Make extra money; stay employed; don\'t get caught',
      status: 'active',
      heat: 0,
      cash: 15000 + Math.floor(Math.random() * 15000),
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        location: 'prison',
        role: 'corrupt_guard',
        bribe_rate: 500 + Math.floor(Math.random() * 500),
      }),
    });
  }

  return agents;
}

/**
 * General Frankfurt NPCs — Bahnhofsviertel street life and atmosphere.
 * The human landscape of one of Europe's most notorious drug markets.
 */
function buildGeneralNPCs(): FrankfurtAgent[] {
  const npcs = [
    { name: 'Taunusstraße Toni', archetype: 'crime_boss', role: 'street', backstory: 'Gaunt street dealer who works the main drag. Sells single bags to junkies. Has been arrested dozens of times but always comes back.' },
    { name: 'Moroccan Mustafa', archetype: 'crime_boss', role: 'mid_level', backstory: 'Moroccan hash dealer who also moves small quantities of heroin. Works the cafes and late-night döner shops.' },
    { name: 'Big Bertha', archetype: 'companion', role: 'bartender', backstory: 'Runs a dive bar on Elbestraße. Serves drinks to dealers, junkies, and cops alike. Neutral ground. Hears everything.' },
    { name: 'Schiller', archetype: 'companion', role: 'veteran', backstory: 'Old-timer who has been in the Bahnhofsviertel since the 70s. Heroin addict turned survivor. Knows the entire history of the scene. Useful for introductions.' },
    { name: 'Kurdish Kadir', archetype: 'companion', role: 'driver', backstory: 'Unlicensed taxi driver with a beaten Mercedes. Moves people and packages around Frankfurt and to the airport. No questions.' },
    { name: 'Nadja Petrova', archetype: 'companion', role: 'party_girl', backstory: 'Russian woman who works the clubs in Sachsenhausen. Connected to both the nightlife and the Russian speakers in the trade.' },
    { name: 'Apotheker Anton', archetype: 'companion', role: 'street_guide', backstory: 'Former pharmacist who lost his license. Now sells diverted methadone and pharmaceutical opioids on the side. Knows the harm reduction clinics.' },
    { name: 'Somali Said', archetype: 'crime_boss', role: 'street', backstory: 'Somali refugee turned street dealer. Works the edges of the Bahnhofsviertel. Desperate, unpredictable.' },
    { name: 'Hauptbahnhof Hannah', archetype: 'snitch', role: 'informant', backstory: 'Social worker at the needle exchange who reports to the BKA. Genuinely cares about the addicts but provides intelligence on dealers in exchange for funding.' },
    { name: 'Gypsy George', archetype: 'companion', role: 'lookout', backstory: 'Romanian Roma who works as a lookout for dealers in the Bahnhofsviertel. Watches for police and rival crews. Cheap but unreliable.' },
    { name: 'Banker Bruno', archetype: 'companion', role: 'fixer', backstory: 'Lower-level Deutsche Bank employee by day. Knows how to set up accounts and move small amounts. The irony of the banking towers overlooking the drug market isn\'t lost on him.' },
    { name: 'Westend Walid', archetype: 'crime_boss', role: 'mid_level', backstory: 'Lebanese-German dealer who works the upscale Westend neighborhood. Cocaine and party drugs for the banker crowd. Different world from the Bahnhofsviertel.' },
    { name: 'Sachsenhausen Susi', archetype: 'companion', role: 'bartender', backstory: 'Bartender in the Sachsenhausen nightlife strip. The south side of the Main river is where Frankfurt parties. She knows who\'s buying.' },
    { name: 'Alter Fritz', archetype: 'companion', role: 'veteran', backstory: 'Retired Bundeswehr soldier who guards a parking garage used for deals. Takes a cut for security. Old, tough, reliable.' },
    { name: 'Pakistani Pervez', archetype: 'companion', role: 'cook', backstory: 'Runs a late-night food stall near the Hauptbahnhof. Neutral meeting point. Everyone eats here — dealers, cops, addicts, bankers stumbling home.' },
  ];

  return npcs.map((npc, i) => ({
    id: deterministicId(`frankfurt-npc-${i}`),
    agent_type: npc.archetype === 'snitch' ? 'snitch' : npc.archetype === 'crime_boss' ? 'crime_boss' : 'companion',
    name: npc.name,
    city: 'frankfurt',
    faction: null,
    personality_summary: `Frankfurt street character. ${npc.backstory}`,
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
          ? { dealer_rank: npc.role === 'mid_level' ? 'mid_level' : 'street', drug_focus: 'heroin', inventory: {}, territory_strength: 0 }
          : { companion_archetype: npc.role, skill_level: 30 + Math.floor(Math.random() * 30), available: true }
    ),
  }));
}

// ════════════════════════════════════════════════════════════
// SEED FUNCTION
// ════════════════════════════════════════════════════════════

export async function seedFrankfurt(): Promise<number> {
  const allAgents: FrankfurtAgent[] = [
    ...buildTurkishWholesalers(),
    ...buildBalkanImporters(),
    ...buildBahnhofsviertelDealers(),
    ...buildGermanPolice(),
    ...buildBKAUndercover(),
    ...buildCustomsOfficials(),
    ...buildMoneyLaunderers(),
    ...buildCouriers(),
    ...buildSafeHouseOperators(),
    ...buildFixers(),
    ...buildGirlfriends(),
    ...buildLawyers(),
    ...buildHitmen(),
    ...buildPrisonPopulation(),
    ...buildGeneralNPCs(),
  ];

  console.log(`  [frankfurt] Seeding ${allAgents.length} Frankfurt agents...`);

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

  console.log(`  [frankfurt] Inserted ${allAgents.length} agents`);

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
  console.log('\n=== Frankfurt Agent Seed ===\n');
  try {
    const count = await seedFrankfurt();
    console.log(`\nDone. Seeded ${count} Frankfurt agents.\n`);
  } catch (err: any) {
    console.error('Frankfurt seed error:', err.message);
    process.exit(1);
  } finally {
    await closeDb();
  }
}

const isDirectRun = process.argv[1]?.replace(/\\/g, '/').includes('seed-frankfurt');
if (isDirectRun) {
  main();
}

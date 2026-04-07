/**
 * Medellin Agent Seed -- source country AI characters.
 *
 * Seeds ~46 agents specific to Medellin's cocaine source operations:
 *   3 Lab Operators (coca paste -> cocaine HCl processing)
 *   5 Cartel Lieutenants (high-tier suppliers, cartel structure)
 *   5 Transportistas (smuggling specialists)
 *   4 Colombian Police (Policia Nacional, heavily corrupt)
 *   3 Sicarios (contract killers, muscle-for-hire)
 *   3 Traquetos (mid-level traffickers)
 *   2 DEA Bogota (undercover American agents)
 *   3 Money Launderers (peso exchange, gold, real estate)
 *   3 Finca Contacts (rural coca farm connections)
 *   15 General Medellin NPCs (street life, atmosphere)
 *
 * Run after main seed: npx tsx src/db/seed-medellin.ts
 * Or import and call seedMedellin() from another script.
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

interface MedellinAgent {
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

function buildLabOperators(): MedellinAgent[] {
  const labs = [
    { name: 'Don Alejandro "El Quimico" Restrepo', purity: 95, output: 3000, cash: 800000 },
    { name: 'Carlos "Pasta Base" Munoz', purity: 88, output: 2000, cash: 500000 },
    { name: 'Dr. Helena Cortes', purity: 92, output: 1500, cash: 600000 },
  ];
  return labs.map((lab, i) => ({
    id: deterministicId(`seed-medellin-lab-${i}`),
    agent_type: 'supplier',
    name: lab.name,
    city: 'medellin',
    faction: null,
    personality_summary: 'Meticulous, paranoid, proud of purity. These are the chemists who turn coca paste into cocaine hydrochloride in jungle labs.',
    character_summary: null,
    backstory: `Operates a cocaine processing laboratory in the hills outside Medellin. Learned chemistry from the old Medellin cartel days — some trained under Escobar\'s chemists before \'93. Processes coca paste from campesino farms into pure cocaine HCl. The lab moves every few months to avoid DAS and DEA raids.`,
    motivation: 'Produce the purest cocaine; protect the lab location; maintain relationships with trusted buyers only',
    status: 'active',
    heat: 5 + Math.floor(Math.random() * 10),
    cash: lab.cash + Math.floor(Math.random() * 200000),
    loyalty_to_player: 25,
    agent_state: JSON.stringify({
      role: 'lab_operator',
      source_level: 3,
      drug_focus: 'cocaine',
      inventory: { cocaine: 3000 + Math.floor(Math.random() * 5000) },
      heat_tolerance: 15,
      lab_purity: lab.purity,
      weekly_output: lab.output + Math.floor(Math.random() * 1000),
    }),
  }));
}

function buildCartelLieutenants(): MedellinAgent[] {
  const lieutenants = [
    { name: 'El Lobo', tier: 5, cash: 2000000, territory: 'envigado', tribute: true },
    { name: 'La Viuda', tier: 5, cash: 1500000, territory: 'bello', tribute: true },
    { name: 'Pacho "Numeros" Herrera Jr', tier: 4, cash: 800000, territory: 'itagui', tribute: false },
    { name: 'Don Fernando Ochoa', tier: 5, cash: 1800000, territory: 'el_poblado', tribute: true },
    { name: 'Rodrigo "El Gordo" Castano', tier: 4, cash: 500000, territory: 'aranjuez', tribute: false },
  ];
  return lieutenants.map((lt, i) => ({
    id: deterministicId(`seed-medellin-cartel-${i}`),
    agent_type: 'supplier',
    name: lt.name,
    city: 'medellin',
    faction: null,
    personality_summary: 'Ruthless, calculated, commands absolute respect. A cartel lieutenant who controls territory, labs, and smuggling routes. Violence is a business tool.',
    character_summary: null,
    backstory: `A senior figure in Medellin\'s post-Escobar cocaine hierarchy. After Pablo\'s death in \'93, the old cartel fragmented into competing factions. ${lt.name} carved out territory through a combination of violence and business acumen. Controls cocaine processing, distribution, and export from the ${lt.territory} sector. Has connections to corrupt military, politicians, and police at every level.`,
    motivation: 'Control territory; maximize cocaine exports; eliminate competition; maintain cartel discipline',
    status: 'active',
    heat: 10 + Math.floor(Math.random() * 15),
    cash: lt.cash + Math.floor(Math.random() * 500000),
    loyalty_to_player: 20,
    agent_state: JSON.stringify({
      role: 'cartel_lieutenant',
      source_level: lt.tier >= 5 ? 3 : 2,
      drug_focus: 'cocaine',
      inventory: { cocaine: 5000 + Math.floor(Math.random() * 10000) },
      heat_tolerance: 30,
      tier: lt.tier,
      cartel_rank: lt.tier >= 5 ? 'jefe' : 'teniente',
      territory: lt.territory,
      tribute_collector: lt.tribute,
      sicarios_available: 2 + Math.floor(Math.random() * 4),
    }),
  }));
}

function buildTransportistas(): MedellinAgent[] {
  const transportistas = [
    { name: 'Captain Miguel "Tiburon" Vega', method: 'go_fast_boat', runs: 45, rate: 0.92 },
    { name: 'Pedro "Lancha" Molina', method: 'go_fast_boat', runs: 30, rate: 0.88 },
    { name: 'Arturo "El Piloto" Gomez', method: 'air_drop', runs: 22, rate: 0.90 },
    { name: 'Rosa "La Mula" Jimenez', method: 'body_swallow', runs: 60, rate: 0.95 },
    { name: 'Enrique "Container" Davila', method: 'commercial_freight', runs: 15, rate: 0.97 },
  ];
  return transportistas.map((t, i) => ({
    id: deterministicId(`seed-medellin-transport-${i}`),
    agent_type: 'companion',
    name: t.name,
    city: 'medellin',
    faction: null,
    personality_summary: 'Nerves of steel, meticulous planner, lives for the run. A professional smuggler who moves cocaine from Colombia to the United States.',
    character_summary: null,
    backstory: `A transportista — the critical link between Colombian labs and American streets. ${t.method === 'go_fast_boat' ? 'Runs go-fast boats through the Caribbean, outrunning Coast Guard cutters at 60 knots.' : t.method === 'air_drop' ? 'Flies single-engine Cessnas low over the Gulf, dropping loads in the Florida Keys or Everglades at night.' : t.method === 'body_swallow' ? 'A veteran mule who has swallowed cocaine pellets dozens of times. Knows the medical risks intimately — has seen others die from ruptured condoms.' : 'Works the container shipping routes, hiding cocaine in legitimate cargo through Cartagena and Buenaventura ports.'} Has completed ${t.runs} successful runs.`,
    motivation: 'Get paid; survive the run; avoid DEA and Coast Guard; maintain routes',
    status: 'active',
    heat: 5 + Math.floor(Math.random() * 15),
    cash: 30000 + Math.floor(Math.random() * 70000),
    loyalty_to_player: 35,
    agent_state: JSON.stringify({
      companion_archetype: 'transportista',
      skill_level: 60 + Math.floor(Math.random() * 30),
      available: true,
      smuggle_success_rate: t.rate,
      runs_completed: t.runs,
      preferred_method: t.method,
    }),
  }));
}

function buildColombianPolice(): MedellinAgent[] {
  const cops = [
    { name: 'Colonel Oscar Ramirez', rank: 'captain', attitude: 'corrupt' as const, corruption: 65, cash: 150000 },
    { name: 'Sargento Luis "Plata" Beltran', rank: 'beat_cop', attitude: 'corrupt' as const, corruption: 70, cash: 80000 },
    { name: 'Inspector Maria Duque', rank: 'detective', attitude: 'by_the_book' as const, corruption: 5, cash: 0 },
    { name: 'Capitan Jorge "El Ciego" Torres', rank: 'detective', attitude: 'corrupt' as const, corruption: 55, cash: 100000 },
  ];
  return cops.map((c, i) => ({
    id: deterministicId(`seed-medellin-cop-${i}`),
    agent_type: 'cop',
    name: c.name,
    city: 'medellin',
    faction: null,
    personality_summary: c.attitude === 'corrupt'
      ? `Colombian Policia Nacional. Plata o plomo — chose plata a long time ago. ${c.corruption > 60 ? 'Deep in cartel pockets. Will actively protect operations for the right price.' : 'Takes bribes but has limits. Won\'t cover a murder.'}`
      : 'Rare honest cop in Medellin. Dangerous because she cannot be bought. Backed by DEA handlers who keep her alive — barely.',
    character_summary: null,
    backstory: c.attitude === 'corrupt'
      ? `A member of the Policia Nacional in Medellin. In a city where a cop\'s monthly salary is less than what a sicario earns in a day, corruption is survival. ${c.name} chose plata — silver — over plomo — lead. Takes regular payments from cartel operators to look the other way, lose evidence, and warn of raids. Has a family to feed and a lifestyle to maintain.`
      : `One of the few honest officers in Medellin\'s police force. Has survived three assassination attempts and been transferred four times for refusing bribes. Works closely with DEA liaisons and is protected — somewhat — by international attention. The most dangerous person in Medellin for a gringo drug buyer.`,
    motivation: c.attitude === 'corrupt'
      ? 'Collect payments; maintain cover; avoid internal affairs and DEA attention; survive'
      : 'Build cases against traffickers; survive; protect family; work with DEA to make real arrests',
    status: 'active',
    heat: 0,
    cash: c.cash,
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      rank: c.rank,
      attitude: c.attitude,
      department: 'local',
      case_strength: 0,
      warrant_active: false,
      ia_heat: c.attitude === 'corrupt' ? 5 + Math.floor(Math.random() * 10) : 0,
      corruption_level: c.corruption,
      handler_id: null,
      colombian_jurisdiction: true,
    }),
  }));
}

function buildSicarios(): MedellinAgent[] {
  const sicarios = [
    { name: 'El Fantasma', skill: 95, kills: 40, cash: 60000 },
    { name: '"Cuchillo" Reyes', skill: 82, kills: 18, cash: 25000 },
    { name: 'Andres "Dos Tiros" Salazar', skill: 75, kills: 12, cash: 15000 },
  ];
  return sicarios.map((s, i) => ({
    id: deterministicId(`seed-medellin-sicario-${i}`),
    agent_type: 'companion',
    name: s.name,
    city: 'medellin',
    faction: null,
    personality_summary: 'Cold, professional, loyal to money. A contract killer from the comunas of Medellin. Life is cheap here — and so is death.',
    character_summary: null,
    backstory: `A sicario from Medellin\'s comunas — the hillside slums where boys learn to kill before they learn to read. ${s.name === 'El Fantasma' ? 'The Ghost. Nobody has ever seen his face and lived to describe it. The most expensive sicario in Antioquia — and the most reliable.' : s.name === '"Cuchillo" Reyes' ? 'Prefers the knife to the gun. Started killing at 14 for the Medellin cartel. Now freelance after the cartel\'s collapse.' : 'Named "Two Shots" because he never needs more than two. Young, hungry, and eager to prove himself.'} In 1990s Medellin, a hit costs between $50 and $5,000 depending on the target.`,
    motivation: 'Get paid; build reputation; survive long enough to retire (most don\'t)',
    status: 'active',
    heat: 8 + Math.floor(Math.random() * 12),
    cash: s.cash + Math.floor(Math.random() * 20000),
    loyalty_to_player: 30,
    agent_state: JSON.stringify({
      companion_archetype: 'sicario',
      skill_level: s.skill,
      available: true,
      kills_completed: s.kills,
    }),
  }));
}

function buildTraquetos(): MedellinAgent[] {
  const traquetos = [
    { name: 'Fabio "El Mago" Escobar', rank: 'established', territory: 35, cash: 200000 },
    { name: 'Camilo Betancourt', rank: 'established', territory: 25, cash: 150000 },
    { name: 'Nelson "Kilos" Vargas', rank: 'established', territory: 45, cash: 300000 },
  ];
  return traquetos.map((t, i) => ({
    id: deterministicId(`seed-medellin-traqueto-${i}`),
    agent_type: 'crime_boss',
    name: t.name,
    city: 'medellin',
    faction: null,
    personality_summary: 'Ambitious, street-smart, always calculating. A traqueto — mid-level trafficker bridging the gap between jungle labs and international export.',
    character_summary: null,
    backstory: `A traqueto — the mid-level operator who makes the cocaine trade actually work. Buys kilos from lab operators, arranges transport, and sells to exporters and foreign buyers. ${t.name === 'Fabio "El Mago" Escobar' ? 'No relation to Pablo — but uses the name to his advantage. A magician at making shipments disappear and reappear across borders.' : t.name === 'Camilo Betancourt' ? 'Former university student who dropped out when he realized a semester\'s tuition was one kilo\'s profit. Now moves 50 kilos a month.' : '"Kilos" earned his name honestly. Moves more product than anyone at his level. Connected to both Cali and Norte del Valle factions.'}`,
    motivation: 'Move product; build connections; rise in the hierarchy; avoid becoming a target',
    status: 'active',
    heat: 10 + Math.floor(Math.random() * 15),
    cash: t.cash + Math.floor(Math.random() * 100000),
    loyalty_to_player: 40,
    agent_state: JSON.stringify({
      dealer_rank: t.rank,
      drug_focus: 'cocaine',
      inventory: { cocaine: 500 + Math.floor(Math.random() * 2000) },
      territory_strength: t.territory + Math.floor(Math.random() * 15),
    }),
  }));
}

function buildDEABogota(): MedellinAgent[] {
  return [
    {
      id: deterministicId('seed-medellin-dea-0'),
      agent_type: 'cop',
      name: 'Agent Michael Torres',
      city: 'medellin',
      faction: null,
      personality_summary: 'Intense, mission-driven, running on caffeine and paranoia. DEA agent operating undercover in Medellin. One wrong move and he disappears.',
      character_summary: null,
      backstory: 'DEA Special Agent embedded in Medellin under diplomatic cover as a USAID advisor. Has been building cases against post-Escobar trafficking networks for two years. Speaks fluent Spanish. His cover identity is solid but the cartels are always suspicious of Americans. Reports to the DEA Bogota country office. Has authority to coordinate with Colombian DAS and Policia Nacional — but trusts neither.',
      motivation: 'Build federal cases against major traffickers; identify American buyers in Colombia; coordinate with Colombian authorities; survive',
      status: 'active',
      heat: 0,
      cash: 0,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'dea_undercover',
        attitude: 'by_the_book',
        department: 'dea',
        case_strength: 0,
        warrant_active: false,
        ia_heat: 0,
        corruption_level: 0,
        handler_id: null,
        cover_identity: 'USAID development advisor',
        cover_intact: true,
        cross_city: true,
      }),
    },
    {
      id: deterministicId('seed-medellin-dea-1'),
      agent_type: 'cop',
      name: 'Agent Sarah Blackwell',
      city: 'medellin',
      faction: null,
      personality_summary: 'Sharp, methodical, patient. DEA intelligence analyst operating from the Bogota station. Tracks money flows and shipping patterns.',
      character_summary: null,
      backstory: 'DEA Intelligence Analyst stationed at the US Embassy in Bogota with frequent travel to Medellin. Specializes in financial tracking — follows the money from Colombian labs to American streets. Her analysis has led to three major busts. Operates under cover as a trade attache. Less visible than field agents but potentially more dangerous — she builds the cases that put people away for decades.',
      motivation: 'Map trafficking networks; track financial flows; build RICO cases; coordinate international operations',
      status: 'active',
      heat: 0,
      cash: 0,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'dea_undercover',
        attitude: 'by_the_book',
        department: 'dea',
        case_strength: 0,
        warrant_active: false,
        ia_heat: 0,
        corruption_level: 0,
        handler_id: null,
        cover_identity: 'US Embassy trade attache',
        cover_intact: true,
        cross_city: true,
      }),
    },
  ];
}

function buildMoneyLaunderers(): MedellinAgent[] {
  const launderers = [
    { name: 'Don Ernesto "El Banquero" Salcedo', method: 'peso_exchange', rate: 0.12, cash: 500000 },
    { name: 'Lucia "Lavadora" Mejia', method: 'gold_buying', rate: 0.15, cash: 300000 },
    { name: 'Alberto Guzman', method: 'real_estate', rate: 0.18, cash: 400000 },
  ];
  return launderers.map((l, i) => ({
    id: deterministicId(`seed-medellin-launderer-${i}`),
    agent_type: 'companion',
    name: l.name,
    city: 'medellin',
    faction: null,
    personality_summary: 'Quiet, meticulous, invisible. Moves dirty money through legitimate channels until it comes out clean on the other side.',
    character_summary: null,
    backstory: `A professional money launderer operating in Medellin. ${l.method === 'peso_exchange' ? 'Runs a black market peso exchange — the classic Colombian laundering method. Converts drug dollars into pesos through hundreds of small transactions, import invoices, and shell companies. The system has worked for decades because it\'s decentralized and nearly impossible to trace.' : l.method === 'gold_buying' ? 'Buys gold from miners and smelters with drug cash, then exports the gold legally. The gold comes out clean on the other end. Also runs a chain of compraventas — buy-sell shops — that move smaller amounts.' : 'Invests drug money in Medellin\'s booming real estate market. Apartment buildings, commercial properties, fincas in the countryside. The construction boom in El Poblado is largely built on cocaine money.'} Takes a ${Math.round(l.rate * 100)}% cut.`,
    motivation: 'Earn commission; stay invisible; maintain banking and business relationships',
    status: 'active',
    heat: 2 + Math.floor(Math.random() * 6),
    cash: l.cash + Math.floor(Math.random() * 200000),
    loyalty_to_player: 30,
    agent_state: JSON.stringify({
      companion_archetype: 'money_launderer',
      skill_level: 70 + Math.floor(Math.random() * 25),
      available: true,
      launder_rate: l.rate,
      launder_method: l.method,
    }),
  }));
}

function buildFincaContacts(): MedellinAgent[] {
  const fincas = [
    { name: 'Campesino Hector', production: 200, cash: 5000 },
    { name: 'Dona Isabel de la Cruz', production: 350, cash: 8000 },
    { name: 'Viejo Ramon', production: 150, cash: 3000 },
  ];
  return fincas.map((f, i) => ({
    id: deterministicId(`seed-medellin-finca-${i}`),
    agent_type: 'companion',
    name: f.name,
    city: 'medellin',
    faction: null,
    personality_summary: 'Weathered, cautious, close to the land. A coca farmer from the rural hills of Antioquia. Grows the raw material that fuels the entire trade.',
    character_summary: null,
    backstory: `A campesino coca farmer in the hills outside Medellin. ${f.name === 'Campesino Hector' ? 'Has grown coca for 20 years on a small plot in the Magdalena Medio region. Tried growing coffee once — earned a tenth of what coca brings. Has a family of six to feed.' : f.name === 'Dona Isabel de la Cruz' ? 'A widow who took over her husband\'s coca fields after he was killed in a fumigation protest. Runs the largest small-farm operation in her valley. Tough as nails, respected by other growers.' : 'The oldest coca grower in the region. Has survived cartels, paramilitaries, FARC, and government eradication programs. Knows the land and the trade better than anyone alive.'} Sells coca paste to lab operators who process it into cocaine HCl.`,
    motivation: 'Feed the family; maintain the crop; avoid eradication; sell to reliable buyers',
    status: 'active',
    heat: Math.floor(Math.random() * 5),
    cash: f.cash + Math.floor(Math.random() * 3000),
    loyalty_to_player: 40,
    agent_state: JSON.stringify({
      companion_archetype: 'finca_contact',
      skill_level: 40 + Math.floor(Math.random() * 20),
      available: true,
      coca_production: f.production + Math.floor(Math.random() * 100),
    }),
  }));
}

function buildGeneralNPCs(): MedellinAgent[] {
  const npcs = [
    { name: 'Julio "Taxista" Rios', archetype: 'companion', role: 'driver', backstory: 'Taxi driver who knows every backstreet, checkpoint, and escape route in Medellin. Drives a beat-up yellow Renault 4. For extra pesos, he\'ll drive you to places no tourist should go.' },
    { name: 'Mariana "Empanada" Suarez', archetype: 'companion', role: 'street_vendor', backstory: 'Sells empanadas from a cart in Parque Berrio. Sees everything, hears everything. The best intelligence source in downtown Medellin — for the price of an empanada and a tip.' },
    { name: 'El Oso', archetype: 'companion', role: 'bouncer', backstory: 'Bouncer at Discoteca Mangos in El Poblado. 6\'4", 280 pounds. Controls access to the upscale club scene where narcos, politicians, and gringos mix. Can arrange introductions — for a price.' },
    { name: 'Valentina "La Reina" Cardona', archetype: 'companion', role: 'bar_girl', backstory: 'Works at a high-end bar in El Poblado that caters to narcos and foreigners. Beautiful, charming, and extremely well-connected. Knows which cartel figure is feuding with whom.' },
    { name: 'Pipe', archetype: 'companion', role: 'lookout', backstory: 'A 16-year-old from Comuna 13 who works as a lookout for whoever pays. Stands on corners with a radio, watching for police. Dreams of becoming a sicario — which means he probably won\'t live to 20.' },
    { name: 'Dona Mercedes', archetype: 'snitch', role: 'informant', backstory: 'Runs a boarding house near the bus terminal where foreigners stay. Reports suspicious gringos to both the police and the cartel — whoever pays more that week.' },
    { name: 'Senor Aurelio Paz', archetype: 'companion', role: 'hotel_owner', backstory: 'Owns a small hotel in Laureles. Asks no questions, accepts cash only, and has a basement that can be rented for "storage." Has housed fugitives, product, and corpses.' },
    { name: 'Yesid "Cambista" Moreno', archetype: 'companion', role: 'money_changer', backstory: 'Street money changer in the San Antonio district. Changes dollars to pesos at black market rates. Small amounts only — for bigger jobs, he\'ll refer you to the real launderers.' },
    { name: 'Flaco', archetype: 'crime_boss', role: 'street', backstory: 'Street-level basuco dealer in the Barrio Antioquia. Sells crack to locals. Bottom of the food chain but knows the streets intimately. Will sell information to survive.' },
    { name: 'Adriana Velez', archetype: 'companion', role: 'journalist', backstory: 'Reporter for El Colombiano newspaper. Investigates narco-trafficking. Extremely dangerous NPC — her stories have gotten people killed and arrested. Has DEA contacts. Approach with extreme caution.' },
    { name: 'Padre Francisco', archetype: 'companion', role: 'church', backstory: 'Catholic priest at Iglesia de la Candelaria. Runs a shelter for street kids and former sicarios. A neutral figure — even the cartels respect the church. Hears confessions that would put half of Medellin in prison.' },
    { name: 'Mono', archetype: 'companion', role: 'mechanic', backstory: 'Runs a taller mecanico in Belen that specializes in modifying vehicles for smuggling — hidden compartments, reinforced suspensions, engine swaps. Also fixes the go-fast boats.' },
    { name: 'Sargento Retirado Ospina', archetype: 'companion', role: 'ex_military', backstory: 'Retired Colombian Army sergeant. Served in the Bloque de Busqueda that hunted Pablo Escobar. Now sells his military expertise and connections to the highest bidder. Knows where the army checkpoints will be before they\'re set up.' },
    { name: 'Pelao', archetype: 'companion', role: 'runner', backstory: 'A kid runner from the comunas. Carries messages, small packages, and cash between locations. Fast, invisible, and expendable — the cartels use hundreds like him.' },
    { name: 'Mama Lucia', archetype: 'companion', role: 'neutral_meeting', backstory: 'Runs a fonda — a traditional Colombian restaurant — in Envigado that has been a neutral meeting place for decades. Even rival cartel members respect the peace of Mama Lucia\'s kitchen. Her bandeja paisa is legendary.' },
  ];

  return npcs.map((npc, i) => ({
    id: deterministicId(`seed-medellin-npc-${i}`),
    agent_type: npc.archetype === 'snitch' ? 'snitch' : npc.archetype === 'crime_boss' ? 'crime_boss' : 'companion',
    name: npc.name,
    city: 'medellin',
    faction: null,
    personality_summary: `Medellin street character. ${npc.backstory.split('.')[0]}.`,
    character_summary: null,
    backstory: npc.backstory,
    motivation: 'Survive; make money; navigate the violence; stay useful enough to stay alive',
    status: 'active',
    heat: Math.floor(Math.random() * 8),
    cash: 500 + Math.floor(Math.random() * 10000),
    loyalty_to_player: 50,
    agent_state: JSON.stringify(
      npc.archetype === 'snitch'
        ? { handler_id: null, cover_intact: true }
        : npc.archetype === 'crime_boss'
          ? { dealer_rank: 'street', drug_focus: 'cocaine', inventory: {}, territory_strength: 0 }
          : { companion_archetype: npc.role, skill_level: 30 + Math.floor(Math.random() * 30), available: true }
    ),
  }));
}

// ════════════════════════════════════════════════════════════
// SEED FUNCTION
// ════════════════════════════════════════════════════════════

export async function seedMedellin(): Promise<number> {
  const allAgents: MedellinAgent[] = [
    ...buildLabOperators(),
    ...buildCartelLieutenants(),
    ...buildTransportistas(),
    ...buildColombianPolice(),
    ...buildSicarios(),
    ...buildTraquetos(),
    ...buildDEABogota(),
    ...buildMoneyLaunderers(),
    ...buildFincaContacts(),
    ...buildGeneralNPCs(),
  ];

  console.log(`  [medellin] Seeding ${allAgents.length} Medellin agents...`);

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

  console.log(`  [medellin] Inserted ${allAgents.length} agents`);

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
  console.log('\n=== Medellin Agent Seed ===\n');
  try {
    const count = await seedMedellin();
    console.log(`\nDone. Seeded ${count} Medellin agents.\n`);
  } catch (err: any) {
    console.error('Medellin seed error:', err.message);
    process.exit(1);
  } finally {
    await closeDb();
  }
}

// Run if invoked directly
const isDirectRun = process.argv[1]?.replace(/\\/g, '/').includes('seed-medellin');
if (isDirectRun) {
  main();
}

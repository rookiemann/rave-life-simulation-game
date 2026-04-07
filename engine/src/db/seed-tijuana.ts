/**
 * Tijuana Agent Seed -- source city AI characters.
 *
 * Seeds ~42 agents specific to Tijuana's border trafficking operations:
 *   3 Tunnel Operators (underground border passages)
 *   5 Cartel Plaza Bosses (Arellano-Felix organization)
 *   5 Border Runners (smuggling specialists)
 *   4 Mexican Federales (corrupt police)
 *   3 Coyotes (desert crossing experts)
 *   2 Pharma Lab Operators (rohypnol manufacturing)
 *   3 Grow Farm Operators (Baja hills marijuana cultivation)
 *   2 US Border Patrol / DEA (American side)
 *   15 General Tijuana NPCs (border life, atmosphere)
 *
 * Run after main seed: npx tsx src/db/seed-tijuana.ts
 * Or import and call seedTijuana() from another script.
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

interface TijuanaAgent {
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

function buildTunnelOperators(): TijuanaAgent[] {
  const operators = [
    {
      name: 'El Ingeniero',
      backstory: 'A former mining engineer from Sonora who builds the most sophisticated border tunnels in Tijuana. His passages run 70 feet underground with ventilation, lighting, and rail carts. The feds have never found one of his tunnels while it was active.',
      cash: 200000,
      tunnel_capacity: 2500,
    },
    {
      name: '"Topo" Martinez',
      backstory: 'They call him The Mole. Small, wiry, and claustrophobic — but he digs anyway. Operates a network of shorter, cruder tunnels near Otay Mesa. Cheaper than El Ingeniero but the tunnels flood in the rainy season.',
      cash: 80000,
      tunnel_capacity: 1500,
    },
    {
      name: 'Don Sergio "El Constructor" Vidal',
      backstory: 'A legitimate construction magnate by day who builds warehouses on both sides of the border. His warehouses happen to connect underground. The Arellano-Felix brothers trust him personally — which is the only reason he is still alive.',
      cash: 500000,
      tunnel_capacity: 3000,
    },
  ];
  return operators.map((op, i) => ({
    id: deterministicId(`seed-tijuana-tunnel-${i}`),
    agent_type: 'supplier',
    name: op.name,
    city: 'tijuana',
    faction: null,
    personality_summary: 'Secretive, methodical, paranoid. Builds and operates underground passages beneath the US-Mexico border.',
    character_summary: null,
    backstory: op.backstory,
    motivation: 'Maintain tunnel operations; avoid detection; collect transit fees; stay in the cartel\'s good graces',
    status: 'active',
    heat: 3 + Math.floor(Math.random() * 8),
    cash: op.cash + Math.floor(Math.random() * 100000),
    loyalty_to_player: 25,
    agent_state: JSON.stringify({
      role: 'tunnel_operator',
      source_level: 3,
      has_active_tunnel: true,
      tunnel_capacity: op.tunnel_capacity,
      heat_tolerance: 15,
      plaza_approved: true,
    }),
  }));
}

function buildCartelPlazaBosses(): TijuanaAgent[] {
  const bosses = [
    {
      name: 'Ramon "El Comandante" Arellano',
      backstory: 'The enforcer. Ramon is the violence behind the Arellano-Felix organization. He personally oversees plaza collections and has ordered the deaths of dozens who tried to cross without paying. Drives a fleet of armored SUVs and surrounds himself with former military sicarios.',
      drug_focus: 'cocaine',
      tier: 5,
      cash: 1500000,
    },
    {
      name: 'Eduardo "El Doctor" Felix',
      backstory: 'The businessman of the family. Eduardo runs the money side — laundering, real estate, legitimate businesses that front for the cartel. He prefers negotiation to violence but will not hesitate if crossed. Educated in the US, speaks perfect English.',
      drug_focus: 'marijuana',
      tier: 5,
      cash: 1200000,
    },
    {
      name: 'La Madrina',
      backstory: 'The Godmother. Nobody knows her real name. She controls the rohypnol pipeline from Roche\'s Mexican factories to the border. Middle-aged, quiet, always dressed in black. She ran the operation when the brothers were in hiding and earned their permanent respect.',
      drug_focus: 'rohypnol',
      tier: 5,
      cash: 800000,
    },
    {
      name: 'Benjamin "El Min" Torres',
      backstory: 'The logistics man. Benjamin coordinates the plaza — which loads go through which tunnels, which border crossings are hot, which agents are on shift. A former customs broker who knows the border crossing schedules by heart.',
      drug_focus: 'cocaine',
      tier: 4,
      cash: 400000,
    },
    {
      name: 'Efrain "El Tigre" Perez',
      backstory: 'Rose from the streets of Colonia Libertad to become a plaza boss through sheer brutality. Controls the eastern Tijuana corridors and the desert crossing routes. Known for his tiger-stripe lowrider and gold-plated .45.',
      drug_focus: 'marijuana',
      tier: 4,
      cash: 300000,
    },
  ];
  return bosses.map((b, i) => ({
    id: deterministicId(`seed-tijuana-cartel-${i}`),
    agent_type: 'supplier',
    name: b.name,
    city: 'tijuana',
    faction: null,
    personality_summary: 'Powerful, territorial, absolutely ruthless. Arellano-Felix cartel leadership — they own the border and everyone who crosses it.',
    character_summary: null,
    backstory: b.backstory,
    motivation: 'Control the plaza; collect tribute; eliminate competition; expand cartel operations',
    status: 'active',
    heat: 10 + Math.floor(Math.random() * 15),
    cash: b.cash + Math.floor(Math.random() * 300000),
    loyalty_to_player: 20,
    agent_state: JSON.stringify({
      role: 'plaza_boss',
      cartel_rank: b.tier >= 5 ? 'boss' : 'lieutenant',
      source_level: b.tier >= 5 ? 3 : 2,
      drug_focus: b.drug_focus,
      inventory: { [b.drug_focus]: 5000 + Math.floor(Math.random() * 15000) },
      heat_tolerance: 30,
      tier: b.tier,
      plaza_authority: true,
    }),
  }));
}

function buildBorderRunners(): TijuanaAgent[] {
  const runners = [
    {
      name: '"Cruzer" Delgado',
      backstory: 'Born in San Ysidro, raised in TJ. Cruzer has a US passport and a Mexican face — the perfect combination. Drives across the border 3-4 times a day in different vehicles. His hidden compartments are works of art, built by the best mechanics in Otay Mesa.',
      preferred_method: 'car_compartment',
      success_rate: 0.88,
      crossings: 340,
    },
    {
      name: 'Maria "La Frontera" Sanchez',
      backstory: 'A grandmother who smuggles kilos in her wheelchair. Border agents see an old woman visiting family — they don\'t see the false bottom holding 10 kilos of product. She has crossed over 500 times without a single bust.',
      preferred_method: 'car_compartment',
      success_rate: 0.96,
      crossings: 520,
    },
    {
      name: 'Chuy "Compartment King" Reyes',
      backstory: 'The best hidden compartment builder on the border. Chuy can hide 50 kilos inside a Honda Civic\'s gas tank, door panels, and dashboard. Charges $5,000 per build but his work has never been detected by X-ray.',
      preferred_method: 'car_compartment',
      success_rate: 0.92,
      crossings: 180,
    },
    {
      name: 'Pedro "El Coyote" Lujan',
      backstory: 'A desert smuggler who knows every trail between TJ and the outskirts of San Diego. Runs mule trains through the canyons at night using paths the Border Patrol hasn\'t mapped. Lost two toes to a rattlesnake but keeps walking.',
      preferred_method: 'mule_train',
      success_rate: 0.90,
      crossings: 250,
    },
    {
      name: 'Flaca',
      backstory: 'The Thin One. A teenager who looks 12 and uses it. Walks product across in her school backpack, mixing it with textbooks. The Border Patrol agents wave her through every morning like clockwork. She earns more per week than her father earns in a year.',
      preferred_method: 'backpack_hike',
      success_rate: 0.94,
      crossings: 410,
    },
  ];
  return runners.map((r, i) => ({
    id: deterministicId(`seed-tijuana-runner-${i}`),
    agent_type: 'companion',
    name: r.name,
    city: 'tijuana',
    faction: null,
    personality_summary: 'Fearless, street-smart, intimate knowledge of the border. Specializes in moving product from Tijuana into the United States.',
    character_summary: null,
    backstory: r.backstory,
    motivation: 'Get paid; avoid arrest; maintain border crossing routes; protect reputation',
    status: 'active',
    heat: Math.floor(Math.random() * 12),
    cash: 15000 + Math.floor(Math.random() * 30000),
    loyalty_to_player: 35,
    agent_state: JSON.stringify({
      companion_archetype: 'border_runner',
      skill_level: 60 + Math.floor(Math.random() * 30),
      available: true,
      preferred_method: r.preferred_method,
      smuggle_success_rate: r.success_rate,
      crossings_completed: r.crossings,
    }),
  }));
}

function buildMexicanFederales(): TijuanaAgent[] {
  const cops = [
    {
      name: 'Comandante Arturo "El Patron" Rios',
      rank: 'captain',
      attitude: 'corrupt' as const,
      corruption_level: 80,
      backstory: 'The highest-ranking Federale in the Tijuana plaza. On the Arellano-Felix payroll since 1989. He decides which operations get raided (rivals) and which get protected (clients). His mordida rate is steep but his protection is absolute.',
      bribe_rate: 15000,
    },
    {
      name: 'Sargento Diego Fuentes',
      rank: 'beat_cop',
      attitude: 'corrupt' as const,
      corruption_level: 60,
      backstory: 'A street-level Federale who patrols the Zona Norte. Takes bribes from everyone — dealers, prostitutes, bar owners, tourists who get too drunk. He\'ll arrest you or protect you, depending on who pays more.',
      bribe_rate: 2000,
    },
    {
      name: 'Oficial Lupita Navarro',
      rank: 'detective',
      attitude: 'corrupt' as const,
      corruption_level: 50,
      backstory: 'One of the few female Federales in TJ. She works narcotics but has learned that honest cops in Tijuana don\'t survive. Takes smaller bribes and keeps her head down. Genuinely conflicted but pragmatic.',
      bribe_rate: 3000,
    },
    {
      name: 'Capitan Raul "La Mordida" Guzman',
      rank: 'captain',
      attitude: 'corrupt' as const,
      corruption_level: 70,
      backstory: 'They call him The Bite — because he takes a bite of everything. Raul runs the border zone patrol and decides which cars get pulled over and which drive free. His checkpoint is the last gate before San Ysidro.',
      bribe_rate: 8000,
    },
  ];
  return cops.map((c, i) => ({
    id: deterministicId(`seed-tijuana-federale-${i}`),
    agent_type: 'cop',
    name: c.name,
    city: 'tijuana',
    faction: null,
    personality_summary: `Mexican Federale. ${c.corruption_level >= 70 ? 'Deeply corrupt — protection and silence are for sale at the right price.' : 'Corrupt out of necessity. Takes bribes to survive in a system where honesty is a death sentence.'}`,
    character_summary: null,
    backstory: c.backstory,
    motivation: 'Supplement income through mordida; maintain cartel relationships; avoid internal purges; survive',
    status: 'active',
    heat: 0,
    cash: c.corruption_level >= 70 ? 80000 + Math.floor(Math.random() * 60000) : 20000 + Math.floor(Math.random() * 30000),
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      rank: c.rank,
      attitude: c.attitude,
      department: 'local',
      case_strength: 0,
      warrant_active: false,
      ia_heat: 0,
      corruption_level: c.corruption_level,
      handler_id: null,
      mexican_jurisdiction: true,
      bribe_rate: c.bribe_rate,
      mordida_culture: true,
    }),
  }));
}

function buildCoyotes(): TijuanaAgent[] {
  const coyotes = [
    {
      name: 'El Desierto',
      backstory: 'The Desert. Nobody knows his real name. He has been guiding people and product through the Sonoran desert for 20 years. Knows every water source, every Border Patrol shift change, every rattlesnake den. Charges premium but has never lost a shipment.',
      skill_level: 90,
      route_knowledge: 'sonoran_desert',
      crossings: 600,
    },
    {
      name: 'Senora Caminos',
      backstory: 'Mrs. Roads. A Mixtec woman from Oaxaca who built a smuggling network using indigenous footpaths that predate the border by centuries. Her runners are all from her village — family loyalty that money cannot buy and threats cannot break.',
      skill_level: 80,
      route_knowledge: 'mountain_trails',
      crossings: 450,
    },
    {
      name: '"Fantasma" Orozco',
      backstory: 'The Ghost. A former Mexican Army special forces soldier who deserted and now runs the most disciplined smuggling operation on the border. His mule trains move in military formation with scouts, flankers, and decoys. Border Patrol calls him their white whale.',
      skill_level: 85,
      route_knowledge: 'canyon_network',
      crossings: 380,
    },
  ];
  return coyotes.map((c, i) => ({
    id: deterministicId(`seed-tijuana-coyote-${i}`),
    agent_type: 'companion',
    name: c.name,
    city: 'tijuana',
    faction: null,
    personality_summary: 'Desert-hardened, silent, utterly reliable. Knows the border terrain like the back of their hand. Moves people and product through places no one else would dare.',
    character_summary: null,
    backstory: c.backstory,
    motivation: 'Guide shipments safely; maintain routes; protect reputation; earn trust fees',
    status: 'active',
    heat: Math.floor(Math.random() * 10),
    cash: 30000 + Math.floor(Math.random() * 40000),
    loyalty_to_player: 30,
    agent_state: JSON.stringify({
      companion_archetype: 'coyote',
      skill_level: c.skill_level,
      available: true,
      route_knowledge: c.route_knowledge,
      crossings_completed: c.crossings,
    }),
  }));
}

function buildPharmaLabOperators(): TijuanaAgent[] {
  const operators = [
    {
      name: 'Dr. Ricardo "Roche" Villareal',
      backstory: 'A licensed pharmacist who runs a legitimate pharmacy in Zona Rio by day. By night, he diverts industrial quantities of rohypnol from Roche\'s Mexican manufacturing plant. He has a cousin on the inside at the Roche factory in Toluca who ships him cases labeled as veterinary tranquilizers.',
      lab_output: 5000,
      cash: 150000,
    },
    {
      name: 'Farmaceutica Ana Beltran',
      backstory: 'A pharmaceutical chemist who was fired from Roche for "inventory discrepancies." Now she runs a clandestine lab producing generic flunitrazepam (rohypnol) at a fraction of the factory cost. Her product is 85% purity — not as clean as Roche but far cheaper.',
      lab_output: 3000,
      cash: 80000,
    },
  ];
  return operators.map((op, i) => ({
    id: deterministicId(`seed-tijuana-pharma-${i}`),
    agent_type: 'supplier',
    name: op.name,
    city: 'tijuana',
    faction: null,
    personality_summary: 'Clinical, precise, operates at the intersection of legal pharmaceuticals and black market diversion. Treats the drug trade like a business.',
    character_summary: null,
    backstory: op.backstory,
    motivation: 'Maximize diversion profits; maintain pharmaceutical connections; avoid DEA attention; protect lab operations',
    status: 'active',
    heat: 5 + Math.floor(Math.random() * 10),
    cash: op.cash + Math.floor(Math.random() * 50000),
    loyalty_to_player: 30,
    agent_state: JSON.stringify({
      role: 'pharma_lab',
      source_level: 2,
      drug_focus: 'rohypnol',
      inventory: { rohypnol: 2000 + Math.floor(Math.random() * 5000) },
      heat_tolerance: 20,
      lab_output: op.lab_output,
    }),
  }));
}

function buildGrowFarmOperators(): TijuanaAgent[] {
  const operators = [
    {
      name: 'Don Aurelio "Semilla" Campos',
      backstory: 'Seed. A third-generation marijuana farmer from the Baja hills. His family has grown cannabis since his grandfather supplied the US market during Prohibition. His strains are legendary — Baja Gold, Sierra Madre Red, TJ Skunk. He grows on 200 acres of terraced hillside hidden by avocado orchards.',
      weekly_output: 500,
      cash: 120000,
      harvest_cycle: 12,
    },
    {
      name: 'Ranchero Tomas',
      backstory: 'A cattle rancher whose real crop grows between the rows of corn. Tomas runs a smaller operation but his product is seedless sinsemilla — higher quality, higher price. His ranch is 40 miles south of TJ, accessible only by dirt road.',
      weekly_output: 200,
      cash: 60000,
      harvest_cycle: 10,
    },
    {
      name: 'La Verde',
      backstory: 'The Green. A woman who runs the largest indoor grow operation in Baja California, hidden inside an abandoned maquiladora factory. Uses hydroponic systems stolen from a US agricultural company. Her yield per plant is triple any outdoor grower.',
      weekly_output: 350,
      cash: 90000,
      harvest_cycle: 8,
    },
  ];
  return operators.map((op, i) => ({
    id: deterministicId(`seed-tijuana-growfarm-${i}`),
    agent_type: 'supplier',
    name: op.name,
    city: 'tijuana',
    faction: null,
    personality_summary: 'Patient, earthy, deeply rooted in the land. Grows marijuana in the Baja hills at prices that make American growers weep.',
    character_summary: null,
    backstory: op.backstory,
    motivation: 'Grow quality product; maintain farm operations; sell wholesale; avoid military eradication campaigns',
    status: 'active',
    heat: 2 + Math.floor(Math.random() * 8),
    cash: op.cash + Math.floor(Math.random() * 50000),
    loyalty_to_player: 35,
    agent_state: JSON.stringify({
      role: 'grow_farm',
      source_level: 2,
      drug_focus: 'marijuana',
      inventory: { marijuana: 1000 + Math.floor(Math.random() * 3000) },
      heat_tolerance: 25,
      weekly_output: op.weekly_output,
      harvest_cycle: op.harvest_cycle,
    }),
  }));
}

function buildUSBorderAgents(): TijuanaAgent[] {
  return [
    {
      id: deterministicId('seed-tijuana-usborder-0'),
      agent_type: 'cop',
      name: 'Agent Jake Morrison',
      city: 'tijuana',
      faction: null,
      personality_summary: 'Rigid, patriotic, relentless. US Border Patrol agent who takes the Drug War personally. Has been stationed at San Ysidro for 8 years.',
      character_summary: null,
      backstory: 'A by-the-book US Border Patrol agent at the San Ysidro crossing. Jake profiles vehicles, knows the tells of a nervous smuggler, and has personally seized over 2 tons of marijuana in his career. He volunteers for overtime shifts and has turned down multiple bribes. His weakness is predictability — he follows patterns.',
      motivation: 'Stop drugs at the border; advance career; protect the US; follow the law',
      status: 'active',
      heat: 0,
      cash: 0,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'detective',
        attitude: 'by_the_book',
        department: 'border_patrol',
        case_strength: 0,
        warrant_active: false,
        ia_heat: 0,
        corruption_level: 0,
        handler_id: null,
        us_jurisdiction: true,
        cross_city: true,
      }),
    },
    {
      id: deterministicId('seed-tijuana-usborder-1'),
      agent_type: 'cop',
      name: 'Agent Ernesto "Ernie" Padilla',
      city: 'tijuana',
      faction: null,
      personality_summary: 'Quiet, conflicted, on the take. DEA agent stationed in TJ who has been corrupted by cartel money. Feeds intel to both sides.',
      character_summary: null,
      backstory: 'A Mexican-American DEA agent who was supposed to be an asset — bilingual, bicultural, able to work both sides of the border. Instead, the Arellano-Felix organization got to him through his brother\'s gambling debts. Now he feeds the cartel information about raids, investigations, and competitor seizures. He hates himself for it but sees no way out.',
      motivation: 'Protect family; manage double life; avoid internal affairs; survive both sides',
      status: 'active',
      heat: 0,
      cash: 120000,
      loyalty_to_player: 50,
      agent_state: JSON.stringify({
        rank: 'detective',
        attitude: 'corrupt',
        department: 'dea',
        case_strength: 0,
        warrant_active: false,
        ia_heat: 15,
        corruption_level: 65,
        handler_id: null,
        us_jurisdiction: true,
        cross_city: true,
        cartel_informant: true,
      }),
    },
  ];
}

function buildGeneralNPCs(): TijuanaAgent[] {
  const npcs = [
    {
      name: 'Hector "Taxista" Morales',
      archetype: 'companion',
      role: 'taxi_driver',
      backstory: 'Drives a battered yellow taxi that knows every back road in TJ. For an extra $50, he\'ll take you to the tunnel entrance. For $100, he never saw you.',
    },
    {
      name: 'Dona Carmen',
      archetype: 'companion',
      role: 'street_food_vendor',
      backstory: 'Runs a taco stand on Avenida Revolucion that has been the neutral meeting point for deals since the 80s. Nobody starts trouble at Dona Carmen\'s — not even the cartel.',
    },
    {
      name: 'Beto "El Burro"',
      archetype: 'companion',
      role: 'donkey_show_barker',
      backstory: 'Stands on Revolucion barking at American tourists. His real job is spotting first-timers who might be buyers — or undercover agents. He\'s the cartel\'s early warning system.',
    },
    {
      name: 'Lili Hong',
      archetype: 'companion',
      role: 'bar_girl',
      backstory: 'Works at the Hong Kong Club, TJ\'s most legendary bar. Every dealer, smuggler, and corrupt cop passes through. Lili hears everything and remembers all of it.',
    },
    {
      name: 'Senor Cambio',
      archetype: 'companion',
      role: 'money_changer',
      backstory: 'Runs a currency exchange booth on the border. Converts dollars to pesos and back, skimming a generous fee. Also moves larger sums through the Casa de Cambio system — Mexico\'s informal banking network.',
    },
    {
      name: 'Farmaceutico Javier',
      archetype: 'companion',
      role: 'pharmacist',
      backstory: 'Runs a Zona Rio pharmacy where benzos, steroids, and painkillers are sold over the counter — legal in Mexico, illegal to bring back. His prices are a tenth of US retail. The real money is in the prescriptions he writes for rohypnol.',
    },
    {
      name: 'Memo "La Llave" Quiroz',
      archetype: 'companion',
      role: 'auto_mechanic',
      backstory: 'The Key. Memo builds the best hidden compartments on the border — false gas tanks, hollow door panels, magnetic trap doors under truck beds. His workshop looks like a regular garage in Otay Mesa.',
    },
    {
      name: 'Miguelito',
      archetype: 'companion',
      role: 'lookout_kid',
      backstory: 'A 14-year-old who runs lookout for the cartel. Sits on rooftops with a walkie-talkie, watching for Federales, rival cartel members, and anyone who doesn\'t belong. Gets paid $200/week — more than his mother makes in a month.',
    },
    {
      name: 'Rosa del Hotel Esperanza',
      archetype: 'companion',
      role: 'hotel_clerk',
      backstory: 'Front desk clerk at the Hotel Esperanza in Zona Norte. Rents rooms by the hour, no ID required. Her hotel has hosted more drug deals than any boardroom in Mexico. She keeps a logbook — for insurance.',
    },
    {
      name: 'Yesenia "La Reina"',
      archetype: 'companion',
      role: 'stripper',
      backstory: 'Dances at Adelita\'s, the most famous strip club in TJ. Connected to multiple cartel members through relationships. Carries messages, cash, and small packages between powerful men who can\'t be seen together.',
    },
    {
      name: '"Pollo" Hernandez',
      archetype: 'crime_boss',
      role: 'street_dealer',
      backstory: 'A street-level dealer who works the tourist strip on Revolucion. Sells overpriced cocaine to drunk Americans. Small time but useful as a connector — he knows who\'s buying and how much.',
    },
    {
      name: 'Juanito "El Rata"',
      archetype: 'snitch',
      role: 'informant',
      backstory: 'A small-time thief and drug runner who got caught by the DEA and flipped. Now he feeds information to Agent Morrison in exchange for staying out of a US prison. The cartel suspects him but hasn\'t proven it — yet.',
    },
    {
      name: 'Gordo',
      archetype: 'companion',
      role: 'bouncer',
      backstory: 'A 300-pound bouncer who works the door at three different TJ bars. Former luchador. Nobody gets past Gordo without permission. He decides who enters and who leaves in a body bag.',
    },
    {
      name: 'Don Rafael "El Viejo"',
      archetype: 'companion',
      role: 'retired_narco',
      backstory: 'A retired narco who survived the Guadalajara Cartel era and the transition to the Arellano-Felix brothers. Now runs a small cantina near the border. Everyone respects El Viejo — he knows where all the bodies are buried because he buried half of them.',
    },
    {
      name: 'Madre Guadalupe',
      archetype: 'companion',
      role: 'church_lady',
      backstory: 'Runs a small church in Colonia Libertad. Offers sanctuary, food, and confession. Even sicarios come to her before a job. She hears confessions that would make a prosecutor weep — and she will never repeat them. Untouchable.',
    },
  ];

  return npcs.map((npc, i) => ({
    id: deterministicId(`seed-tijuana-npc-${i}`),
    agent_type: npc.archetype === 'snitch' ? 'snitch' : npc.archetype === 'crime_boss' ? 'crime_boss' : 'companion',
    name: npc.name,
    city: 'tijuana',
    faction: null,
    personality_summary: `Tijuana border character. ${npc.backstory.split('.')[0]}.`,
    character_summary: null,
    backstory: npc.backstory,
    motivation: 'Survive; make money; navigate the border world; stay useful to the right people',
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

export async function seedTijuana(): Promise<number> {
  const allAgents: TijuanaAgent[] = [
    ...buildTunnelOperators(),
    ...buildCartelPlazaBosses(),
    ...buildBorderRunners(),
    ...buildMexicanFederales(),
    ...buildCoyotes(),
    ...buildPharmaLabOperators(),
    ...buildGrowFarmOperators(),
    ...buildUSBorderAgents(),
    ...buildGeneralNPCs(),
  ];

  console.log(`  [tijuana] Seeding ${allAgents.length} Tijuana agents...`);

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

  console.log(`  [tijuana] Inserted ${allAgents.length} agents`);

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
  console.log('\n=== Tijuana Agent Seed ===\n');
  try {
    const count = await seedTijuana();
    console.log(`\nDone. Seeded ${count} Tijuana agents.\n`);
  } catch (err: any) {
    console.error('Tijuana seed error:', err.message);
    process.exit(1);
  } finally {
    await closeDb();
  }
}

// Run if invoked directly
const isDirectRun = process.argv[1]?.replace(/\\/g, '/').includes('seed-tijuana');
if (isDirectRun) {
  main();
}

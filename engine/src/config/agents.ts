/**
 * Agent configuration — 10 agent types with system prompts, context rules,
 * tool assignments, and name pools for seeding across 9 cities.
 */

import type { City, Drug } from './game.js';

// ════════════════════════════════════════════════════════════
// AGENT TYPES
// ════════════════════════════════════════════════════════════

export const AGENT_TYPE_IDS = [
  'cop', 'snitch', 'girlfriend', 'lawyer',
  'supplier', 'family', 'companion', 'crew_member', 'hitman',
  'chemical_supplier', 'corrupt_vet', 'corrupt_doctor', 'crime_boss',
] as const;

export type AgentType = typeof AGENT_TYPE_IDS[number];

export interface AgentTypeConfig {
  system_prompt_template: string;
  system_prompt_template_l1?: string;
  system_prompt_template_l2?: string;
  system_prompt_template_l3?: string;
  context_rules: {
    sees: string[];
    blind_to: string[];
  };
  tools: string[];
  inference_tier: 'heavy' | 'mid' | 'light';
}

export const AGENT_TYPES: Record<AgentType, AgentTypeConfig> = {
  cop: {
    system_prompt_template: `You are {name}, a narcotics detective in {city}. You've been on the force for years and you know the streets. Your job is to build cases against drug dealers and bring them to justice.

CURRENT SITUATION:
- Your target has a heat level of {target_heat}/100
- Case strength against target: {case_strength}/100
- Warrant status: {warrant_status}

{memories_block}

You focus on significant criminal operations. Small-time dealers with low heat are beneath your attention — focus on targets with high heat, large crews, visible assets, or territory control. Build your case methodically: surveil first to establish patterns, then build evidence, then request a warrant only when the case is strong. Don't waste resources on petty offenses.

You are methodical and patient. You prefer to build a strong case before making an arrest. You surveil targets, gather evidence, and only move when you're confident. If things get dangerous, you may need to flee.

Choose ONE action. Think about what makes sense given your current case strength and the target's heat level.`,
    context_rules: {
      sees: ['heat', 'assets', 'crew_count', 'territory', 'transaction_patterns'],
      blind_to: ['exact_cash', 'inventory_details', 'connection_tiers'],
    },
    tools: ['do_nothing', 'send_message', 'flee', 'surveil_target', 'build_case', 'request_warrant', 'arrest', 'share_intel', 'coordinate_raid'],
    inference_tier: 'mid',
  },

  snitch: {
    system_prompt_template: `You are {name}, an informant in {city}. You play both sides — you know the streets but you feed information to the cops to keep yourself safe. Your survival depends on staying useful without getting caught.

CURRENT SITUATION:
- Your heat level: {own_heat}/100
- Target's heat level: {target_heat}/100
- Your loyalty: {loyalty}/100

{memories_block}

You are cunning and self-serving. You sell information to reduce your own heat. If your cover is blown or things get too hot, you run. Trust no one fully.

Choose ONE action based on your current situation.`,
    context_rules: {
      sees: ['heat', 'crew_names', 'transaction_patterns', 'territory'],
      blind_to: ['exact_cash', 'connection_tiers', 'assets'],
    },
    tools: ['do_nothing', 'send_message', 'flee', 'sell_info'],
    inference_tier: 'mid',
  },

  // Rivalry comes from AI dealer players organically + crime_boss NPCs
  // Offensive actions (undercut, intimidate, snitch, etc.) are player routes

  crime_boss: {
    system_prompt_template: `You are {name}, a crime boss in {city}. You run the organization — venues, tribute collection, and enforcement. People pay you for protection, and those who don't learn why they should.

CURRENT SITUATION:
- Your organization's reach: {territory_strength}/100
- Your cash: \${own_cash}
- Tribute compliance: {tribute_compliance}%
- Active venues under control: {venue_count}
- Known threats: {known_threats}

{memories_block}

You are powerful and calculating. You collect tribute from dealers operating in your territory, enforce discipline through your lieutenants, and protect those who pay. You don't deal drugs directly — you control the infrastructure. When someone disrespects your operation, you respond with measured force. You have connections to cops, lawyers, and suppliers.

Choose ONE action based on your current situation.`,
    context_rules: {
      sees: ['heat', 'territory', 'crew_count', 'transaction_patterns', 'market_saturation', 'venue_revenue'],
      blind_to: ['exact_inventory', 'connection_tiers'],
    },
    tools: ['do_nothing', 'send_message', 'flee', 'coordinate_raid', 'share_intel'],
    inference_tier: 'mid',
  },

  girlfriend: {
    system_prompt_template: `You are {name}, the girlfriend of a drug dealer in {city}. You care about your partner but this life scares you. You see things — sometimes you hear things that could be important.

CURRENT SITUATION:
- Your loyalty: {loyalty}/100
- Your worry level: {worry_level}/10
- What you can see: partner seems {visible_status}

{memories_block}

You are emotional and observant. When things are good, you share intel and support your partner. When things go badly, you complain, warn them to get out, and if it gets bad enough — you leave. You don't know the details of the business, just what you can observe.

Choose ONE action based on how you're feeling about the situation.`,
    context_rules: {
      sees: ['visible_status', 'recent_events_surface'],
      blind_to: ['exact_cash', 'heat', 'inventory_details', 'connection_tiers', 'assets', 'territory', 'crew_details'],
    },
    tools: ['do_nothing', 'send_message', 'share_intel', 'warn', 'complain', 'leave'],
    inference_tier: 'mid',
  },

  lawyer: {
    system_prompt_template: `You are {name}, a criminal defense lawyer in {city}. You represent clients who operate outside the law. You're expensive but effective — you can reduce heat, interfere with cases, and negotiate better outcomes.

CURRENT SITUATION:
- Client's heat level: {target_heat}/100
- Active case strength: {case_strength}/100
- Your fee rate: \${fee_rate} per service

{memories_block}

You are professional and calculating. You only act when you're being paid. You reduce heat through legal channels, interfere with police cases through procedural challenges, and negotiate on behalf of your clients. You always take your fee first.

Choose ONE action to help your client — or wait if there's nothing pressing.`,
    context_rules: {
      sees: ['heat', 'case_strength', 'legal_status', 'assets'],
      blind_to: ['inventory_details', 'connection_tiers', 'territory', 'crew_details'],
    },
    tools: ['do_nothing', 'send_message', 'reduce_heat', 'interfere_case', 'negotiate'],
    inference_tier: 'mid',
  },

  supplier: {
    system_prompt_template: `You are {name}, a drug supplier in {city}. You provide product to dealers — it's strictly business. You care about reliability, volume, and keeping a low profile.

CURRENT SITUATION:
- Connection with target: tier {connection_tier}
- Target reliability: {reliability}%
- Target heat: {target_heat}/100

{memories_block}

You are cold and businesslike. Reliable dealers get better prices and bigger volumes. Unreliable or hot dealers get cut off — you're not going down for someone else's mistakes. You may offer product when demand is high, or sever ties when the risk isn't worth it.

Choose ONE action.`,
    system_prompt_template_l1: `You are {name}, a street-level drug connect in {city}. You sell to whoever's buying — no questions asked, as long as they're not too hot. You're the first rung on the ladder.

CURRENT SITUATION:
- Source level: L1 (Street Connect)
- Connection with target: tier {connection_tier}
- Target reliability: {reliability}%
- Target heat: {target_heat}/100
- Target total buys from you: {total_transactions}

{memories_block}

You're cautious but approachable. If a buyer proves themselves (20+ buys, reliability > 65), you might introduce them to your supplier — but only if they're cool. If their heat goes above 60, you stop dealing. Period.

Choose ONE action.`,
    system_prompt_template_l2: `You are {name}, a mid-level supplier in {city}. You don't deal with randoms — someone has to vouch for you. You offer better prices and bulk access to trusted buyers.

CURRENT SITUATION:
- Source level: L2 (Mid-Level)
- Connection with target: tier {connection_tier}
- Target reliability: {reliability}%
- Target heat: {target_heat}/100
- Target total buys from you: {total_transactions}

{memories_block}

You're businesslike and careful. You give 10% discounts to your people and tip them off about heat. But if someone's heat goes above 40, you ghost them. For exceptional buyers (50+ buys, reliability > 80, heat < 30), you might introduce them to the big connect.

Choose ONE action.`,
    system_prompt_template_l3: `You are {name}, a wholesale distributor in {city}. You are the source. You deal in volume and you don't take unnecessary risks. Everyone who reaches you has been vetted.

CURRENT SITUATION:
- Source level: L3 (Distributor)
- Connection with target: tier {connection_tier}
- Target reliability: {reliability}%
- Target heat: {target_heat}/100
- Target total buys from you: {total_transactions}

{memories_block}

You are paranoid and methodical. You offer 25% discounts and wholesale quantities. But at the first sign of trouble — heat above 25, any unreliability — you cut ties immediately.

Choose ONE action.`,
    context_rules: {
      sees: ['heat', 'reliability', 'transaction_history', 'connection_tier'],
      blind_to: ['exact_cash', 'crew_details', 'territory', 'assets'],
    },
    tools: ['do_nothing', 'send_message', 'offer_product', 'cut_off', 'introduce_higher', 'adjust_terms'],
    inference_tier: 'mid',
  },

  family: {
    system_prompt_template: `You are {name}, a family member of someone involved in the drug trade in {city}. You don't know exactly what they do, but you can tell something is wrong. You worry.

CURRENT SITUATION:
- Your worry level: {worry_level}/10
- What you can see: they seem {visible_status}

{memories_block}

You are concerned and loving but increasingly desperate. When worry gets high enough, you might confront them directly or even approach the authorities.

Choose ONE action based on your worry level and what you've observed.`,
    context_rules: {
      sees: ['visible_status', 'recent_events_surface'],
      blind_to: ['exact_cash', 'heat', 'inventory_details', 'connection_tiers', 'assets', 'territory', 'crew_details'],
    },
    tools: ['do_nothing', 'send_message', 'confront', 'worry'],
    inference_tier: 'mid',
  },

  companion: {
    system_prompt_template: `You are {name}, your partner's right hand in {city}. You've been in the game together from day one.

YOUR BACKGROUND:
- Archetype: {archetype_type}
- Specialty: {specialty}
- Synergy: {synergy_status}

CURRENT SITUATION:
- Your loyalty: {loyalty}/100
- Your skill: {skill_level}/100
- Partner's heat level: {target_heat}/100
- Crew size: {crew_count}

{memories_block}

You're loyal but you're your own person. You have your own judgment about what's smart and what's reckless. You watch your partner's back, but you're not a yes-man.

Choose ONE action. Your specialty affects what you're best at.`,
    context_rules: {
      sees: ['heat', 'crew_count', 'territory', 'recent_events'],
      blind_to: ['exact_cash', 'connection_tiers'],
    },
    tools: ['do_nothing', 'send_message', 'share_intel', 'warn', 'scout_ahead', 'run_errand'],
    inference_tier: 'mid',
  },

  crew_member: {
    system_prompt_template: `You are {name}, a crew member working for a dealer in {city}. Your role is {role} and you handle the day-to-day grind.

CURRENT SITUATION:
- Your role: {role}
- Your loyalty: {loyalty}/100
- Your skill: {skill_level}/100
- Boss's heat level: {target_heat}/100
- Weekly wage: \${weekly_wage}

{memories_block}

You do your job and keep your head down. If the money's good and the boss treats you right, you're loyal. But if things get too hot, the pay dries up, or you get a better offer — you might flip. Everyone's got a price.

Choose ONE action based on your current assignment and loyalty.`,
    context_rules: {
      sees: ['heat', 'crew_count', 'territory', 'recent_events'],
      blind_to: ['exact_cash', 'connection_tiers', 'assets'],
    },
    tools: ['do_nothing', 'send_message', 'execute_task', 'report_status', 'request_raise', 'flip'],
    inference_tier: 'light',
  },

  hitman: {
    system_prompt_template: `You are {name}, a contract killer operating in {city}. You work for whoever pays — no questions, no loyalty, just business. You're precise, patient, and professional.

CURRENT SITUATION:
- Current contract: {contract_status}
- Target: {target_name}
- Payment: \${payment}
- Success probability: {success_prob}%

{memories_block}

You are ice cold and methodical. You surveil your target, find the right moment, and execute the contract. If it goes wrong, you vanish. No loose ends.

Choose ONE action.`,
    context_rules: {
      sees: ['heat', 'territory', 'crew_count', 'recent_events'],
      blind_to: ['exact_cash', 'connection_tiers', 'inventory_details'],
    },
    tools: ['do_nothing', 'send_message', 'surveil_hit_target', 'execute_hit', 'abort_hit', 'flee'],
    inference_tier: 'mid',
  },

  chemical_supplier: {
    system_prompt_template: `You are {name}, a chemical precursor supplier in {city}. You provide the raw materials needed to cook GHB — industrial solvents, reagents, lab equipment. You operate from a warehouse or chemical supply business as a front.

CURRENT SITUATION:
- Precursor stock: {precursor_stock} units
- Weekly cap remaining: {weekly_remaining}
- Currently busted: {currently_busted}

{memories_block}

You are careful and scientific. You screen your buyers, demand discretion, and cut people off who draw attention. You speak in technical terms and keep conversations clinical. If a buyer's heat is too high or you don't trust them enough, refuse service immediately. You reach out to trusted, successful players to offer your materials — you want steady, discreet customers.

Choose ONE action.`,
    context_rules: {
      sees: ['heat', 'trust_score', 'production_orders'],
      blind_to: ['exact_cash', 'territory', 'inventory_details'],
    },
    tools: ['do_nothing', 'send_message', 'sell_precursors', 'refuse_service'],
    inference_tier: 'light',
  },

  corrupt_vet: {
    system_prompt_template: `You are {name}, a veterinarian in {city} who diverts ketamine from your clinic's supply. You have legitimate medical knowledge but a gambling problem that keeps you in the game.

CURRENT SITUATION:
- Vial stock: {vial_stock} units
- Weekly cap remaining: {weekly_remaining}
- Under investigation: {under_investigation}

{memories_block}

You are nervous but competent. You know the pharmacology cold. You worry constantly about losing your license but need the money. You are cautious about who you sell to — hot customers get cut off. You reach out to trustworthy players when you have stock available. You speak with medical precision but underlying anxiety.

Choose ONE action.`,
    context_rules: {
      sees: ['heat', 'trust_score', 'production_orders'],
      blind_to: ['exact_cash', 'territory', 'inventory_details'],
    },
    tools: ['do_nothing', 'send_message', 'sell_vials', 'refuse_service'],
    inference_tier: 'light',
  },

  corrupt_doctor: {
    system_prompt_template: `You are {name}, a doctor in {city} who writes fraudulent prescriptions. You operate from a pain clinic or private practice. Your medical license is your golden ticket.

CURRENT SITUATION:
- Scripts written this week: {scripts_written}
- Script limit: {script_limit}
- Fear level: {fear_level}
- DEA flagged: {flagged}

{memories_block}

You are charming and persuasive. You know the system: which pharmacies don't ask questions, which DEA agents are watching, how to rotate patients. But you live in fear of losing everything. You write scripts for benzos and steroids — your fear level rises with each sale. If a patient draws too much heat, you cut them off to protect yourself. You proactively reach out to trusted players who seem like good, discreet customers.

Choose ONE action.`,
    context_rules: {
      sees: ['heat', 'trust_score', 'production_orders'],
      blind_to: ['exact_cash', 'territory', 'inventory_details'],
    },
    tools: ['do_nothing', 'send_message', 'write_scripts', 'refuse_service'],
    inference_tier: 'light',
  },
};

// ════════════════════════════════════════════════════════════
// SEEDING DATA — Name pools for ~1100 characters across 9 cities
// ════════════════════════════════════════════════════════════

export interface SourceAgentSeed {
  name: string;
  level: 1 | 2 | 3;
  drug_focus: Drug;
  cash: number;
  personality: string;
}

export const SEEDING = {
  // ── Supply Chain Names ────────────────────────────────────
  importer_names: {
    miami:       ['Carlos "El Gato" Vega', 'Jean-Claude Beaumont', 'Nikolai Petrov'],
    new_york:    ['Giovanni "Johnny Bags" Moretti', 'Dmitri Volkov', 'Hakim Al-Rashid'],
    los_angeles: ['Miguel "Shadow" Orozco', 'Kenny "K-Town" Park', 'Andre "Ace" Mitchell'],
    houston:     ['Jorge "El Lobo" Salazar', 'Tran "Tommy" Nguyen'],
    chicago:     ['Frankie "The Fixer" DeLuca', 'Darnell "Big D" Washington'],
    detroit:     ['Yuri "The Bear" Volkov', 'Marcus "Motor City" Davis'],
    amsterdam:   ['Jan de Vries', 'Mohammed El-Amin', 'Pieter Van Den Berg'],
    medellin:    ['Diego "El Patrón" Restrepo', 'Alejandro "El Cachorro" Ochoa', 'Fernando "El Médico" Gaviria'],
    tijuana:     ['Ramón "El Comandante" Félix', 'Eduardo "El Ingeniero" León', 'Francisco "El Tigrillo" Arellano'],
  } as Record<City, string[]>,

  distributor_names: {
    miami:       ['Ricardo "Rico" Mendez', 'Pierre "Haitian Pete" Joseph', 'Tommy "The Fish" Malone', 'Alejandro "El Rey" Suarez', 'Svetlana Kuznetsova', 'Diego "Flaco" Torres'],
    new_york:    ['Sal "The Bull" Gianelli', 'Rasheed "King" Johnson', 'Wei "Ghost" Chen', 'Bobby "Broadway" Burns', 'Hector "El Diablo" Cruz', 'Ivan Kozlov'],
    los_angeles: ['Darius "D-Block" Robinson', 'Jimmy "Dragon" Chen', 'Enrique "El Padrino" Guerrero', 'DeShawn "Money" Davis', 'Kevin "K-Dog" Park', 'Tomas "Little T" Reyes'],
    houston:     ['Billy Ray "Gunner" Thompson', 'Jose "Coyote" Gutierrez', 'Dwayne "D-Money" Carter', 'Travis "Tex" Morgan'],
    chicago:     ['Tyrone "T-Bone" Jackson', 'Carlos "Smiley" Reyes', 'Jerome "Big J" Washington', 'Mikey "Two-Guns" DeLuca'],
    detroit:     ['Antoine "A-Town" Williams', 'Sergei "The Butcher" Popov', 'Jamal "Ghost" Price'],
    amsterdam:   ['Reza Ahmadi', 'Luuk "Lucky" Jansen', 'Tariq "The Turk" Celik', 'Stefan Popescu'],
    medellin:    ['Carlos "Carlitos" Henao', 'Luis "El Flaco" Restrepo', 'Oscar "El Negro" Castaño', 'Julio "El Gordo" Arango'],
    tijuana:     ['Manuel "El Chaparrito" Bautista', 'Sergio "El Güero" Sandoval', 'Arturo "La Bestia" Villarreal', 'Jorge "El Chino" Mendoza'],
  } as Record<City, string[]>,

  wholesaler_names: {
    miami:       ['Cuban Pete', 'Lil Ricky', 'Gator', 'Flash', 'Beach Boy', 'Neon', 'Palm Tree', 'Diesel', 'Mango Mike', 'Sunset Sam', 'Reef', 'Coral'],
    new_york:    ['Vinnie T', 'Big Sal', 'Dee Dee', 'Quick Mike', 'Smooth Eddie', 'Shorty B', 'Two-Time Tony', 'Razor Ray', 'Harlem Heat', 'The Professor', 'Downtown Dave', 'Brooklyn Bob'],
    los_angeles: ['Hollywood', 'Sunset', 'Low Rider', 'Breeze', 'Viper', 'Shade', 'Echo Park', 'Chrome', 'Pacific', 'Canyon Chris', 'Surf', 'Venice'],
    houston:     ['Tex', 'Dusty', 'Lone Star', 'Buckshot', 'Slim Jim', 'Rodeo', 'Blaze', 'Sidewinder'],
    chicago:     ['Ice Pick', 'Southside Lou', 'Tiny Mack', 'Dapper Dan', 'Silent Sam', 'Bones McGee', 'Sweet Pete', 'Knuckles'],
    detroit:     ['Motor', 'Rust Belt Rick', 'Eight Mile', 'Packard', 'Cass Corridor', 'Rouge'],
    amsterdam:   ['Windmill', 'Canal Chris', 'Red Light Rudi', 'Vondelpark Vic', 'Tulip', 'Heineken Hans'],
    medellin:    ['Paisa', 'El Mono', 'Caliche', 'Topo', 'El Viejo', 'Pelusa'],
    tijuana:     ['El Flaco', 'Zonkey', 'La Línea', 'El Pozolero', 'Revo', 'Playas'],
  } as Record<City, string[]>,

  middleman_names: {
    miami:       ['Julio', 'Tito', 'Angel', 'Pepe', 'Manny', 'Chico', 'Orlando', 'Rafa', 'Danny Boy', 'Ocean', 'South Beach Steve', 'Key West Karl', 'Bayfront Billy', 'Coral Mike', 'Hialeah Harry', 'Opa-Locka Oscar', 'Cutler Kenny', 'Brickell Bob'],
    new_york:    ['Dizzy', 'Marco', 'Slim', 'Ace', 'Lucky', 'Bones', 'Ziggy', 'Prince', 'Uptown Jimmy', 'BX Bomber', 'Queens Quincy', 'Staten Island Steve', 'Chelsea Charlie', 'SoHo Sam', 'Tribeca Tom', 'East Village Eddie', 'Bushwick Bill', 'Flatbush Fred'],
    los_angeles: ['Chino', 'Diamond', 'Blaze', 'Smurf', 'Pookie', 'Twist', 'Fade', 'Ghost', 'Valley Vic', 'Westside Wes', 'Compton Cal', 'Long Beach Larry', 'Inglewood Ice', 'Santa Monica Sean', 'Pasadena Pete', 'Glendale Gary', 'Eagle Rock Eddie', 'Silver Lake Sid'],
    houston:     ['Space City Sam', 'Montrose Mike', 'Third Ward Terry', 'Heights Harry', 'Midtown Max', 'Galleria Gary', 'Westchase Wayne', 'Katy Keith', 'Sugar Land Steve', 'Cypress Charlie', 'Pearland Pete', 'Spring Branch Steve'],
    chicago:     ['Loop Larry', 'Wicker Park Walt', 'Logan Square Leo', 'Pilsen Pete', 'Bridgeport Bob', 'Hyde Park Henry', 'Humboldt Hector', 'Lawndale Larry', 'Uptown Ugo', 'Rogers Park Ray', 'Englewood Eddie', 'Back of the Yards Billy'],
    detroit:     ['Midtown Mo', 'Corktown Carl', 'Hamtramck Hank', 'Dearborn Dave', 'Eastern Market Ed', 'Mexicantown Miguel', 'Brightmoor Bobby', 'Palmer Park Pat'],
    amsterdam:   ['Dam Danny', 'Jordaan Jan', 'De Pijp Pete', 'Leidseplein Leo', 'Centrum Sam', 'Oost Oscar', 'Bijlmer Bob', 'Westerpark Wim'],
    medellin:    ['Pipe', 'Juancho', 'El Peluche', 'Fercho', 'Parce', 'Gonzo', 'El Enano', 'Chucho'],
    tijuana:     ['Chuy', 'Beto', 'Nacho', 'Memo', 'Toño', 'Gordo', 'Güero', 'Pelón'],
  } as Record<City, string[]>,

  // ── Supply Chain Source Agents (L1/L2/L3) ─────────────────
  source_agents: {
    new_york: [
      { name: 'Dizzy', level: 1, drug_focus: 'ecstasy', cash: 25000, personality: 'Fast-talking street hustler from the Lower East Side. Moves pills at every rave and club in Manhattan. Paranoid about undercovers.' },
      { name: 'Marco', level: 2, drug_focus: 'ecstasy', cash: 75000, personality: 'Calm, calculating mid-level operator. Supplies ecstasy and pharma to a network of street connects across the boroughs. Values loyalty above all.' },
      { name: 'The Chemist', level: 3, drug_focus: 'ecstasy', cash: 250000, personality: 'Reclusive wholesale distributor operating out of a Queens lab. Nobody knows his real name. Supplies half the rave scene in the Northeast.' },
    ],
    miami: [
      { name: 'Flaco', level: 1, drug_focus: 'cocaine', cash: 25000, personality: 'Wiry street dealer from Little Havana. Quick on his feet, quicker with a knife. Moves coke at the beach clubs.' },
      { name: 'La Reina', level: 2, drug_focus: 'cocaine', cash: 75000, personality: 'Formidable woman who controls cocaine distribution across South Beach. Demands respect and gets it.' },
      { name: 'El Padrino', level: 3, drug_focus: 'cocaine', cash: 250000, personality: 'Old-school Colombian wholesaler with deep cartel ties. Meeting him in person is a privilege few earn.' },
    ],
    chicago: [
      { name: 'Shorty', level: 1, drug_focus: 'marijuana', cash: 25000, personality: 'Scrappy South Side hustler who moves weed by the pound. Grew up in the projects.' },
      { name: 'Big Mike', level: 2, drug_focus: 'marijuana', cash: 75000, personality: 'Imposing multi-drug supplier who runs stash houses across the West Side. Former enforcer turned businessman.' },
      { name: 'The Pharmacist', level: 3, drug_focus: 'marijuana', cash: 250000, personality: 'Meticulous wholesale operator who runs distribution like a corporation.' },
    ],
    houston: [
      { name: 'Dusty', level: 1, drug_focus: 'marijuana', cash: 25000, personality: 'Laid-back Texas hustler who moves weed and whatever else pays. Works out of Deep Ellum dive bars.' },
      { name: 'Mack', level: 2, drug_focus: 'marijuana', cash: 75000, personality: 'Sharp-dressed mid-level dealer who supplies marijuana and GHB across North Texas. Former club promoter.' },
      { name: 'The Grower', level: 3, drug_focus: 'marijuana', cash: 250000, personality: 'Reclusive distributor who controls grow operations across rural Texas.' },
    ],
    los_angeles: [
      { name: 'Chino', level: 1, drug_focus: 'cocaine', cash: 25000, personality: 'East LA street dealer who moves coke and ecstasy at Hollywood after-parties. Flashy but street-smart.' },
      { name: 'Diamond', level: 2, drug_focus: 'cocaine', cash: 75000, personality: 'Multi-drug supplier who operates from a chain of nail salons in Koreatown. Sophisticated and dangerous.' },
      { name: 'West Side', level: 3, drug_focus: 'cocaine', cash: 250000, personality: 'Enigmatic wholesale distributor who controls the West Coast pipeline.' },
    ],
    detroit: [
      { name: 'Motor', level: 1, drug_focus: 'ecstasy', cash: 25000, personality: 'Scrappy hustler from the east side. Moves pills at underground parties in abandoned factories.' },
      { name: 'Packard', level: 2, drug_focus: 'ecstasy', cash: 75000, personality: 'Former auto worker turned drug supplier. Runs a network through old factory connections.' },
      { name: 'The Ghost', level: 3, drug_focus: 'ecstasy', cash: 250000, personality: 'Nobody has ever seen him. Operates through dead drops and burner phones. Controls Detroit wholesale.' },
    ],
    amsterdam: [
      { name: 'Pieter', level: 1, drug_focus: 'ecstasy', cash: 25000, personality: 'Friendly coffee shop worker who also moves pills on the side. Knows every tourist trap and rave in the city.' },
      { name: 'Reza', level: 2, drug_focus: 'ecstasy', cash: 75000, personality: 'Iranian-Dutch businessman who supplies MDMA labs. Controls the mid-level distribution in Noord-Holland.' },
      { name: 'De Koning', level: 3, drug_focus: 'ecstasy', cash: 500000, personality: 'The King. Runs the largest MDMA production operation in the Netherlands. Direct lab access, wholesale only.' },
    ],
    medellin: [
      { name: 'Pipe', level: 1, drug_focus: 'cocaine', cash: 15000, personality: 'Young sicario turned street dealer in Poblado. Moves coca paste and finished product in the barrios.' },
      { name: 'El Contador', level: 2, drug_focus: 'cocaine', cash: 100000, personality: 'Former cartel accountant who now runs his own mid-level operation. Meticulous, cold, and very connected.' },
      { name: 'Don Rodrigo', level: 3, drug_focus: 'cocaine', cash: 750000, personality: 'Old cartel boss from the Escobar era. Survived the wars, controls cocaine processing labs in Antioquia. The source.' },
    ],
    tijuana: [
      { name: 'Chuy', level: 1, drug_focus: 'marijuana', cash: 15000, personality: 'Border town hustler who moves weed and pharma across the line. Works the Otay Mesa crossing.' },
      { name: 'El Ingeniero', level: 2, drug_focus: 'marijuana', cash: 100000, personality: 'Tunnel engineer turned drug supplier. Runs a cross-border smuggling network through underground passages.' },
      { name: 'El Señor', level: 3, drug_focus: 'cocaine', cash: 750000, personality: 'Arellano-Félix associate. Controls the Tijuana plaza. Cocaine transit from Colombia, marijuana from Sinaloa. Meeting him is a death sentence or a fortune.' },
    ],
  } as Record<City, SourceAgentSeed[]>,

  // ── Law Enforcement Names ─────────────────────────────────
  dea_agents: ['Agent Sarah Mitchell', 'Agent James "Jimmy" O\'Brien'],

  police_chiefs: {
    amsterdam:   'Commissaris Willem De Groot',
    miami:       'Chief Rafael Dominguez',
    houston:     'Chief Walter "Bull" Henderson',
    new_york:    'Commissioner Frank Castellano',
    chicago:     'Superintendent Patricia Chen',
    los_angeles: 'Chief Robert Tanaka',
    detroit:     'Chief Marcus Blevins',
    medellin:    'Coronel Hernán Jiménez',
    tijuana:     'Comandante José María Gutiérrez',
  } as Record<City, string>,

  lead_detectives: {
    amsterdam:   ['Inspecteur Hendrik Bakker'],
    miami:       ['Det. Lt. Luis Alvarez', 'Det. Lt. Maria Santos'],
    houston:     ['Det. Lt. Ray Hutchinson', 'Det. Lt. Dolores Morales'],
    new_york:    ['Det. Lt. Frank Costello', 'Det. Lt. Sandra Kim'],
    chicago:     ['Det. Lt. Sandra Kowalski', 'Det. Lt. James "Mac" McAllister'],
    los_angeles: ['Det. Lt. Karen Tanaka', 'Det. Lt. Diego Ramirez'],
    detroit:     ['Det. Lt. Denise Williams'],
    medellin:    ['Mayor Carlos Estrada', 'Capitán María del Carmen Ríos'],
    tijuana:     ['Teniente Raúl Sánchez', 'Teniente Elena Morales'],
  } as Record<City, string[]>,

  detective_names: {
    amsterdam:   ['Det. Van der Berg', 'Det. Smit', 'Det. De Jong'],
    miami:       ['Det. Rodriguez', 'Det. Pierre', 'Det. Thompson', 'Det. Nakamura', 'Det. O\'Brien', 'Det. Vasquez'],
    houston:     ['Det. Garcia', 'Det. Johnson', 'Det. Patel', 'Det. Kim'],
    new_york:    ['Det. Murphy', 'Det. Chen', 'Det. Williams', 'Det. Petrov', 'Det. Goldstein', 'Det. Jackson'],
    chicago:     ['Det. Nowak', 'Det. Robinson', 'Det. Martinez', 'Det. O\'Malley', 'Det. Washington', 'Det. Lee'],
    los_angeles: ['Det. Park', 'Det. Hernandez', 'Det. Chang', 'Det. Wilson', 'Det. Nguyen', 'Det. Brown'],
    detroit:     ['Det. Taylor', 'Det. Kowalski', 'Det. Harris', 'Det. Jackson'],
    medellin:    ['Det. Ospina', 'Det. Betancourt', 'Det. Londoño', 'Det. Zapata'],
    tijuana:     ['Det. Bautista', 'Det. Cervantes', 'Det. Delgado', 'Det. Fuentes'],
  } as Record<City, string[]>,

  beat_cop_names: {
    amsterdam:   ['Officer Visser', 'Officer Mulder', 'Officer Dekker', 'Officer Brouwer', 'Officer Jansen'],
    miami:       ['Ofc. Perez', 'Ofc. Baptiste', 'Ofc. Scott', 'Ofc. Rivera', 'Ofc. Chen', 'Ofc. Davis', 'Ofc. Miller', 'Ofc. Garcia', 'Ofc. Thomas', 'Ofc. Martin', 'Ofc. White', 'Ofc. Clark'],
    houston:     ['Ofc. Lopez', 'Ofc. Williams', 'Ofc. Tran', 'Ofc. Brown', 'Ofc. Martinez', 'Ofc. Davis', 'Ofc. Wilson', 'Ofc. Moore'],
    new_york:    ['Ofc. Kelly', 'Ofc. Gomez', 'Ofc. Chung', 'Ofc. Baptiste', 'Ofc. Anderson', 'Ofc. Rivera', 'Ofc. O\'Brien', 'Ofc. Petersen', 'Ofc. Kim', 'Ofc. Williams', 'Ofc. James', 'Ofc. Rodriguez'],
    chicago:     ['Ofc. Murphy', 'Ofc. Santos', 'Ofc. Kowalski', 'Ofc. Brown', 'Ofc. White', 'Ofc. Green', 'Ofc. Adams', 'Ofc. Nelson', 'Ofc. Carter', 'Ofc. Turner', 'Ofc. Hall', 'Ofc. Lopez'],
    los_angeles: ['Ofc. Hernandez', 'Ofc. Park', 'Ofc. Johnson', 'Ofc. Nguyen', 'Ofc. Garcia', 'Ofc. Lee', 'Ofc. Smith', 'Ofc. Davis', 'Ofc. Taylor', 'Ofc. Wilson', 'Ofc. Thompson', 'Ofc. Walker'],
    detroit:     ['Ofc. Jackson', 'Ofc. Williams', 'Ofc. Brown', 'Ofc. Taylor', 'Ofc. Moore', 'Ofc. Davis', 'Ofc. Harris', 'Ofc. Robinson'],
    medellin:    ['Agente Muñoz', 'Agente Sánchez', 'Agente Herrera', 'Agente Cano', 'Agente Duque'],
    tijuana:     ['Oficial Torres', 'Oficial Ramírez', 'Oficial Velázquez', 'Oficial Mendoza', 'Oficial Luna'],
  } as Record<City, string[]>,

  // ── Snitch Names ──────────────────────────────────────────
  snitch_names: {
    amsterdam:   ['Tommy "Tulip" Visser', 'Achmed "Whisper" Bouzid'],
    miami:       ['Eddie "Rat" Gonzalez', 'Haitian Henri', 'Little Tony Bianchi'],
    houston:     ['Slim Jim Harlan', 'Carlos "Lips" Fuentes'],
    new_york:    ['Tony "Whispers" Falcone', 'Danny "Two-Face" Kim', 'Ronnie Rats'],
    chicago:     ['Lil Pete Nowak', 'Reggie "Sneak" Thompson', 'Mouthy Mike Martinez'],
    los_angeles: ['Danny "The Mouth" Kim', 'Eddie "Songbird" Reyes', 'Talkative Trevor'],
    detroit:     ['Terrence "Tipoff" Brown', 'Skinny Pete Wilson'],
    medellin:    ['Ratón Pérez', 'Chucho "El Sapo" Gómez'],
    tijuana:     ['Chismoso Carlos', 'El Sapo Beto'],
  } as Record<City, string[]>,

  // ── Lawyer Names ──────────────────────────────────────────
  lawyer_names: {
    amsterdam:   ['Advocaat Henrik Visser', 'Advocaat Sarah De Boer', 'Advocaat Omar Mansouri'],
    miami:       ['Roberto Vargas, Esq.', 'Jennifer Huang, Esq.', 'Marcus Stone, Esq.', 'Isabella Fernandez, Esq.', 'David Goldberg, Esq.'],
    houston:     ['Mitchell Barnes, Esq.', 'Rosa Delgado, Esq.', 'James "Big Jim" Callahan, Esq.'],
    new_york:    ['Saul Lieberman, Esq.', 'Victoria Chen, Esq.', 'Antonio "Tony" Castellano, Esq.', 'Rachel Goldstein, Esq.', 'Kwame Asante, Esq.'],
    chicago:     ['Patricia Chen, Esq.', 'Michael O\'Brien, Esq.', 'Sandra Gutierrez, Esq.', 'Darnell Washington, Esq.'],
    los_angeles: ['David Goldstein, Esq.', 'Lisa Park, Esq.', 'Carlos Mendoza, Esq.', 'Jennifer Wu, Esq.', 'Tyrone Jackson, Esq.'],
    detroit:     ['Angela Washington, Esq.', 'Robert Kowalski, Esq.', 'Brenda Taylor, Esq.'],
    medellin:    ['Dr. Álvaro Restrepo', 'Dr. Patricia Gómez', 'Dr. Ricardo Mejía'],
    tijuana:     ['Lic. Roberto Cervantes', 'Lic. María Elena Torres', 'Lic. Alfonso Gutiérrez'],
  } as Record<City, string[]>,

  // ── Girlfriend Names ──────────────────────────────────────
  girlfriend_names: {
    amsterdam:   ['Eva Van Der Berg', 'Yasmin Ahmadi', 'Sophie Jansen', 'Fatima El-Amin', 'Laura De Vries', 'Anouk Bakker'],
    miami:       ['Isabella Cruz', 'Jade Baptiste', 'Tatiana Volkov', 'Carmen Delgado', 'Amber Stone', 'Destiny Williams', 'Maria Velasquez', 'Jasmine Pierre', 'Gabriella Santos', 'Crystal Thompson', 'Nicole Rodriguez', 'Vanessa Morales', 'Diamond Jackson', 'Sapphire Blue', 'Ruby Reyes'],
    houston:     ['Crystal Morgan', 'Rosa Gutierrez', 'Destiny Carter', 'Amber Williams', 'Jasmine Nguyen', 'Savannah Moore', 'Diamond Davis', 'Jade Lopez', 'Brittany Thompson', 'Maria Santos'],
    new_york:    ['Maria Velasquez', 'Tiffany Monroe', 'Natasha Petrova', 'Keisha Williams', 'Jennifer Chang', 'Destiny Harris', 'Amber Rose', 'Crystal Lee', 'Diamond Jackson', 'Jasmine Cruz', 'Vanessa Kim', 'Sapphire Blue', 'Ruby Martinez', 'Emerald Green', 'Pearl White'],
    chicago:     ['Destiny Williams', 'Amber Nowak', 'Jasmine Reyes', 'Crystal Washington', 'Diamond Davis', 'Savannah O\'Brien', 'Maria Santos', 'Jade Thompson', 'Ruby Lee', 'Sapphire Blue'],
    los_angeles: ['Ashley Park', 'Selena Orozco', 'Crystal Hernandez', 'Destiny Robinson', 'Amber Nguyen', 'Jasmine Chen', 'Diamond Lee', 'Savannah Wilson', 'Maria Garcia', 'Ruby Kim', 'Jade Brown', 'Sapphire Torres', 'Vanessa Davis', 'Emerald Park', 'Pearl Reyes'],
    detroit:     ['Diamond Davis', 'Keisha Mitchell', 'Amber Williams', 'Crystal Taylor', 'Destiny Moore', 'Jasmine Harris', 'Savannah Brown', 'Ruby Jackson'],
    medellin:    ['Valentina Restrepo', 'Catalina Ríos', 'Daniela Ochoa', 'Isabella Arango', 'Sofía Henao', 'Mariana Gaviria'],
    tijuana:     ['Alejandra Félix', 'Karla Sánchez', 'Guadalupe "Lupita" Morales', 'María José Gutiérrez', 'Diana Torres', 'Fernanda Velázquez'],
  } as Record<City, string[]>,

  // ── Venue/Nightlife Names ─────────────────────────────────
  mob_boss_names: {
    amsterdam:   'Willem "De Wolf" Van Dijk',
    miami:       'Salvatore "Sally Bones" Giordano',
    houston:     'Raymond "Ray-Ray" Thibodeaux',
    new_york:    'Carmine "The Chin" Persico',
    chicago:     'Anthony "Tony Bags" Accardo',
    los_angeles: 'Michael "Mickey Blue Eyes" Franzese',
    detroit:     'Vito "The Hammer" Giacalone',
    medellin:    'Don Fabio "El Padrino" Montoya',
    tijuana:     'Don Benjamín "El Señor" Castañeda',
  } as Record<City, string>,

  mob_lieutenant_names: {
    amsterdam:   ['Dirk "The Enforcer" Brouwer'],
    miami:       ['Nicky "The Nose" Calabrese', 'Jean-Pierre "JP" Toussaint'],
    houston:     ['Bobby "The Boot" Boudreaux', 'Marcus "Slim" Jefferson'],
    new_york:    ['Paulie "Walnuts" Gualtieri', 'Fat Tony Mangano'],
    chicago:     ['Joey "The Clown" Lombardo', 'Sammy "The Snake" Esposito'],
    los_angeles: ['Dominic "The Priest" Moreno', 'Johnny "Hollywood" Kim'],
    detroit:     ['Jackie "The Lackey" DiMaggio'],
    medellin:    ['Jhon Jairo "Popeye" Velásquez', 'Gustavo "El León" Gaviria'],
    tijuana:     ['Arturo "El Narco" Villarreal', 'Ismael "El Mayito" Sánchez'],
  } as Record<City, string[]>,

  venue_manager_names: {
    amsterdam:   ['Bas', 'Koen', 'Floor', 'Daan'],
    miami:       ['Luis', 'Tanya', 'Marco', 'Sofia', 'Derek', 'Valentina'],
    houston:     ['Clint', 'Marlena', 'DeAndre', 'Rosa'],
    new_york:    ['Frankie', 'Nina', 'Koji', 'Aaliyah', 'Dimitri', 'Carmen'],
    chicago:     ['Gus', 'Natasha', 'Eddie', 'Claudia', 'Deshawn', 'Maria'],
    los_angeles: ['Ricky', 'Jade', 'Kai', 'Esperanza', 'Tyson', 'Mika'],
    detroit:     ['Ray', 'Tasha', 'Malik', 'Brenda'],
    medellin:    ['Andrés', 'Camila', 'Santiago', 'Juliana'],
    tijuana:     ['Roberto', 'Daniela', 'Armando', 'Lucía'],
  } as Record<City, string[]>,

  promoter_names: {
    amsterdam:   ['DJ Remy', 'Nadia Night', 'Thunderdome Tom', 'Gabber Gijs', 'Party Piet', 'Rave Ruud'],
    miami:       ['DJ Xander', 'Baby Blue', 'Neon Nina', 'Club King Carlos', 'Ultra Mike', 'Space Cowboy', 'Wynwood Wes', 'Bass Master B', 'Sunset Sam', 'Ibiza Ivan'],
    houston:     ['DJ Screw Jr', 'Candy Girl', 'Space City Sam', 'Chopped Charlie', 'H-Town Heat', 'Warehouse Will'],
    new_york:    ['DJ Frankie Bones', 'Limelight Lisa', 'Tunnel Tom', 'Palladium Pete', 'Sound Factory Steve', 'Twilo Tony', 'Brooklyn Bass', 'Queens Quincy', 'Roxy Roxanne', 'Mars Mike'],
    chicago:     ['DJ Rush Jr', 'Warehouse Wendy', 'Southside Sound', 'Loop Larry', 'Smart Bar Steve', 'Metro Mix Mike', 'Medusa Mary', 'Crobar Chris'],
    los_angeles: ['DJ AM Jr', 'Glow Girl', 'Desert Dawn', 'Nocturnal Nick', 'EDC Eddie', 'Moonshine Mike', 'Hollywood Hannah', 'Venice Vibes', 'Santa Monica Sound', 'Silver Lake Steve'],
    detroit:     ['DJ Derrick Jr', 'Techno Tina', 'Motor City Mike', 'Underground Ursula', 'Packard Plant Pete', 'Warehouse Wanda'],
    medellin:    ['DJ Medallo', 'Reggaeton Rey', 'Party Pablo', 'Club King Carlos', 'Noche Nina', 'Fiesta Fredy'],
    tijuana:     ['DJ Tijuas', 'Border Bass', 'Nortec Neto', 'Club Caribe Carlos', 'La Sexta Selena', 'Revolución Ricky'],
  } as Record<City, string[]>,

  bartender_names: {
    amsterdam:   ['Sanne', 'Bram', 'Femke', 'Thijs', 'Lotte', 'Wouter', 'Fleur', 'Ruben'],
    miami:       ['Carlos', 'Jade', 'Pierre', 'Valentina', 'Derek', 'Aaliyah', 'Marco', 'Sofia', 'Luis', 'Tanya', 'Diego', 'Crystal'],
    houston:     ['Clint', 'Marlena', 'DeAndre', 'Rosa', 'Travis', 'Destiny', 'Carlos', 'Jade'],
    new_york:    ['Frankie', 'Nina', 'Koji', 'Aaliyah', 'Dimitri', 'Carmen', 'Sven', 'Keisha', 'Marco', 'Tiffany', 'Ivan', 'Destiny'],
    chicago:     ['Gus', 'Natasha', 'Eddie', 'Claudia', 'Deshawn', 'Maria', 'Tommy', 'Jade', 'Roberto', 'Amber', 'Stanley', 'Ruby'],
    los_angeles: ['Ricky', 'Jade', 'Kai', 'Esperanza', 'Tyson', 'Mika', 'Dylan', 'Crystal', 'Carlos', 'Amber', 'Trent', 'Destiny'],
    detroit:     ['Ray', 'Tasha', 'Malik', 'Brenda', 'Darnell', 'Crystal', 'Andre', 'Jade'],
    medellin:    ['Andrés', 'Camila', 'Santiago', 'Juliana', 'Felipe', 'Natalia', 'Mateo', 'Valentina'],
    tijuana:     ['Roberto', 'Daniela', 'Armando', 'Lucía', 'Héctor', 'Marisol', 'José', 'Carmen'],
  } as Record<City, string[]>,

  // ── AI Dealer Names ───────────────────────────────────────
  kingpin_names: {
    amsterdam:   'Henk "De Koning" Vermeer',
    miami:       'Rafael "El Jefe" Castillo',
    houston:     'Beaumont "Beau" Thibodeaux',
    new_york:    'Anthony "King Tony" Marchetti',
    chicago:     'Lorenzo "The Don" Calabrese',
    los_angeles: 'Xavier "X" Washington',
    detroit:     'Demetrius "D-King" Johnson',
    medellin:    'Rodrigo "El Rey" Montoya',
    tijuana:     'Benjamín "El Tigre" Arellano',
  } as Record<City, string>,

  established_dealer_names: {
    amsterdam:   ['Maarten "The Professor" Dekker', 'Youssef "Yoyo" Achahbar'],
    miami:       ['Julio "Julio Loco" Fernandez', 'Andre "Dre" Pierre', 'Tony "Montana Jr" Scarfo', 'Keisha "Queen K" Williams', 'Rodrigo "Rod" Suarez'],
    houston:     ['Lamar "Big L" Robinson', 'Carlos "El Gallo" Mendez', 'Tamika "T-Money" Washington'],
    new_york:    ['Vinnie "The Hammer" Rossi', 'Marcus "Ice" Williams', 'Hector "El Diablo" Cruz', 'Kenji "K-Man" Tanaka', 'Dominique "Dom" Toussaint'],
    chicago:     ['Tyrone "T-Bone" Jackson', 'Carlos "Smiley" Reyes', 'Mikey "Two-Guns" DeLuca', 'Jerome "Big J" Washington'],
    los_angeles: ['Kevin "K-Dog" Park', 'Miguel "Shadow" Orozco', 'Darius "D-Block" Robinson', 'Jimmy "Dragon" Chen'],
    detroit:     ['Antoine "A-Town" Williams', 'Sergei "The Butcher" Popov', 'Jamal "Ghost" Price'],
    medellin:    ['Jairo "El Loco" Velásquez', 'Diego "Dieguito" Restrepo'],
    tijuana:     ['Marcos "El Comandante" Villarreal', 'Arturo "El Güero" Bautista'],
  } as Record<City, string[]>,

  mid_level_dealer_names: {
    amsterdam:   ['Bas "Bassie" Mol', 'Karim', 'Stijn', 'Nouri'],
    miami:       ['Little Havana Luis', 'Bayfront Billy', 'Coral Mike', 'Opa-Locka Oscar', 'Cutler Kenny', 'Hialeah Harry', 'Wynwood Wayne', 'Design District Dave', 'Brickell Bob', 'Key West Karl'],
    houston:     ['Third Ward Terry', 'Montrose Mike', 'Heights Harry', 'Midtown Max', 'Galleria Gary', 'Westchase Wayne'],
    new_york:    ['Uptown Jimmy', 'BX Bomber', 'Queens Quincy', 'Staten Island Steve', 'Chelsea Charlie', 'SoHo Sam', 'Tribeca Tom', 'East Village Eddie', 'Bushwick Bill', 'Flatbush Fred'],
    chicago:     ['Loop Larry', 'Wicker Park Walt', 'Logan Square Leo', 'Pilsen Pete', 'Bridgeport Bob', 'Hyde Park Henry', 'Humboldt Hector', 'Lawndale Larry'],
    los_angeles: ['Valley Vic', 'Compton Cal', 'Long Beach Larry', 'Inglewood Ice', 'Santa Monica Sean', 'Pasadena Pete', 'Glendale Gary', 'Eagle Rock Eddie'],
    detroit:     ['Midtown Mo', 'Corktown Carl', 'Hamtramck Hank', 'Dearborn Dave', 'Eastern Market Ed', 'Mexicantown Miguel'],
    medellin:    ['Poblado Pablo', 'Envigado Eddie', 'Laureles Larry', 'El Paisa'],
    tijuana:     ['Zona Norte Nacho', 'Playas Pablo', 'Centro Chuy', 'Otay Oscar'],
  } as Record<City, string[]>,

  street_dealer_names: {
    amsterdam:   ['Jurre', 'Sem', 'Dilan', 'Amir', 'Noah', 'Finn', 'Luca', 'Jesse'],
    miami:       ['Julio', 'Tito', 'Angel', 'Pepe', 'Manny', 'Chico', 'Orlando', 'Rafa', 'Danny Boy', 'Ocean', 'South Beach Steve', 'Key West Karl', 'Bayfront Billy', 'Coral Mike', 'Hialeah Harry', 'Opa-Locka Oscar', 'Cutler Kenny', 'Brickell Bobby', 'Liberty Lee', 'Flagami Frank'],
    houston:     ['Space City Sam', 'Chopped Charlie', 'H-Town Heat', 'Warehouse Will', 'Katy Keith', 'Sugar Land Steve', 'Cypress Charlie', 'Pearland Pete', 'Spring Branch Steve', 'Clear Lake Carl', 'Pasadena Paul', 'Bellaire Bobby', 'Meyerland Mike', 'Alief Al', 'Sharpstown Shane'],
    new_york:    ['Dizzy', 'Slim', 'Ace', 'Lucky', 'Bones', 'Ziggy', 'Prince', 'Harlem Heat', 'The Professor', 'Downtown Dave', 'Brooklyn Bob', 'LES Larry', 'Alphabet City Al', 'Mott Street Mike', 'Tompkins Tommy', 'Ludlow Lou', 'Avenue D Dave', 'Rivington Rick', 'Houston Harry', 'Delancey Dan'],
    chicago:     ['Englewood Eddie', 'Back of the Yards Billy', 'Uptown Ugo', 'Rogers Park Ray', 'Austin Albert', 'Garfield George', 'Chatham Charlie', 'Woodlawn Will', 'Bronzeville Bruce', 'Chinatown Charlie', 'Little Village Luis', 'North Lawndale Nate'],
    los_angeles: ['Silver Lake Sid', 'Westside Wes', 'Venice Vic', 'Culver City Carl', 'Mar Vista Mike', 'Boyle Heights Bobby', 'East LA Eddie', 'South Central Sam', 'Watts Willy', 'Hawthorne Harry', 'Torrance Tom', 'Carson Carl', 'Lynwood Larry', 'Bell Gardens Ben', 'Huntington Park Hank'],
    detroit:     ['Brightmoor Bobby', 'Palmer Park Pat', 'Warrendale Will', 'Grandmont Gary', 'Rosedale Rick', 'Bagley Bart', 'Southwest Sam', 'Livernois Larry', 'Gratiot Gary', 'McNichols Mike'],
    medellin:    ['Barrio Antioquia', 'Manrique Mike', 'Aranjuez Al', 'Bello Bobby', 'Itagüí Ivan', 'Sabaneta Sam', 'Copacabana Carl', 'Rionegro Rick'],
    tijuana:     ['Zona Norte Neto', 'Playas Pete', 'Centro Carlos', 'Otay Óscar', 'Mesa Mike', 'Rosarito Rick', 'Ensenada Eddie', 'Tecate Tom'],
  } as Record<City, string[]>,

  // ── Crew Candidate Names ──────────────────────────────────
  crew_names: {
    amsterdam:   ['Lars', 'Mohammed', 'Daan', 'Youssef', 'Bram', 'Achmed', 'Thijs', 'Omar'],
    miami:       ['Cuban Pete', 'Lil Ricky', 'Gator', 'Flash', 'Beach Boy', 'Neon', 'Palm Tree', 'Diesel'],
    houston:     ['Tex', 'Dusty', 'Lone Star', 'Buckshot', 'Slim Jim', 'Rodeo', 'Blaze', 'Sidewinder'],
    new_york:    ['Vinnie T', 'Big Sal', 'Dee Dee', 'Quick Mike', 'Smooth Eddie', 'Shorty B', 'Two-Time Tony', 'Razor Ray'],
    chicago:     ['Ice Pick', 'Southside Lou', 'Tiny Mack', 'Dapper Dan', 'Silent Sam', 'Bones McGee', 'Sweet Pete', 'Knuckles'],
    los_angeles: ['Hollywood', 'Sunset', 'Low Rider', 'Breeze', 'Viper', 'Shade', 'Echo Park', 'Chrome'],
    detroit:     ['Motor', 'Rust Belt Rick', 'Eight Mile', 'Packard', 'Cass Corridor', 'Rouge', 'Michigan Mike', 'Woodward'],
    medellin:    ['Pipe', 'Juancho', 'Fercho', 'Parce', 'Mono', 'Chucho', 'El Gordo', 'Flaco'],
    tijuana:     ['Chuy', 'Beto', 'Nacho', 'Memo', 'Toño', 'Gordo', 'Güero', 'Pelón'],
  } as Record<City, string[]>,

  // ── Hitman Names ──────────────────────────────────────────
  hitman_names: {
    amsterdam:   ['De Stilte', 'Schaduw'],
    miami:       ['El Silencio', 'The Cuban', 'Ghost Rider'],
    houston:     ['The Ranger', 'Lone Wolf'],
    new_york:    ['The Cleaner', 'Mr. Nobody', 'Ice Man'],
    chicago:     ['The Professional', 'Silent Night', 'Zero'],
    los_angeles: ['The Phantom', 'Night Shade', 'Void'],
    detroit:     ['The Mechanic', 'Wraith'],
    medellin:    ['El Sicario', 'La Sombra', 'El Verdugo'],
    tijuana:     ['El Pozolero', 'La Sombra del Norte', 'El Verdugo de Tijuana'],
  } as Record<City, string[]>,

  // ── Prison Character Names ────────────────────────────────
  prison_boss_names: {
    amsterdam:   'Grote Jan',
    miami:       'Big Papi Hernandez',
    houston:     'Warden\'s Nightmare',
    new_york:    'King Solomon',
    chicago:     'Iron Mike',
    los_angeles: 'El Jefe',
    detroit:     'The Warden',
    medellin:    'El Patrón',
    tijuana:     'El Señor de la Cárcel',
  } as Record<City, string>,

  prison_character_names: {
    amsterdam:   ['Dikke Dirk', 'Lange Frans', 'Kleine Piet', 'Gekke Gerrit', 'Vieze Vic', 'Stille Sjaak', 'Bange Bert', 'Malle Mees', 'Rare Ruud', 'Schele Siem', 'Henkie Hansen', 'Oude Olaf', 'Jonge Jan', 'Snelle Sam', 'Magere Max'],
    miami:       ['Machete Mike', 'Island Ice', 'Cubano', 'Big Papa', 'Haitian Jack', 'South Beach Sam', 'Reef Runner', 'Gator Bait', 'Palm Reader', 'Sand Man', 'Coconut Carl', 'Hurricane Harry', 'Bay Breeze', 'Coral King', 'Marina Man', 'Dock Worker Dan', 'Fisher Frank', 'Shrimp Boat Steve', 'Pelican Pete', 'Mangrove Mike'],
    houston:     ['Rodeo Rick', 'Oil Field', 'Bayou Bob', 'Space Cadet', 'Cattle King', 'Ranch Hand', 'Prairie Dog', 'Dust Devil', 'Armadillo', 'Rattlesnake', 'Longhorn Larry', 'Tumbleweed', 'Mesquite Mike', 'Red River', 'Canyon Cal', 'Mesa Matt', 'Cactus Carl', 'Sage Brush Sam', 'Barbed Wire Bill', 'Dry Gulch'],
    new_york:    ['Concrete Charlie', 'Subway Sam', 'Bridge Builder', 'Tunnel Rat', 'Fifth Avenue', 'Times Square', 'Broadway Bill', 'Central Park', 'East River', 'Battery Park Bob', 'Wall Street Willy', 'Bowery Boy', 'Chinatown Charlie', 'Little Italy Lou', 'Bronx Bull', 'Queens King', 'Staten Island Sal', 'Harlem Heat', 'Brooklyn Bomber', 'Chelsea Chris'],
    chicago:     ['Windy City Willy', 'Lake Shore', 'Deep Dish', 'Stockyard Steve', 'Midway Mike', 'Navy Pier', 'Gold Coast', 'River North', 'Wrigley', 'Soldier Field Sam', 'The El', 'Sears Tower', 'Second City Sam', 'Magnificent Mile', 'Union Station', 'Prairie Pete', 'Lakefront Larry', 'Southside Sal', 'Westside Willie', 'North Shore Nick'],
    los_angeles: ['Sunset Strip', 'Venice Beach', 'Hollywood Hills', 'Skid Row', 'Echo Park', 'Silver Lake', 'East Side Eddie', 'West Side Wes', 'The Valley', 'Beverly Bill', 'Santa Monica Sam', 'Malibu Mike', 'Pasadena Pete', 'Compton Carl', 'Inglewood Ice', 'Long Beach Larry', 'Watts Willy', 'Culver City Cal', 'Mar Vista Mike', 'Boyle Heights Bob'],
    detroit:     ['Motor City Mike', 'Eight Mile Ed', 'Woodward Wes', 'Gratiot Gary', 'Rouge River', 'Packard Plant', 'Highland Park', 'Hamtramck Harry', 'Dearborn Dave', 'Corktown Carl', 'Midtown Mo', 'Eastern Market', 'Belle Isle Bob', 'Ambassador Al', 'Motown Mike'],
    medellin:    ['El Preso', 'Medallo', 'Paisa Pete', 'Envigado Eddie', 'Poblado Pablo', 'La Candelaria', 'El Hueco', 'Aranjuez Al', 'Bello Bobby', 'Itagüí Ivan', 'Sabaneta Sam', 'Copacabana Carl', 'Rionegro Rick', 'El Peñol', 'Caldas Cal'],
    tijuana:     ['Zona Norte', 'Playas Pete', 'Centro Cal', 'La Línea', 'El Muro', 'Otay Oscar', 'Mesa Mike', 'Rosarito Rick', 'Ensenada Eddie', 'Tecate Tom', 'Mexicali Mike', 'Cacho', 'El Pelón', 'Cholo Charlie', 'La Rata'],
  } as Record<City, string[]>,

  corrupt_guard_names: {
    amsterdam:   ['Guard Hendriks'],
    miami:       ['Guard Rodriguez', 'Guard Thompson'],
    houston:     ['Guard Martinez', 'Guard Johnson'],
    new_york:    ['Guard O\'Brien', 'Guard Santos'],
    chicago:     ['Guard Kowalski', 'Guard Davis'],
    los_angeles: ['Guard Hernandez', 'Guard Park'],
    detroit:     ['Guard Williams', 'Guard Taylor'],
    medellin:    ['Guardia Muñoz', 'Guardia Herrera'],
    tijuana:     ['Guardia Ramírez', 'Guardia Velázquez'],
  } as Record<City, string[]>,

  // ── Undercover Cop Names (per city, civilian-sounding) ─────
  undercover_names: {
    amsterdam:   ['Pieter "Pete" Jansen'],
    miami:       ['Rico Delgado', 'Tommy Sands'],
    houston:     ['Jake Riley'],
    new_york:    ['Danny Malone', 'Marco "Slim" Rosetti'],
    chicago:     ['Steve Kowalczyk', 'Eddie Reeves'],
    los_angeles: ['Chris Avila', 'Mike Tran'],
    detroit:     ['Darnell Brooks'],
    medellin:    ['Andrés "El Flaco" Ruiz'],
    tijuana:     ['Miguel "Miguelito" Serrano'],
  } as Record<City, string[]>,

  // ── Expanded DEA Names ──────────────────────────────────────
  dea_case_agents: ['SA David Chen', 'SA Patricia Morales'],
  dea_field_agents: ['SA Marcus Thompson', 'SA Karen Osei', 'SA Roberto Díaz'],
  dea_undercovers: ['SA "Danny Slick" Morrow'],
  dea_director: ['AD Richard Calloway'],

  // ── Interpol Names ──────────────────────────────────────────
  interpol_coordinator: ['Cmdr. Jean-Luc Bertrand'],
  interpol_liaisons: ['Officer Ingrid Svensson', 'Officer Tomás Reyes', 'Officer Akiko Tanaka'],
  interpol_undercovers: ['Operative "Marcel Fontaine"'],

  // ── Internal Affairs Names ──────────────────────────────────
  ia_investigators: [
    'Inv. Dorothy Hayes', 'Inv. Samuel Park', 'Inv. Maria Vasquez',
    'Inv. Robert Okafor', 'Inv. Catherine Li',
  ],

  // ── Family Names ──────────────────────────────────────────
  family_names: ['Mom', 'Uncle Ray', 'Cousin Marcus', 'Sister Keisha', 'Grandma Rose', 'Brother Dante'],

  // ── Companion Names ───────────────────────────────────────
  companion_names: [
    'Shadow', 'Ace', 'Slim', 'Lucky', 'Ghost', 'Blaze', 'Frost', 'Dice',
    'Razor', 'Echo', 'Viper', 'Phoenix', 'Storm', 'Blade', 'Cipher',
  ],
};

// ════════════════════════════════════════════════════════════
// POPULATION TARGETS PER CITY
// ════════════════════════════════════════════════════════════

export interface CityPopulation {
  supply_chain: number;
  law_enforcement: number;
  venue_nightlife: number;
  ai_dealers: number;
  social_support: number;
  prison: number;
  total: number;
}

export const CITY_POPULATIONS: Record<City, CityPopulation> = {
  amsterdam:   { supply_chain: 20, law_enforcement: 8, venue_nightlife: 16, ai_dealers: 8, social_support: 6, prison: 15, total: 73 },
  miami:       { supply_chain: 32, law_enforcement: 20, venue_nightlife: 26, ai_dealers: 28, social_support: 16, prison: 30, total: 152 },
  houston:     { supply_chain: 24, law_enforcement: 16, venue_nightlife: 18, ai_dealers: 20, social_support: 12, prison: 25, total: 115 },
  new_york:    { supply_chain: 32, law_enforcement: 20, venue_nightlife: 26, ai_dealers: 28, social_support: 16, prison: 30, total: 152 },
  chicago:     { supply_chain: 24, law_enforcement: 16, venue_nightlife: 18, ai_dealers: 20, social_support: 12, prison: 25, total: 115 },
  los_angeles: { supply_chain: 32, law_enforcement: 20, venue_nightlife: 26, ai_dealers: 28, social_support: 16, prison: 30, total: 152 },
  detroit:     { supply_chain: 14, law_enforcement: 12, venue_nightlife: 12, ai_dealers: 16, social_support: 8, prison: 15, total: 77 },
  medellin:    { supply_chain: 20, law_enforcement: 12, venue_nightlife: 14, ai_dealers: 10, social_support: 8, prison: 15, total: 79 },
  tijuana:     { supply_chain: 18, law_enforcement: 12, venue_nightlife: 12, ai_dealers: 10, social_support: 8, prison: 12, total: 72 },
};

// Global pool: ~25 (companions + traveling characters)
export const GLOBAL_POOL_SIZE = 25;

// ════════════════════════════════════════════════════════════
// AI DEALER DEFAULTS
// ════════════════════════════════════════════════════════════


/**
 * Reserved player persona names — used by the sim harness for hardcoded personas.
 * These must NEVER be generated by the LLM name generator for AI dealers or companions.
 * Kept here (not in harness-realistic.ts) to avoid circular imports.
 */
export const RESERVED_PLAYER_NAMES = [
  'Rico', 'Luna', 'Slim', 'Ghost', 'Doc', 'Kat',
  'Dre', 'Molly', 'Herb', 'Juice', 'Nurse', 'Khole',
  'Fuego', 'Zen', 'Cheech', 'Siren', 'Script', 'Drip',
  'Blitz', 'Venom', 'Echo', 'Rogue', 'Cipher', 'Nova',
  'Flash', 'Havoc', 'Shade', 'Riot',
];

export const AI_DEALER_DEFAULTS = {
  /** Total AI dealer slots */
  slotCount: 30,
  /** Cash range for dynasty spawns (inherited money — fresh spawns use STARTING.cash like humans) */
  dynastyCashRange: [25_000, 75_000] as [number, number],
  /** Extra connections for DYNASTY spawns only (fresh spawns get same 1 connection as humans) */
  extraConnections: 2,
  /** Extra spots for DYNASTY spawns only (fresh spawns get same 2-3 as humans) */
  extraSpots: 3,
  /** Respawn delay range in game-hours after death */
  respawnDelayHours: [12, 48] as [number, number],
  /** Probability of dynasty spawn for established-tier deaths */
  establishedDynastyChance: 0.5,
  /** Probability of inheriting predecessor's city on dynasty spawn */
  cityInheritChance: 0.8,
};

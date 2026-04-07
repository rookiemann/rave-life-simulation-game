/**
 * Prison Sim Seed — populates facilities and prison agents.
 * Run: npx tsx src/prison-sim/seed.ts
 */

import { execute } from '../db/sqlite.js';
import { v4 as uuid } from 'uuid';
import { CITY_FACILITIES, FACILITY_PROFILES, type FacilityType, type PrisonSkillName } from './config.js';
import type { PrisonAgentRole } from './models.js';
import { fileURLToPath } from 'node:url';

// ── Agent Templates ─────────────────────────────────────────

interface AgentTemplate {
  name: string;
  role: PrisonAgentRole;
  personality: string;
  backstory: string;
  connection_city?: string;
  connection_drug?: string;
  connection_tier?: number;
  crew_potential?: boolean;
  crew_role?: string;
  skill_teaches?: PrisonSkillName;
  is_corrupt?: boolean;
  bribe_cost?: number;
  shakedown_rate?: number;
  release_day?: number;
}

// Per-city agent pools — 20-34 agents per facility
const CITY_AGENT_POOLS: Record<string, AgentTemplate[]> = {
  new_york: [
    // Shot-caller
    { name: 'Big Moe', role: 'shot_caller', personality: 'Calculating, respected, old-school', backstory: 'Former Harlem kingpin doing 15 for conspiracy. Runs the block with a quiet word.', connection_city: 'new_york', connection_tier: 4, skill_teaches: 'networking' },
    // Connected inmates
    { name: 'Frankie Pipes', role: 'connected_inmate', personality: 'Smooth-talking Italian', backstory: 'Mob-connected fence. Knows every buyer on the East Coast.', connection_city: 'new_york', connection_drug: 'cocaine', connection_tier: 4, skill_teaches: 'hustle', crew_potential: true, crew_role: 'fixer' },
    { name: 'Dutch', role: 'connected_inmate', personality: 'Quiet, observant, calculating', backstory: 'Amsterdam import specialist. Got caught at JFK with 50kg of MDMA.', connection_city: 'amsterdam', connection_drug: 'ecstasy', connection_tier: 5, skill_teaches: 'languages', crew_potential: true, crew_role: 'money_handler' },
    { name: 'Professor', role: 'jailhouse_lawyer', personality: 'Bookish, precise, helpful', backstory: 'Disbarred attorney doing 3 years for money laundering. Still knows every legal trick.', skill_teaches: 'legal_knowledge' },
    // Inmates
    { name: 'Razor', role: 'enforcer', personality: 'Explosive, loyal to friends', backstory: 'Street muscle from the Bronx. Will watch your back if you earn it.', crew_potential: true, crew_role: 'muscle', skill_teaches: 'fighting' },
    { name: 'Ghost', role: 'inmate', personality: 'Silent, watchful, paranoid', backstory: 'Former lookout for a Brooklyn crew. Eyes everywhere.', crew_potential: true, crew_role: 'lookout' },
    { name: 'Slim', role: 'smuggler', personality: 'Entrepreneurial, risk-loving', backstory: 'Runs the contraband pipeline through the kitchen. Can get anything for a price.', skill_teaches: 'hustle' },
    { name: 'Chef', role: 'cook', personality: 'Methodical, patient, precise', backstory: 'Former restaurant chemist. Taught himself GHB synthesis from a textbook.', connection_drug: 'ghb', connection_tier: 3, skill_teaches: 'chemistry' },
    { name: 'Preacher', role: 'inmate', personality: 'Charismatic, calming, wise', backstory: 'Former dealer who found religion. Still knows the streets.', skill_teaches: 'patience' },
    { name: 'Diablo', role: 'inmate', personality: 'Hot-headed, territorial', backstory: 'Washington Heights dealer. In for distribution.', connection_city: 'new_york', connection_drug: 'cocaine', connection_tier: 2 },
    { name: 'Two-Time', role: 'inmate', personality: 'Resigned, streetwise', backstory: 'Second stint in Rikers. Knows the system inside out.', skill_teaches: 'hustle' },
    // Guards
    { name: 'Officer Martinez', role: 'guard', personality: 'Strict but fair', backstory: '10-year veteran. Follows the rules but turns a blind eye to small stuff.', is_corrupt: false, shakedown_rate: 0.05 },
    { name: 'Officer Davis', role: 'guard', personality: 'Lazy, easily bribed', backstory: 'Works doubles to pay child support. Cash talks.', is_corrupt: true, bribe_cost: 30, shakedown_rate: 0.02 },
    { name: 'Officer Chen', role: 'guard', personality: 'By the book, relentless', backstory: 'Ambitious. Looking for a promotion. Runs frequent shakedowns.', is_corrupt: false, shakedown_rate: 0.12 },
  ],
  chicago: [
    { name: 'King Solomon', role: 'shot_caller', personality: 'Strategic, ruthless, respected', backstory: 'Former Vice Lord general. Still commands from inside Cook County.', connection_city: 'chicago', connection_tier: 4, skill_teaches: 'intimidation' },
    { name: 'Peanut', role: 'connected_inmate', personality: 'Hustler, social butterfly', backstory: 'South Side dealer with connections across the Midwest.', connection_city: 'detroit', connection_drug: 'cocaine', connection_tier: 3, skill_teaches: 'networking', crew_potential: true, crew_role: 'runner' },
    { name: 'Bookworm', role: 'jailhouse_lawyer', personality: 'Quiet genius, dry humor', backstory: 'Self-taught legal mind. Won his own appeal on a technicality.', skill_teaches: 'legal_knowledge' },
    { name: 'Loco', role: 'enforcer', personality: 'Unpredictable, fierce loyalty', backstory: 'Latin King enforcer. Dangerous enemy, unshakeable ally.', crew_potential: true, crew_role: 'muscle', skill_teaches: 'fighting' },
    { name: 'Wire', role: 'smuggler', personality: 'Tech-savvy, resourceful', backstory: 'Rigged the phone system. Runs the communication hustle.', skill_teaches: 'hustle' },
    { name: 'Doc', role: 'inmate', personality: 'Careful, knowledgeable', backstory: 'Pharmacy tech turned pill dealer. Knows how to doctor-shop Valium and Xanax scripts.', connection_drug: 'benzos', connection_tier: 3, skill_teaches: 'chemistry' },
    { name: 'Ace', role: 'inmate', personality: 'Cool under pressure, card shark', backstory: 'Professional gambler. Runs the yard games.', skill_teaches: 'hustle' },
    { name: 'Young Buck', role: 'inmate', personality: 'Eager, impressionable', backstory: 'First offense, 19 years old. Looking for guidance.', crew_potential: true, crew_role: 'runner' },
    { name: 'OG Smooth', role: 'inmate', personality: 'Veteran, philosophical', backstory: 'Third bid. Knows the prison system like his own house.', skill_teaches: 'patience' },
    { name: 'Officer Williams', role: 'guard', personality: 'Overworked, sympathetic', backstory: 'Grew up on the same blocks. Gets it.', is_corrupt: false, shakedown_rate: 0.03 },
    { name: 'Officer Thompson', role: 'guard', personality: 'Power-tripping, corrupt', backstory: 'Uses his badge to run his own side business.', is_corrupt: true, bribe_cost: 40, shakedown_rate: 0.08 },
  ],
  miami: [
    { name: 'El Cubano', role: 'shot_caller', personality: 'Charming, dangerous, well-connected', backstory: 'Cuban exile with deep Miami roots. Cocaine aristocracy.', connection_city: 'medellin', connection_drug: 'cocaine', connection_tier: 5, skill_teaches: 'networking' },
    { name: 'Haitian Jack', role: 'connected_inmate', personality: 'Quiet intensity, spiritual', backstory: 'Runs product through Little Haiti. International connections.', connection_city: 'miami', connection_drug: 'cocaine', connection_tier: 3, skill_teaches: 'languages', crew_potential: true, crew_role: 'runner' },
    { name: 'Beach Boy', role: 'inmate', personality: 'Laid-back surfer vibe, sharp mind', backstory: 'Ecstasy distributor for the South Beach club scene.', connection_drug: 'ecstasy', connection_tier: 3, skill_teaches: 'hustle' },
    { name: 'Abogado', role: 'jailhouse_lawyer', personality: 'Former defense attorney', backstory: 'Got caught laundering cartel money. Still sharp as a razor.', skill_teaches: 'legal_knowledge' },
    { name: 'Machete', role: 'enforcer', personality: 'Silent, deadly, loyal', backstory: 'Former bodyguard for a Colombian family.', crew_potential: true, crew_role: 'muscle', skill_teaches: 'fighting' },
    { name: 'Tico', role: 'smuggler', personality: 'Fast-talking, resourceful', backstory: 'Runs contraband through the visiting room.', skill_teaches: 'hustle' },
    { name: 'Lady D', role: 'inmate', personality: 'Tough, maternal, connected', backstory: 'Ran a stash house network. Knows every safe house in Dade County.', connection_city: 'miami', connection_tier: 2 },
    { name: 'Roche', role: 'smuggler', personality: 'Cool, well-traveled, connected', backstory: 'Smuggled Rohypnol from Tijuana pharmacies into Miami clubs for years. Knows every border trick.', connection_drug: 'rohypnol', connection_city: 'tijuana', connection_tier: 4, skill_teaches: 'hustle' },
    { name: 'Ketamine Ken', role: 'cook', personality: 'Mad scientist energy', backstory: 'Veterinary tech who figured out ketamine synthesis.', connection_drug: 'ketamine', connection_tier: 3, skill_teaches: 'cooking' },
    { name: 'Officer Reyes', role: 'guard', personality: 'Friendly, takes favors', backstory: 'Born in Cuba. Sympathetic to certain inmates.', is_corrupt: true, bribe_cost: 25, shakedown_rate: 0.04 },
    { name: 'Officer Brooks', role: 'guard', personality: 'Career corrections, no nonsense', backstory: '20 years in. Seen everything. Hard to surprise.', is_corrupt: false, shakedown_rate: 0.07 },
  ],
  los_angeles: [
    { name: 'Big Puppet', role: 'shot_caller', personality: 'Cold, calculating, feared', backstory: 'Mexican Mafia affiliate. Controls the Sureño blocks.', connection_city: 'tijuana', connection_tier: 4, skill_teaches: 'intimidation' },
    { name: 'Hollywood', role: 'connected_inmate', personality: 'Flashy, connected, smooth talker', backstory: 'Entertainment industry drug supplier. Knows the Westside scene.', connection_city: 'los_angeles', connection_drug: 'cocaine', connection_tier: 3, skill_teaches: 'networking', crew_potential: true, crew_role: 'fixer' },
    { name: 'Smiley', role: 'inmate', personality: 'Deceptively friendly', backstory: 'East LA runner turned dealer. Gang ties run deep.', crew_potential: true, crew_role: 'runner' },
    { name: 'Chemist', role: 'cook', personality: 'Nerdy, precise, methodical', backstory: 'Former UCLA chemistry student. Ran a lab in the Valley.', connection_drug: 'ghb', connection_tier: 3, skill_teaches: 'chemistry' },
    { name: 'Dreads', role: 'enforcer', personality: 'Jamaican, spiritual warrior', backstory: 'Enforcer for a Crip set. Fierce but philosophical.', crew_potential: true, crew_role: 'muscle', skill_teaches: 'fighting' },
    { name: 'Lucky', role: 'smuggler', personality: 'Bold, creative, lucky', backstory: 'Gets contraband in through the laundry service.', skill_teaches: 'hustle' },
    { name: 'Juice', role: 'inmate', personality: 'Huge, vain, talkative', backstory: 'Venice Beach steroid dealer. Supplied half the gyms in LA County with home-brewed test and deca.', connection_drug: 'steroids', connection_tier: 3, skill_teaches: 'chemistry', crew_potential: true, crew_role: 'runner' },
    { name: 'OG Bone', role: 'inmate', personality: 'Old-school gangster, mentoring', backstory: 'Been in and out of Twin Towers for 20 years.', skill_teaches: 'patience' },
    { name: 'Officer Kim', role: 'guard', personality: 'New, scared, corruptible', backstory: 'Fresh from the academy. Doesn\'t know the rules yet.', is_corrupt: true, bribe_cost: 20, shakedown_rate: 0.03 },
    { name: 'Officer Jackson', role: 'guard', personality: 'Veteran, fair, sharp-eyed', backstory: 'Runs a tight unit. Hard to sneak anything past.', is_corrupt: false, shakedown_rate: 0.10 },
  ],
  houston: [
    { name: 'Trae', role: 'shot_caller', personality: 'Southern charm, iron fist', backstory: 'Houston trap king. Controls the Southside from Harris County.', connection_city: 'houston', connection_tier: 4, skill_teaches: 'networking' },
    { name: 'Crawfish', role: 'connected_inmate', personality: 'Cajun drawl, shrewd', backstory: 'Ran product along I-10 from New Orleans to Houston.', connection_city: 'houston', connection_drug: 'marijuana', connection_tier: 3, skill_teaches: 'hustle', crew_potential: true, crew_role: 'runner' },
    { name: 'Slim Thug', role: 'enforcer', personality: 'Tall, quiet, deadly', backstory: 'Former bouncer turned muscle-for-hire.', crew_potential: true, crew_role: 'muscle', skill_teaches: 'fighting' },
    { name: 'Iron Mike', role: 'inmate', personality: 'Massive, disciplined, knowledgeable', backstory: 'Ran a steroid lab out of a Westheimer gym. Synthesized test and deca for half the bodybuilders in Texas.', connection_drug: 'steroids', connection_tier: 3, skill_teaches: 'chemistry' },
    { name: 'Bayou', role: 'inmate', personality: 'Country smart, patient', backstory: 'Grew marijuana in the swamps. Patience is his game.', skill_teaches: 'patience' },
    { name: 'Hector', role: 'connected_inmate', personality: 'Cartel-adjacent, careful', backstory: 'Tijuana connection who ran Houston distribution.', connection_city: 'tijuana', connection_drug: 'cocaine', connection_tier: 4, skill_teaches: 'languages' },
    { name: 'Doc Holiday', role: 'jailhouse_lawyer', personality: 'Colorful, brilliant, alcoholic', backstory: 'Disgraced prosecutor. Knows every DA in Harris County.', skill_teaches: 'legal_knowledge' },
    { name: 'Officer Gonzalez', role: 'guard', personality: 'Hard-working, borderline corrupt', backstory: 'Family across the border. Sympathetic to certain causes.', is_corrupt: true, bribe_cost: 25, shakedown_rate: 0.04 },
    { name: 'Officer White', role: 'guard', personality: 'Redneck, aggressive', backstory: 'Ex-military. Runs the block like a barracks.', is_corrupt: false, shakedown_rate: 0.09 },
  ],
  detroit: [
    { name: 'Motor City Mike', role: 'shot_caller', personality: 'Tough, loyal, old Detroit', backstory: 'Former Young Boys Inc member. Living legend in Wayne County.', connection_city: 'detroit', connection_tier: 4, skill_teaches: 'intimidation' },
    { name: 'Youngstown', role: 'connected_inmate', personality: 'Ohio hustler, ambitious', backstory: 'Ran cocaine through the Rust Belt corridor.', connection_city: 'chicago', connection_drug: 'cocaine', connection_tier: 3, skill_teaches: 'networking', crew_potential: true, crew_role: 'money_handler' },
    { name: 'Scrappy', role: 'enforcer', personality: 'Small but vicious', backstory: 'Street fighter from 8 Mile. Never backs down.', crew_potential: true, crew_role: 'muscle', skill_teaches: 'fighting' },
    { name: 'Q-Tip', role: 'inmate', personality: 'Quiet, observant, artistic', backstory: 'Former DJ turned ecstasy dealer at warehouse raves.', connection_drug: 'ecstasy', connection_tier: 2, skill_teaches: 'hustle' },
    { name: 'Brick', role: 'smuggler', personality: 'Reliable, no-nonsense', backstory: 'Gets things in through the laundry. Steady supply.', skill_teaches: 'hustle' },
    { name: 'Officer Brown', role: 'guard', personality: 'Community-minded, firm', backstory: 'From the neighborhood. Keeps things fair.', is_corrupt: false, shakedown_rate: 0.04 },
    { name: 'Officer Kowalski', role: 'guard', personality: 'Old school, corruptible', backstory: 'Close to retirement. Looking to supplement his pension.', is_corrupt: true, bribe_cost: 35, shakedown_rate: 0.03 },
  ],
  amsterdam: [
    { name: 'Van der Berg', role: 'shot_caller', personality: 'Sophisticated, multilingual', backstory: 'Former ecstasy manufacturer. Ran the biggest lab in the Netherlands.', connection_city: 'amsterdam', connection_drug: 'ecstasy', connection_tier: 5, skill_teaches: 'chemistry' },
    { name: 'Turkish Ali', role: 'connected_inmate', personality: 'Business-minded, reliable', backstory: 'Hashish importer with connections across Europe and Turkey.', connection_city: 'amsterdam', connection_drug: 'marijuana', connection_tier: 4, skill_teaches: 'languages', crew_potential: true, crew_role: 'runner' },
    { name: 'Klaus', role: 'jailhouse_lawyer', personality: 'German precision, dry wit', backstory: 'Former corporate lawyer. Knows EU law inside out.', skill_teaches: 'legal_knowledge' },
    { name: 'Moroccan Mo', role: 'smuggler', personality: 'Charming, well-connected', backstory: 'Hash pipeline from Morocco. Can get anything through the port.', connection_drug: 'marijuana', connection_tier: 3, skill_teaches: 'hustle' },
    { name: 'Pieter', role: 'inmate', personality: 'Friendly, straightforward', backstory: 'Small-time ecstasy dealer. Good guy caught up.', crew_potential: true, crew_role: 'runner' },
    { name: 'Officer Jansen', role: 'guard', personality: 'Professional, respectful', backstory: 'Trained in de-escalation. Fair but firm.', is_corrupt: false, shakedown_rate: 0.02 },
    { name: 'Officer De Vries', role: 'guard', personality: 'Pragmatic, flexible', backstory: 'Looks the other way for small infractions. Reasonable.', is_corrupt: true, bribe_cost: 50, shakedown_rate: 0.01 },
  ],
  medellin: [
    { name: 'Don Julio', role: 'shot_caller', personality: 'Paisa patriarch, fearsome respect', backstory: 'Former cartel lieutenant. Even the guards defer to him.', connection_city: 'medellin', connection_drug: 'cocaine', connection_tier: 5, skill_teaches: 'networking' },
    { name: 'El Químico', role: 'cook', personality: 'Brilliant chemist, quiet', backstory: 'Manufactured the purest cocaine in Antioquia. Lab genius.', connection_drug: 'cocaine', connection_tier: 4, skill_teaches: 'chemistry' },
    { name: 'Sicario', role: 'enforcer', personality: 'Cold, professional, loyal', backstory: 'Former cartel sicario. Deadly skills.', crew_potential: true, crew_role: 'muscle', skill_teaches: 'fighting' },
    { name: 'Padre Miguel', role: 'inmate', personality: 'Spiritual, connected, trusted', backstory: 'Defrocked priest who laundered money. Everyone confides in him.', skill_teaches: 'patience' },
    { name: 'Pipe', role: 'smuggler', personality: 'Fearless, creative', backstory: 'Gets anything through the walls. Guards are customers.', skill_teaches: 'hustle' },
    { name: 'La Abuela', role: 'connected_inmate', personality: 'Grandmotherly, terrifying connections', backstory: 'Matriarch of a trafficking family. Her word opens doors from Bogotá to Miami.', connection_city: 'miami', connection_drug: 'cocaine', connection_tier: 5, skill_teaches: 'languages' },
    { name: 'Guardia Rojas', role: 'guard', personality: 'Corrupt, helpful for a price', backstory: 'Makes more from inmates than his salary.', is_corrupt: true, bribe_cost: 10, shakedown_rate: 0.02 },
    { name: 'Guardia Lopez', role: 'guard', personality: 'Rookie, scared, buyable', backstory: 'First month on the job. Terrified of the inmates.', is_corrupt: true, bribe_cost: 8, shakedown_rate: 0.01 },
  ],
  tijuana: [
    { name: 'El Tigre', role: 'shot_caller', personality: 'Cartel boss energy, strategic', backstory: 'Tijuana Cartel lieutenant. Runs the prison like a business.', connection_city: 'tijuana', connection_drug: 'cocaine', connection_tier: 5, skill_teaches: 'intimidation' },
    { name: 'Flaco', role: 'connected_inmate', personality: 'Skinny, fast-talking, connected', backstory: 'Cross-border smuggler. Knows every tunnel.', connection_city: 'los_angeles', connection_drug: 'marijuana', connection_tier: 4, skill_teaches: 'hustle', crew_potential: true, crew_role: 'runner' },
    { name: 'El Doctor', role: 'jailhouse_lawyer', personality: 'Former medical student turned fixer', backstory: 'Dropped out of med school for the cartels. Sharp legal mind.', skill_teaches: 'legal_knowledge' },
    { name: 'Lobo', role: 'enforcer', personality: 'Wolf-like cunning, feared', backstory: 'Former plaza boss enforcer. Feared across Baja.', crew_potential: true, crew_role: 'muscle', skill_teaches: 'fighting' },
    { name: 'Rata', role: 'smuggler', personality: 'Sneaky, reliable, connected', backstory: 'The pipeline. Whatever you need, he knows someone.', skill_teaches: 'hustle' },
    { name: 'Gringo Mike', role: 'inmate', personality: 'American stuck in Mexican prison', backstory: 'Got caught with product at the border. Desperate to get home.', connection_city: 'los_angeles', connection_tier: 2, crew_potential: true, crew_role: 'runner' },
    { name: 'El Farmacéutico', role: 'connected_inmate', personality: 'Quiet, meticulous, professional', backstory: 'Ran a Tijuana pharmacy that sold roofies and steroids over the counter to American buyers. Knows every pharmacist in Baja.', connection_drug: 'rohypnol', connection_city: 'tijuana', connection_tier: 4, skill_teaches: 'hustle', crew_potential: true, crew_role: 'fixer' },
    { name: 'Guardia Mendez', role: 'guard', personality: 'Low-paid, pragmatic', backstory: 'Just trying to survive. Cash is king.', is_corrupt: true, bribe_cost: 8, shakedown_rate: 0.02 },
    { name: 'Guardia Torres', role: 'guard', personality: 'Violent, territorial', backstory: 'Brutalizes inmates who don\'t pay. Runs protection himself.', is_corrupt: true, bribe_cost: 15, shakedown_rate: 0.06 },
  ],
};

// ── Seed Function ───────────────────────────────────────────

export async function seedPrisonSim(): Promise<{ facilities: number; agents: number }> {
  let facilityCount = 0;
  let agentCount = 0;

  for (const [city, cityFac] of Object.entries(CITY_FACILITIES)) {
    // Seed county jail
    const countyProfile = FACILITY_PROFILES[cityFac.county.type];
    const countyId = uuid();
    await execute(
      `INSERT INTO prison_facilities (id, city, name, facility_type, capacity, corruption_level,
       violence_level, contraband_flow, visiting_frequency_days, drug_testing)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name`,
      [countyId, city, cityFac.county.name, cityFac.county.type, 200,
       countyProfile.guard_corruption_cost_mult < 1 ? 0.40 : 0.25,
       countyProfile.violence_base, countyProfile.phone_smuggle_chance,
       countyProfile.visiting_frequency_days, countyProfile.drug_testing],
    );
    facilityCount++;

    // Seed state/federal prison
    const prisonProfile = FACILITY_PROFILES[cityFac.state_or_federal.type];
    const prisonId = uuid();
    await execute(
      `INSERT INTO prison_facilities (id, city, name, facility_type, capacity, corruption_level,
       violence_level, contraband_flow, visiting_frequency_days, drug_testing)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name`,
      [prisonId, city, cityFac.state_or_federal.name, cityFac.state_or_federal.type, 500,
       prisonProfile.guard_corruption_cost_mult < 1 ? 0.40 : 0.20,
       prisonProfile.violence_base, prisonProfile.phone_smuggle_chance,
       prisonProfile.visiting_frequency_days, prisonProfile.drug_testing],
    );
    facilityCount++;

    // Seed federal detention if exists
    let fedDetId: string | null = null;
    if (cityFac.federal_detention) {
      const fedProfile = FACILITY_PROFILES[cityFac.federal_detention.type];
      fedDetId = uuid();
      await execute(
        `INSERT INTO prison_facilities (id, city, name, facility_type, capacity, corruption_level,
         violence_level, contraband_flow, visiting_frequency_days, drug_testing)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name`,
        [fedDetId, city, cityFac.federal_detention.name, cityFac.federal_detention.type, 150,
         fedProfile.guard_corruption_cost_mult < 1 ? 0.15 : 0.10,
         fedProfile.violence_base, fedProfile.phone_smuggle_chance,
         fedProfile.visiting_frequency_days, fedProfile.drug_testing],
      );
      facilityCount++;
    }

    // Seed agents for county facility
    const templates = CITY_AGENT_POOLS[city] || [];
    for (const tpl of templates) {
      const facilityId = tpl.role === 'guard' ? countyId : countyId; // all agents start at county
      await execute(
        `INSERT INTO prison_agents (id, facility_id, name, role, personality, backstory,
         connection_city, connection_drug, connection_tier, crew_potential, crew_role,
         skill_teaches, is_corrupt, bribe_cost, shakedown_rate, release_day, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
        [uuid(), countyId, tpl.name, tpl.role, tpl.personality, tpl.backstory,
         tpl.connection_city || null, tpl.connection_drug || null, tpl.connection_tier || 0,
         tpl.crew_potential || false, tpl.crew_role || null,
         tpl.skill_teaches || null, tpl.is_corrupt || false, tpl.bribe_cost || 0,
         tpl.shakedown_rate || 0, tpl.release_day || null],
      );
      agentCount++;

      // Also place key agents in state/federal facility
      if (['shot_caller', 'connected_inmate', 'guard', 'enforcer', 'smuggler', 'cook', 'jailhouse_lawyer'].includes(tpl.role)) {
        await execute(
          `INSERT INTO prison_agents (id, facility_id, name, role, personality, backstory,
           connection_city, connection_drug, connection_tier, crew_potential, crew_role,
           skill_teaches, is_corrupt, bribe_cost, shakedown_rate, release_day, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
          [uuid(), prisonId, tpl.name + ' (State)', tpl.role, tpl.personality, tpl.backstory,
           tpl.connection_city || null, tpl.connection_drug || null, tpl.connection_tier || 0,
           tpl.crew_potential || false, tpl.crew_role || null,
           tpl.skill_teaches || null, tpl.is_corrupt || false, tpl.bribe_cost || 0,
           tpl.shakedown_rate || 0, tpl.release_day || null],
        );
        agentCount++;
      }
    }
  }

  return { facilities: facilityCount, agents: agentCount };
}

// ── CLI ─────────────────────────────────────────────────────

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  (async () => {
    try {
      console.log('Seeding prison sim...');
      const result = await seedPrisonSim();
      console.log(`Seeded ${result.facilities} facilities, ${result.agents} agents`);
      process.exit(0);
    } catch (err: any) {
      console.error('Seed failed:', err.message);
      process.exit(1);
    }
  })();
}

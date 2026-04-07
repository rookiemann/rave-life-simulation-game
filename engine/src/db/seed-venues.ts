#!/usr/bin/env tsx
/**
 * Venue Expansion Seed Script -- populates organizations, pill stamps,
 * world venues, venue-linked spots, and ~560 venue/org agents.
 *
 * Run: npx tsx src/db/seed-venues.ts
 *
 * Prerequisites:
 *   - Main seed already applied (npx tsx src/db/seed.ts)
 *   - sql/010-venue-expansion.sql migration applied
 *
 * Phases:
 *   1. Seed organizations (26 rows)
 *   2. Seed pill stamps (10 rows)
 *   3. Seed world venues (126 rows) + linked spots
 *   4. Spawn venue agents (~560 rows)
 *   5. Verify & print summary
 */

import { randomUUID, createHash } from 'crypto';
import { getDb, closeDb, execute, query } from './sqlite.js';
import {
  ALL_NAMED_VENUES, ORGANIZATIONS, PILL_STAMPS,
  VENUE_HIERARCHY_TEMPLATES,
  type NamedVenueDef, type OrgDef, type PillStampDef,
} from '../config/venues.js';
import { SPOT_TYPE_DEFAULTS } from './spot-templates.js';
import type { VenueAgentState, OrgAgentState, FrontBusinessAgentState, TrapHouseAgentState } from './agent-state.js';
import { FRONT_BUSINESS_HEAT_REDUCTION } from '../config/venues.js';

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function uuid(): string { return randomUUID(); }

function deterministicId(seed: string): string {
  const hash = createHash('sha256').update(seed).digest('hex');
  return [
    hash.slice(0, 8), hash.slice(8, 12),
    '4' + hash.slice(13, 16),
    ((parseInt(hash[16], 16) & 0x3) | 0x8).toString(16) + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-');
}

function log(phase: string, msg: string): void {
  console.log(`  [${phase}] ${msg}`);
}

// ════════════════════════════════════════════════════════════
// NAME POOLS -- culturally appropriate names per city/role
// ════════════════════════════════════════════════════════════

const FIRST_NAMES: Record<string, string[]> = {
  new_york: ['Tony', 'Vinnie', 'Marco', 'Sal', 'Jamal', 'Deshawn', 'Rico', 'Carlos', 'Miguel', 'Dante', 'Tyrese', 'Frankie', 'Nicky', 'Paulie', 'Ray', 'Jerome', 'Hector', 'Angel', 'Manny', 'Big Mike', 'Slim', 'Papi', 'Junior', 'Tito', 'Ricky', 'Eddie', 'Victor', 'Luis', 'Omar', 'Rashid'],
  miami: ['Ricky', 'Orlando', 'Hector', 'Julio', 'Darnell', 'Rico', 'Alejandro', 'Trey', 'Manny', 'Pedro', 'LaShawn', 'Rafael', 'Diego', 'Wayne', 'Carlos', 'Felipe', 'Marcus', 'Andre', 'Santiago', 'Ernesto', 'Guillermo', 'Luis', 'Raul', 'Tyrone', 'Freddy'],
  los_angeles: ['Chino', 'Flaco', 'Sleepy', 'Joker', 'Lil G', 'Mondo', 'Ruben', 'Angel', 'Cisco', 'Shadow', 'Smokey', 'Rico', 'Tomas', 'Danny', 'Xavier', 'Puppet', 'Speedy', 'Lazy', 'Carlos', 'Miguel', 'Arturo', 'Esteban', 'Tyrell', 'Demetrius', 'Bones'],
  chicago: ['Darius', 'Lamont', 'Terrence', 'Big Folks', 'Lil D', 'Reggie', 'Earl', 'Antoine', 'Cedric', 'Malik', 'Rasheed', 'DeAndre', 'Kareem', 'Jamar', 'Elijah', 'Montrell', 'Damien', 'Marquis', 'Tyrell', 'Kevon', 'Devin', 'Chico', 'Roberto', 'Javier', 'Paco'],
  detroit: ['DeShawn', 'Tavon', 'Meech', 'Big Meech', 'Lil Meech', 'Demetrius', 'Kwame', 'Rashad', 'Terrell', 'Antoine', 'Darnell', 'Cedric', 'Lamar', 'Rodney', 'Kareem', 'Jamal', 'Marcus', 'DeAndre', 'Malik', 'Dante', 'Kendrick', 'Rayshawn', 'Curtis', 'Jerome', 'Tyree'],
  houston: ['Darius', 'Trae', 'Slim Thug', 'Big Pokey', 'Lil Flip', 'Marcus', 'DeAndre', 'Terrence', 'Jamal', 'Carlos', 'Hector', 'Rashad', 'Cedric', 'Antoine', 'Tyrell', 'Damien', 'Lamont', 'Reggie', 'Montrell', 'Elijah', 'Xavier', 'Pedro', 'Roberto', 'Fernando', 'Rico'],
  amsterdam: ['Pieter', 'Jan', 'Hendrik', 'Willem', 'Bart', 'Avi', 'Shlomo', 'Yosef', 'Dieter', 'Max', 'Roel', 'Joris', 'Kees', 'Dirk', 'Stefan', 'Marcel', 'Bram', 'Wouter', 'Cas', 'Ruud', 'Ahmed', 'Yousef', 'Tariq', 'Hassan', 'Niels'],
  medellin: ['Juan', 'Carlos', 'Diego', 'Andres', 'Santiago', 'Alejandro', 'Fernando', 'Pedro', 'Luis', 'Miguel', 'Rafael', 'Ernesto', 'Guillermo', 'Javier', 'Hector', 'Pablo', 'Camilo', 'Sergio', 'Ricardo', 'Oscar', 'Esteban', 'Raul', 'Victor', 'Mario', 'Daniel'],
  tijuana: ['Ramon', 'Eduardo', 'Francisco', 'Arturo', 'Benjamin', 'Ismael', 'Gustavo', 'Efren', 'Cruz', 'Gilberto', 'Jorge', 'Alfredo', 'Roberto', 'Manuel', 'Enrique', 'Salvador', 'Hugo', 'Felix', 'Gerardo', 'Armando', 'Cesar', 'Ignacio', 'Rodrigo', 'Alejandro', 'Marcos'],
};

const LAST_NAMES: Record<string, string[]> = {
  new_york: ['Russo', 'DeLuca', 'Moretti', 'Johnson', 'Williams', 'Santiago', 'Torres', 'Brown', 'Davis', 'Rivera', 'Cruz', 'Gambino', 'Gotti', 'Jackson', 'Thompson'],
  miami: ['Rodriguez', 'Hernandez', 'Gonzalez', 'Martinez', 'Williams', 'Johnson', 'Perez', 'Lopez', 'Garcia', 'Diaz', 'Fernandez', 'Brown', 'Davis', 'Smith', 'Campbell'],
  los_angeles: ['Garcia', 'Martinez', 'Lopez', 'Hernandez', 'Rodriguez', 'Williams', 'Johnson', 'Brown', 'Davis', 'Torres', 'Ramirez', 'Morales', 'Sanchez', 'Reyes', 'Cruz'],
  chicago: ['Williams', 'Johnson', 'Brown', 'Davis', 'Jackson', 'Harris', 'Robinson', 'Martinez', 'Garcia', 'Thompson', 'White', 'Lewis', 'Moore', 'Taylor', 'Wilson'],
  detroit: ['Williams', 'Johnson', 'Brown', 'Davis', 'Jackson', 'Harris', 'Robinson', 'Thompson', 'White', 'Lewis', 'Moore', 'Taylor', 'Wilson', 'Anderson', 'Thomas'],
  houston: ['Williams', 'Johnson', 'Brown', 'Davis', 'Jackson', 'Harris', 'Garcia', 'Martinez', 'Rodriguez', 'Hernandez', 'Thompson', 'Lewis', 'Moore', 'Taylor', 'Wilson'],
  amsterdam: ['van der Berg', 'de Vries', 'Jansen', 'de Jong', 'Bakker', 'Cohen', 'Levy', 'Katz', 'Muller', 'Schmidt', 'Visser', 'Smit', 'Bos', 'Dekker', 'Klein'],
  medellin: ['Escobar', 'Gaviria', 'Ochoa', 'Castano', 'Henao', 'Velasquez', 'Zapata', 'Monsalve', 'Herrera', 'Restrepo', 'Giraldo', 'Valencia', 'Rios', 'Mesa', 'Uribe'],
  tijuana: ['Arellano', 'Felix', 'Hodoyan', 'Labra', 'Palma', 'Sanchez', 'Valdez', 'Coronel', 'Guzman', 'Cardenas', 'Salazar', 'Murillo', 'Fuentes', 'Quintero', 'Beltran'],
};

// Role-specific name suffixes/nicknames to avoid duplicates
const ROLE_PREFIXES: Record<string, string> = {
  venue_owner: '', venue_manager: '', promoter: '', bartender: '',
  house_mom: '', dj: 'DJ ', bouncer: '', dancer: '',
  security: '', budtender: '', barber: '', mechanic: '',
  clerk: '', regular: '', runner: '', owner: '',
};

// Female-appropriate names for certain roles
const FEMALE_NAMES: string[] = [
  'Crystal', 'Diamond', 'Destiny', 'Jasmine', 'Tiffany', 'Amber', 'Jade',
  'Nikki', 'Candy', 'Chanel', 'Mercedes', 'Tatiana', 'Valentina', 'Bianca',
  'Sofia', 'Isabella', 'Luna', 'Rosa', 'Maria', 'Carmen', 'Lucia',
  'Natasha', 'Svetlana', 'Katya', 'Anya', 'Monique', 'LaShonda', 'Keisha',
];

const FEMALE_ROLES = new Set(['dancer', 'house_mom']);

function generateAgentName(city: string, role: string, index: number): string {
  if (FEMALE_ROLES.has(role)) {
    const name = FEMALE_NAMES[index % FEMALE_NAMES.length];
    return name;
  }
  const firsts = FIRST_NAMES[city] ?? FIRST_NAMES.new_york;
  const lasts = LAST_NAMES[city] ?? LAST_NAMES.new_york;
  const prefix = ROLE_PREFIXES[role] ?? '';
  const first = firsts[(index * 7 + 3) % firsts.length]; // spread out picks
  const last = lasts[(index * 13 + 5) % lasts.length];
  return `${prefix}${first} ${last}`;
}

// ════════════════════════════════════════════════════════════
// PHASE 1: SEED ORGANIZATIONS
// ════════════════════════════════════════════════════════════

const orgIdMap = new Map<string, string>(); // short_name -> id

async function seedOrganizations(): Promise<void> {
  log('orgs', `Seeding ${ORGANIZATIONS.length} organizations...`);

  for (const org of ORGANIZATIONS) {
    const id = deterministicId(`org:${org.short_name}`);
    orgIdMap.set(org.short_name, id);

    await execute(
      `INSERT INTO organizations (id, name, short_name, city, org_type, drug_focus, hierarchy_style, territory, rival_orgs, tribute_rate, heat_tolerance, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
       ON CONFLICT(id) DO UPDATE SET name=name`,
      [
        id, org.name, org.short_name, org.city, org.org_type,
        JSON.stringify(org.drug_focus), org.hierarchy_style,
        JSON.stringify(org.territory), JSON.stringify(org.rival_orgs),
        org.tribute_rate, org.heat_tolerance,
      ]
    );
  }

  log('orgs', `Seeded ${orgIdMap.size} organizations.`);
}

// ════════════════════════════════════════════════════════════
// PHASE 2: SEED PILL STAMPS
// ════════════════════════════════════════════════════════════

const stampIdMap = new Map<string, string>(); // stamp_name -> id

async function seedPillStamps(): Promise<void> {
  log('stamps', `Seeding ${PILL_STAMPS.length} pill stamps...`);

  for (const stamp of PILL_STAMPS) {
    const labOrgId = orgIdMap.get(stamp.lab_org_ref) ?? null;
    const id = deterministicId(`stamp:${stamp.stamp_name}`);
    stampIdMap.set(stamp.stamp_name, id);

    await execute(
      `INSERT INTO pill_stamps (id, stamp_name, label, quality_tier, price_modifier, rep_bonus, rarity, lab_org_id, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active')
       ON CONFLICT(id) DO UPDATE SET stamp_name=stamp_name`,
      [
        id, stamp.stamp_name, stamp.label, stamp.quality_tier,
        stamp.price_modifier, stamp.rep_bonus, stamp.rarity, labOrgId,
      ]
    );
  }

  log('stamps', `Seeded ${stampIdMap.size} pill stamps.`);
}

// ════════════════════════════════════════════════════════════
// PHASE 3: SEED WORLD VENUES + LINKED SPOTS
// ════════════════════════════════════════════════════════════

interface VenueRecord {
  venueId: string;
  spotId: string;
  venueDef: NamedVenueDef;
}

const venueRecords: VenueRecord[] = [];

async function seedVenuesAndSpots(): Promise<void> {
  let venueCount = 0;
  let spotCount = 0;

  for (const [city, venues] of Object.entries(ALL_NAMED_VENUES)) {
    log('venues', `Seeding ${venues.length} venues in ${city}...`);

    for (let i = 0; i < venues.length; i++) {
      const v = venues[i];
      const venueId = deterministicId(`venue:${v.city}:${v.name}`);
      const spotId = deterministicId(`vspot:${v.city}:${v.name}`);
      const orgId = v.org_id_ref ? (orgIdMap.get(v.org_id_ref) ?? null) : null;

      // Insert venue
      await execute(
        `INSERT INTO venues (id, player_id, venue_type, city, name, status, manager_id, harassment_level,
          is_world_venue, venue_subtype, org_id, open_hour, close_hour,
          heat_multiplier, price_multiplier, demand_multiplier, rep_gate, mob_tribute_rate, preferred_drugs)
         VALUES (?, NULL, ?, ?, ?, 'open', NULL, 0,
          1, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=name`,
        [
          venueId, v.venue_type, v.city, v.name,
          v.venue_type, orgId, v.open_hour, v.close_hour,
          v.heat_multiplier, v.price_multiplier, v.demand_multiplier,
          v.rep_gate, v.mob_tribute_rate, JSON.stringify(v.preferred_drugs),
        ]
      );
      venueCount++;

      // Insert linked spot
      const spotDefaults = SPOT_TYPE_DEFAULTS[v.spot_type];
      const spotVisibility = v.rep_gate >= 20 ? 'hidden' : v.rep_gate >= 5 ? 'known' : 'public';

      await execute(
        `INSERT INTO spots (id, city, name, spot_type, owner_type, owner_id, venue_id,
          visibility, discovery_rep_min, demand_multiplier, price_multiplier, heat_multiplier,
          max_sell_per_visit, preferred_drugs, cop_presence, rival_presence, security_level, status)
         VALUES (?, ?, ?, ?, 'world', NULL, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, 'active')
         ON CONFLICT(id) DO UPDATE SET name=name`,
        [
          spotId, v.city, v.name, v.spot_type, venueId,
          spotVisibility, v.rep_gate,
          v.demand_multiplier, v.price_multiplier, v.heat_multiplier,
          spotDefaults?.max_sell_per_visit ?? 20,
          JSON.stringify(v.preferred_drugs),
          spotDefaults?.cop_presence ?? 3,
          5, // rival_presence default
          v.venue_type === 'mega_club' || v.venue_type === 'strip_joint' ? 4 :
            v.venue_type === 'social_club' ? 5 : v.venue_type === 'trap_house' ? 2 : 3,
        ]
      );
      spotCount++;

      venueRecords.push({ venueId, spotId, venueDef: v });
    }
  }

  log('venues', `Seeded ${venueCount} venues, ${spotCount} spots.`);
}

// ════════════════════════════════════════════════════════════
// PHASE 4: SPAWN VENUE AGENTS
// ════════════════════════════════════════════════════════════

interface AgentRow {
  id: string;
  agent_type: string;
  name: string;
  city: string;
  faction: string | null;
  personality_summary: string | null;
  character_summary: string | null;
  backstory: string | null;
  motivation: string | null;
  status: string;
  heat: number;
  cash: number;
  loyalty_to_player: number;
  agent_state: string | null;
  org_id: string | null;
  venue_id: string | null;
}

function buildVenueAgentState(
  role: string,
  venueId: string,
  venueName: string,
  template: { connection_tier: number; shift: string; dealing_tolerance: number; bribable: boolean; intel_quality: number },
  orgId?: string,
  venueDef?: NamedVenueDef,
): string {
  const spotType = venueDef?.spot_type ?? 'club';

  // Front business agents get FrontBusinessAgentState
  const frontTypes = new Set(['barbershop', 'auto_shop', 'bodega', 'car_wash', 'pawn_shop', 'pool_hall', 'recording_studio', 'diner', 'check_casher', 'pharmacy', 'coffee_shop']);
  if (frontTypes.has(spotType) && role !== 'venue_owner') {
    const frontRole = role === 'bartender' ? 'barber' :
                      role === 'bouncer' ? 'mechanic' :
                      role === 'runner' ? 'runner' :
                      role === 'budtender' ? 'clerk' :
                      role === 'security' ? 'clerk' : 'clerk';
    const state: FrontBusinessAgentState = {
      role: frontRole as any,
      venue_id: venueId,
      venue_name: venueName,
      legit_cover: spotType,
      connection_tier_value: template.connection_tier,
      dealing_tolerance: template.dealing_tolerance,
      heat_reduction: FRONT_BUSINESS_HEAT_REDUCTION[spotType] ?? 0.5,
    };
    return JSON.stringify(state);
  }

  // Trap house agents
  if (spotType === 'trap_house') {
    const trapRole = role === 'venue_owner' ? 'trap_boss' :
                     role === 'bouncer' ? 'lookout' :
                     role === 'runner' ? 'runner' : 'pitcher';
    const state: TrapHouseAgentState = {
      role: trapRole as any,
      trap_venue_id: venueId,
      shift: template.shift as any,
      drug_focus: venueDef?.preferred_drugs ?? ['cocaine'],
    };
    return JSON.stringify(state);
  }

  // Standard venue agent
  const state: VenueAgentState = {
    role: role as any,
    venue_id: venueId,
    venue_name: venueName,
    org_id: orgId,
    connection_tier_value: template.connection_tier,
    shift: template.shift as any,
    dealing_tolerance: template.dealing_tolerance,
    bribable: template.bribable,
    intel_quality: template.intel_quality,
  };
  return JSON.stringify(state);
}

function buildAgentBackstory(role: string, venueName: string, city: string, venueDef?: NamedVenueDef): string {
  const roleDescriptions: Record<string, string> = {
    venue_owner: `Owns and operates ${venueName}. Connected, powerful, and protective of their territory.`,
    venue_manager: `Manages day-to-day operations at ${venueName}. Knows everyone who comes through.`,
    promoter: `Promoter at ${venueName}. Controls the guest list and knows who's buying what.`,
    bartender: `Bartender at ${venueName}. Sees everything, hears everything.`,
    house_mom: `House mom at ${venueName}. Manages the dancers and knows all the regulars.`,
    dj: `DJ at ${venueName}. Connected to the party drug scene. Knows the crowd.`,
    bouncer: `Door security at ${venueName}. Controls who gets in. Can be persuaded.`,
    dancer: `Dancer at ${venueName}. Well-connected, knows the big spenders.`,
    security: `Security at ${venueName}. Watches the floor. Low tolerance for trouble.`,
    budtender: `Budtender at ${venueName}. Handles the legal products and knows the back-room connections.`,
    barber: `Works at ${venueName}. Community figure, knows everyone in the neighborhood.`,
    mechanic: `Mechanic at ${venueName}. Handles the legitimate work and the stash spots.`,
    clerk: `Works the counter at ${venueName}. Discreet, sees the regulars.`,
    runner: `Runner at ${venueName}. Handles deliveries and pickups.`,
    regular: `Regular at ${venueName}. Connected to the neighborhood, knows the scene.`,
    owner: `Owner of ${venueName}. Runs both sides of the business.`,
  };
  return roleDescriptions[role] ?? `Works at ${venueName} in ${city}.`;
}

// Global agent index per city to spread names
const cityAgentIndex: Record<string, number> = {};

async function spawnVenueAgents(): Promise<void> {
  const allAgents: AgentRow[] = [];

  for (const rec of venueRecords) {
    const { venueId, venueDef: v } = rec;
    const template = VENUE_HIERARCHY_TEMPLATES[v.hierarchy_template];
    if (!template) {
      log('agents', `WARNING: No template '${v.hierarchy_template}' for ${v.name}`);
      continue;
    }

    const orgId = v.org_id_ref ? (orgIdMap.get(v.org_id_ref) ?? null) : null;

    for (const slot of template) {
      for (let c = 0; c < slot.count; c++) {
        const idx = (cityAgentIndex[v.city] ?? 0);
        cityAgentIndex[v.city] = idx + 1;

        const agentName = generateAgentName(v.city, slot.role, idx);
        const agentId = deterministicId(`vagent:${v.city}:${v.name}:${slot.role}:${c}`);

        const agentState = buildVenueAgentState(
          slot.role, venueId, v.name, slot, orgId ?? undefined, v,
        );

        const backstory = buildAgentBackstory(slot.role, v.name, v.city, v);
        const cash = slot.connection_tier >= 4 ? 5000 + Math.floor(Math.random() * 10000) :
                     slot.connection_tier >= 2 ? 1000 + Math.floor(Math.random() * 3000) :
                     200 + Math.floor(Math.random() * 800);

        allAgents.push({
          id: agentId,
          agent_type: 'crime_boss',
          name: agentName,
          city: v.city,
          faction: v.org_id_ref ?? null,
          personality_summary: `${slot.role} at ${v.name}, ${v.neighborhood}`,
          character_summary: backstory,
          backstory,
          motivation: slot.connection_tier >= 4 ? 'power and control' :
                      slot.connection_tier >= 2 ? 'money and respect' : 'survival and reputation',
          status: 'active',
          heat: 0,
          cash,
          loyalty_to_player: 0,
          agent_state: agentState,
          org_id: orgId,
          venue_id: venueId,
        });
      }
    }
  }

  log('agents', `Batch inserting ${allAgents.length} venue agents...`);

  // Batch insert with org_id and venue_id
  const cols = [
    'id', 'agent_type', 'name', 'city', 'faction',
    'personality_summary', 'character_summary', 'backstory', 'motivation',
    'status', 'heat', 'cash', 'loyalty_to_player', 'agent_state',
    'org_id', 'venue_id',
  ];

  const BATCH = 50;
  for (let i = 0; i < allAgents.length; i += BATCH) {
    const batch = allAgents.slice(i, i + BATCH);
    const placeholders = batch.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ');
    const sql = `INSERT INTO agents (${cols.join(', ')}) VALUES ${placeholders}
                 ON CONFLICT(id) DO UPDATE SET name=excluded.name`;
    const vals = batch.flatMap(r => cols.map(c => (r as any)[c]));
    await execute(sql, vals);
  }

  log('agents', `Inserted ${allAgents.length} venue agents.`);
}

// ════════════════════════════════════════════════════════════
// PHASE 5: VERIFY
// ════════════════════════════════════════════════════════════

async function verify(): Promise<void> {
  const orgs = await query<any>('SELECT COUNT(*) as cnt FROM organizations');
  const stamps = await query<any>('SELECT COUNT(*) as cnt FROM pill_stamps');
  const worldVenues = await query<any>('SELECT COUNT(*) as cnt FROM venues WHERE is_world_venue = 1');
  const venueSpots = await query<any>('SELECT COUNT(*) as cnt FROM spots WHERE venue_id IS NOT NULL');
  const venueAgents = await query<any>('SELECT COUNT(*) as cnt FROM agents WHERE venue_id IS NOT NULL');
  const totalAgents = await query<any>('SELECT COUNT(*) as cnt FROM agents');

  console.log('\n  ═══════════════════════════════════════');
  console.log('  VENUE EXPANSION SEED SUMMARY');
  console.log('  ═══════════════════════════════════════');
  console.log(`  Organizations:   ${orgs[0].cnt}`);
  console.log(`  Pill stamps:     ${stamps[0].cnt}`);
  console.log(`  World venues:    ${worldVenues[0].cnt}`);
  console.log(`  Venue spots:     ${venueSpots[0].cnt}`);
  console.log(`  Venue agents:    ${venueAgents[0].cnt}`);
  console.log(`  Total agents:    ${totalAgents[0].cnt}`);
  console.log('  ═══════════════════════════════════════\n');

  // Per-city breakdown
  const perCity = await query<any>(
    `SELECT city, COUNT(*) as cnt FROM agents WHERE venue_id IS NOT NULL GROUP BY city ORDER BY cnt DESC`
  );
  console.log('  Per-city venue agents:');
  for (const row of perCity) {
    console.log(`    ${row.city}: ${row.cnt}`);
  }
  console.log();
}

// ════════════════════════════════════════════════════════════
// MAIN
// ════════════════════════════════════════════════════════════

async function main(): Promise<void> {
  console.log('\n  Venue Expansion Seed\n');

  try {
    // Phase 1: Organizations
    await seedOrganizations();

    // Phase 2: Pill Stamps
    await seedPillStamps();

    // Phase 3: World Venues + Spots
    await seedVenuesAndSpots();

    // Phase 4: Venue Agents
    await spawnVenueAgents();

    // ════════════════════════════════════════════════════════════
    // PHASE 5: SPAWN VENUE GIRLFRIENDS
    // ════════════════════════════════════════════════════════════

    log('girlfriends', 'Seeding venue-based girlfriends...');
    try {
      const { seedAllGirlfriends } = await import('../brain/girlfriend-spawner.js');
      const result = await seedAllGirlfriends();
      log('girlfriends', `Seeded ${result.total} girlfriends.`);
      log('girlfriends', `  By tier: T1=${result.byTier[1]}, T2=${result.byTier[2]}, T3=${result.byTier[3]}, T4=${result.byTier[4]}`);
      for (const [city, count] of Object.entries(result.byCity)) {
        log('girlfriends', `  ${city}: ${count}`);
      }
    } catch (err: any) {
      log('girlfriends', `ERROR seeding girlfriends: ${err.message}`);
    }

    // Phase 6: Verify
    await verify();

    console.log('  Venue expansion seed complete.\n');
  } catch (err: any) {
    console.error('\n  Seed failed:', err.message);
    console.error(err.stack);
    process.exit(1);
  } finally {
    await closeDb();
  }
}

main();

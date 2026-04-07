#!/usr/bin/env tsx
/**
 * World Seeding Script — populates the rave_life SQLite database.
 *
 * Run: npx tsx src/db/seed.ts
 *
 * Phases:
 *   1. Apply schema (CREATE tables)
 *   2. Seed agents (1,176 rows)
 *   3. Seed spots (~204 rows)
 *   4. Seed venues (~45 NPC-owned)
 *   5. Wire supply chain (~300 links)
 *   6. Assign territory (~180 rows)
 *   7. Initialize market state (54 rows)
 *   8. Verify & print summary
 */

import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
import { createHash, randomUUID } from 'crypto';
import type { CharacterDefinition } from '../engine-shim/index.js';
import { getDb, closeDb, query, execute } from './sqlite.js';
import { buildInitialCharacters } from '../plugin/characters.js';
import { generateCitySpots, type SpotRow } from './spot-templates.js';
import {
  CITIES, CITY_CONFIG, DRUG_TYPES, DEMAND_POOLS,
  type City, type Drug,
} from '../config/game.js';
import { pickAttitude, getDepartmentFromRank } from '../config/law.js';
import type { CopAttitude } from '../db/agent-state.js';
import { spawnGirlfriendPool } from '../brain/girlfriend-spawner.js';
import { spawnAgentPool } from '../brain/agent-pool-spawner.js';
import { spawnProductionSuppliers } from '../brain/production-supplier-spawner.js';

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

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

function log(phase: string, msg: string): void {
  console.log(`  [${phase}] ${msg}`);
}

// ════════════════════════════════════════════════════════════
// PHASE 1: APPLY SCHEMA
// ════════════════════════════════════════════════════════════

async function applySchema(): Promise<void> {
  log('schema', 'Reading sql/schema.sql...');
  const schemaPath = resolve(__dirname, '../../sql/schema.sql');
  const schemaSql = readFileSync(schemaPath, 'utf-8');

  // SQLite can exec the entire file at once — no need to split on semicolons
  // (splitting breaks on semicolons inside CHECK constraints and multi-line statements)
  const db = getDb();
  try {
    db.exec(schemaSql);
  } catch (e: any) {
    if (e.message?.includes('already exists')) {
      log('schema', 'Tables already exist — skipping schema creation');
      return;
    }
    throw e;
  }
  const tables = db.prepare("SELECT COUNT(*) as cnt FROM sqlite_master WHERE type='table'").get() as any;
  log('schema', `Created ${tables.cnt} tables`);
}

// ════════════════════════════════════════════════════════════
// PHASE 2: SEED AGENTS
// ════════════════════════════════════════════════════════════

interface AgentRow {
  id: string;
  agent_type: string;
  name: string;
  city: string | null;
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
}

function getStartingCash(char: CharacterDefinition): number {
  const meta = char.metadata ?? {};
  const role = meta.role as string | undefined;
  const dealerRank = meta.dealer_rank as string | undefined;
  const sourceLevel = meta.source_level as number | undefined;
  const lawyerTier = meta.lawyer_tier as number | undefined;
  const startingCash = meta.starting_cash as number | undefined;

  // If explicit cash from source_agents seeding config, use that
  if (startingCash) return startingCash;

  // Supplier hierarchy
  if (char.archetype === 'supplier') {
    if (role === 'corrupt_guard') return 15000;
    if (sourceLevel === 3 || role === 'importer') return 250000 + Math.floor(Math.random() * 500000);
    if (sourceLevel === 2 || role === 'distributor') return 75000 + Math.floor(Math.random() * 25000);
    if (sourceLevel === 1 || role === 'wholesaler') return 25000 + Math.floor(Math.random() * 25000);
    if (role === 'middleman') return 5000 + Math.floor(Math.random() * 10000);
    return 25000;
  }

  // Cops
  if (char.archetype === 'cop') return 0;

  // Crime bosses (includes mob, kingpin, dealers, prison boss)
  if (char.archetype === 'crime_boss') {
    if (role === 'mob_boss') return 500000;
    if (role === 'mob_lieutenant') return 150000;
    if (role === 'venue_manager') return 35000;
    if (role === 'prison_boss') return 25000;
    if (dealerRank === 'kingpin') return 750000;
    if (dealerRank === 'established') return 175000;
    if (dealerRank === 'mid_level') return 50000;
    if (dealerRank === 'street') return 15000;
    // Prison population (crime_boss archetype in prison)
    if (meta.location === 'prison') return 2000;
    return 10000;
  }

  // Snitches (including prison informants)
  if (char.archetype === 'snitch') return 10000;

  // Lawyers
  if (char.archetype === 'lawyer') return 100000;

  // Girlfriends
  if (char.archetype === 'girlfriend') return 3000;

  // Hitmen
  if (char.archetype === 'hitman') return 75000;

  // Companions (includes promoters, bartenders)
  if (char.archetype === 'companion') {
    if (role === 'promoter') return 10000;
    if (role === 'bartender') return 10000;
    return 5000;
  }

  // Family
  if (char.archetype === 'family') return 0;

  return 0;
}

function getStartingHeat(char: CharacterDefinition): number {
  const meta = char.metadata ?? {};
  const dealerRank = meta.dealer_rank as string | undefined;

  if (dealerRank === 'kingpin') return 10;
  if (dealerRank === 'established') return 8;
  if (dealerRank === 'mid_level') return 5;
  if (dealerRank === 'street') return 2;
  return 0;
}

function getAgentStatus(char: CharacterDefinition): string {
  const meta = char.metadata ?? {};
  if (meta.location === 'prison') return 'arrested';
  return 'active';
}

function buildAgentState(char: CharacterDefinition): object | null {
  const meta = char.metadata ?? {};
  const role = meta.role as string | undefined;
  const sourceLevel = meta.source_level as number | undefined;
  const dealerRank = meta.dealer_rank as string | undefined;
  const lawyerTier = meta.lawyer_tier as number | undefined;
  const drugFocus = meta.drug_focus as string | undefined;
  const gfArchetype = meta.girlfriend_archetype as string | undefined;
  const compArchetype = meta.companion_archetype as string | undefined;
  const rank = meta.rank as string | undefined;

  // Cops
  if (char.archetype === 'cop') {
    const copRank = rank ?? 'beat_cop';
    const department = getDepartmentFromRank(copRank);
    const city = (meta.city as string) ?? null;

    // IA investigators are always by-the-book; global/federal cops get neutral attitude
    let attitude: CopAttitude;
    if (copRank === 'ia_investigator') {
      attitude = 'by_the_book';
    } else if (city && city !== 'global') {
      attitude = pickAttitude(city as City);
    } else {
      attitude = 'by_the_book'; // federal/global default
    }

    const corruptionLevel = attitude === 'corrupt'
      ? 20 + Math.floor(Math.random() * 31) // 20-50 for corrupt cops
      : 0;

    const isUndercover = copRank === 'undercover' || copRank === 'dea_undercover' || copRank === 'interpol_undercover';
    const crossCity = !!(meta.cross_city);

    return {
      rank: copRank,
      attitude,
      department,
      case_strength: 0,
      warrant_active: false,
      ia_heat: 0,
      corruption_level: corruptionLevel,
      handler_id: null,
      cover_identity: isUndercover ? (char.name.match(/"([^"]+)"/))?.[1] ?? 'unknown cover' : null,
      cover_intact: isUndercover ? true : undefined,
      cross_city: crossCity,
    };
  }

  // Suppliers
  if (char.archetype === 'supplier') {
    if (role === 'corrupt_guard') {
      return { location: 'prison', role: 'corrupt_guard', bribe_rate: 0.20 };
    }
    return {
      role: role ?? 'middleman',
      source_level: sourceLevel ?? 1,
      drug_focus: drugFocus ?? 'ecstasy',
      inventory: {},
      heat_tolerance: sourceLevel === 3 ? 25 : sourceLevel === 2 ? 40 : 60,
    };
  }

  // Crime bosses (mob, dealers, prison)
  if (char.archetype === 'crime_boss') {
    if (role === 'mob_boss') {
      return { role: 'mob_boss', venues_controlled: [], tribute_rate: 0.15 };
    }
    if (role === 'mob_lieutenant') {
      return { role: 'mob_lieutenant', venues_controlled: [], tribute_rate: 0.10 };
    }
    if (role === 'venue_manager') {
      return { role: 'venue_manager', venue_id: null, bribe_rate: 0.10 };
    }
    if (role === 'prison_boss') {
      return { location: 'prison', role: 'prison_boss', influence: 80 };
    }
    if (meta.location === 'prison') {
      return { location: 'prison', role: role ?? 'general_pop', influence: 0 };
    }
    if (dealerRank) {
      return {
        dealer_rank: dealerRank,
        drug_focus: drugFocus ?? 'ecstasy',
        inventory: {},
        territory_strength: 0,
      };
    }
    return null;
  }

  // Snitches
  if (char.archetype === 'snitch') {
    return { handler_id: null, cover_intact: true };
  }

  // Lawyers
  if (char.archetype === 'lawyer') {
    return { lawyer_tier: lawyerTier ?? 1, fee_rate: 0.10, active_clients: [] };
  }

  // Girlfriends
  if (char.archetype === 'girlfriend') {
    return { girlfriend_archetype: gfArchetype ?? 'scene_girl', worry_level: 0 };
  }

  // Hitmen
  if (char.archetype === 'hitman') {
    return { active_contract: null, success_rate: 0.5 };
  }

  // Companions
  if (char.archetype === 'companion') {
    return {
      companion_archetype: compArchetype ?? role ?? 'rave',
      skill_level: 30,
      available: true,
    };
  }

  // Family
  if (char.archetype === 'family') {
    return { concern_level: 0, awareness: 0 };
  }

  // Production suppliers (spawned separately, but handle if present in character defs)
  if (char.archetype === 'chemical_supplier') {
    return {
      chemistry_skill: 70 + Math.floor(Math.random() * 25),
      precursor_stock: 200, weekly_cap: 200, remaining_this_week: 200,
      currently_busted: false, bust_cooldown_ticks: 0,
    };
  }
  if (char.archetype === 'corrupt_vet') {
    return {
      cooking_skill: 70 + Math.floor(Math.random() * 25),
      vial_stock: 50, weekly_cap: 50, remaining_this_week: 50,
      under_investigation: false, investigation_cooldown: 0,
    };
  }
  if (char.archetype === 'corrupt_doctor') {
    return {
      charm_skill: 70 + Math.floor(Math.random() * 25),
      scripts_written: 0, script_limit: 30,
      fear_level: 10 + Math.floor(Math.random() * 30),
      flagged: false, flagged_cooldown: 0,
    };
  }

  return null;
}

function charToAgentRow(char: CharacterDefinition): AgentRow {
  const city = (char.metadata?.city as string) ?? null;
  const agentState = buildAgentState(char);

  return {
    id: char.id,
    agent_type: mapArchetypeToAgentType(char.archetype),
    name: char.name,
    city: city === 'global' ? null : city,
    faction: null,
    personality_summary: char.identity.personality,
    character_summary: null,
    backstory: char.identity.backstory,
    motivation: char.identity.goals.join('; '),
    status: getAgentStatus(char),
    heat: getStartingHeat(char),
    cash: getStartingCash(char),
    loyalty_to_player: 50,
    agent_state: agentState ? JSON.stringify(agentState) : null,
  };
}

function mapArchetypeToAgentType(archetype: string): string {
  // The 10 valid agent_type enum values
  const valid = new Set([
    'cop', 'snitch', 'crime_boss', 'girlfriend', 'lawyer',
    'supplier', 'family', 'companion', 'crew_member', 'hitman',
    'chemical_supplier', 'corrupt_vet', 'corrupt_doctor',
  ]);
  return valid.has(archetype) ? archetype : 'companion';
}

async function seedAgents(): Promise<number> {
  log('agents', 'Building character definitions...');
  const characters = buildInitialCharacters();
  log('agents', `Built ${characters.length} characters, mapping to agent rows...`);

  const rows = characters.map(charToAgentRow);

  // Batch insert 100 at a time
  const BATCH = 100;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    const cols = [
      'id', 'agent_type', 'name', 'city', 'faction',
      'personality_summary', 'character_summary', 'backstory', 'motivation',
      'status', 'heat', 'cash', 'loyalty_to_player', 'agent_state',
    ];
    const placeholders = batch.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ');
    const sql = `INSERT OR IGNORE INTO agents (${cols.join(', ')}) VALUES ${placeholders}`;
    const vals = batch.flatMap(r => cols.map(c => (r as any)[c]));
    await execute(sql, vals);
  }

  log('agents', `Inserted ${rows.length} agents in ${Math.ceil(rows.length / BATCH)} batches`);
  return rows.length;
}

// ════════════════════════════════════════════════════════════
// PHASE 3: SEED SPOTS
// ════════════════════════════════════════════════════════════

async function seedSpots(): Promise<{ total: number; byCity: Record<string, number> }> {
  log('spots', 'Generating spot rows for all cities...');

  const allSpots: SpotRow[] = [];
  const byCity: Record<string, number> = {};

  for (const city of CITIES) {
    const spots = generateCitySpots(city);
    allSpots.push(...spots);
    byCity[city] = spots.length;
  }

  // Batch insert
  const BATCH = 50;
  const cols = [
    'id', 'city', 'name', 'spot_type', 'owner_type', 'owner_id', 'venue_id',
    'visibility', 'discovery_rep_min', 'demand_multiplier', 'price_multiplier',
    'heat_multiplier', 'max_sell_per_visit', 'preferred_drugs', 'cop_presence',
    'rival_presence', 'security_level', 'status',
  ];

  for (let i = 0; i < allSpots.length; i += BATCH) {
    const batch = allSpots.slice(i, i + BATCH);
    const placeholders = batch.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ');
    const sql = `INSERT INTO spots (${cols.join(', ')}) VALUES ${placeholders}`;
    const vals = batch.flatMap(r => cols.map(c => (r as any)[c]));
    await execute(sql, vals);
  }

  log('spots', `Inserted ${allSpots.length} spots across ${CITIES.length} cities`);
  return { total: allSpots.length, byCity };
}

// ════════════════════════════════════════════════════════════
// PHASE 4: SEED VENUES
// ════════════════════════════════════════════════════════════

async function seedVenues(): Promise<number> {
  log('venues', 'Creating NPC-owned venues...');
  let count = 0;

  for (const city of CITIES) {
    // Find mob boss for this city
    const mobBosses = await query<{ id: string; name: string }>(
      "SELECT id, name FROM agents WHERE city = ? AND json_extract(agent_state, '$.role') = 'mob_boss' LIMIT 1",
      [city]
    );
    const mobBoss = mobBosses[0];
    // Find mob lieutenants
    const mobLts = await query<{ id: string; name: string }>(
      "SELECT id, name FROM agents WHERE city = ? AND json_extract(agent_state, '$.role') = 'mob_lieutenant'",
      [city]
    );
    // Find kingpin
    const kingpins = await query<{ id: string; name: string }>(
      "SELECT id, name FROM agents WHERE city = ? AND json_extract(agent_state, '$.dealer_rank') = 'kingpin' LIMIT 1",
      [city]
    );
    const kingpin = kingpins[0];
    // Find venue managers
    const venueMgrs = await query<{ id: string; name: string }>(
      "SELECT id, name FROM agents WHERE city = ? AND json_extract(agent_state, '$.role') = 'venue_manager'",
      [city]
    );

    // Get club/strip_club/rave spots for this city
    // SQLite doesn't have FIELD() — use CASE expression
    const venueSpots = await query<{ id: string; spot_type: string; name: string }>(
      `SELECT id, spot_type, name FROM spots WHERE city = ? AND spot_type IN ('club', 'strip_club', 'rave')
       ORDER BY CASE spot_type WHEN 'club' THEN 1 WHEN 'strip_club' THEN 2 WHEN 'rave' THEN 3 ELSE 4 END`,
      [city]
    );

    let spotIdx = 0;
    const venueTypes: Record<string, string> = {
      club: 'nightclub',
      strip_club: 'strip_joint',
      rave: 'rave_venue',
    };

    // Mob boss owns up to 2 venues
    if (mobBoss) {
      for (let v = 0; v < 2 && spotIdx < venueSpots.length; v++, spotIdx++) {
        const spot = venueSpots[spotIdx];
        const venueId = uuid();
        const managerId = venueMgrs[v % venueMgrs.length]?.id ?? null;
        const venueType = venueTypes[spot.spot_type] ?? 'nightclub';

        await execute(
          `INSERT INTO venues (id, player_id, owner_agent_id, venue_type, city, name, status, manager_id)
           VALUES (?, NULL, ?, ?, ?, ?, 'open', ?)`,
          [venueId, mobBoss.id, venueType, city, `${spot.name}`, managerId]
        );
        // Link spot to venue
        await execute('UPDATE spots SET venue_id = ? WHERE id = ?', [venueId, spot.id]);
        count++;
      }
    }

    // Each lieutenant owns 1 venue
    for (const lt of mobLts) {
      if (spotIdx >= venueSpots.length) break;
      const spot = venueSpots[spotIdx++];
      const venueId = uuid();
      const managerId = venueMgrs[spotIdx % venueMgrs.length]?.id ?? null;
      const venueType = venueTypes[spot.spot_type] ?? 'nightclub';

      await execute(
        `INSERT INTO venues (id, player_id, owner_agent_id, venue_type, city, name, status, manager_id)
         VALUES (?, NULL, ?, ?, ?, ?, 'open', ?)`,
        [venueId, lt.id, venueType, city, `${spot.name}`, managerId]
      );
      await execute('UPDATE spots SET venue_id = ? WHERE id = ?', [venueId, spot.id]);
      count++;
    }

    // Kingpin owns 1 venue
    if (kingpin && spotIdx < venueSpots.length) {
      const spot = venueSpots[spotIdx++];
      const venueId = uuid();
      const venueType = venueTypes[spot.spot_type] ?? 'nightclub';

      await execute(
        `INSERT INTO venues (id, player_id, owner_agent_id, venue_type, city, name, status, manager_id)
         VALUES (?, NULL, ?, ?, ?, ?, 'open', NULL)`,
        [venueId, kingpin.id, venueType, city, `${spot.name}`]
      );
      await execute('UPDATE spots SET venue_id = ? WHERE id = ?', [venueId, spot.id]);
      count++;
    }
  }

  log('venues', `Created ${count} NPC-owned venues`);
  return count;
}

// ════════════════════════════════════════════════════════════
// PHASE 5: WIRE SUPPLY CHAIN
// ════════════════════════════════════════════════════════════

async function wireSupplyChain(): Promise<number> {
  log('supply', 'Wiring NPC-to-NPC supply chain links...');
  let count = 0;

  // Source cities export to US cities
  const sourceExports: Record<string, { cities: City[]; drugs: Drug[] }> = {
    amsterdam: { cities: ['miami', 'new_york', 'los_angeles', 'chicago', 'houston', 'detroit'], drugs: ['ecstasy'] },
    medellin:  { cities: ['miami', 'new_york', 'los_angeles', 'chicago', 'houston', 'detroit'], drugs: ['cocaine'] },
    tijuana:   { cities: ['los_angeles', 'houston', 'chicago', 'detroit'], drugs: ['marijuana', 'benzos'] },
  };

  // Cross-city links: source L3 importers -> US city importers
  for (const [sourceCity, config] of Object.entries(sourceExports)) {
    const sourceImporters = await query<{ id: string; agent_state: string }>(
      "SELECT id, agent_state FROM agents WHERE city = ? AND agent_type = 'supplier' AND json_extract(agent_state, '$.source_level') = 3",
      [sourceCity]
    );

    for (const targetCity of config.cities) {
      const targetImporters = await query<{ id: string; agent_state: string }>(
        "SELECT id, agent_state FROM agents WHERE city = ? AND agent_type = 'supplier' AND json_extract(agent_state, '$.role') = 'importer'",
        [targetCity]
      );

      for (const target of targetImporters) {
        // Pick a source supplier (round-robin)
        const source = sourceImporters[count % sourceImporters.length];
        if (!source) continue;

        for (const drug of config.drugs) {
          const id = deterministicId(`supply:${source.id}:${target.id}:${drug}`);
          await execute(
            `INSERT INTO supply_chain_links (id, supplier_id, buyer_id, drug_type, city, tier, reliability, status)
             VALUES (?, ?, ?, ?, ?, 3, 85.00, 'active')`,
            [id, source.id, target.id, drug, targetCity]
          );
          count++;
        }
      }
    }
  }

  // Intra-city links per city
  for (const city of CITIES) {
    // L3 (importers) -> L2 (distributors)
    const importers = await query<{ id: string; agent_state: string }>(
      "SELECT id, agent_state FROM agents WHERE city = ? AND agent_type = 'supplier' AND json_extract(agent_state, '$.role') = 'importer'",
      [city]
    );
    const distributors = await query<{ id: string; agent_state: string }>(
      "SELECT id, agent_state FROM agents WHERE city = ? AND agent_type = 'supplier' AND json_extract(agent_state, '$.role') = 'distributor'",
      [city]
    );

    for (const dist of distributors) {
      const supplier = importers[count % Math.max(importers.length, 1)];
      if (!supplier) continue;
      const drugFocus = getDrugFocus(dist.agent_state);
      const id = deterministicId(`supply:${supplier.id}:${dist.id}:${drugFocus}`);
      await execute(
        `INSERT INTO supply_chain_links (id, supplier_id, buyer_id, drug_type, city, tier, reliability, status)
         VALUES (?, ?, ?, ?, ?, 2, 80.00, 'active')`,
        [id, supplier.id, dist.id, drugFocus, city]
      );
      count++;
    }

    // L2 (distributors) -> L1 (wholesalers)
    const wholesalers = await query<{ id: string; agent_state: string }>(
      "SELECT id, agent_state FROM agents WHERE city = ? AND agent_type = 'supplier' AND json_extract(agent_state, '$.role') = 'wholesaler'",
      [city]
    );

    const l2Pool = [...importers, ...distributors];
    for (const ws of wholesalers) {
      const supplier = l2Pool[count % Math.max(l2Pool.length, 1)];
      if (!supplier) continue;
      const drugFocus = getDrugFocus(ws.agent_state);
      const id = deterministicId(`supply:${supplier.id}:${ws.id}:${drugFocus}`);
      await execute(
        `INSERT INTO supply_chain_links (id, supplier_id, buyer_id, drug_type, city, tier, reliability, status)
         VALUES (?, ?, ?, ?, ?, 1, 75.00, 'active')`,
        [id, supplier.id, ws.id, drugFocus, city]
      );
      count++;
    }

    // L1 (wholesalers) -> middlemen
    const middlemen = await query<{ id: string; agent_state: string }>(
      "SELECT id, agent_state FROM agents WHERE city = ? AND agent_type = 'supplier' AND json_extract(agent_state, '$.role') = 'middleman'",
      [city]
    );

    for (const mm of middlemen) {
      const supplier = wholesalers[count % Math.max(wholesalers.length, 1)];
      if (!supplier) continue;
      const drugFocus = getDrugFocus(mm.agent_state);
      const id = deterministicId(`supply:${supplier.id}:${mm.id}:${drugFocus}`);
      await execute(
        `INSERT INTO supply_chain_links (id, supplier_id, buyer_id, drug_type, city, tier, reliability, status)
         VALUES (?, ?, ?, ?, ?, 1, 70.00, 'active')`,
        [id, supplier.id, mm.id, drugFocus, city]
      );
      count++;
    }

    // Source agents (explicit L1/L2/L3 from SEEDING.source_agents) -> their downstream
    const sourceAgents = await query<{ id: string; agent_state: string }>(
      "SELECT id, agent_state FROM agents WHERE city = ? AND agent_type = 'supplier' AND json_extract(agent_state, '$.source_level') IS NOT NULL AND json_extract(agent_state, '$.role') IS NULL",
      [city]
    );

    for (const src of sourceAgents) {
      const level = getSourceLevel(src.agent_state);
      const drugFocus = getDrugFocus(src.agent_state);

      if (level === 3 && distributors.length > 0) {
        // L3 source -> distributor
        const buyer = distributors[count % distributors.length];
        const id = deterministicId(`supply:src:${src.id}:${buyer.id}:${drugFocus}`);
        await execute(
          `INSERT INTO supply_chain_links (id, supplier_id, buyer_id, drug_type, city, tier, reliability, status)
           VALUES (?, ?, ?, ?, ?, 3, 90.00, 'active')`,
          [id, src.id, buyer.id, drugFocus, city]
        );
        count++;
      } else if (level === 2 && wholesalers.length > 0) {
        // L2 source -> wholesaler
        const buyer = wholesalers[count % wholesalers.length];
        const id = deterministicId(`supply:src:${src.id}:${buyer.id}:${drugFocus}`);
        await execute(
          `INSERT INTO supply_chain_links (id, supplier_id, buyer_id, drug_type, city, tier, reliability, status)
           VALUES (?, ?, ?, ?, ?, 2, 85.00, 'active')`,
          [id, src.id, buyer.id, drugFocus, city]
        );
        count++;
      } else if (level === 1 && middlemen.length > 0) {
        // L1 source -> middleman
        const buyer = middlemen[count % middlemen.length];
        const id = deterministicId(`supply:src:${src.id}:${buyer.id}:${drugFocus}`);
        await execute(
          `INSERT INTO supply_chain_links (id, supplier_id, buyer_id, drug_type, city, tier, reliability, status)
           VALUES (?, ?, ?, ?, ?, 1, 80.00, 'active')`,
          [id, src.id, buyer.id, drugFocus, city]
        );
        count++;
      }
    }
  }

  log('supply', `Created ${count} supply chain links`);
  return count;
}

function getDrugFocus(agentState: string | null): Drug {
  if (!agentState) return 'ecstasy';
  try {
    const state = JSON.parse(agentState);
    return state.drug_focus ?? 'ecstasy';
  } catch {
    return 'ecstasy';
  }
}

function getSourceLevel(agentState: string | null): number {
  if (!agentState) return 1;
  try {
    const state = JSON.parse(agentState);
    return state.source_level ?? 1;
  } catch {
    return 1;
  }
}

// ════════════════════════════════════════════════════════════
// PHASE 6: ASSIGN TERRITORY
// ════════════════════════════════════════════════════════════

// Spot value ranking for territory assignment
const SPOT_VALUE_ORDER: string[] = [
  'club', 'rave', 'strip_club', 'bar', 'motel', 'street_corner', 'park', 'diner',
];

async function assignTerritory(): Promise<number> {
  log('territory', 'Assigning dealer territory control...');
  let count = 0;

  for (const city of CITIES) {
    // Get all spots sorted by value — use CASE instead of FIELD()
    const caseExpr = SPOT_VALUE_ORDER.map((t, i) => `WHEN '${t}' THEN ${i}`).join(' ');
    const spots = await query<{ id: string; spot_type: string }>(
      `SELECT id, spot_type FROM spots WHERE city = ? AND status = 'active'
       ORDER BY CASE spot_type ${caseExpr} ELSE 99 END`,
      [city]
    );

    // Get dealers by rank
    const kingpins = await query<{ id: string }>(
      "SELECT id FROM agents WHERE city = ? AND agent_type = 'crime_boss' AND json_extract(agent_state, '$.dealer_rank') = 'kingpin'",
      [city]
    );
    const established = await query<{ id: string }>(
      "SELECT id FROM agents WHERE city = ? AND agent_type = 'crime_boss' AND json_extract(agent_state, '$.dealer_rank') = 'established'",
      [city]
    );
    const midLevel = await query<{ id: string }>(
      "SELECT id FROM agents WHERE city = ? AND agent_type = 'crime_boss' AND json_extract(agent_state, '$.dealer_rank') = 'mid_level'",
      [city]
    );
    const streetDealers = await query<{ id: string }>(
      "SELECT id FROM agents WHERE city = ? AND agent_type = 'crime_boss' AND json_extract(agent_state, '$.dealer_rank') = 'street'",
      [city]
    );

    let spotIdx = 0;

    // Kingpin gets 4-5 best spots
    for (const kp of kingpins) {
      const spotsForKp = Math.min(5, spots.length - spotIdx);
      for (let s = 0; s < spotsForKp && spotIdx < spots.length; s++, spotIdx++) {
        const id = deterministicId(`territory:${kp.id}:${spots[spotIdx].id}`);
        await execute(
          `INSERT INTO territory_control (id, agent_id, spot_id, control_pct, status)
           VALUES (?, ?, ?, 100.00, 'active')`,
          [id, kp.id, spots[spotIdx].id]
        );
        await execute(
          "UPDATE spots SET owner_type = 'rival', owner_id = ? WHERE id = ?",
          [kp.id, spots[spotIdx].id]
        );
        count++;
      }
    }

    // Established dealers get 2-3 spots each
    for (const est of established) {
      const spotsForEst = Math.min(3, spots.length - spotIdx);
      for (let s = 0; s < spotsForEst && spotIdx < spots.length; s++, spotIdx++) {
        const id = deterministicId(`territory:${est.id}:${spots[spotIdx].id}`);
        await execute(
          `INSERT INTO territory_control (id, agent_id, spot_id, control_pct, status)
           VALUES (?, ?, ?, 90.00, 'active')`,
          [id, est.id, spots[spotIdx].id]
        );
        await execute(
          "UPDATE spots SET owner_type = 'rival', owner_id = ? WHERE id = ?",
          [est.id, spots[spotIdx].id]
        );
        count++;
      }
    }

    // Mid-level get 1-2 spots each
    for (const mid of midLevel) {
      const spotsForMid = Math.min(2, spots.length - spotIdx);
      for (let s = 0; s < spotsForMid && spotIdx < spots.length; s++, spotIdx++) {
        const id = deterministicId(`territory:${mid.id}:${spots[spotIdx].id}`);
        await execute(
          `INSERT INTO territory_control (id, agent_id, spot_id, control_pct, status)
           VALUES (?, ?, ?, 75.00, 'active')`,
          [id, mid.id, spots[spotIdx].id]
        );
        await execute(
          "UPDATE spots SET owner_type = 'rival', owner_id = ? WHERE id = ?",
          [mid.id, spots[spotIdx].id]
        );
        count++;
      }
    }

    // Street dealers get 0-1 spots each (remaining unassigned spots)
    for (const sd of streetDealers) {
      if (spotIdx >= spots.length) break;
      const id = deterministicId(`territory:${sd.id}:${spots[spotIdx].id}`);
      await execute(
        `INSERT INTO territory_control (id, agent_id, spot_id, control_pct, status)
         VALUES (?, ?, ?, 60.00, 'active')`,
        [id, sd.id, spots[spotIdx].id]
      );
      await execute(
        "UPDATE spots SET owner_type = 'rival', owner_id = ? WHERE id = ?",
        [sd.id, spots[spotIdx].id]
      );
      count++;
      spotIdx++;
    }
  }

  log('territory', `Created ${count} territory control records`);
  return count;
}

// ════════════════════════════════════════════════════════════
// PHASE 7: INITIALIZE MARKET STATE
// ════════════════════════════════════════════════════════════

async function initializeMarkets(): Promise<number> {
  log('markets', 'Initializing city market state at equilibrium...');
  let count = 0;

  for (const city of CITIES) {
    for (const drug of DRUG_TYPES) {
      const demand = DEMAND_POOLS[city][drug];
      const id = deterministicId(`market:${city}:${drug}`);
      await execute(
        `INSERT INTO city_market_state (id, city, drug_type, daily_demand, daily_supply, saturation, price_modifier)
         VALUES (?, ?, ?, ?, ?, 1.00, 1.00)`,
        [id, city, drug, demand, demand]
      );
      count++;
    }
  }

  log('markets', `Created ${count} market state rows (${CITIES.length} cities x ${DRUG_TYPES.length} drugs)`);
  return count;
}

// ════════════════════════════════════════════════════════════
// PHASE 8: VERIFY & PRINT SUMMARY
// ════════════════════════════════════════════════════════════

async function verify(): Promise<void> {
  log('verify', 'Running integrity checks...');

  const agentCountRows = await query<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM agents');
  const agentCount = agentCountRows[0];
  const spotCountRows = await query<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM spots');
  const spotCount = spotCountRows[0];
  const venueCountRows = await query<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM venues');
  const venueCount = venueCountRows[0];
  const supplyCountRows = await query<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM supply_chain_links');
  const supplyCount = supplyCountRows[0];
  const territoryCountRows = await query<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM territory_control');
  const territoryCount = territoryCountRows[0];
  const marketCountRows = await query<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM city_market_state');
  const marketCount = marketCountRows[0];

  // Check for orphan supply chain links
  const orphanSuppliersRows = await query<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM supply_chain_links scl LEFT JOIN agents a ON scl.supplier_id = a.id WHERE a.id IS NULL'
  );
  const orphanSuppliers = orphanSuppliersRows[0];
  const orphanBuyersRows = await query<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM supply_chain_links scl LEFT JOIN agents a ON scl.buyer_id = a.id WHERE a.id IS NULL'
  );
  const orphanBuyers = orphanBuyersRows[0];

  // Check territory integrity
  const orphanTerritoryAgentsRows = await query<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM territory_control tc LEFT JOIN agents a ON tc.agent_id = a.id WHERE a.id IS NULL'
  );
  const orphanTerritoryAgents = orphanTerritoryAgentsRows[0];
  const orphanTerritorySpotsRows = await query<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM territory_control tc LEFT JOIN spots s ON tc.spot_id = s.id WHERE s.id IS NULL'
  );
  const orphanTerritorySpots = orphanTerritorySpotsRows[0];

  // Agent distribution by type
  const agentsByType = await query<{ agent_type: string; cnt: number }>(
    'SELECT agent_type, COUNT(*) AS cnt FROM agents GROUP BY agent_type ORDER BY cnt DESC'
  );

  // Agent distribution by city
  const agentsByCity = await query<{ city: string; cnt: number }>(
    "SELECT COALESCE(city, 'global') AS city, COUNT(*) AS cnt FROM agents GROUP BY city ORDER BY cnt DESC"
  );

  console.log('\n════════════════════════════════════════════');
  console.log('  RAVE LIFE -- World Seeding Summary');
  console.log('════════════════════════════════════════════\n');
  console.log(`  Agents:          ${agentCount.cnt}`);
  console.log(`  Spots:           ${spotCount.cnt}`);
  console.log(`  Venues (NPC):    ${venueCount.cnt}`);
  console.log(`  Supply Links:    ${supplyCount.cnt}`);
  console.log(`  Territory Ctrl:  ${territoryCount.cnt}`);
  console.log(`  Market Rows:     ${marketCount.cnt}`);

  console.log('\n  Agents by Type:');
  for (const row of agentsByType) {
    console.log(`    ${row.agent_type.padEnd(16)} ${row.cnt}`);
  }

  console.log('\n  Agents by City:');
  for (const row of agentsByCity) {
    console.log(`    ${(row.city ?? 'global').padEnd(16)} ${row.cnt}`);
  }

  const hasOrphans = orphanSuppliers.cnt > 0 || orphanBuyers.cnt > 0 ||
    orphanTerritoryAgents.cnt > 0 || orphanTerritorySpots.cnt > 0;

  if (hasOrphans) {
    console.log('\n  WARNING - INTEGRITY ISSUES:');
    if (orphanSuppliers.cnt > 0) console.log(`    Orphan supply chain suppliers: ${orphanSuppliers.cnt}`);
    if (orphanBuyers.cnt > 0) console.log(`    Orphan supply chain buyers: ${orphanBuyers.cnt}`);
    if (orphanTerritoryAgents.cnt > 0) console.log(`    Orphan territory agents: ${orphanTerritoryAgents.cnt}`);
    if (orphanTerritorySpots.cnt > 0) console.log(`    Orphan territory spots: ${orphanTerritorySpots.cnt}`);
  } else {
    console.log('\n  Integrity: ALL CLEAN (no orphans)');
  }

  console.log('\n════════════════════════════════════════════\n');
}

// ════════════════════════════════════════════════════════════
// ORG RANK ASSIGNMENT (inlined from scripts/assign-org-ranks.ts)
// ════════════════════════════════════════════════════════════

async function assignOrgRanks(): Promise<void> {
  log('org-ranks', 'Assigning org_rank to supplier agents...');

  const suppliers = await query<{ id: string; org_id: string | null; agent_state: string | null }>(
    `SELECT id, org_id, agent_state FROM agents
     WHERE agent_type = 'supplier' AND status = 'active' AND org_id IS NOT NULL`
  );

  if (suppliers.length === 0) {
    log('org-ranks', 'No suppliers with org_id found, skipping');
    return;
  }

  // Downstream/upstream link counts
  const sellLinks = await query<{ supplier_id: string; cnt: number }>(
    `SELECT supplier_id, COUNT(*) as cnt FROM supply_chain_links WHERE status = 'active' GROUP BY supplier_id`
  );
  const sellMap = new Map(sellLinks.map(r => [r.supplier_id, r.cnt]));

  // Group by org
  const orgGroups = new Map<string, typeof suppliers>();
  for (const s of suppliers) {
    if (!s.org_id) continue;
    const group = orgGroups.get(s.org_id) ?? [];
    group.push(s);
    orgGroups.set(s.org_id, group);
  }

  let totalAssigned = 0;
  const rankCounts: Record<string, number> = {};

  for (const [, members] of orgGroups) {
    const scored = members.map(m => {
      const state = m.agent_state ? JSON.parse(m.agent_state) : {};
      return { ...m, state, sourceLevel: state.source_level ?? 1, sellCount: sellMap.get(m.id) ?? 0 };
    });

    scored.sort((a, b) => {
      if (b.sourceLevel !== a.sourceLevel) return b.sourceLevel - a.sourceLevel;
      return b.sellCount - a.sellCount;
    });

    let bossAssigned = false;
    let underbossCount = 0;
    let lieutenantCount = 0;
    let captainCount = 0;

    for (const agent of scored) {
      let rank: string;
      if (agent.sourceLevel >= 3 && !bossAssigned) { rank = 'boss'; bossAssigned = true; }
      else if (agent.sourceLevel >= 3 && underbossCount < 2) { rank = 'underboss'; underbossCount++; }
      else if (agent.sourceLevel >= 2 && lieutenantCount < 4) { rank = 'lieutenant'; lieutenantCount++; }
      else if (agent.sourceLevel >= 1 && agent.sellCount > 0 && captainCount < 5) { rank = 'captain'; captainCount++; }
      else { rank = 'soldier'; }

      const tierMap: Record<string, number> = { boss: 5, underboss: 4, lieutenant: 3, captain: 2, soldier: 1 };
      const newState = { ...agent.state, org_rank: rank, connection_tier_value: tierMap[rank] ?? 1 };
      await execute(
        `UPDATE agents SET agent_state = ?, is_infrastructure = 1 WHERE id = ?`,
        [JSON.stringify(newState), agent.id]
      );
      rankCounts[rank] = (rankCounts[rank] ?? 0) + 1;
      totalAssigned++;
    }

    // If no boss assigned, promote top member
    if (!bossAssigned && scored.length > 0) {
      const top = scored[0];
      const newState = { ...top.state, org_rank: 'boss' };
      await execute(`UPDATE agents SET agent_state = ? WHERE id = ?`, [JSON.stringify(newState), top.id]);
      rankCounts['boss'] = (rankCounts['boss'] ?? 0) + 1;
      if (rankCounts['soldier']) rankCounts['soldier']--;
    }
  }

  log('org-ranks', `Assigned ranks to ${totalAssigned} agents across ${orgGroups.size} orgs: ${JSON.stringify(rankCounts)}`);
}

// ════════════════════════════════════════════════════════════
// MAIN
// ════════════════════════════════════════════════════════════

async function main(): Promise<void> {
  console.log('\nRave Life -- World Seeding');
  console.log('─────────────────────────\n');

  try {
    // Phase 1: Schema (skip if called from game-fresh which clones schema separately)
    if (!process.env.SKIP_SCHEMA) {
      await applySchema();
    } else {
      log('schema', 'SKIP_SCHEMA set -- skipping schema load (using pre-cloned schema)');
    }

    // Phase 2: Agents
    await seedAgents();

    // Phase 3: Spots
    await seedSpots();

    // Phase 4: Venues
    await seedVenues();

    // Phase 5: Supply chain
    await wireSupplyChain();

    // Phase 6: Territory
    await assignTerritory();

    // Phase 7: Markets
    await initializeMarkets();

    // Phase 7.5: Girlfriend + Agent Pool + Production Supplier spawning
    log('pools', 'Spawning girlfriend, agent, and production supplier pools...');
    let totalGfs = 0;
    let totalPoolAgents = 0;
    let totalProdSuppliers = 0;
    for (const city of CITIES) {
      totalGfs += await spawnGirlfriendPool(city as City);
      totalPoolAgents += await spawnAgentPool(city as City);
      totalProdSuppliers += await spawnProductionSuppliers(city as City);
    }
    log('pools', `Spawned ${totalGfs} girlfriends + ${totalPoolAgents} pool agents + ${totalProdSuppliers} production suppliers across ${CITIES.length} cities`);

    // Phase 7.8: Assign org ranks to supplier agents
    await assignOrgRanks();

    // Phase 8: Prison facilities & agents
    try {
      const { seedPrisonSim } = await import('../prison-sim/seed.js');
      const prisonResult = await seedPrisonSim();
      console.log(`  Prison: ${prisonResult.facilities} facilities, ${prisonResult.agents} agents`);
    } catch (err: any) {
      console.warn(`  Prison seed skipped: ${err.message}`);
    }

    // Phase 9: Verify
    await verify();

    console.log('Seeding complete.\n');
  } catch (err) {
    console.error('\nSeeding failed:', err);
    process.exit(1);
  } finally {
    await closeDb();
  }
}

// Only run when executed directly (not when imported by tests)
const isDirectRun = process.argv[1]?.replace(/\\/g, '/').includes('seed');
if (isDirectRun) {
  main();
}

// ════════════════════════════════════════════════════════════
// EXPORTS (for testing)
// ════════════════════════════════════════════════════════════

export {
  charToAgentRow,
  getStartingCash,
  getStartingHeat,
  getAgentStatus,
  buildAgentState,
  mapArchetypeToAgentType,
};

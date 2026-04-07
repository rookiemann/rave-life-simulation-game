/**
 * Girlfriend Pool Spawner — creates and replenishes the girlfriend pool.
 *
 * Phase 2: Venue-based spawning. Girlfriends are attached to venues
 * based on hierarchy templates, with city-level elite spawns for
 * socialites, overseas, heiresses not tied to specific venues.
 *
 * Called during venue seed + periodically on slow tick to maintain
 * the per-city pool of available girlfriends.
 */

import { randomUUID } from 'crypto';
import * as Q from '../db/queries.js';
import { CITIES } from '../config/cities.js';
import type { City } from '../config/cities.js';
import {
  GIRLFRIEND_CONFIG, GIRLFRIEND_RELATIONSHIP,
  GIRLFRIEND_TIERS, VENUE_GIRLFRIEND_SPAWNS, CITY_GIRLFRIEND_SPAWNS,
  generateGirlfriendAttributes, generateTieredGirlfriendAttributes, resolveSpawnCount,
} from '../config/girlfriend.js';
import type { GirlfriendArchetype, GirlfriendAttributes, VenueGirlfriendSpawn } from '../config/girlfriend.js';
import { rollTraits } from './persona-engine.js';
import { getTypeTraitConstraints } from './type-trait-overlays.js';
import { generateName } from './name-generator.js';

// ════════════════════════════════════════════════════════════
// LEGACY SPAWN (kept for backward compatibility)
// ════════════════════════════════════════════════════════════

/**
 * Spawn the full girlfriend pool for a city (legacy, non-venue-based).
 * Creates agent rows with agent_type='girlfriend' and stores
 * attributes in agent_state JSON.
 */
export async function spawnGirlfriendPool(city: City): Promise<number> {
  const archetypes = Object.entries(GIRLFRIEND_CONFIG) as [GirlfriendArchetype, typeof GIRLFRIEND_CONFIG[GirlfriendArchetype]][];
  let spawned = 0;

  // Get existing girlfriend names in this city to avoid duplicates
  const existing = await Q.getAgentsByTypeAndCity('girlfriend', city);
  const usedNames = new Set(existing.map(a => a.name));

  for (const [archetype, config] of archetypes) {
    for (let i = 0; i < config.count_per_city; i++) {
      const attrs = generateGirlfriendAttributes(archetype, city);

      // Roll traits for LLM name generation context
      const constraints = getTypeTraitConstraints('girlfriend');
      const traits = rollTraits(constraints);
      const name = await generateName('girlfriend', city, traits, usedNames, {
        girlfriendArchetype: archetype,
      });

      const id = randomUUID();

      await Q.createAgent({
        id,
        agent_type: 'girlfriend',
        name,
        city,
        faction: null,
        personality_summary: buildGirlfriendPersonality(archetype, attrs),
        character_summary: null,
        backstory: buildGirlfriendBackstory(archetype, city),
        motivation: getMotivation(archetype),
        status: 'active',
        heat: 0,
        cash: 3000,
        loyalty_to_player: 50,
        agent_state: JSON.stringify({
          girlfriend_archetype: archetype,
          ...attrs,
        }),
      });

      usedNames.add(name);
      spawned++;
    }
  }

  return spawned;
}

// ════════════════════════════════════════════════════════════
// VENUE-BASED SPAWNING (Phase 2)
// ════════════════════════════════════════════════════════════

/**
 * Spawn girlfriends for a specific venue based on its hierarchy template.
 * Called during venue seeding and on-demand by admin.
 */
export async function spawnVenueGirlfriends(
  venueId: string,
  hierarchyTemplate: string,
  city: City,
  venueName?: string,
): Promise<number> {
  const spawns = VENUE_GIRLFRIEND_SPAWNS[hierarchyTemplate];
  if (!spawns || spawns.length === 0) return 0;

  const existing = await Q.getAgentsByTypeAndCity('girlfriend', city);
  const usedNames = new Set(existing.map(a => a.name));
  let spawned = 0;

  // Find venue owner for biz_daughter parent linkage
  let venueOwnerId: string | null = null;
  try {
    const allAgents = await Q.getAgentsByCity(city);
    const ownerAgent = allAgents.find(a =>
      a.venue_id === venueId && a.agent_state?.includes('"role":"venue_owner"')
    );
    venueOwnerId = ownerAgent?.id ?? null;
  } catch {}

  for (const spawn of spawns) {
    const count = resolveSpawnCount(spawn.count);
    for (let i = 0; i < count; i++) {
      const id = randomUUID();
      const attrs = generateTieredGirlfriendAttributes(spawn.archetype, city, spawn.tier);
      const tierCfg = GIRLFRIEND_TIERS[spawn.tier];

      // Roll traits using tier-specific constraints
      const constraintKey = `girlfriend_tier_${spawn.tier}` as any;
      let constraints = getTypeTraitConstraints('girlfriend');
      try {
        constraints = getTypeTraitConstraints(constraintKey) ?? constraints;
      } catch {}
      const traits = rollTraits(constraints);

      const name = await generateName('girlfriend', city, traits, usedNames, {
        girlfriendArchetype: spawn.archetype,
      });

      // Determine initial availability
      const npcRoll = Math.random();
      const npcPct = tierCfg?.npc_relationship_pct ?? 0.1;
      const availabilityStatus = npcRoll < npcPct ? 'dating_npc' : 'available';

      // Parent linkage for biz_daughter
      const parentId = spawn.archetype === 'biz_daughter' ? venueOwnerId : null;

      await Q.createAgent({
        id,
        agent_type: 'girlfriend',
        name,
        city,
        faction: null,
        personality_summary: buildGirlfriendPersonality(spawn.archetype, attrs),
        character_summary: null,
        backstory: buildGirlfriendBackstory(spawn.archetype, city, venueName),
        motivation: getMotivation(spawn.archetype),
        status: 'active',
        heat: 0,
        cash: spawn.tier >= 3 ? 5000 : 3000,
        loyalty_to_player: 50,
        agent_state: JSON.stringify({
          girlfriend_archetype: spawn.archetype,
          is_employee: spawn.is_employee,
          venue_name: venueName ?? null,
          ...attrs,
        }),
      });

      // Set venue-specific fields via direct update (createAgent doesn't support them)
      await Q.updateAgent(id, {
        venue_id: venueId,
        girlfriend_tier: spawn.tier,
        availability_status: availabilityStatus,
        parent_agent_id: parentId,
      } as any);

      // If dating NPC, assign a random crime boss as the boyfriend
      if (availabilityStatus === 'dating_npc') {
        try {
          const rivals = await Q.getAgentsByArchetypeInCity('crime_boss', city);
          if (rivals.length > 0) {
            const npcBf = rivals[Math.floor(Math.random() * rivals.length)];
            await Q.updateAgent(id, { dating_agent_id: npcBf.id } as any);
          }
        } catch {}
      }

      usedNames.add(name);
      spawned++;
    }
  }

  return spawned;
}

/**
 * Spawn city-level girlfriends (socialites, overseas, heiress) not attached to venues.
 */
export async function spawnCityGirlfriends(city: City): Promise<number> {
  const citySpawns = CITY_GIRLFRIEND_SPAWNS[city] ?? CITY_GIRLFRIEND_SPAWNS._default ?? [];
  if (citySpawns.length === 0) return 0;

  const existing = await Q.getAgentsByTypeAndCity('girlfriend', city);
  const usedNames = new Set(existing.map(a => a.name));
  let spawned = 0;

  for (const spawn of citySpawns) {
    for (let i = 0; i < spawn.count; i++) {
      const id = randomUUID();
      const attrs = generateTieredGirlfriendAttributes(spawn.archetype as GirlfriendArchetype, city, spawn.tier);

      const constraintKey = `girlfriend_tier_${spawn.tier}` as any;
      let constraints = getTypeTraitConstraints('girlfriend');
      try {
        constraints = getTypeTraitConstraints(constraintKey) ?? constraints;
      } catch {}
      const traits = rollTraits(constraints);

      const name = await generateName('girlfriend', city, traits, usedNames, {
        girlfriendArchetype: spawn.archetype,
      });

      const tierCfg = GIRLFRIEND_TIERS[spawn.tier];
      const npcPct = tierCfg?.npc_relationship_pct ?? 0.2;
      const availabilityStatus = Math.random() < npcPct ? 'dating_npc' : 'available';

      await Q.createAgent({
        id,
        agent_type: 'girlfriend',
        name,
        city,
        faction: null,
        personality_summary: buildGirlfriendPersonality(spawn.archetype as GirlfriendArchetype, attrs),
        character_summary: null,
        backstory: buildGirlfriendBackstory(spawn.archetype as GirlfriendArchetype, city),
        motivation: getMotivation(spawn.archetype as GirlfriendArchetype),
        status: 'active',
        heat: 0,
        cash: 8000, // tier 4 starts with more
        loyalty_to_player: 50,
        agent_state: JSON.stringify({
          girlfriend_archetype: spawn.archetype,
          is_employee: false,
          ...attrs,
        }),
      });

      await Q.updateAgent(id, {
        girlfriend_tier: spawn.tier,
        availability_status: availabilityStatus,
      } as any);

      // If dating NPC, assign a random crime boss as the boyfriend
      if (availabilityStatus === 'dating_npc') {
        try {
          const rivals = await Q.getAgentsByArchetypeInCity('crime_boss', city);
          if (rivals.length > 0) {
            const npcBf = rivals[Math.floor(Math.random() * rivals.length)];
            await Q.updateAgent(id, { dating_agent_id: npcBf.id } as any);
          }
        } catch {}
      }

      usedNames.add(name);
      spawned++;
    }
  }

  return spawned;
}

/**
 * Master seeder: spawn all girlfriends for all venues in the world + city-level.
 * Called from seed-venues.ts after venues are seeded.
 */
export async function seedAllGirlfriends(): Promise<{ total: number; byTier: Record<number, number>; byCity: Record<string, number> }> {
  const byTier: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const byCity: Record<string, number> = {};
  let total = 0;

  // Phase 1: Venue-attached girlfriends
  const { query: rawQuery } = await import('../db/mysql.js');
  const venues = await rawQuery<any>('SELECT id, city, venue_type, name, venue_subtype FROM venues WHERE status = "open"', []);

  // Map venue_type/subtype to hierarchy template
  const { ALL_NAMED_VENUES } = await import('../config/venues.js');
  const venueTemplateMap = new Map<string, string>();
  for (const [city, venueDefs] of Object.entries(ALL_NAMED_VENUES)) {
    for (const v of venueDefs as any[]) {
      const key = `${v.city}:${v.name}`;
      venueTemplateMap.set(key, v.hierarchy_template);
    }
  }

  for (const venue of venues) {
    const templateKey = `${venue.city}:${venue.name}`;
    const template = venueTemplateMap.get(templateKey) ?? venue.venue_subtype ?? venue.venue_type;

    const count = await spawnVenueGirlfriends(venue.id, template, venue.city, venue.name);
    total += count;
    byCity[venue.city] = (byCity[venue.city] ?? 0) + count;

    // Count by tier
    const spawns = VENUE_GIRLFRIEND_SPAWNS[template] ?? [];
    for (const s of spawns) {
      byTier[s.tier] = (byTier[s.tier] ?? 0) + resolveSpawnCount(s.count);
    }
  }

  // Phase 2: City-level girlfriends (socialites, overseas, heiress)
  for (const city of CITIES) {
    const count = await spawnCityGirlfriends(city);
    total += count;
    byCity[city] = (byCity[city] ?? 0) + count;
    byTier[4] = (byTier[4] ?? 0) + count;
  }

  return { total, byTier, byCity };
}

/**
 * Admin spawn: spawn additional girlfriends on demand.
 * Can target a specific venue, city, tier, or archetype.
 */
export async function adminSpawnGirlfriends(options: {
  city: City;
  venueId?: string;
  hierarchyTemplate?: string;
  archetype?: GirlfriendArchetype;
  tier?: number;
  count?: number;
}): Promise<number> {
  if (options.venueId && options.hierarchyTemplate) {
    return spawnVenueGirlfriends(options.venueId, options.hierarchyTemplate, options.city);
  }
  if (!options.venueId) {
    return spawnCityGirlfriends(options.city);
  }
  return 0;
}

// ════════════════════════════════════════════════════════════
// SINGLE GIRLFRIEND SPAWN (used by respawn queue)
// ════════════════════════════════════════════════════════════

/**
 * Spawn a single girlfriend of a specific archetype at a specific venue (or city-level).
 * Used by the respawn queue to replace dead/departed girlfriends one at a time.
 */
export async function spawnSingleGirlfriend(
  archetype: GirlfriendArchetype,
  tier: number,
  city: City,
  venueId?: string,
  venueName?: string,
): Promise<string | null> {
  const existing = await Q.getAgentsByTypeAndCity('girlfriend', city);
  const usedNames = new Set(existing.map(a => a.name));

  const id = randomUUID();
  const attrs = generateTieredGirlfriendAttributes(archetype, city, tier);
  const tierCfg = GIRLFRIEND_TIERS[tier];

  // Roll traits using tier-specific constraints
  const constraintKey = `girlfriend_tier_${tier}` as any;
  let constraints = getTypeTraitConstraints('girlfriend');
  try {
    constraints = getTypeTraitConstraints(constraintKey) ?? constraints;
  } catch {}
  const traits = rollTraits(constraints);

  const name = await generateName('girlfriend', city, traits, usedNames, {
    girlfriendArchetype: archetype,
  });

  const npcPct = tierCfg?.npc_relationship_pct ?? 0.1;
  const availabilityStatus = Math.random() < npcPct ? 'dating_npc' : 'available';

  // Parent linkage for biz_daughter at a venue
  let parentId: string | null = null;
  if (archetype === 'biz_daughter' && venueId) {
    try {
      const allAgents = await Q.getAgentsByCity(city);
      const ownerAgent = allAgents.find(a =>
        a.venue_id === venueId && a.agent_state?.includes('"role":"venue_owner"')
      );
      parentId = ownerAgent?.id ?? null;
    } catch {}
  }

  await Q.createAgent({
    id,
    agent_type: 'girlfriend',
    name,
    city,
    faction: null,
    personality_summary: buildGirlfriendPersonality(archetype, attrs),
    character_summary: null,
    backstory: buildGirlfriendBackstory(archetype, city, venueName),
    motivation: getMotivation(archetype),
    status: 'active',
    heat: 0,
    cash: tier >= 4 ? 8000 : (tier >= 3 ? 5000 : 3000),
    loyalty_to_player: 50,
    agent_state: JSON.stringify({
      girlfriend_archetype: archetype,
      is_employee: !!venueId,
      venue_name: venueName ?? null,
      ...attrs,
    }),
  });

  // Set venue-specific fields via direct update
  await Q.updateAgent(id, {
    venue_id: venueId ?? null,
    girlfriend_tier: tier,
    availability_status: availabilityStatus,
    parent_agent_id: parentId,
  } as any);

  // If dating NPC, assign a random crime boss as the boyfriend
  if (availabilityStatus === 'dating_npc') {
    try {
      const rivals = await Q.getAgentsByArchetypeInCity('crime_boss', city);
      if (rivals.length > 0) {
        const npcBf = rivals[Math.floor(Math.random() * rivals.length)];
        await Q.updateAgent(id, { dating_agent_id: npcBf.id } as any);
      }
    } catch {}
  }

  return id;
}

// ════════════════════════════════════════════════════════════
// REPLENISHMENT (kept for slow-tick usage)
// ════════════════════════════════════════════════════════════

/**
 * Check all cities and respawn girlfriends if the available pool
 * has dropped below the minimum threshold.
 */
export async function checkAndReplenishGirlfriends(): Promise<number> {
  let totalSpawned = 0;

  for (const city of CITIES) {
    const available = await Q.getAvailableGirlfriends(city);
    if (available.length >= GIRLFRIEND_RELATIONSHIP.min_available_per_city) continue;

    // Figure out which archetypes are underrepresented
    const archetypeCounts: Record<string, number> = {};
    for (const a of available) {
      const state = parseAgentState(a.agent_state);
      const arch = state?.girlfriend_archetype ?? 'scene_girl';
      archetypeCounts[arch] = (archetypeCounts[arch] ?? 0) + 1;
    }

    const existing = await Q.getAgentsByTypeAndCity('girlfriend', city);
    const usedNames = new Set(existing.map(a => a.name));

    for (const [archetype, config] of Object.entries(GIRLFRIEND_CONFIG) as [GirlfriendArchetype, typeof GIRLFRIEND_CONFIG[GirlfriendArchetype]][]) {
      const currentAvailable = archetypeCounts[archetype] ?? 0;
      if (currentAvailable >= config.count_per_city) continue;

      const toSpawn = config.count_per_city - currentAvailable;
      for (let i = 0; i < toSpawn; i++) {
        const attrs = generateGirlfriendAttributes(archetype, city as City);

        // Roll traits for LLM name generation context
        const constraints = getTypeTraitConstraints('girlfriend');
        const traits = rollTraits(constraints);
        const name = await generateName('girlfriend', city, traits, usedNames, {
          girlfriendArchetype: archetype,
        });

        const id = randomUUID();

        await Q.createAgent({
          id,
          agent_type: 'girlfriend',
          name,
          city,
          faction: null,
          personality_summary: buildGirlfriendPersonality(archetype, attrs),
          character_summary: null,
          backstory: buildGirlfriendBackstory(archetype, city as City),
          motivation: getMotivation(archetype),
          status: 'active',
          heat: 0,
          cash: 3000,
          loyalty_to_player: 50,
          agent_state: JSON.stringify({
            girlfriend_archetype: archetype,
            ...attrs,
          }),
        });

        usedNames.add(name);
        totalSpawned++;
      }
    }
  }

  return totalSpawned;
}

// ════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════

function parseAgentState(agentState: string | null): any {
  if (!agentState) return null;
  try { return JSON.parse(agentState); } catch { return null; }
}

function buildGirlfriendPersonality(archetype: GirlfriendArchetype, attrs: GirlfriendAttributes): string {
  const traits: string[] = [];
  if (attrs.looks >= 80) traits.push('stunning');
  else if (attrs.looks >= 60) traits.push('attractive');
  if (attrs.discretion >= 70) traits.push('discreet');
  else if (attrs.discretion <= 35) traits.push('indiscreet');
  if (attrs.jealousy >= 70) traits.push('possessive');
  if (attrs.loyalty_base >= 70) traits.push('loyal');

  const archetypeDesc: Record<GirlfriendArchetype, string> = {
    stripper: 'Works the clubs, knows everyone. Good at getting information.',
    socialite: 'Runs in high-society circles. Connected to money and power.',
    biz_daughter: 'Father owns businesses. Street smart despite the money.',
    overseas: 'Foreign connections run deep. Beautiful and dangerous.',
    scene_girl: 'Lives for the rave scene. Knows every party and everyone at them.',
    survivor: 'Grew up hard. Sees the game clearly. Ride or die loyalty.',
    party_girl: 'Lives for the nightlife. Knows every club and every face in them.',
    waitress: 'Works hard, keeps her head down. Observant and reliable.',
    bartender: 'Behind the bar, she sees and hears everything. Connected.',
    club_promoter: 'Gets people in the door and knows who\'s spending. Social butterfly.',
    model: 'Turns heads everywhere she goes. Connected to money and media.',
    boutique_owner: 'Runs her own business. Smart, independent, knows money.',
    heiress: 'Old money, new connections. Everything she touches turns to gold.',
    cops_daughter: 'Father is a cop. She lives a double life — good girl by day, drawn to danger by night.',
    chiefs_daughter: 'The police chief\'s daughter. Grew up around federal agents and political power.',
    cartel_daughter: 'The cartel boss\'s daughter. Raised in luxury built on cocaine money. Beautiful and lethal.',
    narco_princess: 'Daughter of a Tijuana corridor boss. She knows every smuggling route by heart.',
    kingpin_daughter: 'The kingpin\'s little girl. Protected, connected, and used to getting what she wants.',
    chemist_daughter: 'Father is a chemistry professor. She grew up in labs and understands synthesis.',
    vet_daughter: 'Her father runs the animal clinic. Quiet, caring, but knows what ketamine is really for.',
    doctor_daughter: 'Daughter of a hospital administrator. Smart, ambitious, with access to pharmaceuticals.',
    lawyer_daughter: 'Father is a defense attorney. She grew up in courtrooms and knows every legal loophole.',
  };

  return `${traits.join(', ')}. ${archetypeDesc[archetype]}`;
}

function buildGirlfriendBackstory(archetype: GirlfriendArchetype, city: City, venueName?: string): string {
  const backstories: Record<GirlfriendArchetype, string> = {
    stripper: `Dancing at the hottest clubs in ${city}. Making money, making connections. Everybody wants something.`,
    socialite: `Grew up in the right circles in ${city}. Charity galas, country clubs, and secrets nobody talks about.`,
    biz_daughter: `Father built his business from nothing in ${city}. She learned the game watching him. Smart, connected, careful.`,
    overseas: `Came from far away, ended up in ${city}. The people she knows back home are very serious people.`,
    scene_girl: `Been on the ${city} rave scene since it started. PLUR on the outside, hustle on the inside.`,
    survivor: `${city} streets raised her. She's seen everything, survived everything. When she's loyal, she's loyal forever.`,
    party_girl: `Every weekend in ${city}'s hottest spots${venueName ? `, especially ${venueName}` : ''}. She knows the scene, the people, the vibe.`,
    waitress: `Working shifts at ${venueName ?? 'a local spot'} in ${city}. Quiet, observant, saving up. She's seen things.`,
    bartender: `Pouring drinks at ${venueName ?? 'the club'} in ${city}. Everyone talks to the bartender. She remembers everything.`,
    club_promoter: `Running the guest list at ${venueName ?? 'the hottest clubs'} in ${city}. She decides who gets in and who doesn't.`,
    model: `Modeling in ${city}. Agency connections, designer parties, wealthy admirers. A face everyone recognizes.`,
    boutique_owner: `Opened her own shop in ${city}. Smart businesswoman with a head for numbers and a taste for the finer things.`,
    heiress: `Family money runs deep in ${city}. Trust fund, charity boards, connections to everyone who matters.`,
    cops_daughter: `Her father is a detective in ${city}. She sneaks out to the clubs, lies about where she's been. Living two lives.`,
    chiefs_daughter: `The police chief of ${city} is her father. She grew up at fundraisers with judges and prosecutors. Power is her native language.`,
    cartel_daughter: `Born into cartel royalty in ${city}. Armed guards since childhood. The hacienda, the money, the violence — it's all she knows.`,
    narco_princess: `The corridor boss's daughter in ${city}. She's seen tunnels since she was twelve. Knows the border like her backyard.`,
    kingpin_daughter: `Daddy runs the biggest organization in ${city}. She grew up in the back rooms of social clubs, surrounded by soldiers and secrets.`,
    chemist_daughter: `Her father teaches chemistry at the university in ${city}. She practically grew up in his lab, mixing compounds before she could drive.`,
    vet_daughter: `Father runs an animal clinic in ${city}. She helps out after school, knows every drug in the cabinet, and which ones walk out the back door.`,
    doctor_daughter: `Her father is a respected physician in ${city}. She's pre-med, ambitious, and knows exactly which prescriptions are worth something on the street.`,
    lawyer_daughter: `Father is one of ${city}'s top defense attorneys. She sat in on trials since she was a kid. Knows the system from the inside.`,
  };
  return backstories[archetype];
}

function getMotivation(archetype: GirlfriendArchetype): string {
  const motivations: Record<GirlfriendArchetype, string> = {
    stripper: 'Security, excitement, someone who treats her right',
    socialite: 'Status, lifestyle, a man who can keep up',
    biz_daughter: 'Love, independence from family, someone real',
    overseas: 'Safety, connection, building something together',
    scene_girl: 'Fun, freedom, the next party',
    survivor: 'Stability, loyalty, someone who has her back',
    party_girl: 'Fun, excitement, someone who can keep up with the lifestyle',
    waitress: 'Stability, respect, someone who sees her value',
    bartender: 'A real connection, someone interesting, maybe a way out',
    club_promoter: 'Status, access, a man who opens doors',
    model: 'Luxury, lifestyle, someone powerful enough to impress',
    boutique_owner: 'Partnership, ambition, someone who respects her independence',
    heiress: 'Danger, excitement, someone real — not another trust fund bore',
    cops_daughter: 'Rebellion, thrill, someone her father would hate',
    chiefs_daughter: 'Power on her own terms, not her father\'s. A man who isn\'t afraid of anything',
    cartel_daughter: 'A man strong enough to stand beside the cartel, not a boy from the village',
    narco_princess: 'Someone who understands the life. Not a civilian. A real player',
    kingpin_daughter: 'Someone worthy of the family name. Ambition, power, loyalty',
    chemist_daughter: 'Intelligence, ambition, someone who sees her as more than a bookworm',
    vet_daughter: 'Kindness, stability, someone who cares about more than money',
    doctor_daughter: 'Success, respect, a man who matches her ambition',
    lawyer_daughter: 'Sharp minds, calculated risks, someone as strategic as her father',
  };
  return motivations[archetype];
}

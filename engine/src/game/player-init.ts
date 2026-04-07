/**
 * Player initialization — sets up a new player's world state after registration.
 *
 * Creates:
 * 1. Companion (advisor who brings the NPC supplier connection)
 * 2. NPC supplier connection (shared via org-level connection sharing)
 * 3. Beeper status asset (flex item, not communication)
 * 4. Auto-discovers 2-3 public spots (street corners, parks)
 * 5. Faction standing row in starting city
 *
 * The companion's NPC supplier connection is shared with the boss via org connection
 * sharing (getOrgConnections). Cash flows boss → NPC supplier (restocking system).
 */

import * as Q from '../db/queries.js';
import { STARTING, DRUGS } from '../config/game.js';
import { computeTraitNudges } from '../config/skills.js';
import type { Drug } from '../config/game.js';
import type { PersonaTraits } from '../brain/types.js';

export interface PlayerInitResult {
  connectionId: string | null;
  beeperId: string;
  companionId: string | null;
  spotsDiscovered: number;
  factionCity: string;
  meetingVenueId: string | null;
  meetingVenueName: string | null;
}

export interface PlayerInitOptions {
  /** Extra drug connections beyond the base 1 (default: 0) */
  extraConnections?: number;
  /** Extra spots to discover beyond the base 2-3 (default: 0) */
  extraSpots?: number;
  /** Skip companion assignment (for companion-players themselves) */
  skipCompanion?: boolean;
  /** Skip housing creation (companions start homeless, boss must provide) */
  skipHousing?: boolean;
  /** Persona traits for skill trait nudges */
  traits?: PersonaTraits;
  /** Shared used-names set for parallel spawning (prevents duplicate companion names) */
  sharedUsedNames?: Set<string>;
  /** Override connection tier for the NPC supplier (companion gets tier 3 — the syndicate hookup) */
  connectionTier?: number;
  /** Override connection reliability for the NPC supplier */
  connectionReliability?: number;
}

export async function initializeNewPlayer(
  playerId: string,
  city: string,
  drugFocus: string,
  options?: PlayerInitOptions,
): Promise<PlayerInitResult> {
  let connectionId: string | null = null;
  let companionId: string | null = null;

  // ── 1. Spawn companion (advisor who brings the NPC supplier connection) ──
  // The companion's own init (skipCompanion=true) creates an NPC supplier connection.
  // That connection is shared with the boss via org-level connection sharing.
  // No source_player_id connection — cash flows boss → NPC supplier directly.
  if (!options?.skipCompanion) {
    try {
      const { spawnCompanionPlayer } = await import('../brain/companion-spawner.js');
      const comp = await spawnCompanionPlayer(playerId, city, drugFocus, options?.sharedUsedNames);
      await Q.updatePlayer(playerId, { companion_player_id: comp.playerId } as any);
      companionId = comp.playerId;

      // Upgrade companion's NPC supplier connection to tier 3 / reliability 80.
      // This is the syndicate hookup — the companion already had this connect before the boss showed up.
      const compConns = await Q.getConnections(comp.playerId);
      const npcConn = compConns.find(c => c.agent_id && c.status === 'active');
      if (npcConn) {
        await Q.updateConnection(npcConn.id, { tier: 3, reliability_score: 80 });
        // Boss can see this connection via getOrgConnections — no separate row needed
        connectionId = npcConn.id;
      }
    } catch (err) {
      console.error(`[player-init] Companion spawn failed for player ${playerId}:`, err);
      // Fallback: assign a companion agent if spawner fails
      const companions = await Q.getAgentsByArchetypeInCity('companion', city);
      const availableCompanions = companions.filter(a => !a.primary_player_id);
      if (availableCompanions.length > 0) {
        const companion = availableCompanions[Math.floor(Math.random() * availableCompanions.length)];
        companionId = companion.id;
        await Q.updateAgent(companion.id, { primary_player_id: playerId });
        await Q.updatePlayer(playerId, { companion_id: companion.id } as any);
      }
    }
  }

  // ── 2b. If no companion connection, fall back to rank-aware NPC supplier ──
  if (!connectionId) {
    // Source cities (Medellin/Tijuana/Amsterdam) → connect to captain (mid-level, has upstream + downstream)
    // US cities → connect to lieutenant (importer tier, has source country links)
    const SOURCE_CITIES = ['medellin', 'tijuana', 'amsterdam'];
    const isSourceCity = SOURCE_CITIES.includes(city);
    const preferredRanks = isSourceCity
      ? ['captain', 'lieutenant', 'soldier']
      : ['lieutenant', 'underboss', 'captain'];

    const { getNpcWorldTier } = await import('../engine/tier-up.js');
    const orgSupplier = await Q.getOrgSupplierByRank(city, drugFocus, preferredRanks);
    if (orgSupplier) {
      const npcTier = await getNpcWorldTier(orgSupplier.id);
      connectionId = await Q.createConnection({
        player_id: playerId,
        drug_type: drugFocus as any,
        city,
        tier: options?.connectionTier ?? npcTier,
        reliability_score: options?.connectionReliability ?? 60,
        total_volume: 0,
        status: 'active',
        agent_id: orgSupplier.id,
      });
    } else {
      // Legacy fallback: random supplier
      const suppliers = await Q.getSuppliersInCity(city, drugFocus);
      if (suppliers.length > 0) {
        const supplier = suppliers[Math.floor(Math.random() * suppliers.length)];
        const npcTier = await getNpcWorldTier(supplier.id);
        connectionId = await Q.createConnection({
          player_id: playerId,
          drug_type: drugFocus as any,
          city,
          tier: npcTier,
          reliability_score: 50,
          total_volume: 0,
          status: 'active',
          agent_id: supplier.id,
        });
      } else {
        const anySuppliers = await Q.getSuppliersInCity(city);
        if (anySuppliers.length > 0) {
          const supplier = anySuppliers[Math.floor(Math.random() * anySuppliers.length)];
          const npcTier = await getNpcWorldTier(supplier.id);
          connectionId = await Q.createConnection({
            player_id: playerId,
            drug_type: drugFocus as any,
            city,
            tier: npcTier,
            reliability_score: 50,
            total_volume: 0,
            status: 'active',
            agent_id: supplier.id,
          });
        }
      }
    }
  }

  // ── 3. Create beeper asset (status flex item — NOT communication) ──
  const beeperId = await Q.createPlayerAsset({
    player_id: playerId,
    asset_category: 'status_item',
    asset_name: 'Beeper',
    asset_subtype: 'beeper',
    city,
    purchase_price: 200,
    current_value: 200,
    paid_with: 'dirty',
    condition_pct: 100,
    is_visible: true,
    is_seizable: false,
    status: 'owned',
    operational_role: 'status',
    seized_by_case_id: null,
    heat_generated: 0,
  });

  // ── 4. Auto-discover 2-3 public spots in the starting city ──
  const publicSpots = await Q.getPublicSpotsInCity(city, 3);
  for (const spot of publicSpots) {
    await Q.discoverSpot(playerId, spot.id);
  }

  // ── 5. Initialize faction standing in starting city ──
  await Q.upsertFactionStanding(playerId, city, 0);

  // ── 5b. Initialize player skills (with optional trait nudges) ──
  const traitNudges = options?.traits ? computeTraitNudges(options.traits) : undefined;
  await Q.initializePlayerSkills(playerId, traitNudges);

  // ── 6. Mark intro as complete + set up housing ──
  if (options?.skipHousing) {
    // Companion path: starts homeless, boss must provide housing and food
    await Q.updatePlayer(playerId, {
      intro_complete: true,
      housing_source: 'homeless',
      living_in_asset_id: null,
      missed_rent_weeks: 0,
      rent_debt: 0,
      phone_plan: 'contract',
      phone_bill_paid_at: new Date(),
    } as any);
  } else {
    // ── 6b. Auto-create crash pad property and designate as stash house ──
    const crashPadId = await Q.createPlayerAsset({
      player_id: playerId,
      asset_category: 'real_estate',
      asset_name: 'Crash Pad',
      asset_subtype: 'crash_pad',
      city,
      purchase_price: 0,
      current_value: 0,
      paid_with: 'clean',
      condition_pct: 100,
      is_visible: false,
      is_seizable: false,
      status: 'owned',
      operational_role: 'stash_house',
      seized_by_case_id: null,
      heat_generated: 0,
    });

    await Q.updatePlayer(playerId, {
      intro_complete: true,
      housing_source: 'rented',
      living_in_asset_id: crashPadId,
      missed_rent_weeks: 0,
      rent_debt: 0,
      lifestyle_paid_until: new Date(Date.now() + (STARTING.prepaid_rent_weeks * 7 * 24 * 3600 * 1000)),
      // First month free: contract phone plan, bill already paid
      phone_plan: 'contract',
      phone_bill_paid_at: new Date(),
    } as any);
  }

  // ── 6d. Meet companion at the city's 24/7 diner ──
  // Every city has one. It's always open. Rep gate 0. The universal meeting spot.
  const cityVenues = await Q.getVenuesInCity(city);
  const meetingVenue = cityVenues.find(v =>
    (v.venue_type === 'diner' || v.venue_subtype === 'diner') &&
    v.open_hour === 0 && v.close_hour === 0 &&
    (v.rep_gate ?? 0) === 0
  ) ?? null;

  // Set player location to venue
  const locationUpdate: Record<string, any> = {
    current_location_type: meetingVenue ? 'venue' : 'street',
    current_location_id: meetingVenue?.id ?? null,
  };
  await Q.updatePlayer(playerId, locationUpdate as any);

  // Set companion to same location
  if (companionId) {
    await Q.updatePlayer(companionId, locationUpdate as any);
  }

  // ── 6e. Companion sends first SMS — this makes them a phone contact ──
  if (companionId && !options?.skipCompanion) {
    try {
      const companion = await Q.getPlayer(companionId);
      const player = await Q.getPlayer(playerId);
      const compName = companion?.street_name ?? 'Your companion';
      const playerName = player?.street_name ?? 'homie';
      const venueName = meetingVenue?.name ?? 'the diner';

      // Drug-specific flavor for the opening line
      const drugLines: Record<string, string> = {
        ecstasy: "I know people in the scene. Clubs, raves — I got the connect.",
        cocaine: "I got a line on some product. Good shit, fair price.",
        marijuana: "I know where the good green is. Whenever you're ready.",
        ghb: "I know a chemist who can set us up. Just say the word.",
        ketamine: "I got a vet connect — clean supply. Let's talk.",
        benzos: "I know a doc who writes scripts, no questions. We can work something out.",
        steroids: "I got the juice connect — pharmacy grade. Let me know when you're ready.",
        rohypnol: "I got a connect down south. Smuggling ain't easy but the money's right.",
      };
      const drugLine = drugLines[drugFocus] ?? `I got the ${drugFocus} connect when you're ready.`;

      const firstMessage = `Yo ${playerName}, it's ${compName}. I'm at ${venueName}. Been sleeping rough, haven't eaten in days. But I got us something — ${drugLine} Help me get on my feet and I'll make it worth your while.`;
      await Q.sendMessage(companionId, 'player', playerId, 'player', firstMessage);
    } catch (err) {
      console.error(`[player-init] Companion first SMS failed:`, err);
    }
  }

  // ── 7. Extra connections for mid-level starts (AI dealers) ──
  const extraConns = options?.extraConnections ?? 0;
  if (extraConns > 0) {
    const { getNpcWorldTier: getNpcTier } = await import('../engine/tier-up.js');
    const allSuppliers = await Q.getSuppliersInCity(city, drugFocus);
    const usedIds = new Set(connectionId ? [connectionId] : []);
    for (let i = 0; i < extraConns && allSuppliers.length > 0; i++) {
      const available = allSuppliers.filter(s => !usedIds.has(s.id));
      if (available.length === 0) break;
      const supplier = available[Math.floor(Math.random() * available.length)];
      const extraNpcTier = await getNpcTier(supplier.id);
      const extraId = await Q.createConnection({
        player_id: playerId,
        drug_type: drugFocus as any,
        city,
        tier: extraNpcTier,
        reliability_score: 60,
        total_volume: 0,
        status: 'active',
        agent_id: supplier.id,
      });
      usedIds.add(extraId);
    }
  }

  // ── 8. Extra spots for mid-level starts (AI dealers) ──
  const extraSpotCount = options?.extraSpots ?? 0;
  if (extraSpotCount > 0) {
    const moreSpots = await Q.getPublicSpotsInCity(city, publicSpots.length + extraSpotCount);
    for (const spot of moreSpots.slice(publicSpots.length)) {
      await Q.discoverSpot(playerId, spot.id);
    }
  }

  return {
    connectionId,
    beeperId,
    companionId,
    spotsDiscovered: publicSpots.length + (options?.extraSpots ?? 0),
    factionCity: city,
    meetingVenueId: meetingVenue?.id ?? null,
    meetingVenueName: meetingVenue?.name ?? null,
  };
}

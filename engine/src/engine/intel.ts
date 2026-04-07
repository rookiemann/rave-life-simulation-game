/**
 * Intel Engine — The Ear.
 *
 * Handles discovery, generation, and expiry of street intelligence.
 * Intel scales with player progression (ring level), connections (standing),
 * and crew (scouts/companions).
 *
 * Five intel categories:
 *   drug_market       — price movements, supply/demand shifts
 *   asset_opportunity — properties, vehicles, seized asset auctions
 *   people_movement   — rival actions, crew availability, alliance shifts
 *   cop_activity      — patrols, investigations, warrants, raids
 *   event_intel       — raves, deal windows, power vacuums
 */

import { INTEL_TYPES, INTEL_DISCOVERY, CITIES } from '../config/game.js';
import type { RingLevel } from './ring.js';
import { meetsRingRequirement } from './ring.js';
import * as Q from '../db/queries.js';
import type { IntelCategory } from '../db/models.js';

const RING_ORDER: RingLevel[] = ['street', 'city', 'faction', 'cross_faction', 'source'];

// ── Discovery ───────────────────────────────────────────

interface DiscoveryContext {
  playerId: string;
  city: string;
  ring: RingLevel;
  standing: number;    // faction standing in this city (0-100)
  hasScoutCrew: boolean;
  hasCompanion: boolean;
}

/**
 * Calculate discovery chance for a given intel category.
 */
function getDiscoveryChance(ctx: DiscoveryContext, category: IntelCategory, baseChance: number): number {
  // Check if player's ring unlocks this category
  const requiredRing = INTEL_DISCOVERY.category_unlock[category];
  if (!meetsRingRequirement(ctx.ring, requiredRing)) return 0;

  let chance = baseChance;

  // Ring multiplier
  chance *= INTEL_DISCOVERY.ring_multiplier[ctx.ring] ?? 1.0;

  // Standing bonus
  chance += Math.floor(ctx.standing / 10) * INTEL_DISCOVERY.standing_bonus_per_10;

  // Crew scout bonus
  if (ctx.hasScoutCrew) chance += INTEL_DISCOVERY.crew_scout_bonus;

  // Companion bonus
  if (ctx.hasCompanion) chance += INTEL_DISCOVERY.companion_bonus;

  return Math.min(chance, INTEL_DISCOVERY.max_discovery_chance);
}

/**
 * Pick a random intel type from a category based on weights.
 */
function pickIntelType(category: string): { type: string; config: { weight: number; duration_ticks: number; base_chance: number } } | null {
  const types = INTEL_TYPES[category as keyof typeof INTEL_TYPES];
  if (!types) return null;

  const entries = Object.entries(types) as Array<[string, { weight: number; duration_ticks: number; base_chance: number }]>;
  const totalWeight = entries.reduce((sum, [, cfg]) => sum + cfg.weight, 0);
  let roll = Math.random() * totalWeight;

  for (const [type, config] of entries) {
    roll -= config.weight;
    if (roll <= 0) {
      return { type, config };
    }
  }

  // Fallback to first type
  if (entries.length === 0) return null;
  const [type, config] = entries[0];
  return { type, config };
}

// ── Intel Generation ────────────────────────────────────

interface GeneratedIntel {
  intel_category: IntelCategory;
  intel_type: string;
  city: string;
  title: string;
  detail: string | null;
  accuracy: number;
  modifier_value: number | null;
  duration_ticks: number;
  source_ring: string;
}

/**
 * Generate intel content for a given type and city.
 * Returns title, detail, accuracy, and modifiers.
 */
function generateIntelContent(category: IntelCategory, type: string, city: string, ring: RingLevel): GeneratedIntel {
  const ringIdx = Math.max(0, RING_ORDER.indexOf(ring));
  // Higher ring = better accuracy
  const accuracy = Math.min(0.95, 0.60 + ringIdx * 0.08 + Math.random() * 0.10);

  const cityLabel = CITIES.includes(city as any)
    ? city.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
    : city;

  const typeCfg = (INTEL_TYPES[category as keyof typeof INTEL_TYPES] as any)?.[type];
  const duration = typeCfg?.duration_ticks ?? 48;
  const requiredRing = INTEL_DISCOVERY.category_unlock[category] ?? 'street';

  // Generate contextual content based on type
  const content = getIntelContent(category, type, cityLabel);

  return {
    intel_category: category,
    intel_type: type,
    city,
    title: content.title,
    detail: content.detail,
    accuracy,
    modifier_value: content.modifier,
    duration_ticks: duration,
    source_ring: requiredRing,
  };
}

function getIntelContent(category: string, type: string, cityLabel: string): { title: string; detail: string | null; modifier: number | null } {
  switch (`${category}.${type}`) {
    // Drug market
    case 'drug_market.cheap_buy': {
      const drugs = ['ecstasy', 'cocaine', 'marijuana', 'ghb', 'ketamine'];
      const drug = drugs[Math.floor(Math.random() * drugs.length)];
      const discount = 10 + Math.floor(Math.random() * 16); // 10-25%
      return { title: `${drug} oversupplied in ${cityLabel}`, detail: `Word on the street: ${drug} is flooding ${cityLabel}. Prices dropping.`, modifier: -(discount / 100) };
    }
    case 'drug_market.hot_sell': {
      const drugs = ['ecstasy', 'cocaine', 'ghb', 'ketamine'];
      const drug = drugs[Math.floor(Math.random() * drugs.length)];
      const premium = 10 + Math.floor(Math.random() * 11); // 10-20%
      return { title: `${drug} demand spiking in ${cityLabel}`, detail: `Buyers looking for ${drug}. Supply is thin. Prices climbing.`, modifier: premium / 100 };
    }
    case 'drug_market.bulk_opportunity': {
      return { title: `Bulk deal available in ${cityLabel}`, detail: `Supplier sitting on too much product. Willing to move weight at discount. Double the usual max order.`, modifier: -0.15 };
    }

    // Asset opportunity
    case 'asset_opportunity.property_available': {
      const types = ['apartment', 'house', 'bar', 'nightclub'];
      const prop = types[Math.floor(Math.random() * types.length)];
      return { title: `${prop} available in ${cityLabel}`, detail: `Owner looking to unload a ${prop}. Could be a good deal if you move fast.`, modifier: null };
    }
    case 'asset_opportunity.vehicle_deal': {
      const cars = ['BMW', 'Mercedes', 'Porsche', 'speedboat'];
      const car = cars[Math.floor(Math.random() * cars.length)];
      const discount = 5 + Math.floor(Math.random() * 16); // 5-20%
      return { title: `${car} deal in ${cityLabel}`, detail: `Someone needs cash fast. ${car} going below market. ${discount}% under retail.`, modifier: -(discount / 100) };
    }
    case 'asset_opportunity.seized_asset_auction': {
      return { title: `Seized assets up for auction in ${cityLabel}`, detail: `Feds liquidating seized property. Deals to be had if you've got clean cash.`, modifier: -0.25 };
    }

    // People movement
    case 'people_movement.rival_expansion': {
      return { title: `New player moving into ${cityLabel}`, detail: `Someone's been buying up spots and making connections. Could be competition.`, modifier: null };
    }
    case 'people_movement.crew_available': {
      const roles = ['muscle', 'runner', 'lookout', 'money handler'];
      const role = roles[Math.floor(Math.random() * roles.length)];
      return { title: `Experienced ${role} looking for work in ${cityLabel}`, detail: `Former crew just got cut loose. Knows the area. Could be an asset.`, modifier: null };
    }
    case 'people_movement.alliance_shift': {
      return { title: `Power dynamics shifting in ${cityLabel}`, detail: `Word is some players are switching allegiances. Alliances breaking down.`, modifier: null };
    }
    case 'people_movement.snitch_rumor': {
      return { title: `Someone's talking in ${cityLabel}`, detail: `Rumor going around that someone close to operations is feeding info to the cops.`, modifier: null };
    }

    // Cop activity
    case 'cop_activity.patrol_increase': {
      return { title: `Increased police activity in ${cityLabel}`, detail: `More patrol cars spotted around known spots. Laying low might be smart.`, modifier: null };
    }
    case 'cop_activity.investigation_target': {
      return { title: `Cops building a case in ${cityLabel}`, detail: `Detectives have been asking questions. Someone's getting looked at hard.`, modifier: null };
    }
    case 'cop_activity.warrant_rumor': {
      return { title: `Warrants may be coming in ${cityLabel}`, detail: `Court activity suggests search warrants are being prepared. Watch your stash.`, modifier: null };
    }
    case 'cop_activity.raid_warning': {
      return { title: `Raid incoming in ${cityLabel}`, detail: `Word from someone inside: cops are gearing up for a sweep. Move product NOW.`, modifier: null };
    }

    // Event intel
    case 'event_intel.rave_upcoming': {
      return { title: `Rave event coming to ${cityLabel}`, detail: `Big party being organized. Demand for pills and GHB will spike. Get ready.`, modifier: 0.30 };
    }
    case 'event_intel.deal_window': {
      return { title: `Deal window opening in ${cityLabel}`, detail: `Market conditions are aligning. Good time to move or buy.`, modifier: null };
    }
    case 'event_intel.power_vacuum': {
      return { title: `Power vacuum in ${cityLabel}`, detail: `Major player went down. Territory up for grabs. Move fast or someone else will.`, modifier: null };
    }

    default:
      return { title: `Street intel from ${cityLabel}`, detail: null, modifier: null };
  }
}

// ── Public API ──────────────────────────────────────────

/**
 * Attempt to discover intel for a player in a given city.
 * Called per-tick. Returns the newly discovered intel ID, or null if nothing found.
 */
export async function attemptIntelDiscovery(ctx: DiscoveryContext): Promise<string | null> {
  // Check active intel limits
  const [totalActive, cityActive] = await Promise.all([
    Q.getActiveIntelCount(ctx.playerId),
    Q.getActiveIntelCount(ctx.playerId, ctx.city),
  ]);

  if (totalActive >= INTEL_DISCOVERY.max_active_total) return null;
  if (cityActive >= INTEL_DISCOVERY.max_active_per_city) return null;

  // Pick a random eligible category
  const categories = Object.keys(INTEL_DISCOVERY.category_unlock) as IntelCategory[];
  const eligible = categories.filter(cat => meetsRingRequirement(ctx.ring, INTEL_DISCOVERY.category_unlock[cat]));

  if (eligible.length === 0) return null;

  // Try each eligible category with its discovery chance
  const shuffled = eligible.sort(() => Math.random() - 0.5);

  for (const category of shuffled) {
    const picked = pickIntelType(category);
    if (!picked) continue;

    const chance = getDiscoveryChance(ctx, category, picked.config.base_chance);
    if (Math.random() > chance) continue;

    // Discovered! Generate and store
    const intel = generateIntelContent(category, picked.type, ctx.city, ctx.ring);
    const tickDurationMs = intel.duration_ticks * 30 * 1000; // 30s per tick
    const expiresAt = new Date(Date.now() + tickDurationMs);

    const id = await Q.createIntel({
      player_id: ctx.playerId,
      intel_category: intel.intel_category,
      intel_type: intel.intel_type,
      city: intel.city,
      title: intel.title,
      detail: intel.detail,
      data: null,
      source_ring: intel.source_ring,
      accuracy: intel.accuracy,
      modifier_value: intel.modifier_value,
      expires_at: expiresAt,
    });

    return id;
  }

  return null;
}

/**
 * Clean up expired intel. Called periodically by tick handler.
 */
export async function cleanExpiredIntel(): Promise<number> {
  return Q.expireOldIntel();
}

/**
 * Get all active intel for a player, optionally filtered by city.
 */
export async function getPlayerIntel(playerId: string, city?: string) {
  return city
    ? Q.getActiveIntelByCity(playerId, city)
    : Q.getActiveIntel(playerId);
}

/**
 * Venue Harassment — competing dealers attack player-owned venues.
 * Called every 30 ticks (~15 min).
 *
 * Attack types:
 *   bribe_inspector: +10% closure risk next week
 *   scare_customers: -20% revenue next week
 *   trash_venue: -30% revenue, +5 heat to owner
 *   poach_manager: venue manager loyalty -15
 *
 * Counter-mechanics (check from venue/player data):
 *   security_hired: -50% harassment chance
 *   mob_protection: -70% harassment chance (if org tribute paid)
 *   high_rep: -30% if player rep > 50
 */

import * as Q from '../db/queries.js';
import { VENUE_CONFIG } from '../config/economy.js';
import type { Venue, Agent } from '../db/models.js';
import { getConnectionBetween } from '../db/connection-queries.js';
import { query as rawQuery } from '../db/sqlite.js';
import { hasGirlfriendAbility } from '../engine/girlfriend.js';
import { createMemory } from '../services/memory-service.js';
import { generateWitnesses } from '../engine/witnesses.js';
import { simLogger } from '../sim/sim-logger.js';

const HARASSMENT_BASE_CHANCE = 0.05; // 5% base per rival contributing
const HOSTILITY_THRESHOLD = 30;
const REP_THRESHOLD = 50;

// Rival pressure cap — only this many rivals contribute to the roll.
// Beyond this, extra rivals don't increase harassment chance.
// Prevents guaranteed harassment in late-game with 100+ hostile NPCs.
const MAX_CONTRIBUTING_RIVALS = 8;
// Hard ceiling on harassment probability before counter-mechanics
const MAX_HARASSMENT_CHANCE = 0.35; // 35% max even with 8+ hostile rivals

// Counter-mechanic reduction factors
const SECURITY_REDUCTION = 0.50;
const MOB_PROTECTION_REDUCTION = 0.70;
const HIGH_REP_REDUCTION = 0.30;

type HarassmentType = 'bribe_inspector' | 'scare_customers' | 'trash_venue' | 'poach_manager';

const HARASSMENT_WEIGHTS: Array<{ type: HarassmentType; weight: number }> = [
  { type: 'bribe_inspector', weight: 30 },
  { type: 'scare_customers', weight: 35 },
  { type: 'trash_venue', weight: 20 },
  { type: 'poach_manager', weight: 15 },
];

const HARASSMENT_MESSAGES: Record<HarassmentType, string[]> = {
  bribe_inspector: [
    'Heard the health inspector got a little envelope about your spot. Watch yourself.',
    'Somebody\'s talking to code enforcement about your place. Might wanna check on that.',
  ],
  scare_customers: [
    'Word on the street — somebody\'s been warning people away from your venue.',
    'Customers been saying they got hassled outside your place. Business might slow down.',
  ],
  trash_venue: [
    'Your spot got hit last night. Broken windows, graffiti — somebody sent a message.',
    'Somebody trashed your place. This ain\'t random — you got enemies.',
  ],
  poach_manager: [
    'Your manager\'s been getting offers from another crew. Keep an eye on loyalty.',
    'Heard someone\'s trying to flip your people. Better show some appreciation.',
  ],
};

function pickHarassmentType(): HarassmentType {
  const totalWeight = HARASSMENT_WEIGHTS.reduce((s, w) => s + w.weight, 0);
  let roll = Math.random() * totalWeight;
  for (const entry of HARASSMENT_WEIGHTS) {
    roll -= entry.weight;
    if (roll <= 0) return entry.type;
  }
  return 'scare_customers';
}

/**
 * Main tick handler — process venue harassment for all player-owned venues.
 */
export async function processVenueHarassment(): Promise<void> {
  const harassLog: { attacks: number; successes: number; events: string[] } = { attacks: 0, successes: 0, events: [] };

  // Batch fetch all active venues and crime bosses (who enforce tribute/territory)
  const [allVenues, allRivals] = await Promise.all([
    Q.getAllActiveVenues(),
    Q.getAgentsByType('crime_boss'),
  ]);

  // Filter to player-owned venues only
  const playerVenues = allVenues.filter(v => v.player_id);
  if (playerVenues.length === 0) {
    console.log(`[venue-harass] 0 player-owned venues, skipped`);
    return;
  }

  // Group rivals by city for fast lookup
  const rivalsByCity = new Map<string, Agent[]>();
  for (const r of allRivals) {
    if (!r.city) continue;
    const arr = rivalsByCity.get(r.city);
    if (arr) arr.push(r);
    else rivalsByCity.set(r.city, [r]);
  }

  // Collect unique player IDs to batch-fetch player data
  const ownerIds = [...new Set(playerVenues.map(v => v.player_id!))];
  const ownerMap = new Map<string, any>();
  for (const pid of ownerIds) {
    const player = await Q.getPlayer(pid);
    if (player) ownerMap.set(pid, player);
  }

  for (const venue of playerVenues) {
    const cityRivals = rivalsByCity.get(venue.city) ?? [];
    // Filter to hostile rivals
    const hostileRivals = cityRivals.filter(r => {
      // Use agent_state for hostility if available, fallback to heat as proxy
      const hostility = r.heat ?? 0; // rival's heat acts as aggression proxy
      return hostility > HOSTILITY_THRESHOLD;
    });

    if (hostileRivals.length === 0) continue;

    const owner = ownerMap.get(venue.player_id!);
    if (!owner || !owner.is_alive) continue;

    // Calculate counter-mechanic reductions
    let chanceReduction = 0;

    // Security hired check (stored in venue data or harassment_level context)
    // A venue with low harassment is more secure
    if (venue.harassment_level > 50) {
      // High harassment = they know about it, taking precautions
      chanceReduction += SECURITY_REDUCTION * 0.3; // partial security benefit
    }

    // Mob protection: venue belongs to an org
    if (venue.org_id) {
      chanceReduction += MOB_PROTECTION_REDUCTION;
    }

    // High rep reduction
    if ((owner.street_reputation ?? 0) > REP_THRESHOLD) {
      chanceReduction += HIGH_REP_REDUCTION;
    }

    // GAP 8: Manager connection reduces harassment
    try {
      const venueStaff = await rawQuery<any>(
        'SELECT id FROM agents WHERE venue_id = ? AND status = "active" AND JSON_EXTRACT(agent_state, \'$.connection_tier_value\') >= 4',
        [venue.id]
      );
      for (const staff of venueStaff) {
        const mgrConn = await getConnectionBetween(owner.id, staff.id);
        if (mgrConn && mgrConn.trust_score >= 30) {
          chanceReduction += 0.40; // manager connection = 40% harassment reduction
          break;
        }
      }
    } catch { /* non-critical */ }

    // Girlfriend ability: harassment_reduction (kingpin_daughter — 60% reduction)
    try {
      if (await hasGirlfriendAbility(owner.id, 'harassment_reduction')) {
        chanceReduction += 0.60;
      }
    } catch { /* non-critical */ }

    // Single consolidated roll — rival pressure capped to prevent guaranteed harassment late-game.
    // With 100+ hostile rivals, uncapped independent 5% rolls = near-certain harassment every tick.
    const contributingRivals = Math.min(hostileRivals.length, MAX_CONTRIBUTING_RIVALS);
    const rawChance = HARASSMENT_BASE_CHANCE * contributingRivals;
    const cappedChance = Math.min(rawChance, MAX_HARASSMENT_CHANCE);
    const effectiveChance = Math.max(0.005, cappedChance * (1 - chanceReduction));

    if (Math.random() >= effectiveChance) continue;

    // Pick the attacking rival (random from hostile pool — not just the capped set)
    const rival = hostileRivals[Math.floor(Math.random() * hostileRivals.length)];

    // Harassment happens!
    const attackType = pickHarassmentType();
    const config = VENUE_CONFIG.harassment_types[attackType];

    harassLog.attacks++;
    // Apply harassment effects
    const newHarassment = Math.min(100, venue.harassment_level + config.harassment);
    await Q.updateVenue(venue.id, { harassment_level: newHarassment } as any);
    harassLog.successes++;
    const revPenalty = (config as any).revenue_penalty ? `${Math.round((config as any).revenue_penalty * 100)}% revenue penalty` : 'no revenue penalty';
    harassLog.events.push(`${attackType.replace(/_/g, ' ')} on ${venue.name} in ${venue.city} (${revPenalty})`);

    // Heat to owner from trash_venue
    if (config.heat > 0) {
      await Q.adjustHeat(owner.id, config.heat);
    }

    // Poach manager — reduce manager loyalty
    if (attackType === 'poach_manager' && venue.manager_id) {
      const manager = await Q.getAgent(venue.manager_id);
      if (manager) {
        const newLoyalty = Math.max(0, manager.loyalty_to_player - (config as any).loyalty_hit);
        await Q.updateAgent(manager.id, { loyalty_to_player: newLoyalty });
      }
    }

    // Send SMS warning
    const messages = HARASSMENT_MESSAGES[attackType];
    const msg = messages[Math.floor(Math.random() * messages.length)];
    try {
      await Q.sendMessage(rival.id, 'agent', owner.id, 'player', msg);
    } catch { /* best effort */ }

    // Create intel entry
    try {
      await Q.createIntel({
        player_id: owner.id,
        intel_category: 'market_prices' as any,
        intel_type: 'venue_harassment',
        city: venue.city,
        title: `${venue.name} targeted: ${attackType.replace(/_/g, ' ')}`,
        detail: `Your venue "${venue.name}" was hit. Type: ${attackType.replace(/_/g, ' ')}. Harassment level now at ${newHarassment}.`,
        data: JSON.stringify({
          venue_id: venue.id,
          attack_type: attackType,
          rival_id: rival.id,
          harassment_level: newHarassment,
          revenue_penalty: (config as any).revenue_penalty ?? 0,
        }),
        source_ring: 'street',
        accuracy: 70 + Math.round(Math.random() * 20),
        modifier_value: (config as any).revenue_penalty ? -((config as any).revenue_penalty * 100) : null,
        expires_at: new Date(Date.now() + 7 * 24 * 3600_000),
      });
    } catch { /* best effort */ }

    // GAP 5: Rival agent remembers the attack
    try {
      await createMemory({
        entityId: rival.id,
        entityType: 'agent',
        targetId: owner.id,
        eventType: 'venue_harassment_committed',
        content: `Harassed ${venue.name} (${attackType.replace(/_/g, ' ')}). Asserting territory over a player's business.`,
        emotionalWeight: 'positive',
        importance: 4,
        city: venue.city,
      });
    } catch { /* non-critical */ }

    // Harassment draws attention — add heat to venue owner
    try {
      await Q.adjustHeat(owner.id, 1, venue.city);
    } catch { /* non-critical */ }

    // Generate witnesses to the venue harassment
    try {
      await generateWitnesses('venue_harassment', venue.id, owner.id, venue.city);
    } catch { /* non-critical */ }
  }

  // Summary log
  if (harassLog.attacks > 0) {
    console.log(`[venue-harass] ${harassLog.attacks} attacks (${harassLog.successes} succeeded): ${harassLog.events.join('; ')}`);
    try {
      simLogger.tickCounters.venueHarassments += harassLog.attacks;
      for (const evt of harassLog.events) {
        simLogger.logVenue({ type: 'harassment', harassmentType: evt });
      }
    } catch {}
  } else {
    console.log(`[venue-harass] 0 attacks on ${playerVenues.length} player venues, ${allRivals.length} rivals checked`);
  }
}

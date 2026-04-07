/**
 * Info Bridge — maps game events to information objects for propagation.
 *
 * When events fire in the game world, this module creates InfoObjects
 * that propagate through the connection graph via info-propagation.ts.
 *
 * This is the "event → gossip" pipeline: an arrest in NYC becomes
 * firsthand knowledge for the arresting cop, secondhand for their
 * snitch network, hearsay for connected dealers, and a vague rumor
 * for players three hops away.
 */

import {
  infoFromArrest,
  infoFromRaid,
  infoFromDeal,
  infoFromTerritoryShift,
  infoFromPriceChange,
  infoFromSnitchActivity,
  infoFromPowerVacuum,
  infoFromBetrayalPlanned,
  infoFromProximity,
} from '../engine/info-propagation.js';

/**
 * Convert a game event into an information object for propagation.
 * Not every event creates info — only significant ones worth gossiping about.
 */
export async function eventToInfo(
  eventType: string,
  payload: Record<string, any>,
): Promise<void> {
  const city = payload.city ?? '';
  let propagated = false;
  let infoType = '';

  switch (eventType) {
    // ── Arrests & Law Enforcement ──────────────────
    case 'arrest':
    case 'arrest.executed': {
      const copId = payload.cop_id ?? payload.agent_id;
      const targetId = payload.target_id ?? payload.player_id;
      if (copId && targetId && city) {
        infoFromArrest(copId, targetId, city, payload.target_name);
        propagated = true; infoType = 'arrest';
      }
      break;
    }

    case 'production.raided': {
      const copId = payload.cop_id ?? 'system';
      if (city) {
        infoFromRaid(copId, payload.spot_id ?? '', city);
        propagated = true; infoType = 'raid';
      }
      break;
    }

    case 'shipment.intercepted': {
      if (city) {
        infoFromProximity(
          payload.cop_id ?? 'system', 'agent', city,
          'cop_activity', 'patrol_increase',
          `Shipment intercepted in ${city}`,
          `A shipment was intercepted by law enforcement. Cops are watching the routes.`,
          { ttlMs: 30 * 60 * 1000 },
        );
      }
      break;
    }

    // ── Drug Deals ────────────────────────────────
    case 'transaction.routine': {
      // Only large deals create info (small buys/sells aren't noteworthy)
      const quantity = payload.quantity ?? 0;
      if (quantity >= 20 && city) {
        const dealerId = payload.player_id ?? payload.dealer_id;
        if (dealerId) {
          infoFromDeal(dealerId, 'player', city, payload.drug_type ?? 'unknown', quantity);
          propagated = true; infoType = 'large_deal';
        }
      }
      break;
    }

    // ── Territory & Rivalry ───────────────────────
    case 'interaction.turf_war': {
      if (city && payload.agent_a_id) {
        infoFromTerritoryShift(payload.agent_a_id, city, 'got into a territorial conflict');
      }
      break;
    }

    case 'interaction.territory_conceded': {
      if (city && payload.winner_id) {
        infoFromTerritoryShift(payload.winner_id, city, 'took over new territory');
      }
      break;
    }

    case 'cascade.territory_vacuum': {
      if (city) {
        infoFromPowerVacuum(payload.agent_id ?? 'system', city, 'A major player went down');
      }
      break;
    }

    case 'rival.territorial': {
      if (city && payload.agent_id) {
        infoFromTerritoryShift(payload.agent_id, city, payload.action ?? 'made a move');
      }
      break;
    }

    // ── Snitching & Betrayal ─────────────────────
    case 'snitched_on':
    case 'snitch.flip': {
      const snitchId = payload.snitch_id;
      if (snitchId && city) {
        infoFromSnitchActivity(snitchId, city, payload.target_id);
      }
      break;
    }

    case 'interaction.betrayal_planned': {
      if (city && payload.agent_id) {
        infoFromBetrayalPlanned(payload.agent_id, city);
      }
      break;
    }

    case 'interaction.false_intel': {
      // False intel already propagates through cop→snitch channel
      break;
    }

    // ── Crew Events ──────────────────────────────
    case 'crew.flip':
    case 'crew_flipped': {
      if (city) {
        infoFromProximity(
          payload.crew_id ?? 'system', 'agent', city,
          'people_movement', 'alliance_shift',
          `Crew member flipped in ${city}`,
          `Someone's crew turned on them. Loyalty isn't what it used to be.`,
          { subjectId: payload.player_id, ttlMs: 45 * 60 * 1000 },
        );
      }
      break;
    }

    case 'crew.ghosted': {
      if (city) {
        infoFromProximity(
          payload.crew_id ?? 'system', 'agent', city,
          'people_movement', 'alliance_shift',
          `Someone's crew member disappeared in ${city}`,
          `A crew member vanished. Word is they skipped town.`,
          { ttlMs: 20 * 60 * 1000 },
        );
      }
      break;
    }

    // ── Hits ─────────────────────────────────────
    case 'hit.ordered': {
      // Only the orderer and hitman know — doesn't propagate widely
      // (handled by interaction engine memories)
      break;
    }

    case 'hit.resolved': {
      if (city && payload.success) {
        infoFromProximity(
          payload.hitman_id ?? 'system', 'agent', city,
          'people_movement', 'rival_expansion',
          `Someone was hit in ${city}`,
          `Word is someone got taken out. The streets are talking.`,
          { subjectId: payload.target_id, ttlMs: 90 * 60 * 1000 },
        );
      }
      break;
    }

    // ── Supply Chain ─────────────────────────────
    case 'supply.disrupted': {
      if (city) {
        infoFromPriceChange(
          payload.supplier_id ?? 'system', 'agent', city,
          payload.drug_type ?? 'drugs', 'up', 15,
        );
      }
      break;
    }

    case 'supply.restored': {
      if (city) {
        infoFromPriceChange(
          payload.supplier_id ?? 'system', 'agent', city,
          payload.drug_type ?? 'drugs', 'down', 10,
        );
      }
      break;
    }

    // ── Interaction Engine Outcomes ──────────────
    case 'interaction.deal_completed': {
      if (city && payload.supplier_id) {
        infoFromDeal(payload.supplier_id, 'agent', city, payload.drug_type ?? 'drugs', 50);
      }
      break;
    }

    case 'interaction.intel_exchanged': {
      // Cop-snitch intel exchange — creates cop_activity ripple
      if (city && payload.cop_id) {
        infoFromProximity(
          payload.cop_id, 'agent', city,
          'cop_activity', 'investigation_target',
          `Cops gathering intel in ${city}`,
          `Detectives have been asking questions and paying for information.`,
          { ttlMs: 30 * 60 * 1000 },
        );
      }
      break;
    }

    case 'interaction.contract_accepted': {
      // Contract info stays tight — only through hitman's connections
      break;
    }

    // ── Venue & Asset Events ─────────────────────
    case 'venue.acquired': {
      if (city) {
        infoFromProximity(
          payload.player_id ?? 'system', 'player', city,
          'asset_opportunity', 'property_available',
          `Property changed hands in ${city}`,
          `A venue was just acquired. New ownership might mean new opportunities.`,
          { ttlMs: 60 * 60 * 1000 },
        );
      }
      break;
    }

    // ── Travel ───────────────────────────────────
    case 'travel.arrival': {
      // Player arriving in a new city — people_movement intel for locals
      if (city && payload.player_id) {
        infoFromProximity(
          payload.player_id, 'player', city,
          'people_movement', 'rival_expansion',
          `New face in ${city}`,
          `Someone new just rolled into town. Could be competition.`,
          { subjectId: payload.player_id, ttlMs: 30 * 60 * 1000 },
        );
      }
      break;
    }

    default:
      // Most events don't generate propagating info
      break;
  }

  if (propagated) {
    console.log(`[info-bridge] propagated ${infoType} from ${eventType} in ${city || 'unknown'}`);
  }
}

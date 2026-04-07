/**
 * Crew Drama Tick — generates drama events for crew members.
 *
 * Runs every 60 ticks (~30 min). Per crew member: 3-5% chance of a drama event.
 * Events expire after 48h with worst-case default if not resolved.
 * Phase 4: D18
 */

import * as Q from '../db/queries.js';
import { randomUUID } from 'crypto';
import { execute, query as rawQuery } from '../db/sqlite.js';
import type { CrewEventType } from '../db/models.js';

// ── Config ───────────────────────────────────────────────

const CREW_DRAMA = {
  base_chance: 0.04,  // 4% per crew member per tick
  expiry_hours: 48,   // events expire in 48h
  max_pending_per_player: 3,  // don't spam
};

// Event weights (higher = more common)
const EVENT_WEIGHTS: { type: CrewEventType; weight: number }[] = [
  { type: 'cousin_wants_in', weight: 15 },
  { type: 'spotted_with_cops', weight: 12 },
  { type: 'wants_promotion', weight: 15 },
  { type: 'personal_arrest', weight: 10 },
  { type: 'side_hustle', weight: 15 },
  { type: 'beef_with_other_crew', weight: 10 },
  { type: 'family_emergency', weight: 13 },
  { type: 'wants_out', weight: 10 },
];

const TOTAL_WEIGHT = EVENT_WEIGHTS.reduce((s, e) => s + e.weight, 0);

// SMS notifications per event type
const EVENT_SMS: Record<CrewEventType, string[]> = {
  cousin_wants_in: [
    'Boss, my cousin needs work. He\'s solid — been moving weight in {city} for years. Can I bring him in?',
    'Yo, my cousin\'s looking for a crew. Says he knows the streets. Your call.',
  ],
  spotted_with_cops: [
    'Boss... I saw {name} talking to some dude who looked real badge-like. Could be nothing. Could be everything.',
    'Heads up — {name} was spotted near the precinct. Might want to look into that.',
  ],
  wants_promotion: [
    '{name} is asking for a bigger role. Says they\'ve earned it. Lieutenant, more responsibility, more pay.',
    '{name} wants to step up. More authority, more cash. What do you think?',
  ],
  personal_arrest: [
    'Bad news — {name} got picked up. Possession charge. Bail is $2K. They\'re sitting in county.',
    '{name} is locked up. Got caught dirty. They need bail money or they\'re gonna sit.',
  ],
  side_hustle: [
    'I think {name} is skimming. Numbers don\'t add up on the last few runs.',
    'Heads up boss — {name} might be running a little something on the side. Your product, their pocket.',
  ],
  beef_with_other_crew: [
    '{name} and {other} are beefing hard. Almost came to blows. You need to step in.',
    'Your crew is fighting. {name} and {other} can\'t be in the same room. Handle it.',
  ],
  family_emergency: [
    '{name}\'s mom is in the hospital. They\'re asking for time off. What should I tell them?',
    '{name} just got some bad family news. They need a few days. Your call, boss.',
  ],
  wants_out: [
    '{name} says they\'re done. Wants out of the life. You gonna let them walk?',
    '{name} is talking about leaving. Says the heat is too much. Talk to them?',
  ],
};

function pickWeightedEvent(): CrewEventType {
  let roll = Math.random() * TOTAL_WEIGHT;
  for (const entry of EVENT_WEIGHTS) {
    roll -= entry.weight;
    if (roll <= 0) return entry.type;
  }
  return EVENT_WEIGHTS[0].type;
}

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export async function processCrewDrama(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let eventsCreated = 0;
  let expired = 0;

  // Expire old events first
  const now = new Date();
  const expiredRows = await rawQuery<{ id: string; player_id: string; agent_id: string; event_type: string }>(
    `SELECT id, player_id, agent_id, event_type FROM crew_events WHERE status = 'pending' AND expires_at < ?`,
    [now]
  );
  for (const row of expiredRows) {
    await execute(
      `UPDATE crew_events SET status = 'expired', resolved_choice = 'expired_default' WHERE id = ?`,
      [row.id]
    );
    // Apply worst-case default for expired events
    await applyExpiredDefault(row.player_id, row.agent_id, row.event_type as CrewEventType);
    expired++;
  }

  for (const p of players) {
    if (p.status === 'in_jail' || p.status === 'in_prison' || p.status === 'dead') continue;

    const crew = await Q.getCrew(p.id);
    if (crew.length === 0) continue;

    // Check pending event count
    const pendingRows = await rawQuery<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM crew_events WHERE player_id = ? AND status = 'pending'`,
      [p.id]
    );
    const pendingCount = pendingRows[0]?.cnt ?? 0;
    if (pendingCount >= CREW_DRAMA.max_pending_per_player) continue;

    for (const cm of crew) {
      if (Math.random() >= CREW_DRAMA.base_chance) continue;

      const eventType = pickWeightedEvent();
      const eventId = randomUUID();
      const expiresAt = new Date(Date.now() + CREW_DRAMA.expiry_hours * 3600_000);

      // Build event data
      const agent = await Q.getAgent(cm.agent_id);
      const agentName = agent?.name ?? 'Your crew member';

      // For beef events, pick another crew member
      let otherName = 'another crew member';
      if (eventType === 'beef_with_other_crew' && crew.length >= 2) {
        const other = crew.find(c => c.agent_id !== cm.agent_id);
        if (other) {
          const otherAgent = await Q.getAgent(other.agent_id);
          otherName = otherAgent?.name ?? 'another crew member';
        }
      }

      const eventData = {
        crew_member_name: agentName,
        crew_member_id: cm.agent_id,
        loyalty: cm.loyalty,
        other_name: otherName,
      };

      await execute(
        `INSERT INTO crew_events (id, player_id, agent_id, event_type, event_data, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, 'pending', datetime('now'), ?)`,
        [eventId, p.id, cm.agent_id, eventType, JSON.stringify(eventData), expiresAt]
      );

      // Send SMS notification
      const templates = EVENT_SMS[eventType] ?? [];
      if (templates.length > 0 && p.companion_id) {
        const sms = pick(templates)
          .replace('{name}', agentName)
          .replace('{other}', otherName)
          .replace('{city}', p.city ?? 'the city');
        try {
          await Q.sendMessage(p.companion_id, 'agent', p.id, 'player', sms);
        } catch { /* non-critical */ }
      }

      eventsCreated++;
      break; // Max 1 event per player per tick
    }
  }

  if (eventsCreated > 0 || expired > 0) {
    console.log(`[crew-drama] ${eventsCreated} events created, ${expired} expired.`);
    try {
      const { simLogger } = await import('../sim/sim-logger.js');
      simLogger.tickCounters.crewDramaEvents += eventsCreated;
    } catch {}
  }
}

async function applyExpiredDefault(playerId: string, agentId: string, eventType: CrewEventType): Promise<void> {
  try {
    const cm = await Q.getCrewMemberByAgent(agentId);
    if (!cm) return;

    switch (eventType) {
      case 'cousin_wants_in':
        // Default: refuse → -3 loyalty
        await Q.updateCrewMember(cm.id, { loyalty: Math.max(0, cm.loyalty - 3) });
        break;
      case 'spotted_with_cops':
        // Default: ignore → 10% chance they're a real informant
        if (Math.random() < 0.10) {
          // Feed cops case strength
          try {
            const cops = await Q.getAgentsByArchetypeInCity('cop', (await Q.getPlayer(playerId))?.city ?? '');
            if (cops.length > 0) {
              const copState = cops[0].agent_state ? JSON.parse(cops[0].agent_state) : {};
              if (copState.active_case_target === playerId) {
                copState.case_strength = Math.min(100, (copState.case_strength ?? 0) + 5);
                await Q.updateAgentState(cops[0].id, copState);
              }
            }
          } catch { /* non-critical */ }
        }
        break;
      case 'wants_promotion':
        // Default: refuse → -3 loyalty (was -8, too punishing for unresolvable events)
        await Q.updateCrewMember(cm.id, { loyalty: Math.max(0, cm.loyalty - 3) });
        break;
      case 'personal_arrest':
        // Default: abandon → -8 loyalty (was -20, single event shouldn't destroy crew)
        await Q.updateCrewMember(cm.id, { loyalty: Math.max(0, cm.loyalty - 8) });
        break;
      case 'side_hustle':
        // Default: ignore → ongoing 5% revenue loss (mark in crew state)
        break;
      case 'beef_with_other_crew':
        // Default: unresolved → both lose loyalty
        await Q.updateCrewMember(cm.id, { loyalty: Math.max(0, cm.loyalty - 5) });
        break;
      case 'family_emergency':
        // Default: refuse → -5 loyalty
        await Q.updateCrewMember(cm.id, { loyalty: Math.max(0, cm.loyalty - 5) });
        break;
      case 'wants_out':
        // Default: they leave
        await Q.removeCrewMember(cm.id);
        break;
    }
  } catch { /* non-critical */ }
}

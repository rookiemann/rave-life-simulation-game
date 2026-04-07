/**
 * Girlfriend Danger Events Tick — generates danger events for girlfriends.
 *
 * Runs every 60 ticks (~30 min). Checks all active girlfriend relationships.
 * Phase 4: D6
 */

import * as Q from '../db/queries.js';
import { randomUUID } from 'crypto';
import { execute, query as rawQuery } from '../db/sqlite.js';
import type { GirlfriendEventType } from '../db/models.js';
import { ARCHETYPE_DANGER_EVENTS } from '../config/girlfriend.js';
import type { GirlfriendArchetype } from '../config/girlfriend.js';

// ── Config ───────────────────────────────────────────────

const GF_DANGER = {
  expiry_hours: 48,
  max_pending_per_player: 2,
};

// Event specs: chance is per-tick for eligible GFs
const GF_EVENTS: {
  type: GirlfriendEventType;
  chance: number;
  condition: (p: any, gf: any, rel: any) => boolean;
}[] = [
  {
    type: 'jealous_ex',
    chance: 0.03,
    condition: (_p, gf) => {
      const arch = gf?.archetype ?? '';
      return ['socialite', 'model', 'heiress'].includes(arch);
    },
  },
  {
    type: 'rival_targeting',
    chance: 0.02,
    condition: (p) => (p.heat ?? 0) >= 40,
  },
  {
    type: 'gf_arrested',
    chance: 0.03,
    condition: (p, _gf, rel) => {
      return (p.heat ?? 0) > 40 && (rel?.mission === 'sell' || rel?.mission === 'delivery');
    },
  },
  {
    type: 'stash_theft',
    chance: 0.01,
    condition: (p, _gf, rel) => {
      return (rel?.loyalty ?? 100) < 40 && (p.addiction_level ?? 0) > 50;
    },
  },
  {
    type: 'pregnancy_scare',
    chance: 0.005,
    condition: () => true, // any archetype
  },
  {
    type: 'followed_home',
    chance: 0.02,
    condition: (p) => (p.heat ?? 0) >= 30,
  },
];

const GF_EVENT_SMS: Partial<Record<GirlfriendEventType, string[]>> = {
  jealous_ex: [
    'Boss, {name}\'s ex showed up at the spot making a scene. This could draw attention.',
    '{name} just called freaking out. Her ex is outside threatening people.',
  ],
  rival_targeting: [
    'Shit boss — someone grabbed {name}. They\'re sending a message. Check your phone.',
    'We got a problem. Someone snatched {name}. They want to talk terms.',
  ],
  gf_arrested: [
    '{name} got picked up by the police. She had product on her. This is bad.',
    'Bad news — {name} is in custody. They caught her holding.',
  ],
  stash_theft: [
    'Boss... I think {name} has been in the stash. Numbers are short.',
    'Something\'s missing from the stash. {name} has been acting strange.',
  ],
  pregnancy_scare: [
    '{name} says she needs to talk. Says it\'s important. Private.',
    '{name} called. Sounds scared. Says it\'s personal.',
  ],
  followed_home: [
    'I think {name} was followed to the safe house. Saw an unmarked car.',
    'Heads up — {name} might have led someone to our spot. Be careful.',
  ],
};

// SMS templates for archetype-specific danger events
const ARCHETYPE_EVENT_SMS: Partial<Record<GirlfriendEventType, string[]>> = {
  father_discovers: [
    '{name}\'s father found out about you. She\'s in deep trouble.',
    'Bad news — {name}\'s dad knows everything. Heat is coming.',
  ],
  cartel_kidnap: [
    '{name} was grabbed by rivals. They want ransom. This is serious.',
    'Someone snatched {name}. Cartel rivals are sending a message.',
  ],
  dea_surveillance: [
    'DEA photographed you with {name}. Federal heat spike incoming.',
    '{name} was tailed by feds. They got photos of you two together.',
  ],
  cartel_war: [
    '{name} is caught in a corridor war. Rival boss made a move.',
    'Things are heating up — {name}\'s family is under attack from a rival.',
  ],
  father_demands: [
    '{name}\'s father is demanding a favor. You can\'t say no to him.',
    'The kingpin wants something from you. {name} says you have to do it.',
  ],
  org_war_target: [
    'A rival org is targeting you to get at {name}\'s father. Watch your back.',
    'You\'re being hunted — rival org wants to hurt {name}\'s dad through you.',
  ],
  dea_chemical_watch: [
    'DEA flagged precursor purchases linked to {name}\'s dad. Production heat spike.',
    '{name} says the feds are watching the lab supply chain. Be careful.',
  ],
  animal_rights_investigation: [
    'Animal rights people are investigating {name}\'s dad\'s clinic. Vet supply is frozen.',
    '{name} called — investigators are at her dad\'s clinic. Ketamine supply is disrupted.',
  ],
  medical_board_audit: [
    'Medical board is auditing {name}\'s father. Script supply is frozen.',
    '{name} says her dad is under investigation. No more scripts for a while.',
  ],
  bar_association_scrutiny: [
    'Bar association is looking into {name}\'s father. Conflict of interest.',
    '{name}\'s dad\'s firm is under scrutiny. His legal help may be compromised.',
  ],
};

function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export async function processGirlfriendDangerEvents(): Promise<void> {
  const players = await Q.getAlivePlayers();
  let eventsCreated = 0;
  let expired = 0;

  // Expire old events
  const now = new Date();
  const expiredRows = await rawQuery<{ id: string; player_id: string; agent_id: string; event_type: string }>(
    `SELECT id, player_id, agent_id, event_type FROM girlfriend_events WHERE status = 'pending' AND expires_at < ?`,
    [now]
  );
  for (const row of expiredRows) {
    await execute(
      `UPDATE girlfriend_events SET status = 'expired', resolved_choice = 'expired_default' WHERE id = ?`,
      [row.id]
    );
    await applyGFExpiredDefault(row.player_id, row.agent_id, row.event_type as GirlfriendEventType);
    expired++;
  }

  for (const p of players) {
    if (p.status === 'in_jail' || p.status === 'in_prison' || p.status === 'dead') continue;

    // Check pending event count
    const pendingRows = await rawQuery<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM girlfriend_events WHERE player_id = ? AND status = 'pending'`,
      [p.id]
    );
    if ((pendingRows[0]?.cnt ?? 0) >= GF_DANGER.max_pending_per_player) continue;

    // Get girlfriend relationships
    let gfRels: any[];
    try {
      gfRels = await rawQuery<any>(
        `SELECT gr.*, a.name as gf_name, a.agent_state
         FROM player_girlfriends gr
         JOIN agents a ON a.id = gr.agent_id
         WHERE gr.player_id = ? AND gr.status = 'active'`,
        [p.id]
      );
    } catch { continue; }

    for (const rel of gfRels) {
      const gfState = rel.agent_state ? (typeof rel.agent_state === 'string' ? JSON.parse(rel.agent_state) : rel.agent_state) : {};
      let eventFired = false;

      // ── Base 6 events ──
      for (const spec of GF_EVENTS) {
        if (eventFired) break;
        if (!spec.condition(p, gfState, rel)) continue;
        if (Math.random() >= spec.chance) continue;

        const eventId = randomUUID();
        const expiresAt = new Date(Date.now() + GF_DANGER.expiry_hours * 3600_000);
        const gfName = rel.gf_name ?? 'Your girlfriend';

        const eventData = {
          girlfriend_name: gfName,
          girlfriend_id: rel.agent_id,
          loyalty: rel.loyalty,
          archetype: gfState.archetype ?? 'unknown',
          player_heat: p.heat,
        };

        await execute(
          `INSERT INTO girlfriend_events (id, player_id, agent_id, event_type, event_data, status, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, 'pending', datetime('now'), ?)`,
          [eventId, p.id, rel.agent_id, spec.type, JSON.stringify(eventData), expiresAt]
        );

        // SMS notification
        const templates = GF_EVENT_SMS[spec.type] ?? [];
        if (templates.length > 0 && p.companion_id) {
          const sms = pick(templates).replace('{name}', gfName);
          try {
            await Q.sendMessage(p.companion_id, 'agent', p.id, 'player', sms);
          } catch { /* non-critical */ }
        }

        // Traumatic drift for both parties
        try {
          const { traumaticDrift } = await import('../engine/trait-drift.js');
          await traumaticDrift(rel.agent_id, 'betrayal', 'toward_extreme');
        } catch { /* non-critical */ }

        eventsCreated++;
        eventFired = true;
      }

      // ── Archetype-specific danger events ──
      if (!eventFired) {
        const archetype = (gfState.archetype ?? '') as GirlfriendArchetype;
        const archetypeEvents = ARCHETYPE_DANGER_EVENTS[archetype];
        if (archetypeEvents) {
          for (const danger of archetypeEvents) {
            if (danger.condition === 'breakup') continue; // breakup events handled in breakup()
            if (Math.random() >= danger.chance_per_check) continue;

            const eventId = randomUUID();
            const expiresAt = new Date(Date.now() + GF_DANGER.expiry_hours * 3600_000);
            const gfName = rel.gf_name ?? 'Your girlfriend';

            const eventData = {
              girlfriend_name: gfName,
              girlfriend_id: rel.agent_id,
              loyalty: rel.loyalty,
              archetype,
              player_heat: p.heat,
              danger_description: danger.default_effect,
            };

            await execute(
              `INSERT INTO girlfriend_events (id, player_id, agent_id, event_type, event_data, status, created_at, expires_at)
               VALUES (?, ?, ?, ?, ?, 'pending', datetime('now'), ?)`,
              [eventId, p.id, rel.agent_id, danger.event_type as GirlfriendEventType, JSON.stringify(eventData), expiresAt]
            );

            // Apply immediate effects
            if (danger.heat_gain > 0) {
              await Q.adjustHeat(p.id, danger.heat_gain);
            }
            if (danger.loyalty_loss > 0) {
              await execute(
                `UPDATE player_girlfriends SET loyalty = MAX(0, loyalty - ?) WHERE player_id = ? AND agent_id = ?`,
                [danger.loyalty_loss, p.id, rel.agent_id]
              );
            }

            // SMS notification (archetype-flavored)
            const templates = ARCHETYPE_EVENT_SMS[danger.event_type as GirlfriendEventType] ?? [];
            if (templates.length > 0) {
              const sms = pick(templates).replace('{name}', gfName);
              try {
                // Try companion first, fall back to direct player message
                if (p.companion_id) {
                  await Q.sendMessage(p.companion_id, 'agent', p.id, 'player', sms);
                } else {
                  await Q.sendMessage(rel.agent_id, 'agent', p.id, 'player', sms);
                }
              } catch { /* non-critical */ }
            }

            eventsCreated++;
            break; // Max 1 event per GF per tick
          }
        }
      }
    }
  }

  if (eventsCreated > 0 || expired > 0) {
    console.log(`[gf-danger] ${eventsCreated} events created, ${expired} expired.`);
    try {
      const { simLogger } = await import('../sim/sim-logger.js');
      simLogger.tickCounters.girlfriendDangerEvents += eventsCreated;
    } catch {}
  }
}

async function applyGFExpiredDefault(playerId: string, agentId: string, eventType: GirlfriendEventType): Promise<void> {
  try {
    switch (eventType) {
      case 'jealous_ex':
        // Default: ignored → -3 GF loyalty, +3 heat
        await Q.adjustHeat(playerId, 3);
        await execute(
          `UPDATE player_girlfriends SET loyalty = MAX(0, loyalty - 3) WHERE player_id = ? AND agent_id = ?`,
          [playerId, agentId]
        );
        break;
      case 'rival_targeting':
        // Default: no response → -15 GF loyalty
        await execute(
          `UPDATE player_girlfriends SET loyalty = MAX(0, loyalty - 15) WHERE player_id = ? AND agent_id = ?`,
          [playerId, agentId]
        );
        break;
      case 'gf_arrested':
        // Default: no lawyer → higher flip chance → +15 case strength
        {
          const loyalty = await rawQuery<{ loyalty: number }>(
            `SELECT loyalty FROM player_girlfriends WHERE player_id = ? AND agent_id = ?`,
            [playerId, agentId]
          );
          const loy = loyalty[0]?.loyalty ?? 50;
          const flipChance = loy < 30 ? 0.60 : loy < 60 ? 0.25 : 0.05;
          if (Math.random() < flipChance) {
            await Q.adjustHeat(playerId, 15);
            // Mark GF as arrested
            await execute(`UPDATE agents SET arrested_at = datetime('now') WHERE id = ?`, [agentId]);
          }
        }
        break;
      case 'stash_theft':
        // Default: unaddressed → ongoing theft (no immediate action)
        break;
      case 'pregnancy_scare':
        // Default: silence → -30 loyalty, 40% family talks to cops
        await execute(
          `UPDATE player_girlfriends SET loyalty = MAX(0, loyalty - 30) WHERE player_id = ? AND agent_id = ?`,
          [playerId, agentId]
        );
        if (Math.random() < 0.40) {
          await Q.adjustHeat(playerId, 5);
        }
        break;
      case 'followed_home':
        // Default: +5 heat, safe house compromise
        await Q.adjustHeat(playerId, 5);
        break;
    }
  } catch { /* non-critical */ }
}

// ════════════════════════════════════════════════════════════
// EX-GIRLFRIEND GRUDGE PROCESSING
// ════════════════════════════════════════════════════════════

/**
 * Process all active ex-girlfriend grudges.
 * Each grudge ex causes random negative events per tick:
 * - Gossip: street rep loss (she's telling everyone you're trash)
 * - Snitch tips: heat gain (she's dropping hints to cops/rivals)
 * - Warn new GF: current girlfriend loyalty drops (exes talk)
 *
 * Effects STACK per active grudge — 3 exes = 3x the problems.
 * Called from lifecycle-tick alongside girlfriend danger events.
 */
export async function processExGirlfriendGrudges(): Promise<void> {
  // Expire old grudges first
  try { await Q.expireGrudges(); } catch { /* best-effort */ }

  const players = await Q.getAlivePlayers();
  let gossipCount = 0;
  let snitchCount = 0;
  let warnCount = 0;

  const { GIRLFRIEND_RELATIONSHIP: GR } = await import('../config/girlfriend.js');
  const effects = GR.grudge_effects;

  for (const player of players) {
    const grudges = await Q.getActiveGrudges(player.id);
    if (grudges.length === 0) continue;

    // Each grudge ex independently rolls for events
    for (const grudge of grudges) {
      // Gossip — she's telling the streets you ain't shit
      if (Math.random() < effects.gossip_chance) {
        await Q.updatePlayer(player.id, {
          street_reputation: Math.max(0, player.street_reputation - effects.gossip_rep_loss),
        });
        gossipCount++;
      }

      // Snitch tips — dropping hints to people who shouldn't know
      if (Math.random() < effects.snitch_tip_chance) {
        await Q.adjustHeat(player.id, effects.snitch_tip_heat);
        snitchCount++;
      }

      // Warn current girlfriend — "girl, let me tell you about him..."
      if (Math.random() < effects.warn_new_gf_chance) {
        const currentGfs = await Q.getPlayerGirlfriends(player.id);
        for (const gf of currentGfs) {
          await Q.updatePlayerGirlfriend(gf.id, {
            loyalty: Math.max(0, gf.loyalty - effects.warn_new_gf_loyalty_loss),
          } as any);
          warnCount++;
        }
      }
    }
  }

  if (gossipCount + snitchCount + warnCount > 0) {
    console.log(`[girlfriend-grudge] ${gossipCount} gossip, ${snitchCount} snitch tips, ${warnCount} GF warnings processed`);
  }
}

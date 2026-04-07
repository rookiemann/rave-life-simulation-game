/**
 * Introduction Engine — three-way trust events.
 *
 * When player A asks connection B to introduce them to target C:
 * 1. Validate B has active connections to both A and C
 * 2. Check B→C trust >= threshold
 * 3. Create new unified connection A→C with introduced_by set
 * 4. Record 3 memories across the involved connections
 * 5. Dispatch cascade event
 *
 * Also handles vouch consequences when an introduced person burns the target.
 */

import * as CQ from '../db/connection-queries.js';
import * as Q from '../db/queries.js';
import { INTRODUCTION } from '../config/connections.js';
import type { ConnectionType, EntityType } from '../db/models.js';

export interface IntroductionRequest {
  /** The player requesting the introduction */
  requesterId: string;
  /** The connection who is making the introduction (agent or player ID) */
  introducerId: string;
  introducerType: EntityType;
  /** The target being introduced to */
  targetId: string;
  targetType: EntityType;
  /** What type of connection this creates */
  connectionType: ConnectionType;
  /** City where the introduction happens */
  city: string;
  /** Optional metadata for the new connection */
  metadata?: Record<string, unknown>;
}

export interface IntroductionResult {
  success: boolean;
  error?: string;
  newConnectionId?: string;
}

export async function processIntroduction(request: IntroductionRequest): Promise<IntroductionResult> {
  const {
    requesterId, introducerId, introducerType,
    targetId, targetType, connectionType, city, metadata,
  } = request;

  // 1. Verify introducer has an active connection with the requester
  const introducerToRequester = await CQ.getConnectionBetween(introducerId, requesterId);
  if (!introducerToRequester || introducerToRequester.status !== 'active') {
    return { success: false, error: 'No active connection with introducer' };
  }

  // 2. Verify introducer has an active connection with the target
  const introducerToTarget = await CQ.getConnectionBetween(introducerId, targetId);
  if (!introducerToTarget || introducerToTarget.status !== 'active') {
    return { success: false, error: 'Introducer has no active connection with target' };
  }

  // 3. Check introducer→target trust meets threshold
  if (introducerToTarget.trust_score < INTRODUCTION.min_introducer_trust) {
    return {
      success: false,
      error: `Introducer trust with target too low (${introducerToTarget.trust_score} < ${INTRODUCTION.min_introducer_trust})`,
    };
  }

  // 4. Check no existing connection between requester and target
  const existing = await CQ.getConnectionBetween(requesterId, targetId);
  if (existing && existing.status === 'active') {
    return { success: false, error: 'Already connected to target' };
  }

  // 5. Create the new connection
  const newConnectionId = await CQ.createUnifiedConnection({
    entity_a_id: requesterId,
    entity_a_type: 'player',
    entity_b_id: targetId,
    entity_b_type: targetType,
    connection_type: connectionType,
    city,
    trust_score: INTRODUCTION.introduced_initial_trust,
    status: 'active',
    introduced_by: introducerToRequester.id,
    formation_type: 'introduction',
    metadata: metadata ?? null,
  });

  // 6. Record 3 memories

  // Memory on introducer→target: "I vouched for this person"
  await CQ.createConnectionMemory({
    connection_id: introducerToTarget.id,
    event_type: 'introduction_given',
    content: `Introduced a new contact to this connection`,
    trust_delta: INTRODUCTION.vouch_bonus,
    importance: 6,
    actor_id: requesterId,
    city,
  });

  // Memory on requester→target (new connection): "Was introduced by someone"
  await CQ.createConnectionMemory({
    connection_id: newConnectionId,
    event_type: 'introduction_received',
    content: `Was introduced through a mutual connection`,
    trust_delta: 0, // trust already set to introduced_initial_trust
    importance: 6,
    actor_id: introducerId,
    city,
  });

  // Memory on introducer→requester: "I vouched for them with someone"
  await CQ.createConnectionMemory({
    connection_id: introducerToRequester.id,
    event_type: 'introduction_vouched',
    content: `Vouched for this person with another connection`,
    trust_delta: 2,
    importance: 5,
    actor_id: introducerId,
    city,
  });

  // 7. Dispatch cascade event
  await Q.dispatchEvent('connection.introduction', {
    player_id: requesterId,
    introducer_id: introducerId,
    target_id: targetId,
    connection_type: connectionType,
    city,
    new_connection_id: newConnectionId,
  }, {
    trigger: 'reactive',
    priority: 'normal',
    energy: 0.6,
    targetPlayerId: requesterId,
  });

  return { success: true, newConnectionId };
}

/**
 * When an introduced person screws up (burns a connection),
 * the introducer suffers vouch consequences.
 */
export async function processVouchConsequence(burnedConnectionId: string): Promise<void> {
  const burnedConn = await CQ.getConnectionById(burnedConnectionId);
  if (!burnedConn || !burnedConn.introduced_by) return;

  // Find the introducer's connection (the one that introduced this person)
  const introducerConn = await CQ.getConnectionById(burnedConn.introduced_by);
  if (!introducerConn) return;

  // Record vouch_broken trauma on the introducer's connection with the target
  // The target is entity_b of the burned connection
  const introducerToTarget = await CQ.getConnectionBetween(
    introducerConn.entity_a_id, // introducer
    burnedConn.entity_b_id      // the target who got burned
  );

  if (introducerToTarget) {
    await CQ.createConnectionMemory({
      connection_id: introducerToTarget.id,
      event_type: 'vouch_broken',
      content: `Someone I vouched for burned this connection`,
      trust_delta: INTRODUCTION.vouch_broken_penalty,
      importance: 8,
      is_traumatic: true,
      actor_id: burnedConn.entity_a_id, // the person who screwed up
      city: burnedConn.city,
    });
  }

  // Also penalize the introducer's trust with the person they vouched for
  await CQ.adjustConnectionTrust(introducerConn.id, INTRODUCTION.vouch_broken_penalty);
}

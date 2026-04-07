/**
 * Girlfriend Player Spawner — promotes a girlfriend agent to a full player row.
 *
 * When a girlfriend reaches assist (loyalty 40+) or act (loyalty 65+) authority,
 * she is promoted from an agent row to a player row — identical to how companions
 * work. This gives her access to the REAL action pipeline (buy, sell, travel, etc.)
 * via executeRealisticAction().
 *
 * Pattern mirrors companion-spawner.ts:
 *   1. Create player record from existing agent data
 *   2. Mark as player_role='girlfriend', boss_player_id=<player>
 *   3. Run initializeNewPlayer (skipCompanion=true)
 *   4. Store persona + girlfriend state in ai_state
 *   5. Create bidirectional relationship
 *   6. Founding memories on both sides
 */

import * as Q from '../db/queries.js';
import { initializeNewPlayer } from '../game/player-init.js';
import { buildCharacterPersonaFromTraits } from './spawn-factory.js';
import { rollTraits, traitsToFallbackParams } from './persona-engine.js';
import type { TraitConstraints } from './persona-engine.js';
import type { PersonaProfile } from './types.js';
import { createMemory } from '../services/memory-service.js';
import type { GirlfriendArchetype, GirlfriendAuthority } from '../config/girlfriend.js';

// ════════════════════════════════════════════════════════════
// GIRLFRIEND TRAIT CONSTRAINTS — archetype-flavored
// ════════════════════════════════════════════════════════════

function buildGirlfriendTraitConstraints(archetype: GirlfriendArchetype): TraitConstraints {
  // Base: loyal, social, moderate paranoia — but archetype-flavored
  const base: TraitConstraints = {
    pinned: {
      loyalty: 65 + Math.floor(Math.random() * 25),         // 65-90: very loyal (she's being promoted)
      sociability: 50 + Math.floor(Math.random() * 30),      // 50-80
      paranoia: 25 + Math.floor(Math.random() * 30),         // 25-55
      bravery: 35 + Math.floor(Math.random() * 35),          // 35-70
      ambitionLevel: 20 + Math.floor(Math.random() * 30),    // 20-50: not too ambitious (partner, not rival)
    },
    maxDeviation: 10,
    minFloor: 10,
    maxCeiling: 90,
  };

  // Archetype overrides
  switch (archetype) {
    case 'cartel_daughter':
    case 'narco_princess':
    case 'kingpin_daughter':
      base.pinned!.bravery = 55 + Math.floor(Math.random() * 30);    // 55-85: grew up around danger
      base.pinned!.paranoia = 40 + Math.floor(Math.random() * 30);   // 40-70: knows the stakes
      break;
    case 'cops_daughter':
    case 'chiefs_daughter':
      base.pinned!.paranoia = 50 + Math.floor(Math.random() * 25);   // 50-75: knows law enforcement
      base.pinned!.bravery = 30 + Math.floor(Math.random() * 25);    // 30-55: cautious
      break;
    case 'chemist_daughter':
    case 'doctor_daughter':
      base.pinned!.ambitionLevel = 35 + Math.floor(Math.random() * 25); // 35-60: educated, driven
      break;
    case 'lawyer_daughter':
      base.pinned!.ambitionLevel = 40 + Math.floor(Math.random() * 25); // 40-65: highly driven
      base.pinned!.paranoia = 35 + Math.floor(Math.random() * 30);     // 35-65: legal-minded
      break;
    case 'stripper':
    case 'party_girl':
      base.pinned!.sociability = 65 + Math.floor(Math.random() * 25);  // 65-90: very social
      break;
    case 'survivor':
      base.pinned!.bravery = 60 + Math.floor(Math.random() * 25);     // 60-85: tough
      base.pinned!.paranoia = 45 + Math.floor(Math.random() * 25);    // 45-70: street-smart
      break;
  }

  return base;
}

// ════════════════════════════════════════════════════════════
// SPAWN RESULT
// ════════════════════════════════════════════════════════════

export interface GirlfriendPlayerSpawnResult {
  playerId: string;
  persona: PersonaProfile;
  name: string;
  archetype: GirlfriendArchetype;
  authority: GirlfriendAuthority;
}

// ════════════════════════════════════════════════════════════
// PROMOTE GIRLFRIEND — agent row → player row
// ════════════════════════════════════════════════════════════

/**
 * Promote a girlfriend agent to a full player row.
 * Called when loyalty crosses 40 (assist) or 65 (act).
 *
 * @param bossPlayerId - The player who owns this girlfriend
 * @param agentId - The girlfriend's agent row ID
 * @param loyalty - Current loyalty level
 * @param archetype - Girlfriend archetype
 */
export async function promoteGirlfriendToPlayer(
  bossPlayerId: string,
  agentId: string,
  loyalty: number,
  archetype: GirlfriendArchetype,
): Promise<GirlfriendPlayerSpawnResult | null> {
  const boss = await Q.getPlayer(bossPlayerId);
  if (!boss || !boss.is_alive) return null;

  const agent = await Q.getAgent(agentId);
  if (!agent) return null;

  // Check if already promoted (avoid double-promotion)
  const existingGfPlayer = await Q.getGirlfriendPlayer(bossPlayerId);
  if (existingGfPlayer) return null; // already has a girlfriend player row

  const name = agent.name ?? 'Girl';
  const city = boss.city ?? 'new_york';
  const drugFocus = boss.drug_focus ?? 'ecstasy';

  // Determine authority from loyalty
  const authority: GirlfriendAuthority = loyalty >= 65 ? 'act' : loyalty >= 40 ? 'assist' : 'observe';

  // Roll archetype-flavored traits
  const constraints = buildGirlfriendTraitConstraints(archetype);
  const traits = rollTraits(constraints);

  // Build persona
  const persona = buildCharacterPersonaFromTraits(name, traits, city, drugFocus);

  // Create player record — starts with modest cash (she's not broke, she's your girl)
  const runId = Date.now();
  const playerId = await Q.createPlayer({
    username: `gf_${name.toLowerCase().replace(/\s+/g, '_')}_${runId}`,
    street_name: name,
    city,
    drug_focus: drugFocus,
    cash_dirty: 200,   // modest starting cash
    lifestyle_tier: 'homeless',
  });

  // Mark as girlfriend player with boss link
  await Q.updatePlayer(playerId, {
    is_ai_dealer: 1,
    player_role: 'girlfriend',
    boss_player_id: bossPlayerId,
  } as any);

  // Run same init pipeline (skip companion — girlfriends don't get sub-companions)
  await initializeNewPlayer(playerId, city, drugFocus, { skipCompanion: true });

  // Store persona + girlfriend state in ai_state
  const aiState = {
    persona,
    notebook: [],
    fallbackParams: traitsToFallbackParams(persona.traits),
    isGirlfriend: true,
    spawnedAtMs: Date.now(),
    bossPlayerId,
    girlfriendArchetype: archetype,
    girlfriendLoyalty: loyalty,
    authorityOverride: undefined as GirlfriendAuthority | undefined,
    sourceAgentId: agentId,    // link back to original agent row
    consecutiveIdleTicks: 0,
  };
  await Q.setPlayerAiState(playerId, aiState);

  // Create bidirectional relationship (romantic bond, trust 70)
  const { getVirtualDate } = await import('../sim/sim-clock.js');
  await Q.upsertRelationship(bossPlayerId, playerId, 70, getVirtualDate(), 'partner');
  await Q.upsertRelationship(playerId, bossPlayerId, 70, getVirtualDate(), 'partner');

  // Founding memories — permanent romantic bond
  const bossName = boss.street_name ?? 'your man';

  await createMemory({
    entityId: playerId, entityType: 'player', targetId: bossPlayerId,
    eventType: 'founding_bond',
    content: `${bossName} is your man. You'd do anything for him. He trusts you with the business now.`,
    emotionalWeight: 'positive', importance: 10, isTraumatic: true, city,
  });
  await createMemory({
    entityId: bossPlayerId, entityType: 'player', targetId: playerId,
    eventType: 'founding_bond',
    content: `${name} is ride or die. She proved her loyalty and now she's putting in real work.`,
    emotionalWeight: 'positive', importance: 10, isTraumatic: true, city,
  });

  // Send promotion SMS to boss
  const promoMsg = getPromotionMessage(archetype, authority);
  try {
    await Q.sendMessage(playerId, 'player', bossPlayerId, 'player', promoMsg);
  } catch { /* ignore */ }

  // Verify
  const verify = await Q.getPlayer(playerId);
  if (!verify) throw new Error(`Girlfriend player "${name}" failed to persist (id: ${playerId})`);

  return { playerId, persona, name, archetype, authority };
}

// ════════════════════════════════════════════════════════════
// PROMOTION MESSAGES
// ════════════════════════════════════════════════════════════

function getPromotionMessage(archetype: GirlfriendArchetype, authority: GirlfriendAuthority): string {
  if (authority === 'act') {
    const msgs: Partial<Record<GirlfriendArchetype, string>> = {
      cops_daughter: "I'm in this all the way now. Dad's files are yours. I'll run things when you can't. 💋",
      chiefs_daughter: "Full access to everything. Warrants, raids, target lists — and I can move product too.",
      cartel_daughter: "Mi amor, papi gave his blessing. The cartel's resources are ours. I'll handle operations.",
      narco_princess: "The corridor is ours. I'll run the border while you handle the streets.",
      kingpin_daughter: "Daddy made you family. I'm running the business side now. Trust me.",
      chemist_daughter: "I've got new formulas ready. Let me handle production and distribution.",
      vet_daughter: "I secured dad's supply chain. I'll manage inventory and keep product moving.",
      doctor_daughter: "Scripts, supplies, the whole pharmacy. I'm running it as a real operation now.",
      lawyer_daughter: "Cases, warrants, evidence — I can make it all go away. Plus I'll move product.",
      stripper: "I'm all in baby. Whatever you need moved, sold, handled — I got you.",
      survivor: "Ride or die. You know that. Give me the work.",
    };
    return msgs[archetype] ?? "I'm ready to handle real business for us now. All in. 💋";
  }
  // assist
  const msgs: Partial<Record<GirlfriendArchetype, string>> = {
    cops_daughter: "I'll sell what you give me and keep my ears open at dad's office.",
    chiefs_daughter: "Let me handle some street work. I know where the patrols aren't.",
    cartel_daughter: "I can move product through papi's routes. Give me something to sell.",
    narco_princess: "I know the safe spots. Let me sell for you — no one suspects me.",
    kingpin_daughter: "Daddy's soldiers will look out for me. I can sell anywhere.",
    chemist_daughter: "I'll handle sales while you focus on supply. I know the chemistry.",
    vet_daughter: "Give me product and I'll move it. Nobody suspects the vet's daughter.",
    doctor_daughter: "I can sell scripts and product. Medical connections open doors.",
    lawyer_daughter: "I'll work the legal angles and sell on the side. Nobody checks a lawyer's kid.",
  };
  return msgs[archetype] ?? "Let me put in work for you baby. I can sell and scout. 💋";
}

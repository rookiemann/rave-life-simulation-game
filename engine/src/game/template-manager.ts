/**
 * AI Player Template Manager — save and restore AI player characters.
 *
 * Templates capture player identity and persona (timezone-agnostic).
 * Connections and companion are NOT saved — they reference agent IDs
 * that differ per world seed, so they get regenerated on restore.
 */

import { readFileSync, writeFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import * as Q from '../db/queries.js';
import { initializeNewPlayer } from './player-init.js';
import type { SpawnedPlayer } from './spawn-ai-players.js';

// ── Template Types ──────────────────────────────────────────

export interface AIPlayerTemplate {
  version: 1;
  createdAt: string;
  playerCount: number;
  players: AIPlayerRecord[];
}

export interface AIPlayerRecord {
  slotIndex: number;
  streetName: string;
  city: string;
  drugFocus: string;
  lifestyleTier: string;
  cashDirty: number;
  cashClean: number;
  streetReputation: number;
  aiState: any;           // persona, notebook, fallbackParams
  skills: SkillRecord[];
  factionStandings: FactionRecord[];
  assets: AssetRecord[];
}

interface SkillRecord {
  skillName: string;
  level: number;
  xp: number;
}

interface FactionRecord {
  city: string;
  standing: number;
}

interface AssetRecord {
  category: string;
  name: string;
  subtype: string;
  city: string;
  value: number;
  role: string | null;
}

// ── Save ────────────────────────────────────────────────────

/**
 * Export spawned AI players to a template JSON file.
 * Call this right after spawnLiveAIPlayers() completes.
 */
export async function saveTemplate(
  spawnedPlayers: SpawnedPlayer[],
  outputPath: string = 'saves/ai-players-template.json',
): Promise<string> {
  const fullPath = resolve(process.cwd(), outputPath);
  const records: AIPlayerRecord[] = [];

  for (const sp of spawnedPlayers) {
    try {
      const player = await Q.getPlayer(sp.playerId);
      if (!player) continue;

      // Skills
      const skills: SkillRecord[] = [];
      try {
        const rows = await Q.getPlayerSkills(sp.playerId);
        for (const r of rows) {
          skills.push({ skillName: r.skill_name, level: r.level, xp: r.xp ?? 0 });
        }
      } catch { /* skills table may not have data yet */ }

      // Faction standings
      const factions: FactionRecord[] = [];
      try {
        const rows = await Q.getAllFactionStandings(sp.playerId);
        for (const r of rows) {
          factions.push({ city: r.city, standing: r.standing });
        }
      } catch { /* faction table may not have data yet */ }

      // Assets
      const assets: AssetRecord[] = [];
      try {
        const rows = await Q.getPlayerAssets(sp.playerId);
        for (const r of rows) {
          assets.push({
            category: r.asset_category,
            name: r.asset_name,
            subtype: r.asset_subtype ?? '',
            city: r.city ?? sp.city,
            value: r.current_value,
            role: r.operational_role ?? null,
          });
        }
      } catch { /* assets may not exist yet */ }

      // AI state (persona, notebook, fallback params)
      let aiState: any = null;
      try {
        aiState = await Q.getPlayerAiState(sp.playerId);
      } catch {}

      records.push({
        slotIndex: sp.slotIndex,
        streetName: player.street_name ?? `AI_Player_${sp.slotIndex}`,
        city: player.city ?? sp.city,
        drugFocus: player.drug_focus ?? sp.drug,
        lifestyleTier: (player as any).lifestyle_tier ?? 'crash_pad',
        cashDirty: player.cash_dirty,
        cashClean: player.cash_clean,
        streetReputation: player.street_reputation ?? 0,
        aiState,
        skills,
        factionStandings: factions,
        assets,
      });
    } catch (err: any) {
      console.warn(`  [template] Failed to export player ${sp.playerId}: ${err.message}`);
    }
  }

  const template: AIPlayerTemplate = {
    version: 1,
    createdAt: new Date().toISOString(),
    playerCount: records.length,
    players: records,
  };

  writeFileSync(fullPath, JSON.stringify(template, null, 2), 'utf-8');
  console.log(`  Template saved: ${fullPath} (${records.length} players)`);
  return fullPath;
}

// ── Load ────────────────────────────────────────────────────

/**
 * Restore AI players from a template file.
 * Creates fresh player records + runs initializeNewPlayer for connections.
 * Persona and identity are preserved from the template.
 */
export async function loadTemplate(
  inputPath: string = 'saves/ai-players-template.json',
): Promise<SpawnedPlayer[]> {
  const fullPath = resolve(process.cwd(), inputPath);
  if (!existsSync(fullPath)) {
    throw new Error(`Template not found: ${fullPath}`);
  }

  const raw = readFileSync(fullPath, 'utf-8');
  const template: AIPlayerTemplate = JSON.parse(raw);

  if (template.version !== 1) {
    throw new Error(`Unknown template version: ${template.version}`);
  }

  console.log(`  Loading template: ${template.playerCount} players from ${template.createdAt}`);
  const results: SpawnedPlayer[] = [];
  const { randomUUID } = await import('crypto');
  const { getRealNow } = await import('../sim/sim-clock.js');
  const { initializeAIDealerSlots } = await import('../brain/ai-dealer-spawner.js');

  // Initialize slots
  await initializeAIDealerSlots(template.playerCount);

  for (const rec of template.players) {
    try {
      // Create player record
      const runId = `${getRealNow()}_${Math.random().toString(36).slice(2, 8)}`;
      const playerId = await Q.createPlayer({
        username: `ai_${rec.streetName.toLowerCase().replace(/\s+/g, '_')}_${runId}`,
        street_name: rec.streetName,
        city: rec.city,
        drug_focus: rec.drugFocus,
        cash_dirty: rec.cashDirty,
        lifestyle_tier: rec.lifestyleTier as any,
      });

      // Mark as AI dealer
      await Q.updatePlayer(playerId, {
        is_ai_dealer: 1 as any,
        cash_clean: rec.cashClean,
        street_reputation: rec.streetReputation,
      } as any);

      // Initialize connections, companion, spots, faction (fresh for this world seed)
      await initializeNewPlayer(playerId, rec.city as any, rec.drugFocus as any);

      // Restore AI state (persona, notebook, fallback params)
      if (rec.aiState) {
        await Q.setPlayerAiState(playerId, rec.aiState);
      }

      // Restore skills (grant XP which auto-calculates level)
      for (const skill of rec.skills) {
        try {
          await Q.grantSkillXP(playerId, skill.skillName, skill.xp || skill.level * skill.level);
        } catch {}
      }

      // Restore faction standings (overwrite the fresh ones from init)
      for (const f of rec.factionStandings) {
        try {
          await Q.upsertFactionStanding(playerId, f.city, f.standing);
        } catch {}
      }

      // Restore assets
      for (const a of rec.assets) {
        try {
          await Q.createPlayerAsset({
            player_id: playerId,
            asset_category: a.category as any,
            asset_name: a.name,
            asset_subtype: a.subtype,
            city: a.city,
            purchase_price: a.value,
            current_value: a.value,
            paid_with: 'clean' as any,
            condition_pct: 100,
            is_visible: true,
            is_seizable: true,
            status: 'owned' as any,
            operational_role: a.role,
            seized_by_case_id: null,
            heat_generated: 0,
          });
        } catch {}
      }

      // Register slot
      await Q.upsertAIDealerSlot({
        slot_index: rec.slotIndex,
        player_id: playerId,
        persona_hash: `${rec.streetName}-${rec.drugFocus}-${rec.city}`,
        spawned_at: new Date(),
        achievement_tier: 'street',
      });

      results.push({
        playerId,
        persona: rec.aiState?.persona ?? {} as any,
        city: rec.city as any,
        drug: rec.drugFocus as any,
        slotIndex: rec.slotIndex,
      });

      if ((results.length) % 10 === 0) {
        console.log(`  [${results.length}/${template.playerCount}] restored`);
      }
    } catch (err: any) {
      console.error(`  [template] Failed to restore ${rec.streetName}: ${err.message}`);
    }
  }

  console.log(`  Template loaded: ${results.length}/${template.playerCount} players restored`);
  return results;
}

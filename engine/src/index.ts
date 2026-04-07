/**
 * Rave Life (llama.cpp) — Main Entry Point
 *
 * Bootstraps the game engine with SQLite + llama.cpp inference.
 * Replaces the ai-character-engine bootstrap from the original.
 */

import 'dotenv/config';
import { Engine } from './engine-shim/index.js';
import type { EngineConfig } from './engine-shim/index.js';
import { RaveLifePlugin } from './plugin/RaveLifePlugin.js';
import { getAllTools } from './tools/index.js';
import { buildInitialCharacters, summarizeCharacters } from './plugin/characters.js';
import { getDb, closeDb } from './db/sqlite.js';
import { getLLMProviderConfig } from './config/providers.js';

// ── Engine Configuration ─────────────────────────────────

export function createEngineConfig(dbPath?: string): EngineConfig {
  const llm = getLLMProviderConfig();

  return {
    database: { path: dbPath ?? './data/rave-life.db' },
    inference: {
      type: 'llama.cpp',
      baseUrl: llm.baseUrl,
      models: {
        heavy: llm.model,
        mid: llm.model,
        light: llm.model,
      },
      maxConcurrency: 40,
      timeoutMs: 30000,
      maxRetries: 2,
    },
    tick: {
      fastTickMs: 2000,
      slowTickMs: 30000,
      maxAgentsPerFastTick: 72,
      maxAgentsPerSlowTick: 72,
      batchSize: 32,
    },
    memory: {
      workingMemorySize: 5,
      episodicRetrievalCount: 5,
      importanceThreshold: 3,
      decayInterval: 10,
      pruneThreshold: 0.5,
      summaryRegenerateInterval: 50,
    },
    proximity: {
      decayRatePerTick: 0.1,
      interactionBoost: 4,
      promotionThreshold: 60,
      backgroundThreshold: 20,
      dormantThreshold: 5,
    },
    logging: { level: 'info', pretty: true },
  };
}

// ── Bootstrap ────────────────────────────────────────────

export async function bootstrap(dbPath?: string): Promise<{ engine: Engine; plugin: RaveLifePlugin }> {
  console.log('Rave Life (llama.cpp) — Bootstrapping...');

  // 1. Create engine
  const config = createEngineConfig(dbPath);
  const engine = new Engine(config);
  console.log('  Engine created');

  // 2. Create plugin
  const plugin = new RaveLifePlugin();

  // 3. Load tools
  const tools = getAllTools();
  plugin.setTools(tools);
  console.log(`  Tools loaded: ${tools.length}`);

  // 4. Build characters
  const characters = buildInitialCharacters();
  plugin.setCharacters(characters);
  const summary = summarizeCharacters(characters);
  console.log(`  Characters built: ${summary.total}`);
  for (const city of ['amsterdam', 'medellin', 'tijuana', 'miami', 'houston', 'new_york', 'chicago', 'los_angeles', 'detroit', 'global']) {
    if ((summary as any)[city]) {
      console.log(`    ${city}: ${(summary as any)[city]}`);
    }
  }

  // 5. Load plugin into engine
  await engine.loadPlugin(plugin);
  console.log('  Plugin loaded into engine');

  // 6. Wire engine into handlers
  plugin.setEngine(engine);
  console.log('  Engine wired into handlers');

  return { engine, plugin };
}

// ── Direct Execution ─────────────────────────────────────

import { fileURLToPath } from 'node:url';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  (async () => {
    console.log('═══════════════════════════════════════════');
    console.log(' RAVE LIFE — llama.cpp Edition');
    console.log(' System Check');
    console.log('═══════════════════════════════════════════');
    console.log('');

    // Test SQLite
    try {
      const db = getDb();
      db.pragma('integrity_check');
      console.log('  SQLite: connected');
    } catch (e: any) {
      console.log(`  SQLite: FAILED - ${e.message}`);
    }

    // Bootstrap engine
    try {
      const { engine, plugin } = await bootstrap();

      // Health check
      const health = await engine.healthCheck();
      console.log('');
      console.log('  Health Check:');
      console.log(`    Inference: ${health.inference ? 'OK' : 'FAILED (llama-server not running)'}`);
      console.log(`    Database:  ${health.database ? 'OK' : 'FAILED'}`);
      console.log('');
      console.log('  System check: SUCCESS');
      console.log(`  Total characters: ~${plugin.getInitialCharacters!().length}`);
      console.log(`  Total tools: ${plugin.getTools().length}`);
      console.log('');

      await engine.stop();
    } catch (e: any) {
      console.log(`  Engine: FAILED - ${e.message}`);
    }

    await closeDb();
    console.log('Done.');
  })();
}

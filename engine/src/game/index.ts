/**
 * RAVE LIFE — Live Game Server
 *
 * Real-time game entry point. Runs the game at 1:1 wall-clock time.
 * It's "the 90s" — year is never displayed. Uses a separate database
 * (rave_life_live) so running simulations are never touched.
 *
 * Usage:
 *   npx tsx src/game/index.ts
 */

// ── Load .env.game FIRST (before any module touches process.env) ──
import { config } from 'dotenv';
import { resolve, dirname } from 'path';
import { fileURLToPath as toPath } from 'node:url';

const __filename_local = toPath(import.meta.url);
const __dirname_local = dirname(__filename_local);
config({ path: resolve(__dirname_local, '../../.env.game'), override: true });
config({ path: resolve(__dirname_local, '../../.env') });

import { bootstrap } from '../index.js';
import { onSlowTick } from '../handlers/index.js';
import { patchClock, setVirtualTime } from '../sim/sim-clock.js';
import { createApp } from '../stubs/ws-stubs.js';
import { attachWebSocket } from '../stubs/ws-stubs.js';
import { createServer } from 'http';
import { getPool, closePool } from '../db/sqlite.js';
import { mapTo90sTime, format90sTime } from './time-mapping.js';
import { resolvePastDue } from './resolve-past-due.js';
import { fileURLToPath } from 'node:url';

const PORT = parseInt(process.env.PORT ?? '3000', 10);
const TICK_INTERVAL_MS = 30_000; // 30 real seconds per tick

async function startGame(): Promise<void> {
  console.log('═══════════════════════════════════════════');
  console.log(' RAVE LIFE — LIVE GAME SERVER');
  console.log('═══════════════════════════════════════════');
  console.log(`  Database: ${process.env.MYSQL_DATABASE}`);
  console.log(`  Port:     ${PORT}`);
  console.log(`  Time:     ${format90sTime()}`);
  console.log('');

  // Verify MySQL connection to the game database
  try {
    const pool = getPool();
    await pool.query('SELECT 1 AS ok');
    console.log('  MySQL: connected');
  } catch (e: any) {
    console.error(`  MySQL: FAILED — ${e.message}`);
    console.error('  Run scripts/game-fresh.ts first to create the database.');
    process.exit(1);
  }

  // Patch clock to 90s time before bootstrap
  const initialTime = mapTo90sTime();
  patchClock(initialTime);
  console.log(`  Clock: patched to ${format90sTime(initialTime)}`);

  // Bootstrap engine + plugin (separate SQLite for game)
  const sqlitePath = process.env.GAME_SQLITE_PATH ?? './data/rave-life-game.db';
  const { engine, plugin } = await bootstrap(sqlitePath);
  console.log('  Engine: bootstrapped');

  // Resolve anything past due (travel, shipping, prison, expired intel)
  await resolvePastDue(initialTime);

  // Wire prison LLM (optional — uses OpenRouter same as main game)
  try {
    const { wirePrisonLLM } = await import('../handlers/prison-gameplay-tick.js');
    const llmEndpoint = process.env.VLLM_URL ?? 'http://localhost:8000';
    wirePrisonLLM(llmEndpoint);
  } catch { /* non-critical */ }

  // Start Express + WebSocket
  const app = createApp();
  const httpServer = createServer(app);
  const wss = attachWebSocket(httpServer);

  httpServer.listen(PORT, () => {
    console.log('');
    console.log(`  ✓ API server:  http://localhost:${PORT}`);
    console.log(`  ✓ WebSocket:   ws://localhost:${PORT}/ws`);
    console.log(`  ✓ Dashboard:   http://localhost:${PORT}/dashboard.html`);
    console.log('');
    console.log('  Tick loop starting (30s real-time intervals)...');
    console.log('');
  });

  // Write PID file for game-stop
  const fs = await import('fs');
  fs.writeFileSync(resolve(__dirname_local, '../../.game.pid'), String(process.pid));

  // ── Tick Loop ─────────────────────────────────────────────
  let tickCount = 0;
  let tickRunning = false;

  const tickInterval = setInterval(async () => {
    if (tickRunning) return; // skip if previous tick still processing
    tickRunning = true;

    try {
      // Sync virtual time to real wall clock (game IS real time, "the 90s")
      const gameTime = mapTo90sTime();
      setVirtualTime(gameTime); // no-op, kept for interface

      tickCount++;
      const result = await onSlowTick(gameTime);

      // Log every 10th tick (~5 minutes)
      if (tickCount % 10 === 0) {
        console.log(`  [tick ${tickCount}] ${format90sTime(gameTime)} | events=${result.eventsProcessed} agents=${result.agentsProcessed}`);
      }
    } catch (err: any) {
      console.error(`  [tick ${tickCount} ERROR] ${err.message}`);
    } finally {
      tickRunning = false;
    }
  }, TICK_INTERVAL_MS);

  // ── Graceful Shutdown ─────────────────────────────────────
  const shutdown = async () => {
    console.log('\n  Shutting down game server...');
    clearInterval(tickInterval);
    try { await engine.stop(); } catch {}
    await closePool();
    try { fs.unlinkSync(resolve(__dirname_local, '../../.game.pid')); } catch {}
    console.log('  Game server stopped.');
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Only run when executed directly
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startGame().catch((err) => {
    console.error('Game server failed to start:', err);
    process.exit(1);
  });
}

export { startGame };

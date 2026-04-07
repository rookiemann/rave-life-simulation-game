/**
 * Simulation CLI entry point.
 *
 * Usage (original stress-test harness):
 *   npx tsx src/sim/index.ts --players=3 --days=1 --speed=1000 --log=events
 *   npx tsx src/sim/index.ts --players=6 --days=90 --speed=1000 --log=quiet
 *   npx tsx src/sim/index.ts --players=1 --ticks=50 --speed=1 --log=full --llm
 *
 * Usage (realistic 90-day simulation with LLM):
 *   npx tsx src/sim/index.ts --realistic --days=90 --log=events
 *   npx tsx src/sim/index.ts --realistic --days=1 --log=verbose
 *   npx tsx src/sim/index.ts --realistic --resume
 *   npx tsx src/sim/index.ts --realistic --no-llm --days=3 --log=events
 */

import { closePool } from '../db/sqlite.js';

// Ignore EPIPE errors — broken stdout/stderr pipe should not kill the sim
process.stdout?.on('error', (err: any) => { if (err.code !== 'EPIPE') throw err; });
process.stderr?.on('error', (err: any) => { if (err.code !== 'EPIPE') throw err; });

// Global safety net — prevent silent crashes from unhandled rejections
process.on('unhandledRejection', (reason: any) => {
  try { console.error(`[FATAL] Unhandled rejection: ${reason?.message ?? reason}`); } catch {}
  try { if (reason?.stack) console.error(reason.stack); } catch {}
  try {
    const fs = require('fs');
    fs.appendFileSync('./sim-output/agent-debug.log',
      `[FATAL] Unhandled rejection at ${new Date().toISOString()}: ${reason?.message ?? reason}\n${reason?.stack ?? ''}\n`);
  } catch { /* best effort */ }
});

process.on('uncaughtException', (err: any) => {
  // EPIPE = broken pipe on stdout/stderr — safe to ignore, just means output was closed
  if (err.code === 'EPIPE') return;
  try { console.error(`[FATAL] Uncaught exception: ${err.message}`); } catch {}
  try { if (err.stack) console.error(err.stack); } catch {}
  try {
    const fs = require('fs');
    fs.appendFileSync('./sim-output/agent-debug.log',
      `[FATAL] Uncaught exception at ${new Date().toISOString()}: ${err.message}\n${err.stack ?? ''}\n`);
  } catch { /* best effort */ }
});

const args = process.argv.slice(2);
const isPrison = args.includes('--prison');
const isRealistic = args.includes('--realistic');

if (isPrison) {
  // Prison simulation — isolated, writes only to prison_* tables
  import('../prison-sim/harness.js').then(async ({ runPrisonSimulation, parseArgs }) => {
    const config = parseArgs(args);
    try {
      await runPrisonSimulation(config);
      process.exit(0);
    } catch (err: any) {
      console.error('Prison simulation failed:', err.message);
      console.error(err.stack);
      process.exit(1);
    } finally {
      await closePool().catch(() => {});
    }
  });
} else if (isRealistic) {
  // Realistic simulation — LLM-powered, proper cooldowns, real travel times
  import('./harness-realistic.js').then(async ({ runRealisticSimulation, parseRealisticArgs }) => {
    const config = parseRealisticArgs(args);
    try {
      await runRealisticSimulation(config);
      process.exit(0);
    } catch (err: any) {
      console.error('Realistic simulation failed:', err.message);
      console.error(err.stack);
      process.exit(1);
    } finally {
      await closePool().catch(() => {});
    }
  });
} else {
  // Original stress-test harness
  import('./harness.js').then(async ({ runSimulation, parseArgs }) => {
    const config = parseArgs(args);
    const TICKS_PER_DAY = 2880;
    const days = Math.ceil(config.ticksToRun / TICKS_PER_DAY);

    console.log(`\nSimulating ${days} game day(s) (${config.ticksToRun} ticks) with ${config.playerCount} player(s)...\n`);

    try {
      const report = await runSimulation(config);
      console.log('');
      console.log(`Simulation finished in ${formatDuration(report.durationMs)}`);
      console.log(`  ${report.gameDays} game days, ${report.deaths} deaths, ${report.arrests} arrests`);
      console.log(`  Reports written to: ${config.outputDir}/`);
      process.exit(0);
    } catch (err: any) {
      console.error('Simulation failed:', err.message);
      console.error(err.stack);
      process.exit(1);
    } finally {
      await closePool().catch(() => {});
    }
  });
}

function formatDuration(ms: number): string {
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3600000) return `${(ms / 60000).toFixed(1)}m`;
  return `${(ms / 3600000).toFixed(1)}h`;
}

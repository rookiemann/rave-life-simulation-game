/**
 * Play: Spawn llama-server, init DB, seed world, start simulation.
 *
 * Usage:
 *   npx tsx src/_llama_infra/play.ts --model ../models/qwen35-9b/Qwen_Qwen3.5-9B-Q4_K_M.gguf
 *   npx tsx src/_llama_infra/play.ts --external --port 8080
 */

import 'dotenv/config';
import { ServerManager } from '../runtime/server-manager.js';
import { autoSelectProfile } from '../config/gpu-profiles.js';
import type { ServerConfig } from '../runtime/types.js';

const args = process.argv.slice(2);
function getArg(name: string, defaultVal: string): string {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1]! : defaultVal;
}
const hasFlag = (name: string) => args.includes(`--${name}`);

const modelPath = getArg('model', '../models/qwen35-9b/Qwen_Qwen3.5-9B-Q4_K_M.gguf');
const port = parseInt(getArg('port', '8080'));
const external = hasFlag('external');
const days = parseInt(getArg('days', '30'));

async function main() {
  let server: ServerManager | null = null;

  // Handle shutdown
  let stopping = false;
  const cleanup = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\n[play] Shutting down...');
    if (server) await server.stop();
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  try {
    // 1. Start llama-server (unless external)
    if (!external) {
      const profile = autoSelectProfile(24);
      const config: ServerConfig = {
        modelPath,
        host: '127.0.0.1',
        port,
        ctxSize: profile.ctxSize,
        parallel: profile.parallel,
        gpuLayers: 999,
        cacheTypeK: profile.cacheTypeK,
        cacheTypeV: profile.cacheTypeV,
        batchSize: 2048,
        ubatchSize: 512,
        flashAttn: profile.flashAttn,
        cudaDevice: 0,
      };

      server = new ServerManager(config);
      await server.start();
    }

    // 2. Run simulation via the sim harness
    console.log(`\n[play] Starting ${days}-day simulation...`);
    console.log('[play] Pass --realistic flag to sim/index.ts for LLM-powered simulation.\n');

    // Dynamically import and run the sim harness
    const simArgs = ['--realistic', '--days', String(days)];
    if (hasFlag('resume')) simArgs.push('--resume');

    // Set up process.argv for the sim harness
    const origArgv = process.argv;
    process.argv = ['node', 'sim/index.ts', ...simArgs];

    // Import and run the sim entry point
    await import('../sim/index.js');

    process.argv = origArgv;

  } catch (err) {
    console.error('[play] Error:', err);
  } finally {
    if (server) await server.stop();
  }
}

main().catch(console.error);

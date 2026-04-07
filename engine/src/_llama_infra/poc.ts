/**
 * Proof-of-Concept: Concurrent agent decision test for Rave Life.
 *
 * Usage:
 *   npx tsx src/_llama_infra/poc.ts --agents 20 --model ../models/qwen35-9b/Qwen_Qwen3.5-9B-Q4_K_M.gguf
 *   npx tsx src/_llama_infra/poc.ts --agents 20 --external --port 8080
 */

import 'dotenv/config';
import { ServerManager } from '../runtime/server-manager.js';
import { LLMClient } from '../runtime/llm-client.js';
import { autoSelectProfile } from '../config/gpu-profiles.js';
import type { ServerConfig } from '../runtime/types.js';

// ── CLI args ─────────────────────────────────────────────

const args = process.argv.slice(2);
function getArg(name: string, defaultVal: string): string {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1]! : defaultVal;
}
const hasFlag = (name: string) => args.includes(`--${name}`);

const agentCount = parseInt(getArg('agents', '20'));
const modelPath = getArg('model', '../models/qwen35-9b/Qwen_Qwen3.5-9B-Q4_K_M.gguf');
const port = parseInt(getArg('port', '8080'));
const external = hasFlag('external');

// ── Agent Prompts (Rave Life domain) ─────────────────────

const AGENT_TYPES = [
  {
    type: 'dealer',
    system: 'You are an AI drug dealer in a 90s crime simulation. Choose your next action wisely.',
    prompt: 'You have $5,000 cash, 20 units of ecstasy, and moderate heat. Available actions:\n1. sell at strip club\n2. travel to Detroit\n3. buy more product\n4. lay low\nWhat do you do?',
  },
  {
    type: 'cop',
    system: 'You are a narcotics detective building cases against drug dealers in a 90s city.',
    prompt: 'You have an active case (strength 45) on a dealer with heat 65. Available actions:\n1. continue surveillance\n2. share intel with DEA\n3. request warrant\n4. investigate new lead\nWhat do you do?',
  },
  {
    type: 'companion',
    system: 'You are a companion working for a drug dealer boss in a 90s crime simulation.',
    prompt: 'Your boss is in jail. You have $2,000 and 10 units of cocaine. Available actions:\n1. sell to raise bail money\n2. buy more product cheap\n3. visit boss in jail\n4. explore for new connections\nWhat do you do?',
  },
  {
    type: 'girlfriend',
    system: 'You are a girlfriend NPC in a 90s crime simulation. Your boyfriend is a mid-level dealer.',
    prompt: 'Your boyfriend asked you to scout a new selling spot. Available actions:\n1. scout the park\n2. refuse and nag about danger\n3. gather intel at the club\n4. buy groceries instead\nWhat do you do?',
  },
  {
    type: 'crime_boss',
    system: 'You run a crime syndicate in a 90s city. Your territory is being encroached.',
    prompt: 'A new dealer is selling in your territory without tribute. Available actions:\n1. send a warning message\n2. order muscle to intimidate\n3. offer a deal\n4. cut their supply\nWhat do you do?',
  },
];

// ── Main ─────────────────────────────────────────────────

async function main() {
  let server: ServerManager | null = null;

  try {
    // Start server if not external
    if (!external) {
      const profile = autoSelectProfile(24);
      const config: ServerConfig = {
        modelPath,
        host: '127.0.0.1',
        port,
        ctxSize: profile.ctxSize,
        parallel: Math.max(agentCount, profile.parallel),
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

    // Create client
    const client = new LLMClient({
      maxConcurrent: agentCount,
      timeoutMs: 120000,
    });

    console.log(`\n[poc] Firing ${agentCount} agents simultaneously...\n`);
    const start = Date.now();

    // Fire all agents
    const promises = Array.from({ length: agentCount }, (_, i) => {
      const agent = AGENT_TYPES[i % AGENT_TYPES.length]!;
      return client.chatCompletion({
        messages: [
          { role: 'system', content: agent.system },
          { role: 'user', content: agent.prompt },
        ],
        maxTokens: 16,
        temperature: 0.7,
      }).then(r => ({ success: true, content: r.content, latency: r.latencyMs, agent: agent.type }))
        .catch(e => ({ success: false, content: e.message, latency: 0, agent: agent.type }));
    });

    const results = await Promise.all(promises);
    const wallTime = Date.now() - start;

    // Report
    const successes = results.filter(r => r.success);
    const failures = results.filter(r => !r.success);
    const latencies = successes.map(r => r.latency).sort((a, b) => a - b);

    console.log('\n═══ POC Results ═══');
    console.log(`Agents: ${agentCount}`);
    console.log(`Successes: ${successes.length} | Failures: ${failures.length}`);
    console.log(`Wall time: ${wallTime}ms`);
    console.log(`Throughput: ${(successes.length / (wallTime / 1000)).toFixed(1)} agents/sec`);

    if (latencies.length > 0) {
      console.log(`Avg latency: ${Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)}ms`);
      console.log(`P50 latency: ${latencies[Math.floor(latencies.length * 0.5)]}ms`);
      console.log(`P95 latency: ${latencies[Math.floor(latencies.length * 0.95)]}ms`);
    }

    console.log('\nSample responses:');
    for (const r of successes.slice(0, 5)) {
      console.log(`  [${r.agent}] "${r.content.trim()}"`);
    }

    if (failures.length > 0) {
      console.log('\nFailures:');
      for (const r of failures.slice(0, 3)) {
        console.log(`  [${r.agent}] ${r.content}`);
      }
    }
  } finally {
    if (server) await server.stop();
  }
}

main().catch(console.error);

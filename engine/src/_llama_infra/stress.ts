/**
 * Stress Test: Ramp concurrent agents to find GPU limits.
 *
 * Requires an EXTERNAL llama-server already running.
 *
 * Usage:
 *   npx tsx src/_llama_infra/stress.ts --max 100 --step 10 --port 8080
 */

import 'dotenv/config';
import { LLMClient } from '../runtime/llm-client.js';

const args = process.argv.slice(2);
function getArg(name: string, defaultVal: string): string {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1]! : defaultVal;
}

const maxAgents = parseInt(getArg('max', '100'));
const step = parseInt(getArg('step', '10'));
const startCount = parseInt(getArg('start', '10'));

const PROMPT = {
  system: 'You are a 90s drug dealer. Pick an action number. Reply with ONLY the number.',
  user: 'You have cash and product. Actions: 1. sell 2. buy 3. travel 4. idle. What do you do?',
};

async function runBatch(count: number): Promise<{
  successes: number;
  failures: number;
  wallMs: number;
  avgLatency: number;
  p95Latency: number;
}> {
  const client = new LLMClient({ maxConcurrent: count, timeoutMs: 120000 });
  const start = Date.now();

  const results = await Promise.all(
    Array.from({ length: count }, () =>
      client.chatCompletion({
        messages: [
          { role: 'system', content: PROMPT.system },
          { role: 'user', content: PROMPT.user },
        ],
        maxTokens: 8,
        temperature: 0.7,
      })
        .then(r => ({ ok: true, latency: r.latencyMs }))
        .catch(() => ({ ok: false, latency: 0 }))
    ),
  );

  const wallMs = Date.now() - start;
  const successes = results.filter(r => r.ok);
  const failures = results.filter(r => !r.ok);
  const latencies = successes.map(r => r.latency).sort((a, b) => a - b);

  return {
    successes: successes.length,
    failures: failures.length,
    wallMs,
    avgLatency: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0,
    p95Latency: latencies.length ? latencies[Math.floor(latencies.length * 0.95)]! : 0,
  };
}

async function main() {
  console.log(`Stress test: ${startCount} → ${maxAgents} agents (step ${step})\n`);
  console.log('Agents | Success | Fail | Wall(ms) | Avg(ms) | P95(ms) | Throughput');
  console.log('-------|---------|------|----------|---------|---------|----------');

  for (let n = startCount; n <= maxAgents; n += step) {
    const r = await runBatch(n);
    const throughput = (r.successes / (r.wallMs / 1000)).toFixed(1);
    console.log(
      `${String(n).padStart(6)} | ${String(r.successes).padStart(7)} | ${String(r.failures).padStart(4)} | ${String(r.wallMs).padStart(8)} | ${String(r.avgLatency).padStart(7)} | ${String(r.p95Latency).padStart(7)} | ${throughput.padStart(10)}`,
    );

    if (r.failures > 0) {
      console.log(`\nStopping: failures detected at ${n} agents.`);
      console.log(`Max safe concurrency: ${n - step}`);
      break;
    }
  }
}

main().catch(console.error);

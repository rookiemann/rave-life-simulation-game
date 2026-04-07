import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const EnvSchema = z.object({
  // LLM
  LLM_PROVIDER: z.enum(['local', 'openrouter']).default('local'),
  VLLM_URL: z.string().default('http://127.0.0.1:8080/v1'),
  VLLM_MODEL: z.string().default('qwen35-9b'),
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_LLM_MODEL: z.string().default('google/gemini-2.5-flash'),

  // SQLite
  SQLITE_PATH: z.string().default('./game.db'),

  // Simulation
  SIM_TICK_INTERVAL_MS: z.string().default('0'),
  SIM_MAX_CONCURRENT_LLM: z.string().default('40'),
  SIM_LOG_LEVEL: z.enum(['silent', 'errors', 'events', 'verbose', 'debug']).default('events'),

  // Server (for future use)
  PORT: z.string().default('3000'),
});

export type EnvConfig = z.infer<typeof EnvSchema>;

let _config: EnvConfig | null = null;

export function getConfig(): EnvConfig {
  if (!_config) {
    _config = EnvSchema.parse(process.env);
  }
  return _config;
}

export function getTickIntervalMs(): number {
  return parseInt(getConfig().SIM_TICK_INTERVAL_MS);
}

export function getMaxConcurrentLLM(): number {
  return parseInt(getConfig().SIM_MAX_CONCURRENT_LLM);
}

// Re-export domain configs
export { getLLMProviderConfig, getProprioceptionLimits, getLLMConfig, getLLMProvider } from './providers.js';
export { GPU_PROFILES, autoSelectProfile } from './gpu-profiles.js';
export { MODEL_CONFIGS, detectModelConfig } from './models.js';

// Re-export Rave Life game configs (will be populated when game code is ported)
export * from './game.js';
export * from './agents.js';

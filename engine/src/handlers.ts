/**
 * handlers.ts — Re-export from handlers/index.ts
 * Several files import from '../handlers.js' expecting the barrel export.
 */
export { onSlowTick, setAgentTickInterval } from './handlers/index.js';
export type { SlowTickResult } from './handlers/index.js';

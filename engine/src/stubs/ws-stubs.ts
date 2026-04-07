/**
 * WebSocket stubs — no-op replacements for server/ws.ts broadcasts.
 * The ported game has no live frontend, so these are silent.
 */

export function broadcast(_eventOrPayload: string | object, _data?: unknown): void {
  // no-op: no live WebSocket clients in sim-only mode
}

export function pushToPlayer(_playerId: string, _eventOrPayload: string | object, _data?: unknown): void {
  // no-op: no live WebSocket clients in sim-only mode
}

export function attachWebSocket(_server: unknown): void {
  // no-op: no HTTP server in sim-only mode
}

/** Stub Express app for game/index.ts compatibility */
export function createApp(): any {
  // Return a minimal object that won't crash if methods are called
  const handler = (_req: any, _res: any) => {};
  return handler;
}

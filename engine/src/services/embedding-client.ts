/**
 * Embedding client — DISABLED. All functions return null.
 * Memory retrieval falls back to recency + importance ranking (SQL).
 */

/** Always returns null — embeddings disabled. */
export async function embedText(_text: string): Promise<number[] | null> {
  return null;
}

/** Always returns null — embeddings disabled. */
export async function embedBatch(_texts: string[]): Promise<number[][] | null> {
  return null;
}

/** Cosine similarity between two vectors. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/** Always returns null — embeddings disabled. */
export async function checkAvailability(): Promise<boolean> {
  return false;
}

/** Always returns null — embeddings disabled. */
export function isAvailable(): boolean | null {
  return false;
}

/** Stats — all zeros since disabled. */
export function getEmbedStats() {
  return { successes: 0, failures: 0, consecutiveFailures: 0, available: false, queueSize: 0 };
}

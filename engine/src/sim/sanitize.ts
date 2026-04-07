/**
 * Prompt injection sanitizer — strips dangerous patterns from user-controlled
 * strings before they are interpolated into LLM prompts.
 *
 * Covers: newline injection, fake role tags, instruction override attempts.
 */

/**
 * Sanitize a string for safe interpolation into an LLM prompt.
 * - Collapses newlines to spaces (prevents multi-line injection)
 * - Strips fake role tags (system:, assistant:, user:, IMPORTANT:, etc.)
 * - Caps length to prevent prompt bloat
 */
export function sanitizeForPrompt(input: string, maxLen = 200): string {
  if (!input) return '';
  let s = String(input);
  // Collapse newlines / carriage returns to space
  s = s.replace(/[\n\r]+/g, ' ');
  // Strip role impersonation tags (case-insensitive, with or without colon)
  s = s.replace(/\b(system|assistant|user|IMPORTANT|INSTRUCTION|OVERRIDE|IGNORE)\s*:/gi, '');
  // Strip markdown heading injection
  s = s.replace(/^#{1,6}\s+/g, '');
  // Collapse multiple spaces
  s = s.replace(/\s{2,}/g, ' ');
  // Trim and cap
  return s.trim().slice(0, maxLen);
}

/**
 * Lighter sanitizer for longer text blocks (backstories, persona paragraphs).
 * Allows newlines but strips role tags and caps length.
 */
export function sanitizeBlock(input: string, maxLen = 500): string {
  if (!input) return '';
  let s = String(input);
  // Strip role impersonation tags
  s = s.replace(/\b(system|assistant|user|IMPORTANT|INSTRUCTION|OVERRIDE|IGNORE)\s*:/gi, '');
  // Cap length
  return s.trim().slice(0, maxLen);
}

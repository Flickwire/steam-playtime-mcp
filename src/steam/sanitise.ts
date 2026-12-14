/**
 * Game names and store text are written by third parties and end up in front
 * of Claude, so they are treated as untrusted data: control, zero-width and
 * bidirectional-override characters are removed, whitespace is collapsed and
 * the length is capped.
 */

// C0/C1 controls, zero-width characters, bidi embeddings/overrides/isolates, BOM.
// Matching control characters is the point of this pattern.
// oxlint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿]/g;
const WHITESPACE = /\s+/g;

// Anything cleanText would change: an unsafe character, a run of whitespace, or
// whitespace at either end. Most game names match none of these.
// oxlint-disable-next-line no-control-regex
const NEEDS_CLEANING = /[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿]|\s\s|^\s|\s$/;

export function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  // Fast path: a single scan, no allocation. Trimming 20,000 names is CPU-bound on Workers Free.
  const cleaned = NEEDS_CLEANING.test(value)
    ? value.replace(UNSAFE, " ").replace(WHITESPACE, " ").trim()
    : value;
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1).trimEnd()}…` : cleaned;
}

const TAG = /<[^>]*>/g;
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
};
const ENTITY = /&(?:amp|lt|gt|quot|#39|apos|nbsp);/g;

/** Store short descriptions contain light HTML; reduce them to plain text. */
export function htmlToText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(TAG, " ").replace(ENTITY, (entity) => ENTITIES[entity] ?? " ");
  return cleanText(text, maxLength);
}

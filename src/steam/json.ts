/** Narrowing helpers for parsed JSON from Steam, which is never trusted to match its documented shape. */

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A positive safe integer, or 0 for anything else. */
export const nonNegativeInt = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;

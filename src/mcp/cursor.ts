/**
 * Opaque page cursors: an offset plus the key of the query that made it, so a
 * cursor cannot be replayed against a different query.
 */

export class InvalidCursorError extends Error {
  constructor() {
    super("invalid_cursor");
    this.name = "InvalidCursorError";
  }
}

export function encodeCursor(offset: number, queryKey: string): string {
  return btoa(JSON.stringify({ o: offset, q: queryKey }))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function decodeCursor(cursor: string, queryKey: string): number {
  try {
    const parsed: unknown = JSON.parse(atob(cursor.replaceAll("-", "+").replaceAll("_", "/")));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "o" in parsed &&
      "q" in parsed &&
      Number.isSafeInteger(parsed.o) &&
      typeof parsed.o === "number" &&
      parsed.o >= 0 &&
      parsed.q === queryKey
    ) {
      return parsed.o;
    }
  } catch {
    // fall through
  }
  throw new InvalidCursorError();
}

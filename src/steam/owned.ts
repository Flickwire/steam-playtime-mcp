import { SteamError } from "./errors.ts";
import { cleanText } from "./sanitise.ts";

/**
 * One game, as a tuple rather than an object: the five fields kept from
 * GetOwnedGames, and nothing else. Tuples are the in-memory form and the
 * cache form, so trimming, caching and every tool work on the same rows with
 * no intermediate objects.
 */
export type GameRow = [
  appid: number,
  name: string,
  /** Lifetime playtime in minutes. */
  minutesTotal: number,
  /** Playtime in the last two weeks, in minutes. */
  minutes2Weeks: number,
  /** Unix seconds of the last session; 0 if never played or unknown. */
  lastPlayed: number,
];

export const APPID = 0;
export const NAME = 1;
export const MINUTES_TOTAL = 2;
export const MINUTES_2WEEKS = 3;
export const LAST_PLAYED = 4;

/** The trimmed library. Also the cached value, so its shape is versioned. */
export interface OwnedLibrary {
  v: 1;
  /** Unix milliseconds when Steam returned this data. */
  fetchedAt: number;
  games: GameRow[];
}

export const MAX_NAME_LENGTH = 120;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonNegativeInt = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;

/**
 * Turns a parsed GetOwnedGames body into the trimmed library in one pass.
 *
 * A private "Game details" setting makes Steam answer `{"response":{}}`, with
 * no `game_count`, which is reported as `profile_private`. A public library
 * with no games has `game_count: 0`.
 */
export function trimOwnedGames(body: unknown, fetchedAt: number): OwnedLibrary {
  if (!isRecord(body) || !isRecord(body.response)) {
    throw new SteamError("bad_response", "GetOwnedGames: missing response object");
  }
  const response = body.response;
  if (!("game_count" in response)) {
    throw new SteamError("profile_private", "GetOwnedGames: no game_count (game details not public)");
  }

  const raw: unknown[] = Array.isArray(response.games) ? response.games : [];
  const games: GameRow[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const appid = nonNegativeInt(entry.appid);
    if (appid === 0) continue;
    games.push([
      appid,
      cleanText(entry.name, MAX_NAME_LENGTH) || `App ${appid}`,
      nonNegativeInt(entry.playtime_forever),
      nonNegativeInt(entry.playtime_2weeks),
      nonNegativeInt(entry.rtime_last_played),
    ]);
  }
  return { v: 1, fetchedAt, games };
}

/**
 * Checks a cached value without copying it. Returns null for anything that is
 * not a current-version library, so callers refetch.
 */
export function readCachedLibrary(value: unknown): OwnedLibrary | null {
  if (!isRecord(value) || value.v !== 1 || typeof value.fetchedAt !== "number") return null;
  const games: unknown = value.games;
  if (!Array.isArray(games) || !games.every(isGameRow)) return null;
  return { v: 1, fetchedAt: value.fetchedAt, games };
}

function isGameRow(row: unknown): row is GameRow {
  return (
    Array.isArray(row) &&
    row.length === 5 &&
    typeof row[APPID] === "number" &&
    typeof row[NAME] === "string" &&
    typeof row[MINUTES_TOTAL] === "number" &&
    typeof row[MINUTES_2WEEKS] === "number" &&
    typeof row[LAST_PLAYED] === "number"
  );
}

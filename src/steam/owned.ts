import { SteamError } from "./errors.ts";
import { cleanText } from "./sanitise.ts";

/** The five fields kept per game. Everything else GetOwnedGames returns is dropped. */
export interface OwnedGame {
  appid: number;
  name: string;
  /** Lifetime playtime in minutes. */
  minutesTotal: number;
  /** Playtime in the last two weeks, in minutes. */
  minutes2Weeks: number;
  /** Unix seconds of the last session, or null if never played or unknown. */
  lastPlayed: number | null;
}

export interface OwnedLibrary {
  games: OwnedGame[];
  /** Unix milliseconds when Steam returned this data. */
  fetchedAt: number;
}

export const MAX_NAME_LENGTH = 120;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonNegativeInt = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;

/**
 * Turns a parsed GetOwnedGames body into the trimmed library.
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

  const raw = Array.isArray(response.games) ? response.games : [];
  const games: OwnedGame[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const appid = nonNegativeInt(entry.appid);
    if (appid === 0) continue;
    const lastPlayed = nonNegativeInt(entry.rtime_last_played);
    games.push({
      appid,
      name: cleanText(entry.name, MAX_NAME_LENGTH) || `App ${appid}`,
      minutesTotal: nonNegativeInt(entry.playtime_forever),
      minutes2Weeks: nonNegativeInt(entry.playtime_2weeks),
      lastPlayed: lastPlayed === 0 ? null : lastPlayed,
    });
  }
  return { games, fetchedAt };
}

/**
 * Compact form for the cache: one array per game instead of an object, about
 * 40% smaller, which cuts the JSON work on both the cache write and every
 * cache hit. `lastPlayed` of 0 stands for null.
 */
export interface PackedLibrary {
  v: 1;
  fetchedAt: number;
  games: [appid: number, name: string, minutesTotal: number, minutes2Weeks: number, lastPlayed: number][];
}

export function packLibrary(library: OwnedLibrary): PackedLibrary {
  return {
    v: 1,
    fetchedAt: library.fetchedAt,
    games: library.games.map((game) => [
      game.appid,
      game.name,
      game.minutesTotal,
      game.minutes2Weeks,
      game.lastPlayed ?? 0,
    ]),
  };
}

/** Returns null for anything that is not a current-version packed library, so callers refetch. */
export function unpackLibrary(packed: unknown): OwnedLibrary | null {
  if (
    !isRecord(packed) ||
    packed.v !== 1 ||
    typeof packed.fetchedAt !== "number" ||
    !Array.isArray(packed.games)
  ) {
    return null;
  }
  const games: OwnedGame[] = [];
  for (const entry of packed.games as unknown[]) {
    if (!Array.isArray(entry) || entry.length !== 5) return null;
    const [appid, name, minutesTotal, minutes2Weeks, lastPlayed] = entry as unknown[];
    if (
      typeof appid !== "number" ||
      typeof name !== "string" ||
      typeof minutesTotal !== "number" ||
      typeof minutes2Weeks !== "number" ||
      typeof lastPlayed !== "number"
    ) {
      return null;
    }
    games.push({
      appid,
      name,
      minutesTotal,
      minutes2Weeks,
      lastPlayed: lastPlayed === 0 ? null : lastPlayed,
    });
  }
  return { games, fetchedAt: packed.fetchedAt };
}

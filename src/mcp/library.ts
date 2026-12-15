import type { GameRow, OwnedLibrary } from "../steam/owned.ts";
import { APPID, LAST_PLAYED, MINUTES_2WEEKS, MINUTES_TOTAL, NAME } from "../steam/owned.ts";
import { decodeCursor, encodeCursor } from "./cursor.ts";

/**
 * Views over the trimmed library for the MCP tools. Pure functions over the
 * cached rows: no I/O, no Steam data beyond the five kept fields.
 */

export const SUMMARY_LIST_SIZE = 15;
/** "Tried and dropped": under this much lifetime play… */
export const DROPPED_MAX_MINUTES = 120;
/** …and not played for at least this long (or never recorded). */
export const DROPPED_IDLE_DAYS = 180;
/**
 * "Returned to": played in the last two weeks, with at least this share of its
 * lifetime hours from before then. Steam keeps no session history, so this is
 * the closest signal to "came back to an old game".
 */
export const RETURNED_MIN_PRIOR_SHARE = 0.75;
export const RETURNED_MIN_PRIOR_MINUTES = 120;

export const LIST_DEFAULT_LIMIT = 100;
/** Most libraries in one page. Claude Code cuts off answers over 25,000 tokens by default; 1,000 rows are about 45 KB. */
export const LIST_MAX_LIMIT = 1_000;

const DAY_SECONDS = 86_400;

export interface GameView {
  appid: number;
  name: string;
  hours_total: number;
  hours_2weeks: number;
  /** ISO date (YYYY-MM-DD) of the last session, or null if never played or unknown. */
  last_played: string | null;
}

const hours = (minutes: number): number => Math.round(minutes / 6) / 10;
const isoDate = (unixSeconds: number): string | null =>
  unixSeconds > 0 ? new Date(unixSeconds * 1000).toISOString().slice(0, 10) : null;

export function view(row: GameRow): GameView {
  return {
    appid: row[APPID],
    name: row[NAME],
    hours_total: hours(row[MINUTES_TOTAL]),
    hours_2weeks: hours(row[MINUTES_2WEEKS]),
    last_played: isoDate(row[LAST_PLAYED]),
  };
}

type Better = (a: GameRow, b: GameRow) => number;

/**
 * Keeps the best `k` rows in one pass, without sorting the whole library.
 * `compare` orders best first; the buffer stays sorted by insertion.
 */
class TopK {
  readonly rows: GameRow[] = [];
  readonly #k: number;
  readonly #compare: Better;

  constructor(k: number, compare: Better) {
    this.#k = k;
    this.#compare = compare;
  }

  offer(row: GameRow): void {
    const rows = this.rows;
    if (rows.length === this.#k) {
      const worst = rows[rows.length - 1];
      if (worst === undefined || this.#compare(row, worst) >= 0) return;
      rows.pop();
    }
    let index = rows.length;
    while (index > 0) {
      const previous = rows[index - 1];
      if (previous === undefined || this.#compare(row, previous) >= 0) break;
      index -= 1;
    }
    rows.splice(index, 0, row);
  }
}

const byAppid: Better = (a, b) => a[APPID] - b[APPID];
const mostPlayed: Better = (a, b) => b[MINUTES_TOTAL] - a[MINUTES_TOTAL] || byAppid(a, b);
const mostRecent: Better = (a, b) => b[LAST_PLAYED] - a[LAST_PLAYED] || byAppid(a, b);
const leastPlayed: Better = (a, b) => a[MINUTES_TOTAL] - b[MINUTES_TOTAL] || byAppid(a, b);
const most2Weeks: Better = (a, b) => b[MINUTES_2WEEKS] - a[MINUTES_2WEEKS] || mostRecent(a, b);
// Newer app IDs are usually newer games; Steam gives no purchase date.
const newestAppid: Better = (a, b) => b[APPID] - a[APPID];

export interface PlaySummary {
  as_of: string;
  counts: { owned: number; played: number; never_launched: number };
  hours_total: number;
  hours_last_2_weeks: number;
  most_played: GameView[];
  played_last_2_weeks: GameView[];
  returned_to: GameView[];
  tried_and_dropped: GameView[];
  never_launched: GameView[];
}

export function summarise(library: OwnedLibrary, nowMs: number): PlaySummary {
  const idleBefore = Math.floor(nowMs / 1000) - DROPPED_IDLE_DAYS * DAY_SECONDS;
  const lists = {
    most: new TopK(SUMMARY_LIST_SIZE, mostPlayed),
    recent: new TopK(SUMMARY_LIST_SIZE, most2Weeks),
    returned: new TopK(SUMMARY_LIST_SIZE, mostPlayed),
    dropped: new TopK(SUMMARY_LIST_SIZE, mostRecent),
    never: new TopK(SUMMARY_LIST_SIZE, newestAppid),
  };
  let played = 0;
  let minutesTotal = 0;
  let minutes2Weeks = 0;

  for (const row of library.games) {
    const total = row[MINUTES_TOTAL];
    const recent = row[MINUTES_2WEEKS];
    minutesTotal += total;
    minutes2Weeks += recent;
    if (total === 0) {
      lists.never.offer(row);
      continue;
    }
    played += 1;
    lists.most.offer(row);
    if (recent > 0) {
      lists.recent.offer(row);
      const prior = total - recent;
      if (prior >= RETURNED_MIN_PRIOR_MINUTES && prior >= total * RETURNED_MIN_PRIOR_SHARE) {
        lists.returned.offer(row);
      }
    } else if (total < DROPPED_MAX_MINUTES && row[LAST_PLAYED] < idleBefore) {
      lists.dropped.offer(row);
    }
  }

  return {
    as_of: new Date(library.fetchedAt).toISOString(),
    counts: { owned: library.games.length, played, never_launched: library.games.length - played },
    hours_total: hours(minutesTotal),
    hours_last_2_weeks: hours(minutes2Weeks),
    most_played: lists.most.rows.map(view),
    played_last_2_weeks: lists.recent.rows.map(view),
    returned_to: lists.returned.rows.map(view),
    tried_and_dropped: lists.dropped.rows.map(view),
    never_launched: lists.never.rows.map(view),
  };
}

export const SORTS = ["recent", "most_played", "least_played", "name"] as const;
export type Sort = (typeof SORTS)[number];

export interface ListQuery {
  sort: Sort;
  /** Part of a name, in any case. */
  search?: string | undefined;
  minHours?: number | undefined;
  maxHours?: number | undefined;
  /** YYYY-MM-DD */
  playedSince?: string | undefined;
  limit: number;
  cursor?: string | undefined;
}

/** Rows are arrays in this order: naming every field on every row more than doubles the size. */
export const LIST_COLUMNS = ["appid", "name", "hours_total", "last_played", "hours_2weeks"] as const;
/** `hours_2weeks` is left off when it is zero, as it is for nearly every row. */
export type ListRow = [number, string, number, string | null, number?];

const listRow = (row: GameRow): ListRow => {
  const { appid, name, hours_total, last_played, hours_2weeks } = view(row);
  return hours_2weeks > 0
    ? [appid, name, hours_total, last_played, hours_2weeks]
    : [appid, name, hours_total, last_played];
};

export interface GameList {
  as_of: string;
  total_matching: number;
  columns: typeof LIST_COLUMNS;
  games: ListRow[];
  next_cursor: string | null;
}

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const byName: Better = (a, b) => collator.compare(a[NAME], b[NAME]) || byAppid(a, b);
const SORTERS: Record<Sort, Better> = {
  recent: mostRecent,
  most_played: mostPlayed,
  least_played: leastPlayed,
  name: byName,
};

/** Ties a cursor to the query that made it, so it cannot be replayed against another. */
const queryKey = (query: ListQuery): string =>
  JSON.stringify([query.sort, query.search, query.minHours, query.maxHours, query.playedSince, query.limit]);

export function listGames(library: OwnedLibrary, query: ListQuery): GameList {
  const offset = query.cursor ? decodeCursor(query.cursor, queryKey(query)) : 0;
  const minMinutes = query.minHours === undefined ? 0 : query.minHours * 60;
  const since = query.playedSince === undefined ? 0 : Date.parse(`${query.playedSince}T00:00:00Z`) / 1000;

  const maxMinutes = query.maxHours === undefined ? Number.POSITIVE_INFINITY : query.maxHours * 60;
  const search = query.search?.trim().toLowerCase() ?? "";

  const matching = library.games.filter(
    (row) =>
      row[MINUTES_TOTAL] >= minMinutes &&
      row[MINUTES_TOTAL] <= maxMinutes &&
      row[LAST_PLAYED] >= since &&
      (search === "" || row[NAME].toLowerCase().includes(search)),
  );
  const sorted = matching.toSorted(SORTERS[query.sort]);
  const page = sorted.slice(offset, offset + query.limit);
  const end = offset + page.length;

  return {
    as_of: new Date(library.fetchedAt).toISOString(),
    total_matching: sorted.length,
    columns: LIST_COLUMNS,
    games: page.map(listRow),
    next_cursor: end < sorted.length ? encodeCursor(end, queryKey(query)) : null,
  };
}

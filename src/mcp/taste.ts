import type { TagNames } from "../steam/items.ts";
import type { GameRow, OwnedLibrary } from "../steam/owned.ts";
import { APPID, LAST_PLAYED, MINUTES_TOTAL } from "../steam/owned.ts";
import { MAX_TAG_APPIDS } from "../steam/store.ts";
import { BASELINE_GAMES, BASELINE_TAG_COUNTS } from "../steam/tag-baseline.ts";

/**
 * What the user's hours say about their taste, as store tags.
 *
 * Ranking tags by hours alone gives "Singleplayer, Action, Multiplayer" for
 * almost anyone, so each tag's share of the library is compared with its share
 * of all Steam games. A tag scores highly when it is both common here and
 * unusual there (one term of the Kullback–Leibler divergence).
 *
 * Hours count by their square root: 785 hours in one game says more than 25
 * hours in another, but not 31 times more.
 */

export const TASTE_LIST_SIZE = 15;
export const TASTE_RECENT_DAYS = 365;
/** The two profiles share one request, so together they fit in one batch. */
const ALL_TIME_GAMES = 60;
const RECENT_GAMES = MAX_TAG_APPIDS - ALL_TIME_GAMES;
/** Fewer games than this say nothing reliable. */
const MIN_GAMES = 5;
/** A tag on one game describes the game, not the player. */
const MIN_GAMES_PER_TAG = 2;

export interface TasteGames {
  allTime: GameRow[];
  recent: GameRow[];
}

export function tasteGames(library: OwnedLibrary, nowMs: number): TasteGames {
  const since = Math.floor(nowMs / 1000) - TASTE_RECENT_DAYS * 86_400;
  const byHours = library.games
    .filter((row) => row[MINUTES_TOTAL] > 0)
    .toSorted((a, b) => b[MINUTES_TOTAL] - a[MINUTES_TOTAL]);
  return {
    allTime: byHours.slice(0, ALL_TIME_GAMES),
    recent: byHours.filter((row) => row[LAST_PLAYED] >= since).slice(0, RECENT_GAMES),
  };
}

export const tasteAppids = (games: TasteGames): number[] => [
  ...new Set([...games.allTime, ...games.recent].map((row) => row[APPID])),
];

export interface TasteTag {
  tag: string;
  games: number;
  hours: number;
  /** How many times more common than across all Steam games, weighted by play. */
  times_steam_average: number;
}

function profile(rows: GameRow[], tagsByApp: Map<number, number[]>, names: TagNames): TasteTag[] {
  const totals = new Map<number, { weight: number; minutes: number; games: number }>();
  let allWeight = 0;
  let tagged = 0;
  for (const row of rows) {
    const tags = tagsByApp.get(row[APPID]);
    if (!tags || tags.length === 0) continue;
    const weight = Math.sqrt(row[MINUTES_TOTAL]);
    allWeight += weight;
    tagged += 1;
    for (const id of tags) {
      const total = totals.get(id) ?? { weight: 0, minutes: 0, games: 0 };
      total.weight += weight;
      total.minutes += row[MINUTES_TOTAL];
      total.games += 1;
      totals.set(id, total);
    }
  }
  if (tagged < MIN_GAMES) return [];

  const scored: { score: number; entry: TasteTag }[] = [];
  for (const [id, total] of totals) {
    const tag = names[id];
    const baseline = (BASELINE_TAG_COUNTS[id] ?? 0) / BASELINE_GAMES;
    if (!tag || baseline === 0 || total.games < MIN_GAMES_PER_TAG) continue;
    const share = total.weight / allWeight;
    const ratio = share / baseline;
    if (ratio <= 1) continue;
    scored.push({
      score: share * Math.log(ratio),
      entry: {
        tag,
        games: total.games,
        hours: Math.round(total.minutes / 60),
        times_steam_average: Math.round(ratio * 10) / 10,
      },
    });
  }
  return scored
    .toSorted((a, b) => b.score - a.score)
    .slice(0, TASTE_LIST_SIZE)
    .map(({ entry }) => entry);
}

export interface Taste {
  all_time: TasteTag[];
  last_12_months: TasteTag[];
}

/** Null when there isn't enough to go on, or Steam didn't supply the tags. */
export function tasteProfile(
  games: TasteGames,
  tagsByApp: Map<number, number[]>,
  names: TagNames,
): Taste | null {
  const taste = {
    all_time: profile(games.allTime, tagsByApp, names),
    last_12_months: profile(games.recent, tagsByApp, names),
  };
  return taste.all_time.length > 0 ? taste : null;
}

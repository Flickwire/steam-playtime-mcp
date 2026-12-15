import { describe, expect, it } from "vitest";
import { TASTE_LIST_SIZE, tasteAppids, tasteGames, tasteProfile } from "../../src/mcp/taste.ts";
import type { GameRow, OwnedLibrary } from "../../src/steam/owned.ts";
import { MAX_TAG_APPIDS } from "../../src/steam/store.ts";

const NOW = Date.UTC(2026, 11, 15);
const daysAgo = (days: number): number => Math.floor(NOW / 1000) - days * 86_400;
const library = (games: GameRow[]): OwnedLibrary => ({ v: 1, fetchedAt: NOW, games });

// Real tag IDs: about 45% of Steam games are Singleplayer, under 1% are Farming Sims.
const SINGLEPLAYER = 4182;
const FARMING = 87918;
const HORROR = 1667;
const NAMES = { [SINGLEPLAYER]: "Singleplayer", [FARMING]: "Farming Sim", [HORROR]: "Horror" };

const OLD = 1_000;
const games: GameRow[] = [
  [1, "Farm A", 6_000, 0, daysAgo(OLD)],
  [2, "Farm B", 3_000, 0, daysAgo(OLD)],
  [3, "Farm C", 1_200, 0, daysAgo(OLD)],
  [4, "Horror A", 600, 60, daysAgo(2)],
  [5, "Horror B", 600, 0, daysAgo(40)],
  [6, "Horror C", 600, 0, daysAgo(50)],
  [7, "Horror D", 600, 0, daysAgo(60)],
  [8, "Horror E", 600, 0, daysAgo(70)],
  [9, "Never played", 0, 0, 0],
];
const tags = new Map<number, number[]>([
  ...[1, 2, 3].map((appid): [number, number[]] => [appid, [SINGLEPLAYER, FARMING]]),
  ...[4, 5, 6, 7, 8].map((appid): [number, number[]] => [appid, [SINGLEPLAYER, HORROR]]),
]);

describe("tasteGames", () => {
  it("takes the most played, skipping unplayed games, and fits both lists in one batch", () => {
    const picked = tasteGames(library(games), NOW);
    expect(picked.allTime.map(([appid]) => appid)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(picked.recent.map(([appid]) => appid)).toEqual([4, 5, 6, 7, 8]);

    const big = Array.from({ length: 5_000 }, (_, index): GameRow => [
      index + 1,
      "Game",
      5_000 - index,
      0,
      daysAgo(index < 2_500 ? OLD : 1),
    ]);
    expect(tasteAppids(tasteGames(library(big), NOW))).toHaveLength(MAX_TAG_APPIDS);
  });
});

describe("tasteProfile", () => {
  const taste = tasteProfile(tasteGames(library(games), NOW), tags, NAMES);

  it("puts what is unusual about the library ahead of what is common everywhere", () => {
    // Every game here is Singleplayer, but so is nearly half of Steam; far fewer hours go on Farming Sims.
    expect(taste?.all_time.map((entry) => entry.tag)).toEqual(["Farming Sim", "Singleplayer", "Horror"]);
    expect(taste?.all_time[0]).toMatchObject({ games: 3, hours: 170 });
    expect(taste?.all_time[0]?.times_steam_average).toBeGreaterThan(10);
  });

  it("shows a shift in taste in the last 12 months", () => {
    expect(taste?.last_12_months.map((entry) => entry.tag)).toEqual(["Horror", "Singleplayer"]);
  });

  it("skips tags it can't name or that sit on a single game", () => {
    const odd = new Map([...tags, [4, [SINGLEPLAYER, HORROR, 987_654_321, 1_100_687]]]);
    const names = { ...NAMES, 1_100_687: "Automobile Sim" };
    const found = tasteProfile(tasteGames(library(games), NOW), odd, names);
    expect(found?.all_time).toHaveLength(3);
    expect(found?.all_time.length).toBeLessThanOrEqual(TASTE_LIST_SIZE);
  });

  it("says nothing when there are too few games or no tags", () => {
    expect(tasteProfile(tasteGames(library(games.slice(0, 4)), NOW), tags, NAMES)).toBeNull();
    expect(tasteProfile(tasteGames(library(games), NOW), new Map(), NAMES)).toBeNull();
  });
});

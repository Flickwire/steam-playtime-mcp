import { describe, expect, it } from "vitest";
import { InvalidCursorError } from "../../src/mcp/cursor.ts";
import { LIST_MAX_LIMIT, SUMMARY_LIST_SIZE, listGames, summarise, view } from "../../src/mcp/library.ts";
import type { GameRow, OwnedLibrary } from "../../src/steam/owned.ts";

const NOW = Date.UTC(2026, 11, 14, 12);
const DAY = 86_400;
const nowSeconds = Math.floor(NOW / 1000);
const daysAgo = (days: number): number => nowSeconds - days * DAY;

const library = (games: GameRow[]): OwnedLibrary => ({ v: 1, fetchedAt: NOW - 60_000, games });

const appids = (games: { appid: number }[]): number[] => games.map((game) => game.appid);

describe("view", () => {
  it("rounds hours to one decimal and dates to ISO days", () => {
    expect(view([10, "Ten", 125, 30, Date.UTC(2026, 0, 2, 23) / 1000])).toEqual({
      appid: 10,
      name: "Ten",
      hours_total: 2.1,
      hours_2weeks: 0.5,
      last_played: "2026-01-02",
    });
    expect(view([11, "Never", 0, 0, 0]).last_played).toBeNull();
  });
});

describe("summarise", () => {
  const games: GameRow[] = [
    [1, "Big favourite", 60_000, 0, daysAgo(30)],
    [2, "Current obsession", 900, 600, daysAgo(1)],
    [3, "Old flame rekindled", 6_000, 240, daysAgo(2)],
    [4, "Bounced off", 45, 0, daysAgo(400)],
    [5, "Bounced off, no date", 30, 0, 0],
    [6, "Tried last month", 50, 0, daysAgo(30)],
    [7, "Backlog A", 0, 0, 0],
    [8, "Backlog B", 0, 0, 0],
  ];

  const summary = summarise(library(games), NOW);

  it("counts owned, played and never-launched games and totals hours", () => {
    expect(summary.counts).toEqual({ owned: 8, played: 6, never_launched: 2 });
    expect(summary.hours_total).toBe(1117.1);
    expect(summary.hours_last_2_weeks).toBe(14);
    expect(summary.as_of).toBe(new Date(NOW - 60_000).toISOString());
  });

  it("ranks most played and last-two-weeks play", () => {
    expect(appids(summary.most_played)).toEqual([1, 3, 2, 6, 4, 5]);
    expect(appids(summary.played_last_2_weeks)).toEqual([2, 3]);
  });

  it("treats recent play of a game with mostly older hours as a return", () => {
    expect(appids(summary.returned_to)).toEqual([3]);
  });

  it("lists short-lived games idle for 180 days, including ones with no date", () => {
    expect(appids(summary.tried_and_dropped)).toEqual([4, 5]);
  });

  it("lists never-launched games, newest app IDs first", () => {
    expect(appids(summary.never_launched)).toEqual([8, 7]);
  });

  it("caps every list and stays fast on a 20,000-game library", () => {
    const big = Array.from({ length: 20_000 }, (_, index): GameRow => [
      index + 1,
      `Game ${index}`,
      index % 7 === 0 ? 0 : index,
      0,
      daysAgo(index),
    ]);
    const started = performance.now();
    const result = summarise(library(big), NOW);
    expect(performance.now() - started).toBeLessThan(200);
    expect(result.most_played).toHaveLength(SUMMARY_LIST_SIZE);
    // index 19,999 is a multiple of 7, so never launched; 19,998 is the most played.
    expect(result.most_played[0]?.appid).toBe(19_999);
    expect(result.never_launched).toHaveLength(SUMMARY_LIST_SIZE);
  });
});

const rowIds = (list: { games: [number, ...unknown[]][] }): number[] => list.games.map(([appid]) => appid);

describe("listGames", () => {
  const games: GameRow[] = [
    [30, "zeta", 600, 0, daysAgo(10)],
    [10, "Alpha", 60, 0, daysAgo(100)],
    [20, "beta 10", 0, 0, 0],
    [40, "beta 9", 6_000, 120, daysAgo(1)],
  ];
  const lib = library(games);

  it.each([
    ["recent", [40, 30, 10, 20]],
    ["most_played", [40, 30, 10, 20]],
    ["least_played", [20, 10, 30, 40]],
    ["name", [10, 40, 20, 30]],
  ] as const)("sorts by %s", (sort, expected) => {
    expect(rowIds(listGames(lib, { sort, limit: 50 }))).toEqual(expected);
  });

  it("filters by minimum hours and last-played date", () => {
    expect(rowIds(listGames(lib, { sort: "recent", limit: 50, minHours: 5 }))).toEqual([40, 30]);
    const since = new Date((nowSeconds - 30 * DAY) * 1000).toISOString().slice(0, 10);
    expect(rowIds(listGames(lib, { sort: "recent", limit: 50, playedSince: since }))).toEqual([40, 30]);
  });

  it("searches names in any case and caps hours, with 0 for never launched", () => {
    expect(rowIds(listGames(lib, { sort: "name", limit: 50, search: " BETA " }))).toEqual([40, 20]);
    expect(rowIds(listGames(lib, { sort: "name", limit: 50, maxHours: 1 }))).toEqual([10, 20]);
    expect(rowIds(listGames(lib, { sort: "name", limit: 50, maxHours: 0 }))).toEqual([20]);
    expect(listGames(lib, { sort: "name", limit: 50, search: "nope" }).total_matching).toBe(0);
  });

  it("sends compact rows that match the column names", () => {
    const { columns, games: rows } = listGames(lib, { sort: "recent", limit: 50 });
    expect(columns).toEqual(["appid", "name", "hours_total", "last_played", "hours_2weeks"]);
    expect(rows[0]).toEqual([40, "beta 9", 100, "2026-12-13", 2]);
    expect(rows[3]).toEqual([20, "beta 10", 0, null]);
  });

  it("fits 1,000 games in about 50 KB", () => {
    const big = Array.from({ length: 1_000 }, (_, index): GameRow => [
      3_000_000 + index,
      `A Typical Game Title ${index}`,
      index * 7,
      0,
      daysAgo(index),
    ]);
    const list = listGames(library(big), { sort: "recent", limit: LIST_MAX_LIMIT });
    expect(list.next_cursor).toBeNull();
    expect(JSON.stringify(list).length).toBeLessThan(55_000);
  });

  it("pages with an opaque cursor and does not reorder the cached rows", () => {
    const before = JSON.stringify(lib.games);
    const first = listGames(lib, { sort: "name", limit: 3 });
    expect(first.total_matching).toBe(4);
    expect(rowIds(first)).toEqual([10, 40, 20]);
    expect(first.next_cursor).toEqual(expect.any(String));

    const second = listGames(lib, { sort: "name", limit: 3, cursor: first.next_cursor ?? "" });
    expect(rowIds(second)).toEqual([30]);
    expect(second.next_cursor).toBeNull();
    expect(JSON.stringify(lib.games)).toBe(before);
  });

  it("rejects a cursor from a different query, or a forged one", () => {
    const first = listGames(lib, { sort: "name", limit: 1 });
    expect(() => listGames(lib, { sort: "recent", limit: 1, cursor: first.next_cursor ?? "" })).toThrow(
      InvalidCursorError,
    );
    expect(() => listGames(lib, { sort: "name", limit: 1, cursor: "not-a-cursor" })).toThrow(
      InvalidCursorError,
    );
  });
});

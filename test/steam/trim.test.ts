import { describe, expect, it } from "vitest";
import { SteamError } from "../../src/steam/errors.ts";
import {
  APPID,
  MAX_NAME_LENGTH,
  MINUTES_TOTAL,
  NAME,
  readCachedLibrary,
  trimOwnedGames,
} from "../../src/steam/owned.ts";
import { cleanText, htmlToText } from "../../src/steam/sanitise.ts";
import { trimAppDetails } from "../../src/steam/store.ts";
import storeNotFound from "../fixtures/appdetails-not-found.json";
import storeHades from "../fixtures/appdetails-1145360.json";
import ownedEmpty from "../fixtures/owned-empty.json";
import ownedGames from "../fixtures/owned-games.json";
import ownedPrivate from "../fixtures/owned-private.json";

const FETCHED_AT = 1_765_700_000_000;

const game = (appid: number) =>
  trimOwnedGames(ownedGames, FETCHED_AT).games.find((row) => row[APPID] === appid);

describe("trimOwnedGames", () => {
  it("keeps exactly five fields per game and drops malformed entries", () => {
    const library = trimOwnedGames(ownedGames, FETCHED_AT);
    expect(library.v).toBe(1);
    expect(library.fetchedAt).toBe(FETCHED_AT);
    expect(library.games).toHaveLength(6);
    for (const row of library.games) expect(row).toHaveLength(5);
    expect(library.games[1]).toEqual([1410710, "Democracy 4", 12000, 340, 1765584000]);
  });

  it("keeps a zero last-played time as zero (never played)", () => {
    expect(game(292030)).toEqual([292030, expect.any(String), 0, 0, 0]);
  });

  it("strips control and bidi characters from names", () => {
    expect(game(1145360)?.[NAME]).toBe("Hades Battle out of Hell");
  });

  it("names nameless apps and clamps negative playtime to zero", () => {
    expect(game(4000)).toEqual([4000, "App 4000", 0, 0, 0]);
  });

  it("reports a private profile when game_count is missing", () => {
    expect(() => trimOwnedGames(ownedPrivate, FETCHED_AT)).toThrowError(
      expect.objectContaining({ code: "profile_private" }),
    );
  });

  it("accepts a public library with no games", () => {
    expect(trimOwnedGames(ownedEmpty, FETCHED_AT).games).toEqual([]);
  });

  it("rejects bodies without a response object", () => {
    expect(() => trimOwnedGames({ nope: true }, FETCHED_AT)).toThrow(SteamError);
    expect(() => trimOwnedGames(null, FETCHED_AT)).toThrowError(
      expect.objectContaining({ code: "bad_response" }),
    );
  });

  it("handles a 20,000-game library", () => {
    const games = Array.from({ length: 20_000 }, (_, index) => ({
      appid: index + 1,
      name: `Game ${index + 1}`,
      playtime_forever: index,
      rtime_last_played: index % 3 === 0 ? 0 : 1_700_000_000 + index,
      img_icon_url: "0123456789abcdef0123456789abcdef01234567",
    }));
    const library = trimOwnedGames({ response: { game_count: games.length, games } }, FETCHED_AT);
    expect(library.games).toHaveLength(20_000);
    expect(library.games[19_999]?.[MINUTES_TOTAL]).toBe(19_999);
  });
});

describe("trimAppDetails", () => {
  it("keeps public store facts and turns HTML into plain text", () => {
    expect(trimAppDetails(1145360, storeHades)).toEqual({
      appid: 1145360,
      name: "Hades",
      type: "game",
      genres: ["Action", "Indie", "RPG"],
      categories: ["Single-player", "Steam Achievements", "Full controller support"],
      releaseDate: "17 Sep, 2020",
      comingSoon: false,
      shortDescription:
        "Defy the god of the dead as you hack and slash out of the Underworld in this rogue-like dungeon crawler from the creators of Bastion & Transistor.",
      storeUrl: "https://store.steampowered.com/app/1145360/",
    });
  });

  it("drops repeated categories", () => {
    const body = structuredClone(storeHades);
    const data = body["1145360"].data;
    data.categories = [...data.categories, ...data.categories];
    expect(trimAppDetails(1145360, body)?.categories).toEqual([
      "Single-player",
      "Steam Achievements",
      "Full controller support",
    ]);
  });

  it("returns null when Steam reports success: false", () => {
    expect(trimAppDetails(999999999, storeNotFound)).toBeNull();
  });

  it("rejects a body without the requested app", () => {
    expect(() => trimAppDetails(42, storeHades)).toThrowError(
      expect.objectContaining({ code: "bad_response" }),
    );
  });
});

describe("text sanitising", () => {
  it("caps length with an ellipsis", () => {
    const long = "x".repeat(MAX_NAME_LENGTH + 50);
    const cleaned = cleanText(long, MAX_NAME_LENGTH);
    expect(cleaned).toHaveLength(MAX_NAME_LENGTH);
    expect(cleaned.endsWith("…")).toBe(true);
  });

  it("ignores non-strings", () => {
    expect(cleanText(42, 10)).toBe("");
    expect(htmlToText({ html: "<b>x</b>" }, 10)).toBe("");
  });

  it("removes tags and decodes common entities", () => {
    expect(htmlToText("<p>Rock &amp; roll&nbsp;<br/>&lt;3</p>", 100)).toBe("Rock & roll <3");
  });
});

describe("cached library", () => {
  it("round-trips through JSON unchanged", () => {
    const library = trimOwnedGames(ownedGames, FETCHED_AT);
    expect(readCachedLibrary(JSON.parse(JSON.stringify(library)))).toEqual(library);
  });

  it.each([
    ["null", null],
    ["another version", { v: 2, fetchedAt: 1, games: [] }],
    ["a malformed game", { v: 1, fetchedAt: 1, games: [[620, "Portal 2", 10, 0]] }],
    ["a wrong type", { v: 1, fetchedAt: 1, games: [[620, 42, 10, 0, 0]] }],
  ])("treats %s as a cache miss", (_label, value) => {
    expect(readCachedLibrary(value)).toBeNull();
  });
});

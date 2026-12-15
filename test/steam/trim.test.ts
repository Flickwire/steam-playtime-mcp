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
import { MAX_TAG_APPIDS, storeDetailsRequest, tagsRequest, trimStoreDetails } from "../../src/steam/store.ts";
import ownedEmpty from "../fixtures/owned-empty.json";
import ownedGames from "../fixtures/owned-games.json";
import ownedPrivate from "../fixtures/owned-private.json";
import storeItems from "../fixtures/store-items.json";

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

describe("trimStoreDetails", () => {
  it("keeps public store facts and turns HTML into plain text", () => {
    const [found] = trimStoreDetails(storeItems, [900010]);
    expect(found).toEqual({
      appid: 900010,
      status: "ok",
      details: {
        appid: 900010,
        name: "Harbour Ledger",
        type: "game",
        tagIds: [599, 9],
        playerModes: ["Single-player", "Co-op", "Online Co-op"],
        controller: "full",
        developers: ["Tidewater Games", "Second Studio"],
        releaseDate: "2025-04-24",
        comingSoon: false,
        earlyAccess: false,
        hasDemo: true,
        isFree: false,
        reviews: { label: "Very Positive", percentPositive: 91, count: 1200 },
        price: { formatted: "£12.74", discountPercent: 15, discountEnds: "2026-12-17" },
        bundle: null,
        shortDescription: "Balance the books of a failing harbour & its gulls.",
      },
    });
  });

  it("answers in the order asked, whatever Steam leaves out", () => {
    const results = trimStoreDetails(storeItems, [999999999, 900020, 42]);
    expect(results.map(({ appid, status }) => [appid, status])).toEqual([
      [999999999, "not_found"],
      [900020, "ok"],
      [42, "not_found"],
    ]);
  });

  it("always names a country, because Steam answers with nothing without one", () => {
    expect(JSON.parse(storeDetailsRequest([1, 2], "GB"))).toMatchObject({
      ids: [{ appid: 1 }, { appid: 2 }],
      context: { country_code: "GB" },
    });
  });

  it("rejects an answer without items, which is what a missing country gives", () => {
    expect(() => trimStoreDetails({ response: {} }, [1])).toThrowError(
      expect.objectContaining({ code: "bad_response" }),
    );
  });

  it("keeps a full batch of tag lookups well inside Steam's URL limit", () => {
    const longest = Array.from({ length: MAX_TAG_APPIDS }, (_, index) => 9_999_999 - index);
    const query = new URLSearchParams({ input_json: tagsRequest(longest, "US") }).toString();
    expect(query.length).toBeLessThan(5_000);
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

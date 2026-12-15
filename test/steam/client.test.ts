import { describe, expect, it } from "vitest";
import { ownedKey } from "../../src/steam/cache.ts";
import { SteamClient } from "../../src/steam/client.ts";
import type { UpstreamEvent } from "../../src/steam/errors.ts";
import { SteamError } from "../../src/steam/errors.ts";
import type { WishlistQuery } from "../../src/steam/wishlist.ts";
import storeNotFound from "../fixtures/appdetails-not-found.json";
import storeHades from "../fixtures/appdetails-1145360.json";
import ownedGames from "../fixtures/owned-games.json";
import ownedPrivate from "../fixtures/owned-private.json";
import tagList from "../fixtures/tag-list.json";
import wishlist from "../fixtures/wishlist.json";

const API_KEY = "TESTKEY0123456789ABCDEF";
const STEAM_ID = "76561197960287930";

type Responder = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;

function setup(responder: Responder, timeoutMs?: number) {
  const calls: URL[] = [];
  const events: UpstreamEvent[] = [];
  const pending: Promise<unknown>[] = [];
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push(url);
    return responder(url, init);
  }) as typeof fetch;

  return {
    calls,
    events,
    /** Waits for cache writes queued with waitUntil. */
    settle: () => Promise.all(pending),
    client: async () =>
      new SteamClient({
        apiKey: API_KEY,
        cache: await caches.open(`test-${crypto.randomUUID()}`),
        fetch: fakeFetch,
        observe: (event) => events.push(event),
        waitUntil: (promise) => pending.push(promise),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      }),
  };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

async function expectSteamError(promise: Promise<unknown>, code: SteamError["code"]): Promise<SteamError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(SteamError);
  if (!(error instanceof SteamError)) throw new Error("expected a SteamError");
  const steamError = error;
  expect(steamError.code).toBe(code);
  expect(steamError.message).not.toContain(API_KEY);
  expect(steamError.message).not.toContain(STEAM_ID);
  return steamError;
}

describe("SteamClient.getOwnedGames", () => {
  it("asks Steam for names and played free-to-play games, then trims the result", async () => {
    const harness = setup(() => json(ownedGames));
    const library = await (await harness.client()).getOwnedGames(STEAM_ID);

    expect(harness.calls).toHaveLength(1);
    const call = harness.calls[0];
    if (!call) throw new Error("expected one call to Steam");
    expect(`${call.origin}${call.pathname}`).toBe(
      "https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/",
    );
    expect(Object.fromEntries(call.searchParams)).toEqual({
      key: API_KEY,
      steamid: STEAM_ID,
      include_appinfo: "1",
      include_played_free_games: "1",
      skip_unvetted_apps: "0",
      format: "json",
    });
    expect(library.games).toHaveLength(6);
    expect(harness.events).toEqual([
      expect.objectContaining({ upstream: "steam_api", outcome: "ok", status: 200 }),
    ]);
  });

  it("serves a repeat request from the cache", async () => {
    const harness = setup(() => json(ownedGames));
    const client = await harness.client();
    const first = await client.getOwnedGames(STEAM_ID);
    await harness.settle();
    const second = await client.getOwnedGames(STEAM_ID);

    expect(harness.calls).toHaveLength(1);
    expect(second).toEqual(first);
    expect(harness.events.map((event) => event.outcome)).toEqual(["ok", "cache_hit"]);
  });

  it("does not cache a private profile, so fixing the setting works straight away", async () => {
    let privateProfile = true;
    const harness = setup(() => json(privateProfile ? ownedPrivate : ownedGames));
    const client = await harness.client();

    await expectSteamError(client.getOwnedGames(STEAM_ID), "profile_private");
    await harness.settle();
    privateProfile = false;
    const library = await client.getOwnedGames(STEAM_ID);
    expect(library.games).toHaveLength(6);
    expect(harness.calls).toHaveLength(2);
  });

  it.each([
    [429, "rate_limited"],
    [401, "key_rejected"],
    [403, "key_rejected"],
    [500, "steam_unavailable"],
    [503, "steam_unavailable"],
    [400, "bad_response"],
  ] as const)("maps HTTP %i to %s", async (status, code) => {
    const harness = setup(() => new Response("nope", { status }));
    const error = await expectSteamError((await harness.client()).getOwnedGames(STEAM_ID), code);
    expect(error.status).toBe(status);
    expect(harness.events).toEqual([expect.objectContaining({ outcome: code, status })]);
  });

  it("reports invalid JSON as a bad response", async () => {
    const harness = setup(() => new Response("<html>maintenance</html>", { status: 200 }));
    await expectSteamError((await harness.client()).getOwnedGames(STEAM_ID), "bad_response");
  });

  it("reports network failures as Steam being unavailable", async () => {
    const harness = setup(() => {
      throw new TypeError(`fetch failed for ${API_KEY}`);
    });
    await expectSteamError((await harness.client()).getOwnedGames(STEAM_ID), "steam_unavailable");
  });

  it("times out a hung request", async () => {
    const harness = setup(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
      20,
    );
    const error = await expectSteamError(
      (await harness.client()).getOwnedGames(STEAM_ID),
      "steam_unavailable",
    );
    expect(error.message).toContain("timed out");
  });

  it("rejects anything that is not a SteamID64 before calling Steam", async () => {
    const harness = setup(() => json(ownedGames));
    await expect((await harness.client()).getOwnedGames("7656119796028793")).rejects.toThrow(TypeError);
    expect(harness.calls).toHaveLength(0);
  });

  it("never puts the SteamID in a cache key", async () => {
    const key = await ownedKey(STEAM_ID);
    expect(key).not.toContain(STEAM_ID);
    expect(key).toMatch(/\/v1\/owned\/[0-9a-f]{64}$/);
  });
});

describe("SteamClient.getStoreDetails", () => {
  it("returns found, missing and failed apps side by side", async () => {
    const harness = setup((url) => {
      const appid = url.searchParams.get("appids");
      if (appid === "1145360") return json(storeHades);
      if (appid === "999999999") return json(storeNotFound);
      return new Response("slow down", { status: 403 });
    });
    const results = await (await harness.client()).getStoreDetails([1145360, 999999999, 1145360, 7]);

    const [hades, ...rest] = results;
    expect(hades).toMatchObject({ appid: 1145360, status: "ok", details: { name: "Hades" } });
    expect(rest).toEqual([
      { appid: 999999999, status: "not_found" },
      { appid: 7, status: "error", error: "rate_limited" },
    ]);
    expect(harness.calls).toHaveLength(3);
    expect(harness.calls.every((url) => !url.searchParams.has("key"))).toBe(true);
  });

  it("caches found and not-found apps", async () => {
    const harness = setup((url) =>
      json(url.searchParams.get("appids") === "1145360" ? storeHades : storeNotFound),
    );
    const client = await harness.client();
    await client.getStoreDetails([1145360, 999999999]);
    await harness.settle();
    await client.getStoreDetails([1145360, 999999999]);

    expect(harness.calls).toHaveLength(2);
    expect(harness.events.filter((event) => event.outcome === "cache_hit")).toHaveLength(2);
  });

  it("does not cache failures", async () => {
    let fail = true;
    const harness = setup(() => (fail ? new Response("", { status: 502 }) : json(storeHades)));
    const client = await harness.client();
    await expect(client.getStoreDetails([1145360])).resolves.toEqual([
      { appid: 1145360, status: "error", error: "steam_unavailable" },
    ]);
    await harness.settle();
    fail = false;
    await expect(client.getStoreDetails([1145360])).resolves.toMatchObject([{ status: "ok" }]);
  });

  it("accepts between 1 and 10 positive integer IDs", async () => {
    const client = await setup(() => json(storeHades)).client();
    await expect(client.getStoreDetails([])).rejects.toThrow(RangeError);
    await expect(client.getStoreDetails(Array.from({ length: 11 }, (_, index) => index + 1))).rejects.toThrow(
      RangeError,
    );
    await expect(client.getStoreDetails([1.5])).rejects.toThrow(RangeError);
    await expect(client.getStoreDetails([-3])).rejects.toThrow(RangeError);
  });
});

const isCount = (url: URL): boolean => url.pathname.includes("GetWishlistItemCount");

describe("SteamClient.getWishlist", () => {
  const QUERY: WishlistQuery = {
    sort: "rank",
    country: "GB",
    onSale: false,
    releasedOnly: false,
    hasDemo: false,
    offset: 0,
    limit: 50,
  };
  it("reads a page in one call, without the API key, and doesn't cache it", async () => {
    const harness = setup(() => json(wishlist));
    const client = await harness.client();
    const page = await client.getWishlist(STEAM_ID, QUERY);
    expect(page).toMatchObject({ visible: true, totalMatching: 9 });
    await harness.settle();
    await client.getWishlist(STEAM_ID, QUERY);

    expect(harness.calls).toHaveLength(2);
    expect(harness.calls.every((url) => !url.href.includes(API_KEY))).toBe(true);
    expect(harness.events.map((event) => event.upstream)).toEqual(["public_api", "public_api"]);
  });

  it("tells a filter that matches nothing from a wishlist Steam won't show", async () => {
    const sale = { ...QUERY, onSale: true };
    const shown = setup((url) => json({ response: isCount(url) ? { count: 12 } : {} }));
    expect(await (await shown.client()).getWishlist(STEAM_ID, sale)).toMatchObject({ visible: true });

    const hidden = setup(() => json({ response: {} }));
    expect(await (await hidden.client()).getWishlist(STEAM_ID, sale)).toMatchObject({ visible: false });
    expect(hidden.calls).toHaveLength(2);
  });

  it("doesn't ask for the count when there were no filters", async () => {
    const harness = setup(() => json({ response: {} }));
    expect(await (await harness.client()).getWishlist(STEAM_ID, QUERY)).toMatchObject({ visible: false });
    expect(harness.calls).toHaveLength(1);
  });

  it.each([
    [429, "rate_limited"],
    [401, "bad_response"],
    [500, "steam_unavailable"],
  ] as const)("maps HTTP %i to %s, never to a rejected key", async (status, code) => {
    const harness = setup(() => new Response("nope", { status }));
    await expectSteamError((await harness.client()).getWishlist(STEAM_ID, QUERY), code);
  });
});

describe("SteamClient.getTagNames", () => {
  it("caches the names, and carries on without them when Steam fails", async () => {
    let fail = true;
    const harness = setup(() => (fail ? new Response("", { status: 500 }) : json(tagList)));
    const client = await harness.client();
    expect(await client.getTagNames()).toEqual({});
    fail = false;
    expect(await client.getTagNames()).toEqual({ 9: "Strategy", 599: "Simulation" });
    await harness.settle();
    await client.getTagNames();
    expect(harness.calls).toHaveLength(2);
  });
});

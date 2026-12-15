import {
  JsonCache,
  OWNED_TTL_SECONDS,
  STORE_NOT_FOUND_TTL_SECONDS,
  STORE_TTL_SECONDS,
  TAG_NAMES_KEY,
  ownedKey,
  storeKey,
} from "./cache.ts";
import type { Upstream, UpstreamObserver } from "./errors.ts";
import { SteamError } from "./errors.ts";
import type { OwnedLibrary } from "./owned.ts";
import { readCachedLibrary, trimOwnedGames } from "./owned.ts";
import type { StoreDetails, StoreResult } from "./store.ts";
import { MAX_STORE_APPIDS, trimAppDetails } from "./store.ts";
import type { TagNames, WishlistPage, WishlistQuery } from "./wishlist.ts";
import { isFiltered, trimTagNames, trimWishlist, trimWishlistCount, wishlistRequest } from "./wishlist.ts";

export interface SteamClientOptions {
  apiKey: string;
  cache: Cache;
  fetch?: typeof fetch;
  observe?: UpstreamObserver;
  /** Lets cache writes finish after the response is sent. */
  waitUntil?: (promise: Promise<unknown>) => void;
  timeoutMs?: number;
  now?: () => number;
}

const OWNED_GAMES_URL = "https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/";
const WISHLIST_URL = "https://api.steampowered.com/IWishlistService/GetWishlistSortedFiltered/v1/";
const WISHLIST_COUNT_URL = "https://api.steampowered.com/IWishlistService/GetWishlistItemCount/v1/";
const TAG_LIST_URL = "https://api.steampowered.com/IStoreService/GetTagList/v1/";
const APP_DETAILS_URL = "https://store.steampowered.com/api/appdetails";
const STEAM_ID = /^\d{17}$/;
const DEFAULT_TIMEOUT_MS = 8_000;

type CachedStore = { status: "ok"; details: StoreDetails } | { status: "not_found" };

export class SteamClient {
  readonly #apiKey: string;
  readonly #cache: JsonCache;
  readonly #fetch: typeof fetch;
  readonly #observe: UpstreamObserver;
  readonly #waitUntil: (promise: Promise<unknown>) => void;
  readonly #timeoutMs: number;
  readonly #now: () => number;

  constructor(options: SteamClientOptions) {
    this.#apiKey = options.apiKey;
    this.#cache = new JsonCache(options.cache);
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#observe = options.observe ?? (() => {});
    this.#waitUntil = options.waitUntil ?? ((promise) => void promise.catch(() => {}));
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#now = options.now ?? Date.now;
  }

  /** The signed-in user's library, trimmed to five fields per game; cached for 15 minutes. */
  async getOwnedGames(steamId: string): Promise<OwnedLibrary> {
    if (!STEAM_ID.test(steamId)) throw new TypeError("steamId must be a 17-digit SteamID64");

    const key = await ownedKey(steamId);
    const started = this.#now();
    const cached = readCachedLibrary(await this.#cache.get<unknown>(key));
    if (cached) {
      this.#observe({
        upstream: "steam_api",
        outcome: "cache_hit",
        status: null,
        latencyMs: this.#now() - started,
      });
      return cached;
    }

    const url = new URL(OWNED_GAMES_URL);
    url.search = new URLSearchParams({
      key: this.#apiKey,
      steamid: steamId,
      include_appinfo: "1",
      include_played_free_games: "1",
      skip_unvetted_apps: "0",
      format: "json",
    }).toString();

    const library = await this.#call("steam_api", url, (body) => trimOwnedGames(body, this.#now()));
    this.#waitUntil(this.#cache.put(key, library, OWNED_TTL_SECONDS));
    return library;
  }

  /**
   * One page of the signed-in user's wishlist. Never cached, and sent without the
   * API key. `visible` is false when Steam shows no wishlist at all: it is either
   * empty or private, and Steam doesn't say which.
   */
  async getWishlist(steamId: string, query: WishlistQuery): Promise<WishlistPage & { visible: boolean }> {
    if (!STEAM_ID.test(steamId)) throw new TypeError("steamId must be a 17-digit SteamID64");

    const url = new URL(WISHLIST_URL);
    url.search = new URLSearchParams({ input_json: wishlistRequest(steamId, query) }).toString();
    const page = await this.#call("public_api", url, (body) => trimWishlist(body, query));
    if (page.totalMatching > 0) return { ...page, visible: true };
    if (!isFiltered(query)) return { ...page, visible: false };

    // Nothing matched the filters, which looks the same as a private wishlist: ask for the size.
    const countUrl = new URL(WISHLIST_COUNT_URL);
    countUrl.search = new URLSearchParams({ steamid: steamId }).toString();
    const count = await this.#call("public_api", countUrl, trimWishlistCount);
    return { ...page, visible: count > 0 };
  }

  /** Names for store tag IDs, cached for a day. Tags are a bonus, so a failure gives an empty map. */
  async getTagNames(): Promise<TagNames> {
    const started = this.#now();
    const cached = await this.#cache.get<TagNames>(TAG_NAMES_KEY);
    if (cached) {
      this.#observe({
        upstream: "public_api",
        outcome: "cache_hit",
        status: null,
        latencyMs: this.#now() - started,
      });
      return cached;
    }

    const url = new URL(TAG_LIST_URL);
    url.search = new URLSearchParams({ language: "english" }).toString();
    try {
      const names = await this.#call("public_api", url, trimTagNames);
      this.#waitUntil(this.#cache.put(TAG_NAMES_KEY, names, STORE_TTL_SECONDS));
      return names;
    } catch (error) {
      if (error instanceof SteamError) return {};
      throw error;
    }
  }

  /** Public store details for up to 10 apps; each result succeeds or fails on its own. */
  async getStoreDetails(appids: readonly number[]): Promise<StoreResult[]> {
    const unique = [...new Set(appids)];
    if (unique.length === 0 || unique.length > MAX_STORE_APPIDS) {
      throw new RangeError(`between 1 and ${MAX_STORE_APPIDS} app IDs are required`);
    }
    if (!unique.every((id) => Number.isSafeInteger(id) && id > 0)) {
      throw new RangeError("app IDs must be positive integers");
    }
    return Promise.all(unique.map((appid) => this.#storeDetails(appid)));
  }

  async #storeDetails(appid: number): Promise<StoreResult> {
    const key = storeKey(appid);
    const started = this.#now();
    const cached = await this.#cache.get<CachedStore>(key);
    if (cached) {
      this.#observe({
        upstream: "store",
        outcome: "cache_hit",
        status: null,
        latencyMs: this.#now() - started,
      });
      return { appid, ...cached };
    }

    const url = new URL(APP_DETAILS_URL);
    url.search = new URLSearchParams({
      appids: String(appid),
      l: "english",
      filters: "basic,genres,categories,release_date",
    }).toString();

    try {
      const details = await this.#call("store", url, (body) => trimAppDetails(appid, body));
      const entry: CachedStore = details ? { status: "ok", details } : { status: "not_found" };
      this.#waitUntil(this.#cache.put(key, entry, details ? STORE_TTL_SECONDS : STORE_NOT_FOUND_TTL_SECONDS));
      return { appid, ...entry };
    } catch (error) {
      if (error instanceof SteamError) return { appid, status: "error", error: error.code };
      throw error;
    }
  }

  /**
   * One GET to Steam with a timeout, mapped onto SteamError codes. Error details
   * never include the URL, because it carries the API key and the SteamID.
   */
  async #call<T>(upstream: Upstream, url: URL, parse: (body: unknown) => T): Promise<T> {
    const started = this.#now();
    const report = (outcome: Parameters<UpstreamObserver>[0]["outcome"], status: number | null): void =>
      this.#observe({ upstream, outcome, status, latencyMs: this.#now() - started });

    let response: Response;
    try {
      response = await this.#fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === "TimeoutError";
      report("steam_unavailable", null);
      throw new SteamError("steam_unavailable", `${upstream}: ${timedOut ? "timed out" : "network error"}`);
    }

    if (!response.ok) {
      const code = statusToCode(upstream, response.status);
      report(code, response.status);
      throw new SteamError(code, `${upstream}: HTTP ${response.status}`, response.status);
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      report("bad_response", response.status);
      throw new SteamError("bad_response", `${upstream}: invalid JSON`, response.status);
    }

    try {
      const result = parse(body);
      report(result === null ? "not_found" : "ok", response.status);
      return result;
    } catch (error) {
      if (error instanceof SteamError) report(error.code, response.status);
      throw error;
    }
  }
}

function statusToCode(upstream: Upstream, status: number): SteamError["code"] {
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 403) {
    // The store answers throttled IPs with 403; the Web API uses 401/403 for a bad key,
    // and for a method that has stopped accepting calls without one.
    if (upstream === "store") return "rate_limited";
    return upstream === "steam_api" ? "key_rejected" : "bad_response";
  }
  if (status >= 500) return "steam_unavailable";
  return "bad_response";
}

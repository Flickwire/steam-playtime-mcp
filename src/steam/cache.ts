/**
 * Thin wrapper over the Workers Cache API. Entries live in the data centre that
 * served the request and expire on their own; nothing here counts against KV
 * or D1 limits. The Cache API only works on a custom domain, not *.workers.dev.
 *
 * Library entries are keyed by a SHA-256 of the SteamID, so the SteamID never
 * appears in a cache key.
 */

const ORIGIN = "https://cache.playlog.internal";

export const OWNED_TTL_SECONDS = 15 * 60;
export const STORE_TTL_SECONDS = 24 * 60 * 60;
export const STORE_NOT_FOUND_TTL_SECONDS = 60 * 60;

export async function hashId(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const ownedKey = async (steamId: string): Promise<string> =>
  `${ORIGIN}/v1/owned/${await hashId(steamId)}`;

export const storeKey = (appid: number): string => `${ORIGIN}/v1/store/${appid}`;

export const TAG_NAMES_KEY = `${ORIGIN}/v1/tag-names`;

export class JsonCache {
  readonly #cache: Cache;

  constructor(cache: Cache) {
    this.#cache = cache;
  }

  async get<T>(key: string): Promise<T | null> {
    const hit = await this.#cache.match(key);
    return hit ? ((await hit.json()) as T) : null;
  }

  async put(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.#cache.put(
      key,
      new Response(JSON.stringify(value), {
        headers: {
          "content-type": "application/json",
          "cache-control": `max-age=${ttlSeconds}`,
        },
      }),
    );
  }
}

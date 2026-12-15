import { SteamError } from "./errors.ts";
import type { StoreFacts } from "./items.ts";
import { FACTS_REQUEST, isoDate, readStoreItem, storeContext, storeFacts } from "./items.ts";
import { isRecord, nonNegativeInt } from "./json.ts";

/**
 * Steam's wishlist service (IWishlistService), called without the API key.
 * GetWishlistSortedFiltered sorts and filters at Steam's end and attaches store
 * data to the requested slice, so one call answers one page.
 *
 * Valve lists the service in its Web API but doesn't document its behaviour.
 * What the code relies on was checked against the live API in December 2026:
 *
 * - Without a country code, every wishlist comes back empty.
 * - A private wishlist, an empty one and a filter that matches nothing all
 *   answer `{"response":{}}`.
 * - Every matching item is returned, but only those in the slice have `store_item`.
 */

/** Steam's sort_order values. */
const SORT_ORDER = {
  rank: 0,
  name: 1,
  price: 2,
  discount: 3,
  recently_added: 4,
  release_date: 6,
  reviews: 7,
} as const;
export type WishlistSort = keyof typeof SORT_ORDER;
export const WISHLIST_SORTS = [
  "rank",
  "recently_added",
  "discount",
  "price",
  "release_date",
  "reviews",
  "name",
] as const satisfies readonly WishlistSort[];

export const WISHLIST_DEFAULT_LIMIT = 50;
export const WISHLIST_MAX_LIMIT = 100;

export interface WishlistQuery {
  sort: WishlistSort;
  /** ISO 3166-1 alpha-2, upper case. Decides currency and regional availability. */
  country: string;
  onSale: boolean;
  releasedOnly: boolean;
  hasDemo: boolean;
  offset: number;
  limit: number;
}

export interface WishlistItem extends StoreFacts {
  appid: number;
  /** The user's own ranking: 1 is top, null is unranked. */
  rank: number | null;
  /** ISO date. */
  addedOn: string | null;
  /** False when Steam has no store page for it in this country. */
  available: boolean;
}

export interface WishlistPage {
  /** Games matching the filters, across all pages. */
  totalMatching: number;
  items: WishlistItem[];
}

const FILTERS = ["onSale", "releasedOnly", "hasDemo"] as const;
export const isFiltered = (query: WishlistQuery): boolean => FILTERS.some((filter) => query[filter]);

/** The `input_json` parameter for GetWishlistSortedFiltered. */
export function wishlistRequest(steamId: string, query: WishlistQuery): string {
  return JSON.stringify({
    steamid: steamId,
    context: storeContext(query.country),
    data_request: FACTS_REQUEST,
    sort_order: SORT_ORDER[query.sort],
    filters: {
      ...(query.onSale ? { min_discount_percent: 1 } : {}),
      ...(query.hasDemo ? { has_demo: true } : {}),
      ...(query.releasedOnly ? { exclude_types: { exclude_coming_soon: true } } : {}),
    },
    start_index: query.offset,
    page_size: query.limit,
  });
}

function trimItem(appid: number, entry: Record<string, unknown>): WishlistItem {
  const store = readStoreItem(entry.store_item);
  return {
    appid,
    rank: nonNegativeInt(entry.priority) || null,
    addedOn: isoDate(entry.date_added),
    available: store !== null,
    ...storeFacts(appid, store ?? {}),
  };
}

/** Turns a parsed GetWishlistSortedFiltered body into the requested page, keeping only the fields above. */
export function trimWishlist(body: unknown, query: WishlistQuery): WishlistPage {
  if (!isRecord(body) || !isRecord(body.response)) {
    throw new SteamError("bad_response", "GetWishlistSortedFiltered: missing response object");
  }
  const { items } = body.response;
  if (items === undefined) return { totalMatching: 0, items: [] };
  if (!Array.isArray(items)) {
    throw new SteamError("bad_response", "GetWishlistSortedFiltered: items is not an array");
  }
  const page: WishlistItem[] = [];
  for (const entry of items.slice(query.offset, query.offset + query.limit)) {
    const appid = isRecord(entry) ? nonNegativeInt(entry.appid) : 0;
    if (isRecord(entry) && appid > 0) page.push(trimItem(appid, entry));
  }
  return { totalMatching: items.length, items: page };
}

/** GetWishlistItemCount: 0 for an empty or private wishlist. */
export function trimWishlistCount(body: unknown): number {
  if (!isRecord(body) || !isRecord(body.response)) {
    throw new SteamError("bad_response", "GetWishlistItemCount: missing response object");
  }
  return nonNegativeInt(body.response.count);
}

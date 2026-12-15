import { SteamError } from "./errors.ts";
import { isRecord, nonNegativeInt } from "./json.ts";
import { cleanText } from "./sanitise.ts";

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
export const DEFAULT_COUNTRY = "US";
const TAGS_PER_GAME = 8;
const MAX_NAME_LENGTH = 120;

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

export interface Price {
  /** As Steam displays it, e.g. "£14.99". */
  formatted: string;
  discountPercent: number;
  /** ISO date the discount ends, or null. */
  discountEnds: string | null;
}

export interface WishlistItem {
  appid: number;
  name: string;
  /** The user's own ranking: 1 is top, null is unranked. */
  rank: number | null;
  /** ISO date. */
  addedOn: string | null;
  /** False when Steam has no store page for it in this country. */
  available: boolean;
  isDlc: boolean;
  tagIds: number[];
  reviews: { label: string; percentPositive: number; count: number } | null;
  /** Only as precise as the store page: "2027-01-28", "2027-02", "2027-Q1", "2027", or Steam's own wording. */
  releaseDate: string | null;
  comingSoon: boolean;
  earlyAccess: boolean;
  hasDemo: boolean;
  isFree: boolean;
  /** The game bought on its own. */
  price: Price | null;
  /** Set when Steam's best offer is a bundle with other games: not a discount on this game alone. */
  bundle: (Price & { name: string; gameCount: number }) | null;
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
    context: { language: "english", country_code: query.country },
    data_request: {
      include_release: true,
      include_reviews: true,
      include_tag_count: TAGS_PER_GAME,
      include_all_purchase_options: true,
    },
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

const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((entry) => isRecord(entry)) : [];

const isoDate = (unixSeconds: unknown): string | null => {
  const seconds = nonNegativeInt(unixSeconds);
  return seconds > 0 ? new Date(seconds * 1000).toISOString().slice(0, 10) : null;
};

/**
 * Unreleased games carry a placeholder timestamp with a separate precision: "2027"
 * arrives as 31 Dec 2027 with `date_year`. Only what the store page shows is kept.
 */
function releaseDate(release: Record<string, unknown>, comingSoon: boolean): string | null {
  const date = isoDate(release.steam_release_date);
  if (!comingSoon) return date;
  if (date === null) return cleanText(release.custom_release_date_message, 40) || null;
  const year = date.slice(0, 4);
  switch (release.coming_soon_display) {
    case "date_full":
      return date;
    case "date_month":
      return date.slice(0, 7);
    case "date_quarter":
      return `${year}-Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
    default:
      return year;
  }
}

function price(option: Record<string, unknown>): Price | null {
  const formatted = cleanText(option.formatted_final_price, 30);
  if (!formatted) return null;
  // Steam sets these where local rules forbid advertising the price as a discount.
  const hidden =
    option.hide_discount_pct_for_compliance === true || option.price_cannot_be_displayed_as_discount === true;
  const discountPercent = hidden ? 0 : nonNegativeInt(option.discount_pct);
  return {
    formatted,
    discountPercent,
    discountEnds:
      discountPercent > 0 ? isoDate(records(option.active_discounts)[0]?.discount_end_date) : null,
  };
}

const cents = (option: Record<string, unknown>): number => {
  const value = Number(option.final_price_in_cents);
  return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
};

/** Packages sell the game itself; bundles and multi-game packages sell it with others. */
const isSingleGame = (option: Record<string, unknown>): boolean =>
  option.bundleid === undefined && nonNegativeInt(option.included_game_count) <= 1;

function offers(store: Record<string, unknown>): Pick<WishlistItem, "price" | "bundle"> {
  const best = isRecord(store.best_purchase_option) ? store.best_purchase_option : null;
  const single = [...(best ? [best] : []), ...records(store.purchase_options)]
    .filter(isSingleGame)
    .toSorted((a, b) => cents(a) - cents(b))[0];
  const bundlePrice = best && !isSingleGame(best) ? price(best) : null;
  return {
    price: single ? price(single) : null,
    bundle:
      best && bundlePrice
        ? {
            ...bundlePrice,
            name: cleanText(best.purchase_option_name, MAX_NAME_LENGTH) || "Bundle",
            gameCount: nonNegativeInt(best.included_game_count),
          }
        : null,
  };
}

function reviews(store: Record<string, unknown>): WishlistItem["reviews"] {
  const summary = isRecord(store.reviews) ? store.reviews.summary_filtered : undefined;
  if (!isRecord(summary)) return null;
  const count = nonNegativeInt(summary.review_count);
  if (count === 0) return null;
  return {
    label: cleanText(summary.review_score_label, 40),
    percentPositive: nonNegativeInt(summary.percent_positive),
    count,
  };
}

const DLC = 4;

function trimItem(appid: number, entry: Record<string, unknown>): WishlistItem {
  const store: Record<string, unknown> =
    isRecord(entry.store_item) && entry.store_item.success === 1 ? entry.store_item : {};
  const release = isRecord(store.release) ? store.release : {};
  const related = isRecord(store.related_items) ? store.related_items : {};
  const comingSoon = store.is_coming_soon === true;
  return {
    appid,
    name: cleanText(store.name, MAX_NAME_LENGTH) || `App ${appid}`,
    rank: nonNegativeInt(entry.priority) || null,
    addedOn: isoDate(entry.date_added),
    available: store.visible === true,
    isDlc: store.type === DLC,
    tagIds: records(store.tags)
      .map((tag) => nonNegativeInt(tag.tagid))
      .filter((id) => id > 0)
      .slice(0, TAGS_PER_GAME),
    reviews: reviews(store),
    releaseDate: releaseDate(release, comingSoon),
    comingSoon,
    earlyAccess: store.is_early_access === true,
    hasDemo: Array.isArray(related.demos) && related.demos.length > 0,
    isFree: store.is_free === true,
    ...offers(store),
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

/** Store tag names by ID. A plain object, so it is also the cached form. */
export type TagNames = Record<string, string>;

export function trimTagNames(body: unknown): TagNames {
  const tags = isRecord(body) && isRecord(body.response) ? records(body.response.tags) : [];
  if (tags.length === 0) throw new SteamError("bad_response", "GetTagList: no tags");
  const names: TagNames = {};
  for (const tag of tags) {
    const id = nonNegativeInt(tag.tagid);
    const name = cleanText(tag.name, 40);
    if (id > 0 && name) names[id] = name;
  }
  return names;
}

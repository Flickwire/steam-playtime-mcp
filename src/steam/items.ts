import { SteamError } from "./errors.ts";
import { isRecord, nonNegativeInt } from "./json.ts";
import { cleanText } from "./sanitise.ts";

/**
 * Steam's `StoreItem`: the shape IStoreBrowseService and IWishlistService both
 * use for public store data. Both are called without the API key, and both
 * answer with nothing at all if the request names no country.
 *
 * Valve lists neither service's behaviour; what the code relies on was checked
 * against the live API in December 2026.
 */

export const DEFAULT_COUNTRY = "US";
export const MAX_NAME_LENGTH = 120;
const TAGS_PER_ITEM = 8;

/** The `context` every request needs. */
export const storeContext = (country: string) => ({ language: "english", country_code: country });

/** The `data_request` for everything {@link storeFacts} reads. */
export const FACTS_REQUEST = {
  include_release: true,
  include_reviews: true,
  include_tag_count: TAGS_PER_ITEM,
  include_all_purchase_options: true,
} as const;

export interface Price {
  /** As Steam displays it, e.g. "£14.99". */
  formatted: string;
  discountPercent: number;
  /** ISO date the discount ends, or null. */
  discountEnds: string | null;
}

/** Public facts about one store item. No user data. */
export interface StoreFacts {
  name: string;
  type: string;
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

export const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((entry) => isRecord(entry)) : [];

export const isoDate = (unixSeconds: unknown): string | null => {
  const seconds = nonNegativeInt(unixSeconds);
  return seconds > 0 ? new Date(seconds * 1000).toISOString().slice(0, 10) : null;
};

/** The item's data, or null when Steam has no store page for it (unknown, delisted or not sold here). */
export const readStoreItem = (value: unknown): Record<string, unknown> | null =>
  isRecord(value) && value.success === 1 && value.visible === true ? value : null;

export const tagIds = (store: Record<string, unknown>, max: number = TAGS_PER_ITEM): number[] =>
  records(store.tags)
    .map((tag) => nonNegativeInt(tag.tagid))
    .filter((id) => id > 0)
    .slice(0, max);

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

function offers(store: Record<string, unknown>): Pick<StoreFacts, "price" | "bundle"> {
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

function reviews(store: Record<string, unknown>): StoreFacts["reviews"] {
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

/** Steam's item types, as seen on live items. Anything else is "other". */
const TYPES = new Map<unknown, string>([
  [0, "game"],
  [1, "demo"],
  [4, "dlc"],
  [6, "software"],
  [10, "hardware"],
  [11, "soundtrack"],
]);

export function storeFacts(appid: number, store: Record<string, unknown>): StoreFacts {
  const release = isRecord(store.release) ? store.release : {};
  const related = isRecord(store.related_items) ? store.related_items : {};
  const comingSoon = store.is_coming_soon === true;
  return {
    name: cleanText(store.name, MAX_NAME_LENGTH) || `App ${appid}`,
    type: TYPES.get(store.type) ?? "other",
    tagIds: tagIds(store),
    reviews: reviews(store),
    releaseDate: releaseDate(release, comingSoon),
    comingSoon,
    earlyAccess: store.is_early_access === true,
    hasDemo: Array.isArray(related.demos) && related.demos.length > 0,
    isFree: store.is_free === true,
    ...offers(store),
  };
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

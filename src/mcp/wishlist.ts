import { STEAM_PRIVACY_URL } from "../config.ts";
import type { Price, TagNames, WishlistItem, WishlistPage, WishlistQuery } from "../steam/wishlist.ts";
import { encodeCursor } from "./cursor.ts";

/** The wishlist tool's answer. Pure functions: no I/O. */

export const NO_WISHLIST_NOTE =
  "Steam shows no wishlist for this account: it is either empty or private. To share it, the user can set " +
  `"My profile" and "Game details" to Public in Steam's privacy settings (${STEAM_PRIVACY_URL}).`;

export const wishlistQueryKey = (query: Omit<WishlistQuery, "offset">): string =>
  ["wishlist", query.sort, query.country, query.onSale, query.releasedOnly, query.hasDemo, query.limit].join(
    "|",
  );

const priceView = (price: Price) => ({
  price: price.formatted,
  discount_percent: price.discountPercent,
  ...(price.discountEnds ? { discount_ends: price.discountEnds } : {}),
});

/** One row. Facts that are usually false or absent are left out rather than spelled out, to keep pages small. */
function itemView(item: WishlistItem, tags: TagNames) {
  const tagNames = item.tagIds.flatMap((id) => tags[id] ?? []);
  return {
    appid: item.appid,
    name: item.name,
    rank: item.rank,
    added: item.addedOn,
    release_date: item.releaseDate,
    coming_soon: item.comingSoon,
    ...(tagNames.length > 0 ? { tags: tagNames } : {}),
    reviews: item.reviews && {
      label: item.reviews.label,
      percent_positive: item.reviews.percentPositive,
      count: item.reviews.count,
    },
    ...(item.price ? priceView(item.price) : { price: item.isFree ? "Free" : null }),
    ...(item.bundle
      ? { bundle: { name: item.bundle.name, games: item.bundle.gameCount, ...priceView(item.bundle) } }
      : {}),
    ...(item.earlyAccess ? { early_access: true } : {}),
    ...(item.hasDemo ? { has_demo: true } : {}),
    ...(item.isDlc ? { is_dlc: true } : {}),
    ...(item.available ? {} : { unavailable_in_country: true }),
  };
}

export function wishlistView(
  page: WishlistPage & { visible: boolean },
  query: WishlistQuery,
  tags: TagNames,
  nowMs: number,
) {
  const end = query.offset + query.limit;
  return {
    as_of: new Date(nowMs).toISOString(),
    country: query.country,
    total_matching: page.totalMatching,
    items: page.items.map((item) => itemView(item, tags)),
    next_cursor: end < page.totalMatching ? encodeCursor(end, wishlistQueryKey(query)) : null,
    ...(page.visible ? {} : { note: NO_WISHLIST_NOTE }),
  };
}

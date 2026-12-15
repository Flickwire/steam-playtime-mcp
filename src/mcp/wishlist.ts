import { STEAM_PRIVACY_URL } from "../config.ts";
import type { TagNames } from "../steam/items.ts";
import type { WishlistItem, WishlistPage, WishlistQuery } from "../steam/wishlist.ts";
import { encodeCursor } from "./cursor.ts";
import { factsView } from "./item-view.ts";

/** The wishlist tool's answer. Pure functions: no I/O. */

export const NO_WISHLIST_NOTE =
  "Steam shows no wishlist for this account: it is either empty or private. To share it, the user can set " +
  `"My profile" and "Game details" to Public in Steam's privacy settings (${STEAM_PRIVACY_URL}).`;

export const wishlistQueryKey = (query: Omit<WishlistQuery, "offset">): string =>
  ["wishlist", query.sort, query.country, query.onSale, query.releasedOnly, query.hasDemo, query.limit].join(
    "|",
  );

const itemView = (item: WishlistItem, tags: TagNames) => ({
  appid: item.appid,
  name: item.name,
  rank: item.rank,
  added: item.addedOn,
  ...factsView(item, tags),
  ...(item.available ? {} : { unavailable_in_country: true }),
});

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

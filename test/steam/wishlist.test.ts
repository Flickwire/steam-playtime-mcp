import { describe, expect, it } from "vitest";
import { NO_WISHLIST_NOTE, wishlistView } from "../../src/mcp/wishlist.ts";
import { SteamError } from "../../src/steam/errors.ts";
import { trimTagNames } from "../../src/steam/items.ts";
import type { WishlistQuery } from "../../src/steam/wishlist.ts";
import { trimWishlist, trimWishlistCount, wishlistRequest } from "../../src/steam/wishlist.ts";
import tagList from "../fixtures/tag-list.json";
import wishlist from "../fixtures/wishlist.json";

/** Fixture games are invented; their shapes were copied from live answers in December 2026. */

const STEAM_ID = "76561197960287930";
const QUERY: WishlistQuery = {
  sort: "rank",
  country: "GB",
  onSale: false,
  releasedOnly: false,
  hasDemo: false,
  offset: 0,
  limit: 8,
};

const page = trimWishlist(wishlist, QUERY);
const item = (appid: number) => page.items.find((entry) => entry.appid === appid);

const request = (change: Partial<WishlistQuery>): unknown =>
  JSON.parse(wishlistRequest(STEAM_ID, { ...QUERY, ...change }));

describe("wishlistRequest", () => {
  it("always names a country, because Steam answers with nothing without one", () => {
    expect(request({})).toMatchObject({
      steamid: STEAM_ID,
      context: { language: "english", country_code: "GB" },
      sort_order: 0,
      filters: {},
      start_index: 0,
      page_size: 8,
    });
  });

  it("maps sorts, filters and paging onto Steam's fields", () => {
    const change = { sort: "discount", onSale: true, releasedOnly: true, hasDemo: true, offset: 50 } as const;
    expect(request(change)).toMatchObject({
      sort_order: 3,
      filters: { min_discount_percent: 1, has_demo: true, exclude_types: { exclude_coming_soon: true } },
      start_index: 50,
    });
  });
});

describe("trimWishlist", () => {
  it("counts every match but keeps only the requested slice", () => {
    expect(page.totalMatching).toBe(9);
    expect(page.items).toHaveLength(8);
    const second = trimWishlist(wishlist, { ...QUERY, offset: 1, limit: 2 });
    expect(second.items.map((entry) => entry.appid)).toEqual([900020, 900030]);
  });

  it("keeps the cheapest way to buy the game on its own", () => {
    expect(item(900010)).toEqual({
      appid: 900010,
      name: "Harbour Ledger",
      rank: 1,
      addedOn: "2023-11-14",
      available: true,
      type: "game",
      tagIds: [599, 9],
      reviews: { label: "Very Positive", percentPositive: 91, count: 1200 },
      releaseDate: "2025-04-24",
      comingSoon: false,
      earlyAccess: false,
      hasDemo: true,
      isFree: false,
      price: { formatted: "£12.74", discountPercent: 15, discountEnds: "2026-12-17" },
      bundle: null,
    });
  });

  it("never reports a bundle's discount as the game's own", () => {
    expect(item(900020)?.price).toEqual({ formatted: "£14.99", discountPercent: 0, discountEnds: null });
    expect(item(900020)?.bundle).toEqual({
      name: "Permits and Penguins",
      gameCount: 2,
      formatted: "£14.70",
      discountPercent: 43,
      discountEnds: "2026-12-17",
    });
  });

  it("gives unreleased games only the precision the store page shows", () => {
    expect(item(900030)?.releaseDate).toBe("2027");
    expect(item(900040)?.releaseDate).toBe("2027-Q1");
    expect(item(900050)?.releaseDate).toBe("To be announced");
  });

  it.each([
    ["date_full", "2027-03-31"],
    ["date_month", "2027-03"],
    ["something_new", "2027"],
  ])("reads %s as %s", (display, expected) => {
    const body = {
      response: {
        items: [
          {
            appid: 1,
            store_item: {
              success: 1,
              visible: true,
              is_coming_soon: true,
              release: { steam_release_date: 1806476400, coming_soon_display: display },
            },
          },
        ],
      },
    };
    expect(trimWishlist(body, QUERY).items[0]?.releaseDate).toBe(expected);
  });

  it("treats unranked as null and no reviews as null", () => {
    expect(item(900030)).toMatchObject({ rank: null, reviews: null, price: null });
  });

  it("strips control and bidi characters from names", () => {
    expect(item(900040)?.name).toBe("Night Freight");
  });

  it("marks free games, DLC and games with no store page in this country", () => {
    expect(item(900060)).toMatchObject({ isFree: true, price: null });
    expect(item(900070)).toMatchObject({ type: "dlc", price: { formatted: "£6.29" } });
    expect(item(900080)).toMatchObject({ name: "App 900080", available: false });
  });

  it("drops the percentage where Steam says it can't be shown as a discount", () => {
    const option = {
      packageid: 1,
      included_game_count: 1,
      formatted_final_price: "£5.00",
      discount_pct: 50,
      active_discounts: [{ discount_end_date: 1797530400 }],
      price_cannot_be_displayed_as_discount: true,
    };
    const body = {
      response: {
        items: [{ appid: 1, store_item: { success: 1, visible: true, best_purchase_option: option } }],
      },
    };
    expect(trimWishlist(body, QUERY).items[0]?.price).toEqual({
      formatted: "£5.00",
      discountPercent: 0,
      discountEnds: null,
    });
  });

  it("accepts an empty answer and rejects a malformed one", () => {
    expect(trimWishlist({ response: {} }, QUERY)).toEqual({ totalMatching: 0, items: [] });
    expect(() => trimWishlist({ response: { items: {} } }, QUERY)).toThrow(SteamError);
    expect(() => trimWishlist("nope", QUERY)).toThrow(SteamError);
    expect(() => trimWishlistCount(null)).toThrow(SteamError);
    expect(() => trimTagNames({ response: {} })).toThrow(SteamError);
  });
});

describe("wishlistView", () => {
  const view = wishlistView({ ...page, visible: true }, QUERY, trimTagNames(tagList), 0);

  it("names tags, skipping any it doesn't know", () => {
    expect(view.items[0]).toMatchObject({ tags: ["Simulation", "Strategy"] });
    expect(view.items[1]).toMatchObject({ tags: ["Simulation"] });
  });

  it("keeps the bundle apart from the price", () => {
    expect(view.items[1]).toMatchObject({
      price: "£14.99",
      discount_percent: 0,
      bundle: { name: "Permits and Penguins", games: 2, price: "£14.70", discount_percent: 43 },
    });
  });

  it("leaves out flags that don't apply", () => {
    expect(view.items[0]).toMatchObject({ has_demo: true });
    expect(view.items[0]).not.toHaveProperty("early_access");
    expect(view.items[0]).not.toHaveProperty("unavailable_in_country");
    expect(view.items[7]).toMatchObject({ unavailable_in_country: true, price: null });
    expect(view.items[5]).toMatchObject({ price: "Free" });
  });

  it("explains a wishlist Steam won't show, and only then", () => {
    expect(view).not.toHaveProperty("note");
    const hidden = wishlistView({ totalMatching: 0, items: [], visible: false }, QUERY, {}, 0);
    expect(hidden).toMatchObject({ total_matching: 0, next_cursor: null, note: NO_WISHLIST_NOTE });
  });
});

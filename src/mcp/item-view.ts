import type { Price, StoreFacts, TagNames } from "../steam/items.ts";

/** How store facts appear in tool answers. Shared by the store and wishlist tools. */

const priceView = (price: Price) => ({
  price: price.formatted,
  discount_percent: price.discountPercent,
  ...(price.discountEnds ? { discount_ends: price.discountEnds } : {}),
});

/** Facts that are usually false or absent are left out rather than spelled out, to keep answers small. */
export function factsView(facts: StoreFacts, tags: TagNames) {
  const tagNames = facts.tagIds.flatMap((id) => tags[id] ?? []);
  return {
    ...(facts.type === "game" ? {} : { type: facts.type }),
    release_date: facts.releaseDate,
    coming_soon: facts.comingSoon,
    ...(tagNames.length > 0 ? { tags: tagNames } : {}),
    reviews: facts.reviews && {
      label: facts.reviews.label,
      percent_positive: facts.reviews.percentPositive,
      count: facts.reviews.count,
    },
    ...(facts.price ? priceView(facts.price) : { price: facts.isFree ? "Free" : null }),
    ...(facts.bundle
      ? { bundle: { name: facts.bundle.name, games: facts.bundle.gameCount, ...priceView(facts.bundle) } }
      : {}),
    ...(facts.earlyAccess ? { early_access: true } : {}),
    ...(facts.hasDemo ? { has_demo: true } : {}),
  };
}

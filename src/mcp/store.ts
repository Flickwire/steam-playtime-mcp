import type { TagNames } from "../steam/items.ts";
import type { GameRow, OwnedLibrary } from "../steam/owned.ts";
import { APPID } from "../steam/owned.ts";
import type { StoreResult } from "../steam/store.ts";
import { factsView } from "./item-view.ts";
import { view } from "./library.ts";

/** Steam's library list has these types. It leaves out DLC and soundtracks, so their absence proves nothing. */
const LISTED_TYPES = new Set(["game", "demo", "software"]);

/** What the user's library says about an app, so nobody has to page through it to check. */
function ownership(row: GameRow | undefined, type: string | null) {
  if (!row) return type !== null && LISTED_TYPES.has(type) ? { owned: false } : {};
  const { hours_total, last_played } = view(row);
  return { owned: true, hours_total, last_played };
}

/** The store tool's answer. `library` is null when it couldn't be read; ownership is then left out. */
export function storeView(
  results: readonly StoreResult[],
  country: string,
  tags: TagNames,
  library: OwnedLibrary | null,
) {
  const wanted = new Set(results.map((result) => result.appid));
  const owned = new Map(
    library?.games.filter((row) => wanted.has(row[APPID])).map((row) => [row[APPID], row]),
  );
  return {
    country,
    apps: results.map((result) => {
      const details = result.status === "ok" ? result.details : null;
      const mine = library ? ownership(owned.get(result.appid), details?.type ?? null) : {};
      if (!details) return { appid: result.appid, error: "not_found", ...mine };
      return {
        appid: details.appid,
        name: details.name,
        ...mine,
        ...factsView(details, tags),
        player_modes: details.playerModes,
        ...(details.controller ? { controller_support: details.controller } : {}),
        developers: details.developers,
        short_description: details.shortDescription,
      };
    }),
  };
}

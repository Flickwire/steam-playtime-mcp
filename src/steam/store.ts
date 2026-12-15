import { SteamError } from "./errors.ts";
import type { StoreFacts } from "./items.ts";
import { FACTS_REQUEST, readStoreItem, records, storeContext, storeFacts, tagIds } from "./items.ts";
import { isRecord, nonNegativeInt } from "./json.ts";
import { cleanText, htmlToText } from "./sanitise.ts";

/** Public store data by app ID, from IStoreBrowseService/GetItems: one request for a whole batch. */

/** Public store facts for one app. No user data. */
export interface StoreDetails extends StoreFacts {
  appid: number;
  /** How it can be played: "Single-player", "Online Co-op" and so on. */
  playerModes: string[];
  controller: "full" | "partial" | null;
  developers: string[];
  shortDescription: string;
}

export type StoreResult =
  | { appid: number; status: "ok"; details: StoreDetails }
  | { appid: number; status: "not_found" };

export const MAX_STORE_APPIDS = 25;
/** Longer batches risk a URL Steam rejects: about 300 app IDs fail, 105 work. */
export const MAX_TAG_APPIDS = 100;
export const TAGS_PER_TASTE_GAME = 12;
const MAX_DESCRIPTION_LENGTH = 500;

/** Steam's player categories (GetStoreCategories, type 1). Its other categories are mostly platform features. */
const PLAYER_MODES = new Map<unknown, string>([
  [2, "Single-player"],
  [1, "Multi-player"],
  [20, "MMO"],
  [49, "PvP"],
  [36, "Online PvP"],
  [47, "LAN PvP"],
  [37, "Shared/Split Screen PvP"],
  [9, "Co-op"],
  [38, "Online Co-op"],
  [48, "LAN Co-op"],
  [39, "Shared/Split Screen Co-op"],
  [24, "Shared/Split Screen"],
  [27, "Cross-Platform Multiplayer"],
]);
const FULL_CONTROLLER = 28;
const PARTIAL_CONTROLLER = 18;

const itemsRequest = (appids: readonly number[], country: string, dataRequest: object): string =>
  JSON.stringify({
    ids: appids.map((appid) => ({ appid })),
    context: storeContext(country),
    data_request: dataRequest,
  });

export const storeDetailsRequest = (appids: readonly number[], country: string): string =>
  itemsRequest(appids, country, { ...FACTS_REQUEST, include_basic_info: true });

export const tagsRequest = (appids: readonly number[], country: string): string =>
  itemsRequest(appids, country, {
    include_tag_count: TAGS_PER_TASTE_GAME,
    include_best_purchase_option: false,
  });

/** The answer's items by app ID, leaving out those with no store page. */
function readItems(body: unknown): Map<number, Record<string, unknown>> {
  const response = isRecord(body) ? body.response : undefined;
  if (!isRecord(response) || !Array.isArray(response.store_items)) {
    throw new SteamError("bad_response", "GetItems: no store_items");
  }
  const items = new Map<number, Record<string, unknown>>();
  for (const entry of response.store_items) {
    const store = readStoreItem(entry);
    const appid = nonNegativeInt(store?.appid);
    if (store && appid > 0) items.set(appid, store);
  }
  return items;
}

function storeDetails(appid: number, store: Record<string, unknown>): StoreDetails {
  const categories = isRecord(store.categories) ? store.categories : {};
  const basic = isRecord(store.basic_info) ? store.basic_info : {};
  const modes: unknown[] = Array.isArray(categories.supported_player_categoryids)
    ? categories.supported_player_categoryids
    : [];
  const controllers: unknown[] = Array.isArray(categories.controller_categoryids)
    ? categories.controller_categoryids
    : [];
  return {
    appid,
    ...storeFacts(appid, store),
    playerModes: modes.flatMap((id) => PLAYER_MODES.get(id) ?? []),
    controller: controllers.includes(FULL_CONTROLLER)
      ? "full"
      : controllers.includes(PARTIAL_CONTROLLER)
        ? "partial"
        : null,
    developers: records(basic.developers)
      .map((developer) => cleanText(developer.name, 80))
      .filter((name) => name !== "")
      .slice(0, 3),
    shortDescription: htmlToText(basic.short_description, MAX_DESCRIPTION_LENGTH),
  };
}

/** One result per requested app, in the order asked for. */
export function trimStoreDetails(body: unknown, appids: readonly number[]): StoreResult[] {
  const items = readItems(body);
  return appids.map((appid) => {
    const store = items.get(appid);
    return store
      ? { appid, status: "ok", details: storeDetails(appid, store) }
      : { appid, status: "not_found" };
  });
}

/** Tag IDs by app ID, most voted first. */
export function trimTags(body: unknown): Map<number, number[]> {
  return new Map([...readItems(body)].map(([appid, store]) => [appid, tagIds(store, TAGS_PER_TASTE_GAME)]));
}

import type { SteamErrorCode } from "./errors.ts";
import { SteamError } from "./errors.ts";
import { cleanText, htmlToText } from "./sanitise.ts";

/** Public store facts for one app. No user data. */
export interface StoreDetails {
  appid: number;
  name: string;
  type: string;
  genres: string[];
  categories: string[];
  /** Release date as Steam displays it (e.g. "4 Dec, 2020"), or null if unknown. */
  releaseDate: string | null;
  comingSoon: boolean;
  shortDescription: string;
  storeUrl: string;
}

export type StoreResult =
  | { appid: number; status: "ok"; details: StoreDetails }
  | { appid: number; status: "not_found" }
  | { appid: number; status: "error"; error: SteamErrorCode };

export const MAX_STORE_APPIDS = 10;
const MAX_DESCRIPTION_LENGTH = 500;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const descriptions = (value: unknown, max: number): string[] => {
  if (!Array.isArray(value)) return [];
  // Steam sometimes repeats a category (e.g. "DualShock Controller Support" twice).
  const out = new Set<string>();
  for (const item of value) {
    if (!isRecord(item)) continue;
    const text = cleanText(item.description, 60);
    if (text) out.add(text);
    if (out.size === max) break;
  }
  return [...out];
};

/**
 * Turns a parsed `appdetails?appids=<id>` body into store details, or null when
 * Steam reports `success: false` (unknown, delisted or region-locked app).
 */
export function trimAppDetails(appid: number, body: unknown): StoreDetails | null {
  if (!isRecord(body)) throw new SteamError("bad_response", "appdetails: body is not an object");
  const entry = body[String(appid)];
  if (!isRecord(entry)) throw new SteamError("bad_response", "appdetails: no entry for requested app");
  if (entry.success !== true) return null;
  const data = entry.data;
  if (!isRecord(data)) throw new SteamError("bad_response", "appdetails: success without data");

  const release = isRecord(data.release_date) ? data.release_date : {};
  const releaseDate = cleanText(release.date, 40);
  return {
    appid,
    name: cleanText(data.name, 120) || `App ${appid}`,
    type: cleanText(data.type, 20) || "unknown",
    genres: descriptions(data.genres, 10),
    categories: descriptions(data.categories, 20),
    releaseDate: releaseDate || null,
    comingSoon: release.coming_soon === true,
    shortDescription: htmlToText(data.short_description, MAX_DESCRIPTION_LENGTH),
    storeUrl: `https://store.steampowered.com/app/${appid}/`,
  };
}

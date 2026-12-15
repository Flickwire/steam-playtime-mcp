import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { CONTACT_EMAIL, ORPHAN_GRACE_SECONDS, PUBLIC_ORIGIN, TOKEN_LIFETIMES } from "../../src/config.ts";
import {
  DROPPED_IDLE_DAYS,
  DROPPED_MAX_MINUTES,
  LIST_MAX_LIMIT,
  RETURNED_MIN_PRIOR_SHARE,
  SUMMARY_LIST_SIZE,
} from "../../src/mcp/library.ts";
import { TASTE_LIST_SIZE } from "../../src/mcp/taste.ts";
import { TOOL_NAMES } from "../../src/mcp/tools.ts";
import { ERROR_LOG_RETENTION_DAYS, SUMMARY_RETENTION_DAYS } from "../../src/monitoring/rollup.ts";
import { OWNED_TTL_SECONDS, TAG_NAMES_TTL_SECONDS } from "../../src/steam/cache.ts";
import { MAX_STORE_APPIDS } from "../../src/steam/store.ts";
import { WISHLIST_MAX_LIMIT } from "../../src/steam/wishlist.ts";

/** The public pages say what the code does: these tests fail if either drifts. */

const PAGES = ["/", "/docs", "/privacy", "/forget"];
const DAY = 86_400;

async function text(path: string): Promise<string> {
  const response = await exports.default.fetch(`${PUBLIC_ORIGIN}${path}`);
  expect({ path, status: response.status }).toEqual({ path, status: 200 });
  return response.text();
}

describe.each(PAGES)("%s", (path) => {
  it("is served with a strict CSP and Valve's attribution", async () => {
    const response = await exports.default.fetch(`${PUBLIC_ORIGIN}${path}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
    const html = await response.text();
    expect(html).toContain("not affiliated with, sponsored or");
    expect(html).toContain("trademarks of Valve Corporation");
    expect(html).not.toMatch(/<script/i);
  });

  it("links only to pages that exist", async () => {
    const html = await text(path);
    const links = [...html.matchAll(/href="(\/[^"#]*)/g)].map((match) => match[1] ?? "");
    for (const link of new Set(links)) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of links, checked in order for clear failures
      const response = await exports.default.fetch(`${PUBLIC_ORIGIN}${link}`);
      expect({ link, status: response.status }).toEqual({ link, status: 200 });
    }
  });
});

describe("privacy policy", () => {
  it("states the retention periods the code enforces", async () => {
    const html = (await text("/privacy")).replaceAll(/\s+/g, " ");
    expect(html).toContain(`up to ${OWNED_TTL_SECONDS / 60} minutes`);
    expect(html).toContain(`Up to ${TAG_NAMES_TTL_SECONDS / 3600} hours`);
    expect(html).toContain(`Access tokens ${TOKEN_LIFETIMES.accessTokenSeconds / 3600} hour`);
    expect(html).toContain(`after ${TOKEN_LIFETIMES.refreshTokenIdleSeconds / DAY} days unused`);
    expect(html).toContain(`at most ${TOKEN_LIFETIMES.grantMaxAgeSeconds / DAY} days`);
    expect(html).toContain(`error records ${ERROR_LOG_RETENTION_DAYS} days`);
    expect(html).toContain(`${SUMMARY_RETENTION_DAYS} days`);
    expect(ORPHAN_GRACE_SECONDS).toBe(DAY);
    expect(html).toContain("deleted within a day");
    expect(html).toContain(
      `${TOKEN_LIFETIMES.steamSignInStateSeconds / 60} minutes for the Steam step; ${TOKEN_LIFETIMES.browserSessionSeconds / 3600} hour for the sign-in session`,
    );
    expect(html).toContain(`mailto:${CONTACT_EMAIL}`);
  });
});

describe("docs", () => {
  it("describes every tool and the summary's cut-offs as coded", async () => {
    const html = (await text("/docs")).replaceAll(/\s+/g, " ");
    for (const tool of TOOL_NAMES) expect(html).toContain(`<code>${tool}</code>`);
    expect(html).toContain(`up to ${SUMMARY_LIST_SIZE} games in each of five lists`);
    expect(html).toContain(`at least ${RETURNED_MIN_PRIOR_SHARE * 100}% of its hours`);
    expect(html).toContain(
      `under ${DROPPED_MAX_MINUTES / 60} hours and not played for ${DROPPED_IDLE_DAYS} days`,
    );
    expect(html).toContain(`up to ${LIST_MAX_LIMIT.toLocaleString("en-GB")} rows per page`);
    expect(html).toContain(`up to ${TASTE_LIST_SIZE} tags`);
    expect(html).toContain(`with a demo; up to ${WISHLIST_MAX_LIMIT} rows per page`);
    expect(html).toContain(`up to ${MAX_STORE_APPIDS} games`);
    expect(html).toContain(`${OWNED_TTL_SECONDS / 60} minutes old`);
    expect(html).toContain("https://github.com/sponsors/Flickwire");
    expect(html).toContain(`mailto:${CONTACT_EMAIL}`);
  });
});

describe("Worker-rendered pages", () => {
  it("use the shared stylesheet under a CSP that allows only it", async () => {
    const response = await exports.default.fetch(`${PUBLIC_ORIGIN}/sign-in-failed?reason=cancelled`);
    expect(response.headers.get("content-security-policy")).toContain("style-src 'self'");
    expect(await response.text()).toContain('<link rel="stylesheet" href="/style.css">');
  });
});

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_RESOURCE, PUBLIC_ORIGIN } from "../../src/config.ts";
import { MESSAGES } from "../../src/mcp/tools.ts";
import ownedGames from "../fixtures/owned-games.json";
import {
  Browser,
  STEAM_ID,
  fakeOAuthPeers,
  issueTokens,
  location,
  peers,
  steamAnswer,
  tokenRequest,
} from "../support/oauth.ts";

beforeEach(() => {
  fakeOAuthPeers((url) => (url.hostname === "api.steampowered.com" ? Response.json(ownedGames) : undefined));
});

afterEach(() => {
  vi.restoreAllMocks();
});

const steamAccounts = async (): Promise<number> =>
  (
    await env.DB.prepare(`SELECT COUNT(*) AS n FROM "account" WHERE "accountId" = ?1`)
      .bind(STEAM_ID)
      .first<{ n: number }>()
  )?.n ?? 0;

/** POSTs the Forget me form and follows the browser to Steam; returns Steam's sign-in URL. */
async function startForget(browser: Browser): Promise<URL> {
  const response = await browser.post(`${PUBLIC_ORIGIN}/forget/start`, new URLSearchParams());
  expect(response.status).toBe(303);
  return location(response);
}

describe("Forget me", () => {
  it("deletes the user, their grant and their account link after Steam sign-in", async () => {
    const tokens = await issueTokens();
    expect(await steamAccounts()).toBe(1);

    const browser = new Browser();
    const steam = await startForget(browser);
    expect(steam.origin).toBe("https://steamcommunity.com");
    expect(steam.searchParams.get("openid.return_to")).toMatch(
      new RegExp(`^${PUBLIC_ORIGIN}/forget/callback\\?state=`),
    );

    const done = await browser.get(steamAnswer(steam));
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("Your data has been deleted");
    expect(await steamAccounts()).toBe(0);
    expect(browser.cookies.size).toBe(0);

    const refresh = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: peers.clientId,
      resource: MCP_RESOURCE,
    });
    expect(refresh.status).toBe(400);

    // The access token is still a valid JWT for up to an hour, but there is nothing behind it.
    const client = new Client(
      { name: "test", version: "1" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${PUBLIC_ORIGIN}/mcp`), {
        fetch: (input, init) => exports.default.fetch(new Request(input, init)),
        requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } },
      }),
    );
    const result = await client.callTool({ name: "get_play_summary", arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(MESSAGES.not_connected.slice(0, 40));
  });

  it("says so when there is nothing to delete", async () => {
    const browser = new Browser();
    const done = await browser.get(steamAnswer(await startForget(browser)));
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("nothing to delete");
  });

  it("starts from a browser that sends Origin: null on a same-origin post", async () => {
    const response = await new Browser().post(
      `${PUBLIC_ORIGIN}/forget/start`,
      new URLSearchParams(),
      "null",
      "same-origin",
    );
    expect(response.status).toBe(303);
  });

  it("refuses to start from another site", async () => {
    const response = await new Browser().post(
      `${PUBLIC_ORIGIN}/forget/start`,
      new URLSearchParams(),
      "https://evil.example",
    );
    expect(response.status).toBe(403);
  });

  it("deletes nothing when the callback arrives in a different browser", async () => {
    await issueTokens();
    const steam = await startForget(new Browser());
    const done = await new Browser().get(steamAnswer(steam));
    expect(done.status).toBe(400);
    expect(await done.text()).toContain("Nothing was deleted");
    expect(await steamAccounts()).toBe(1);
  });

  it("deletes nothing when Steam does not confirm the sign-in", async () => {
    await issueTokens();
    peers.steamConfirms = false;
    const browser = new Browser();
    const done = await browser.get(steamAnswer(await startForget(browser)));
    expect(done.status).toBe(400);
    expect(await steamAccounts()).toBe(1);
  });
});

describe("security.txt", () => {
  it("names a contact and an expiry under a year away", async () => {
    const response = await exports.default.fetch(`${PUBLIC_ORIGIN}/.well-known/security.txt`);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toMatch(
      /^Contact: https:\/\/github\.com\/Flickwire\/steam-playtime-mcp\/security\/advisories\/new$/m,
    );
    const expires = Date.parse(/^Expires: (.+)$/m.exec(text)?.[1] ?? "");
    expect(expires - Date.now()).toBeGreaterThan(30 * 86_400_000);
    expect(expires - Date.now()).toBeLessThan(365 * 86_400_000);
  });
});

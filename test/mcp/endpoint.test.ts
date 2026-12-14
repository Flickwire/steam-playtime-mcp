import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { MCP_RESOURCE, PUBLIC_ORIGIN } from "../../src/config.ts";
import { MESSAGES } from "../../src/mcp/tools.ts";
import { ownedKey } from "../../src/steam/cache.ts";
import storeHades from "../fixtures/appdetails-1145360.json";
import ownedGames from "../fixtures/owned-games.json";
import ownedPrivate from "../fixtures/owned-private.json";
import { STEAM_ID, fakeOAuthPeers, issueTokens } from "../support/oauth.ts";

/** The MCP endpoint end to end: real tokens from the sign-in flow, Steam faked at the fetch boundary. */

const MCP_URL = `${PUBLIC_ORIGIN}/mcp`;
let steam = { owned: ownedGames as unknown, ownedCalls: 0 };

beforeEach(async () => {
  steam = { owned: ownedGames, ownedCalls: 0 };
  // The owned-games cache would otherwise carry over between tests.
  await caches.default.delete(await ownedKey(STEAM_ID));
  fakeOAuthPeers((url) => {
    if (url.hostname === "api.steampowered.com") {
      steam.ownedCalls += 1;
      return Response.json(steam.owned);
    }
    if (url.hostname === "store.steampowered.com") {
      const appid = url.searchParams.get("appids") ?? "";
      return Response.json(appid === "1145360" ? storeHades : { [appid]: { success: false } });
    }
    return undefined;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

type Mode = "legacy" | { pin: string };

async function connect(token: string, mode: Mode = { pin: "2026-07-28" }): Promise<Client> {
  const client = new Client({ name: "test-client", version: "1.0.0" }, { versionNegotiation: { mode } });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: (input, init) => exports.default.fetch(new Request(input, init)),
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

const TextResult = z.object({ content: z.array(z.object({ text: z.string().optional() })) });
const Game = z.object({ appid: z.number(), name: z.string() });
const Summary = z.object({
  counts: z.object({ owned: z.number(), played: z.number(), never_launched: z.number() }),
  most_played: z.array(Game),
});
const Page = z.object({ games: z.array(Game), next_cursor: z.string().nullable() });
const Store = z.object({ apps: z.array(z.record(z.string(), z.unknown())) });

const textOf = (result: unknown): string =>
  TextResult.parse(result)
    .content.map((block) => block.text ?? "")
    .join("");

async function callJson<T>(
  schema: z.ZodType<T>,
  client: Client,
  name: string,
  args: object = {},
): Promise<T> {
  const result = await client.callTool({ name, arguments: { ...args } });
  expect(result.isError ?? false).toBe(false);
  return schema.parse(JSON.parse(textOf(result)));
}

const appids = (page: z.infer<typeof Page>): number[] => page.games.map((game) => game.appid);

async function waitForErrorRow(code: string): Promise<Record<string, unknown> | null> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    // Polling: the row is written after the response, in waitUntil.
    // oxlint-disable-next-line no-await-in-loop
    const row = await env.DB.prepare(`SELECT * FROM error_log WHERE code = ?1 ORDER BY id DESC LIMIT 1`)
      .bind(code)
      .first();
    if (row) return row;
    // oxlint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

describe("access control", () => {
  it("answers an unauthenticated request with a 401 that points at the resource metadata", async () => {
    const response = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1] ?? "";
    expect(metadataUrl).toBe(`${PUBLIC_ORIGIN}/.well-known/oauth-protected-resource/mcp`);

    // The URL the challenge names must resolve to this resource's metadata.
    const metadata = await exports.default.fetch(metadataUrl);
    expect(metadata.status).toBe(200);
    expect(await metadata.json()).toMatchObject({ resource: MCP_RESOURCE });
  });

  it("rejects a forged token", async () => {
    const response = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: { authorization: "Bearer not.a.jwt", "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
  });

  it("rejects browser calls from origins that are not allow-listed", async () => {
    const { access_token } = await issueTokens();
    const response = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${access_token}`,
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(response.status).toBe(403);
  });
});

describe("tools", () => {
  it("lists three read-only tools with titles, over the 2026-07-28 protocol", async () => {
    const client = await connect((await issueTokens()).access_token);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).toSorted()).toEqual([
      "get_play_summary",
      "get_store_details",
      "list_my_games",
    ]);
    for (const tool of tools) {
      expect(tool.title).toEqual(expect.any(String));
      expect(tool.annotations).toMatchObject({
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: true,
      });
      expect(JSON.stringify(tool.inputSchema)).not.toMatch(/steam_?id/i);
    }
  });

  it("still serves 2025-era clients through the stateless fallback", async () => {
    const client = await connect((await issueTokens()).access_token, "legacy");
    const summary = await callJson(Summary, client, "get_play_summary");
    expect(summary.counts).toEqual({ owned: 6, played: 4, never_launched: 2 });
  });

  it("summarises the signed-in user's library", async () => {
    const client = await connect((await issueTokens()).access_token);
    const summary = await callJson(Summary, client, "get_play_summary");
    expect(summary.counts).toEqual({ owned: 6, played: 4, never_launched: 2 });
    expect(summary.most_played[0]?.name).toBe("Democracy 4");
    expect(JSON.stringify(summary)).not.toContain(STEAM_ID);
  });

  it("pages through the library and caches Steam's answer", async () => {
    const client = await connect((await issueTokens()).access_token);
    const first = await callJson(Page, client, "list_my_games", { sort: "most_played", limit: 2 });
    expect(appids(first)).toEqual([1410710, 620]);
    const second = await callJson(Page, client, "list_my_games", {
      sort: "most_played",
      limit: 2,
      cursor: first.next_cursor,
    });
    expect(appids(second)).toEqual([570, 1145360]);
    expect(steam.ownedCalls).toBe(1);
  });

  it("rejects out-of-range input before reaching Steam", async () => {
    const client = await connect((await issueTokens()).access_token);
    const result = await client.callTool({ name: "list_my_games", arguments: { limit: 500 } });
    expect(result.isError).toBe(true);
    expect(steam.ownedCalls).toBe(0);
  });

  it("returns public store details, app by app", async () => {
    const client = await connect((await issueTokens()).access_token);
    const details = await callJson(Store, client, "get_store_details", { appids: [1145360, 42] });
    expect(details.apps).toEqual([
      expect.objectContaining({ appid: 1145360, name: "Hades", genres: ["Action", "Indie", "RPG"] }),
      { appid: 42, error: "not_found" },
    ]);
  });

  it("tells the user how to fix a private profile, and logs it without the SteamID", async () => {
    steam.owned = ownedPrivate;
    const client = await connect((await issueTokens()).access_token);
    const result = await client.callTool({ name: "get_play_summary", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(MESSAGES.profile_private);

    const row = await waitForErrorRow("profile_private");
    expect(row).toMatchObject({ kind: "tool", name: "get_play_summary" });
    expect(JSON.stringify(row)).not.toContain(STEAM_ID);
    expect(row?.grant_hash).toMatch(/^[0-9a-f]{12}$/);
  });

  it("limits each grant to 30 tool calls a minute", async () => {
    const client = await connect((await issueTokens()).access_token);
    const results = [];
    for (let call = 0; call < 31; call += 1) {
      // Sequential on purpose: the 31st call must come after the first 30.
      // oxlint-disable-next-line no-await-in-loop
      results.push(await client.callTool({ name: "get_play_summary", arguments: {} }));
    }
    expect(results.slice(0, 30).every((result) => !result.isError)).toBe(true);
    expect(results[30]?.isError).toBe(true);
    expect(textOf(results[30])).toBe(MESSAGES.throttled);

    // A different grant is unaffected.
    const other = await connect((await issueTokens()).access_token);
    expect((await other.callTool({ name: "get_play_summary", arguments: {} })).isError ?? false).toBe(false);
  });
});

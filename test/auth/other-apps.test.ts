import { exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { GEMINI_CLI_CLIENT_ID } from "../../src/auth/hosted-clients.ts";
import { MCP_RESOURCE, PUBLIC_ORIGIN } from "../../src/config.ts";
import {
  Browser,
  fakeOAuthPeers,
  location,
  peers,
  pkce,
  signInThroughSteam,
  tokenRequest,
} from "../support/oauth.ts";

/** Cursor and Google's apps, using the settings the docs page tells people to paste. */

const common = {
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

/** As served on 14 Dec 2026. */
const CURSOR = {
  ...common,
  client_id: "https://cursor.com/oauth/mcp-client.json",
  client_name: "Cursor",
  client_uri: "https://cursor.com",
  redirect_uris: [
    "https://www.cursor.com/agents/mcp/oauth/callback",
    "https://www.cursor.com/bot/mcp/oauth/callback",
    "https://grok.com/connectors-oauth-exchange-code/",
    "http://localhost:8787/callback",
    "http://127.0.0.1:8787/callback",
  ],
};

/** As served in December 2026. */
const ANTIGRAVITY = {
  ...common,
  client_id: "https://antigravity.google/oauth/client-metadata.json",
  client_name: "Google Antigravity",
  client_uri: "https://antigravity.google",
  redirect_uris: ["https://antigravity.google/oauth-callback"],
};

const Config = z.object({ mcpServers: z.object({ playlog: z.record(z.string(), z.unknown()) }) });

/** The settings shown on the docs page, parsed, so a typo there fails a test. */
async function documented(id: string): Promise<Record<string, unknown>> {
  const html = await (await exports.default.fetch(`${PUBLIC_ORIGIN}/docs`)).text();
  const block = new RegExp(`<pre id="${id}"><code>([^<]+)</code></pre>`).exec(html)?.[1] ?? "";
  return Config.parse(JSON.parse(block)).mcpServers.playlog;
}

interface App {
  clientId: string;
  redirectUri: string;
  document?: Record<string, unknown>;
}

/** Signs in and approves. Returns the consent page and the token response's status. */
async function connect({ clientId, redirectUri, document }: App) {
  peers.clientId = clientId;
  peers.redirectUri = redirectUri;
  peers.document = document;
  const browser = new Browser();
  const { verifier, challenge } = await pkce();
  const consentUrl = await signInThroughSteam(browser, challenge);
  expect(consentUrl.pathname).toBe("/consent");
  const consent = await browser.get(consentUrl.toString());
  const answer = new URLSearchParams({ decision: "allow", oauth_query: consentUrl.search.slice(1) });
  const callback = location(await browser.post(`${PUBLIC_ORIGIN}/consent`, answer));
  expect(`${callback.origin}${callback.pathname}`).toBe(redirectUri);
  const tokens = await tokenRequest({
    grant_type: "authorization_code",
    code: callback.searchParams.get("code") ?? "",
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
    resource: MCP_RESOURCE,
  });
  return {
    html: await consent.text(),
    formAction: /form-action ([^;]+)/.exec(consent.headers.get("content-security-policy") ?? "")?.[1],
    tokenStatus: tokens.status,
  };
}

beforeEach(() => {
  fakeOAuthPeers();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("other apps", () => {
  it("connects Cursor with its own document as a fixed client ID", async () => {
    expect(await documented("cursor-config")).toEqual({
      url: MCP_RESOURCE,
      auth: { CLIENT_ID: CURSOR.client_id },
    });
    const redirectUri = "http://localhost:8787/callback";
    const result = await connect({ clientId: CURSOR.client_id, redirectUri, document: CURSOR });
    expect(result.tokenStatus).toBe(200);
    expect(result.html).toContain("<code>cursor.com</code>");
    // Chrome checks the redirect after the form against this, and would block it without the last entry.
    expect(result.formAction).toBe("'self' https: http://localhost:8787");
  });

  it("connects Antigravity with no client settings", async () => {
    expect(await documented("antigravity-config")).toEqual({ serverUrl: MCP_RESOURCE });
    const [redirectUri = ""] = ANTIGRAVITY.redirect_uris;
    const result = await connect({ clientId: ANTIGRAVITY.client_id, redirectUri, document: ANTIGRAVITY });
    expect(result.tokenStatus).toBe(200);
    expect(result.formAction).toBe("'self' https:");
  });

  it("connects Gemini CLI with the document Playlog hosts, on any port, without fetching it", async () => {
    expect(await documented("gemini-cli-config")).toEqual({
      httpUrl: MCP_RESOURCE,
      oauth: { enabled: true, clientId: GEMINI_CLI_CLIENT_ID },
    });
    const redirectUri = "http://localhost:52011/oauth/callback";
    const result = await connect({ clientId: GEMINI_CLI_CLIENT_ID, redirectUri });
    expect(result.tokenStatus).toBe(200);
    expect(result.html).toContain("<code>Gemini CLI</code>");
    expect(result.formAction).toBe("'self' https: http://localhost:52011");
    const fetched = vi
      .mocked(globalThis.fetch)
      .mock.calls.map(([input]) => (input instanceof Request ? input.url : String(input)));
    expect(fetched).not.toContain(GEMINI_CLI_CLIENT_ID);
  });

  it("publishes that document at its own client ID, with loopback redirects only", async () => {
    const response = await exports.default.fetch(GEMINI_CLI_CLIENT_ID);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const document = z
      .object({ client_id: z.string(), redirect_uris: z.array(z.string()) })
      .parse(await response.json());
    expect(document.client_id).toBe(GEMINI_CLI_CLIENT_ID);
    for (const uri of document.redirect_uris) expect(uri).toMatch(/^http:\/\/(localhost|127\.0\.0\.1)\//);
  });
});

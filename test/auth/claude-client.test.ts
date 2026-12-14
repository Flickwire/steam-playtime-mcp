import { afterEach, beforeEach, expect, it, vi } from "vitest";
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

/**
 * Claude's real client metadata document (claude.ai, Desktop and mobile), as
 * served on 14 Dec 2026. It lists a grant type this server doesn't offer
 * (jwt-bearer); sign-in must still work.
 */
const CLAUDE_CLIENT_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const CLAUDE_DOCUMENT = {
  client_id: CLAUDE_CLIENT_ID,
  client_name: "Claude",
  client_uri: "https://claude.ai",
  redirect_uris: [CLAUDE_CALLBACK],
  grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

beforeEach(() => {
  fakeOAuthPeers();
  peers.clientId = CLAUDE_CLIENT_ID;
  peers.redirectUri = CLAUDE_CALLBACK;
  peers.document = CLAUDE_DOCUMENT;
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("signs Claude in with its own client metadata document", async () => {
  const browser = new Browser();
  const { verifier, challenge } = await pkce();
  const consentUrl = await signInThroughSteam(browser, challenge);
  expect(consentUrl.pathname).toBe("/consent");

  const consentPage = await browser.get(consentUrl.toString());
  expect(await consentPage.text()).toContain("claude.ai");

  const decision = await browser.post(
    `${PUBLIC_ORIGIN}/consent`,
    new URLSearchParams({ decision: "allow", oauth_query: consentUrl.search.slice(1) }),
  );
  const callback = location(decision);
  expect(`${callback.origin}${callback.pathname}`).toBe(CLAUDE_CALLBACK);

  const tokens = await tokenRequest({
    grant_type: "authorization_code",
    code: callback.searchParams.get("code") ?? "",
    redirect_uri: CLAUDE_CALLBACK,
    client_id: CLAUDE_CLIENT_ID,
    code_verifier: verifier,
    resource: MCP_RESOURCE,
  });
  expect(tokens.status).toBe(200);
});

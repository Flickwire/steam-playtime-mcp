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
 * Claude Code identifies itself with its own client metadata document and an
 * RFC 8252 loopback redirect on a port that changes every session. The
 * document lists the redirect without a port, so the port must be ignored.
 */
const CLIENT_ID = "https://claude.ai/oauth/claude-code-client-metadata";
const DOCUMENT = {
  client_id: CLIENT_ID,
  client_name: "Claude Code",
  redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

beforeEach(() => {
  fakeOAuthPeers();
  peers.clientId = CLIENT_ID;
  peers.document = DOCUMENT;
});

afterEach(() => {
  vi.restoreAllMocks();
});

it.each(["http://localhost:3118/callback", "http://127.0.0.1:52011/callback"])(
  "signs Claude Code in with a loopback redirect on any port (%s)",
  async (redirectUri) => {
    peers.redirectUri = redirectUri;
    const browser = new Browser();
    const { verifier, challenge } = await pkce();
    const afterSignIn = await signInThroughSteam(browser, challenge);
    // Consent is remembered per client, so a second sign-in skips the consent page.
    const callback =
      afterSignIn.pathname === "/consent"
        ? location(
            await browser.post(
              `${PUBLIC_ORIGIN}/consent`,
              new URLSearchParams({ decision: "allow", oauth_query: afterSignIn.search.slice(1) }),
            ),
          )
        : afterSignIn;
    expect(`${callback.origin}${callback.pathname}`).toBe(redirectUri);
    const tokens = await tokenRequest({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code") ?? "",
      redirect_uri: redirectUri,
      client_id: CLIENT_ID,
      code_verifier: verifier,
      resource: MCP_RESOURCE,
    });
    expect(tokens.status).toBe(200);
  },
);

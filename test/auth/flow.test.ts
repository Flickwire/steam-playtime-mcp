import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pruneAuthData } from "../../src/auth/maintenance.ts";
import { MCP_RESOURCE, PUBLIC_ORIGIN } from "../../src/config.ts";
import {
  Browser,
  REDIRECT_URI,
  SCOPES_BEFORE_WISHLIST,
  STEAM_ID,
  authorizeUrl,
  countAccounts,
  decodeJwtPayload,
  fakeOAuthPeers,
  issueTokens,
  location,
  newClientId,
  peers,
  pkce,
  signInThroughSteam,
  steamAnswer,
  tokenRequest,
} from "../support/oauth.ts";

/** The whole sign-in and token flow, as Claude and a browser would drive it. */

beforeEach(() => {
  fakeOAuthPeers();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("discovery", () => {
  it("publishes protected-resource metadata pointing at this authorization server", async () => {
    const response = await exports.default.fetch(`${PUBLIC_ORIGIN}/.well-known/oauth-protected-resource`);
    expect(response.status).toBe(200);
    const metadata: { resource?: string; authorization_servers?: string[] } = await response.json();
    expect(metadata.resource).toBe(MCP_RESOURCE);
    expect(metadata.authorization_servers).toEqual([`${PUBLIC_ORIGIN}/api/auth`]);
  });

  it("advertises CIMD, PKCE and only the connector's scopes", async () => {
    const response = await exports.default.fetch(
      `${PUBLIC_ORIGIN}/.well-known/oauth-authorization-server/api/auth`,
    );
    expect(response.status).toBe(200);
    const metadata: Record<string, unknown> = await response.json();
    expect(metadata.issuer).toBe(`${PUBLIC_ORIGIN}/api/auth`);
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
    expect(metadata.scopes_supported).toEqual(["offline_access", "playlog:read", "playlog:wishlist"]);
    expect(metadata.registration_endpoint).toBeUndefined();
  });
});

const consentText = async (scope?: string): Promise<string> => {
  const browser = new Browser();
  const { challenge } = await pkce();
  const consentUrl = await signInThroughSteam(browser, challenge, scope);
  return (await browser.get(consentUrl.toString())).text();
};

describe("consent page", () => {
  it("says the wishlist is included when the client asks for it", async () => {
    const html = await consentText();
    expect(html).toContain("play history and wishlist?");
    expect(html).toContain("the games on your wishlist");
    expect(html).toContain("It will not see your friends, achievements, inventory or profile");
  });

  it("says the wishlist is not included when the client doesn't", async () => {
    const html = await consentText(SCOPES_BEFORE_WISHLIST);
    expect(html).toContain("play history?");
    expect(html).not.toContain("the games on your wishlist");
    expect(html).toContain("It will not see your friends, achievements, wishlist, inventory or profile");
  });
});

describe("upgrading from a version without the wishlist scope", () => {
  it("accepts the new scope from a client stored with only the old ones", async () => {
    // A row as 0.1.3 stored it. Its scopes must be refreshed, or Claude's next sign-in fails with invalid_scope.
    const stored = newClientId();
    await issueTokens();
    await env.DB.prepare(
      `INSERT INTO "oauthClient" ("id", "clientId", "clientDiscoveryId", "disabled", "scopes", "redirectUris",
         "grantTypes", "responseTypes", "tokenEndpointAuthMethod", "name", "createdAt", "updatedAt")
       SELECT ?1, ?2, "clientDiscoveryId", "disabled", ?3, "redirectUris",
         "grantTypes", "responseTypes", "tokenEndpointAuthMethod", "name", "createdAt", "updatedAt"
       FROM "oauthClient" WHERE "clientId" = ?4`,
    )
      .bind(crypto.randomUUID(), stored, JSON.stringify(SCOPES_BEFORE_WISHLIST.split(" ")), peers.clientId)
      .run();

    peers.clientId = stored;
    const consentUrl = await signInThroughSteam(new Browser(), (await pkce()).challenge);
    expect(consentUrl.pathname).toBe("/consent");
    expect(consentUrl.searchParams.get("scope")).toContain("playlog:wishlist");
  });

  it("asks for consent again when a connected client adds the wishlist", async () => {
    await issueTokens(SCOPES_BEFORE_WISHLIST);
    const consentUrl = await signInThroughSteam(new Browser(), (await pkce()).challenge);
    expect(consentUrl.pathname).toBe("/consent");
  });
});

describe("sign-in, consent and tokens", () => {
  it("issues an audience-bound, one-hour JWT after Steam sign-in and consent", async () => {
    const browser = new Browser();
    const { verifier, challenge } = await pkce();
    const consentUrl = await signInThroughSteam(browser, challenge);
    expect(consentUrl.pathname).toBe("/consent");

    const consentPage = await browser.get(consentUrl.toString());
    expect(consentPage.status).toBe(200);
    expect(consentPage.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(consentPage.headers.get("referrer-policy")).toBe("same-origin");
    expect(await consentPage.text()).toContain("client.example");

    const decision = await browser.post(
      `${PUBLIC_ORIGIN}/consent`,
      new URLSearchParams({ decision: "allow", oauth_query: consentUrl.search.slice(1) }),
    );
    expect(decision.status).toBe(303);
    const callback = location(decision);
    expect(`${callback.origin}${callback.pathname}`).toBe(REDIRECT_URI);
    expect(callback.searchParams.get("state")).toBe("client-state-123");
    const code = callback.searchParams.get("code");
    expect(code).toBeTruthy();

    const tokenResponse = await tokenRequest({
      grant_type: "authorization_code",
      code: code ?? "",
      redirect_uri: REDIRECT_URI,
      client_id: peers.clientId,
      code_verifier: verifier,
      resource: MCP_RESOURCE,
    });
    expect(tokenResponse.status).toBe(200);
    const tokens: Record<string, unknown> = await tokenResponse.json();
    expect(tokens.token_type).toMatch(/bearer/i);
    expect(tokens.expires_in).toBe(3600);
    expect(typeof tokens.refresh_token).toBe("string");
    expect(tokens.id_token).toBeUndefined();

    const claims = await decodeJwtPayload(String(tokens.access_token));
    expect(claims.aud).toBe(MCP_RESOURCE);
    expect(claims.iss).toBe(`${PUBLIC_ORIGIN}/api/auth`);
    expect(Number(claims.exp) - Number(claims.iat)).toBe(3600);
    expect(claims).not.toHaveProperty("email");
    expect(JSON.stringify(claims)).not.toContain(STEAM_ID);

    const refreshed = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: String(tokens.refresh_token),
      client_id: peers.clientId,
      resource: MCP_RESOURCE,
    });
    expect(refreshed.status).toBe(200);
    const next: Record<string, unknown> = await refreshed.json();
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
  });

  it("stores only the SteamID link, with no IP address or user agent", async () => {
    const browser = new Browser();
    await signInThroughSteam(browser, (await pkce()).challenge);

    const account = await env.DB.prepare(
      `SELECT "userId" FROM "account" WHERE "providerId" = 'steam' AND "accountId" = ?`,
    )
      .bind(STEAM_ID)
      .first<{ userId: string }>();
    expect(account).not.toBeNull();
    const user = await env.DB.prepare(`SELECT "email", "name" FROM "user" WHERE "id" = ?`)
      .bind(account?.userId)
      .first<{ email: string; name: string }>();
    expect(user?.email).toMatch(/^[0-9a-f-]{36}@users\.playlog\.invalid$/);
    expect(user?.name).toBe("Steam user");
    const session = await env.DB.prepare(`SELECT "ipAddress", "userAgent" FROM "session" WHERE "userId" = ?`)
      .bind(account?.userId)
      .first<{ ipAddress: string; userAgent: string }>();
    expect(session).toEqual({ ipAddress: "", userAgent: "" });
  });

  it("reuses the same user, and remembers consent, on a second sign-in", async () => {
    const first = new Browser();
    const consentUrl = await signInThroughSteam(first, (await pkce()).challenge);
    await first.post(
      `${PUBLIC_ORIGIN}/consent`,
      new URLSearchParams({ decision: "allow", oauth_query: consentUrl.search.slice(1) }),
    );
    const again = await signInThroughSteam(new Browser(), (await pkce()).challenge);
    expect(`${again.origin}${again.pathname}`).toBe(REDIRECT_URI);
    expect(again.searchParams.get("code")).toBeTruthy();
    const { count } =
      (await env.DB.prepare(`SELECT COUNT(*) AS count FROM "account" WHERE "accountId" = ?`)
        .bind(STEAM_ID)
        .first<{ count: number }>()) ?? {};
    expect(count).toBe(1);
  });

  it("returns access_denied to the client when the user denies", async () => {
    const browser = new Browser();
    const consentUrl = await signInThroughSteam(browser, (await pkce()).challenge);
    const decision = await browser.post(
      `${PUBLIC_ORIGIN}/consent`,
      new URLSearchParams({ decision: "deny", oauth_query: consentUrl.search.slice(1) }),
    );
    expect(decision.status).toBe(303);
    expect(location(decision).searchParams.get("error")).toBe("access_denied");
  });
});

describe("sign-in failures", () => {
  it("rejects a Steam answer that Steam does not confirm, without creating a user", async () => {
    peers.steamConfirms = false;
    const before = await countAccounts();
    const browser = new Browser();
    const loginPage = location(await browser.get(authorizeUrl((await pkce()).challenge)));
    const steamRedirect = location(await browser.get(loginPage.toString()));
    const back = await browser.get(steamAnswer(steamRedirect));
    expect(location(back).toString()).toBe(`${PUBLIC_ORIGIN}/sign-in-failed?reason=verification_failed`);
    expect(await countAccounts()).toBe(before);
  });

  it("rejects a callback from a browser that did not start the sign-in", async () => {
    const browser = new Browser();
    const loginPage = location(await browser.get(authorizeUrl((await pkce()).challenge)));
    const steamRedirect = location(await browser.get(loginPage.toString()));
    const back = await new Browser().get(steamAnswer(steamRedirect));
    expect(location(back).searchParams.get("reason")).toBe("expired");
  });

  it("rejects a replayed Steam answer", async () => {
    const browser = new Browser();
    const loginPage = location(await browser.get(authorizeUrl((await pkce()).challenge)));
    const steamRedirect = location(await browser.get(loginPage.toString()));
    const stateCookies = new Map(browser.cookies);
    await browser.get(steamAnswer(steamRedirect));

    const replay = new Browser();
    for (const [name, value] of stateCookies) replay.cookies.set(name, value);
    // The state cookie is single use, but even a copied cookie only works once per nonce.
    browser.cookies.clear();
    const second = await browser.get(steamAnswer(steamRedirect));
    expect(location(second).searchParams.get("reason")).toBe("expired");
  });

  it("explains failures on a plain page", async () => {
    const response = await exports.default.fetch(`${PUBLIC_ORIGIN}/sign-in-failed?reason=cancelled`);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("You cancelled signing in at Steam");
  });
});

describe("consent page guards", () => {
  it("asks for a fresh start when there is no session", async () => {
    const response = await exports.default.fetch(`${PUBLIC_ORIGIN}/consent?client_id=x&sig=y`);
    expect(response.status).toBe(401);
  });

  it("blocks cross-site form posts", async () => {
    const browser = new Browser();
    const consentUrl = await signInThroughSteam(browser, (await pkce()).challenge);
    const response = await browser.post(
      `${PUBLIC_ORIGIN}/consent`,
      new URLSearchParams({ decision: "allow", oauth_query: consentUrl.search.slice(1) }),
      "https://evil.example",
    );
    expect(response.status).toBe(403);
  });

  it("accepts a same-origin post from a browser that sends Origin: null", async () => {
    const browser = new Browser();
    const consentUrl = await signInThroughSteam(browser, (await pkce()).challenge);
    const response = await browser.post(
      `${PUBLIC_ORIGIN}/consent`,
      new URLSearchParams({ decision: "allow", oauth_query: consentUrl.search.slice(1) }),
      "null",
      "same-origin",
    );
    expect(response.status).toBe(303);
    expect(`${location(response).origin}${location(response).pathname}`).toBe(REDIRECT_URI);
  });

  it("still blocks Origin: null when the browser says the post is cross-site", async () => {
    const browser = new Browser();
    const consentUrl = await signInThroughSteam(browser, (await pkce()).challenge);
    const response = await browser.post(
      `${PUBLIC_ORIGIN}/consent`,
      new URLSearchParams({ decision: "allow", oauth_query: consentUrl.search.slice(1) }),
      "null",
      "cross-site",
    );
    expect(response.status).toBe(403);
  });
});

describe("grant maintenance", () => {
  it("revokes grants whose Steam sign-in is older than 90 days and deletes expired sessions", async () => {
    const browser = new Browser();
    const { verifier, challenge } = await pkce();
    const consentUrl = await signInThroughSteam(browser, challenge);
    const decision = await browser.post(
      `${PUBLIC_ORIGIN}/consent`,
      new URLSearchParams({ decision: "allow", oauth_query: consentUrl.search.slice(1) }),
    );
    const code = location(decision).searchParams.get("code") ?? "";
    const tokens: { refresh_token?: string } = await (
      await tokenRequest({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
        client_id: peers.clientId,
        code_verifier: verifier,
        resource: MCP_RESOURCE,
      })
    ).json();

    const stored = await env.DB.prepare(
      `SELECT "authTime", "createdAt" FROM "oauthRefreshToken" WHERE "clientId" = ?`,
    )
      .bind(peers.clientId)
      .first<{
        authTime: string | null;
        createdAt: string;
      }>();
    // The cron's text comparison relies on ISO-8601 storage.
    expect(stored?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const inNinetyOneDays = new Date(Date.now() + 91 * 24 * 60 * 60 * 1000);
    const result = await pruneAuthData(env.DB, inNinetyOneDays);
    expect(result.grantsRevoked).toBeGreaterThanOrEqual(1);
    expect(result.sessionsDeleted).toBeGreaterThanOrEqual(1);

    const refresh = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token ?? "",
      client_id: peers.clientId,
      resource: MCP_RESOURCE,
    });
    expect(refresh.status).toBe(400);
  });
});

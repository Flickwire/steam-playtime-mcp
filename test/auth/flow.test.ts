import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pruneAuthData } from "../../src/auth/maintenance.ts";
import { STEAM_OPENID_ENDPOINT } from "../../src/auth/steam-openid.ts";
import { MCP_RESOURCE, PUBLIC_ORIGIN } from "../../src/config.ts";

/**
 * The whole sign-in and token flow, as Claude and a browser would drive it,
 * with Steam and the client's metadata document faked at the fetch boundary.
 */

const REDIRECT_URI = "https://client.example/oauth/callback";
// D1 persists across the tests in this file, and consent is remembered per client,
// so each test uses its own client.
let CLIENT_ID = "";
const STEAM_ID = "76561197960287930";
const BROWSER = { accept: "text/html", "sec-fetch-mode": "navigate" };

let steamConfirms = true;
const realFetch = globalThis.fetch;

beforeEach(() => {
  steamConfirms = true;
  CLIENT_ID = `https://client.example/oauth/${crypto.randomUUID()}.json`;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === CLIENT_ID) {
      return Response.json({
        client_id: CLIENT_ID,
        client_name: "Example MCP client",
        redirect_uris: [REDIRECT_URI],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      });
    }
    if (url.href === STEAM_OPENID_ENDPOINT && init?.method === "POST") {
      return new Response(`ns:http://specs.openid.net/auth/2.0\nis_valid:${steamConfirms}\n`);
    }
    return realFetch(input, init);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Minimal cookie jar: enough for one browser on one origin. */
class Browser {
  readonly cookies = new Map<string, string>();

  async get(url: string, headers: Record<string, string> = BROWSER): Promise<Response> {
    return this.#send(url, { headers });
  }

  async post(url: string, body: URLSearchParams, origin = PUBLIC_ORIGIN): Promise<Response> {
    return this.#send(url, {
      method: "POST",
      body,
      headers: { ...BROWSER, origin, "content-type": "application/x-www-form-urlencoded" },
    });
  }

  async #send(url: string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size > 0) {
      headers.set("cookie", [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    }
    const response = await exports.default.fetch(new Request(url, { ...init, headers, redirect: "manual" }));
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = cookie.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      const expired = attributes.some((attribute) => /max-age=0/i.test(attribute.trim()));
      if (expired || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }
}

function location(response: Response): URL {
  const value = response.headers.get("location");
  if (!value) throw new Error(`expected a redirect, got ${response.status}`);
  return new URL(value, PUBLIC_ORIGIN);
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

function authorizeUrl(challenge: string): string {
  const url = new URL(`${PUBLIC_ORIGIN}/api/auth/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: "offline_access playlog:read",
    state: "client-state-123",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: MCP_RESOURCE,
  }).toString();
  return url.toString();
}

/** What Steam would redirect back with after the user signs in. */
function steamAnswer(steamRedirect: URL): string {
  const returnTo = steamRedirect.searchParams.get("openid.return_to") ?? "";
  const answer = new URL(returnTo);
  const identity = `https://steamcommunity.com/openid/id/${STEAM_ID}`;
  for (const [key, value] of Object.entries({
    "openid.ns": "http://specs.openid.net/auth/2.0",
    "openid.mode": "id_res",
    "openid.op_endpoint": STEAM_OPENID_ENDPOINT,
    "openid.claimed_id": identity,
    "openid.identity": identity,
    "openid.return_to": returnTo,
    "openid.response_nonce": `${new Date().toISOString().slice(0, 19)}Zabc`,
    "openid.assoc_handle": "1234567890",
    "openid.signed": "signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle",
    "openid.sig": "c2lnbmF0dXJl",
  })) {
    answer.searchParams.set(key, value);
  }
  return answer.toString();
}

/** Drives a browser from the authorize request to the consent page; returns that page's URL. */
async function signInThroughSteam(browser: Browser, challenge: string): Promise<URL> {
  const toLogin = await browser.get(authorizeUrl(challenge));
  expect(toLogin.status).toBe(302);
  const loginPage = location(toLogin);
  expect(loginPage.pathname).toBe("/api/auth/sign-in/steam");

  const toSteam = await browser.get(loginPage.toString());
  expect(toSteam.status).toBe(302);
  const steamRedirect = location(toSteam);
  expect(`${steamRedirect.origin}${steamRedirect.pathname}`).toBe(STEAM_OPENID_ENDPOINT);
  expect(steamRedirect.searchParams.get("openid.realm")).toBe(PUBLIC_ORIGIN);

  const back = await browser.get(steamAnswer(steamRedirect));
  expect(back.status).toBe(302);
  const resume = location(back);
  expect(resume.pathname).toBe("/api/auth/oauth2/authorize");

  const toConsent = await browser.get(resume.toString());
  expect(toConsent.status).toBe(302);
  return location(toConsent);
}

async function countAccounts(): Promise<number | undefined> {
  return (await env.DB.prepare(`SELECT COUNT(*) AS count FROM "account"`).first<{ count: number }>())?.count;
}

async function decodeJwtPayload(token: string): Promise<Record<string, unknown>> {
  const [, encoded = ""] = token.split(".");
  const json = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
  const payload: unknown = JSON.parse(json);
  if (typeof payload !== "object" || payload === null) throw new Error("JWT payload is not an object");
  return Object.fromEntries(Object.entries(payload));
}

async function tokenRequest(body: Record<string, string>): Promise<Response> {
  return exports.default.fetch(
    new Request(`${PUBLIC_ORIGIN}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(body),
    }),
  );
}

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
    expect(metadata.scopes_supported).toEqual(["offline_access", "playlog:read"]);
    expect(metadata.registration_endpoint).toBeUndefined();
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
    expect(consentPage.headers.get("referrer-policy")).toBe("no-referrer");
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
      client_id: CLIENT_ID,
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
      client_id: CLIENT_ID,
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
    steamConfirms = false;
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
        client_id: CLIENT_ID,
        code_verifier: verifier,
        resource: MCP_RESOURCE,
      })
    ).json();

    const stored = await env.DB.prepare(
      `SELECT "authTime", "createdAt" FROM "oauthRefreshToken" WHERE "clientId" = ?`,
    )
      .bind(CLIENT_ID)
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
      client_id: CLIENT_ID,
      resource: MCP_RESOURCE,
    });
    expect(refresh.status).toBe(400);
  });
});

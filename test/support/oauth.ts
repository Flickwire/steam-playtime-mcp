import { env, exports } from "cloudflare:workers";
import { expect, vi } from "vitest";
import { STEAM_OPENID_ENDPOINT } from "../../src/auth/steam-openid.ts";
import { MCP_RESOURCE, MCP_SCOPES, PUBLIC_ORIGIN } from "../../src/config.ts";

/**
 * Drives the sign-in and token flow as Claude and a browser would, with Steam's
 * OpenID check and the client's metadata document faked at the fetch boundary.
 */

export const REDIRECT_URI = "https://client.example/oauth/callback";
export const STEAM_ID = "76561197960287930";
const BROWSER = { accept: "text/html", "sec-fetch-mode": "navigate" };

/**
 * The client and Steam answer for the current test. D1 persists across the
 * tests in a file and consent is remembered per client, so each test gets its
 * own client from {@link fakeOAuthPeers}.
 */
export const peers: {
  clientId: string;
  redirectUri: string;
  steamConfirms: boolean;
  /** Replaces the default client metadata document, e.g. with Claude's real one. */
  document?: Record<string, unknown> | undefined;
} = { clientId: "", redirectUri: "", steamConfirms: true };

type FetchArgs = Parameters<typeof fetch>;

// Each client has its own host: Better Auth limits how often it fetches metadata documents from one origin.
export const newClientId = (): string => `https://${crypto.randomUUID()}.client.example/oauth/client.json`;

/**
 * Fakes the client metadata document and Steam's check_authentication.
 * `other` answers anything else (Steam's Web API, for example); unanswered
 * requests go to the real network.
 */
export function fakeOAuthPeers(other?: (url: URL, init: FetchArgs[1]) => Response | undefined): void {
  peers.steamConfirms = true;
  peers.clientId = newClientId();
  peers.redirectUri = REDIRECT_URI;
  peers.document = undefined;
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === peers.clientId) {
      if (peers.document) return Response.json(peers.document);
      return Response.json({
        client_id: peers.clientId,
        client_name: "Example MCP client",
        redirect_uris: [REDIRECT_URI],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      });
    }
    if (url.href === STEAM_OPENID_ENDPOINT && init?.method === "POST") {
      return new Response(`ns:http://specs.openid.net/auth/2.0\nis_valid:${peers.steamConfirms}\n`);
    }
    return other?.(url, init) ?? realFetch(input, init);
  });
}

/** Minimal cookie jar: enough for one browser on one origin. */
export class Browser {
  readonly cookies = new Map<string, string>();

  async get(url: string, headers: Record<string, string> = BROWSER): Promise<Response> {
    return this.#send(url, { headers });
  }

  /**
   * A form post. Real browsers send "Origin: null" under some referrer policies,
   * so tests can set the Origin and Sec-Fetch-Site headers a browser would send.
   */
  async post(
    url: string,
    body: URLSearchParams,
    origin = PUBLIC_ORIGIN,
    fetchSite?: "same-origin" | "cross-site",
  ): Promise<Response> {
    const headers: Record<string, string> = {
      ...BROWSER,
      origin,
      "content-type": "application/x-www-form-urlencoded",
    };
    if (fetchSite) headers["sec-fetch-site"] = fetchSite;
    return this.#send(url, { method: "POST", body, headers });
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

export function location(response: Response): URL {
  const value = response.headers.get("location");
  if (!value) throw new Error(`expected a redirect, got ${response.status}`);
  return new URL(value, PUBLIC_ORIGIN);
}

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

export const ALL_SCOPES = MCP_SCOPES.join(" ");
/** What every connection approved before 0.2.0 holds. */
export const SCOPES_BEFORE_WISHLIST = "offline_access playlog:read";

export function authorizeUrl(challenge: string, scope = ALL_SCOPES): string {
  const url = new URL(`${PUBLIC_ORIGIN}/api/auth/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: peers.clientId,
    redirect_uri: peers.redirectUri,
    scope,
    state: "client-state-123",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: MCP_RESOURCE,
  }).toString();
  return url.toString();
}

/** What Steam would redirect back with after the user signs in. */
export function steamAnswer(steamRedirect: URL): string {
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
export async function signInThroughSteam(
  browser: Browser,
  challenge: string,
  scope = ALL_SCOPES,
): Promise<URL> {
  const toLogin = await browser.get(authorizeUrl(challenge, scope));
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

export async function countAccounts(): Promise<number | undefined> {
  return (await env.DB.prepare(`SELECT COUNT(*) AS count FROM "account"`).first<{ count: number }>())?.count;
}

export async function decodeJwtPayload(token: string): Promise<Record<string, unknown>> {
  const [, encoded = ""] = token.split(".");
  const json = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
  const payload: unknown = JSON.parse(json);
  if (typeof payload !== "object" || payload === null) throw new Error("JWT payload is not an object");
  return Object.fromEntries(Object.entries(payload));
}

export async function tokenRequest(body: Record<string, string>): Promise<Response> {
  return exports.default.fetch(
    new Request(`${PUBLIC_ORIGIN}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(body),
    }),
  );
}

/** The whole flow for a fresh client: Steam sign-in, consent, code exchange. Returns the token response. */
export async function issueTokens(
  scope = ALL_SCOPES,
): Promise<{ access_token: string; refresh_token: string }> {
  peers.clientId = newClientId();
  const browser = new Browser();
  const { verifier, challenge } = await pkce();
  const consentUrl = await signInThroughSteam(browser, challenge, scope);
  const decision = await browser.post(
    `${PUBLIC_ORIGIN}/consent`,
    new URLSearchParams({ decision: "allow", oauth_query: consentUrl.search.slice(1) }),
  );
  const code = location(decision).searchParams.get("code") ?? "";
  const response = await tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: peers.redirectUri,
    client_id: peers.clientId,
    code_verifier: verifier,
    resource: MCP_RESOURCE,
  });
  expect(response.status).toBe(200);
  const tokens: { access_token?: unknown; refresh_token?: unknown } = await response.json();
  return { access_token: String(tokens.access_token), refresh_token: String(tokens.refresh_token) };
}

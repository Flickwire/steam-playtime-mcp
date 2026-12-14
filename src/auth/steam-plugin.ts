import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { TOKEN_LIFETIMES } from "../config.ts";
import { SteamSignInError, steamLoginUrl, verifySteamAssertion } from "./steam-openid.ts";

/**
 * Better Auth plugin for "Sign in through Steam".
 *
 * The OAuth provider sends a user without a session to the login page
 * (`/api/auth/sign-in/steam`) with the authorization request in the query
 * string. We keep that request in a short-lived signed cookie, send the user to
 * Steam, verify Steam's answer on the callback, create the user and a browser
 * session, and send the user back to `/oauth2/authorize`. That endpoint now
 * finds a session and continues to the consent page.
 *
 * No database writes happen until Steam has confirmed the SteamID.
 */

export const STEAM_PROVIDER_ID = "steam";
const STATE_COOKIE = "steam_state";
const SIGN_IN_FAILED_PATH = "/sign-in-failed";

export interface SteamSignInOptions {
  /** Used for the check_authentication call to Steam. */
  fetch?: typeof fetch;
  /** Told how each sign-in attempt ended: "ok" or the failure reason. For metrics only. */
  observe?: (outcome: string) => void;
}

interface SignInState {
  /** Random nonce, also carried in Steam's return_to, binding the round trip to this browser. */
  n: string;
  /** The authorization request to resume. */
  q: string;
  /** Unix milliseconds when the sign-in started. */
  t: number;
}

// The handlers read the raw URL; this only lets any query through validation,
// including repeated keys such as the provider's `ba_param` list.
const passthroughQuery = z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional();

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/**
 * The provider's signed login redirect, minus its signature fields and any
 * prompt=login, which would otherwise send the user straight back here.
 */
export function toAuthorizeQuery(incoming: URLSearchParams): URLSearchParams {
  const query = new URLSearchParams();
  for (const [key, value] of incoming) {
    if (key === "sig" || key === "exp" || key.startsWith("ba_")) continue;
    if (key === "prompt") {
      const prompts = value.split(" ").filter((prompt) => prompt && prompt !== "login");
      if (prompts.length > 0) query.set("prompt", prompts.join(" "));
      continue;
    }
    query.append(key, value);
  }
  return query;
}

function parseState(raw: string | false | null): SignInState | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      typeof value === "object" &&
      value !== null &&
      "n" in value &&
      "q" in value &&
      "t" in value &&
      typeof value.n === "string" &&
      typeof value.q === "string" &&
      typeof value.t === "number"
    ) {
      return { n: value.n, q: value.q, t: value.t };
    }
  } catch {
    // A tampered or truncated cookie fails signature checks first; this is belt and braces.
  }
  return null;
}

export const steamSignIn = (options: SteamSignInOptions = {}) =>
  ({
    id: "steam-sign-in",
    endpoints: {
      steamSignInStart: createAuthEndpoint(
        "/sign-in/steam",
        { method: "GET", query: passthroughQuery },
        async (ctx) => {
          const origin = new URL(ctx.context.baseURL).origin;
          const failed = (reason: string) => {
            options.observe?.(reason);
            return ctx.redirect(`${origin}${SIGN_IN_FAILED_PATH}?reason=${reason}`);
          };
          if (!ctx.request) throw failed("invalid_request");

          const query = toAuthorizeQuery(new URL(ctx.request.url).searchParams);
          if (!query.get("client_id") || !query.get("redirect_uri")) throw failed("invalid_request");

          const state: SignInState = { n: randomToken(), q: query.toString(), t: Date.now() };
          const cookie = ctx.context.createAuthCookie(STATE_COOKIE, {
            maxAge: TOKEN_LIFETIMES.steamSignInStateSeconds,
          });
          await ctx.setSignedCookie(cookie.name, JSON.stringify(state), ctx.context.secret, {
            ...cookie.attributes,
            sameSite: "lax",
            httpOnly: true,
          });

          throw ctx.redirect(steamLoginUrl(callbackUrl(ctx.context.baseURL, state.n), origin));
        },
      ),

      steamSignInCallback: createAuthEndpoint(
        "/sign-in/steam/callback",
        { method: "GET", query: passthroughQuery },
        async (ctx) => {
          const origin = new URL(ctx.context.baseURL).origin;
          const failed = (reason: string) => {
            options.observe?.(reason);
            return ctx.redirect(`${origin}${SIGN_IN_FAILED_PATH}?reason=${reason}`);
          };
          if (!ctx.request) throw failed("invalid_request");

          const cookie = ctx.context.createAuthCookie(STATE_COOKIE);
          const state = parseState(await ctx.getSignedCookie(cookie.name, ctx.context.secret));
          // Single use: clear the state whatever happens next.
          ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });

          const params = new URL(ctx.request.url).searchParams;
          if (
            !state ||
            params.get("state") !== state.n ||
            Date.now() - state.t > TOKEN_LIFETIMES.steamSignInStateSeconds * 1000
          ) {
            throw failed("expired");
          }

          let steamId: string;
          try {
            steamId = await verifySteamAssertion(
              params,
              callbackUrl(ctx.context.baseURL, state.n),
              options.fetch,
            );
          } catch (error) {
            if (error instanceof SteamSignInError) throw failed(error.code);
            throw error;
          }

          const account = await ctx.context.adapter.findOne<{ userId: string }>({
            model: "account",
            where: [
              { field: "providerId", value: STEAM_PROVIDER_ID },
              { field: "accountId", value: steamId },
            ],
          });
          const user = account
            ? await ctx.context.internalAdapter.findUserById(account.userId)
            : (
                await ctx.context.internalAdapter.createOAuthUser(
                  {
                    // Better Auth requires an email. A random, undeliverable one keeps
                    // the SteamID out of the user table; it lives only on the account row.
                    email: `${crypto.randomUUID()}@users.playlog.invalid`,
                    emailVerified: false,
                    name: "Steam user",
                  },
                  { providerId: STEAM_PROVIDER_ID, accountId: steamId },
                )
              ).user;
          if (!user) throw failed("server_error");

          // No IP address or user agent is stored with the session.
          const session = await ctx.context.internalAdapter.createSession(user.id, false, {
            ipAddress: "",
            userAgent: "",
          });
          await setSessionCookie(ctx, { session, user });
          options.observe?.("ok");

          throw ctx.redirect(`${ctx.context.baseURL}/oauth2/authorize?${state.q}`);
        },
      ),
    },
  }) satisfies BetterAuthPlugin;

function callbackUrl(baseURL: string, nonce: string): string {
  return `${baseURL}/sign-in/steam/callback?state=${encodeURIComponent(nonce)}`;
}

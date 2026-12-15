import { deleteSteamUser } from "../auth/maintenance.ts";
import { readCookie, signState, verifyState } from "../auth/signed-state.ts";
import { SteamSignInError, steamLoginUrl, verifySteamAssertion } from "../auth/steam-openid.ts";
import { PUBLIC_ORIGIN, TOKEN_LIFETIMES } from "../config.ts";
import type { Telemetry } from "../monitoring/telemetry.ts";
import { ownedKey } from "../steam/cache.ts";
import { isSameOriginPost, page } from "./html.ts";

/**
 * "Forget me": deletes everything held for a SteamID, after the user proves
 * it is theirs by signing in through Steam. The intent is a POST from /forget
 * (same origin only); the Steam round trip is bound to that browser by a
 * signed, single-use, 10-minute cookie, so nobody can trigger a deletion for
 * someone else with a link.
 */

const COOKIE = "__Host-playlog.forget";
const PURPOSE = "forget";
export const FORGET_CALLBACK = `${PUBLIC_ORIGIN}/forget/callback`;
const MAX_AGE_MS = TOKEN_LIFETIMES.steamSignInStateSeconds * 1000;

const cookie = (value: string, maxAge: number): string =>
  `${COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;

const FAILURES: Record<string, string> = {
  cancelled: "You cancelled signing in at Steam, so nothing was deleted.",
  expired:
    "The request took too long or was started in another browser. Nothing was deleted; please start again.",
  steam_unavailable: "Steam didn't respond, so nothing was deleted. Please try again in a few minutes.",
  verification_failed: "Steam couldn't confirm the sign-in, so nothing was deleted. Please try again.",
  invalid_assertion: "Steam's answer didn't check out, so nothing was deleted. Please try again.",
};

const again = `<p><a href="/forget">Back to Forget me</a></p>`;

/** POST /forget/start: sets the state cookie and sends the browser to Steam. */
export async function startForget(request: Request, secret: string): Promise<Response> {
  if (!isSameOriginPost(request)) {
    return page("Not allowed", `<h1>Not allowed</h1><p>Start from the Forget me page.</p>${again}`, 403);
  }
  const nonce = crypto.randomUUID();
  const state = await signState(secret, PURPOSE, nonce, Date.now());
  const returnTo = `${FORGET_CALLBACK}?state=${nonce}`;
  return new Response(null, {
    status: 303,
    headers: {
      location: steamLoginUrl(returnTo, PUBLIC_ORIGIN),
      "set-cookie": cookie(state, TOKEN_LIFETIMES.steamSignInStateSeconds),
      "cache-control": "no-store",
    },
  });
}

export interface ForgetDeps {
  secret: string;
  db: D1Database;
  cache: Cache;
  telemetry: Telemetry;
  fetch?: typeof fetch;
}

/** GET /forget/callback: checks the state and Steam's answer, then deletes. */
export async function finishForget(request: Request, deps: ForgetDeps): Promise<Response> {
  const clear = cookie("", 0);
  const fail = (reason: string): Response => {
    deps.telemetry.failure({
      kind: "sign_in",
      name: "forget",
      code: reason,
      status: null,
      message: `forget ${reason}`,
    });
    const response = page(
      "Nothing deleted",
      `<h1>Nothing was deleted</h1><p>${FAILURES[reason] ?? FAILURES.expired}</p>${again}`,
      400,
    );
    response.headers.append("set-cookie", clear);
    return response;
  };

  const params = new URL(request.url).searchParams;
  const stored = readCookie(request, COOKIE);
  const nonce = stored ? await verifyState(deps.secret, PURPOSE, stored, MAX_AGE_MS, Date.now()) : null;
  if (!nonce || params.get("state") !== nonce) return fail("expired");

  let steamId: string;
  try {
    steamId = await verifySteamAssertion(params, `${FORGET_CALLBACK}?state=${nonce}`, deps.fetch);
  } catch (error) {
    if (error instanceof SteamSignInError) return fail(error.code);
    throw error;
  }

  const deleted = await deleteSteamUser(deps.db, steamId);
  await deps.cache.delete(await ownedKey(steamId));
  deps.telemetry.forgotten(deleted);

  const response = page(
    deleted ? "Deleted" : "Nothing to delete",
    deleted
      ? `<h1>Your data has been deleted</h1>
<p>Playlog no longer holds your SteamID, your connections to Claude or other apps, or any cached play history.
None of them can use Playlog for this Steam account until you connect it again.</p>
<p>Nothing on Steam has changed. You can also remove Playlog from each app's settings.</p>`
      : `<h1>There was nothing to delete</h1>
<p>Playlog holds no data for this Steam account. Any cached play history has been cleared.</p>`,
  );
  response.headers.append("set-cookie", clear);
  return response;
}

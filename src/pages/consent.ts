import type { Auth } from "../auth/auth.ts";
import { hostedClientName } from "../auth/hosted-clients.ts";
import { AUTH_BASE_PATH, PUBLIC_ORIGIN, WISHLIST_SCOPE } from "../config.ts";
import { escapeHtml, isSameOriginPost, page } from "./html.ts";

/**
 * The consent step. The OAuth provider redirects here with the signed
 * authorization request in the query string once the user has signed in
 * through Steam. Approving or denying posts back here; we pass the answer to
 * Better Auth's consent endpoint and redirect the browser wherever it says.
 *
 * CSRF: the session cookie is SameSite=Lax, so a cross-site POST arrives without
 * it, and the Origin header must be our own.
 */

/**
 * A readable name for the client: the host of a Client ID Metadata Document URL, else the raw ID.
 * A document Playlog hosts for another app goes by that app's name, not by Playlog's own host.
 */
function describeClient(clientId: string): string {
  try {
    const url = new URL(clientId);
    if (url.protocol === "https:") return hostedClientName(url) ?? url.host;
  } catch {
    // Not a URL: a pre-registered or dynamically registered client ID.
  }
  return clientId;
}

/** The origin of a loopback redirect (an app on the user's own computer), e.g. "http://localhost:8787". */
function loopbackOrigin(redirectUri: string | null): string | undefined {
  if (!redirectUri || !URL.canParse(redirectUri)) return undefined;
  const { protocol, hostname, origin } = new URL(redirectUri);
  return protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1") ? origin : undefined;
}

export async function renderConsent(request: Request, auth: Auth): Promise<Response> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return page(
      "Session expired",
      "<h1>Your sign-in has expired</h1><p>Go back to the app you came from and connect Playlog for Steam again.</p>",
      401,
    );
  }

  const query = new URL(request.url).searchParams;
  const clientId = query.get("client_id");
  if (!clientId || !query.has("sig")) {
    return page(
      "Invalid request",
      "<h1>This link is not valid</h1><p>Start again from the app you want to connect.</p>",
      400,
    );
  }

  const client = escapeHtml(describeClient(clientId));
  const oauthQuery = escapeHtml(query.toString());
  // Only promise what this request asks for: older clients may not ask for the wishlist.
  const wishlist = (query.get("scope") ?? "").split(" ").includes(WISHLIST_SCOPE);
  return page(
    "Allow access",
    `<h1>Allow <code>${client}</code> to read your Steam play history${wishlist ? " and wishlist" : ""}?</h1>
<p>It will be able to see, for the Steam account you just signed in with:</p>
<ul><li>the games you own</li><li>how long you have played each one, in total and in the last two weeks</li><li>when you last played each one</li>${wishlist ? "<li>the games on your wishlist, when you added them and how you ranked them</li>" : ""}</ul>
<p>It will not see your friends, achievements, ${wishlist ? "" : "wishlist, "}inventory or profile, and it cannot change anything on your account. Access lasts until you disconnect it, or at most 90 days.</p>
<form method="post" action="/consent">
<input type="hidden" name="oauth_query" value="${oauthQuery}">
<div class="actions"><button class="primary" type="submit" name="decision" value="allow">Allow</button>
<button type="submit" name="decision" value="deny">Deny</button></div>
</form>`,
    200,
    loopbackOrigin(query.get("redirect_uri")),
  );
}

export async function submitConsent(request: Request, auth: Auth): Promise<Response> {
  if (!isSameOriginPost(request)) {
    return page(
      "Request blocked",
      "<h1>Request blocked</h1><p>Start again from the app you want to connect.</p>",
      403,
    );
  }

  const form = await request.formData();
  const decision = form.get("decision");
  const oauthQuery = form.get("oauth_query");
  if ((decision !== "allow" && decision !== "deny") || typeof oauthQuery !== "string") {
    return page(
      "Invalid request",
      "<h1>This form is not valid</h1><p>Start again from the app you want to connect.</p>",
      400,
    );
  }

  const response = await auth.handler(
    new Request(`${PUBLIC_ORIGIN}${AUTH_BASE_PATH}/oauth2/consent`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        origin: PUBLIC_ORIGIN,
        cookie: request.headers.get("cookie") ?? "",
      },
      body: JSON.stringify({ accept: decision === "allow", oauth_query: oauthQuery }),
    }),
  );

  const result: unknown = await response.json().catch(() => null);
  const url =
    typeof result === "object" && result !== null && "url" in result && typeof result.url === "string"
      ? result.url
      : null;
  if (!response.ok || !url) {
    return page(
      "Something went wrong",
      "<h1>Something went wrong</h1><p>Your answer could not be saved. Go back to the app you came from and try connecting again.</p>",
      response.ok ? 502 : response.status,
    );
  }

  const headers = new Headers({
    location: url,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });
  for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

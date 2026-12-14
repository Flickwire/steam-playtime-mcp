/**
 * Playlog for Steam: entry point.
 *
 * Milestone 3: the OAuth 2.1 authorization server (Better Auth with Steam
 * sign-in), consent page and grant maintenance. The MCP tools arrive in
 * milestone 4 and the public pages in milestone 5.
 */
import { getAuth } from "./auth/auth.ts";
import { pruneAuthData } from "./auth/maintenance.ts";
import { AUTH_BASE_PATH, VERSION } from "./config.ts";
import { renderConsent, submitConsent } from "./pages/consent.ts";
import { renderSignInFailed } from "./pages/sign-in-failed.ts";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/health") {
      return json({ status: "ok", version: VERSION });
    }

    if (pathname === "/mcp") {
      return json({ error: "not_implemented", message: "The MCP endpoint arrives in milestone 4." }, 501);
    }

    if (pathname.startsWith(`${AUTH_BASE_PATH}/`) || pathname.startsWith("/.well-known/oauth-")) {
      return getAuth(env).handler(request);
    }

    if (pathname === "/consent") {
      if (request.method === "GET") return renderConsent(request, getAuth(env));
      if (request.method === "POST") return submitConsent(request, getAuth(env));
      return new Response(null, { status: 405, headers: { allow: "GET, POST" } });
    }

    if (pathname === "/sign-in-failed") {
      return renderSignInFailed(request);
    }

    // Static pages normally match before the Worker runs; this fallback covers
    // direct invocations (tests, service bindings) and gives one 404 shape.
    const asset = await env.ASSETS.fetch(request);
    return asset.status === 404 ? json({ error: "not_found" }, 404) : asset;
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const pruned = await pruneAuthData(env.DB);
    console.info(JSON.stringify({ event: "auth_maintenance", ...pruned }));
    // Milestone 4 adds: Analytics Engine roll-up, error_log pruning, alert threshold checks.
  },
} satisfies ExportedHandler<Env>;

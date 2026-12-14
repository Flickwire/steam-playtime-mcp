/**
 * Playlog for Steam: entry point.
 *
 * The OAuth 2.1 authorization server (Better Auth with Steam sign-in), the
 * consent page, the MCP endpoint and the daily maintenance job. The public
 * pages arrive in milestone 5.
 */
import { auth } from "./auth/instance.ts";
import { pruneAuthData } from "./auth/maintenance.ts";
import { AUTH_BASE_PATH, VERSION } from "./config.ts";
import { handleMcp } from "./mcp/endpoint.ts";
import { runDailyMaintenance } from "./monitoring/rollup.ts";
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
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/health") {
      return json({ status: "ok", version: VERSION });
    }

    if (pathname === "/mcp") {
      return handleMcp(request, env, ctx, auth);
    }

    if (pathname.startsWith(`${AUTH_BASE_PATH}/`) || pathname.startsWith("/.well-known/oauth-")) {
      return auth.handler(request);
    }

    if (pathname === "/consent") {
      if (request.method === "GET") return renderConsent(request, auth);
      if (request.method === "POST") return submitConsent(request, auth);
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

  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const pruned = await pruneAuthData(env.DB);
    console.info(JSON.stringify({ event: "auth_maintenance", ...pruned }));
    await runDailyMaintenance(env, new Date(controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;

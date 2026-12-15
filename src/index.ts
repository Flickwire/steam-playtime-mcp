/**
 * Playlog for Steam: entry point.
 *
 * The OAuth 2.1 authorization server (Better Auth with Steam sign-in), the
 * consent page, the MCP endpoint, "Forget me", security.txt and the daily
 * maintenance job. The other public pages are static assets in public/.
 */
import { hostedClientDocument } from "./auth/hosted-clients.ts";
import { auth } from "./auth/instance.ts";
import { pruneAuthData } from "./auth/maintenance.ts";
import { AUTH_BASE_PATH, VERSION } from "./config.ts";
import { handleMcp } from "./mcp/endpoint.ts";
import { runDailyMaintenance } from "./monitoring/rollup.ts";
import { renderConsent, submitConsent } from "./pages/consent.ts";
import { finishForget, startForget } from "./pages/forget.ts";
import { securityTxt } from "./pages/security-txt.ts";
import { Telemetry } from "./monitoring/telemetry.ts";
import { renderSignInFailed } from "./pages/sign-in-failed.ts";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

/** The Worker's own record of an uncaught error, since Cloudflare's invocation logs are off. */
function reportUncaught(
  env: Env,
  ctx: ExecutionContext,
  where: string,
  requestId: string,
  error: unknown,
): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  new Telemetry({
    requestId,
    grant: null,
    metrics: env.METRICS,
    db: env.DB,
    waitUntil: (p) => ctx.waitUntil(p),
  }).failure({
    kind: "worker",
    name: where,
    code: "uncaught",
    status: null,
    message: error instanceof Error && error.stack ? `${message}\n${error.stack}` : message,
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await route(request, env, ctx);
    } catch (error) {
      const requestId = request.headers.get("cf-ray") ?? crypto.randomUUID();
      // The path only: query strings can carry SteamIDs (Steam's sign-in callbacks).
      reportUncaught(env, ctx, new URL(request.url).pathname, requestId, error);
      return json({ error: "internal_error", request_id: requestId }, 500);
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    try {
      const pruned = await pruneAuthData(env.DB);
      console.info(JSON.stringify({ event: "auth_maintenance", ...pruned }));
      await runDailyMaintenance(env, new Date(controller.scheduledTime));
    } catch (error) {
      reportUncaught(env, ctx, "scheduled", crypto.randomUUID(), error);
      throw error;
    }
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;

  if (pathname === "/health") {
    return json({ status: "ok", version: VERSION });
  }

  if (pathname === "/mcp") {
    return handleMcp(request, env, ctx, auth);
  }

  if (pathname === "/.well-known/security.txt") {
    return securityTxt(new Date());
  }

  if (pathname === "/forget/start" && request.method === "POST") {
    return startForget(request, env.BETTER_AUTH_SECRET);
  }

  if (pathname === "/forget/callback" && request.method === "GET") {
    return finishForget(request, {
      secret: env.BETTER_AUTH_SECRET,
      db: env.DB,
      cache: caches.default,
      telemetry: new Telemetry({
        requestId: request.headers.get("cf-ray") ?? crypto.randomUUID(),
        grant: null,
        metrics: env.METRICS,
        db: env.DB,
        waitUntil: (promise) => ctx.waitUntil(promise),
      }),
    });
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

  const clientDocument = hostedClientDocument(url);
  if (clientDocument) return clientDocument;

  // Static pages normally match before the Worker runs; this fallback covers
  // direct invocations (tests, service bindings) and gives one 404 shape.
  const asset = await env.ASSETS.fetch(request);
  return asset.status === 404 ? json({ error: "not_found" }, 404) : asset;
}

/**
 * Playlog for Steam: entry point.
 *
 * Milestone 1 (scaffold): health check, routing skeleton and cron stub.
 * Later milestones add the Steam client (2), Better Auth + Steam OpenID (3),
 * the MCP tools and monitoring (4) and the public pages (5).
 */

export const VERSION = "0.1.0";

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

    // Static pages normally match before the Worker runs; this fallback covers
    // direct invocations (tests, service bindings) and gives one 404 shape.
    const asset = await env.ASSETS.fetch(request);
    return asset.status === 404 ? json({ error: "not_found" }, 404) : asset;
  },

  scheduled(): void {
    // Milestone 4: roll up Analytics Engine counts, prune error_log, check alert thresholds.
  },
} satisfies ExportedHandler<Env>;

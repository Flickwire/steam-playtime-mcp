import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { Auth } from "../auth/auth.ts";
import { MCP_RESOURCE, PUBLIC_ORIGIN, READ_SCOPE, WISHLIST_SCOPE } from "../config.ts";
import { Telemetry, shortHash } from "../monitoring/telemetry.ts";
import { SteamClient } from "../steam/client.ts";
import type { OwnedLibrary } from "../steam/owned.ts";
import type { ToolDeps } from "./tools.ts";
import { NoSteamAccountError, WishlistNotGrantedError, createServer } from "./tools.ts";

/**
 * Browsers may call /mcp only from these origins (DNS-rebinding defence).
 * Claude's connector calls come from servers and send no Origin header.
 */
export const ALLOWED_ORIGINS: ReadonlySet<string> = new Set([
  PUBLIC_ORIGIN,
  "https://claude.ai",
  "https://claude.com",
]);

/** Every token needs this; the wishlist scope is checked by the wishlist tool alone. */
const REQUIRED_SCOPES = [READ_SCOPE];
/** What a 401 tells clients to ask for. Without this, they would never request the wishlist. */
const CHALLENGE_SCOPES = [READ_SCOPE, WISHLIST_SCOPE];

async function steamIdFor(db: D1Database, userId: string): Promise<string> {
  const row = await db
    .prepare(`SELECT "accountId" FROM "account" WHERE "userId" = ?1 AND "providerId" = 'steam' LIMIT 1`)
    .bind(userId)
    .first<{ accountId: string }>();
  if (!row) throw new NoSteamAccountError();
  return row.accountId;
}

/** Serves one authenticated MCP request for the user and client named in the token. */
async function serve(
  request: Request,
  claims: { sub?: string | undefined; azp?: unknown; scope?: unknown },
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const userId = claims.sub ?? "";
  const clientId = typeof claims.azp === "string" ? claims.azp : "";
  const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
  const grant = await shortHash(userId, clientId);
  const telemetry = new Telemetry({
    requestId: request.headers.get("cf-ray") ?? crypto.randomUUID(),
    grant,
    metrics: env.METRICS,
    db: env.DB,
    waitUntil: (promise) => ctx.waitUntil(promise),
  });

  const steam = new SteamClient({
    apiKey: env.STEAM_API_KEY,
    cache: caches.default,
    observe: telemetry.upstream,
    waitUntil: (promise) => ctx.waitUntil(promise),
  });

  let library: Promise<OwnedLibrary> | undefined;
  const deps: ToolDeps = {
    getLibrary: () => (library ??= steamIdFor(env.DB, userId).then((id) => steam.getOwnedGames(id))),
    getWishlist: async (query) => {
      if (!scopes.includes(WISHLIST_SCOPE)) throw new WishlistNotGrantedError();
      return steam.getWishlist(await steamIdFor(env.DB, userId), query);
    },
    getTagNames: () => steam.getTagNames(),
    getStoreDetails: (appids, country) => steam.getStoreDetails(appids, country),
    getTags: (appids) => steam.getTags(appids),
    allowCall: async () => (await env.GRANT_LIMITER.limit({ key: grant })).success,
    record: telemetry.tool,
    now: Date.now,
  };

  // The default response mode answers with plain JSON, because these tools send
  // no mid-call notifications. ("json" mode would log a warning per handler.)
  const handler = createMcpHandler(() => createServer(deps), {
    onerror: (error) =>
      telemetry.failure({
        kind: "tool",
        name: "transport",
        code: "transport_error",
        status: null,
        message: `${error.name}: ${error.message}`,
      }),
  });
  return handler.fetch(request);
}

/**
 * The /mcp endpoint: Origin check, then bearer-token verification (signature,
 * issuer, audience, expiry and scope) by Better Auth, then the MCP handler.
 * Unauthenticated requests get a 401 whose WWW-Authenticate header points
 * clients at the protected-resource metadata.
 */
export async function handleMcp(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  auth: Auth,
): Promise<Response> {
  const origin = request.headers.get("origin");
  if (origin !== null && !ALLOWED_ORIGINS.has(origin)) {
    return Response.json({ error: "forbidden_origin" }, { status: 403 });
  }
  const protectedHandler = requireMcpAuth(auth, (req, claims) => serve(req, claims, env, ctx), {
    resource: MCP_RESOURCE,
    requiredScopes: REQUIRED_SCOPES,
    challengeScopes: CHALLENGE_SCOPES,
  });
  return protectedHandler(request);
}

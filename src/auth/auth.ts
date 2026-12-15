import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { DatabaseSync } from "node:sqlite";
import type { BetterAuthOptions } from "better-auth";
import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { AUTH_BASE_PATH, MCP_RESOURCE, MCP_SCOPES, PUBLIC_ORIGIN, TOKEN_LIFETIMES } from "../config.ts";
import { hostedClientDocument } from "./hosted-clients.ts";
import { authLogger } from "./logger.ts";
import { steamSignIn } from "./steam-plugin.ts";

export interface AuthDependencies {
  secret: string;
  /** D1 in the Worker; an in-memory SQLite database when generating the schema. */
  database: D1Database | DatabaseSync;
  /** Outbound fetch for Steam OpenID verification and client metadata documents. */
  fetch?: typeof fetch;
  /** Told how each Steam sign-in ended, for metrics. */
  observeSignIn?: (outcome: string) => void;
}

const CLIENT_METADATA_TIMEOUT_MS = 5_000;

/**
 * Everything about the authorization server in one place. Shared by the Worker
 * and by `scripts/generate-auth-schema.ts`, so the D1 schema always matches.
 */
export function authOptions(deps: AuthDependencies) {
  const outbound = deps.fetch ?? ((input, init) => fetch(input, init));

  return {
    appName: "Playlog for Steam",
    baseURL: PUBLIC_ORIGIN,
    basePath: AUTH_BASE_PATH,
    secret: deps.secret,
    database: deps.database,
    telemetry: { enabled: false },
    logger: authLogger,
    // The JWT plugin's own /token route is not needed: tokens come from /oauth2/token.
    disabledPaths: ["/token"],
    session: {
      expiresIn: TOKEN_LIFETIMES.browserSessionSeconds,
      disableSessionRefresh: true,
    },
    advanced: {
      cookiePrefix: "playlog",
      useSecureCookies: true,
      // Used only for in-memory rate limiting; never stored.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: MCP_RESOURCE,
        loginPage: `${AUTH_BASE_PATH}/sign-in/steam`,
        consentPage: "/consent",
        scopes: [...MCP_SCOPES],
        accessTokenExpiresIn: TOKEN_LIFETIMES.accessTokenSeconds,
        refreshTokenExpiresIn: TOKEN_LIFETIMES.refreshTokenIdleSeconds,
        codeExpiresIn: TOKEN_LIFETIMES.authorizationCodeSeconds,
      }),
      cimd({
        metadataProfile: "mcp-2026-07-28",
        // Workers cannot reach private networks, so a plain fetch is SSRF-safe here.
        // Redirects are refused and slow hosts time out.
        // Documents Playlog publishes itself are answered here: a Worker can't count on reaching its own domain.
        fetchClientMetadataResource: async (input, init) =>
          hostedClientDocument(new URL(input instanceof Request ? input.url : input)) ??
          outbound(input, {
            ...init,
            redirect: "manual",
            signal: init?.signal
              ? AbortSignal.any([init.signal, AbortSignal.timeout(CLIENT_METADATA_TIMEOUT_MS)])
              : AbortSignal.timeout(CLIENT_METADATA_TIMEOUT_MS),
          }),
      }),
      steamSignIn(
        deps.observeSignIn ? { fetch: outbound, observe: deps.observeSignIn } : { fetch: outbound },
      ),
    ],
  } satisfies BetterAuthOptions;
}

export function createAuth(deps: AuthDependencies) {
  return betterAuth(authOptions(deps));
}

export type Auth = ReturnType<typeof createAuth>;

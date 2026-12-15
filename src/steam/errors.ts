/**
 * Errors from talking to Steam. Each code maps to one message Claude can relay
 * to the user (see the MCP tool layer); `detail` is for logs only and never
 * contains the API key, request URL or SteamID.
 */
export type SteamErrorCode =
  | "profile_private"
  | "steam_unavailable"
  | "rate_limited"
  | "key_rejected"
  | "bad_response";

export class SteamError extends Error {
  readonly code: SteamErrorCode;
  readonly status: number | null;

  constructor(code: SteamErrorCode, detail: string, status: number | null = null) {
    super(detail);
    this.name = "SteamError";
    this.code = code;
    this.status = status;
  }
}

/**
 * Where a call went: `steam_api` is the Web API with Playlog's key, `public_api`
 * is the Web API without one (wishlists and tag names), `store` is the store site.
 */
export type Upstream = "steam_api" | "public_api" | "store";

/** One call to Steam (or a cache hit standing in for one), for metrics and logs. */
export interface UpstreamEvent {
  upstream: Upstream;
  outcome: "ok" | "cache_hit" | "not_found" | SteamErrorCode;
  status: number | null;
  latencyMs: number;
}

export type UpstreamObserver = (event: UpstreamEvent) => void;

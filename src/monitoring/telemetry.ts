import type { ToolCallEvent } from "../mcp/tools.ts";
import type { UpstreamEvent } from "../steam/errors.ts";

/**
 * One structured record per tool call and per upstream call:
 *
 * - a JSON log line (Workers Logs, 7 days); failures go to console.error so
 *   Cloudflare's error grouping and alerts pick them up;
 * - an Analytics Engine data point (dashboards, the daily roll-up);
 * - for failures, a row in D1's error_log (90 days, at most 1,000 a day).
 *
 * Nothing here records SteamIDs, game names, tokens or the API key.
 */

export const ERROR_LOG_DAILY_CAP = 1_000;
const MAX_MESSAGE = 300;

export type EventKind = "tool" | "upstream" | "sign_in" | "worker";

export interface FailureRecord {
  kind: EventKind;
  name: string;
  code: string;
  status: number | null;
  message: string;
}

export interface TelemetryOptions {
  requestId: string;
  /** Truncated hash identifying the grant; null outside an authenticated request. */
  grant: string | null;
  metrics?: AnalyticsEngineDataset | undefined;
  db?: D1Database | undefined;
  waitUntil: (promise: Promise<unknown>) => void;
  now?: () => number;
}

/** Removes anything that could identify a user or leak a secret: URLs, long digit runs, then caps length. */
export function scrubMessage(message: string): string {
  return (
    message
      .replaceAll(/https?:\/\/\S+/g, "<url>")
      .replaceAll(/\d{6,}/g, "<id>")
      // oxlint-disable-next-line no-control-regex -- removing control characters is the point
      .replaceAll(/[\u0000-\u001f\u007f]/g, " ")
      .slice(0, MAX_MESSAGE)
  );
}

/** First 12 hex characters of SHA-256 over the parts: enough to correlate, not to identify. */
export async function shortHash(...parts: string[]): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts.join("\u0000")));
  return [...new Uint8Array(digest, 0, 6)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Per isolate: once today's quota is used up, stop asking D1.
let quotaFullFor = "";

/** Inserts a failure row unless today's 1,000 are used. Two small statements, run after the response. */
export async function logFailure(
  db: D1Database,
  at: Date,
  requestId: string,
  grant: string | null,
  failure: FailureRecord,
): Promise<boolean> {
  const day = at.toISOString().slice(0, 10);
  if (quotaFullFor === day) return false;
  const granted = await db
    .prepare(
      `INSERT INTO error_quota (day, used) VALUES (?1, 1)
       ON CONFLICT (day) DO UPDATE SET used = used + 1 WHERE used < ?2
       RETURNING used`,
    )
    .bind(day, ERROR_LOG_DAILY_CAP)
    .first<{ used: number }>();
  if (!granted) {
    quotaFullFor = day;
    return false;
  }
  await db
    .prepare(
      `INSERT INTO error_log (at, day, request_id, grant_hash, kind, name, code, status, message)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    )
    .bind(
      at.toISOString(),
      day,
      requestId,
      grant,
      failure.kind,
      failure.name,
      failure.code,
      failure.status,
      scrubMessage(failure.message),
    )
    .run();
  return true;
}

const UPSTREAM_SUCCESS = new Set(["ok", "cache_hit", "not_found"]);

export class Telemetry {
  readonly #options: TelemetryOptions;
  readonly #now: () => number;

  constructor(options: TelemetryOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  get requestId(): string {
    return this.#options.requestId;
  }

  upstream = (event: UpstreamEvent): void => {
    const failed = !UPSTREAM_SUCCESS.has(event.outcome);
    this.#emit(failed, {
      event: "upstream",
      upstream: event.upstream,
      outcome: event.outcome,
      status: event.status,
      latency_ms: event.latencyMs,
      cache_hit: event.outcome === "cache_hit",
    });
    this.#point(
      "upstream",
      event.upstream,
      event.outcome,
      event.latencyMs,
      event.status ?? 0,
      event.outcome === "cache_hit",
    );
    if (failed) {
      this.#failure({
        kind: "upstream",
        name: event.upstream,
        code: event.outcome,
        status: event.status,
        message: `${event.upstream} ${event.outcome}`,
      });
    }
  };

  tool = (event: ToolCallEvent): void => {
    const failed = event.outcome !== "ok";
    this.#emit(failed, {
      event: "tool_call",
      tool: event.tool,
      outcome: event.outcome,
      latency_ms: event.latencyMs,
    });
    this.#point("tool", event.tool, event.outcome, event.latencyMs, 0, false);
    if (failed) {
      this.#failure({
        kind: "tool",
        name: event.tool,
        code: event.outcome,
        status: null,
        message: event.detail ?? event.outcome,
      });
    }
  };

  /** A successful sign-in: counted, so failure rates have a denominator. */
  signIn(outcome: "ok"): void {
    this.#emit(false, { event: "sign_in", name: "steam_openid", outcome });
    this.#point("sign_in", "steam_openid", outcome, 0, 0, false);
  }

  /** A completed "Forget me": counted, never logged with the SteamID. */
  forgotten(deleted: boolean): void {
    const outcome = deleted ? "deleted" : "nothing_to_delete";
    this.#emit(false, { event: "forget", outcome });
    this.#point("sign_in", "forget", outcome, 0, 0, false);
  }

  /** Anything else worth a row: sign-in failures, transport errors. */
  failure(failure: FailureRecord): void {
    this.#emit(true, {
      event: failure.kind,
      name: failure.name,
      outcome: failure.code,
      status: failure.status,
    });
    this.#point(failure.kind, failure.name, failure.code, 0, failure.status ?? 0, false);
    this.#failure(failure);
  }

  #emit(failed: boolean, fields: Record<string, unknown>): void {
    const line = JSON.stringify({
      ...fields,
      request_id: this.#options.requestId,
      grant: this.#options.grant,
    });
    if (failed) console.error(line);
    else console.info(line);
  }

  #point(
    kind: EventKind,
    name: string,
    outcome: string,
    latencyMs: number,
    status: number,
    cacheHit: boolean,
  ): void {
    this.#options.metrics?.writeDataPoint({
      indexes: [name],
      blobs: [kind, name, outcome],
      doubles: [latencyMs, status, cacheHit ? 1 : 0],
    });
  }

  #failure(failure: FailureRecord): void {
    const { db, waitUntil, requestId, grant } = this.#options;
    if (!db) return;
    waitUntil(
      logFailure(db, new Date(this.#now()), requestId, grant, failure).catch((error: unknown) => {
        console.error(
          JSON.stringify({
            event: "error_log_write_failed",
            request_id: requestId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }),
    );
  }
}

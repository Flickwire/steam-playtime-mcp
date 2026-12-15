/**
 * The daily job's monitoring half: prune old error rows, roll yesterday's
 * counts into one daily_summary row, and log an alert for each threshold
 * crossed. Alerts are console.error lines, so Cloudflare's error alerts pick
 * them up; finer-grained (hourly) alerts are configured in the dashboard.
 */

export const ERROR_LOG_RETENTION_DAYS = 90;
export const SUMMARY_RETENTION_DAYS = 400;
export const ANALYTICS_DATASET = "playlog_events";

/** Counts keyed "kind/name/outcome", e.g. "upstream/steam_api/ok". */
export type Counts = Record<string, number>;

export type AlertCode =
  | "steam_key_rejected"
  | "steam_api_failures"
  | "public_api_failures"
  | "store_throttled"
  | "sign_in_failures"
  | "daily_volume"
  | "error_log_full";

export const THRESHOLDS = {
  steamApiFailureRate: 0.05,
  publicApiFailureRate: 0.05,
  storeThrottleRate: 0.05,
  signInFailureRate: 0.1,
  dailyVolume: 70_000,
  /** Rates are only judged once there is enough traffic to mean anything. */
  minSample: 20,
} as const;

const DAY_MS = 86_400_000;
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const sumWhere = (counts: Counts, prefix: string, keep: (outcome: string) => boolean = () => true): number =>
  Object.entries(counts).reduce(
    (total, [key, value]) =>
      key.startsWith(prefix) && keep(key.slice(prefix.length)) ? total + value : total,
    0,
  );

const uncached = (outcome: string): boolean => outcome !== "cache_hit";

export function evaluateThresholds(counts: Counts, errorLogRows: number): AlertCode[] {
  const alerts: AlertCode[] = [];

  if ((counts["upstream/steam_api/key_rejected"] ?? 0) > 0) alerts.push("steam_key_rejected");

  const steamCalls = sumWhere(counts, "upstream/steam_api/", uncached);
  const steamFailures =
    (counts["upstream/steam_api/steam_unavailable"] ?? 0) + (counts["upstream/steam_api/bad_response"] ?? 0);
  if (steamCalls >= THRESHOLDS.minSample && steamFailures / steamCalls > THRESHOLDS.steamApiFailureRate) {
    alerts.push("steam_api_failures");
  }

  // Valve doesn't document these methods, so a change to them would show up here first.
  const publicCalls = sumWhere(counts, "upstream/public_api/", uncached);
  const publicFailures = sumWhere(
    counts,
    "upstream/public_api/",
    (outcome) => uncached(outcome) && outcome !== "ok",
  );
  if (publicCalls >= THRESHOLDS.minSample && publicFailures / publicCalls > THRESHOLDS.publicApiFailureRate) {
    alerts.push("public_api_failures");
  }

  const storeCalls = sumWhere(counts, "upstream/store/", uncached);
  const storeThrottled = counts["upstream/store/rate_limited"] ?? 0;
  if (storeCalls >= THRESHOLDS.minSample && storeThrottled / storeCalls > THRESHOLDS.storeThrottleRate) {
    alerts.push("store_throttled");
  }

  const signIns = sumWhere(counts, "sign_in/steam_openid/");
  const signInFailures = sumWhere(counts, "sign_in/steam_openid/", (outcome) => outcome !== "ok");
  if (signIns >= THRESHOLDS.minSample && signInFailures / signIns > THRESHOLDS.signInFailureRate) {
    alerts.push("sign_in_failures");
  }

  if (sumWhere(counts, "tool/") > THRESHOLDS.dailyVolume || steamCalls > THRESHOLDS.dailyVolume) {
    alerts.push("daily_volume");
  }

  if (errorLogRows >= 1_000) alerts.push("error_log_full");
  return alerts;
}

/** Yesterday's counts from Analytics Engine's SQL API. */
export async function analyticsCounts(
  accountId: string,
  token: string,
  day: string,
  fetcher: typeof fetch = fetch,
): Promise<Counts> {
  if (!/^[0-9a-f]{32}$/.test(accountId))
    throw new Error("ANALYTICS_ACCOUNT_ID is not a Cloudflare account ID");
  const next = isoDay(Date.parse(`${day}T00:00:00Z`) + DAY_MS);
  const sql = `SELECT blob1 AS kind, blob2 AS name, blob3 AS outcome, SUM(_sample_interval) AS n
    FROM ${ANALYTICS_DATASET}
    WHERE timestamp >= toDateTime('${day} 00:00:00') AND timestamp < toDateTime('${next} 00:00:00')
    GROUP BY kind, name, outcome
    FORMAT JSON`;
  const response = await fetcher(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "text/plain" },
      body: sql,
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) throw new Error(`Analytics Engine SQL API: HTTP ${response.status}`);
  const body: { data?: { kind?: unknown; name?: unknown; outcome?: unknown; n?: unknown }[] } =
    await response.json();
  const counts: Counts = {};
  for (const row of body.data ?? []) {
    if (typeof row.kind !== "string" || typeof row.name !== "string" || typeof row.outcome !== "string")
      continue;
    const n = Number(row.n);
    if (Number.isFinite(n)) counts[`${row.kind}/${row.name}/${row.outcome}`] = n;
  }
  return counts;
}

/** Failure counts only, from D1, when Analytics Engine is not configured. */
async function errorLogCounts(db: D1Database, day: string): Promise<Counts> {
  const { results } = await db
    .prepare(`SELECT kind, name, code, COUNT(*) AS n FROM error_log WHERE day = ?1 GROUP BY kind, name, code`)
    .bind(day)
    .all<{ kind: string; name: string; code: string; n: number }>();
  return Object.fromEntries(results.map((row) => [`${row.kind}/${row.name}/${row.code}`, row.n]));
}

export interface DailyReport {
  day: string;
  source: "analytics_engine" | "error_log";
  counts: Counts;
  alerts: AlertCode[];
  pruned: number;
}

export async function runDailyMaintenance(
  env: Pick<Env, "DB" | "ANALYTICS_ACCOUNT_ID" | "ANALYTICS_API_TOKEN">,
  now: Date,
  fetcher: typeof fetch = fetch,
): Promise<DailyReport> {
  const day = isoDay(now.getTime() - DAY_MS);
  const errorCutoff = isoDay(now.getTime() - ERROR_LOG_RETENTION_DAYS * DAY_MS);
  const summaryCutoff = isoDay(now.getTime() - SUMMARY_RETENTION_DAYS * DAY_MS);

  const [errors, , , quota] = await env.DB.batch([
    env.DB.prepare(`DELETE FROM error_log WHERE day < ?1`).bind(errorCutoff),
    env.DB.prepare(`DELETE FROM error_quota WHERE day < ?1`).bind(errorCutoff),
    env.DB.prepare(`DELETE FROM daily_summary WHERE day < ?1`).bind(summaryCutoff),
    env.DB.prepare(`SELECT used FROM error_quota WHERE day = ?1`).bind(day),
  ]);
  const pruned = errors?.meta.changes ?? 0;
  const quotaRow: unknown = quota?.results[0];
  const errorLogRows =
    typeof quotaRow === "object" && quotaRow !== null && "used" in quotaRow ? Number(quotaRow.used) : 0;

  let source: DailyReport["source"] = "error_log";
  let counts: Counts;
  const token = env.ANALYTICS_API_TOKEN;
  if (env.ANALYTICS_ACCOUNT_ID && token) {
    try {
      counts = await analyticsCounts(env.ANALYTICS_ACCOUNT_ID, token, day, fetcher);
      source = "analytics_engine";
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "rollup_analytics_failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      counts = await errorLogCounts(env.DB, day);
    }
  } else {
    counts = await errorLogCounts(env.DB, day);
  }

  const alerts = evaluateThresholds(counts, errorLogRows);
  await env.DB.prepare(
    `INSERT OR REPLACE INTO daily_summary (day, source, counts, alerts) VALUES (?1, ?2, ?3, ?4)`,
  )
    .bind(day, source, JSON.stringify(counts), JSON.stringify(alerts))
    .run();

  const report: DailyReport = { day, source, counts, alerts, pruned };
  console.info(JSON.stringify({ event: "daily_rollup", day, source, alerts, pruned_error_rows: pruned }));
  for (const alert of alerts) console.error(JSON.stringify({ event: "alert", alert, day }));
  return report;
}

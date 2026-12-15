import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import type { Counts } from "../../src/monitoring/rollup.ts";
import { analyticsCounts, evaluateThresholds, runDailyMaintenance } from "../../src/monitoring/rollup.ts";

const ACCOUNT = "0123456789abcdef0123456789abcdef";

describe("evaluateThresholds", () => {
  it("is quiet on a healthy day", () => {
    const counts: Counts = {
      "tool/get_play_summary/ok": 500,
      "upstream/steam_api/ok": 100,
      "upstream/steam_api/cache_hit": 400,
      "upstream/public_api/ok": 100,
      "upstream/public_api/rate_limited": 5,
      "upstream/store/ok": 100,
      "sign_in/steam_openid/ok": 50,
      "sign_in/steam_openid/cancelled": 2,
    };
    expect(evaluateThresholds(counts, 3)).toEqual([]);
  });

  it("flags any rejected key, and failure rates above their thresholds", () => {
    const counts: Counts = {
      "upstream/steam_api/key_rejected": 1,
      "upstream/steam_api/ok": 90,
      "upstream/steam_api/steam_unavailable": 9,
      "upstream/public_api/ok": 90,
      "upstream/public_api/cache_hit": 1_000,
      "upstream/public_api/bad_response": 10,
      "upstream/store/ok": 90,
      "upstream/store/rate_limited": 10,
      "upstream/store/cache_hit": 1_000,
      "sign_in/steam_openid/ok": 20,
      "sign_in/steam_openid/verification_failed": 5,
    };
    expect(evaluateThresholds(counts, 1_000)).toEqual([
      "steam_key_rejected",
      "steam_api_failures",
      "public_api_failures",
      "store_throttled",
      "sign_in_failures",
      "error_log_full",
    ]);
  });

  it("ignores rates on tiny samples and flags daily volume", () => {
    expect(evaluateThresholds({ "upstream/store/rate_limited": 3 }, 0)).toEqual([]);
    expect(evaluateThresholds({ "tool/list_my_games/ok": 70_001 }, 0)).toEqual(["daily_volume"]);
  });
});

describe("analyticsCounts", () => {
  it("queries yesterday's window and keys counts by kind, name and outcome", async () => {
    const seen = { url: "", body: "", auth: "" };
    const fetcher: typeof fetch = async (input, init) => {
      seen.url = input instanceof Request ? input.url : input.toString();
      seen.body = typeof init?.body === "string" ? init.body : "";
      seen.auth = new Headers(init?.headers).get("authorization") ?? "";
      return Response.json({ data: [{ kind: "tool", name: "list_my_games", outcome: "ok", n: "12" }] });
    };
    const counts = await analyticsCounts(ACCOUNT, "token", "2026-12-13", fetcher);
    expect(counts).toEqual({ "tool/list_my_games/ok": 12 });

    expect(seen.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/analytics_engine/sql`);
    expect(seen.auth).toBe("Bearer token");
    expect(seen.body).toContain("toDateTime('2026-12-13 00:00:00')");
    expect(seen.body).toContain("toDateTime('2026-12-14 00:00:00')");
  });

  it("refuses an account ID that is not one", async () => {
    await expect(analyticsCounts("x'; DROP", "token", "2026-12-13")).rejects.toThrow(/account ID/);
  });
});

describe("runDailyMaintenance", () => {
  it("prunes old error rows and writes yesterday's summary from the error log", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO error_log (at, day, request_id, kind, name, code, message)
         VALUES ('2026-01-01T00:00:00Z', '2026-01-01', 'old', 'tool', 't', 'internal_error', 'm')`,
      ),
      env.DB.prepare(
        `INSERT INTO error_log (at, day, request_id, kind, name, code, status, message)
         VALUES ('2026-12-13T10:00:00Z', '2026-12-13', 'r', 'upstream', 'steam_api', 'key_rejected', 403, 'm')`,
      ),
    ]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});

    const report = await runDailyMaintenance(
      { DB: env.DB, ANALYTICS_ACCOUNT_ID: "" },
      new Date("2026-12-14T03:17:00Z"),
    );

    expect(report).toMatchObject({
      day: "2026-12-13",
      source: "error_log",
      counts: { "upstream/steam_api/key_rejected": 1 },
      alerts: ["steam_key_rejected"],
    });
    // Other test files may have left old rows too, so check this one is gone rather than counting.
    expect(report.pruned).toBeGreaterThanOrEqual(1);
    const old = await env.DB.prepare(`SELECT COUNT(*) AS n FROM error_log WHERE request_id = 'old'`).first();
    expect(old).toEqual({ n: 0 });
    const row = await env.DB.prepare(`SELECT * FROM daily_summary WHERE day = '2026-12-13'`).first();
    expect(row).toMatchObject({ source: "error_log", alerts: '["steam_key_rejected"]' });
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('"alert":"steam_key_rejected"'));
    vi.restoreAllMocks();
  });
});

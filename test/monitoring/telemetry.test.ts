import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import {
  ERROR_LOG_DAILY_CAP,
  Telemetry,
  logFailure,
  scrubMessage,
  shortHash,
} from "../../src/monitoring/telemetry.ts";

describe("scrubMessage", () => {
  it("removes URLs, long digit runs and control characters, and caps length", () => {
    expect(
      scrubMessage("GET https://api.steampowered.com/x?key=ABC&steamid=76561197960287930 failed\n"),
    ).toBe("GET <url> failed ");
    expect(scrubMessage("user 76561197960287930 app 620")).toBe("user <id> app 620");
    expect(scrubMessage("x".repeat(1_000))).toHaveLength(300);
  });
});

describe("shortHash", () => {
  it("is 12 hex characters and differs by input", async () => {
    const a = await shortHash("user", "client-a");
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(await shortHash("user", "client-b")).not.toBe(a);
  });
});

describe("logFailure", () => {
  it(`stops writing rows after ${ERROR_LOG_DAILY_CAP} a day`, async () => {
    const at = new Date("2025-01-01T12:00:00Z");
    await env.DB.prepare(`INSERT INTO error_quota (day, used) VALUES ('2025-01-01', ?1)`)
      .bind(ERROR_LOG_DAILY_CAP - 1)
      .run();
    const failure = { kind: "tool" as const, name: "t", code: "c", status: null, message: "m" };

    expect(await logFailure(env.DB, at, "r1", null, failure)).toBe(true);
    expect(await logFailure(env.DB, at, "r2", null, failure)).toBe(false);
    const { n } =
      (await env.DB.prepare(`SELECT COUNT(*) AS n FROM error_log WHERE day = '2025-01-01'`).first<{
        n: number;
      }>()) ?? {};
    expect(n).toBe(1);
  });
});

describe("Telemetry", () => {
  it("writes one data point per event and never logs Steam data", () => {
    const points: AnalyticsEngineDataPoint[] = [];
    const lines: string[] = [];
    vi.spyOn(console, "info").mockImplementation((line: string) => void lines.push(line));
    vi.spyOn(console, "error").mockImplementation((line: string) => void lines.push(line));
    const telemetry = new Telemetry({
      requestId: "req-1",
      grant: "abcdef012345",
      metrics: {
        writeDataPoint: (point) => {
          if (point) points.push(point);
        },
      },
      waitUntil: () => {},
    });

    telemetry.upstream({ upstream: "steam_api", outcome: "cache_hit", status: null, latencyMs: 2 });
    telemetry.tool({ tool: "get_play_summary", outcome: "ok", latencyMs: 5 });
    telemetry.tool({
      tool: "list_my_games",
      outcome: "steam_unavailable",
      latencyMs: 8,
      detail: "timed out",
    });

    expect(points.map((point) => point.blobs)).toEqual([
      ["upstream", "steam_api", "cache_hit"],
      ["tool", "get_play_summary", "ok"],
      ["tool", "list_my_games", "steam_unavailable"],
    ]);
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({ request_id: "req-1", grant: "abcdef012345" });
    }
    vi.restoreAllMocks();
  });
});

/**
 * Measures the CPU cost of serving one MCP request with a warm library cache:
 * a fresh McpServer and handler per request (the stateless transport), the
 * JSON-RPC exchange, and the tool's work. Token verification and the D1/cache
 * reads are I/O and not included.
 *
 * Requests are captured once from the official client, then replayed.
 * Run with: npm run bench:mcp
 *
 * Timings must not overlap, so the loops await one request at a time.
 */
/* oxlint-disable no-await-in-loop -- sequential timing is the point */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { ToolDeps } from "../src/mcp/tools.ts";
import { createServer } from "../src/mcp/tools.ts";
import type { GameRow, OwnedLibrary } from "../src/steam/owned.ts";

const RUNS = 200;
const now = Date.now();

function library(size: number): OwnedLibrary {
  const games = Array.from({ length: size }, (_, index): GameRow => [
    10 + index * 10,
    `Some Reasonably Long Game Title ${index}: Definitive Edition`,
    index % 5 === 0 ? 0 : (index * 37) % 9_000,
    index % 17 === 0 ? 120 : 0,
    index % 4 === 0 ? 0 : Math.floor(now / 1000) - index * 997,
  ]);
  return { v: 1, fetchedAt: now, games };
}

function deps(lib: OwnedLibrary): ToolDeps {
  return {
    getLibrary: async () => lib,
    getWishlist: async () => ({ totalMatching: 0, items: [], visible: true }),
    getTagNames: async () => ({ 19: "Action", 599: "Simulation", 1662: "Survival", 3843: "Online Co-Op" }),
    getTags: async (appids) => new Map(appids.map((appid) => [appid, [19, 599, 1662, 3843]])),
    getStoreDetails: async () => [],
    allowCall: async () => true,
    record: () => {},
    now: Date.now,
  };
}

const serve = (lib: OwnedLibrary) => (request: Request) =>
  createMcpHandler(() => createServer(deps(lib))).fetch(request);

/** Captures the HTTP requests the client sends for one call, as replayable copies. */
async function capture(call: (client: Client) => Promise<unknown>): Promise<Request> {
  const seen: Request[] = [];
  const handler = serve(library(10));
  const client = new Client(
    { name: "bench", version: "1" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://playlog.example/mcp"), {
      fetch: async (input, init) => {
        const request = new Request(input, init);
        seen.push(request.clone());
        return handler(request);
      },
    }),
  );
  const before = seen.length;
  await call(client);
  const request = seen[before];
  if (!request) throw new Error("no request captured");
  return request;
}

const percentile = (sorted: number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? Number.NaN;

const cases: [string, Request][] = [
  ["tools/list", await capture((client) => client.listTools())],
  [
    "get_play_summary",
    await capture((client) => client.callTool({ name: "get_play_summary", arguments: {} })),
  ],
  [
    "list_my_games (50, by name)",
    await capture((client) =>
      client.callTool({ name: "list_my_games", arguments: { sort: "name", limit: 50 } }),
    ),
  ],
  [
    "list_my_games (1,000, recent)",
    await capture((client) => client.callTool({ name: "list_my_games", arguments: { limit: 1_000 } })),
  ],
];

console.info(`Node ${process.version}; per request, library already cached\n`);
console.info("request                         games    median      p95");
for (const size of [500, 5_000, 20_000]) {
  const handler = serve(library(size));
  for (const [label, template] of cases) {
    const body = await template.clone().text();
    const run = async (): Promise<number> => {
      const request = new Request(template.url, { method: "POST", headers: template.headers, body });
      const started = performance.now();
      const response = await handler(request);
      await response.text();
      return performance.now() - started;
    };
    for (let warm = 0; warm < 20; warm += 1) await run();
    const times: number[] = [];
    for (let index = 0; index < RUNS; index += 1) times.push(await run());
    times.sort((a, b) => a - b);
    console.info(
      `${label.padEnd(30)} ${String(size).padStart(6)} ${`${percentile(times, 50).toFixed(2)} ms`.padStart(9)} ${`${percentile(times, 95).toFixed(2)} ms`.padStart(9)}`,
    );
  }
}

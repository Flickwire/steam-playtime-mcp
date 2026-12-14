/**
 * Measures the CPU cost of handling a GetOwnedGames response of various sizes:
 * JSON.parse of the raw body, trimming to five fields, sorting (as the summary
 * tool will) and serialising the packed result for the cache. A cache hit costs
 * only the "hit" column: parse and unpack of the packed form.
 *
 * Workers freeze timers inside a request, so this runs on Node's V8 as a proxy
 * for workerd's. Run with: node scripts/bench-trim.ts
 */
import { packLibrary, trimOwnedGames, unpackLibrary } from "../src/steam/owned.ts";

const SIZES = [500, 2_000, 5_000, 20_000];
const RUNS = 40;
const BUDGET_MS = 10;

function fakeBody(size: number): string {
  const games = Array.from({ length: size }, (_, index) => ({
    appid: 10 + index * 10,
    name: `Some Reasonably Long Game Title ${index}: Definitive Edition`,
    playtime_2weeks: index % 17 === 0 ? 120 : undefined,
    playtime_forever: (index * 37) % 9_000,
    img_icon_url: "0123456789abcdef0123456789abcdef01234567",
    has_community_visible_stats: index % 2 === 0,
    playtime_windows_forever: (index * 37) % 9_000,
    playtime_mac_forever: 0,
    playtime_linux_forever: 0,
    playtime_deck_forever: index % 5,
    rtime_last_played: index % 4 === 0 ? 0 : 1_600_000_000 + index * 997,
    content_descriptorids: index % 9 === 0 ? [2, 5] : undefined,
    playtime_disconnected: 0,
  }));
  return JSON.stringify({ response: { game_count: size, games } });
}

function measure(body: string): number {
  const start = performance.now();
  const library = trimOwnedGames(JSON.parse(body), Date.now());
  const recent = library.games.toSorted((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0));
  const most = library.games.toSorted((a, b) => b.minutesTotal - a.minutesTotal);
  const cached = JSON.stringify(packLibrary(library));
  if (recent.length !== most.length || cached.length === 0) throw new Error("unreachable");
  return performance.now() - start;
}

function measureHit(packed: string): number {
  const start = performance.now();
  const library = unpackLibrary(JSON.parse(packed));
  if (!library) throw new Error("unreachable");
  return performance.now() - start;
}

const percentile = (sorted: number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? Number.NaN;

console.info(`Node ${process.version}; budget ${BUDGET_MS} ms CPU per invocation (Workers Free)\n`);
console.info("games    raw KB   miss median   miss p95   hit median   within budget (miss p95)");
for (const size of SIZES) {
  const body = fakeBody(size);
  for (let warm = 0; warm < 5; warm += 1) measure(body);
  const times = Array.from({ length: RUNS }, () => measure(body)).toSorted((a, b) => a - b);
  const median = percentile(times, 50);
  const p95 = percentile(times, 95);
  const packed = JSON.stringify(packLibrary(trimOwnedGames(JSON.parse(body), Date.now())));
  const hits = Array.from({ length: RUNS }, () => measureHit(packed)).toSorted((a, b) => a - b);
  console.info(
    [
      String(size).padStart(6),
      String(Math.round(body.length / 1024)).padStart(8),
      `${median.toFixed(2)} ms`.padStart(13),
      `${p95.toFixed(2)} ms`.padStart(10),
      `${percentile(hits, 50).toFixed(2)} ms`.padStart(12),
      `  ${p95 <= BUDGET_MS ? "yes" : "NO"}`,
    ].join(" "),
  );
}

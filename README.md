# Playlog for Steam

A read-only [MCP](https://modelcontextprotocol.io) connector that gives Claude your own Steam play
history (what you own, how long you've played each game, and how recently) and your wishlist, so it can
recommend games you'll actually enjoy.

> **Status:** live at [playlog.blueskye.co.uk](https://playlog.blueskye.co.uk). Add it to Claude as a
> custom connector.

## Use it

1. In [Steam's privacy settings](https://steamcommunity.com/my/edit/settings), set **My profile** and
   **Game details** to Public, and untick **Always keep my total playtime private**.
2. In Claude's connector settings, add a custom connector with the URL
   `https://playlog.blueskye.co.uk/mcp`, then sign in through Steam and approve access.
3. Ask something like "Look at my Steam history and suggest three games I'd enjoy next."

For Cursor and Google's Gemini tools, see [other apps](https://playlog.blueskye.co.uk/docs#other-apps). The
[docs page](https://playlog.blueskye.co.uk/docs) also covers limits and troubleshooting. To delete your
data at any time, use [Forget me](https://playlog.blueskye.co.uk/forget).

## What it reads

Only the signed-in user's own data, via Steam's official Web API:

| Per game                                          | Source                         |
| ------------------------------------------------- | ------------------------------ |
| App ID, name                                      | `IPlayerService/GetOwnedGames` |
| Total minutes played, minutes in the last 2 weeks | same                           |
| Last played date                                  | same                           |

With the separate `playlog:wishlist` permission, also the wishlist: each game's app ID, rank and date
added, from `IWishlistService/GetWishlistSortedFiltered`. That call is made without Playlog's API key.

Plus public store details (tags, player modes, release date, reviews, price) from
`IStoreBrowseService/GetItems`, also without the key, for games Claude asks about and for the most-played
games, to work out the taste profile. Nothing else: no friends, achievements, inventory or profile details.

## Tools

| Tool                | What it returns                                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `get_play_summary`  | Library shape in one call: counts, hours, up to 15 games each for five lists, and a taste profile (below)                                              |
| `list_my_games`     | Hours and last-played dates as compact rows; search by name, sort by recent, most or least played, or name; filter; 1–1,000 rows per page              |
| `list_my_wishlist`  | Wishlisted games with rank, date added, release date, tags, reviews and local price; sort, filter (on sale, released, has a demo); 1–100 rows per page |
| `get_store_details` | For 1–25 app IDs: whether the user owns it, then tags, player modes, developers, release date, reviews, local price and description                    |

The summary's lists:

- **most_played**: by lifetime hours.
- **played_last_2_weeks**: by hours in the last two weeks.
- **returned_to**: played in the last two weeks, with at least 75% of its hours (and at least 2) from
  before then. Steam keeps no session history, so this is the closest signal to "came back to it".
- **tried_and_dropped**: under 2 hours in total and not played for 180 days.
- **never_launched**: newest app IDs first (Steam gives no purchase date).

The **taste profile** (`taste`) turns hours into store tags. Ranking tags by hours alone says
"Singleplayer, Action, Multiplayer" about nearly everyone, so each tag's share of the library is compared
with its share of all Steam games, and what stands out comes first. It covers the 60 most-played games for
all time and up to 40 played in the last 12 months. Steam's side of the comparison is a committed table
(`src/steam/tag-baseline.ts`); refresh it now and then with `npm run tags:baseline`, which takes two
minutes. If Steam doesn't supply the tags, the summary comes without a profile.

**Keeping calls down.** Answers are shaped so Claude rarely needs to page through a library:
`get_store_details` says whether each game is owned, `list_my_games` can search, and its rows are arrays
rather than objects, so most libraries fit in one page.

Two things to know about prices, in both `list_my_wishlist` and `get_store_details`, and one about wishlists:

- Steam's best offer for a game is sometimes a bundle with other games. The tool reports the game's own
  price and discount, and the bundle separately, so a bundle's 43% off isn't mistaken for a sale.
- Prices are for the country in the call, US unless Claude passes another.
- A private wishlist and an empty one look the same from outside, so the tool says it could be either.

All tools are read-only (`readOnlyHint`, `idempotentHint`, `openWorldHint`) and never take a SteamID:
the account is always the one that signed in. Each grant is limited to 30 tool calls a minute.
Failures come back as a short message Claude can pass on, such as how to make game details public.

## Architecture

One Cloudflare Worker on `playlog.blueskye.co.uk`:

- **OAuth 2.1 server** for Claude: [Better Auth](https://better-auth.com) with its MCP and CIMD
  plugins, state in **D1**. "Sign in through Steam" (OpenID 2.0) is the upstream identity step, so
  the only thing learned from Steam at sign-in is the SteamID.
- **MCP endpoint** at `/mcp`: the official TypeScript SDK's stateless handler, serving the 2026-07-28
  protocol and 2025-era clients through its stateless fallback. A fresh server per request, after
  an Origin check and bearer-token verification (signature, issuer, audience, expiry, scope).
- **Steam client** that trims the library to five fields per game and caches it for 15 minutes. Store data
  and wishlists aren't cached: each tool call needs one request for a whole batch or page. Both come from
  services Valve lists but doesn't document; `src/steam/items.ts` and `src/steam/wishlist.ts` record what
  the code relies on.
- **Scopes:** every token needs `playlog:read`; only `list_my_wishlist` needs `playlog:wishlist`.
  Connections approved before 0.2.0 were told their wishlist wouldn't be read, so they keep working
  without it and get a message saying how to add it.
- **Public pages** (`public/`, served as static assets with a strict CSP): landing page, `/docs`,
  `/privacy` and `/forget`. The Worker handles the "Forget me" Steam round trip and
  `/.well-known/security.txt`. Tests check that every period and limit the pages state matches the
  constant the code uses.
- **Data lifecycle:** "Forget me" deletes a user at once after Steam sign-in. The daily job deletes
  users with no live grant (disconnected or expired) a day after they lose it.
- **Monitoring:** the Worker's own log lines, Analytics Engine metrics, and a 90-day `error_log` table
  in D1.

## Development

Requires Node 22.22+ (CI uses Node 26) and **npm 12**.

```sh
npm install -g npm@12
npm ci
cp .dev.vars.example .dev.vars   # fill in your own Steam Web API key and an auth secret
npm run db:migrate:local         # create the local D1 schema
npm run dev                      # local Worker on http://localhost:8787
npm run check                    # format check + typecheck + lint + tests
npm run format                   # apply formatting
```

| Concern       | Tool                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Type checking | TypeScript 7 (native compiler)                                                                                                             |
| Linting       | [oxlint](https://oxc.rs/docs/guide/usage/linter) with type-aware rules via `oxlint-tsgolint`                                               |
| Formatting    | [oxfmt](https://oxc.rs/docs/guide/usage/formatter)                                                                                         |
| Tests         | Vitest inside the Workers runtime via [`@cloudflare/vitest-plugin`](https://developers.cloudflare.com/workers/testing/vitest-integration/) |

**Supply-chain rules.** `.npmrc` sets `min-release-age=7`, so npm never installs a package version
published less than 7 days ago, and Dependabot uses a matching 7-day cooldown. npm 12 also refuses
install scripts unless the package is listed in `allowScripts` (currently only `esbuild` and
`workerd`, which download their native binaries).

After changing `wrangler.jsonc` bindings, run `npm run types` and commit `worker-configuration.d.ts`.
After changing the auth configuration in `src/auth/auth.ts`, run `npm run db:generate` and commit the
migration. CI fails if either is out of date.

## Sign-in flow

1. Claude calls `/mcp` without a token and is pointed at the authorization server by
   `/.well-known/oauth-protected-resource`.
2. `/api/auth/oauth2/authorize` sends a browser with no session to `/api/auth/sign-in/steam`, which
   stores the request in a signed, single-use, 10-minute cookie and redirects to Steam.
3. Steam redirects back to `/api/auth/sign-in/steam/callback`. The assertion is checked field by
   field and confirmed with Steam's `check_authentication`. Only then is a user created (or found)
   and a one-hour browser session started, with no IP address or user agent stored.
4. The browser returns to `authorize`, which shows `/consent`. Approving issues a code; Claude
   exchanges it for a one-hour, audience-bound JWT and a rotating refresh token.

Tests run this flow with the client metadata of Claude (hosted callback), Claude Code (loopback redirect
on any port), Cursor, Google Antigravity and Gemini CLI.

### Other apps

There is no dynamic client registration, so an app needs a Client ID Metadata Document: its own, or one
Playlog hosts for it. [The docs page](https://playlog.blueskye.co.uk/docs#other-apps) has the setup steps.

| App                | Client ID                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| Cursor             | Its own document, set by hand in `mcp.json`; Cursor doesn't officially send it by itself yet           |
| Google Antigravity | Its own document, sent automatically (2.6.0 or later)                                                  |
| Gemini CLI         | `/clients/gemini-cli.json`, hosted here (`src/auth/hosted-clients.ts`), set by hand in `settings.json` |
| Gemini app         | Reported to send its own document; untested, as Google limits custom apps to the US                    |

The consent page's CSP must name a loopback client's origin in `form-action`: Chrome applies that rule to
the redirect after the form is sent, and otherwise Allow does nothing.

| Token              | Lifetime                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| Access token (JWT) | 1 hour                                                                                            |
| Refresh token      | Rotating; expires after 30 days unused; reuse outside a 30-second replay window revokes the grant |
| Whole grant        | 90 days from the Steam sign-in (revoked by the daily cron)                                        |
| Authorization code | 60 seconds, single use                                                                            |

Tokens and refresh tokens are stored hashed. Users are stored with a random placeholder email; the
SteamID appears only on the linked account row.

## Performance

Workers Free allows 10 ms of CPU per request. Measured on a 2-core cloud VM with Node 22.

`npm run bench` measures handling a `GetOwnedGames` response (parse, trim, sort, serialise for the
cache) and reading it back from the cache:

| Games in library | Raw response | Cache miss (median / p95) | Cache hit (median) |
| ---------------- | ------------ | ------------------------- | ------------------ |
| 500              | 179 KB       | 0.5 / 4.6 ms              | 0.1 ms             |
| 2,000            | 718 KB       | 2.0 / 5.4 ms              | 0.3 ms             |
| 5,000            | 1.8 MB       | 4.5 / 6.8 ms              | 0.6 ms             |
| 20,000           | 7.2 MB       | 20.1 / 27.1 ms            | 2.5 ms             |

`npm run bench:mcp` measures one MCP request with the library already cached: a fresh server and
handler, the JSON-RPC exchange and the tool's work.

| Request                      | 500 games | 5,000 games | 20,000 games |
| ---------------------------- | --------- | ----------- | ------------ |
| `tools/list`                 | 0.8 ms    | 0.7 ms      | 0.6 ms       |
| `get_play_summary`           | 0.6 ms    | 1.2 ms      | 3.3 ms       |
| `list_my_games`, 50 rows A–Z | 0.8 ms    | 1.6 ms      | 5.4 ms       |
| `list_my_games`, 1,000 rows  | 1.1 ms    | 1.6 ms      | 2.8 ms       |

`get_play_summary` also parses up to 70 KB of tags from Steam, which adds about 0.2 ms.

So a typical tool call on a 5,000-game library costs about 2 ms of CPU with the cache warm, plus
token verification. Libraries much past 5,000 games can exceed the free plan on a cache miss, where
`JSON.parse` of Steam's response dominates; that shows up as a CPU-limit alert, and the fix is
Workers Paid. What got here: a no-allocation fast path for names that need no cleaning, trimming
straight into the cached form (one array per game, about 40% smaller than objects, and checked on a
cache hit without copying), and single-pass top-15 selection for the summary instead of sorting.

### Cold start

The auth instance is built while the isolate starts (`src/auth/instance.ts`), so Better Auth's
construction and context set-up count against the 1-second start-up limit rather than the first
request. Start-up code may not do I/O, so Better Auth's resource seed fails there, is filtered out of
the logs (`src/auth/logger.ts`), and runs on first use instead. Compiling the router still happens on
the first request. On the same 2-core VM (start-up split estimated from a per-step breakdown):

| Step                                                                          | CPU        |
| ----------------------------------------------------------------------------- | ---------- |
| Module start-up (counts against the 1-second start-up limit, not the request) | 100–120 ms |
| First auth request on a new isolate                                           | ~20–25 ms  |
| Later auth requests                                                           | under 1 ms |

The first request on a fresh isolate is still over the free plan's 10 ms, so on Workers Free it may fail
with error 1102 and succeed on retry. Playlog runs on Workers Free for now, since Cloudflare routes
nearly all requests to warm isolates; this is the main argument for moving to Workers Paid. The
minified bundle is 1.7 MB (435 KB gzipped) with the MCP SDK.

## Monitoring

Every tool call and every call to Steam leaves a record, and none of it holds SteamIDs, game names,
tokens or the API key:

- **Workers Logs** (up to 7 days): one JSON line per tool call, Steam call and sign-in, with a request
  ID and a 12-character hash of the grant. Failures are logged with `console.error`, so Cloudflare's
  error grouping and alerts see them. Cloudflare's automatic invocation logs are **off**: they record
  full request URLs and headers, which would put SteamIDs (from the sign-in callbacks) and IP
  addresses in the logs. Uncaught errors are caught at the top of the Worker and recorded instead.
- **Analytics Engine** (`playlog_events`): one data point per event, with kind, name, outcome,
  latency, HTTP status and cache hit.
- **D1 `error_log`** (90 days, at most 1,000 rows a day): every failed tool call, Steam call and
  sign-in, with IDs and URLs scrubbed from the message.
- **Daily job** (03:17 UTC): prunes old rows, writes yesterday's counts to `daily_summary`, and logs an
  `alert` line for each threshold crossed (rejected API key, Steam failures over 5% with or without the
  key, sign-in failures over 10%, over 70,000 calls a day, or a full error
  log). It reads Analytics Engine when `ANALYTICS_ACCOUNT_ID` and `ANALYTICS_API_TOKEN` are set, and
  otherwise summarises `error_log` alone.

Review errors with:

```sh
npx wrangler d1 execute playlog --remote --command \
  "SELECT at, kind, name, code, status, message FROM error_log ORDER BY id DESC LIMIT 50"
npx wrangler d1 execute playlog --remote --command "SELECT * FROM daily_summary ORDER BY day DESC LIMIT 7"
```

There is no admin endpoint, so reviewing adds no attack surface.

## Deployment

Pushing a `v*` tag runs the full check, applies D1 migrations and deploys. `/health` reports the
version that is live. One-time setup:

1. The D1 database `playlog` exists (Western Europe) and its ID is in `wrangler.jsonc`. The deploy
   workflow applies `migrations/` before each deploy.
2. `npx wrangler secret put STEAM_API_KEY` and `npx wrangler secret put BETTER_AUTH_SECRET`
   (generate the secret with `openssl rand -base64 32`).
3. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as secrets on the `production` environment
   in GitHub.
4. For the daily roll-up, give that API token **Account Analytics: Read**. The workflow passes the
   token and account ID to the Worker as `ANALYTICS_API_TOKEN` and `ANALYTICS_ACCOUNT_ID`, so the
   running Worker holds the deploy token. A manual `npm run deploy` clears the account ID, and the
   roll-up then falls back to `error_log` until the next tagged deploy.
5. In the Cloudflare dashboard, turn on alerts for this Worker's errors (which include the daily
   job's `alert` lines) and for CPU-limit exceeded.
6. Set up the contact address `playlog@blueskye.co.uk` (for example with Cloudflare Email Routing).
   The privacy policy, docs and `security.txt` all name it (`CONTACT_EMAIL` in `src/config.ts`).

## Licence

[MIT](LICENSE) © 2026 Skye Brady. If you find it useful, you can
[sponsor the project](https://github.com/sponsors/Flickwire).

Playlog for Steam is an independent project and is not affiliated with, sponsored or endorsed by
Valve Corporation. Steam and the Steam logo are trademarks and/or registered trademarks of Valve
Corporation in the U.S. and/or other countries.

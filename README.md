# Playlog for Steam

A read-only [MCP](https://modelcontextprotocol.io) connector that gives Claude your own Steam play
history (what you own, how long you've played each game, and how recently) so it can recommend
games you'll actually enjoy.

> **Status:** in development (milestone 3 of 7: authorization server). Not yet deployed.

## What it reads

Only the signed-in user's own data, via Steam's official Web API:

| Per game                                          | Source                         |
| ------------------------------------------------- | ------------------------------ |
| App ID, name                                      | `IPlayerService/GetOwnedGames` |
| Total minutes played, minutes in the last 2 weeks | same                           |
| Last played date                                  | same                           |

Plus public store details (genres, categories, release date) for games Claude asks about. Nothing
else: no friends, achievements, wishlist, inventory or profile details. Your Steam **Game details**
privacy setting must be Public.

## Tools

| Tool                | What it returns                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| `get_play_summary`  | Library shape in one call: most played, recent, recently returned to, tried and dropped, never launched |
| `list_my_games`     | Paged per-game playtime and last-played dates                                                           |
| `get_store_details` | Public store details for up to 10 app IDs                                                               |

All tools are read-only and never take a SteamID: the account is always the one that signed in.

## Architecture

One Cloudflare Worker on `playlog.blueskye.co.uk`:

- **OAuth 2.1 server** for Claude: [Better Auth](https://better-auth.com) with its MCP and CIMD
  plugins, state in **D1**. "Sign in through Steam" (OpenID 2.0) is the upstream identity step, so
  the only thing learned from Steam at sign-in is the SteamID.
- **MCP endpoint** at `/mcp`, stateless (MCP 2026-07-28 transport).
- **Steam client** that trims responses to five fields per game and caches them for 15 minutes.
- **Monitoring:** Workers Logs, Analytics Engine metrics, and a 90-day `error_log` table in D1.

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

| Token              | Lifetime                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| Access token (JWT) | 1 hour                                                                                            |
| Refresh token      | Rotating; expires after 30 days unused; reuse outside a 30-second replay window revokes the grant |
| Whole grant        | 90 days from the Steam sign-in (revoked by the daily cron)                                        |
| Authorization code | 60 seconds, single use                                                                            |

Tokens and refresh tokens are stored hashed. Users are stored with a random placeholder email; the
SteamID appears only on the linked account row.

## Performance

Workers Free allows 10 ms of CPU per request. `npm run bench` measures handling a `GetOwnedGames`
response (parse, trim, sort, pack for the cache). Results on a 2-core cloud VM with Node 22:

| Games in library | Raw response | Cache miss (median / p95) | Cache hit (median) |
| ---------------- | ------------ | ------------------------- | ------------------ |
| 500              | 179 KB       | 0.4 / 0.8 ms              | 0.1 ms             |
| 2,000            | 718 KB       | 1.8 / 2.2 ms              | 0.3 ms             |
| 5,000            | 1.8 MB       | 5.0 / 6.5 ms              | 0.8 ms             |
| 20,000           | 7.2 MB       | 25.5 / 32.6 ms            | 4.7 ms             |

Libraries up to about 5,000 games fit the free plan with headroom. Much larger ones can exceed it on
a cache miss, where `JSON.parse` of Steam's response dominates. That shows up as a CPU-limit alert,
and the fix is Workers Paid. Two optimisations got here: a no-allocation fast path for names that
need no cleaning (trimming went from 3.2 ms to 0.6 ms at 5,000 games), and a packed array format
for cached libraries, about 40% smaller than objects.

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
with error 1102 and succeed on retry. Cloudflare routes nearly all requests to warm isolates, but this
is the main argument for Workers Paid at launch. Minifying the bundle halved it to 1.4 MB
(363 KB gzipped).

## Deployment

Pushing a `v*` tag runs the full check, applies D1 migrations and deploys. One-time setup:

1. `npx wrangler d1 create playlog`, then put the returned `database_id` in `wrangler.jsonc`.
   The deploy workflow applies `migrations/` before each deploy.
2. `npx wrangler secret put STEAM_API_KEY` and `npx wrangler secret put BETTER_AUTH_SECRET`
   (generate the secret with `openssl rand -base64 32`).
3. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as secrets on the `production` environment
   in GitHub.

## Licence

[MIT](LICENSE) © 2026 Skye Brady. If you find it useful, you can
[sponsor the project](https://github.com/sponsors/Flickwire).

Playlog for Steam is an independent project and is not affiliated with, sponsored or endorsed by
Valve Corporation. Steam and the Steam logo are trademarks and/or registered trademarks of Valve
Corporation in the U.S. and/or other countries.

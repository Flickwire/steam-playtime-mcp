-- Failed tool and upstream calls, kept 90 days for review (wrangler d1 execute).
-- Never holds SteamIDs, game names, tokens or the API key.
CREATE TABLE IF NOT EXISTS error_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,          -- ISO timestamp
  day TEXT NOT NULL,         -- YYYY-MM-DD (UTC)
  request_id TEXT NOT NULL,
  grant_hash TEXT,           -- truncated SHA-256 of user and client IDs
  kind TEXT NOT NULL,        -- tool | upstream | sign_in | worker
  name TEXT NOT NULL,        -- tool, upstream, "steam_openid", "forget" or a request path
  code TEXT NOT NULL,        -- outcome code
  status INTEGER,            -- HTTP status from upstream, when there was one
  message TEXT NOT NULL      -- error detail with IDs and URLs removed
);
CREATE INDEX IF NOT EXISTS error_log_day ON error_log (day);

-- Caps error_log at 1,000 rows a day: one counter row per day.
CREATE TABLE IF NOT EXISTS error_quota (
  day TEXT PRIMARY KEY,
  used INTEGER NOT NULL
);

-- One row per day, written by the daily cron: counts by kind, name and outcome,
-- and any alert thresholds crossed.
CREATE TABLE IF NOT EXISTS daily_summary (
  day TEXT PRIMARY KEY,
  source TEXT NOT NULL,      -- analytics_engine | error_log
  counts TEXT NOT NULL,      -- JSON
  alerts TEXT NOT NULL       -- JSON array of alert codes
);

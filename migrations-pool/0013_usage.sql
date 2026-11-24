-- Storepier pooled database (binding DB_POOL), migration 13: usage rollup.
--
-- usage_daily, usage_routes_daily and usage_snapshot are PLATFORM tables (no tenant_id). The usage-rollup
-- job (src/features/usage/rollup.ts) reaches them only through platformDb() and they are listed in
-- PLATFORM_TABLES (src/features/tenant/tables.ts). usage_routes_daily is created now so a later round can
-- fill top routes without a second migration; nothing writes it yet.

CREATE TABLE usage_daily (
  tenant_id    TEXT NOT NULL,
  day          TEXT NOT NULL,
  requests     INTEGER NOT NULL DEFAULT 0,
  bot_requests INTEGER NOT NULL DEFAULT 0,
  errors_5xx   INTEGER NOT NULL DEFAULT 0,
  p95_ms       INTEGER,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (tenant_id, day)
);
CREATE INDEX idx_usage_daily_day ON usage_daily(day);

CREATE TABLE usage_routes_daily (
  tenant_id TEXT NOT NULL,
  day       TEXT NOT NULL,
  route     TEXT NOT NULL,
  requests  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day, route)
);

CREATE TABLE usage_snapshot (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  computed_at TEXT NOT NULL,
  body_json   TEXT NOT NULL
);

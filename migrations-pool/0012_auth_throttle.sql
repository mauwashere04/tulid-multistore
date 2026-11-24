-- Storepier pooled database (binding DB_POOL), migration 12: sign-in throttles.
--
-- auth_throttle is a PLATFORM table (no tenant_id): password misses and per-IP code-send counts for every store
-- and the operator console. It is reached only through platformDb() and listed in PLATFORM_TABLES
-- (src/features/tenant/tables.ts). Rows hold a hash of the address, never a raw IP.

CREATE TABLE auth_throttle (
  key          TEXT PRIMARY KEY,
  hits         INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  expires_at   INTEGER NOT NULL
);
CREATE INDEX idx_auth_throttle_expires ON auth_throttle (expires_at);

-- Storepier pooled database (binding DB_POOL), migration 16: custom domains (GFG launch M8).
--
-- tenant_domains   one row per domain a store registered through /op (developer) or /app (owner self-serve).
--                  The request path does not read this table. A hostname is copied into tenant_hostnames only once
--                  it is proven live, and only then can it become primary.
--   mode           'developer' (their own Cloudflare custom domain or route) or 'self_serve' (Cloudflare for SaaS)
--   status         pending, verifying, active, error
--   verification_* ownership TXT from Cloudflare (not a secret)
--   ssl_*          certificate TXT from Cloudflare (not a secret)
--   cf_*           Cloudflare custom hostname id and the last status strings
--   last_error     short safe text, never a token
--
-- tenant_domain_policy   per store, whether the owner may use self-serve. Default on. The platform switch is separate.
--
-- Backfill: every hostname that already routes a store is recorded as an active developer domain.
--
-- Additive only: two new tables, nothing existing is touched.

CREATE TABLE tenant_domains (
  hostname TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  mode TEXT NOT NULL CHECK (mode IN ('developer', 'self_serve')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verifying', 'active', 'error')),
  verification_txt_name TEXT,
  verification_txt_value TEXT,
  ssl_txt_name TEXT,
  ssl_txt_value TEXT,
  ssl_status TEXT,
  cf_status TEXT,
  cf_custom_hostname_id TEXT,
  last_error TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  checked_at TEXT,
  activated_at TEXT
);

CREATE INDEX idx_tenant_domains_tenant ON tenant_domains (tenant_id, hostname);
CREATE INDEX idx_tenant_domains_status ON tenant_domains (status, checked_at);

CREATE TABLE tenant_domain_policy (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
  self_serve_allowed INTEGER NOT NULL DEFAULT 1 CHECK (self_serve_allowed IN (0, 1))
);

INSERT INTO tenant_domains (hostname, tenant_id, mode, status, created_by, activated_at)
SELECT hostname, tenant_id, 'developer', 'active', 'migration-0016', datetime('now')
FROM tenant_hostnames;

-- Storepier pooled database (binding DB_POOL), migration set 1 of 3: the tenant registry.
--
-- One D1 holds every store. A request resolves hostname -> tenant_hostnames -> tenants (and its shard), so adding a
-- store inserts rows and needs no new binding or redeploy (src/features/tenant/provision.ts).
--
-- These two tables are PLATFORM tables: they have no tenant_id and are reached only through platformDb().

CREATE TABLE tenants (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  site_type        TEXT NOT NULL DEFAULT 'store' CHECK (site_type IN ('store', 'business')),
  plan             TEXT NOT NULL DEFAULT 'free',
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'provisioning')),
  cache_version    INTEGER NOT NULL DEFAULT 1,
  budget_state     TEXT NOT NULL DEFAULT 'ok' CHECK (budget_state IN ('ok', 'warn', 'over')),
  -- The D1 binding that holds this tenant's data. Only DB_POOL exists today; the column is the seam for shards later.
  shard            TEXT NOT NULL DEFAULT 'DB_POOL',
  -- What src/features/tenant/tenants.json used to hold per store.
  currency         TEXT NOT NULL DEFAULT 'usd',
  theme_id         TEXT NOT NULL DEFAULT 'essentials',
  canonical_origin TEXT NOT NULL,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE tenant_hostnames (
  hostname   TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1))
);

CREATE INDEX idx_tenant_hostnames_tenant ON tenant_hostnames (tenant_id, hostname);

-- At most one primary hostname per tenant.
CREATE UNIQUE INDEX idx_tenant_hostnames_primary ON tenant_hostnames (tenant_id) WHERE is_primary = 1;

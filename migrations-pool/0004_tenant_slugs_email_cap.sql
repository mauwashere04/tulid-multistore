-- Storepier pooled database (binding DB_POOL), migration 4: store slugs, slug history and the platform email counter.
--
-- All three are PLATFORM objects (no tenant_id): they are reached only through platformDb() and are listed in
-- PLATFORM_TABLES (src/features/tenant/tables.ts).

-- The public, renameable name a store is addressed by in path mode: /s/<slug>. Lowercase letters, digits and dashes,
-- 3 to 40 characters. The reserved-word list lives in src/config/addressing.ts (validateSlug), not in SQL, so it can
-- grow without a migration. tenants.id stays the immutable tenant_id on every row; renaming a slug never touches it.
-- Nullable only because SQLite cannot add a NOT NULL column without a default; the backfill below fills every row
-- and provisioning always writes one.
ALTER TABLE tenants ADD COLUMN slug TEXT
  CHECK (slug IS NULL OR (length(slug) BETWEEN 3 AND 40 AND slug NOT GLOB '*[^a-z0-9-]*'));

-- Backfill: an existing store keeps its id as its slug. Ids that could not be a slug (shorter than 3 characters, or a
-- reserved word) get a 'store-' prefix.
UPDATE tenants
   SET slug = CASE
     WHEN length(id) < 3
       OR id IN ('app', 'op', 'api', 'hooks', 's', 'admin', 'platform', 'www', 'assets', '_astro', 'static', 'login', 'signup')
     THEN 'store-' || id
     ELSE id
   END
 WHERE slug IS NULL;

CREATE UNIQUE INDEX idx_tenants_slug ON tenants (slug);

-- A renamed store's previous slugs. A request for /s/<old_slug>/... is answered 301 to the current slug until
-- expires_at (90 days after the rename). An old slug cannot be claimed by another store while its row is live.
CREATE TABLE tenant_slug_history (
  old_slug   TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id),
  retired_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE INDEX idx_tenant_slug_history_tenant ON tenant_slug_history (tenant_id);

-- Sends through the shared platform email account (Brevo), one row per UTC day. The daily cap is checked and counted
-- in one conditional UPSERT (src/features/email/dailyCap.ts), so two concurrent sends cannot both take the last slot.
CREATE TABLE email_daily_sends (
  day  TEXT PRIMARY KEY,
  sent INTEGER NOT NULL DEFAULT 0
);

-- Storepier pooled database (binding DB_POOL), migration 15: per-store URL redirects (Round G4).
--
-- redirects   old addresses that should keep working after a store moves here (for example from Shopify). Tenant scoped:
--             tenant_id first in the key, so two stores may both redirect /pages/about. The operator replaces a store's
--             whole list at once (/op/tools, src/features/redirects/redirects.ts replaceRedirects).
--   from_path   the old path, normalized: lowercase, no query or fragment, no trailing slash ('/' stays '/')
--   to_path     where it goes: a root-relative storefront path or an https URL
--
-- The storefront only reads this table for a request that would otherwise be a 404, so normal pages cost no query.
--
-- Additive only: one new table, nothing existing is touched.

CREATE TABLE redirects (
  tenant_id  TEXT NOT NULL,
  from_path  TEXT NOT NULL,
  to_path    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, from_path)
);

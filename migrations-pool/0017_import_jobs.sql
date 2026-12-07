-- Storepier pooled database (binding DB_POOL), migration 17: background import jobs (GFG launch M8B).
--
-- import_jobs   one row per Shopify product or blog import started from /op/tools/import.
--               The CSV lives in R2 at csv_key (import-jobs/<id>.csv), never in this row.
--   kind        'products' or 'posts'
--   status      queued, running, done, error
--   steps       completed batches, and the optimistic-lock counter
--   attempts    consecutive failures of the current batch
--   no_progress consecutive batches that did not move the cursor
--   *_json      totals, image issues and warnings. image_issue_count counts every issue, including ones not stored.
--
-- Times are epoch milliseconds, matching auth_accounts (migration 0011).
--
-- Additive only: one new table, nothing existing is touched.

CREATE TABLE import_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('products', 'posts')),
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  origin TEXT NOT NULL,
  blog_handle TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'error')),
  cursor INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  steps INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  no_progress INTEGER NOT NULL DEFAULT 0,
  totals_json TEXT NOT NULL DEFAULT '{}',
  image_issues_json TEXT NOT NULL DEFAULT '[]',
  image_issue_count INTEGER NOT NULL DEFAULT 0,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  csv_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE INDEX idx_import_jobs_tenant ON import_jobs (tenant_id, created_at DESC);
CREATE INDEX idx_import_jobs_status ON import_jobs (status, updated_at);

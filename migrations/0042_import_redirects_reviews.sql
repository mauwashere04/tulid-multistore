-- 0042: paths imported from another platform, and product reviews imported with them.
-- Additive. The storefront looks up from_path; a missing table is ignored.

CREATE TABLE IF NOT EXISTS redirects (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  from_path  TEXT    NOT NULL UNIQUE,
  to_path    TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS product_reviews (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  product_slug TEXT    NOT NULL,
  author       TEXT    NOT NULL,
  rating       INTEGER NOT NULL,
  body         TEXT    NOT NULL DEFAULT '',
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_product_reviews_slug ON product_reviews (product_slug);

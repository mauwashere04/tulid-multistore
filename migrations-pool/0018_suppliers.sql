-- Storepier pooled database (binding DB_POOL), migration 18: dropshipping suppliers (EPROLO first).
--
-- supplier_product_links  which supplier product/variant fulfils a store product or variant.
--   variant_id            0 = the product itself (a product without variants); otherwise product_variants.id.
--   external_product_id   the supplier's product id (EPROLO product id).
--   external_variant_id   the supplier's variant id (EPROLO `variantsid`, required by New Order).
--   external_sku          the supplier's SKU, for display and matching.
--   cost_cents            the supplier cost when last linked or imported, for margin display only.
--
-- supplier_orders         one row per (order, supplier): the idempotency record for pushing an order.
--   status                pending (claimed, push in flight) | pushed | failed | shipped
--   external_order_id     the supplier's order code once pushed.
--   tracking_*            the latest tracking the supplier sent through its webhook.
--   The primary key makes a second push of the same order impossible: a push first claims the row, and only a
--   failed (or long-abandoned pending) row can be claimed again.
--
-- Additive only: two new tables, nothing existing is touched.

CREATE TABLE IF NOT EXISTS supplier_product_links (
  tenant_id           TEXT    NOT NULL,
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  supplier            TEXT    NOT NULL CHECK (supplier IN ('eprolo')),
  product_id          INTEGER NOT NULL REFERENCES products(id),
  variant_id          INTEGER NOT NULL DEFAULT 0,
  external_product_id TEXT    NOT NULL,
  external_variant_id TEXT,
  external_sku        TEXT,
  cost_cents          INTEGER,
  updated_at          TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_supplier_links_target
  ON supplier_product_links (tenant_id, supplier, product_id, variant_id);
CREATE INDEX IF NOT EXISTS idx_supplier_links_external
  ON supplier_product_links (tenant_id, supplier, external_product_id);

CREATE TABLE IF NOT EXISTS supplier_orders (
  tenant_id         TEXT    NOT NULL,
  order_id          INTEGER NOT NULL REFERENCES orders(id),
  supplier          TEXT    NOT NULL CHECK (supplier IN ('eprolo')),
  status            TEXT    NOT NULL CHECK (status IN ('pending', 'pushed', 'failed', 'shipped')),
  external_order_id TEXT,
  last_error        TEXT,
  attempts          INTEGER NOT NULL DEFAULT 0,
  tracking_number   TEXT,
  tracking_company  TEXT,
  tracking_url      TEXT,
  pushed_at         TEXT,
  shipped_at        TEXT,
  created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, order_id, supplier)
);
CREATE INDEX IF NOT EXISTS idx_supplier_orders_status
  ON supplier_orders (tenant_id, supplier, status, updated_at);

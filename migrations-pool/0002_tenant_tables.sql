-- Storepier pooled database (binding DB_POOL), migration set 2 of 3: every tenant table.
--
-- This is the final shape of the per-store migrations/0001..0041 in one file, with two changes applied to all of it:
--   1. every table has `tenant_id TEXT NOT NULL` (no default, so an unscoped INSERT fails loudly), and
--   2. tenant_id is the FIRST column of every index, primary key and unique key.
--
-- Row ids stay globally unique (`id INTEGER PRIMARY KEY AUTOINCREMENT`), so `last_row_id`, RETURNING id and the
-- single-column foreign keys keep working. Isolation does not rest on the ids: every query is scoped by tenant_id
-- (src/features/tenant/tenantDb.ts refuses one that is not).
--
-- Remote-safety rules from migrations/0039 are kept: no CASE and no comments inside a trigger body.

CREATE TABLE products (
  tenant_id         TEXT    NOT NULL,
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT    NOT NULL,
  description       TEXT,
  price_cents       INTEGER NOT NULL,
  currency          TEXT    NOT NULL DEFAULT 'usd',
  image_key         TEXT,
  stock             INTEGER NOT NULL DEFAULT 0,
  active            INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
  slug              TEXT,
  variant_label     TEXT,
  related_ids       TEXT,
  weight_grams      INTEGER,
  requires_shipping INTEGER NOT NULL DEFAULT 1,
  public_id         TEXT,
  file_key          TEXT,
  file_name         TEXT,
  file_mime         TEXT,
  file_size_bytes   INTEGER
);
CREATE UNIQUE INDEX idx_products_slug ON products (tenant_id, slug);
CREATE UNIQUE INDEX idx_products_public_id ON products (tenant_id, public_id) WHERE public_id IS NOT NULL;
CREATE INDEX idx_products_active_created ON products (tenant_id, active, created_at DESC);

-- Full-text search. External-content table over products, kept in sync by triggers. The index is shared by every
-- tenant (an FTS5 table cannot carry a tenant column in its key); queries join products and filter on tenant_id.
CREATE VIRTUAL TABLE products_fts USING fts5(
  name,
  description,
  content='products',
  content_rowid='id'
);

CREATE TRIGGER products_fts_ai AFTER INSERT ON products BEGIN
  INSERT INTO products_fts(rowid, name, description)
    VALUES (new.id, new.name, new.description);
END;

CREATE TRIGGER products_fts_ad AFTER DELETE ON products BEGIN
  INSERT INTO products_fts(products_fts, rowid, name, description)
    VALUES ('delete', old.id, old.name, old.description);
END;

CREATE TRIGGER products_fts_au AFTER UPDATE ON products BEGIN
  INSERT INTO products_fts(products_fts, rowid, name, description)
    VALUES ('delete', old.id, old.name, old.description);
  INSERT INTO products_fts(rowid, name, description)
    VALUES (new.id, new.name, new.description);
END;

CREATE TABLE categories (
  tenant_id  TEXT    NOT NULL,
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  slug       TEXT    NOT NULL,
  parent_id  INTEGER REFERENCES categories(id),
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  public_id  TEXT
);
CREATE UNIQUE INDEX idx_categories_slug ON categories (tenant_id, slug);
CREATE INDEX idx_categories_parent ON categories (tenant_id, parent_id);
CREATE UNIQUE INDEX idx_categories_public_id ON categories (tenant_id, public_id) WHERE public_id IS NOT NULL;

CREATE TABLE product_categories (
  tenant_id   TEXT    NOT NULL,
  product_id  INTEGER NOT NULL REFERENCES products(id),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  PRIMARY KEY (tenant_id, product_id, category_id)
);
CREATE INDEX idx_pc_category ON product_categories (tenant_id, category_id);

CREATE TABLE product_images (
  tenant_id  TEXT    NOT NULL,
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  image_key  TEXT    NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  alt        TEXT,
  public_id  TEXT
);
CREATE INDEX idx_product_images_product ON product_images (tenant_id, product_id, position);
CREATE UNIQUE INDEX idx_product_images_public_id ON product_images (tenant_id, public_id) WHERE public_id IS NOT NULL;

CREATE TABLE product_variants (
  tenant_id    TEXT    NOT NULL,
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id   INTEGER NOT NULL REFERENCES products(id),
  label        TEXT    NOT NULL,
  price_cents  INTEGER NOT NULL,
  stock        INTEGER NOT NULL DEFAULT 0,
  sku          TEXT,
  position     INTEGER NOT NULL DEFAULT 0,
  active       INTEGER NOT NULL DEFAULT 1,
  image_id     INTEGER,
  weight_grams INTEGER,
  public_id    TEXT
);
CREATE INDEX idx_variants_product ON product_variants (tenant_id, product_id, position);
CREATE UNIQUE INDEX idx_product_variants_public_id ON product_variants (tenant_id, public_id) WHERE public_id IS NOT NULL;

CREATE TABLE product_extras (
  tenant_id         TEXT    NOT NULL,
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id        INTEGER NOT NULL REFERENCES products(id),
  label             TEXT    NOT NULL,
  price_delta_cents INTEGER NOT NULL DEFAULT 0,
  position          INTEGER NOT NULL DEFAULT 0,
  active            INTEGER NOT NULL DEFAULT 1,
  public_id         TEXT
);
CREATE INDEX idx_extras_product ON product_extras (tenant_id, product_id, position);
CREATE UNIQUE INDEX idx_product_extras_public_id ON product_extras (tenant_id, public_id) WHERE public_id IS NOT NULL;

CREATE TABLE orders (
  tenant_id                TEXT    NOT NULL,
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_session_id      TEXT,
  email                    TEXT,
  amount_total_cents       INTEGER NOT NULL,
  currency                 TEXT    NOT NULL DEFAULT 'usd',
  status                   TEXT    NOT NULL DEFAULT 'pending',
  created_at               TEXT    NOT NULL DEFAULT (datetime('now')),
  public_id                TEXT,
  discount_cents           INTEGER NOT NULL DEFAULT 0,
  tax_cents                INTEGER NOT NULL DEFAULT 0,
  fulfillment_status       TEXT    NOT NULL DEFAULT 'unfulfilled',
  tracking_carrier         TEXT,
  tracking_number          TEXT,
  fulfilled_at             TEXT,
  shipping_cents           INTEGER NOT NULL DEFAULT 0,
  ship_address             TEXT,
  payment_method           TEXT,
  settlement_token         TEXT DEFAULT 'legacy',
  provider_payment_id      TEXT,
  provider_refunded_cents  INTEGER NOT NULL DEFAULT 0,
  external_refunded_cents  INTEGER NOT NULL DEFAULT 0,
  refund_review_reason     TEXT,
  refund_reviewed_at       TEXT,
  refund_reviewed_by       TEXT,
  refunded_cents           INTEGER
    GENERATED ALWAYS AS (
      MIN(amount_total_cents, provider_refunded_cents + external_refunded_cents)
    ) VIRTUAL,
  shipping_label           TEXT,
  shipping_weight_grams    INTEGER,
  label_url                TEXT,
  delivery_method          TEXT
);
CREATE UNIQUE INDEX idx_orders_provider_session ON orders (tenant_id, provider_session_id);
CREATE UNIQUE INDEX idx_orders_public_id ON orders (tenant_id, public_id);
CREATE INDEX idx_orders_created ON orders (tenant_id, created_at DESC);
CREATE INDEX idx_orders_email_created ON orders (tenant_id, email, created_at DESC);
CREATE INDEX orders_provider_payment ON orders (tenant_id, provider_payment_id) WHERE provider_payment_id IS NOT NULL;

CREATE TABLE order_items (
  tenant_id       TEXT    NOT NULL,
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id        INTEGER NOT NULL REFERENCES orders(id),
  product_id      INTEGER REFERENCES products(id),
  name            TEXT    NOT NULL,
  price_cents     INTEGER NOT NULL,
  quantity        INTEGER NOT NULL DEFAULT 1,
  variant_id      INTEGER,
  public_id       TEXT,
  file_key        TEXT,
  file_name       TEXT,
  file_mime       TEXT,
  file_size_bytes INTEGER,
  downloads       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_order_items_order ON order_items (tenant_id, order_id);
CREATE UNIQUE INDEX idx_order_items_public_id ON order_items (tenant_id, public_id) WHERE public_id IS NOT NULL;

CREATE TABLE order_item_ids (
  tenant_id       TEXT NOT NULL,
  public_id       TEXT NOT NULL,
  order_public_id TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, public_id)
);
CREATE INDEX idx_order_item_ids_order ON order_item_ids (tenant_id, order_public_id);

CREATE TRIGGER trg_order_item_public_id_insert
BEFORE INSERT ON order_items
WHEN NEW.public_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'order item public ID belongs to another order')
   WHERE EXISTS (
     SELECT 1 FROM order_item_ids i
     JOIN orders o ON o.id = NEW.order_id AND o.tenant_id = NEW.tenant_id
     WHERE i.tenant_id = NEW.tenant_id AND i.public_id = NEW.public_id AND i.order_public_id <> o.public_id
   );
  INSERT OR IGNORE INTO order_item_ids (tenant_id, public_id, order_public_id)
    SELECT NEW.tenant_id, NEW.public_id, o.public_id FROM orders o WHERE o.id = NEW.order_id AND o.tenant_id = NEW.tenant_id;
END;

CREATE TRIGGER trg_order_item_public_id_update
BEFORE UPDATE OF public_id ON order_items
WHEN NEW.public_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'order item public ID belongs to another order')
   WHERE EXISTS (
     SELECT 1 FROM order_item_ids i
     JOIN orders o ON o.id = NEW.order_id AND o.tenant_id = NEW.tenant_id
     WHERE i.tenant_id = NEW.tenant_id AND i.public_id = NEW.public_id AND i.order_public_id <> o.public_id
   );
  INSERT OR IGNORE INTO order_item_ids (tenant_id, public_id, order_public_id)
    SELECT NEW.tenant_id, NEW.public_id, o.public_id FROM orders o WHERE o.id = NEW.order_id AND o.tenant_id = NEW.tenant_id;
END;

CREATE TABLE order_guest_access (
  tenant_id       TEXT    NOT NULL,
  order_public_id TEXT    NOT NULL,
  access_token    TEXT    NOT NULL,
  generation      INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  rotated_at      TEXT,
  hidden_at       TEXT,
  PRIMARY KEY (tenant_id, order_public_id)
);
CREATE UNIQUE INDEX idx_order_guest_access_token ON order_guest_access (tenant_id, access_token);

CREATE TABLE order_reference_aliases (
  tenant_id       TEXT NOT NULL,
  reference       TEXT NOT NULL,
  order_public_id TEXT NOT NULL,
  PRIMARY KEY (tenant_id, reference)
);
CREATE UNIQUE INDEX idx_order_reference_aliases_order ON order_reference_aliases (tenant_id, order_public_id);

CREATE TABLE order_notifications (
  tenant_id        TEXT    NOT NULL,
  order_id         INTEGER NOT NULL REFERENCES orders(id),
  kind             TEXT    NOT NULL,
  state            TEXT    NOT NULL DEFAULT 'pending',
  attempts         INTEGER NOT NULL DEFAULT 0,
  lease_expires_at TEXT,
  last_error       TEXT,
  created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
  sent_at          TEXT,
  PRIMARY KEY (tenant_id, order_id, kind)
);
CREATE INDEX idx_order_notifications_unsent ON order_notifications (tenant_id, state, lease_expires_at, created_at);

CREATE TABLE order_inventory_exceptions (
  tenant_id     TEXT    NOT NULL,
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id     TEXT    NOT NULL,
  order_id      INTEGER NOT NULL REFERENCES orders(id),
  product_id    INTEGER NOT NULL,
  variant_id    INTEGER,
  requested_qty INTEGER NOT NULL,
  consumed_qty  INTEGER NOT NULL,
  shortfall_qty INTEGER NOT NULL,
  resolved_at   TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_inventory_exceptions_public_id ON order_inventory_exceptions (tenant_id, public_id);
CREATE INDEX idx_inventory_exceptions_unresolved ON order_inventory_exceptions (tenant_id, resolved_at, created_at);

CREATE TABLE pending_payments (
  tenant_id             TEXT    NOT NULL,
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id             TEXT    NOT NULL,
  payment_hash          TEXT    NOT NULL,
  backend               TEXT    NOT NULL,
  bolt11                TEXT,
  amount_sat            INTEGER,
  amount_total_cents    INTEGER NOT NULL,
  currency              TEXT    NOT NULL,
  email                 TEXT,
  items                 TEXT,
  status                TEXT    NOT NULL DEFAULT 'pending',
  expires_at            TEXT,
  created_at            TEXT    NOT NULL DEFAULT (datetime('now')),
  shipping_cents        INTEGER NOT NULL DEFAULT 0,
  ship_address          TEXT,
  reservation_id        TEXT,
  shipping_label        TEXT,
  shipping_weight_grams INTEGER,
  delivery_method       TEXT
);
CREATE UNIQUE INDEX idx_pending_payments_public_id ON pending_payments (tenant_id, public_id);
CREATE UNIQUE INDEX idx_pending_payments_hash ON pending_payments (tenant_id, payment_hash);

CREATE TABLE checkout_reservations (
  tenant_id      TEXT NOT NULL,
  public_id      TEXT NOT NULL,
  items          TEXT NOT NULL,
  payment_method TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'active',
  expires_at     TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  terminal_at    TEXT,
  PRIMARY KEY (tenant_id, public_id)
);
CREATE INDEX idx_checkout_reservations_expiry ON checkout_reservations (tenant_id, payment_method, status, expires_at);

CREATE TABLE refunds (
  tenant_id          TEXT    NOT NULL,
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id          TEXT    NOT NULL,
  order_id           INTEGER NOT NULL REFERENCES orders(id),
  kind               TEXT    NOT NULL,
  status             TEXT    NOT NULL DEFAULT 'pending',
  amount_cents       INTEGER NOT NULL,
  provider           TEXT,
  provider_refund_id TEXT,
  provider_event_id  TEXT,
  reason             TEXT,
  note               TEXT,
  created_by         TEXT,
  idempotency_key    TEXT    NOT NULL,
  reverses_refund_id INTEGER REFERENCES refunds(id),
  created_at         TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at         TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_refunds_public_id ON refunds (tenant_id, public_id);
CREATE UNIQUE INDEX idx_refunds_idempotency ON refunds (tenant_id, idempotency_key);
CREATE UNIQUE INDEX idx_refunds_reverses ON refunds (tenant_id, reverses_refund_id);
CREATE UNIQUE INDEX refunds_provider_refund ON refunds (tenant_id, provider, provider_refund_id) WHERE provider_refund_id IS NOT NULL;
CREATE UNIQUE INDEX refunds_provider_event ON refunds (tenant_id, provider, provider_event_id) WHERE provider_event_id IS NOT NULL;
CREATE INDEX refunds_order_created ON refunds (tenant_id, order_id, created_at DESC);

CREATE TABLE refund_sync_events (
  tenant_id                 TEXT    NOT NULL,
  provider_event_id         TEXT    NOT NULL,
  provider                  TEXT    NOT NULL,
  provider_payment_id       TEXT,
  provider_charge_id        TEXT,
  cumulative_refunded_cents INTEGER NOT NULL,
  currency                  TEXT,
  status                    TEXT    NOT NULL DEFAULT 'pending',
  attempts                  INTEGER NOT NULL DEFAULT 0,
  last_error                TEXT,
  created_at                TEXT    NOT NULL DEFAULT (datetime('now')),
  processed_at              TEXT,
  PRIMARY KEY (tenant_id, provider_event_id)
);
CREATE INDEX refund_sync_events_status ON refund_sync_events (tenant_id, status, created_at);
CREATE INDEX refund_sync_events_payment ON refund_sync_events (tenant_id, provider_payment_id) WHERE provider_payment_id IS NOT NULL;

CREATE TABLE shipping_labels (
  tenant_id      TEXT    NOT NULL,
  order_id       INTEGER NOT NULL REFERENCES orders(id),
  status         TEXT    NOT NULL,
  shipment_id    TEXT    NOT NULL,
  rate_id        TEXT,
  transaction_id TEXT,
  provider       TEXT,
  service        TEXT,
  amount_cents   INTEGER,
  tracking_number TEXT,
  label_url      TEXT,
  error          TEXT,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  claim_token    TEXT,
  PRIMARY KEY (tenant_id, order_id)
);

CREATE TABLE shipping_label_attempts (
  tenant_id       TEXT    NOT NULL,
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id        INTEGER NOT NULL REFERENCES orders(id),
  claim_token     TEXT    NOT NULL,
  outcome         TEXT    NOT NULL CHECK (
    outcome IN ('purchased', 'refunded', 'failed', 'force_discarded')
  ),
  shipment_id     TEXT    NOT NULL,
  rate_id         TEXT,
  transaction_id  TEXT,
  provider        TEXT,
  service         TEXT,
  amount_cents    INTEGER,
  tracking_number TEXT,
  label_url       TEXT,
  error           TEXT,
  created_at      TEXT    NOT NULL,
  settled_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_shipping_label_attempts_claim ON shipping_label_attempts (tenant_id, claim_token);
CREATE INDEX idx_shipping_label_attempts_order ON shipping_label_attempts (tenant_id, order_id, settled_at DESC, id DESC);

CREATE TABLE media (
  tenant_id     TEXT    NOT NULL,
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  image_key     TEXT    NOT NULL,
  original_name TEXT    NOT NULL,
  mime_type     TEXT,
  size_bytes    INTEGER,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  width         INTEGER,
  height        INTEGER,
  public_id     TEXT
);
CREATE UNIQUE INDEX idx_media_image_key ON media (tenant_id, image_key);
CREATE INDEX media_created ON media (tenant_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX idx_media_public_id ON media (tenant_id, public_id) WHERE public_id IS NOT NULL;

CREATE TABLE pages (
  tenant_id     TEXT    NOT NULL,
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  title         TEXT    NOT NULL,
  slug          TEXT    NOT NULL,
  body_markdown TEXT    NOT NULL DEFAULT '',
  published     INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  layout        TEXT    NOT NULL DEFAULT 'standard',
  public_id     TEXT
);
CREATE UNIQUE INDEX idx_pages_slug ON pages (tenant_id, slug);
CREATE INDEX pages_published_title ON pages (tenant_id, published, title COLLATE NOCASE);
CREATE UNIQUE INDEX idx_pages_public_id ON pages (tenant_id, public_id) WHERE public_id IS NOT NULL;

CREATE TABLE page_media (
  tenant_id TEXT    NOT NULL,
  page_id   INTEGER NOT NULL REFERENCES pages(id),
  media_id  INTEGER NOT NULL REFERENCES media(id),
  PRIMARY KEY (tenant_id, page_id, media_id)
);
CREATE INDEX page_media_media ON page_media (tenant_id, media_id, page_id);

CREATE TABLE menu_items (
  tenant_id   TEXT    NOT NULL,
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  location    TEXT    NOT NULL CHECK (location IN ('header', 'footer')),
  target_type TEXT    NOT NULL CHECK (
                target_type IN ('home', 'catalog', 'page', 'product', 'category')
              ),
  target_id   INTEGER,
  label       TEXT,
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  public_id   TEXT,
  CHECK (
    (target_type IN ('home', 'catalog') AND target_id IS NULL) OR
    (target_type IN ('page', 'product', 'category') AND target_id IS NOT NULL)
  )
);
CREATE INDEX idx_menu_items_location ON menu_items (tenant_id, location, position, id);
CREATE UNIQUE INDEX idx_menu_items_singleton ON menu_items (tenant_id, location, target_type) WHERE target_type IN ('home', 'catalog');
CREATE UNIQUE INDEX idx_menu_items_public_id ON menu_items (tenant_id, public_id) WHERE public_id IS NOT NULL;

CREATE TABLE settings (
  tenant_id  TEXT NOT NULL,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, key)
);

CREATE TABLE admin_users (
  tenant_id          TEXT    NOT NULL,
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  email              TEXT    NOT NULL COLLATE NOCASE,
  role               TEXT    NOT NULL CHECK (role IN ('platform', 'owner', 'staff')),
  status             TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  credential_kind    TEXT    NOT NULL DEFAULT 'magic-link',
  credential_version INTEGER NOT NULL DEFAULT 1,
  created_at         TEXT    NOT NULL DEFAULT (datetime('now')),
  last_login_at      TEXT
);
CREATE UNIQUE INDEX idx_admin_users_email ON admin_users (tenant_id, email);

CREATE TABLE auth_tokens (
  tenant_id  TEXT NOT NULL,
  nonce      TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('login', 'invite')),
  email      TEXT NOT NULL COLLATE NOCASE,
  role       TEXT CHECK (role IN ('platform', 'owner', 'staff')),
  issued_by  TEXT,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, nonce)
);
CREATE INDEX idx_auth_tokens_email ON auth_tokens (tenant_id, email, kind, created_at);
CREATE INDEX idx_auth_tokens_expiry ON auth_tokens (tenant_id, expires_at);

CREATE TABLE admin_audit (
  tenant_id   TEXT    NOT NULL,
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT    NOT NULL DEFAULT (datetime('now')),
  actor_id    INTEGER,
  actor_email TEXT,
  actor_role  TEXT,
  action      TEXT    NOT NULL,
  target      TEXT,
  detail      TEXT,
  ip          TEXT
);
CREATE INDEX idx_admin_audit_at ON admin_audit (tenant_id, at);

CREATE TABLE theme_installs (
  tenant_id     TEXT NOT NULL,
  id            TEXT NOT NULL,
  theme_id      TEXT NOT NULL,
  theme_version TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('live', 'draft')),
  settings_json TEXT NOT NULL DEFAULT '{}',
  sections_json TEXT NOT NULL DEFAULT '[]',
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX idx_theme_installs_role ON theme_installs (tenant_id, role, updated_at);

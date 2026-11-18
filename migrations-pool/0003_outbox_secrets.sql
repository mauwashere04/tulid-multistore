-- Storepier pooled database (binding DB_POOL), migration set 3 of 3: the domain-event outbox and the per-store secrets.
-- Both are tenant tables: tenant_id is NOT NULL and the first column of every key and index.

-- Domain events. A feature writes a row in the SAME D1 batch as the change it describes (emitEvent in
-- src/features/events/outbox.ts), so an event exists exactly when its change does. Nothing writes events yet and
-- nothing reads them yet; delivery (webhooks, retries) comes later and moves delivery_state and attempts.
CREATE TABLE outbox (
  tenant_id      TEXT    NOT NULL,
  id             TEXT    NOT NULL,
  type           TEXT    NOT NULL,
  payload        TEXT    NOT NULL CHECK (json_valid(payload)),
  created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  delivery_state TEXT    NOT NULL DEFAULT 'pending',
  attempts       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX idx_outbox_delivery ON outbox (tenant_id, delivery_state, created_at);

-- Per-store secrets, envelope-encrypted (src/features/secrets/envelope.ts). Each store has one data key, itself stored
-- here wrapped by the master key (the Worker secret STOREPIER_MASTER_KEY), under the reserved name '__dek:<version>'.
-- Every other row holds one secret encrypted with that data key. key_version is the version of the data key that
-- encrypted the row, so a data key can be rotated by adding '__dek:2' and re-encrypting. ciphertext and iv are base64.
CREATE TABLE secrets (
  tenant_id   TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  ciphertext  TEXT    NOT NULL,
  iv          TEXT    NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, name)
);

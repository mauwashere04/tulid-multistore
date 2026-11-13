-- 0043: test-mode payment claims (PayPal, PayMongo, Xendit, GCash, bank).
-- One row per rail + event. A replay hits the primary key and does not insert a second order.

CREATE TABLE IF NOT EXISTS payment_events (
  rail          TEXT    NOT NULL,
  event_id      TEXT    NOT NULL,
  amount_cents  INTEGER NOT NULL,
  currency      TEXT    NOT NULL,
  status        TEXT    NOT NULL,
  receipt_key   TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (rail, event_id)
);

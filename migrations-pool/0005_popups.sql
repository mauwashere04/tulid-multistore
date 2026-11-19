-- Storepier pooled database (binding DB_POOL), migration 5: the per-store popup builder (Admin -> Popups).
--
-- Three TENANT tables (tenant_id first in every key, listed in TENANT_TABLES in src/features/tenant/tables.ts):
--   popups               one row per popup a store owner built, at most 10 per store (enforced in the INSERT, see
--                        src/features/popups/db.ts), ordered by `position` (the owner drags to reorder: lowest first).
--   popup_signups        email addresses collected by newsletter popups. One row per store + email, so the same address
--                        arriving through two popups is stored once, against the popup that got it first.
--   popup_signup_limits  fixed-window counters for the per-IP signup rate limit. Keyed by a salted hash of the address,
--                        never the address itself.
-- popups is created BEFORE popup_signups: scripts/reset.sh deletes in reverse creation order, children first.

CREATE TABLE IF NOT EXISTS popups (
  tenant_id       TEXT    NOT NULL,
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id       TEXT    NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 1,
  position        INTEGER NOT NULL DEFAULT 0,
  type            TEXT    NOT NULL CHECK (type IN ('newsletter', 'promo', 'announcement')),
  heading         TEXT    NOT NULL,
  body            TEXT    NOT NULL DEFAULT '',
  -- A media library key (media.image_key). Recorded as USAGE: the media delete guard refuses while a popup holds it.
  image_key       TEXT,
  -- Promo: the button. Newsletter: button_label is the submit button's text (button_href is unused).
  button_label    TEXT    NOT NULL DEFAULT '',
  button_href     TEXT    NOT NULL DEFAULT '',
  success_message TEXT    NOT NULL DEFAULT '',
  -- trigger_value: seconds (0-60) for 'time', percent (10-90) for 'scroll', and for 'exit' the seconds a phone or
  -- tablet waits instead, because exit intent needs a mouse.
  trigger_type    TEXT    NOT NULL DEFAULT 'time' CHECK (trigger_type IN ('time', 'scroll', 'exit')),
  trigger_value   INTEGER NOT NULL DEFAULT 5,
  -- frequency_days is read only when frequency_type = 'days'.
  frequency_type  TEXT    NOT NULL DEFAULT 'session' CHECK (frequency_type IN ('every_visit', 'session', 'days', 'once')),
  frequency_days  INTEGER NOT NULL DEFAULT 7,
  -- pages_paths: one store-relative path per line, read only when pages_mode = 'paths'.
  pages_mode      TEXT    NOT NULL DEFAULT 'all' CHECK (pages_mode IN ('all', 'home', 'paths')),
  pages_paths     TEXT    NOT NULL DEFAULT '',
  -- UTC ISO strings, NULL = open on that side (entered and shown in the store's time zone, like the announcement bar).
  starts_at       TEXT,
  ends_at         TEXT,
  layout          TEXT    NOT NULL DEFAULT 'modal' CHECK (layout IN ('modal', 'slide_in')),
  bg_color        TEXT    NOT NULL DEFAULT '#ffffff',
  text_color      TEXT    NOT NULL DEFAULT '#111827',
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_popups_public_id ON popups (tenant_id, public_id);
CREATE INDEX IF NOT EXISTS idx_popups_order ON popups (tenant_id, enabled, position, id);

CREATE TABLE IF NOT EXISTS popup_signups (
  tenant_id  TEXT    NOT NULL,
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  popup_id   INTEGER NOT NULL REFERENCES popups(id),
  -- Trimmed and lower-cased before it is stored, so the unique index below dedupes case variants.
  email      TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_popup_signups_email ON popup_signups (tenant_id, email);
CREATE INDEX IF NOT EXISTS idx_popup_signups_popup ON popup_signups (tenant_id, popup_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS popup_signup_limits (
  tenant_id TEXT    NOT NULL,
  ip_hash   TEXT    NOT NULL,
  -- floor(unix seconds / window length). A row is dead once its bucket is in the past and is swept by the next attempt.
  bucket    INTEGER NOT NULL,
  hits      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, ip_hash, bucket)
);

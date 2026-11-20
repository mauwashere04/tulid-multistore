-- Storepier pooled database (binding DB_POOL), migration 8: editable wording for the emails a store sends its customers
-- (Admin -> Emails).
--
-- One TENANT table (tenant_id first in its key, listed in TENANT_TABLES in src/features/tenant/tables.ts): one row per store
-- and email, holding the owner's replacement text for the five parts of the message. An empty column means "use the built-in
-- text", and a row whose columns are all empty is deleted, so a store that never edits an email has no row at all.
--   email_kind    which email (src/features/email/wording.ts EMAIL_KINDS): order_confirmation, order_shipped, refund_full,
--                 refund_partial, order_link_reissued, customer_sign_in.
--   subject, heading, intro, button_label, footer_note
--                 plain text, with {{merge_tags}} the email already has (order number, store name, ...). Cleaned of any markup on
--                 the way in and again when a message is built, and escaped wherever it is placed in HTML. Length limits live in
--                 wording.ts, not in SQL, so they can change without a migration.
-- The From name and address are not stored here: they stay the store's email settings.

CREATE TABLE IF NOT EXISTS email_wording (
  tenant_id    TEXT NOT NULL,
  email_kind   TEXT NOT NULL,
  subject      TEXT NOT NULL DEFAULT '',
  heading      TEXT NOT NULL DEFAULT '',
  intro        TEXT NOT NULL DEFAULT '',
  button_label TEXT NOT NULL DEFAULT '',
  footer_note  TEXT NOT NULL DEFAULT '',
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, email_kind)
);

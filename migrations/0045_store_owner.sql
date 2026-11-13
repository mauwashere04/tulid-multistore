-- 0045: who owns this store.
--
-- One email. Written when the store is provisioned. Members on /platform only
-- see stores whose owner email matches their session. 0043 is duplicated
-- (manual receipts and payment events); this file is the next free number
-- after 0044 and does not renumber those.
CREATE TABLE IF NOT EXISTS store_owner (
  email TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

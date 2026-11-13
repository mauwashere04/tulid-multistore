-- 0040: admin users, single-use sign-in links, audit trail (tulid M1).
--
-- Replaces the single shared admin password. PBKDF2 at 100k iterations measured 190 to 930 ms in workerd against
-- a 10 ms CPU limit, so no password is ever verified on a request. Sign-in is by emailed single-use link (HMAC
-- token, see src/features/auth/links.ts); there is no secret in this database to brute-force.
--
-- Additive only: nothing here alters or drops an existing table.

CREATE TABLE IF NOT EXISTS admin_users (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  email              TEXT NOT NULL UNIQUE COLLATE NOCASE,
  -- platform: everything (the platform operator); owner: catalog, orders, settings, keys; staff: orders and stock.
  role               TEXT NOT NULL CHECK (role IN ('platform', 'owner', 'staff')),
  status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  -- How this user proves identity. 'magic-link' today; a passkey column would add a new kind, not a new table.
  credential_kind    TEXT NOT NULL DEFAULT 'magic-link',
  -- Bumped to invalidate every session this user holds (sign-out everywhere, role change, disable).
  credential_version INTEGER NOT NULL DEFAULT 1,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at      TEXT
);

-- One row per issued link. The signed token proves who issued it; this row makes it single-use (used_at),
-- revocable (revoked_at) and listable (pending invites on the platform dashboard).
CREATE TABLE IF NOT EXISTS auth_tokens (
  nonce      TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('login', 'invite')),
  email      TEXT NOT NULL COLLATE NOCASE,
  role       TEXT CHECK (role IN ('platform', 'owner', 'staff')),
  issued_by  TEXT,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_email ON auth_tokens (email, kind, created_at);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_expiry ON auth_tokens (expires_at);

CREATE TABLE IF NOT EXISTS admin_audit (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL DEFAULT (datetime('now')),
  actor_id    INTEGER,
  actor_email TEXT,
  actor_role  TEXT,
  action      TEXT NOT NULL,
  target      TEXT,
  detail      TEXT,
  ip          TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_at ON admin_audit (at);

-- A store that still holds the retired password hash is flagged "needs a reset". The hash itself is never read
-- again; the first owner created from an invite removes both rows (src/features/auth/users.ts).
INSERT OR IGNORE INTO settings (key, value)
  SELECT 'admin_legacy_reset', '1' WHERE EXISTS (SELECT 1 FROM settings WHERE key = 'admin_password_hash');

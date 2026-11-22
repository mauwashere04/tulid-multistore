-- One account per email (operators and store admins). Customers have no password row.
-- Sessions are server-side: the cookie holds only the opaque id.
-- Codes are 6-digit sign-in and password-reset codes, hashed, single use.

CREATE TABLE auth_accounts (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  password_record TEXT,
  must_set_password INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('operator', 'admin', 'customer')),
  email TEXT NOT NULL COLLATE NOCASE,
  purpose TEXT NOT NULL DEFAULT 'session' CHECK (purpose IN ('session', 'set-password', 'reset')),
  active_tenant_id TEXT,
  via_platform INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  absolute_expires_at INTEGER NOT NULL
);
CREATE INDEX idx_auth_sessions_email ON auth_sessions (kind, email);

CREATE TABLE auth_codes (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  audience TEXT NOT NULL CHECK (audience IN ('operator', 'admin', 'customer')),
  tenant_id TEXT,
  purpose TEXT NOT NULL CHECK (purpose IN ('login', 'reset')),
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_auth_codes_email ON auth_codes (email, audience, purpose, created_at);

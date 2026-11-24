-- Storepier pooled database (binding DB_POOL), migration 14: plan model and platform audit.
--
-- tenant_plans, plan_changes, invoices and platform_audit are PLATFORM tables (no tenant_id scoping).
-- Platform code reaches them only through platformDb(), and they are listed in PLATFORM_TABLES
-- (src/features/tenant/tables.ts). tenants.plan stays the fast read. tenant_plans is the billing record.
-- A store created after this migration has no row until its first setPlan, and a missing row means
-- "active on tenants.plan". Nothing writes invoices yet (R8).

CREATE TABLE tenant_plans (
  tenant_id            TEXT PRIMARY KEY,
  plan                 TEXT NOT NULL CHECK (plan IN ('free', 'starter', 'growth')),
  status               TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('trial', 'active', 'past_due', 'cancelled', 'comped')),
  trial_ends_at        TEXT,
  current_period_start TEXT,
  current_period_end   TEXT,
  price_cents          INTEGER NOT NULL DEFAULT 0,
  currency             TEXT NOT NULL DEFAULT 'php',
  billing_ref          TEXT,
  updated_at           TEXT NOT NULL,
  updated_by           TEXT NOT NULL
);

INSERT INTO tenant_plans (tenant_id, plan, status, updated_at, updated_by)
SELECT id,
       CASE WHEN plan IN ('free', 'starter', 'growth') THEN plan ELSE 'free' END,
       'active',
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       'migration-0014'
FROM tenants;

CREATE TABLE plan_changes (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  from_plan TEXT NOT NULL,
  to_plan   TEXT NOT NULL,
  reason    TEXT,
  actor     TEXT NOT NULL,
  at        TEXT NOT NULL
);
CREATE INDEX idx_plan_changes_tenant ON plan_changes(tenant_id, at);

-- period is 'YYYY-MM'. Nothing writes this table this round (R8).
CREATE TABLE invoices (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id    TEXT NOT NULL,
  period       TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency     TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'paid', 'failed', 'void')),
  paid_at      TEXT,
  method       TEXT CHECK (method IS NULL OR method IN ('manual', 'paymongo_test')),
  ref          TEXT,
  created_at   TEXT NOT NULL,
  UNIQUE (tenant_id, period)
);
CREATE INDEX idx_invoices_status ON invoices(status);

CREATE TABLE platform_audit (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  operator    TEXT NOT NULL,
  action      TEXT NOT NULL,
  target      TEXT,
  detail_json TEXT
);
CREATE INDEX idx_platform_audit_at ON platform_audit(at);

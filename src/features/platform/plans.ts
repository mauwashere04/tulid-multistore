import { isPlanId, type PlanId } from '../../config/plans';
import { invalidateRegistryCache } from '../tenant/registry';
import type { PlatformDb } from '../tenant/tenantDb';

export interface PlatformAuditEntry {
  at: string;
  operator: string;
  action: string;
  target: string | null;
  detail?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The billing row the email footer uses. A missing row means the store is treated as Free. */
export async function readEmailPlan(db: PlatformDb, tenantId: string): Promise<{ plan: string; status: string } | null> {
  const row: unknown = await db.prepare('SELECT plan, status FROM tenant_plans WHERE tenant_id = ?1').bind(tenantId).first();
  if (!isRecord(row) || typeof row.plan !== 'string' || typeof row.status !== 'string') return null;
  return { plan: row.plan, status: row.status };
}

function parseDetail(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

/** One platform_audit row. A detail longer than 4000 characters is stored as {"truncated":true}. Never throws. */
export async function writePlatformAudit(
  db: PlatformDb,
  operator: string,
  action: string,
  target: string | null,
  detail?: unknown,
): Promise<void> {
  try {
    let detailJson: string | null = null;
    if (detail !== undefined) {
      const encoded = JSON.stringify(detail);
      detailJson = encoded.length > 4000 ? '{"truncated":true}' : encoded;
    }
    await db
      .prepare('INSERT INTO platform_audit (at, operator, action, target, detail_json) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(new Date().toISOString(), operator, action, target, detailJson)
      .run();
  } catch (err) {
    console.error(JSON.stringify({ event: 'platform_audit_failed', action }), err instanceof Error ? err.message : err);
  }
}

/** Newest rows first. `limit` is clamped to 1..200. A null or unparsable detail is left off the entry. */
export async function readPlatformAudit(db: PlatformDb, limit: number): Promise<PlatformAuditEntry[]> {
  const clamped = Math.min(200, Math.max(1, Math.trunc(limit)));
  const result: unknown = await db
    .prepare('SELECT at, operator, action, target, detail_json FROM platform_audit ORDER BY id DESC LIMIT ?1')
    .bind(clamped)
    .all();
  const rows = isRecord(result) && Array.isArray(result.results) ? result.results : [];
  const entries: PlatformAuditEntry[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.at !== 'string' || typeof row.operator !== 'string' || typeof row.action !== 'string') continue;
    const entry: PlatformAuditEntry = {
      at: row.at,
      operator: row.operator,
      action: row.action,
      target: typeof row.target === 'string' ? row.target : null,
    };
    if (typeof row.detail_json === 'string') {
      const parsed = parseDetail(row.detail_json);
      if (parsed.ok && parsed.value !== null) entry.detail = parsed.value;
    }
    entries.push(entry);
  }
  return entries;
}

/**
 * Point a store at a catalogue plan. tenants.plan is the fast read; tenant_plans is the billing row.
 * The same plan writes nothing. A missing tenant_plans row is created here.
 */
export async function setPlanIn(
  db: PlatformDb,
  slug: string,
  plan: string,
  operator: string,
  reason?: string,
): Promise<{ ok: true; changed: boolean; from: PlanId; to: PlanId } | { error: string }> {
  if (!isPlanId(plan)) return { error: 'Choose Free, Starter or Growth.' };
  const row: unknown = await db.prepare('SELECT id, plan FROM tenants WHERE id = ?1').bind(slug).first();
  if (!isRecord(row) || typeof row.id !== 'string') return { error: 'Unknown store.' };
  const from: PlanId = isPlanId(row.plan) ? row.plan : 'free';
  if (row.plan === plan) return { ok: true, changed: false, from, to: plan };
  const at = new Date().toISOString();
  const cut = reason === undefined ? null : reason.slice(0, 200);
  await db.batch([
    db.prepare('UPDATE tenants SET plan = ?2 WHERE id = ?1').bind(slug, plan),
    db
      .prepare(
        `INSERT INTO tenant_plans (tenant_id, plan, status, updated_at, updated_by)
         VALUES (?1, ?2, 'active', ?3, ?4)
         ON CONFLICT(tenant_id) DO UPDATE SET
           plan = excluded.plan,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by`,
      )
      .bind(slug, plan, at, operator),
    db
      .prepare('INSERT INTO plan_changes (tenant_id, from_plan, to_plan, reason, actor, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
      .bind(slug, from, plan, cut, operator, at),
    db
      .prepare(`INSERT INTO platform_audit (at, operator, action, target, detail_json) VALUES (?1, ?2, 'plan_changed', ?3, ?4)`)
      .bind(at, operator, slug, JSON.stringify({ from, to: plan, reason: cut })),
  ]);
  invalidateRegistryCache();
  return { ok: true, changed: true, from, to: plan };
}

/** Stop an active store from resolving. The status guard is in the UPDATE as well as the read. */
export async function suspendStoreIn(
  db: PlatformDb,
  slug: string,
  operator: string,
  reason?: string,
): Promise<{ ok: true } | { error: string }> {
  const row: unknown = await db.prepare('SELECT status FROM tenants WHERE id = ?1').bind(slug).first();
  if (!isRecord(row) || typeof row.status !== 'string') return { error: 'Unknown store.' };
  if (row.status !== 'active') return { error: 'Only an active store can be suspended.' };
  const at = new Date().toISOString();
  await db.batch([
    db.prepare('UPDATE tenants SET status = ?2, cache_version = cache_version + 1 WHERE id = ?1 AND status = ?3').bind(slug, 'suspended', 'active'),
    db
      .prepare(`INSERT INTO platform_audit (at, operator, action, target, detail_json) VALUES (?1, ?2, 'store_suspended', ?3, ?4)`)
      .bind(at, operator, slug, JSON.stringify({ reason: reason ?? null })),
  ]);
  invalidateRegistryCache();
  return { ok: true };
}

/** Put a suspended store back in service. */
export async function resumeStoreIn(db: PlatformDb, slug: string, operator: string): Promise<{ ok: true } | { error: string }> {
  const row: unknown = await db.prepare('SELECT status FROM tenants WHERE id = ?1').bind(slug).first();
  if (!isRecord(row) || typeof row.status !== 'string') return { error: 'Unknown store.' };
  if (row.status !== 'suspended') return { error: 'Only a suspended store can be resumed.' };
  const at = new Date().toISOString();
  await db.batch([
    db.prepare('UPDATE tenants SET status = ?2, cache_version = cache_version + 1 WHERE id = ?1 AND status = ?3').bind(slug, 'active', 'suspended'),
    db.prepare(`INSERT INTO platform_audit (at, operator, action, target, detail_json) VALUES (?1, ?2, 'store_resumed', ?3, NULL)`).bind(at, operator, slug),
  ]);
  invalidateRegistryCache();
  return { ok: true };
}

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import type { PlanId } from '../../config/plans';
import { admitFloors, computeBudgets, type StoreUsage } from '../usage/budget';
import { runUsageRollup, type RollupDeps } from '../usage/rollup';
import { parseSnapshotBody } from '../usage/rollupStore';
import { activeTenants, invalidateRegistryCache, listTenants, type BudgetState, type TenantEntry, type TenantStatus } from '../tenant/registry';
import { PlatformDb } from '../tenant/tenantDb';
import { readPlatformAudit, resumeStoreIn, setPlanIn, suspendStoreIn, writePlatformAudit } from './plans';

const CREATED = '2026-11-22 12:00:00';
const CREDS = { accountId: 'acct_1', apiToken: 'sekret' };

let d1: D1Database;
let dispose: () => Promise<void>;
let platform: PlatformDb;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStatus(value: string): value is TenantStatus {
  return value === 'active' || value === 'suspended' || value === 'provisioning';
}

function isBudget(value: string): value is BudgetState {
  return value === 'ok' || value === 'warn' || value === 'over';
}

async function loadTenants(): Promise<TenantEntry[]> {
  const result: unknown = await platform.prepare('SELECT id, name, plan, status, budget_state, created_at FROM tenants').all();
  const rows = isRecord(result) && Array.isArray(result.results) ? result.results : [];
  const tenants: TenantEntry[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.id !== 'string' || typeof row.name !== 'string' || typeof row.plan !== 'string') continue;
    if (typeof row.status !== 'string' || !isStatus(row.status)) continue;
    if (typeof row.budget_state !== 'string' || !isBudget(row.budget_state) || typeof row.created_at !== 'string') continue;
    tenants.push({
      id: row.id,
      slug: row.id,
      urlSlug: row.id,
      name: row.name,
      siteType: 'store',
      plan: row.plan,
      status: row.status,
      cacheVersion: 1,
      budgetState: row.budget_state,
      shard: 'DB_POOL',
      hostnames: [],
      primaryHostname: '',
      canonicalOrigin: 'https://example.test',
      currency: 'usd',
      themeId: 'essentials',
      createdAt: row.created_at,
    });
  }
  return tenants;
}

async function insertTenant(id: string, plan: string, createdAt: string): Promise<void> {
  await platform
    .prepare(`INSERT INTO tenants (id, name, plan, canonical_origin, created_at) VALUES (?1, ?2, ?3, 'https://example.test', ?4)`)
    .bind(id, id, plan, createdAt)
    .run();
}

async function countOf(table: string): Promise<number> {
  const row: unknown = await platform.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first();
  if (!isRecord(row)) return -1;
  const n = typeof row.n === 'number' ? row.n : typeof row.n === 'string' ? Number(row.n) : NaN;
  return Number.isFinite(n) ? n : -1;
}

async function listed(sql: string): Promise<unknown[]> {
  const result: unknown = await platform.prepare(sql).all();
  return isRecord(result) && Array.isArray(result.results) ? result.results : [];
}

function parsedDetail(row: unknown): unknown {
  if (!isRecord(row) || typeof row.detail_json !== 'string') return undefined;
  const value: unknown = JSON.parse(row.detail_json);
  return value;
}

function deps(fetchImpl: typeof fetch, now: Date): RollupDeps {
  return { enabled: () => true, creds: () => CREDS, fetch: fetchImpl, db: platform, tenants: () => loadTenants(), now: () => now };
}

const point = (tenantId: string, plan: PlanId, active = true) => ({ tenantId, plan, active });
const frees = (n: number) => Array.from({ length: n }, (_, i) => point(`f${i}`, 'free'));
const growth = (n: number) => Array.from({ length: n }, (_, i) => point(`g${i}`, 'growth'));

function sumFloors(floors: Map<string, number>): number {
  let sum = 0;
  for (const value of floors.values()) sum += value;
  return sum;
}

function usage(tenantId: string, plan: PlanId, active: boolean): StoreUsage {
  return { tenantId, plan, active, usedToday: 0, lastHour: 0, sameHourYesterday: 0 };
}

describe('plan model', () => {
  beforeAll(async () => {
    ({ d1, dispose } = await openPoolDb());
    platform = new PlatformDb(d1);
  });

  afterAll(async () => {
    await dispose?.();
  });

  beforeEach(async () => {
    await platform.batch([
      platform.prepare('DELETE FROM tenants'),
      platform.prepare('DELETE FROM tenant_plans'),
      platform.prepare('DELETE FROM plan_changes'),
      platform.prepare('DELETE FROM platform_audit'),
      platform.prepare('DELETE FROM usage_snapshot'),
      platform.prepare('DELETE FROM usage_daily'),
      platform.prepare('DELETE FROM usage_routes_daily'),
    ]);
    invalidateRegistryCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('records a plan change on the tenant, the billing row, the history and the audit', async () => {
    await insertTenant('shop', 'free', CREATED);
    expect(await setPlanIn(platform, 'shop', 'starter', 'ops@x', 'upgrade')).toEqual({
      ok: true,
      changed: true,
      from: 'free',
      to: 'starter',
    });
    expect(await listed(`SELECT plan FROM tenants WHERE id = 'shop'`)).toEqual([{ plan: 'starter' }]);
    const plans = await listed('SELECT * FROM tenant_plans');
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ tenant_id: 'shop', plan: 'starter', status: 'active', updated_by: 'ops@x', currency: 'php', price_cents: 0 });
    const changes = await listed('SELECT * FROM plan_changes');
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ tenant_id: 'shop', from_plan: 'free', to_plan: 'starter', reason: 'upgrade', actor: 'ops@x' });
    const audit = await listed('SELECT action, target, detail_json FROM platform_audit');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'plan_changed', target: 'shop' });
    expect(parsedDetail(audit[0])).toEqual({ from: 'free', to: 'starter', reason: 'upgrade' });
  });

  it('writes nothing when the store is already on that plan', async () => {
    await insertTenant('shop', 'free', CREATED);
    await setPlanIn(platform, 'shop', 'starter', 'ops@x', 'upgrade');
    expect(await setPlanIn(platform, 'shop', 'starter', 'ops@x')).toEqual({ ok: true, changed: false, from: 'starter', to: 'starter' });
    expect(await countOf('plan_changes')).toBe(1);
    expect(await countOf('platform_audit')).toBe(1);
  });

  it('rejects an unknown plan and an unknown store', async () => {
    await insertTenant('shop', 'free', CREATED);
    expect(await setPlanIn(platform, 'shop', 'platinum', 'ops@x')).toEqual({ error: 'Choose Free, Starter or Growth.' });
    expect(await setPlanIn(platform, 'nope', 'growth', 'ops@x')).toEqual({ error: 'Unknown store.' });
    expect(await countOf('plan_changes')).toBe(0);
    expect(await countOf('tenant_plans')).toBe(0);
    expect(await countOf('platform_audit')).toBe(0);
  });

  it('drops the registry cache so the next list sees the new plan', async () => {
    await insertTenant('shop', 'free', CREATED);
    expect((await listTenants(platform)).find((tenant) => tenant.id === 'shop')?.plan).toBe('free');
    await setPlanIn(platform, 'shop', 'growth', 'ops@x');
    expect((await listTenants(platform)).find((tenant) => tenant.id === 'shop')?.plan).toBe('growth');
  });

  it('suspends an active store and resumes a suspended one', async () => {
    await insertTenant('shop', 'free', CREATED);
    expect(await suspendStoreIn(platform, 'shop', 'ops@x', 'abuse')).toEqual({ ok: true });
    expect(await listed(`SELECT status, cache_version FROM tenants WHERE id = 'shop'`)).toEqual([{ status: 'suspended', cache_version: 2 }]);
    expect((await activeTenants(platform)).some((tenant) => tenant.id === 'shop')).toBe(false);
    const suspended = await readPlatformAudit(platform, 1);
    expect(suspended[0]).toMatchObject({ action: 'store_suspended', detail: { reason: 'abuse' } });

    expect(await suspendStoreIn(platform, 'shop', 'ops@x', 'abuse')).toEqual({ error: 'Only an active store can be suspended.' });
    expect(await countOf('platform_audit')).toBe(1);

    expect(await resumeStoreIn(platform, 'shop', 'ops@x')).toEqual({ ok: true });
    expect(await listed(`SELECT status, cache_version FROM tenants WHERE id = 'shop'`)).toEqual([{ status: 'active', cache_version: 3 }]);
    expect(await countOf('platform_audit')).toBe(2);
    const resumed = await readPlatformAudit(platform, 1);
    expect(resumed[0]?.action).toBe('store_resumed');

    expect(await resumeStoreIn(platform, 'shop', 'ops@x')).toEqual({ error: 'Only a suspended store can be resumed.' });
  });

  it('keeps the platform audit in D1, newest first, and skips a bad detail', async () => {
    await writePlatformAudit(platform, 'ops@x', 'a1', 't1', { n: 1 });
    await writePlatformAudit(platform, 'ops@x', 'a2', 't1', { n: 2 });
    await writePlatformAudit(platform, 'ops@x', 'a3', 't1', { n: 3 });
    const newest = await readPlatformAudit(platform, 2);
    expect(newest).toHaveLength(2);
    expect(newest[0]).toMatchObject({ operator: 'ops@x', action: 'a3', target: 't1', detail: { n: 3 } });
    expect(newest[1]?.action).toBe('a2');
    expect(newest[0]?.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    await writePlatformAudit(platform, 'ops@x', 'big', null, 'x'.repeat(5000));
    const truncated = await readPlatformAudit(platform, 1);
    expect(truncated[0]?.detail).toEqual({ truncated: true });
    expect(truncated[0]?.target).toBeNull();

    await platform
      .prepare(`INSERT INTO platform_audit (at, operator, action, target, detail_json) VALUES (?1, 'ops@x', 'bad', NULL, 'not json')`)
      .bind(new Date().toISOString())
      .run();
    const broken = await readPlatformAudit(platform, 1);
    expect(broken[0]).not.toHaveProperty('detail');

    expect(await readPlatformAudit(platform, 0)).toHaveLength(1);
  });

  it('logs an overcommitted pool once per UTC day and stores the scaled floors', async () => {
    await insertTenant('g1', 'growth', CREATED);
    await insertTenant('g2', 'growth', CREATED);
    await insertTenant('g3', 'growth', CREATED);
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runUsageRollup(deps(fetchImpl, new Date('2026-11-24T15:30:00.000Z')));
    await runUsageRollup(deps(fetchImpl, new Date('2026-11-24T15:40:00.000Z')));
    const row: unknown = await platform.prepare('SELECT body_json FROM usage_snapshot WHERE id = 1').first();
    const text = isRecord(row) && typeof row.body_json === 'string' ? row.body_json : '';
    const json: unknown = JSON.parse(text);
    const body = parseSnapshotBody(json);
    expect(body?.overcommitted).toBe(true);
    expect(body?.stores.g1).toMatchObject({ floor: 18133, effective: 18133 });
    expect(spy).toHaveBeenCalledTimes(1);
    const logged = spy.mock.calls[0]?.map((part) => String(part)).join(' ');
    expect(logged).toContain('usage_pool_overcommitted');
    expect(logged).toContain('"committed":75000');
    expect(logged).toContain('"capacity":54400');
  });
});

describe('honest floors', () => {
  it('keeps the Free floor at 500 while 108 stores still fit', () => {
    const run = admitFloors(frees(108));
    expect(run.floors.get('f0')).toBe(500);
    expect(run.committed).toBe(54_000);
    expect(run.capacity).toBe(54_400);
    expect(run.overcommitted).toBe(false);
  });

  it('shrinks 150 Free stores without scaling the paid floors', () => {
    const run = admitFloors(frees(150));
    expect(run.floors.get('f0')).toBe(362);
    expect(run.committed).toBe(54_300);
    expect(run.overcommitted).toBe(false);
    expect(run.perPlan).toEqual({ free: 362, starter: 5000, growth: 25000 });
  });

  it('keeps a Growth floor while Free floors shrink, and holds nothing for an inactive store', () => {
    const run = admitFloors([...frees(100), ...growth(1), point('off', 'free', false)]);
    expect(run.floors.get('g0')).toBe(25_000);
    expect(run.floors.get('f0')).toBe(294);
    expect(run.committed).toBe(54_400);
    expect(run.overcommitted).toBe(false);
    expect(run.floors.size).toBe(101);
    expect(run.floors.has('off')).toBe(false);
  });

  it('scales 300 Free stores so the sum stays inside capacity', () => {
    const run = admitFloors(frees(300));
    expect(run.floors.get('f0')).toBe(181);
    expect(run.committed).toBe(60_000);
    expect(run.overcommitted).toBe(true);
    expect(sumFloors(run.floors)).toBe(54_300);
  });

  it('scales 400 Free stores onto the capacity', () => {
    const run = admitFloors(frees(400));
    expect(run.floors.get('f0')).toBe(136);
    expect(run.committed).toBe(80_000);
    expect(run.overcommitted).toBe(true);
    expect(sumFloors(run.floors)).toBe(54_400);
  });

  it('scales three Growth stores, and the unused plans, by the same ratio', () => {
    const run = admitFloors(growth(3));
    expect(run.floors.get('g0')).toBe(18_133);
    expect(run.floors.get('g1')).toBe(18_133);
    expect(run.floors.get('g2')).toBe(18_133);
    expect(run.committed).toBe(75_000);
    expect(run.overcommitted).toBe(true);
    expect(sumFloors(run.floors)).toBe(54_399);
    expect(run.perPlan).toEqual({ free: 362, starter: 3626, growth: 18133 });
  });

  it('scales Growth and the already-shrunk Free floor together', () => {
    const run = admitFloors([...growth(2), ...frees(100)]);
    expect(run.floors.get('g0')).toBe(19_428);
    expect(run.floors.get('f0')).toBe(155);
    expect(run.committed).toBe(70_000);
    expect(run.overcommitted).toBe(true);
    expect(sumFloors(run.floors)).toBe(54_356);
    expect(run.perPlan).toEqual({ free: 155, starter: 3885, growth: 19428 });
  });

  it('gives an inactive Free store the scaled Free floor', () => {
    const stores = [...Array.from({ length: 300 }, (_, i) => usage(`f${i}`, 'free', true)), usage('off', 'free', false)];
    const run = computeBudgets({
      now: new Date('2026-11-24T06:00:00.000Z'),
      stores,
      previous: new Map(),
      accountUsedToday: 0,
    });
    expect(run.overcommitted).toBe(true);
    expect(run.committed).toBe(60_000);
    expect(run.capacity).toBe(54_400);
    expect(run.perStore.get('off')).toMatchObject({ floor: 181, effective: 181 });
    expect(run.perStore.get('f0')).toMatchObject({ floor: 181, effective: 181 });
  });
});

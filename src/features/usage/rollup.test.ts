import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { flagsFor } from '../../config/flags';
import { PlatformDb } from '../tenant/tenantDb';
import type { BudgetState, TenantEntry, TenantStatus } from '../tenant/registry';
import { runUsageRollup, type RollupDeps } from './rollup';
import { parseSnapshotBody } from './rollupStore';

let d1: D1Database;
let dispose: () => Promise<void>;
let platform: PlatformDb;

const CREDS = { accountId: 'acct_1', apiToken: 'sekret' };

beforeAll(async () => {
  ({ d1, dispose } = await openPoolDb());
  platform = new PlatformDb(d1);
});

afterAll(async () => {
  await dispose?.();
});

beforeEach(async () => {
  await platform.prepare('DELETE FROM usage_daily').run();
  await platform.prepare('DELETE FROM usage_routes_daily').run();
  await platform.prepare('DELETE FROM usage_snapshot').run();
  await platform.prepare('DELETE FROM tenants').run();
});

afterEach(() => {
  vi.restoreAllMocks();
});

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

function point(tenant: string, hour: string, requests: string, bot = '0', errors = '0') {
  return { tenant, hour, requests, bot_requests: bot, errors_5xx: errors };
}

function ae(data: ReturnType<typeof point>[]): Response {
  return new Response(JSON.stringify({ data }), { status: 200 });
}

function deps(fetchImpl: typeof fetch, now: Date, enabled = true, creds: { accountId?: string; apiToken?: string } = CREDS): RollupDeps {
  return {
    enabled: () => enabled,
    creds: () => creds,
    fetch: fetchImpl,
    db: platform,
    tenants: () => loadTenants(),
    now: () => now,
  };
}

async function countOf(table: string): Promise<number> {
  const row: unknown = await platform.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first();
  if (!isRecord(row)) return -1;
  const n = typeof row.n === 'number' ? row.n : typeof row.n === 'string' ? Number(row.n) : NaN;
  return Number.isFinite(n) ? n : -1;
}

async function budgetOf(id: string): Promise<string | null> {
  const row: unknown = await platform.prepare('SELECT budget_state FROM tenants WHERE id = ?1').bind(id).first();
  return isRecord(row) && typeof row.budget_state === 'string' ? row.budget_state : null;
}

describe('usage rollup', () => {
  it('does nothing when metering is off', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const outcome = await runUsageRollup(deps(fetchImpl, new Date('2026-11-24T15:30:00.000Z'), false));
    expect(outcome.status).toBe('disabled');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await countOf('usage_snapshot')).toBe(0);
  });

  it('skips without credentials, logs once, and writes nothing', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn<typeof fetch>();
    const now = new Date('2026-11-24T15:30:00.000Z');
    const first = await runUsageRollup(deps(fetchImpl, now, true, {}));
    const second = await runUsageRollup(deps(fetchImpl, now, true, {}));
    expect(first).toEqual({ status: 'skipped', reason: 'no_credentials' });
    expect(second).toEqual({ status: 'skipped', reason: 'no_credentials' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await countOf('usage_snapshot')).toBe(0);
    expect(await countOf('usage_daily')).toBe(0);
    const logs = errors.mock.calls.filter((call) => String(call[0]).includes('usage_rollup_skipped'));
    expect(logs).toHaveLength(1);
  });

  it('keeps the previous snapshot when Analytics Engine fails', async () => {
    await platform.prepare('INSERT INTO usage_snapshot (id, computed_at, body_json) VALUES (1, ?1, ?2)').bind('2026-11-24T00:00:00.000Z', '{"keep":true}').run();
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('no', { status: 500 }));
    const outcome = await runUsageRollup(deps(fetchImpl, new Date('2026-11-24T15:30:00.000Z')));
    expect(outcome.status).toBe('failed');
    const row: unknown = await platform.prepare('SELECT body_json FROM usage_snapshot WHERE id = 1').first();
    expect(isRecord(row) && row.body_json).toBe('{"keep":true}');
  });

  it('writes a snapshot for three stores and counts platform traffic without storing it', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const now = new Date('2026-11-24T15:30:00.000Z');
    await insertTenant('free-shop', 'free', '2026-11-22 15:30:00');
    await insertTenant('starter-shop', 'starter', '2026-11-22 15:30:00');
    await insertTenant('legacy-shop', 'legacy', '2026-11-22 15:30:00');
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      ae([
        point('free-shop', '2026-11-24 15:00:00', '100', '10', '1'),
        point('starter-shop', '2026-11-24 15:00:00', '100'),
        point('legacy-shop', '2026-11-24 15:00:00', '100'),
        point('_platform', '2026-11-24 15:00:00', '95000'),
      ]),
    );
    const outcome = await runUsageRollup(deps(fetchImpl, now));
    expect(outcome).toMatchObject({ status: 'ok', stores: 3, stateChanges: 0, dailyRows: 3 });
    expect(await countOf('usage_snapshot')).toBe(1);
    expect(await countOf('usage_routes_daily')).toBe(0);
    const row: unknown = await platform.prepare('SELECT body_json FROM usage_snapshot WHERE id = 1').first();
    const body = isRecord(row) && typeof row.body_json === 'string' ? parseSnapshotBody(JSON.parse(row.body_json)) : null;
    expect(body).not.toBeNull();
    if (!body) return;
    expect(body.pool).toBe('black');
    expect(body.stores).not.toHaveProperty('_platform');
    for (const id of ['free-shop', 'starter-shop', 'legacy-shop']) {
      const store = body.stores[id];
      expect(store).toBeDefined();
      if (store) expect(store.effective).toBeGreaterThanOrEqual(store.floor);
    }
    const unknown = errors.mock.calls.filter((call) => String(call[0]).includes('usage_unknown_plan'));
    expect(unknown).toHaveLength(1);
    expect(String(unknown[0]?.[0])).toContain('legacy-shop');
  });

  it('sets budget_state to over once, and a second run with the same data is not a new change', async () => {
    const now = new Date('2026-11-24T15:30:00.000Z');
    await insertTenant('free-shop', 'free', '2026-11-22 15:30:00');
    const fetchImpl = vi.fn<typeof fetch>(async () => ae([point('free-shop', '2026-11-24 15:00:00', '80000')]));
    const first = await runUsageRollup(deps(fetchImpl, now));
    expect(first.stateChanges).toBe(1);
    expect(await budgetOf('free-shop')).toBe('over');
    const second = await runUsageRollup(deps(fetchImpl, now));
    expect(second.stateChanges).toBe(0);
    expect(await budgetOf('free-shop')).toBe('over');
  });

  it('writes usage_daily once per UTC hour, and again in the next hour', async () => {
    await insertTenant('free-shop', 'free', '2026-11-22 15:30:00');
    const payload = () => ae([point('free-shop', '2026-11-24 15:00:00', '10')]);
    const first = await runUsageRollup(deps(vi.fn<typeof fetch>(async () => payload()), new Date('2026-11-24T15:30:00.000Z')));
    const second = await runUsageRollup(deps(vi.fn<typeof fetch>(async () => payload()), new Date('2026-11-24T15:50:00.000Z')));
    const third = await runUsageRollup(deps(vi.fn<typeof fetch>(async () => payload()), new Date('2026-11-24T16:10:00.000Z')));
    expect(first.dailyRows).toBe(1);
    expect(second.dailyRows).toBe(0);
    expect(third.dailyRows).toBe(1);
    expect(await countOf('usage_daily')).toBe(1);
  });

  it('at 00:xx also writes yesterday with the summed totals, and never a platform row', async () => {
    await insertTenant('free-shop', 'free', '2026-11-22 00:15:00');
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      ae([
        point('free-shop', '2026-11-23 10:00:00', '40', '5', '2'),
        point('free-shop', '2026-11-23 18:00:00', '7', '1', '0'),
        point('free-shop', '2026-11-24 00:00:00', '3', '0', '1'),
        point('_platform', '2026-11-23 10:00:00', '9'),
      ]),
    );
    const outcome = await runUsageRollup(deps(fetchImpl, new Date('2026-11-24T00:15:00.000Z')));
    expect(outcome.dailyRows).toBe(2);
    const result: unknown = await platform.prepare('SELECT tenant_id, day, requests, bot_requests, errors_5xx FROM usage_daily ORDER BY day').all();
    const rows = isRecord(result) && Array.isArray(result.results) ? result.results : [];
    expect(rows).toEqual([
      { tenant_id: 'free-shop', day: '2026-11-23', requests: 47, bot_requests: 6, errors_5xx: 2 },
      { tenant_id: 'free-shop', day: '2026-11-24', requests: 3, bot_requests: 0, errors_5xx: 1 },
    ]);
  });

  it('carries the previous effective forward and will not shrink it by more than 10 percent', async () => {
    const now = new Date('2026-11-24T21:30:00.000Z');
    await insertTenant('store-a', 'free', '2026-10-25 21:30:00');
    await insertTenant('store-b', 'free', '2026-10-25 21:30:00');
    const firstFetch = vi.fn<typeof fetch>(async () =>
      ae([
        point('store-a', '2026-11-24 21:00:00', '600'),
        point('store-a', '2026-11-23 21:00:00', '10000'),
        point('store-b', '2026-11-24 21:00:00', '600'),
        point('store-b', '2026-11-23 21:00:00', '10000'),
      ]),
    );
    await runUsageRollup(deps(firstFetch, now));
    const opened = await readBody();
    expect(opened?.stores['store-a']?.effective).toBe(40_000);
    const secondFetch = vi.fn<typeof fetch>(async () =>
      ae([
        point('store-a', '2026-11-24 21:00:00', '600'),
        point('store-a', '2026-11-23 21:00:00', '1'),
        point('store-b', '2026-11-24 21:00:00', '600'),
        point('store-b', '2026-11-23 21:00:00', '10000'),
      ]),
    );
    await runUsageRollup(deps(secondFetch, now));
    const again = await readBody();
    expect(again?.stores['store-a']?.effective).toBe(36_000);
  });

  it('holds a floor for a store created this week and skips a quiet store created a month ago', async () => {
    const now = new Date('2026-11-24T12:00:00.000Z');
    await insertTenant('young', 'free', '2026-11-22 12:00:00');
    await insertTenant('old', 'growth', '2026-10-25 12:00:00');
    const fetchImpl = vi.fn<typeof fetch>(async () => ae([]));
    await runUsageRollup(deps(fetchImpl, now));
    const body = await readBody();
    // Zero demand takes no share. The new Free store still holds its 500 floor; the quiet Growth store does not hold 25000.
    expect(body?.held).toBe(500);
    expect(body?.stores.young).toMatchObject({ floor: 500, share: 0, effective: 500 });
    expect(body?.stores.old).toMatchObject({ share: 0, effective: 25_000 });
  });

  it('turns metering on for hosted only, and the worker registers the rollup', () => {
    expect(flagsFor('hosted').usageMetering).toBe(true);
    expect(flagsFor('selfhost').usageMetering).toBe(false);
    const source = readFileSync(new URL('../../worker.ts', import.meta.url), 'utf8');
    expect(source).toContain("name: 'usage-rollup'");
    expect(source).toContain('everyMinutes: 6');
    expect(source).toContain('runUsageRollup');
  });
});

async function readBody() {
  const row: unknown = await platform.prepare('SELECT body_json FROM usage_snapshot WHERE id = 1').first();
  if (!isRecord(row) || typeof row.body_json !== 'string') return null;
  return parseSnapshotBody(JSON.parse(row.body_json));
}

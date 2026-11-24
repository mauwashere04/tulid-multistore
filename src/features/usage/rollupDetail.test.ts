import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { PlatformDb } from '../tenant/tenantDb';
import type { BudgetState, TenantEntry, TenantStatus } from '../tenant/registry';
import { dailyP95Sql, hourlyUsageSql, parseP95Rows, parseRouteRows, topRoutes, topRoutesSql } from './aeSql';
import { runUsageRollup, type RollupDeps } from './rollup';
import { parseSnapshotBody } from './rollupStore';

const CREDS = { accountId: 'acct_1', apiToken: 'sekret' };
const CREATED = '2026-11-22 12:00:00';

describe('usage SQL', () => {
  it('builds the p95 and route queries, and only widens the hourly window when since is earlier', () => {
    const since = new Date('2026-11-24T00:00:00.000Z');
    const p95 = dailyP95Sql(since);
    expect(p95).toContain('quantileExactWeighted(0.95)(double2, _sample_interval) AS p95_ms');
    expect(p95).toContain("WHERE timestamp >= toDateTime('2026-11-24 00:00:00')");
    expect(p95).toContain('GROUP BY tenant, day');
    expect(p95).toContain('FORMAT JSON');
    const routes = topRoutesSql(since);
    expect(routes).toContain('blob2 AS route');
    expect(routes).toContain('GROUP BY tenant, day, route');
    expect(routes).toContain('ORDER BY requests DESC');
    expect(routes).toContain('LIMIT 10000');
    expect(() => dailyP95Sql(since, 'Bad-Name')).toThrow(/dataset/);
    expect(() => topRoutesSql(since, 'Bad-Name')).toThrow(/dataset/);

    const now = new Date('2026-11-24T03:10:00.000Z');
    expect(hourlyUsageSql(now)).toContain("toDateTime('2026-11-23 03:00:00')");
    expect(hourlyUsageSql(now, undefined, new Date('2026-11-23T00:00:00.000Z'))).toContain("toDateTime('2026-11-23 00:00:00')");
    expect(hourlyUsageSql(now, undefined, new Date('2026-11-24T00:00:00.000Z'))).toContain("toDateTime('2026-11-23 03:00:00')");
  });

  it('keeps a rounded p95 and drops a bad day, a non-number, and a negative', () => {
    expect(
      parseP95Rows({
        data: [
          { tenant: 'a', day: '2026-11-24 00:00:00', p95_ms: '812.6' },
          { tenant: 'b', day: '2026-11-24', p95_ms: '5' },
          { tenant: 'c', day: '2026-11-24 00:00:00', p95_ms: 'nan' },
          { tenant: 'd', day: '2026-11-24 00:00:00', p95_ms: -1 },
        ],
      }),
    ).toEqual([{ tenant: 'a', day: '2026-11-24', p95Ms: 813 }]);
  });

  it('keeps the top 10 per store, breaks ties by route, and sums a route cut to 200 characters', () => {
    const data = [
      ...Array.from({ length: 12 }, (_, i) => ({
        tenant: 'a',
        day: '2026-11-24 00:00:00',
        route: `/r${String(i + 1).padStart(2, '0')}`,
        requests: String(12 - i),
      })),
      { tenant: 'b', day: '2026-11-24 00:00:00', route: '/x', requests: '5' },
      { tenant: 'b', day: '2026-11-24 00:00:00', route: '/w', requests: '5' },
      { tenant: 'c', day: '2026-11-24 00:00:00', route: 'z'.repeat(250), requests: '3' },
      { tenant: 'c', day: '2026-11-24 00:00:00', route: `${'z'.repeat(200)}tail`, requests: '4' },
    ];
    const ranked = topRoutes(parseRouteRows({ data }), 10);
    expect(ranked.get('a|2026-11-24')).toEqual(
      Array.from({ length: 10 }, (_, i) => ({ route: `/r${String(i + 1).padStart(2, '0')}`, requests: 12 - i })),
    );
    expect(ranked.get('b|2026-11-24')).toEqual([
      { route: '/w', requests: 5 },
      { route: '/x', requests: 5 },
    ]);
    expect(ranked.get('c|2026-11-24')).toEqual([{ route: 'z'.repeat(200), requests: 7 }]);
  });

  it('reads an R4b snapshot with no routes slot, and rejects a slot that is not an hour', () => {
    const body = {
      v: 1,
      computedAt: '2026-11-24T15:30:00.000Z',
      day: '2026-11-24',
      dailyHour: '2026-11-24T15',
      pool: 'green',
      room: 0,
      held: 0,
      leftover: 0,
      unallocated: 0,
      stores: {},
    };
    const parsed = parseSnapshotBody(body);
    expect(parsed).not.toBeNull();
    expect(parsed?.routesSlot).toBeNull();
    expect(parseSnapshotBody({ ...body, routesSlot: 'nope' })).toBeNull();
  });
});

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

function deps(fetchImpl: typeof fetch, now: Date): RollupDeps {
  return { enabled: () => true, creds: () => CREDS, fetch: fetchImpl, db: platform, tenants: () => loadTenants(), now: () => now };
}

const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
const denied = () => new Response('no', { status: 500 });

function shopRoutes(first: number) {
  return [
    ...Array.from({ length: 12 }, (_, i) => ({
      tenant: 'shop',
      day: '2026-11-24 00:00:00',
      route: `/r${String(i + 1).padStart(2, '0')}`,
      requests: String(i === 0 ? first : 12 - i),
    })),
    { tenant: '_platform', day: '2026-11-24 00:00:00', route: '/', requests: '99' },
  ];
}

function track(choose: (sql: string) => Response) {
  const sqls: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
    const sql = typeof init?.body === 'string' ? init.body : '';
    sqls.push(sql);
    return choose(sql);
  });
  const kind = (part: string) => sqls.filter((sql) => sql.includes(part)).length;
  return { fetchImpl, sqls, p95: () => kind('quantileExactWeighted'), routes: () => kind('blob2 AS route') };
}

describe('usage rollup detail', () => {
  beforeAll(async () => {
    ({ d1, dispose } = await openPoolDb());
    platform = new PlatformDb(d1);
  });

  afterAll(async () => {
    await dispose?.();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    await platform.prepare('DELETE FROM usage_daily').run();
    await platform.prepare('DELETE FROM usage_routes_daily').run();
    await platform.prepare('DELETE FROM usage_snapshot').run();
    await platform.prepare('DELETE FROM tenants').run();
  });

  it('writes p95 once an hour and keeps it when the next hour fails', async () => {
    await insertTenant('shop', 'free', CREATED);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let p95Fails = false;
    const tracked = track((sql) => {
      if (sql.includes('quantileExactWeighted')) return p95Fails ? denied() : json([
        { tenant: 'shop', day: '2026-11-24 00:00:00', p95_ms: '812.6' },
        { tenant: '_platform', day: '2026-11-24 00:00:00', p95_ms: '40' },
      ]);
      if (sql.includes('blob2 AS route')) return json([]);
      return json([{ tenant: 'shop', hour: '2026-11-24 15:00:00', requests: '10', bot_requests: '0', errors_5xx: '0' }]);
    });
    await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T15:30:00.000Z')));
    const stored = await platform.prepare(`SELECT p95_ms FROM usage_daily WHERE tenant_id = 'shop' AND day = '2026-11-24'`).first();
    expect(isRecord(stored) && stored.p95_ms).toBe(813);
    expect(await countOf('usage_daily')).toBe(1);

    await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T15:50:00.000Z')));
    expect(tracked.p95()).toBe(1);

    p95Fails = true;
    const third = await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T16:10:00.000Z')));
    expect(third.status).toBe('ok');
    const kept = await platform.prepare(`SELECT p95_ms FROM usage_daily WHERE tenant_id = 'shop' AND day = '2026-11-24'`).first();
    expect(isRecord(kept) && kept.p95_ms).toBe(813);
    const partial = errors.mock.calls.filter((call) => String(call[0]).includes('usage_rollup_partial') && String(call[0]).includes('"p95"'));
    expect(partial).toHaveLength(1);
  });

  it('writes the top 10 routes once per 6-hour slot and updates them in the next slot', async () => {
    await insertTenant('shop', 'free', CREATED);
    let first = 12;
    const tracked = track((sql) => {
      if (sql.includes('quantileExactWeighted')) return json([]);
      if (sql.includes('blob2 AS route')) return json(shopRoutes(first));
      return json([{ tenant: 'shop', hour: '2026-11-24 15:00:00', requests: '10', bot_requests: '0', errors_5xx: '0' }]);
    });
    const run1 = await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T15:30:00.000Z')));
    expect(run1.routeRows).toBe(10);
    expect(await countOf('usage_routes_daily')).toBe(10);
    const top = await platform.prepare(`SELECT route, requests FROM usage_routes_daily ORDER BY requests DESC LIMIT 1`).first();
    expect(top).toEqual({ route: '/r01', requests: 12 });
    expect(await countOfPlatform()).toBe(0);

    const run2 = await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T17:10:00.000Z')));
    expect(tracked.routes()).toBe(1);
    expect(run2.routeRows).toBe(0);

    first = 20;
    const run3 = await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T18:05:00.000Z')));
    expect(tracked.routes()).toBe(2);
    expect(run3.routeRows).toBe(10);
    const updated = await platform.prepare(`SELECT requests FROM usage_routes_daily WHERE route = '/r01'`).first();
    expect(isRecord(updated) && updated.requests).toBe(20);
    expect(await countOf('usage_routes_daily')).toBe(10);
    const row: unknown = await platform.prepare('SELECT body_json FROM usage_snapshot WHERE id = 1').first();
    const body = isRecord(row) && typeof row.body_json === 'string' ? parseSnapshotBody(JSON.parse(row.body_json)) : null;
    expect(body?.routesSlot).toBe('2026-11-24T18');
  });

  it('keeps the old routes slot when the query fails, so the next run retries', async () => {
    await insertTenant('shop', 'free', CREATED);
    let routesFail = true;
    const tracked = track((sql) => {
      if (sql.includes('quantileExactWeighted')) return json([]);
      if (sql.includes('blob2 AS route')) return routesFail ? denied() : json(shopRoutes(12));
      return json([{ tenant: 'shop', hour: '2026-11-24 15:00:00', requests: '10', bot_requests: '0', errors_5xx: '0' }]);
    });
    const run1 = await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T15:30:00.000Z')));
    expect(run1.status).toBe('ok');
    expect(run1.routeRows).toBe(0);
    const row: unknown = await platform.prepare('SELECT body_json FROM usage_snapshot WHERE id = 1').first();
    const body = isRecord(row) && typeof row.body_json === 'string' ? parseSnapshotBody(JSON.parse(row.body_json)) : null;
    expect(body?.routesSlot).toBeNull();

    routesFail = false;
    const run2 = await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T15:50:00.000Z')));
    expect(tracked.routes()).toBe(2);
    expect(run2.routeRows).toBe(10);
  });

  it('rebuilds yesterday from 01:00 when the midnight run never happened, and prunes routes older than 35 days', async () => {
    await insertTenant('shop', 'free', CREATED);
    await platform.prepare(`INSERT INTO usage_routes_daily (tenant_id, day, route, requests) VALUES ('shop', '2026-10-19', '/old', 1)`).run();
    await platform.prepare(`INSERT INTO usage_routes_daily (tenant_id, day, route, requests) VALUES ('shop', '2026-10-20', '/keep', 1)`).run();
    const hourly = [
      [
        { tenant: 'shop', hour: '2026-11-23 10:00:00', requests: '40', bot_requests: '5', errors_5xx: '2' },
        { tenant: 'shop', hour: '2026-11-23 23:00:00', requests: '7', bot_requests: '1', errors_5xx: '0' },
      ],
      [
        { tenant: 'shop', hour: '2026-11-23 10:00:00', requests: '40', bot_requests: '5', errors_5xx: '2' },
        { tenant: 'shop', hour: '2026-11-23 23:00:00', requests: '9', bot_requests: '1', errors_5xx: '0' },
        { tenant: 'shop', hour: '2026-11-24 00:00:00', requests: '3', bot_requests: '0', errors_5xx: '1' },
        { tenant: 'shop', hour: '2026-11-24 01:00:00', requests: '2', bot_requests: '0', errors_5xx: '0' },
      ],
    ];
    let pass = 0;
    const tracked = track((sql) => {
      if (sql.includes('quantileExactWeighted') || sql.includes('blob2 AS route')) return json([]);
      const body = hourly[pass] ?? [];
      pass += 1;
      return json(body);
    });
    await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-23T23:40:00.000Z')));
    const partial = await platform.prepare(`SELECT requests FROM usage_daily WHERE tenant_id = 'shop' AND day = '2026-11-23'`).first();
    expect(isRecord(partial) && partial.requests).toBe(47);
    expect(tracked.sqls[0]).toContain("toDateTime('2026-11-22 23:00:00')");

    const before = tracked.sqls.length;
    const second = await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T01:10:00.000Z')));
    const added = tracked.sqls.slice(before);
    expect(second.dailyRows).toBe(2);
    expect(added.find((sql) => sql.includes("INTERVAL '1' HOUR"))).toContain("toDateTime('2026-11-23 00:00:00')");
    expect(await listed('SELECT tenant_id, day, requests, bot_requests, errors_5xx FROM usage_daily ORDER BY day')).toEqual([
      { tenant_id: 'shop', day: '2026-11-23', requests: 49, bot_requests: 6, errors_5xx: 2 },
      { tenant_id: 'shop', day: '2026-11-24', requests: 5, bot_requests: 0, errors_5xx: 1 },
    ]);
    expect(added.find((sql) => sql.includes('quantileExactWeighted'))).toContain("toDateTime('2026-11-23 00:00:00')");
    expect(added.find((sql) => sql.includes('blob2 AS route'))).toContain("toDateTime('2026-11-23 00:00:00')");
    expect(await listed(`SELECT day, route FROM usage_routes_daily WHERE route IN ('/old', '/keep') ORDER BY day`)).toEqual([
      { day: '2026-10-20', route: '/keep' },
    ]);
  });

  it('does not rebuild yesterday at 05:00 when there is no snapshot', async () => {
    await insertTenant('shop', 'free', CREATED);
    const tracked = track((sql) => {
      if (sql.includes('quantileExactWeighted') || sql.includes('blob2 AS route')) return json([]);
      return json([
        { tenant: 'shop', hour: '2026-11-23 10:00:00', requests: '40', bot_requests: '0', errors_5xx: '0' },
        { tenant: 'shop', hour: '2026-11-24 05:00:00', requests: '4', bot_requests: '0', errors_5xx: '0' },
      ]);
    });
    const outcome = await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T05:10:00.000Z')));
    expect(outcome.dailyRows).toBe(1);
    expect(await listed(`SELECT day FROM usage_daily WHERE day = '2026-11-23'`)).toEqual([]);
  });

  it('writes 300 stores in one pass, then only the hourly query until the hour changes', async () => {
    const ids = Array.from({ length: 300 }, (_, i) => `s${String(i).padStart(3, '0')}`);
    await platform.batch(
      ids.map((id) =>
        platform
          .prepare(`INSERT INTO tenants (id, name, plan, canonical_origin, created_at) VALUES (?1, ?2, 'free', 'https://example.test', ?3)`)
          .bind(id, id, CREATED),
      ),
    );
    const hourly = ids.map((id) => ({ tenant: id, hour: '2026-11-24 15:00:00', requests: '10', bot_requests: '0', errors_5xx: '0' }));
    const p95 = ids.map((id) => ({ tenant: id, day: '2026-11-24 00:00:00', p95_ms: '100' }));
    const routes = ids.flatMap((id) =>
      Array.from({ length: 12 }, (_, i) => ({
        tenant: id,
        day: '2026-11-24 00:00:00',
        route: `/r${String(i + 1).padStart(2, '0')}`,
        requests: String(12 - i),
      })),
    );
    const tracked = track((sql) => {
      if (sql.includes('quantileExactWeighted')) return json(p95);
      if (sql.includes('blob2 AS route')) return json(routes);
      return json(hourly);
    });
    const first = await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T15:30:00.000Z')));
    expect(first).toMatchObject({ status: 'ok', stores: 300, dailyRows: 300, routeRows: 3000 });
    expect(await countOf('usage_daily')).toBe(300);
    expect(await countOf('usage_routes_daily')).toBe(3000);
    expect(tracked.sqls).toHaveLength(3);

    const second = await runUsageRollup(deps(tracked.fetchImpl, new Date('2026-11-24T15:40:00.000Z')));
    expect(second.dailyRows).toBe(0);
    expect(second.routeRows).toBe(0);
    expect(tracked.sqls).toHaveLength(4);
    expect(await countOf('usage_snapshot')).toBe(1);
  }, 120_000);
});

async function countOfPlatform(): Promise<number> {
  const row: unknown = await platform.prepare(`SELECT COUNT(*) AS n FROM usage_routes_daily WHERE tenant_id = '_platform'`).first();
  if (!isRecord(row)) return -1;
  const n = typeof row.n === 'number' ? row.n : typeof row.n === 'string' ? Number(row.n) : NaN;
  return Number.isFinite(n) ? n : -1;
}

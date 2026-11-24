import { isPlanId, type PlanId } from '../../config/plans';
import type { PlatformDb } from '../tenant/tenantDb';
import type { TenantEntry } from '../tenant/registry';
import {
  dailyP95Sql,
  foldUsage,
  hourlyUsageSql,
  parseP95Rows,
  parseRouteRows,
  parseUsageRows,
  queryUsage,
  topRoutes,
  topRoutesSql,
  USAGE_DATASET,
  type HourRow,
  type UsageQuery,
} from './aeSql';
import { computeBudgets, utcDay, type LevelState, type StoreUsage } from './budget';
import { humanActiveSince, loadSnapshot, saveRun, type DailyRow, type RouteRow, type SnapshotBody, type StateChange } from './rollupStore';

export type { SnapshotBody } from './rollupStore';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const CREATED_AT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const PLATFORM = '_platform';

let skippedLogged = false;
let overcommittedDay = '';
const unknownPlans = new Set<string>();

export interface RollupDeps {
  enabled(): boolean;
  creds(): { accountId?: string; apiToken?: string };
  fetch: typeof fetch;
  db: PlatformDb;
  tenants(): Promise<readonly TenantEntry[]>;
  now(): Date;
}

export interface RollupOutcome {
  status: 'disabled' | 'skipped' | 'failed' | 'ok';
  reason?: string;
  stores?: number;
  stateChanges?: number;
  dailyRows?: number;
  routeRows?: number;
}

export interface DayTotal {
  requests: number;
  botRequests: number;
  errors5xx: number;
}

/**
 * Sum hour rows that fall on one UTC day. `_platform` stays in the map; the caller drops it.
 * A finalize run asks Analytics Engine from yesterday 00:00, so this can rebuild a day whose
 * midnight run never landed.
 */
export function dayTotals(rows: readonly HourRow[], day: string): Map<string, DayTotal> {
  const start = Date.parse(`${day}T00:00:00Z`);
  const out = new Map<string, DayTotal>();
  if (!Number.isFinite(start)) return out;
  const end = start + 24 * 60 * 60 * 1000;
  for (const row of rows) {
    if (row.hourMs < start || row.hourMs >= end) continue;
    const total = out.get(row.tenant) ?? { requests: 0, botRequests: 0, errors5xx: 0 };
    total.requests += row.requests;
    total.botRequests += row.botRequests;
    total.errors5xx += row.errors5xx;
    out.set(row.tenant, total);
  }
  return out;
}

function createdWithinWeek(createdAt: string, now: Date): boolean {
  if (!CREATED_AT.test(createdAt)) return false;
  const ms = Date.parse(`${createdAt.replace(' ', 'T')}Z`);
  if (!Number.isFinite(ms)) return false;
  const age = now.getTime() - ms;
  return age >= 0 && age <= WEEK_MS;
}

function utcHourKey(now: Date): string {
  return now.toISOString().slice(0, 13);
}

function dayBefore(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)).toISOString().slice(0, 10);
}

function humanSinceDay(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 6)).toISOString().slice(0, 10);
}

function utcDayStart(now: Date, daysBack: number): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysBack));
}

function slotKey(now: Date): string {
  const hour = now.getUTCHours();
  return `${utcDay(now)}T${String(hour - (hour % 6)).padStart(2, '0')}`;
}

function skipNoCredentials(): RollupOutcome {
  if (!skippedLogged) {
    skippedLogged = true;
    console.error(JSON.stringify({ event: 'usage_rollup_skipped', reason: 'no_credentials' }));
  }
  return { status: 'skipped', reason: 'no_credentials' };
}

function logPartial(part: 'p95' | 'routes', failure: UsageQuery & { ok: false }): void {
  console.error(JSON.stringify({ event: 'usage_rollup_partial', part, reason: failure.reason, status: failure.status ?? null }));
}

/**
 * One pass of the usage rollup. Off, or without credentials, it writes nothing and the previous snapshot stays.
 * A failed hourly read does the same. A failed p95 or routes read is logged and the rest of the pass still writes.
 *
 * The snapshot row is upserted on every ok run: 240 times a day. Also per day: stores × 24 usage_daily rows,
 * stores × 10 route rows on at most 5 writes (4 slots plus one finalize), and one prune of routes older than
 * 35 days. Analytics Engine queries per day: about 240 hourly + 24 p95 + 5 routes, about 269.
 */
export async function runUsageRollup(deps: RollupDeps): Promise<RollupOutcome> {
  if (!deps.enabled()) return { status: 'disabled' };
  const creds = deps.creds();
  if (!creds.accountId || !creds.apiToken) return skipNoCredentials();

  const now = deps.now();
  const snapshot = await loadSnapshot(deps.db);
  const day = utcDay(now);
  const hourKey = utcHourKey(now);
  const writeDaily = snapshot?.dailyHour !== hourKey;
  const finalize = writeDaily && (now.getUTCHours() === 0 || (snapshot !== null && snapshot.day < day));
  const yesterdayStart = utcDayStart(now, 1);
  const since = finalize ? yesterdayStart : undefined;
  const queried = await queryUsage(creds, hourlyUsageSql(now, USAGE_DATASET, since), deps.fetch);
  if (!queried.ok) {
    if (queried.reason === 'no_credentials') return skipNoCredentials();
    console.error(JSON.stringify({ event: 'usage_rollup_failed', reason: queried.reason, status: queried.status ?? null }));
    return { status: 'failed', reason: queried.reason };
  }

  const rows = parseUsageRows(queried.json);
  const fold = foldUsage(rows, now);
  let accountUsedToday = 0;
  for (const usage of fold.values()) accountUsedToday += usage.usedToday;

  const humans = await humanActiveSince(deps.db, humanSinceDay(now));
  const previous = new Map<string, { effective: number; level: LevelState }>();
  if (snapshot) {
    for (const [tenantId, store] of Object.entries(snapshot.stores)) previous.set(tenantId, { effective: store.effective, level: store.level });
  }

  const tenants = await deps.tenants();
  const stores: StoreUsage[] = tenants.map((tenant) => {
    const plan = knownPlan(tenant);
    const usage = fold.get(tenant.id);
    const usedToday = usage?.usedToday ?? 0;
    const botToday = usage?.botToday ?? 0;
    return {
      tenantId: tenant.id,
      plan,
      active: createdWithinWeek(tenant.createdAt, now) || humans.has(tenant.id) || usedToday - botToday > 0,
      usedToday,
      lastHour: usage?.lastHour ?? 0,
      sameHourYesterday: usage?.sameHourYesterday ?? 0,
    };
  });

  const run = computeBudgets({ now, stores, previous, accountUsedToday });
  if (run.overcommitted && overcommittedDay !== day) {
    overcommittedDay = day;
    const active = stores.filter((store) => store.active).length;
    console.error(JSON.stringify({ event: 'usage_pool_overcommitted', committed: run.committed, capacity: run.capacity, active }));
  }
  const byId = new Map(tenants.map((tenant) => [tenant.id, tenant]));
  const stateChanges: StateChange[] = [];
  for (const [tenantId, budget] of run.perStore) {
    const tenant = byId.get(tenantId);
    if (tenant && budget.state !== tenant.budgetState) stateChanges.push({ tenantId, state: budget.state });
  }

  const detailFrom = finalize ? yesterdayStart : utcDayStart(now, 0);
  const dailyRows: DailyRow[] = [];
  if (writeDaily) {
    for (const [tenantId, usage] of fold) {
      if (tenantId === PLATFORM) continue;
      dailyRows.push({ tenantId, day, requests: usage.usedToday, botRequests: usage.botToday, errors5xx: usage.errorsToday, p95Ms: null });
    }
    if (finalize) {
      const yesterday = dayBefore(now);
      for (const [tenantId, total] of dayTotals(rows, yesterday)) {
        if (tenantId === PLATFORM) continue;
        dailyRows.push({
          tenantId,
          day: yesterday,
          requests: total.requests,
          botRequests: total.botRequests,
          errors5xx: total.errors5xx,
          p95Ms: null,
        });
      }
    }
  }

  let p95Ok = false;
  if (writeDaily) {
    const p95 = await queryUsage(creds, dailyP95Sql(detailFrom), deps.fetch);
    if (!p95.ok) logPartial('p95', p95);
    else {
      p95Ok = true;
      const byKey = new Map(parseP95Rows(p95.json).map((row) => [`${row.tenant}|${row.day}`, row.p95Ms]));
      for (const daily of dailyRows) {
        const found = byKey.get(`${daily.tenantId}|${daily.day}`);
        daily.p95Ms = found === undefined ? null : found;
      }
    }
  }

  const slot = slotKey(now);
  const routesDue = finalize || snapshot?.routesSlot !== slot;
  let routesSlot = snapshot?.routesSlot ?? null;
  const routeRows: RouteRow[] = [];
  if (routesDue) {
    const routes = await queryUsage(creds, topRoutesSql(detailFrom), deps.fetch);
    if (!routes.ok) logPartial('routes', routes);
    else {
      routesSlot = slot;
      for (const [key, list] of topRoutes(parseRouteRows(routes.json), 10)) {
        const split = key.indexOf('|');
        const tenantId = key.slice(0, split);
        if (tenantId === PLATFORM) continue;
        const routeDay = key.slice(split + 1);
        for (const item of list) routeRows.push({ tenantId, day: routeDay, route: item.route, requests: item.requests });
      }
    }
  }

  const usedById = new Map(stores.map((store) => [store.tenantId, store.usedToday]));
  const body: SnapshotBody = {
    v: 1,
    computedAt: now.toISOString(),
    day,
    dailyHour: writeDaily ? hourKey : (snapshot?.dailyHour ?? hourKey),
    routesSlot,
    pool: run.pool,
    room: run.room,
    held: run.held,
    leftover: run.leftover,
    unallocated: run.unallocated,
    overcommitted: run.overcommitted,
    stores: {},
  };
  for (const [tenantId, budget] of run.perStore) {
    body.stores[tenantId] = {
      floor: budget.floor,
      share: budget.share,
      effective: budget.effective,
      used: usedById.get(tenantId) ?? 0,
      level: budget.level,
    };
  }

  await saveRun(deps.db, {
    snapshot: body,
    stateChanges,
    dailyRows,
    routeRows,
    pruneBefore: finalize ? utcDayStart(now, 35).toISOString().slice(0, 10) : null,
  });
  console.log(
    JSON.stringify({
      event: 'usage_rollup',
      stores: stores.length,
      pool: run.pool,
      stateChanges: stateChanges.length,
      dailyRows: dailyRows.length,
      routeRows: routeRows.length,
      p95: p95Ok,
    }),
  );
  return {
    status: 'ok',
    stores: stores.length,
    stateChanges: stateChanges.length,
    dailyRows: dailyRows.length,
    routeRows: routeRows.length,
  };
}

function knownPlan(tenant: TenantEntry): PlanId {
  if (isPlanId(tenant.plan)) return tenant.plan;
  if (!unknownPlans.has(tenant.id)) {
    unknownPlans.add(tenant.id);
    console.error(JSON.stringify({ event: 'usage_unknown_plan', tenantId: tenant.id }));
  }
  return 'free';
}

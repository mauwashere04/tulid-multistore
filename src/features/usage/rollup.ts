import { isPlanId, type PlanId } from '../../config/plans';
import type { PlatformDb } from '../tenant/tenantDb';
import type { TenantEntry } from '../tenant/registry';
import { foldUsage, hourlyUsageSql, parseUsageRows, queryUsage, type HourRow } from './aeSql';
import { computeBudgets, utcDay, type LevelState, type StoreUsage } from './budget';
import { humanActiveSince, loadSnapshot, saveRun, type DailyRow, type SnapshotBody, type StateChange } from './rollupStore';

export type { SnapshotBody } from './rollupStore';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const CREATED_AT = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const PLATFORM = '_platform';

let skippedLogged = false;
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
}

export interface DayTotal {
  requests: number;
  botRequests: number;
  errors5xx: number;
}

/**
 * Sum hour rows that fall on one UTC day. `_platform` stays in the map; the caller drops it.
 * A missed hour-00 run is caught up next time, because yesterday is still inside the 24h query.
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

/**
 * One pass of the usage rollup. Off, or without credentials, it writes nothing and the previous snapshot stays.
 * A failed Analytics Engine read does the same.
 *
 * Writes per run: 1 snapshot row, plus one tenants update per budget_state change, plus (only when the UTC hour
 * changed) one usage_daily row per tenant in the fold. That is about one snapshot an hour in practice and
 * stores × 24 usage_daily rows a day (plan §3.3: about 300–1,000 rows a day plus stores × 24). At 00:00 UTC the
 * same batch also writes yesterday's final totals. usage_routes_daily is not written.
 */
export async function runUsageRollup(deps: RollupDeps): Promise<RollupOutcome> {
  if (!deps.enabled()) return { status: 'disabled' };
  const now = deps.now();
  const queried = await queryUsage(deps.creds(), hourlyUsageSql(now), deps.fetch);
  if (!queried.ok) {
    if (queried.reason === 'no_credentials') {
      if (!skippedLogged) {
        skippedLogged = true;
        console.error(JSON.stringify({ event: 'usage_rollup_skipped', reason: queried.reason }));
      }
      return { status: 'skipped', reason: queried.reason };
    }
    console.error(JSON.stringify({ event: 'usage_rollup_failed', reason: queried.reason, status: queried.status ?? null }));
    return { status: 'failed', reason: queried.reason };
  }

  const rows = parseUsageRows(queried.json);
  const fold = foldUsage(rows, now);
  let accountUsedToday = 0;
  for (const usage of fold.values()) accountUsedToday += usage.usedToday;

  const snapshot = await loadSnapshot(deps.db);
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
  const byId = new Map(tenants.map((tenant) => [tenant.id, tenant]));
  const stateChanges: StateChange[] = [];
  for (const [tenantId, budget] of run.perStore) {
    const tenant = byId.get(tenantId);
    if (tenant && budget.state !== tenant.budgetState) stateChanges.push({ tenantId, state: budget.state });
  }

  const day = utcDay(now);
  const hourKey = utcHourKey(now);
  const writeDaily = snapshot?.dailyHour !== hourKey;
  const dailyRows: DailyRow[] = [];
  if (writeDaily) {
    for (const [tenantId, usage] of fold) {
      if (tenantId === PLATFORM) continue;
      dailyRows.push({ tenantId, day, requests: usage.usedToday, botRequests: usage.botToday, errors5xx: usage.errorsToday });
    }
    if (now.getUTCHours() === 0) {
      const yesterday = dayBefore(now);
      for (const [tenantId, total] of dayTotals(rows, yesterday)) {
        if (tenantId === PLATFORM) continue;
        dailyRows.push({ tenantId, day: yesterday, requests: total.requests, botRequests: total.botRequests, errors5xx: total.errors5xx });
      }
    }
  }

  const usedById = new Map(stores.map((store) => [store.tenantId, store.usedToday]));
  const body: SnapshotBody = {
    v: 1,
    computedAt: now.toISOString(),
    day,
    dailyHour: writeDaily ? hourKey : (snapshot?.dailyHour ?? hourKey),
    pool: run.pool,
    room: run.room,
    held: run.held,
    leftover: run.leftover,
    unallocated: run.unallocated,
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

  await saveRun(deps.db, { snapshot: body, stateChanges, dailyRows });
  console.log(JSON.stringify({ event: 'usage_rollup', stores: stores.length, pool: run.pool, stateChanges: stateChanges.length, dailyRows: dailyRows.length }));
  return { status: 'ok', stores: stores.length, stateChanges: stateChanges.length, dailyRows: dailyRows.length };
}

function knownPlan(tenant: TenantEntry): PlanId {
  if (isPlanId(tenant.plan)) return tenant.plan;
  if (!unknownPlans.has(tenant.id)) {
    unknownPlans.add(tenant.id);
    console.error(JSON.stringify({ event: 'usage_unknown_plan', tenantId: tenant.id }));
  }
  return 'free';
}

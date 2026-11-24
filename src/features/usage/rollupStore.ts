import type { PlatformDb } from '../tenant/tenantDb';
import type { LevelState, PoolLevel, StoreLevel } from './budget';

/** One row of the single-row budget snapshot. `dailyHour` is the UTC hour of the last usage_daily write. */
export interface SnapshotBody {
  v: 1;
  computedAt: string;
  day: string;
  /** UTC hour `YYYY-MM-DDTHH`, or null when usage_daily has not been written yet. */
  dailyHour: string | null;
  /** UTC 6-hour slot `YYYY-MM-DDTHH` (HH is 00, 06, 12 or 18) of the last routes write, or null. */
  routesSlot: string | null;
  pool: PoolLevel;
  room: number;
  held: number;
  leftover: number;
  unallocated: number;
  /** True when pre-scaling floors exceeded capacity. Missing on an older snapshot means false. */
  overcommitted: boolean;
  stores: Record<string, { floor: number; share: number; effective: number; used: number; level: LevelState }>;
}

export interface StateChange {
  tenantId: string;
  state: 'ok' | 'warn' | 'over';
}

export interface DailyRow {
  tenantId: string;
  day: string;
  requests: number;
  botRequests: number;
  errors5xx: number;
  /** Null when this run has no p95. The upsert keeps the stored value in that case. */
  p95Ms: number | null;
}

export interface RouteRow {
  tenantId: string;
  day: string;
  route: string;
  requests: number;
}

const HOUR_KEY = /^\d{4}-\d{2}-\d{2}T\d{2}$/;
let corruptLogged = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isStoreLevel(value: unknown): value is StoreLevel {
  return value === 'ok' || value === 'info' || value === 'warn' || value === 'over';
}

function isPoolLevel(value: unknown): value is PoolLevel {
  return value === 'green' || value === 'amber' || value === 'red' || value === 'black';
}

function isLevelState(value: unknown): value is LevelState {
  if (!isRecord(value) || typeof value.day !== 'string' || !isStoreLevel(value.level)) return false;
  if (!isFiniteNumber(value.enteredAt) || !isFiniteNumber(value.belowRuns) || !isRecord(value.notified)) return false;
  return typeof value.notified.warn === 'boolean' && typeof value.notified.over === 'boolean';
}

function isStoreSnap(value: unknown): value is SnapshotBody['stores'][string] {
  if (!isRecord(value)) return false;
  return isFiniteNumber(value.floor) && isFiniteNumber(value.share) && isFiniteNumber(value.effective) && isFiniteNumber(value.used) && isLevelState(value.level);
}

/** A parsed snapshot, or null. A body that is not this shape is corrupt: null, and logged once per isolate. */
export function parseSnapshotBody(json: unknown): SnapshotBody | null {
  if (!isRecord(json) || json.v !== 1 || typeof json.computedAt !== 'string' || typeof json.day !== 'string') return null;
  let dailyHour: string | null;
  if (json.dailyHour === null) dailyHour = null;
  else if (typeof json.dailyHour === 'string' && HOUR_KEY.test(json.dailyHour)) dailyHour = json.dailyHour;
  else return null;
  let routesSlot: string | null = null;
  if (json.routesSlot !== undefined && json.routesSlot !== null) {
    if (typeof json.routesSlot === 'string' && HOUR_KEY.test(json.routesSlot)) routesSlot = json.routesSlot;
    else return null;
  }
  if (!isPoolLevel(json.pool)) return null;
  if (!isFiniteNumber(json.room) || !isFiniteNumber(json.held) || !isFiniteNumber(json.leftover) || !isFiniteNumber(json.unallocated)) return null;
  let overcommitted = false;
  if (json.overcommitted !== undefined) {
    if (typeof json.overcommitted !== 'boolean') return null;
    overcommitted = json.overcommitted;
  }
  if (!isRecord(json.stores)) return null;
  const stores: SnapshotBody['stores'] = {};
  for (const [tenantId, store] of Object.entries(json.stores)) {
    if (!isStoreSnap(store)) return null;
    stores[tenantId] = store;
  }
  return {
    v: 1,
    computedAt: json.computedAt,
    day: json.day,
    dailyHour,
    routesSlot,
    pool: json.pool,
    room: json.room,
    held: json.held,
    leftover: json.leftover,
    unallocated: json.unallocated,
    overcommitted,
    stores,
  };
}

/** The current snapshot, or null when the row is missing or its JSON is not a snapshot. */
export async function loadSnapshot(db: PlatformDb): Promise<SnapshotBody | null> {
  const row: unknown = await db.prepare('SELECT body_json FROM usage_snapshot WHERE id = 1').first();
  if (!isRecord(row) || typeof row.body_json !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.body_json);
  } catch {
    parsed = null;
  }
  const body = parseSnapshotBody(parsed);
  if (body) return body;
  if (!corruptLogged) {
    corruptLogged = true;
    console.error(JSON.stringify({ event: 'usage_rollup_corrupt_snapshot' }));
  }
  return null;
}

/** Tenants with a human request on `day` or later. `requests > bot_requests` is the human signal. */
export async function humanActiveSince(db: PlatformDb, day: string): Promise<Set<string>> {
  const result: unknown = await db
    .prepare('SELECT DISTINCT tenant_id FROM usage_daily WHERE day >= ?1 AND requests > bot_requests')
    .bind(day)
    .all();
  const ids = new Set<string>();
  const rows = isRecord(result) && Array.isArray(result.results) ? result.results : [];
  for (const item of rows) {
    if (isRecord(item) && typeof item.tenant_id === 'string') ids.add(item.tenant_id);
  }
  return ids;
}

/**
 * One batch: the snapshot upsert, one budget_state update per change, one usage_daily upsert per row,
 * one usage_routes_daily upsert per route, and at most one prune.
 *
 * A route that falls out of today's top 10 keeps its older, smaller count. Readers take
 * `ORDER BY requests DESC LIMIT 10`, which stays right because a route's count only grows during the day.
 * A null p95 does not erase a value already stored.
 */
export async function saveRun(
  db: PlatformDb,
  run: {
    snapshot: SnapshotBody;
    stateChanges: readonly StateChange[];
    dailyRows: readonly DailyRow[];
    routeRows: readonly RouteRow[];
    pruneBefore: string | null;
  },
): Promise<void> {
  const { snapshot, stateChanges, dailyRows, routeRows, pruneBefore } = run;
  const statements = [
    db
      .prepare(
        `INSERT INTO usage_snapshot (id, computed_at, body_json) VALUES (1, ?1, ?2)
         ON CONFLICT(id) DO UPDATE SET computed_at = excluded.computed_at, body_json = excluded.body_json`,
      )
      .bind(snapshot.computedAt, JSON.stringify(snapshot)),
    ...stateChanges.map((change) =>
      db.prepare('UPDATE tenants SET budget_state = ?2 WHERE id = ?1 AND budget_state != ?2').bind(change.tenantId, change.state),
    ),
    ...dailyRows.map((row) =>
      db
        .prepare(
          `INSERT INTO usage_daily (tenant_id, day, requests, bot_requests, errors_5xx, p95_ms, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
           ON CONFLICT(tenant_id, day) DO UPDATE SET
             requests = excluded.requests,
             bot_requests = excluded.bot_requests,
             errors_5xx = excluded.errors_5xx,
             p95_ms = COALESCE(excluded.p95_ms, usage_daily.p95_ms),
             updated_at = excluded.updated_at`,
        )
        .bind(row.tenantId, row.day, row.requests, row.botRequests, row.errors5xx, row.p95Ms, snapshot.computedAt),
    ),
    ...routeRows.map((row) =>
      db
        .prepare(
          `INSERT INTO usage_routes_daily (tenant_id, day, route, requests) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT(tenant_id, day, route) DO UPDATE SET requests = excluded.requests`,
        )
        .bind(row.tenantId, row.day, row.route, row.requests),
    ),
    ...(pruneBefore === null ? [] : [db.prepare('DELETE FROM usage_routes_daily WHERE day < ?1').bind(pruneBefore)]),
  ];
  await db.batch(statements);
}

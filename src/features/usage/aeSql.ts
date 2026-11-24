/**
 * Analytics Engine SQL for the usage dataset. The dataset name is fixed and the
 * only timestamp is formatted here, so nothing a visitor sends reaches the SQL.
 *
 * The usage-rollup job reads CF_ACCOUNT_ID and CF_ANALYTICS_TOKEN (an API token with Account
 * Analytics: Read). Both are Worker secrets. Unset, queryUsage returns no_credentials and does not call fetch.
 */

export const USAGE_DATASET = 'storepier_usage';

const DATASET_NAME = /^[a-z][a-z0-9_]{0,62}$/;

export interface HourRow {
  tenant: string;
  hourMs: number;
  requests: number;
  botRequests: number;
  errors5xx: number;
}

export interface UsageFold {
  usedToday: number;
  lastHour: number;
  sameHourYesterday: number;
  botToday: number;
  errorsToday: number;
}

function checkedDataset(dataset: string): string {
  if (!DATASET_NAME.test(dataset)) throw new Error('Invalid Analytics Engine dataset name.');
  return dataset;
}

function hourStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours()));
}

function stamp(when: Date): string {
  return when.toISOString().slice(0, 19).replace('T', ' ');
}

/**
 * Requests from the start of the hour 24 hours ago, which covers today and the
 * same hour yesterday. Counts are weighted by `_sample_interval`. A `since` earlier
 * than that start widens the window, which is how a missed midnight run still sees
 * yesterday from 00:00. A later `since` leaves the window where it is.
 */
export function hourlyUsageSql(now: Date, dataset = USAGE_DATASET, since?: Date): string {
  const defaultStart = new Date(hourStart(now).getTime() - 24 * 60 * 60 * 1000);
  const from = stamp(since && since.getTime() < defaultStart.getTime() ? since : defaultStart);
  const name = checkedDataset(dataset);
  return [
    'SELECT index1 AS tenant,',
    "  toStartOfInterval(timestamp, INTERVAL '1' HOUR) AS hour,",
    '  SUM(_sample_interval * double1) AS requests,',
    "  SUM(if(blob4 = 'human', 0, _sample_interval * double1)) AS bot_requests,",
    "  SUM(if(blob3 = '5xx', _sample_interval * double1, 0)) AS errors_5xx",
    `FROM ${name}`,
    `WHERE timestamp >= toDateTime('${from}')`,
    'GROUP BY tenant, hour',
    'FORMAT JSON',
  ].join('\n');
}

function finiteNumber(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function hourMs(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return null;
  const parsed = Date.parse(`${value.replace(' ', 'T')}Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Rows from an Analytics Engine JSON body. A body that is not an object yields none. */
export function parseUsageRows(json: unknown): HourRow[] {
  if (!isRecord(json) || !Array.isArray(json.data)) return [];
  const rows: HourRow[] = [];
  for (const item of json.data) {
    if (!isRecord(item) || typeof item.tenant !== 'string') continue;
    const hour = hourMs(item.hour);
    const requests = finiteNumber(item.requests);
    const botRequests = finiteNumber(item.bot_requests);
    const errors5xx = finiteNumber(item.errors_5xx);
    if (hour === null || requests === null || botRequests === null || errors5xx === null) continue;
    rows.push({ tenant: item.tenant, hourMs: hour, requests, botRequests, errors5xx });
  }
  return rows;
}

/** Collapse hour rows into the counters the budget pass reads. `_platform` stays in the map. */
export function foldUsage(rows: readonly HourRow[], now: Date): Map<string, UsageFold> {
  const current = hourStart(now).getTime();
  const previous = current - 60 * 60 * 1000;
  const yesterday = current - 24 * 60 * 60 * 1000;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const out = new Map<string, UsageFold>();
  const blank = (): UsageFold => ({ usedToday: 0, lastHour: 0, sameHourYesterday: 0, botToday: 0, errorsToday: 0 });
  for (const row of rows) {
    const fold = out.get(row.tenant) ?? blank();
    if (row.hourMs >= today) {
      fold.usedToday += row.requests;
      fold.botToday += row.botRequests;
      fold.errorsToday += row.errors5xx;
    }
    if (row.hourMs === current || row.hourMs === previous) fold.lastHour = Math.max(fold.lastHour, row.requests);
    if (row.hourMs === yesterday) fold.sameHourYesterday = row.requests;
    out.set(row.tenant, fold);
  }
  return out;
}

export interface P95Row {
  tenant: string;
  /** UTC day, YYYY-MM-DD. */
  day: string;
  p95Ms: number;
}

export interface RoutePoint {
  tenant: string;
  day: string;
  route: string;
  requests: number;
}

const DAY_STAMP = /^(\d{4}-\d{2}-\d{2}) 00:00:00$/;

/** p95 of request duration per tenant per UTC day. Duration is double2, weighted by the sample interval. */
export function dailyP95Sql(since: Date, dataset = USAGE_DATASET): string {
  const name = checkedDataset(dataset);
  return [
    'SELECT index1 AS tenant,',
    "  toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day,",
    '  quantileExactWeighted(0.95)(double2, _sample_interval) AS p95_ms',
    `FROM ${name}`,
    `WHERE timestamp >= toDateTime('${stamp(since)}')`,
    'GROUP BY tenant, day',
    'FORMAT JSON',
  ].join('\n');
}

/**
 * Path templates (blob2) per tenant per UTC day, heaviest first. The ORDER BY is global, so LIMIT 10000
 * only drops the smallest tails; each store's own top 10 is chosen after the rows come back.
 */
export function topRoutesSql(since: Date, dataset = USAGE_DATASET): string {
  const name = checkedDataset(dataset);
  return [
    'SELECT index1 AS tenant,',
    "  toStartOfInterval(timestamp, INTERVAL '1' DAY) AS day,",
    '  blob2 AS route,',
    '  SUM(_sample_interval * double1) AS requests',
    `FROM ${name}`,
    `WHERE timestamp >= toDateTime('${stamp(since)}')`,
    'GROUP BY tenant, day, route',
    'ORDER BY requests DESC',
    'LIMIT 10000',
    'FORMAT JSON',
  ].join('\n');
}

function dayStamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = DAY_STAMP.exec(value);
  return match ? match[1] : null;
}

/** p95 rows. A day that is not midnight, or a p95 that is not a finite number of 0 or more, is dropped. */
export function parseP95Rows(json: unknown): P95Row[] {
  if (!isRecord(json) || !Array.isArray(json.data)) return [];
  const rows: P95Row[] = [];
  for (const item of json.data) {
    if (!isRecord(item) || typeof item.tenant !== 'string') continue;
    const day = dayStamp(item.day);
    const parsed = finiteNumber(item.p95_ms);
    if (day === null || parsed === null || parsed < 0) continue;
    rows.push({ tenant: item.tenant, day, p95Ms: Math.round(parsed) });
  }
  return rows;
}

/** Route rows. The template is kept to 200 characters. A non-positive count is dropped. */
export function parseRouteRows(json: unknown): RoutePoint[] {
  if (!isRecord(json) || !Array.isArray(json.data)) return [];
  const rows: RoutePoint[] = [];
  for (const item of json.data) {
    if (!isRecord(item) || typeof item.tenant !== 'string' || typeof item.route !== 'string' || item.route === '') continue;
    const day = dayStamp(item.day);
    const parsed = finiteNumber(item.requests);
    const requests = parsed === null ? null : Math.round(parsed);
    if (day === null || requests === null || requests <= 0) continue;
    rows.push({ tenant: item.tenant, day, route: item.route.slice(0, 200), requests });
  }
  return rows;
}

/**
 * The heaviest routes per tenant per day. Rows that share a route after the 200-character cut are summed
 * first, then the list is requests descending, route ascending, and cut to `n`.
 */
export function topRoutes(rows: readonly RoutePoint[], n = 10): Map<string, { route: string; requests: number }[]> {
  const summed = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const key = `${row.tenant}|${row.day}`;
    const byRoute = summed.get(key) ?? new Map<string, number>();
    byRoute.set(row.route, (byRoute.get(row.route) ?? 0) + row.requests);
    summed.set(key, byRoute);
  }
  const out = new Map<string, { route: string; requests: number }[]>();
  for (const [key, byRoute] of summed) {
    const ranked = [...byRoute.entries()]
      .map(([route, requests]) => ({ route, requests }))
      .sort((a, b) => b.requests - a.requests || (a.route < b.route ? -1 : a.route > b.route ? 1 : 0))
      .slice(0, n);
    out.set(key, ranked);
  }
  return out;
}

export type UsageQuery =
  | { ok: true; json: unknown }
  | { ok: false; reason: 'no_credentials' | 'http' | 'network'; status?: number };

/**
 * POST one SQL statement. Missing credentials skip the call, which is how local
 * dev and an unconfigured deploy stay quiet. The token is never logged.
 */
export async function queryUsage(
  creds: { accountId?: string; apiToken?: string },
  sql: string,
  fetchImpl: typeof fetch,
): Promise<UsageQuery> {
  if (!creds.accountId || !creds.apiToken) return { ok: false, reason: 'no_credentials' };
  try {
    const res = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/analytics_engine/sql`, {
      method: 'POST',
      headers: { authorization: `Bearer ${creds.apiToken}` },
      body: sql,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, reason: 'http', status: res.status };
    return { ok: true, json: await res.json() };
  } catch {
    return { ok: false, reason: 'network' };
  }
}

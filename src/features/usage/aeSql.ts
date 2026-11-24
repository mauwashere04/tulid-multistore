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
 * same hour yesterday. Counts are weighted by `_sample_interval`.
 */
export function hourlyUsageSql(now: Date, dataset = USAGE_DATASET): string {
  const from = stamp(new Date(hourStart(now).getTime() - 24 * 60 * 60 * 1000));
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

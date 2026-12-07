import { activateDomain, expirePending } from './activate';
import { sqlTime } from './model';
import { saasConfig, getCustomHostname, recheckCustomHostname, deleteCustomHostname, type SaasEnv, type SaasFields } from './saas';
import { listRefreshing, updateDomainFromCf, type DomainRow } from './store';
import type { PlatformDb } from '../tenant/tenantDb';

export interface RefreshDeps {
  env: SaasEnv;
  fetch: typeof fetch;
  db: PlatformDb;
  now: () => Date;
}

function logRow(hostname: string, status: string): void {
  console.error(JSON.stringify({ event: 'domain_saas_error', hostname, status }));
}

async function saveFields(db: PlatformDb, hostname: string, fields: SaasFields, checkedAt: string): Promise<void> {
  await updateDomainFromCf(db, hostname, {
    status: fields.mapped === 'pending' ? 'verifying' : fields.mapped,
    cfStatus: fields.cfStatus,
    sslStatus: fields.sslStatus,
    verificationTxtName: fields.verificationTxtName,
    verificationTxtValue: fields.verificationTxtValue,
    sslTxtName: fields.sslTxtName,
    sslTxtValue: fields.sslTxtValue,
    lastError: fields.lastError,
    cfId: fields.id || null,
    checkedAt,
  });
}

/** GET, and when the button asked and the hostname is still verifying, PATCH. Returns the latest fields. */
export async function pullCustomHostname(
  env: SaasEnv,
  row: DomainRow,
  fetchFn: typeof fetch,
  patch: boolean,
): Promise<{ ok: true; fields: SaasFields } | { ok: false; message: string }> {
  const cfg = saasConfig(env);
  if (!cfg.ok) return { ok: false, message: 'Owner self-serve domains are not configured.' };
  const id = row.cf_custom_hostname_id;
  if (!id) return { ok: false, message: 'This domain has no Cloudflare hostname yet.' };
  const got = await getCustomHostname(cfg, id, row.hostname, fetchFn);
  if (!got.ok) return got;
  if (!patch || got.mapped === 'active' || got.mapped === 'error') return { ok: true, fields: got };
  const again = await recheckCustomHostname(cfg, id, row.hostname, fetchFn);
  if (!again.ok) return again;
  return { ok: true, fields: again };
}

async function refreshRow(deps: RefreshDeps, row: DomainRow, patch: boolean): Promise<{ becamePrimary: boolean; fields: SaasFields }> {
  const pulled = await pullCustomHostname(deps.env, row, deps.fetch, patch);
  if (!pulled.ok) throw new Error(pulled.message);
  const checkedAt = sqlTime(deps.now());
  await saveFields(deps.db, row.hostname, pulled.fields, checkedAt);
  let becamePrimary = false;
  if (pulled.fields.mapped === 'active') {
    const activated = await activateDomain(row.tenant_id, row.hostname, deps.db);
    becamePrimary = activated.becamePrimary;
  }
  return { becamePrimary, fields: pulled.fields };
}

/**
 * One indexed read. When nothing is waiting, or SaaS is not configured, return immediately:
 * no second query and no fetch. Otherwise refresh at most 3 rows, then expire stale pending names.
 */
export async function runDomainRefresh(deps: RefreshDeps): Promise<{ refreshed: number; expired: number }> {
  const waiting = await listRefreshing(deps.db, 3);
  const cfg = saasConfig(deps.env);
  if (waiting.length === 0 || !cfg.ok) return { refreshed: 0, expired: 0 };
  let refreshed = 0;
  for (const row of waiting) {
    try {
      await refreshRow(deps, row, true);
      refreshed += 1;
    } catch {
      logRow(row.hostname, 'refresh_failed');
    }
  }
  const expired = await expirePending(deps.now(), deps.db);
  for (const row of expired) {
    if (!row.cf_custom_hostname_id) continue;
    try {
      await deleteCustomHostname(cfg, row.cf_custom_hostname_id, row.hostname, deps.fetch);
    } catch {
      logRow(row.hostname, 'expire_delete_failed');
    }
  }
  return { refreshed, expired: expired.length };
}

export async function refreshOneDomain(
  deps: RefreshDeps,
  row: DomainRow,
  patch: boolean,
): Promise<{ becamePrimary: boolean; fields: SaasFields } | { error: string }> {
  try {
    return await refreshRow(deps, row, patch);
  } catch (err) {
    logRow(row.hostname, 'refresh_failed');
    const message = err instanceof Error ? err.message : '';
    if (!message || message.length > 200 || message.includes('Bearer') || message.includes('api.cloudflare.com')) {
      return { error: 'Could not refresh this domain.' };
    }
    return { error: message };
  }
}

import { getBaseOrigin } from '../../config/addressing';
import { normalizeHostnameInput } from '../../config/slugs';
import { platformAudit } from '../platform/actions';
import { hostnameUnavailable } from '../tenant/provision';
import { platformDb } from '../tenant/context';
import type { PlatformDb } from '../tenant/tenantDb';
import { activateDomain, makePrimary, removeDomain } from './activate';
import { checkDeveloperDomain } from './check';
import { domainHostnameError, sqlTime } from './model';
import { setStoreSelfServe } from './policy';
import { refreshOneDomain } from './refresh';
import { deleteCustomHostname, saasConfig, type SaasEnv } from './saas';
import { getDomain, insertDomain } from './store';

const CHECK_OK = (host: string) => `Connected. ${host} reaches this store.`;
const NOW_PRIMARY = "It is now the store's main address. The owner must sign in again on it.";

export interface DomainFlash {
  notice?: string;
  error?: string;
}

function dbOr(platform?: PlatformDb): PlatformDb {
  return platform ?? platformDb();
}

export async function addDeveloperDomain(
  tenantId: string,
  raw: string,
  operator: string,
  env: SaasEnv,
  platform?: PlatformDb,
): Promise<DomainFlash> {
  const platformHandle = dbOr(platform);
  const cfg = saasConfig(env);
  const hostname = normalizeHostnameInput(raw);
  const invalid = domainHostnameError(hostname, { cnameTarget: cfg.ok ? cfg.cnameTarget : '' });
  if (invalid) return { error: invalid };
  const taken = await hostnameUnavailable(platformHandle, hostname, tenantId);
  if (taken) return { error: taken };
  const own = await getDomain(platformHandle, hostname);
  if (own?.tenant_id === tenantId) return { error: 'That domain is already on this store.' };
  const hosts = await platformHandle
    .prepare('SELECT 1 AS hit FROM tenant_hostnames WHERE hostname = ?1 AND tenant_id = ?2')
    .bind(hostname, tenantId)
    .first();
  if (hosts) return { error: 'That domain is already on this store.' };
  await insertDomain(platformHandle, {
    hostname,
    tenantId,
    mode: 'developer',
    status: 'pending',
    createdBy: operator,
  });
  await platformAudit(operator, 'domain_developer_added', tenantId, { hostname });
  return { notice: `${hostname} is pending. Attach it in Cloudflare, then press Check.` };
}

export async function checkOperatorDomain(
  tenantId: string,
  hostname: string,
  expectedSlug: string,
  operator: string,
  fetchFn: typeof fetch,
  platform?: PlatformDb,
): Promise<DomainFlash> {
  const platformHandle = dbOr(platform);
  const row = await getDomain(platformHandle, hostname);
  if (!row || row.tenant_id !== tenantId) return { error: 'That domain is not on this store.' };
  if (row.mode !== 'developer') return { error: 'Use Refresh for an owner self-serve domain.' };
  const result = await checkDeveloperDomain(hostname, expectedSlug, fetchFn);
  await platformHandle
    .prepare("UPDATE tenant_domains SET checked_at = ?1, updated_at = datetime('now'), last_error = ?2 WHERE hostname = ?3")
    .bind(sqlTime(new Date()), result.kind === 'ok' ? null : result.message, hostname)
    .run();
  await platformAudit(operator, 'domain_checked', tenantId, { hostname, result: result.kind });
  if (result.kind !== 'ok') return { error: result.message };
  const activated = await activateDomain(tenantId, hostname, platformHandle);
  const notice = CHECK_OK(hostname) + (activated.becamePrimary ? ` ${NOW_PRIMARY}` : '');
  return { notice };
}

export async function skipDomainCheck(
  tenantId: string,
  hostname: string,
  operator: string,
  platform?: PlatformDb,
): Promise<DomainFlash> {
  const platformHandle = dbOr(platform);
  const row = await getDomain(platformHandle, hostname);
  if (!row || row.tenant_id !== tenantId) return { error: 'That domain is not on this store.' };
  if (row.mode !== 'developer') return { error: 'Skip check is only for a developer domain.' };
  const activated = await activateDomain(tenantId, hostname, platformHandle);
  await platformAudit(operator, 'domain_check_skipped', tenantId, { hostname });
  const notice = CHECK_OK(hostname) + (activated.becamePrimary ? ` ${NOW_PRIMARY}` : '');
  return { notice };
}

export async function makeOperatorPrimary(
  tenantId: string,
  hostname: string,
  operator: string,
  platform?: PlatformDb,
): Promise<DomainFlash> {
  const platformHandle = dbOr(platform);
  try {
    await makePrimary(tenantId, hostname, platformHandle);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Only an active domain can be the main address.' };
  }
  await platformAudit(operator, 'domain_made_primary', tenantId, { hostname });
  return { notice: NOW_PRIMARY };
}

export async function removeOperatorDomain(
  tenantId: string,
  hostname: string,
  operator: string,
  env: SaasEnv,
  fetchFn: typeof fetch,
  platform?: PlatformDb,
): Promise<DomainFlash> {
  const platformHandle = dbOr(platform);
  const row = await getDomain(platformHandle, hostname);
  if (row?.tenant_id === tenantId && row.mode === 'self_serve' && row.cf_custom_hostname_id) {
    const cfg = saasConfig(env);
    if (cfg.ok) {
      const deleted = await deleteCustomHostname(cfg, row.cf_custom_hostname_id, hostname, fetchFn);
      if (!deleted.ok) return { error: deleted.message };
    }
  }
  try {
    await removeDomain(tenantId, hostname, getBaseOrigin(), platformHandle);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'That domain is not on this store.' };
  }
  await platformAudit(operator, 'domain_removed', tenantId, { hostname });
  return { notice: `${hostname} was removed.` };
}

export async function refreshOperatorDomain(
  tenantId: string,
  hostname: string,
  operator: string,
  env: SaasEnv,
  fetchFn: typeof fetch,
  platform?: PlatformDb,
): Promise<DomainFlash> {
  const platformHandle = dbOr(platform);
  const row = await getDomain(platformHandle, hostname);
  if (!row || row.tenant_id !== tenantId) return { error: 'That domain is not on this store.' };
  if (row.mode !== 'self_serve') return { error: 'Use Check for a developer domain.' };
  const result = await refreshOneDomain(
    { env, fetch: fetchFn, db: platformHandle, now: () => new Date() },
    row,
    true,
  );
  if ('error' in result) return { error: result.error };
  await platformAudit(operator, 'domain_refreshed', tenantId, { hostname, status: result.fields.mapped });
  if (result.fields.mapped === 'active') {
    return { notice: `${CHECK_OK(hostname)}${result.becamePrimary ? ` ${NOW_PRIMARY}` : ''}` };
  }
  return { notice: result.fields.lastError || `Checked. ${hostname} is still waiting on DNS.` };
}

export async function setOperatorStoreAllow(tenantId: string, allowed: boolean, operator: string): Promise<DomainFlash> {
  await setStoreSelfServe(tenantId, allowed, operator);
  return { notice: allowed ? 'Owner self-serve is on for this store.' : 'Owner self-serve is off for this store.' };
}

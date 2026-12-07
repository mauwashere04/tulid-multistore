import { normalizeHostnameInput } from '../../config/slugs';
import { audit, type Actor } from '../auth/audit';
import { hostnameUnavailable } from '../tenant/provision';
import type { PlatformDb } from '../tenant/tenantDb';
import { activateDomain, makePrimary, removeDomain } from './activate';
import { selfServeStatus, OWNER_UNAVAILABLE, type SelfServeStatus } from './capability';
import { domainHostnameError, MAX_SELF_SERVE_PER_STORE, olderThan, sqlTime } from './model';
import { refreshOneDomain } from './refresh';
import { createCustomHostname, deleteCustomHostname, saasConfig, type SaasEnv } from './saas';
import { countSelfServe, domainViews, getDomain, insertDomain, type DomainRow, type DomainView } from './store';

const CONNECTED = (host: string) => `Connected. Your store now answers on ${host}. Sign in again on it.`;
const PRIMARY = "It is now the store's main address. The owner must sign in again on it.";

async function safeAudit(actor: Actor, action: 'domain_connected' | 'domain_refreshed' | 'domain_removed' | 'domain_made_primary', target: string, detail?: unknown, request?: Request): Promise<void> {
  try {
    await audit(actor, action, target, detail, request);
  } catch (err) {
    console.error('audit write failed:', action, err instanceof Error ? err.message : err);
  }
}

export async function ownerDomains(platform: PlatformDb, tenantId: string): Promise<DomainView[]> {
  return domainViews(platform, tenantId);
}

export async function connectSelfServe(input: {
  platform: PlatformDb;
  tenantId: string;
  raw: string;
  actor: Actor;
  env: SaasEnv;
  fetchFn: typeof fetch;
  platformOn: boolean;
  storeAllowed: boolean;
  request?: Request;
  now?: Date;
}): Promise<{ error?: string; notice?: string }> {
  const gate: SelfServeStatus = selfServeStatus({
    env: input.env,
    platformSwitch: input.platformOn,
    storeAllowed: input.storeAllowed,
  });
  if (!gate.available) return { error: gate.reason || OWNER_UNAVAILABLE };
  const cfg = saasConfig(input.env);
  if (!cfg.ok) return { error: OWNER_UNAVAILABLE };
  const hostname = normalizeHostnameInput(input.raw);
  const invalid = domainHostnameError(hostname, { cnameTarget: cfg.cnameTarget });
  if (invalid) return { error: invalid };
  if ((await countSelfServe(input.platform, input.tenantId)) >= MAX_SELF_SERVE_PER_STORE) {
    return { error: 'A store can have at most 3 self-serve domains.' };
  }
  const taken = await hostnameUnavailable(input.platform, hostname, input.tenantId);
  if (taken) return { error: taken };
  const own = await getDomain(input.platform, hostname);
  if (own?.tenant_id === input.tenantId) return { error: 'That domain is already on this store.' };
  const created = await createCustomHostname(cfg, hostname, input.fetchFn);
  if (!created.ok) return { error: created.message };
  const now = input.now ?? new Date();
  try {
    await insertDomain(input.platform, {
      hostname,
      tenantId: input.tenantId,
      mode: 'self_serve',
      status: created.mapped === 'error' ? 'error' : 'verifying',
      createdBy: input.actor.email,
      verificationTxtName: created.verificationTxtName,
      verificationTxtValue: created.verificationTxtValue,
      sslTxtName: created.sslTxtName,
      sslTxtValue: created.sslTxtValue,
      sslStatus: created.sslStatus,
      cfStatus: created.cfStatus,
      cfId: created.id || null,
      lastError: created.lastError,
      checkedAt: sqlTime(now),
    });
  } catch {
    if (created.id) await deleteCustomHostname(cfg, created.id, hostname, input.fetchFn);
    return { error: `The domain "${hostname}" is already used by another store.` };
  }
  if (created.mapped === 'active') await activateDomain(input.tenantId, hostname, input.platform);
  await safeAudit(input.actor, 'domain_connected', hostname, { mode: 'self_serve' }, input.request);
  return created.mapped === 'active'
    ? { notice: CONNECTED(hostname) }
    : { notice: `Domain recorded. Add the DNS records, then press Refresh. ${hostname} is not live yet.` };
}

export async function refreshOwnedDomain(input: {
  platform: PlatformDb;
  tenantId: string;
  hostname: string;
  actor: Actor;
  env: SaasEnv;
  fetchFn: typeof fetch;
  patch: boolean;
  request?: Request;
  now?: Date;
}): Promise<{ error?: string; notice?: string }> {
  const row = await owned(input.platform, input.tenantId, input.hostname);
  if ('error' in row) return row;
  if (row.mode !== 'self_serve') return { error: 'That domain was connected by your developer.' };
  const result = await refreshOneDomain(
    { env: input.env, fetch: input.fetchFn, db: input.platform, now: () => input.now ?? new Date() },
    row,
    input.patch,
  );
  if ('error' in result) return { error: result.error };
  await safeAudit(input.actor, 'domain_refreshed', row.hostname, { status: result.fields.mapped }, input.request);
  if (result.fields.mapped === 'active') return { notice: CONNECTED(row.hostname) };
  if (result.fields.mapped === 'error') return { error: result.fields.lastError || 'The domain could not be verified.' };
  return { notice: `Checked. ${row.hostname} is still waiting on DNS.` };
}

/** One Cloudflare GET when a verifying row was last checked more than 30 seconds ago. */
export async function autoRefreshOwned(input: {
  platform: PlatformDb;
  tenantId: string;
  actor: Actor;
  env: SaasEnv;
  fetchFn: typeof fetch;
  available: boolean;
  now?: Date;
}): Promise<string> {
  if (!input.available) return '';
  const now = input.now ?? new Date();
  const views = await domainViews(input.platform, input.tenantId);
  const stale = views.find(
    (view) =>
      view.mode === 'self_serve' &&
      (view.status === 'verifying' || view.status === 'pending') &&
      view.row &&
      olderThan(view.checkedAt, 30, now.getTime()),
  );
  if (!stale?.row) return '';
  const result = await refreshOwnedDomain({
    platform: input.platform,
    tenantId: input.tenantId,
    hostname: stale.hostname,
    actor: input.actor,
    env: input.env,
    fetchFn: input.fetchFn,
    patch: false,
    now,
  });
  return result.notice ?? '';
}

export async function removeOwnedDomain(input: {
  platform: PlatformDb;
  tenantId: string;
  hostname: string;
  actor: Actor;
  env: SaasEnv;
  fetchFn: typeof fetch;
  platformOrigin: string;
  request?: Request;
}): Promise<{ error?: string; notice?: string }> {
  const row = await owned(input.platform, input.tenantId, input.hostname);
  if ('error' in row) return row;
  if (row.mode === 'self_serve' && row.cf_custom_hostname_id) {
    const cfg = saasConfig(input.env);
    if (!cfg.ok) return { error: OWNER_UNAVAILABLE };
    const deleted = await deleteCustomHostname(cfg, row.cf_custom_hostname_id, row.hostname, input.fetchFn);
    if (!deleted.ok) return { error: deleted.message };
  }
  await removeDomain(input.tenantId, row.hostname, input.platformOrigin, input.platform);
  await safeAudit(input.actor, 'domain_removed', row.hostname, { mode: row.mode }, input.request);
  return { notice: `${row.hostname} was removed.` };
}

export async function makeOwnedPrimary(input: {
  platform: PlatformDb;
  tenantId: string;
  hostname: string;
  actor: Actor;
  request?: Request;
}): Promise<{ error?: string; notice?: string }> {
  const row = await owned(input.platform, input.tenantId, input.hostname);
  if ('error' in row) return row;
  try {
    await makePrimary(input.tenantId, row.hostname, input.platform);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Only an active domain can be the main address.' };
  }
  await safeAudit(input.actor, 'domain_made_primary', row.hostname, {}, input.request);
  return { notice: PRIMARY };
}

async function owned(platform: PlatformDb, tenantId: string, hostname: string): Promise<DomainRow | { error: string }> {
  const row = await getDomain(platform, hostname);
  if (!row || row.tenant_id !== tenantId) return { error: 'That domain is not on this store.' };
  return row;
}

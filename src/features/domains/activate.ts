import { getBaseOrigin } from '../../config/addressing';
import { platformDb } from '../tenant/context';
import { invalidateRegistryCache, originFor } from '../tenant/registry';
import type { PlatformDb } from '../tenant/tenantDb';
import { PENDING_TTL_DAYS, sqlTime, type DomainStatus } from './model';
import { getDomain, listHostnames, type DomainRow } from './store';

/**
 * Prove a domain live: mark the row active and add tenant_hostnames.
 * Becomes primary only when the store has no primary host yet.
 */
export async function activateDomain(
  tenantId: string,
  hostname: string,
  platform: PlatformDb = platformDb(),
): Promise<{ becamePrimary: boolean }> {
  const primary = await platform
    .prepare('SELECT hostname FROM tenant_hostnames WHERE tenant_id = ?1 AND is_primary = 1')
    .bind(tenantId)
    .first<{ hostname: string }>();
  const becamePrimary = !primary;
  const statements = [
    platform
      .prepare(
        `UPDATE tenant_domains
            SET status = 'active', activated_at = datetime('now'), updated_at = datetime('now'), last_error = NULL
          WHERE tenant_id = ?1 AND hostname = ?2`,
      )
      .bind(tenantId, hostname),
    platform
      .prepare('INSERT OR IGNORE INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?1, ?2, ?3)')
      .bind(hostname, tenantId, becamePrimary ? 1 : 0),
  ];
  if (becamePrimary) {
    statements.push(
      platform.prepare('UPDATE tenant_hostnames SET is_primary = 1 WHERE tenant_id = ?1 AND hostname = ?2').bind(tenantId, hostname),
      platform.prepare('UPDATE tenants SET canonical_origin = ?1 WHERE id = ?2').bind(originFor(hostname), tenantId),
    );
  }
  await platform.batch(statements);
  invalidateRegistryCache();
  return { becamePrimary };
}

/** Make an active domain of this store the primary host. Never promotes a pending or verifying name. */
export async function makePrimary(
  tenantId: string,
  hostname: string,
  platform: PlatformDb = platformDb(),
): Promise<void> {
  const domain = await getDomain(platform, hostname);
  const host = await platform
    .prepare('SELECT hostname FROM tenant_hostnames WHERE tenant_id = ?1 AND hostname = ?2')
    .bind(tenantId, hostname)
    .first<{ hostname: string }>();
  if (!host || (domain && domain.tenant_id === tenantId && domain.status !== 'active') || (domain && domain.tenant_id !== tenantId)) {
    throw new Error('Only an active domain can be the main address.');
  }
  if (domain && domain.status !== 'active') throw new Error('Only an active domain can be the main address.');
  await platform.batch([
    platform.prepare('UPDATE tenant_hostnames SET is_primary = 0 WHERE tenant_id = ?1 AND is_primary = 1').bind(tenantId),
    platform.prepare('UPDATE tenant_hostnames SET is_primary = 1 WHERE tenant_id = ?1 AND hostname = ?2').bind(tenantId, hostname),
    platform.prepare('UPDATE tenants SET canonical_origin = ?1 WHERE id = ?2').bind(originFor(hostname), tenantId),
  ]);
  invalidateRegistryCache();
}

/**
 * Drop a domain from the registry. If it was primary, the next listed host becomes primary.
 * With none left, the store falls back to the platform origin. Same error as clearing the last hostname.
 */
export async function removeDomain(
  tenantId: string,
  hostname: string,
  platformOrigin = '',
  platform: PlatformDb = platformDb(),
): Promise<void> {
  const rows = await listHostnames(platform, tenantId);
  const known = rows.some((row) => row.hostname === hostname);
  const domain = await getDomain(platform, hostname);
  if (!known && (!domain || domain.tenant_id !== tenantId)) throw new Error('That domain is not on this store.');
  const wasPrimary = rows[0]?.hostname === hostname && rows[0]?.is_primary === 1;
  const remaining = rows.filter((row) => row.hostname !== hostname);
  const statements = [
    platform.prepare('DELETE FROM tenant_domains WHERE tenant_id = ?1 AND hostname = ?2').bind(tenantId, hostname),
    platform.prepare('DELETE FROM tenant_hostnames WHERE tenant_id = ?1 AND hostname = ?2').bind(tenantId, hostname),
  ];
  if (wasPrimary) {
    const next = remaining[0]?.hostname ?? '';
    const fallback = getBaseOrigin() || platformOrigin;
    const origin = next ? originFor(next) : fallback;
    if (!origin) throw new Error('Cannot clear the domain: the platform origin is not known (set STOREPIER_BASE_ORIGIN).');
    if (next) {
      statements.push(
        platform.prepare('UPDATE tenant_hostnames SET is_primary = 1 WHERE tenant_id = ?1 AND hostname = ?2').bind(tenantId, next),
      );
    }
    statements.push(platform.prepare('UPDATE tenants SET canonical_origin = ?1 WHERE id = ?2').bind(origin, tenantId));
  }
  await platform.batch(statements);
  invalidateRegistryCache();
}

/** Self-serve rows still pending or verifying after PENDING_TTL_DAYS. The caller deletes them at Cloudflare. */
export async function expirePending(now: Date, platform: PlatformDb = platformDb()): Promise<DomainRow[]> {
  const cutoff = sqlTime(new Date(now.getTime() - PENDING_TTL_DAYS * 24 * 60 * 60 * 1000));
  const { results } = await platform
    .prepare(
      `SELECT hostname, tenant_id, mode, status, verification_txt_name, verification_txt_value,
              ssl_txt_name, ssl_txt_value, ssl_status, cf_status, cf_custom_hostname_id, last_error,
              created_by, created_at, updated_at, checked_at, activated_at
         FROM tenant_domains
        WHERE mode = 'self_serve' AND status IN ('pending', 'verifying') AND created_at <= ?1`,
    )
    .bind(cutoff)
    .all<DomainRow>();
  const rows = results ?? [];
  for (const row of rows) {
    await removeDomain(row.tenant_id, row.hostname, '', platform);
  }
  return rows;
}

export function isLiveStatus(status: DomainStatus): boolean {
  return status === 'active';
}

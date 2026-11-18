import type { D1PreparedStatement } from '@cloudflare/workers-types';
import { platformDb, tenantDb } from './context';
// Registry reads and the cache live in registry.ts; this file only writes.
import {
  DEFAULT_SHARD,
  getPlatformEntry,
  invalidateRegistryCache,
  isValidHostname,
  listTenants,
  originFor,
  type SiteType,
  type TenantEntry,
  type TenantStatus,
} from './registry';
import { assertTenantId } from './scope';
import { ADDRESSING, getBaseOrigin, validateSlug } from '../../config/addressing';
import type { PlatformDb, TenantDb } from './tenantDb';

/**
 * Creating a store is writing rows. There is no database to create, no binding to add and nothing to redeploy: the
 * pooled DB_POOL already holds every store, and the registry (tenants, tenant_hostnames) says which hostnames
 * belong to which one. provisionStore() writes the tenant, its hostnames and its default settings in ONE D1 batch,
 * which D1 runs as a single transaction: either the whole store exists or nothing was written.
 */
export interface NewTenant {
  /** Becomes tenant_id on every row the store owns: lowercase letters, digits and dashes, 1 to 40 characters. */
  id: string;
  /** The public address in path mode (/s/<slug>): 3 to 40 characters, not a reserved word. Defaults to `id`. */
  slug?: string;
  name: string;
  /**
   * The primary hostname, lowercase, no port. Optional: a store without one has no tenant_hostnames row and is
   * reached only at /s/<slug> on the platform host (launch mode). It then needs `canonicalOrigin` (the platform
   * host's origin) unless STOREPIER_BASE_ORIGIN is set.
   */
  hostname?: string;
  extraHostnames?: string[];
  siteType?: SiteType;
  plan?: string;
  currency?: string;
  themeId?: string;
  /** Normally derived from the primary hostname. */
  canonicalOrigin?: string;
  status?: TenantStatus;
  /** Extra default settings, merged over the built-in ones. */
  settings?: Record<string, string>;
}

/** What every new store starts with. The first-run setup wizard is left to run (setup_complete is not set). */
export function defaultSettings(input: Pick<NewTenant, 'name'>): Record<string, string> {
  return { store_name: input.name.trim(), time_zone: 'UTC' };
}

/** Null when valid, else a message for the operator. Pure. */
export function validateNewTenant(input: NewTenant): string | null {
  try {
    assertTenantId(input.id);
  } catch {
    return 'Store id: 1 to 40 characters, lowercase letters, digits and dashes, not starting or ending with a dash.';
  }
  if (input.id === 'platform' || input.id.startsWith('_')) return 'That store id is reserved.';
  if (!input.name.trim() || input.name.length > 80) return 'Store name: 1 to 80 characters.';
  const slugError = validateSlug(input.slug ?? input.id);
  if (slugError) return slugError;
  const hostnames = hostnamesOf(input);
  if (hostnames.length === 0 && !input.canonicalOrigin && !getBaseOrigin()) {
    return 'A store without its own hostname needs the platform origin: set STOREPIER_BASE_ORIGIN or pass canonicalOrigin.';
  }
  for (const h of hostnames) {
    if (!isValidHostname(h)) return `Hostname "${h}": lowercase, no port, e.g. shop.example.com.`;
  }
  if (new Set(hostnames).size !== hostnames.length) return 'The same hostname is listed twice.';
  const platformHosts = getPlatformEntry()?.hostnames ?? [];
  for (const h of hostnames) {
    if (platformHosts.includes(h)) return `The hostname "${h}" belongs to the platform dashboard.`;
  }
  if (input.currency !== undefined) {
    try {
      new Intl.NumberFormat('en-US', { style: 'currency', currency: input.currency.toUpperCase() });
    } catch {
      return 'Currency must be an ISO 4217 code such as usd or eur.';
    }
  }
  if (input.themeId !== undefined && !/^[a-z0-9-]+$/.test(input.themeId)) return 'Theme id: lowercase letters, digits and dashes.';
  return null;
}

const hostnamesOf = (input: NewTenant): string[] => [...(input.hostname ? [input.hostname] : []), ...(input.extraHostnames ?? [])];

/**
 * The statements that make up a new store, in order: the tenant row, one row per hostname (the first is primary),
 * then the default settings. Pure given its two handles, so it can be exercised over any local D1.
 */
export function provisionStatements(platform: PlatformDb, tenant: TenantDb, input: NewTenant): D1PreparedStatement[] {
  const hostnames = hostnamesOf(input);
  const settings = { ...defaultSettings(input), ...(input.settings ?? {}) };
  // A store with its own hostname is canonical there; a path-mode store is canonical on the platform host.
  const origin = input.canonicalOrigin ?? (hostnames[0] ? originFor(hostnames[0]) : getBaseOrigin());
  return [
    platform
      .prepare(
        `INSERT INTO tenants (id, name, site_type, plan, status, shard, currency, theme_id, canonical_origin, slug)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
      )
      .bind(
        input.id,
        input.name.trim(),
        input.siteType ?? 'store',
        input.plan ?? 'free',
        input.status ?? 'active',
        DEFAULT_SHARD,
        (input.currency ?? 'usd').toLowerCase(),
        input.themeId ?? 'essentials',
        origin,
        input.slug ?? input.id,
      ),
    ...hostnames.map((h, i) =>
      platform.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?1, ?2, ?3)').bind(h, input.id, i === 0 ? 1 : 0),
    ),
    ...Object.entries(settings).map(([key, value]) =>
      tenant.prepare('INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, ?1, ?2)').bind(key, value),
    ),
  ];
}

/**
 * Create a store: tenant + hostnames + default settings in one D1 batch. Throws (and writes nothing) when the input
 * is invalid or the id or a hostname is already taken. Returns the registry entry as the Worker will now resolve it.
 */
export async function provisionStore(input: NewTenant): Promise<TenantEntry> {
  const invalid = validateNewTenant(input);
  if (invalid) throw new Error(invalid);
  const platform = platformDb();
  const tenant = tenantDb({ id: input.id, shard: DEFAULT_SHARD });
  await platform.batch(provisionStatements(platform, tenant, input));
  invalidateRegistryCache();
  const created = (await listTenants(platform)).find((t) => t.id === input.id);
  if (!created) throw new Error(`Store "${input.id}" was written but is not in the registry.`);
  return created;
}

/**
 * Rename a store's public address. The old slug is kept in tenant_slug_history for ADDRESSING.slugHistoryDays, so
 * /s/<old>/... answers 301 to the new address for that long. Nothing else changes: tenant_id, R2 keys, sessions and
 * signing keys all hang off the immutable id. Throws when the new slug is invalid or belongs to another store
 * (as its current slug, or as a retired slug that still redirects).
 */
export async function renameStoreSlug(tenantId: string, newSlug: string, platform: PlatformDb = platformDb()): Promise<void> {
  const invalid = validateSlug(newSlug);
  if (invalid) throw new Error(invalid);
  const current = await platform.prepare('SELECT slug FROM tenants WHERE id = ?1').bind(tenantId).first<{ slug: string | null }>();
  if (!current) throw new Error(`Store "${tenantId}" does not exist.`);
  const oldSlug = current.slug ?? tenantId;
  if (oldSlug === newSlug) return;

  const taken = await platform
    .prepare(
      `SELECT 1 AS hit FROM tenants WHERE slug = ?1 AND id <> ?2
       UNION ALL
       SELECT 1 FROM tenant_slug_history WHERE old_slug = ?1 AND tenant_id <> ?2 AND expires_at > datetime('now')`,
    )
    .bind(newSlug, tenantId)
    .first<{ hit: number }>();
  if (taken) throw new Error(`The store address "${newSlug}" is taken.`);

  await platform.batch([
    // Free the new slug if it is one of this store's own retired slugs, or anyone's expired one.
    platform.prepare('DELETE FROM tenant_slug_history WHERE old_slug = ?1').bind(newSlug),
    platform
      .prepare(
        `INSERT INTO tenant_slug_history (old_slug, tenant_id, expires_at) VALUES (?1, ?2, datetime('now', ?3))
         ON CONFLICT(old_slug) DO UPDATE SET tenant_id = excluded.tenant_id, retired_at = datetime('now'), expires_at = excluded.expires_at`,
      )
      .bind(oldSlug, tenantId, `+${ADDRESSING.slugHistoryDays} days`),
    platform.prepare('UPDATE tenants SET slug = ?1 WHERE id = ?2').bind(newSlug, tenantId),
  ]);
  invalidateRegistryCache();
}

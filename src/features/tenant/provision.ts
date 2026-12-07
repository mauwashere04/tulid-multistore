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
import { isActiveCurrency } from '../money/currencies.ts';
import { normalizeHostnameInput, validateHostname } from '../../config/slugs';
import type { PlatformDb, TenantDb } from './tenantDb';
import { newInstallId } from '../theme/db';
import { defaultSectionsFor, defaultsFor } from '../theme/editor';
import { getTheme } from '../../themes/resolve';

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
  for (const h of hostnames) {
    const reserved = platformHostConflict(h);
    if (reserved) return reserved;
  }
  if (input.currency !== undefined && !isActiveCurrency(input.currency)) {
    return 'Currency must be an ISO 4217 code such as usd or eur.';
  }
  if (input.themeId !== undefined && !/^[a-z0-9-]+$/.test(input.themeId)) return 'Theme id: lowercase letters, digits and dashes.';
  return null;
}

const hostnamesOf = (input: NewTenant): string[] => [...(input.hostname ? [input.hostname] : []), ...(input.extraHostnames ?? [])];

/** A message when `hostname` is the platform dashboard's or the platform host's own name: a store cannot take it over. */
export function platformHostConflict(hostname: string): string | null {
  if ((getPlatformEntry()?.hostnames ?? []).includes(hostname)) return `The domain "${hostname}" belongs to the platform dashboard.`;
  const base = getBaseOrigin();
  if (base && new URL(base).hostname === hostname) return `The domain "${hostname}" is the platform host itself.`;
  return null;
}

/**
 * A message when `slug` cannot be given to a store because it is already in use, else null. In use means: the id of
 * any store (ids and slugs share one namespace in the operator flow), the current address of any store, or an old
 * address that still redirects. `exceptTenantId` is the store asking (so its own names do not count against it).
 */
export async function slugUnavailable(platform: PlatformDb, slug: string, exceptTenantId = ''): Promise<string | null> {
  const hit = await platform
    .prepare(
      `SELECT 1 AS hit FROM tenants WHERE (id = ?1 OR slug = ?1) AND id <> ?2
       UNION ALL
       SELECT 1 FROM tenant_slug_history WHERE old_slug = ?1 AND tenant_id <> ?2 AND expires_at > datetime('now')`,
    )
    .bind(slug, exceptTenantId)
    .first<{ hit: number }>();
  return hit ? `The store address "${slug}" is already taken. Choose another.` : null;
}

/** A message when another store (or the platform) already answers on `hostname`, else null. */
export async function hostnameUnavailable(platform: PlatformDb, hostname: string, exceptTenantId = ''): Promise<string | null> {
  const reserved = platformHostConflict(hostname);
  if (reserved) return reserved;
  const hit = await platform
    .prepare(
      `SELECT tenant_id FROM tenant_hostnames WHERE hostname = ?1 AND tenant_id <> ?2
       UNION ALL
       SELECT tenant_id FROM tenant_domains WHERE hostname = ?1 AND tenant_id <> ?2`,
    )
    .bind(hostname, exceptTenantId)
    .first<{ tenant_id: string }>();
  return hit ? `The domain "${hostname}" is already used by another store.` : null;
}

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
    liveInstallStatement(tenant, input.themeId),
  ];
}

/** The store's live theme install, with the theme's default settings and sections. Unknown ids fall back to essentials. */
function liveInstallStatement(tenant: TenantDb, themeId: string | undefined): D1PreparedStatement {
  const entry = getTheme(themeId ?? 'essentials');
  return tenant
    .prepare(
      `INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json, updated_at)
       VALUES (:tenant, ?1, ?2, ?3, ?4, 'live', ?5, ?6, ?7)`,
    )
    .bind(
      newInstallId(),
      entry.id,
      entry.manifest.version,
      entry.manifest.name,
      JSON.stringify(defaultsFor(entry.manifest.settings_schema)),
      JSON.stringify(defaultSectionsFor(entry.manifest)),
      new Date().toISOString(),
    );
}

/**
 * Create a store: tenant + hostnames + default settings in one D1 batch. Throws (and writes nothing) when the input
 * is invalid or the id or a hostname is already taken. Returns the registry entry as the Worker will now resolve it.
 */
export async function provisionStore(input: NewTenant): Promise<TenantEntry> {
  const invalid = validateNewTenant(input);
  if (invalid) throw new Error(invalid);
  const platform = platformDb();
  const taken = await slugUnavailable(platform, input.slug ?? input.id);
  if (taken) throw new Error(taken);
  for (const h of hostnamesOf(input)) {
    const used = await hostnameUnavailable(platform, h);
    if (used) throw new Error(used);
  }
  const tenant = tenantDb({ id: input.id, shard: DEFAULT_SHARD });
  await platform.batch(provisionStatements(platform, tenant, input));
  invalidateRegistryCache();
  const created = (await listTenants(platform)).find((t) => t.id === input.id);
  if (!created) throw new Error(`Store "${input.id}" was written but is not in the registry.`);
  return created;
}

export interface HostnameChange {
  tenantId: string;
  /** The primary hostname before and after; '' means none (slug-only). */
  from: string;
  to: string;
}

/**
 * Set, change or clear a store's primary hostname (`hostname` null or '' clears it).
 *
 *   set     no hostname yet -> a primary row is added; the store now also answers on that host.
 *   change  the primary row is renamed, so the old host stops answering. A host the store already lists as an extra
 *           is promoted instead.
 *   clear   the primary row is removed (the next listed host, if any, becomes primary). With none left the store is
 *           slug-only again: only /s/<slug> on the platform host.
 *
 * The same checks as at creation: the input is normalised (lowercase, no scheme, port, path or trailing dot), must be
 * a valid hostname, and must not belong to another store or to the platform. The store's canonical origin follows
 * the new primary host, or goes back to the platform origin (`platformOrigin`, else STOREPIER_BASE_ORIGIN) when none
 * is left. Nothing else changes: tenant_id, slug, R2 keys, sessions and data hang off the immutable id. One D1 batch.
 * Throws an Error with a message for the operator when the change cannot be made.
 */
export async function setStoreHostname(
  tenantId: string,
  hostname: string | null | undefined,
  platformOrigin = '',
  platform: PlatformDb = platformDb(),
): Promise<HostnameChange> {
  const next = normalizeHostnameInput(hostname);
  const tenant = await platform.prepare('SELECT id FROM tenants WHERE id = ?1').bind(tenantId).first<{ id: string }>();
  if (!tenant) throw new Error(`Store "${tenantId}" does not exist.`);
  const rows = await platform
    .prepare('SELECT hostname FROM tenant_hostnames WHERE tenant_id = ?1 ORDER BY is_primary DESC, hostname')
    .bind(tenantId)
    .all<{ hostname: string }>();
  const current = (rows.results ?? []).map((r) => r.hostname);
  const from = current[0] ?? '';
  const fallbackOrigin = getBaseOrigin() || platformOrigin;

  if (next === '') {
    if (current.length === 0) return { tenantId, from: '', to: '' };
    const remaining = current.slice(1);
    const origin = remaining[0] ? originFor(remaining[0]) : fallbackOrigin;
    if (!origin) throw new Error('Cannot clear the domain: the platform origin is not known (set STOREPIER_BASE_ORIGIN).');
    await platform.batch([
      platform.prepare('DELETE FROM tenant_hostnames WHERE tenant_id = ?1 AND hostname = ?2').bind(tenantId, from),
      ...(remaining[0]
        ? [platform.prepare('UPDATE tenant_hostnames SET is_primary = 1 WHERE tenant_id = ?1 AND hostname = ?2').bind(tenantId, remaining[0])]
        : []),
      platform.prepare('UPDATE tenants SET canonical_origin = ?1 WHERE id = ?2').bind(origin, tenantId),
    ]);
    invalidateRegistryCache();
    return { tenantId, from, to: remaining[0] ?? '' };
  }

  const invalid = validateHostname(next);
  if (invalid) throw new Error(invalid);
  if (next === from) return { tenantId, from, to: next };
  const used = await hostnameUnavailable(platform, next, tenantId);
  if (used) throw new Error(used);

  const statements: D1PreparedStatement[] = [];
  if (current.includes(next)) {
    // Already one of this store's hosts: make it primary.
    statements.push(
      platform.prepare('UPDATE tenant_hostnames SET is_primary = 0 WHERE tenant_id = ?1 AND is_primary = 1').bind(tenantId),
      platform.prepare('UPDATE tenant_hostnames SET is_primary = 1 WHERE tenant_id = ?1 AND hostname = ?2').bind(tenantId, next),
    );
  } else if (from) {
    statements.push(platform.prepare('UPDATE tenant_hostnames SET hostname = ?1 WHERE tenant_id = ?2 AND hostname = ?3').bind(next, tenantId, from));
  } else {
    statements.push(platform.prepare('INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (?1, ?2, 1)').bind(next, tenantId));
  }
  statements.push(platform.prepare('UPDATE tenants SET canonical_origin = ?1 WHERE id = ?2').bind(originFor(next), tenantId));
  try {
    await platform.batch(statements);
  } catch (err) {
    // Another operator took the name between the check and the write: the primary key on hostname refuses it.
    if (/unique|constraint/i.test(err instanceof Error ? err.message : String(err))) throw new Error(`The domain "${next}" is already used by another store.`);
    throw err;
  }
  invalidateRegistryCache();
  return { tenantId, from, to: next };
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

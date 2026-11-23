import type { D1Database } from '@cloudflare/workers-types';
import { withBusyRetry } from './d1Busy';
import platformJson from './platform.json';
import type { PlatformDb } from './tenantDb';

/**
 * The tenant registry. One row per store in the pooled database: `tenants` (plan, status, shard, currency, theme,
 * public origin) and `tenant_hostnames` (every hostname the store answers on). A request resolves
 * hostname -> tenant_hostnames -> tenants, which also names the shard (the D1 binding) that holds the store's data.
 * Adding a store is therefore inserting rows (src/features/tenant/provision.ts): no binding, no redeploy.
 *
 * Lookups are cached in memory for CACHE_TTL_MS per Worker isolate, including "unknown host" answers, so a flood of
 * requests for made-up hostnames costs one D1 read per hostname per minute, not one per request. A change to the
 * registry (a hostname added, a store suspended) therefore shows up within a minute on every isolate, and at once
 * on the isolate that made it (invalidateRegistryCache()).
 *
 * The platform dashboard's own hostname is not a tenant. It comes from platform.json, so it needs no I/O at all.
 */
export type TenantStatus = 'active' | 'suspended' | 'provisioning';
export type SiteType = 'store' | 'business';
export type BudgetState = 'ok' | 'warn' | 'over';

export interface TenantEntry {
  /** Short stable id: lowercase letters, digits and dashes. It is the tenant_id on every row the store owns. */
  id: string;
  /**
   * Same value as `id`, and just as immutable. Kept because R2 keys (t/<slug>/), signing keys, caches, logs and
   * counters already use this name. It is NOT the public address: that is `urlSlug`.
   */
  slug: string;
  /** The public, renameable name in path-mode URLs: /s/<urlSlug>. Unique. Build links with storeUrl(), never by hand. */
  urlSlug: string;
  name: string;
  siteType: SiteType;
  plan: string;
  status: TenantStatus;
  cacheVersion: number;
  budgetState: BudgetState;
  /** The D1 binding that holds this tenant's data (DB_POOL today). */
  shard: string;
  /** Lowercase hostnames without port, primary first. Empty for a store that is only reached at /s/<urlSlug>. */
  hostnames: string[];
  primaryHostname: string;
  /** Public origin used for absolute URLs and emails, e.g. https://shop.example.com. No path. */
  canonicalOrigin: string;
  /** ISO 4217 code, lowercase. One currency per store. */
  currency: string;
  /** The store's default theme id (a package under src/themes). A live theme install (database) overrides it. */
  themeId: string;
  /** `YYYY-MM-DD HH:MM:SS` as stored. */
  createdAt: string;
}

/** The D1 binding that holds the registry and, until shards exist, every tenant's data. */
export const DEFAULT_SHARD = 'DB_POOL';

/** How long a lookup is reused inside one isolate. */
export const CACHE_TTL_MS = 60_000;
const MAX_CACHED_HOSTS = 1000;

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const SHARD = /^DB_[A-Z0-9_]+$/;

/** Lowercase, drop the port and a trailing dot. Returns '' for a missing header. */
export function normalizeHost(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

/** localhost, *.localhost and 127.0.0.1 only. Keeps dev-only routes and http origins off real hostnames. */
export function isLoopbackHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  return h === 'localhost' || h === '127.0.0.1' || h.endsWith('.localhost');
}

export function isValidHostname(h: string): boolean {
  return h === normalizeHost(h) && HOSTNAME.test(h);
}

/** `http://host:8787` for a loopback host, `https://host` for anything else. */
export function originFor(hostname: string, port = 8787): string {
  return isLoopbackHost(hostname) ? `http://${hostname}:${port}` : `https://${hostname}`;
}

// ── the platform host (bundled) ───────────────────────────────────────────────────────────────────────────────

export interface PlatformEntry {
  hostnames: string[];
  canonicalOrigin: string;
}

function parsePlatform(input: unknown): PlatformEntry | null {
  const raw = (input as { platform?: Record<string, unknown> } | null)?.platform;
  if (!raw) return null;
  const hostnames = Array.isArray(raw.hostnames) ? raw.hostnames.map((h) => String(h)) : [];
  if (hostnames.length === 0) throw new Error('platform.json: needs at least one hostname');
  for (const h of hostnames) {
    if (!isValidHostname(h)) throw new Error(`platform.json: bad hostname "${h}"`);
  }
  const u = new URL(String(raw.canonicalOrigin ?? ''));
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopbackHost(u.hostname))) {
    throw new Error('platform.json: canonicalOrigin needs https (http only for localhost)');
  }
  return { hostnames, canonicalOrigin: u.origin };
}

const PLATFORM = parsePlatform(platformJson);
const PLATFORM_HOSTS: ReadonlySet<string> = new Set(PLATFORM?.hostnames ?? []);

/** The platform dashboard's hostnames and origin, or null when this build has no dashboard. */
export function getPlatformEntry(): PlatformEntry | null {
  return PLATFORM;
}

// ── rows -> entries ───────────────────────────────────────────────────────────────────────────────────────────

interface TenantRow {
  id: string;
  slug: string | null;
  name: string;
  site_type: SiteType;
  plan: string;
  status: TenantStatus;
  cache_version: number;
  budget_state: BudgetState;
  shard: string;
  currency: string;
  theme_id: string;
  canonical_origin: string;
  created_at: string;
}
interface HostRow {
  tenant_id: string;
  hostname: string;
}

const TENANT_COLUMNS =
  't.id, t.slug, t.name, t.site_type, t.plan, t.status, t.cache_version, t.budget_state, t.shard, t.currency, t.theme_id, t.canonical_origin, t.created_at';

export function toEntry(row: TenantRow, hostnames: string[]): TenantEntry {
  if (!SHARD.test(row.shard)) throw new Error(`Tenant "${row.id}" has an invalid shard "${row.shard}".`);
  return {
    id: row.id,
    slug: row.id,
    urlSlug: row.slug ?? row.id,
    name: row.name,
    siteType: row.site_type,
    plan: row.plan,
    status: row.status,
    cacheVersion: row.cache_version,
    budgetState: row.budget_state,
    shard: row.shard,
    hostnames,
    primaryHostname: hostnames[0] ?? '',
    canonicalOrigin: row.canonical_origin,
    currency: row.currency,
    themeId: row.theme_id,
    createdAt: row.created_at,
  };
}

// ── lookups (cached per isolate) ──────────────────────────────────────────────────────────────────────────────

interface Cached<T> {
  expires: number;
  value: T;
}
const hostCache = new Map<string, Cached<TenantEntry | null>>();
let listCache: Cached<TenantEntry[]> | undefined;

/** Forget every cached lookup in this isolate. Called after the registry is written. */
export function invalidateRegistryCache(): void {
  hostCache.clear();
  slugCache.clear();
  listCache = undefined;
}

async function lookupHost(db: PlatformDb, host: string): Promise<TenantEntry | null> {
  const [tenantResult, hostResult] = await db.batch<TenantRow & HostRow>([
    db
      .prepare(
        `SELECT ${TENANT_COLUMNS}
           FROM tenant_hostnames h JOIN tenants t ON t.id = h.tenant_id
          WHERE h.hostname = ?1 AND t.status = 'active'`,
      )
      .bind(host),
    db
      .prepare(
        `SELECT tenant_id, hostname FROM tenant_hostnames
          WHERE tenant_id = (SELECT tenant_id FROM tenant_hostnames WHERE hostname = ?1)
          ORDER BY is_primary DESC, hostname`,
      )
      .bind(host),
  ]);
  const row = tenantResult.results?.[0];
  if (!row) return null;
  return toEntry(
    row,
    (hostResult.results ?? []).map((h) => h.hostname),
  );
}

export type ResolvedHost = { kind: 'store'; tenant: TenantEntry } | { kind: 'platform' };

/**
 * What this Host header is: an active store (hostname -> tenant_hostnames -> tenants), the platform dashboard, or
 * unknown (null). The platform host and the cache answer without touching D1.
 */
export async function resolveHost(hostHeader: string | null | undefined, db: PlatformDb): Promise<ResolvedHost | null> {
  const host = normalizeHost(hostHeader);
  if (!host) return null;
  if (PLATFORM_HOSTS.has(host)) return { kind: 'platform' };

  const hit = hostCache.get(host);
  if (hit && hit.expires > Date.now()) return hit.value ? { kind: 'store', tenant: hit.value } : null;

  // A hostname that cannot exist never reaches D1 (and cannot fill the cache with junk keys).
  if (!isValidHostname(host)) return null;

  const tenant = await lookupHost(db, host);
  if (hostCache.size >= MAX_CACHED_HOSTS) {
    const now = Date.now();
    for (const [k, v] of hostCache) if (v.expires <= now) hostCache.delete(k);
    if (hostCache.size >= MAX_CACHED_HOSTS) hostCache.clear();
  }
  hostCache.set(host, { expires: Date.now() + CACHE_TTL_MS, value: tenant });
  return tenant ? { kind: 'store', tenant } : null;
}

/** The active tenant that owns this Host header, or null (the platform host is not a tenant). */
export async function resolveTenant(hostHeader: string | null | undefined, db: PlatformDb): Promise<TenantEntry | null> {
  const r = await resolveHost(hostHeader, db);
  return r?.kind === 'store' ? r.tenant : null;
}

// ── path mode: slug -> tenant ─────────────────────────────────────────────────────────────────────────────────

/** A slug names an active store, used to name one (answer with a 301 to `movedTo`), or names nothing (null). */
export type ResolvedSlug = { tenant: TenantEntry } | { movedTo: string } | null;

const slugCache = new Map<string, Cached<ResolvedSlug>>();
const URL_SLUG = /^[a-z0-9-]{3,40}$/;

async function lookupSlug(db: PlatformDb, slug: string): Promise<ResolvedSlug> {
  const [tenantResult, hostResult, historyResult] = await db.batch<TenantRow & HostRow & { current: string }>([
    db.prepare(`SELECT ${TENANT_COLUMNS} FROM tenants t WHERE t.slug = ?1 AND t.status = 'active'`).bind(slug),
    db
      .prepare(
        `SELECT tenant_id, hostname FROM tenant_hostnames
          WHERE tenant_id = (SELECT id FROM tenants WHERE slug = ?1)
          ORDER BY is_primary DESC, hostname`,
      )
      .bind(slug),
    db
      .prepare(
        `SELECT t.slug AS current
           FROM tenant_slug_history h JOIN tenants t ON t.id = h.tenant_id
          WHERE h.old_slug = ?1 AND h.expires_at > datetime('now') AND t.status = 'active'`,
      )
      .bind(slug),
  ]);
  const row = tenantResult.results?.[0];
  if (row) return { tenant: toEntry(row, (hostResult.results ?? []).map((h) => h.hostname)) };
  const moved = historyResult.results?.[0]?.current;
  return moved ? { movedTo: moved } : null;
}

/**
 * The active store called `slug` (path mode: /s/<slug>), where a renamed store went, or null. Cached per isolate
 * like host lookups, "no such store" included, and a string that cannot be a slug never reaches D1.
 */
export async function resolveSlug(slug: string | null | undefined, db: PlatformDb): Promise<ResolvedSlug> {
  if (!slug || !URL_SLUG.test(slug)) return null;
  const hit = slugCache.get(slug);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await lookupSlug(db, slug);
  if (slugCache.size >= MAX_CACHED_HOSTS) slugCache.clear();
  slugCache.set(slug, { expires: Date.now() + CACHE_TTL_MS, value });
  return value;
}

/** The active tenant with this id, or null. Reads the cached registry list. */
export async function activeTenantById(id: string | null | undefined, db: PlatformDb): Promise<TenantEntry | null> {
  if (!id) return null;
  return (await activeTenants(db)).find((t) => t.id === id) ?? null;
}

/** Every tenant in the registry, any status (the platform dashboard's list). Cached like host lookups. */
export async function listTenants(db: PlatformDb): Promise<readonly TenantEntry[]> {
  if (listCache && listCache.expires > Date.now()) return listCache.value;
  const [tenants, hosts] = await db.batch<TenantRow & HostRow>([
    db.prepare(`SELECT ${TENANT_COLUMNS} FROM tenants t ORDER BY t.created_at, t.id`),
    db.prepare('SELECT tenant_id, hostname FROM tenant_hostnames ORDER BY tenant_id, is_primary DESC, hostname'),
  ]);
  const byTenant = new Map<string, string[]>();
  for (const h of hosts.results ?? []) byTenant.set(h.tenant_id, [...(byTenant.get(h.tenant_id) ?? []), h.hostname]);
  const value = (tenants.results ?? []).map((row) => toEntry(row, byTenant.get(row.id) ?? []));
  listCache = { expires: Date.now() + CACHE_TTL_MS, value };
  return value;
}

/** Tenants that serve traffic and get cron sweeps. */
export async function activeTenants(db: PlatformDb): Promise<readonly TenantEntry[]> {
  return (await listTenants(db)).filter((t) => t.status === 'active');
}

// ── dev-only instrumentation ────────────────────────────────────────────────────────────────────────────────
// Counters live in module memory (one Worker isolate). They only move when BENCH_ENABLED=1 (gitignored
// .dev.vars), so a deployed Worker gets the raw binding and pays nothing.

/** Calls that touched each tenant's D1 (prepare / batch / exec / dump), by tenant id. */
export const dbCalls: Record<string, number> = {};
/** Completed cron sweeps, by tenant id. */
export const cronRuns: Record<string, number> = {};

const COUNTED = new Set<PropertyKey>(['prepare', 'batch', 'exec', 'dump']);
const wrapped = new Map<string, D1Database>();
const durable = new Map<string, D1Database>();

function counting(db: D1Database, label: string): D1Database {
  return new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (COUNTED.has(prop)) {
        return (...args: unknown[]) => {
          dbCalls[label] = (dbCalls[label] ?? 0) + 1;
          return value.apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
}

// ── legacy single-store binding trap (dev only) ─────────────────────────────────────────────────────────────────
// There is no shared `DB` binding in wrangler.jsonc, so a missed conversion would read `undefined` and crash. The
// ban check (tools/check-no-legacy-db.mjs) is the build-time guard; under BENCH_ENABLED=1 this is the runtime one:
// `env.DB` becomes a getter that counts the read and throws. Nothing is installed when BENCH_ENABLED is unset.
export const legacy = { reads: 0, trapInstalled: false, trapError: '' };

function installLegacyTrap(env: object): void {
  if (legacy.trapInstalled || legacy.trapError) return;
  try {
    Object.defineProperty(env, 'DB', {
      configurable: true,
      enumerable: false,
      get() {
        legacy.reads += 1;
        throw new Error('The legacy env.DB binding was read. Use tenantDb() (src/features/tenant/context.ts).');
      },
    });
    legacy.trapInstalled = true;
  } catch (err) {
    legacy.trapError = err instanceof Error ? err.message : String(err);
  }
}

/** Install the dev-only instrumentation once per isolate (a no-op unless BENCH_ENABLED=1). */
export function ensureDevInstrumentation(env: { BENCH_ENABLED?: string } & object): void {
  if (env.BENCH_ENABLED === '1') installLegacyTrap(env);
}

/** NEGATIVE CONTROL for the trap: reads env.DB on purpose. Only the dev-only legacy-probe route (src/dev-routes) calls it. */
export function probeLegacyDb(env: object): { threw: boolean; message: string; reads: number } {
  try {
    void (env as { DB?: unknown }).DB;
    return { threw: false, message: 'env.DB was readable (no trap)', reads: legacy.reads };
  } catch (err) {
    return { threw: true, message: err instanceof Error ? err.message : String(err), reads: legacy.reads };
  }
}

type PoolEnv = { BENCH_ENABLED?: string } & Record<string, unknown>;

/**
 * The D1 binding named by a shard. Only context.ts calls this: application code gets its database from tenantDb()
 * and platformDb(). Counted per `label` when BENCH_ENABLED=1, otherwise the raw binding.
 */
export function poolDatabase(shard: string, label: string, env: PoolEnv): D1Database {
  if (!SHARD.test(shard)) throw new Error(`Invalid shard "${shard}": expected a D1 binding name like DB_POOL.`);
  const raw = env[shard] as D1Database | undefined;
  if (!raw || typeof raw.prepare !== 'function') {
    throw new Error(`D1 binding ${shard} is missing from wrangler.jsonc`);
  }
  let base = durable.get(shard);
  if (!base) {
    base = withBusyRetry(raw);
    durable.set(shard, base);
  }
  if (env.BENCH_ENABLED !== '1') return base;
  const key = `${shard}:${label}`;
  let db = wrapped.get(key);
  if (!db) {
    db = counting(base, label);
    wrapped.set(key, db);
  }
  return db;
}

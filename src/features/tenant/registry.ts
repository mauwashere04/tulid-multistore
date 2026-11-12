import type { D1Database } from '@cloudflare/workers-types';
import { env } from 'cloudflare:workers';
import registryJson from './tenants.json';

/**
 * The tenant registry. One entry per store: the hostnames it is served on, the D1 binding that holds its data,
 * its public origin, its currency and its theme. Resolving a tenant is a lookup in this bundled file, so it costs
 * no I/O and an unknown host never reaches any database. The file holds no secrets.
 *
 * Adding a store means an entry in tenants.json plus a `d1_databases` binding in wrangler.jsonc
 * (scripts/add-store.mjs does both for local development).
 */
export type TenantStatus = 'active' | 'suspended' | 'provisioning';

export interface TenantEntry {
  /** Short stable id: lowercase letters, digits and dashes. Used in R2 keys (t/<slug>/), logs and counters. */
  slug: string;
  /** Lowercase hostnames without port. */
  hostnames: string[];
  /** Name of the D1 binding in wrangler.jsonc, e.g. DB_ALPHA. */
  dbBinding: string;
  /** Public origin used for absolute URLs and emails, e.g. https://shop.example.com. No path. */
  canonicalOrigin: string;
  /** ISO 4217 code, lowercase. One currency per store. */
  currency: string;
  /** The store's default theme id (a package under src/themes). Every theme is compiled into the Worker and chosen
   *  per request; a store's live theme install (database) overrides this once it has one. Unknown ids fall back to
   *  the default theme. */
  themeId: string;
  status: TenantStatus;
  /** ISO date the store was created (shown on the platform dashboard). */
  createdAt?: string;
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const BINDING = /^DB_[A-Z0-9_]+$/;
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const STATUSES: readonly TenantStatus[] = ['active', 'suspended', 'provisioning'];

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

function fail(index: number, message: string): never {
  throw new Error(`tenants.json entry ${index}: ${message}`);
}

/** Validate the registry file contents. Pure: used at startup, by the dashboard and by tests. */
export function parseRegistry(input: unknown): TenantEntry[] {
  const list = (input as { tenants?: unknown } | null)?.tenants;
  if (!Array.isArray(list)) throw new Error('tenants.json must be { "tenants": [...] }');
  const slugs = new Set<string>();
  const hosts = new Set<string>();
  const bindings = new Set<string>();
  return list.map((raw: Record<string, unknown>, i) => {
    const slug = String(raw.slug ?? '');
    if (!SLUG.test(slug)) fail(i, `bad slug "${slug}"`);
    if (slugs.has(slug)) fail(i, `duplicate slug "${slug}"`);
    slugs.add(slug);

    const hostnames = Array.isArray(raw.hostnames) ? raw.hostnames.map((h) => String(h)) : [];
    if (hostnames.length === 0) fail(i, 'needs at least one hostname');
    for (const h of hostnames) {
      if (h !== normalizeHost(h) || !HOSTNAME.test(h)) fail(i, `bad hostname "${h}" (lowercase, no port)`);
      if (hosts.has(h)) fail(i, `hostname "${h}" is used by two tenants`);
      hosts.add(h);
    }

    const dbBinding = String(raw.dbBinding ?? '');
    if (!BINDING.test(dbBinding)) fail(i, `bad dbBinding "${dbBinding}" (DB_UPPER_CASE)`);
    if (bindings.has(dbBinding)) fail(i, `binding "${dbBinding}" is used by two tenants`);
    bindings.add(dbBinding);

    let canonicalOrigin = String(raw.canonicalOrigin ?? '');
    try {
      const u = new URL(canonicalOrigin);
      if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) throw new Error('has a path');
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopbackHost(u.hostname))) throw new Error('needs https');
      canonicalOrigin = u.origin;
    } catch (e) {
      fail(i, `bad canonicalOrigin "${canonicalOrigin}" (${(e as Error).message}; https origin, http only for localhost)`);
    }

    const currency = String(raw.currency ?? '').toLowerCase();
    try {
      new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() });
    } catch {
      fail(i, `bad currency "${currency}"`);
    }

    const themeId = String(raw.themeId ?? '');
    if (!/^[a-z0-9-]+$/.test(themeId)) fail(i, `bad themeId "${themeId}"`);

    const status = String(raw.status ?? '') as TenantStatus;
    if (!STATUSES.includes(status)) fail(i, `bad status "${status}"`);

    const entry: TenantEntry = { slug, hostnames, dbBinding, canonicalOrigin, currency, themeId, status };
    if (raw.createdAt !== undefined) {
      const created = String(raw.createdAt);
      if (Number.isNaN(Date.parse(created))) fail(i, `bad createdAt "${created}"`);
      entry.createdAt = created;
    }
    return entry;
  });
}

/**
 * The platform dashboard's own hostnames: a NON-STORE entry. It has no database and no theme; it only serves the
 * operator pages under /platform. Optional in the file (a build without a dashboard simply omits it).
 */
export interface PlatformEntry {
  hostnames: string[];
  canonicalOrigin: string;
}

function parsePlatform(input: unknown, taken: Set<string>): PlatformEntry | null {
  const raw = (input as { platform?: Record<string, unknown> } | null)?.platform;
  if (!raw) return null;
  const hostnames = Array.isArray(raw.hostnames) ? raw.hostnames.map((h) => String(h)) : [];
  if (hostnames.length === 0) throw new Error('tenants.json platform: needs at least one hostname');
  for (const h of hostnames) {
    if (h !== normalizeHost(h) || !HOSTNAME.test(h)) throw new Error(`tenants.json platform: bad hostname "${h}"`);
    if (taken.has(h)) throw new Error(`tenants.json platform: hostname "${h}" is also used by a store`);
  }
  const u = new URL(String(raw.canonicalOrigin ?? ''));
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopbackHost(u.hostname))) {
    throw new Error('tenants.json platform: canonicalOrigin needs https (http only for localhost)');
  }
  return { hostnames, canonicalOrigin: u.origin };
}

export interface Registry {
  platform: PlatformEntry | null;
  tenants: readonly TenantEntry[];
  byHost: ReadonlyMap<string, TenantEntry>;
  platformHosts: ReadonlySet<string>;
}

/** Validate a whole registry document (stores and the optional platform entry). Pure. */
export function buildRegistry(input: unknown): Registry {
  const tenants = parseRegistry(input);
  const taken = new Set(tenants.flatMap((t) => t.hostnames));
  const platform = parsePlatform(input, taken);
  return {
    platform,
    tenants,
    byHost: new Map(tenants.filter((t) => t.status === 'active').flatMap((t) => t.hostnames.map((h) => [h, t] as const))),
    platformHosts: new Set(platform?.hostnames ?? []),
  };
}

/** Every store in the bundled file, validated at startup. Tools and tests read this; requests use getRegistry(). */
export const TENANTS: readonly TenantEntry[] = parseRegistry(registryJson);

let cachedRegistry: Registry | undefined;

/**
 * The registry this isolate serves. Normally the bundled tenants.json. When the Worker has a `TENANTS_JSON` text
 * binding (set by the platform's redeploy step, in the same API call that adds the new store's D1 binding) that
 * document wins, so adding a store needs no rebuild. Parsed once per isolate; a malformed value fails every request
 * loudly rather than serving the wrong store.
 */
export function getRegistry(): Registry {
  if (!cachedRegistry) {
    const fromEnv = (env as unknown as { TENANTS_JSON?: string }).TENANTS_JSON;
    cachedRegistry = buildRegistry(fromEnv ? JSON.parse(fromEnv) : registryJson);
  }
  return cachedRegistry;
}

export type ResolvedHost = { kind: 'store'; tenant: TenantEntry } | { kind: 'platform' };

/** What this Host header is: an active store, the platform dashboard, or unknown (null). Pure lookup, no I/O. */
export function resolveHost(hostHeader: string | null | undefined): ResolvedHost | null {
  const host = normalizeHost(hostHeader);
  const reg = getRegistry();
  const tenant = reg.byHost.get(host);
  if (tenant) return { kind: 'store', tenant };
  if (reg.platformHosts.has(host)) return { kind: 'platform' };
  return null;
}

/** The active tenant that owns this Host header, or null (the platform host is not a tenant). */
export function resolveTenant(hostHeader: string | null | undefined): TenantEntry | null {
  const r = resolveHost(hostHeader);
  return r?.kind === 'store' ? r.tenant : null;
}

/** Tenants that serve traffic and get cron sweeps. */
export function activeTenants(): readonly TenantEntry[] {
  return getRegistry().tenants.filter((t) => t.status === 'active');
}

// ── dev-only instrumentation ────────────────────────────────────────────────────────────────────────────────
// Counters live in module memory (one Worker isolate). They only move when BENCH_ENABLED=1 (gitignored
// .dev.vars), so a deployed Worker gets the raw binding and pays nothing.

/** Calls that touched each tenant's D1 (prepare / batch / exec / dump), by slug. */
export const dbCalls: Record<string, number> = {};
/** Completed cron sweeps, by slug. */
export const cronRuns: Record<string, number> = {};

const COUNTED = new Set<PropertyKey>(['prepare', 'batch', 'exec', 'dump']);
const wrapped = new Map<string, D1Database>();

function counting(db: D1Database, slug: string): D1Database {
  return new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (COUNTED.has(prop)) {
        return (...args: unknown[]) => {
          dbCalls[slug] = (dbCalls[slug] ?? 0) + 1;
          return value.apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
}

// ── legacy single-store binding trap (dev only) ─────────────────────────────────────────────────────────────────
// The shared `DB` binding is gone from wrangler.jsonc, so a missed conversion would read `undefined` and crash. The
// ban check (tools/check-no-legacy-db.mjs) is the build-time guard; under BENCH_ENABLED=1 this is the runtime one:
// `env.DB` becomes a getter that counts the read and throws, so tools/isolation-check.mjs can assert the count is 0
// after a whole run. Nothing is installed when BENCH_ENABLED is unset.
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

type TenantEnv = { BENCH_ENABLED?: string } & Record<string, unknown>;

/** The D1 for a tenant. Counted when BENCH_ENABLED=1, otherwise the raw binding. */
export function tenantDatabase(tenant: TenantEntry, env: TenantEnv): D1Database {
  const raw = env[tenant.dbBinding] as D1Database | undefined;
  if (!raw) {
    throw new Error(`D1 binding ${tenant.dbBinding} for tenant "${tenant.slug}" is missing from wrangler.jsonc`);
  }
  if (env.BENCH_ENABLED !== '1') return raw;
  let db = wrapped.get(tenant.slug);
  if (!db) {
    db = counting(raw, tenant.slug);
    wrapped.set(tenant.slug, db);
  }
  return db;
}

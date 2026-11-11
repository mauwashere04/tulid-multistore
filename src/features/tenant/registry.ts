import type { D1Database } from '@cloudflare/workers-types';

/**
 * M0 spike: the tenant registry. One entry per store: the hostname it is served on and the D1 binding that
 * holds its data. The hostname-to-binding map is code, not a database, so resolving a tenant costs no I/O and an
 * unknown host never reaches any database.
 *
 * Adding a store means adding an entry here plus a `d1_databases` binding in wrangler.jsonc. (M1 decides whether
 * this stays a file or moves to something generated at deploy time.)
 */
export type TenantBinding = 'DB_ALPHA' | 'DB_BETA';

export interface TenantEntry {
  /** Short stable id, used in logs and counters. */
  id: string;
  /** Lowercase hostname without port. */
  host: string;
  /** Name of the D1 binding in wrangler.jsonc. */
  binding: TenantBinding;
}

export const TENANTS: readonly TenantEntry[] = [
  { id: 'alpha', host: 'alpha.localhost', binding: 'DB_ALPHA' },
  { id: 'beta', host: 'beta.localhost', binding: 'DB_BETA' },
];

const BY_HOST: ReadonlyMap<string, TenantEntry> = new Map(TENANTS.map((t) => [t.host, t]));

/** Lowercase, drop the port and a trailing dot. Returns '' for a missing header. */
export function normalizeHost(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

/** The tenant that owns this Host header, or null. Pure: no I/O. */
export function resolveTenant(hostHeader: string | null | undefined): TenantEntry | null {
  return BY_HOST.get(normalizeHost(hostHeader)) ?? null;
}

/** localhost, *.localhost and 127.0.0.1 only. Used to keep dev-only routes off real hostnames. */
export function isLoopbackHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  return h === 'localhost' || h === '127.0.0.1' || h.endsWith('.localhost');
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

function counting(db: D1Database, id: string): D1Database {
  return new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (COUNTED.has(prop)) {
        return (...args: unknown[]) => {
          dbCalls[id] = (dbCalls[id] ?? 0) + 1;
          return value.apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
}

type TenantEnv = { BENCH_ENABLED?: string } & Record<TenantBinding, D1Database>;

/** The D1 for a tenant. Counted when BENCH_ENABLED=1, otherwise the raw binding. */
export function tenantDatabase(tenant: TenantEntry, env: TenantEnv): D1Database {
  const raw = env[tenant.binding];
  if (env.BENCH_ENABLED !== '1') return raw;
  let db = wrapped.get(tenant.id);
  if (!db) {
    db = counting(raw, tenant.id);
    wrapped.set(tenant.id, db);
  }
  return db;
}

/** The request's tenant DB. Throws instead of falling back to env.DB, so a missed conversion is loud. */
export function requireTenantDb(locals: { tenantDb?: D1Database }): D1Database {
  if (!locals.tenantDb) throw new Error('No tenant database on this request (tenant middleware did not run).');
  return locals.tenantDb;
}

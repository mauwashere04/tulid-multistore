import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from 'cloudflare:workers';
import { DEFAULT_SHARD, poolDatabase, type TenantEntry } from './registry';
import { PlatformDb, TenantDb } from './tenantDb';
import { storesForAdminEmail } from './adminDirectory';

/**
 * The per-request tenant. The middleware (and the cron loop) run all work inside `runWithTenant`, and everything
 * below it reads its data through `tenantDb()`. AsyncLocalStorage keeps concurrent requests in the same isolate
 * apart, which a module-level "current tenant" variable cannot. There is no shared `env.DB` binding and application
 * code never touches `env.DB_POOL`; src/ is checked for both by tools/check-no-legacy-db.mjs.
 *
 * tenantDb() and platformDb() are the only two ways to reach the pooled database:
 *   tenantDb()        every statement is scoped to one tenant (see tenantDb.ts and scope.ts)
 *   tenantDb(tenant)  the same for an explicit tenant, e.g. platform code acting on one store
 *   platformDb()      the tenant registry, and nothing else
 */
interface TenantScope {
  tenant: TenantEntry;
  db: TenantDb;
}

const scope = new AsyncLocalStorage<TenantScope>();
const poolEnv = () => env as unknown as Record<string, unknown>;

const open = (t: Pick<TenantEntry, 'id' | 'shard'>) => new TenantDb(poolDatabase(t.shard, t.id, poolEnv()), t.id);

/** Run `fn` (and every async continuation it starts) as `tenant`. */
export function runWithTenant<T>(tenant: TenantEntry, fn: () => T): T {
  return scope.run({ tenant, db: open(tenant) }, fn);
}

/** The current tenant, or null outside a tenant scope (e.g. a request to an unknown host). */
export function tryCurrentTenant(): TenantEntry | null {
  return scope.getStore()?.tenant ?? null;
}

/** The current tenant. Throws outside a tenant scope. */
export function currentTenant(): TenantEntry {
  const store = scope.getStore();
  if (!store) throw new Error('No tenant in scope: this code ran outside runWithTenant().');
  return store.tenant;
}

/**
 * The tenant-scoped database: for `tenant` when one is given, else for the current request's tenant (throws outside a
 * tenant scope, so a missed scope fails loudly). Statements must name their tenant with `:tenant`; see scope.ts.
 */
export function tenantDb(tenant?: Pick<TenantEntry, 'id' | 'shard'>): TenantDb {
  if (tenant) return open(tenant);
  const store = scope.getStore();
  if (!store) throw new Error('No tenant in scope: tenantDb() was called outside runWithTenant().');
  return store.db;
}

/** The tenant registry (tenants, tenant_hostnames). For platform code; it reaches no tenant table. */
export function platformDb(): PlatformDb {
  return new PlatformDb(poolDatabase(DEFAULT_SHARD, 'platform', poolEnv()));
}

/** Store ids that an email administers (the platform sign-in page; see adminDirectory.ts). Never shown to a visitor. */
export function findStoresForAdminEmail(email: string): Promise<string[]> {
  return storesForAdminEmail(poolDatabase(DEFAULT_SHARD, 'platform', poolEnv()), email);
}

/** The current tenant's public origin (registry canonicalOrigin). */
export function canonicalOrigin(): string {
  return currentTenant().canonicalOrigin;
}

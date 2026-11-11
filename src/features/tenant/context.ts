import { AsyncLocalStorage } from 'node:async_hooks';
import type { D1Database } from '@cloudflare/workers-types';
import { env } from 'cloudflare:workers';
import { tenantDatabase, type TenantEntry } from './registry';

/**
 * The per-request tenant. The middleware (and the cron loop) run all work inside `runWithTenant`, and everything
 * below it reads its database through `tenantDb()`. AsyncLocalStorage keeps concurrent requests in the same isolate
 * apart, which a module-level "current tenant" variable cannot. The legacy single-store `env.DB` binding no longer
 * exists; src/ is checked for it by tools/check-no-legacy-db.mjs.
 */
interface TenantScope {
  tenant: TenantEntry;
  db: D1Database;
}

const scope = new AsyncLocalStorage<TenantScope>();

/** Run `fn` (and every async continuation it starts) as `tenant`. */
export function runWithTenant<T>(tenant: TenantEntry, fn: () => T): T {
  return scope.run({ tenant, db: tenantDatabase(tenant, env as unknown as Record<string, unknown>) }, fn);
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

/** The current tenant's D1. Throws outside a tenant scope, so a missed scope fails loudly. */
export function tenantDb(): D1Database {
  const store = scope.getStore();
  if (!store) throw new Error('No tenant in scope: tenantDb() was called outside runWithTenant().');
  return store.db;
}

/** The current tenant's public origin (registry canonicalOrigin). */
export function canonicalOrigin(): string {
  return currentTenant().canonicalOrigin;
}

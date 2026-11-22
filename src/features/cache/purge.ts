import { cache } from 'cloudflare:workers';
import { currentTenant } from '../tenant/context';
import { normalizeCacheTags, productCacheTags, tenantCacheTag } from './tags';

export interface CachePurger {
  purge(options: CachePurgeOptions): Promise<CachePurgeResult>;
}

function purgeFailure(
  mode: 'tags' | 'stock-tags' | 'everything',
  errors: CachePurgeError[] | unknown,
): void {
  console.error(
    JSON.stringify({
      event: 'workers_cache_purge_failed',
      mode,
      errors,
    }),
  );
}

/**
 * Invalidate low-frequency content mutations synchronously after their D1
 * write. Tags are this store's only. A failed purge is logged and retried once
 * against the same tags. It never falls back to purging every store.
 */
let warnedNoPurge = false;
/**
 * Local workerd (wrangler dev) has no `cache.purge`, so every admin save that purges used to answer 500 after it had
 * already written to D1. Workers Caching is off in this build (wrangler.jsonc `cache.enabled: false`), so there is
 * nothing to purge; skip with a one-time warning. Deployed Workers have the function and take the normal path.
 */
function purgeUnavailable(purger: CachePurger | undefined): boolean {
  if (typeof (purger as { purge?: unknown } | undefined)?.purge === 'function') return false;
  // Dev and local workerd have no shared cache. Stay quiet there. A production
  // runtime that is missing cache.purge still warns once.
  if (!warnedNoPurge && !import.meta.env.DEV) {
    warnedNoPurge = true;
    console.warn('cache.purge is not available in this runtime (local workerd); skipping cache purges.');
  }
  return true;
}

function scopedTags(tags: Iterable<string>, tenantId?: string): string[] {
  const raw = [...tags];
  if (raw.length === 0) return [];
  const id = tenantId ?? currentTenant().id;
  return normalizeCacheTags(raw.map((tag) => tenantCacheTag(id, tag)));
}

async function purgeOnce(purger: CachePurger, tags: string[]): Promise<boolean> {
  try {
    const result = await purger.purge({ tags });
    if (result.success) return true;
    purgeFailure('tags', result.errors);
  } catch (error) {
    purgeFailure('tags', error instanceof Error ? error.message : String(error));
  }
  return false;
}

export async function purgeCacheTags(
  tags: Iterable<string>,
  purger: CachePurger = cache,
  tenantId?: string,
): Promise<void> {
  const normalized = scopedTags(tags, tenantId);
  if (normalized.length === 0) return;
  if (purgeUnavailable(purger)) return;

  if (await purgeOnce(purger, normalized)) return;
  if (await purgeOnce(purger, normalized)) return;

  throw new Error('The data was saved, but the Workers cache could not be invalidated.');
}

export function purgeProductCache(
  productPublicIds: Iterable<string | null | undefined>,
  purger?: CachePurger,
  tenantId?: string,
): Promise<void> {
  return purgeCacheTags(productCacheTags(productPublicIds, tenantId), purger, tenantId);
}

/** Purge the owning Worker entrypoint's complete cache after a deployment. */
export async function purgeEntireCache(
  purger: CachePurger = cache,
): Promise<void> {
  if (purgeUnavailable(purger)) return;
  try {
    const result = await purger.purge({ purgeEverything: true });
    if (result.success) return;
    purgeFailure('everything', result.errors);
  } catch (error) {
    purgeFailure('everything', error instanceof Error ? error.message : String(error));
  }
  throw new Error('The Workers cache could not be purged.');
}

/**
 * Inventory transitions are checkout-frequency events. Purge only the narrow
 * product tags and never fall back to purge-everything: if Cloudflare rate
 * limits this best-effort request, the bounded shared TTL is the safety net.
 */
export async function purgeStockProductCache(
  productPublicIds: Iterable<string | null | undefined>,
  purger: CachePurger = cache,
  tenantId?: string,
): Promise<void> {
  const tags = productCacheTags(productPublicIds, tenantId);
  if (tags.length === 0) return;
  if (purgeUnavailable(purger)) return;

  try {
    const result = await purger.purge({ tags });
    if (result.success) return;
    purgeFailure('stock-tags', result.errors);
  } catch (error) {
    purgeFailure('stock-tags', error instanceof Error ? error.message : String(error));
  }
}

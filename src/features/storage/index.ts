import { env } from 'cloudflare:workers';
import { currentTenant } from '../tenant/context';
import type { StorageProvider } from './provider';
import { createR2Storage } from './r2';

export type { StorageProvider } from './provider';

/** R2 key prefix for the current store: every object lives under t/<slug>/. */
export function tenantStoragePrefix(slug: string): string {
  return `t/${slug}/`;
}

/** Returns the active storage provider (R2 today), scoped to the current store's prefix. */
export function getStorage(): StorageProvider {
  return createR2Storage(env.BUCKET, tenantStoragePrefix(currentTenant().slug));
}

/** Private deliverables, scoped to the current store. This bucket must never have r2.dev/custom-domain access. */
export function getFileStorage(): StorageProvider {
  return createR2Storage(env.FILES, tenantStoragePrefix(currentTenant().slug));
}

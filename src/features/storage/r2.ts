import type { R2Bucket } from '@cloudflare/workers-types';
import type { StorageProvider, StoredObject } from './provider';

/**
 * Reject keys that could climb out of a tenant prefix. R2 keys are literal strings (it does not normalise ".."),
 * so the prefix alone already separates stores; this is a second lock for the case where it ever does.
 */
function safeKey(key: string): string | null {
  if (!key || key.startsWith('/') || key.includes('\\') || key.includes('\0')) return null;
  if (key.split('/').some((part) => part === '..' || part === '.')) return null;
  return key;
}

/**
 * Cloudflare R2 adapter for the StorageProvider port.
 *
 * `prefix` namespaces every object (multi-tenant: "t/<slug>/"). Callers keep using store-relative keys such as
 * products/<uuid>.webp; the prefix is added here and never appears in D1 or in URLs, so one store cannot name
 * another store's object.
 */
export function createR2Storage(bucket: R2Bucket, prefix = ''): StorageProvider {
  return {
    async put(key: string, data: ArrayBuffer, contentType: string, options): Promise<void> {
      const safe = safeKey(key);
      if (!safe) throw new Error('Invalid storage key.');
      // Upload keys are unique per file (products/<uuid>.<ext>), so the object is
      // immutable — store a 1-year immutable Cache-Control so it caches optimally
      // whether served via the /images Worker route or an R2 custom domain (which
      // serves the object's own Cache-Control, not the route's).
      await bucket.put(prefix + safe, data, {
        httpMetadata: {
          contentType,
          cacheControl: options?.cacheControl ?? 'public, max-age=31536000, immutable',
        },
      });
    },

    async get(key: string): Promise<StoredObject | null> {
      const safe = safeKey(key);
      if (!safe) return null;
      const obj = await bucket.get(prefix + safe);
      if (!obj) return null;
      return {
        body: obj.body as unknown as ReadableStream,
        contentType: obj.httpMetadata?.contentType ?? 'application/octet-stream',
      };
    },

    async delete(key: string): Promise<void> {
      const safe = safeKey(key);
      if (!safe) return;
      await bucket.delete(prefix + safe);
    },
  };
}

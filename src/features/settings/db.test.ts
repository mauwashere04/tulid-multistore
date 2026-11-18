import { describe, it, expect } from 'vitest';
import type { TenantDb } from '../tenant/tenantDb';
import { getStoreSettings } from './db';

/** Minimal stand-in for the single `SELECT key, value FROM settings` read. */
function fakeDb(rows: Array<{ key: string; value: string }>): TenantDb {
  return {
    prepare: () => ({
      all: async () => ({ results: rows }),
    }),
  } as unknown as TenantDb;
}

describe('getStoreSettings — logo', () => {
  it('is null when unset, so the header falls back to the text store name', async () => {
    const settings = await getStoreSettings(fakeDb([]));
    expect(settings.logoImageKey).toBeNull();
  });

  it('returns the stored object key', async () => {
    const settings = await getStoreSettings(
      fakeDb([{ key: 'logo_image_key', value: 'media/logo.webp' }]),
    );
    expect(settings.logoImageKey).toBe('media/logo.webp');
  });

  it('reads legacy product-prefixed keys too, since any media item can be the logo', async () => {
    const settings = await getStoreSettings(
      fakeDb([{ key: 'logo_image_key', value: 'products/old-mark.png' }]),
    );
    expect(settings.logoImageKey).toBe('products/old-mark.png');
  });

  it('does not disturb the other overlay settings', async () => {
    const settings = await getStoreSettings(
      fakeDb([
        { key: 'logo_image_key', value: 'media/logo.webp' },
        { key: 'store_name', value: 'Test Shop' },
        { key: 'cart_enabled', value: '0' },
      ]),
    );
    expect(settings.storeName).toBe('Test Shop');
    expect(settings.cartEnabled).toBe(false);
    expect(settings.logoImageKey).toBe('media/logo.webp');
  });
});

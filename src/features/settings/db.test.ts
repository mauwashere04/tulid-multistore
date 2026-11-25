import { describe, it, expect } from 'vitest';
import type { TenantDb } from '../tenant/tenantDb';
import { getStoreSettings, parseStoreSettings, setSetting } from './db';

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

/** In-memory settings rows: INSERT … ON CONFLICT upserts, DELETE removes (bind order: key, value). */
function memoryDb(rows: Map<string, string>): TenantDb {
  const prepare = (sql: string) => {
    let args: string[] = [];
    const statement = Object.create(null);
    Object.assign(statement, {
      bind: (...values: string[]) => {
        args = values;
        return statement;
      },
      run: async () => {
        if (sql.startsWith('DELETE')) rows.delete(args[0]);
        else rows.set(args[0], args[1]);
        return { success: true };
      },
    });
    return statement;
  };
  return Object.assign(Object.create(null), { prepare });
}

describe('setSetting / parseStoreSettings — head code', () => {
  it('round-trips the snippet, and an empty value deletes the key', async () => {
    const rows = new Map<string, string>();
    const db = memoryDb(rows);
    const rowList = () => [...rows].map(([key, value]) => ({ key, value }));
    expect(parseStoreSettings(rowList()).headCode).toBe('');

    const snippet = "<script>gtag('config','G-TEST123');</script>";
    await setSetting(db, 'head_code', snippet);
    expect(parseStoreSettings(rowList()).headCode).toBe(snippet);

    await setSetting(db, 'head_code', '');
    expect(rows.has('head_code')).toBe(false);
    expect(parseStoreSettings(rowList()).headCode).toBe('');
  });
});

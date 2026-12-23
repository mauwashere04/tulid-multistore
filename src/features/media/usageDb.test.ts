import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { deleteMediaRecord } from './db';
import { isUnused, mediaUsageForIds, usageLinks } from './usage';

/**
 * The media grid and /app/api/media report `inUse` from mediaUsageForIds(). A file used only by a DRAFT theme install
 * (a hero banner not yet published) or only by a product's gallery used to read as unused, so the grid offered Delete
 * and a later publish would have pointed the live store at a missing file.
 */
let pool: Awaited<ReturnType<typeof openPoolDb>>;
let db: TenantDb;

beforeAll(async () => {
  pool = await openPoolDb();
  db = new TenantDb(pool.d1, 'alpha');
});
afterAll(async () => {
  await pool?.dispose();
});

async function addMedia(key: string): Promise<number> {
  await db
    .prepare("INSERT INTO media (tenant_id, image_key, original_name, mime_type) VALUES (:tenant, ?1, ?1, 'image/webp')")
    .bind(key)
    .run();
  const row = await db.prepare('SELECT id FROM media WHERE tenant_id = :tenant AND image_key = ?1').bind(key).first<{ id: number }>();
  return row!.id;
}

async function addInstall(id: string, role: 'live' | 'draft', settings: object, sections: object[]) {
  await db
    .prepare(
      `INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json)
       VALUES (:tenant, ?1, 'essentials', '1', ?2, ?3, ?4, ?5)`,
    )
    .bind(id, `Theme ${id}`, role, JSON.stringify(settings), JSON.stringify(sections))
    .run();
}

describe('media usage', () => {
  it('reports an image used by a DRAFT theme install (hero section) as in use, and refuses to delete it', async () => {
    const id = await addMedia('media/hero-draft.webp');
    await addInstall('draft1', 'draft', {}, [{ id: 's1', type: 'hero', settings: { image: 'media/hero-draft.webp' } }]);

    const usage = (await mediaUsageForIds(db, [id])).get(id)!;
    expect(isUnused(usage)).toBe(false);
    expect(usage.themes).toEqual([{ id: 'draft1', name: 'Theme draft1', role: 'draft' }]);
    expect(usageLinks(usage)[0]).toMatchObject({ kind: 'theme', label: 'Theme draft1 (draft theme)' });
    expect(await deleteMediaRecord(db, id)).toBeNull();
  });

  it('reports an image used by theme-wide settings (logo-like) of the live install', async () => {
    const id = await addMedia('media/theme-setting.webp');
    await addInstall('live1', 'live', { logo: 'media/theme-setting.webp' }, []);
    expect(isUnused((await mediaUsageForIds(db, [id])).get(id)!)).toBe(false);
  });

  it('does not confuse one key with another that merely contains it', async () => {
    const id = await addMedia('media/a.webp');
    await addMedia('media/ba.webp');
    await addInstall('draft2', 'draft', {}, [{ id: 's1', type: 'hero', settings: { image: 'media/ba.webp' } }]);
    expect(isUnused((await mediaUsageForIds(db, [id])).get(id)!)).toBe(true);
  });

  it('reports an image only in a product gallery as in use', async () => {
    const id = await addMedia('media/gallery-only.webp');
    await db
      .prepare("INSERT INTO products (tenant_id, id, name, price_cents) VALUES (:tenant, 501, 'Mug', 1000)")
      .run();
    // Gallery row only: products.image_key stays null, which is the case a primary-image-only check would miss.
    await db
      .prepare("INSERT INTO product_images (tenant_id, product_id, image_key, position) VALUES (:tenant, 501, 'media/gallery-only.webp', 1)")
      .run();

    const usage = (await mediaUsageForIds(db, [id])).get(id)!;
    expect(isUnused(usage)).toBe(false);
    expect(usage.products.map((p) => p.name)).toEqual(['Mug']);
  });

  it('an unreferenced image stays unused and deletable', async () => {
    const id = await addMedia('media/free.webp');
    expect(isUnused((await mediaUsageForIds(db, [id])).get(id)!)).toBe(true);
    expect(await deleteMediaRecord(db, id)).toBe('media/free.webp');
  });
});

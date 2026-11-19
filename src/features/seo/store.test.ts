import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { getStoreSettings } from '../settings/db';
import { createMediaRecord, deleteMediaRecord } from '../media/db';
import { describeUsage, isUnused, mediaUsage, usageLinks } from '../media/usage';
import { DEFAULT_SEO, EMPTY_ITEM_SEO, type SeoSettings } from './seo';
import { checkItemShareImage, checkSeoImages, loadItemSeo, saveItemSeo, saveSeoSettings, type SeoItemKind } from './store';
import { loadSitemapLocs, robotsTxt, sitemapXml } from './crawl';

let pool: Awaited<ReturnType<typeof openPoolDb>>;
let alpha: TenantDb;
let beta: TenantDb;

beforeAll(async () => {
  pool = await openPoolDb();
  alpha = new TenantDb(pool.d1, 'alpha');
  beta = new TenantDb(pool.d1, 'beta');
});
afterAll(async () => {
  await pool?.dispose();
});
beforeEach(async () => {
  // Raw handle: test setup only.
  for (const table of ['settings', 'products', 'categories', 'pages', 'media']) {
    await pool.d1.prepare(`DELETE FROM ${table}`).run();
  }
});

const media = (db: TenantDb, key: string, o: { mime?: string; width?: number | null; height?: number | null } = {}) =>
  createMediaRecord(db, {
    image_key: key,
    original_name: key,
    mime_type: o.mime ?? 'image/png',
    size_bytes: 1000,
    width: o.width === undefined ? 1200 : o.width,
    height: o.height === undefined ? 630 : o.height,
  });

/** One item of each kind, returning its row id. */
const add = async (db: TenantDb, kind: SeoItemKind, slug: string, live = true): Promise<number> => {
  if (kind === 'product') await db.insert('products', { name: `Product ${slug}`, slug, price_cents: 100, active: live ? 1 : 0 });
  else if (kind === 'category') await db.insert('categories', { name: `Category ${slug}`, slug });
  else await db.insert('pages', { title: `Page ${slug}`, slug, published: live ? 1 : 0 });
  const table = kind === 'product' ? 'products' : kind === 'category' ? 'categories' : 'pages';
  return (await db.selectOne<{ id: number }>(table, { where: { slug } }))!.id;
};

const full: SeoSettings = {
  homeTitle: 'Alpha mugs',
  homeDescription: 'Alpha sells mugs.',
  titleFormat: '{store} - {page}',
  shareImageKey: 'media/alpha-share.png',
  faviconKey: 'media/alpha-fav.png',
  indexing: false,
};

describe('store settings', () => {
  it('start at the defaults and save and load every field', async () => {
    expect((await getStoreSettings(alpha)).seo).toEqual(DEFAULT_SEO);
    await media(alpha, 'media/alpha-share.png');
    await media(alpha, 'media/alpha-fav.png', { width: 64, height: 64 });
    expect(await saveSeoSettings(alpha, full)).toEqual([]);
    expect((await getStoreSettings(alpha)).seo).toEqual(full);
  });

  it("store A's settings are invisible to store B, and B's save does not touch A's", async () => {
    await media(alpha, 'media/alpha-share.png');
    await media(alpha, 'media/alpha-fav.png');
    await saveSeoSettings(alpha, full);
    expect((await getStoreSettings(beta)).seo).toEqual(DEFAULT_SEO);

    await saveSeoSettings(beta, { ...DEFAULT_SEO, homeTitle: 'Beta only', indexing: false });
    expect((await getStoreSettings(alpha)).seo).toEqual(full);
    expect((await getStoreSettings(beta)).seo).toMatchObject({ homeTitle: 'Beta only', indexing: false, shareImageKey: '' });

    const leaked = await alpha.prepare("SELECT value FROM settings WHERE tenant_id = :tenant AND key = 'seo_home_title'").first<{ value: string }>();
    expect(leaked?.value).toBe('Alpha mugs');
  });

  it('removes a field when it is cleared instead of leaving the old value behind', async () => {
    await media(alpha, 'media/alpha-share.png');
    await saveSeoSettings(alpha, { ...DEFAULT_SEO, homeTitle: 'T', shareImageKey: 'media/alpha-share.png' });
    await saveSeoSettings(alpha, DEFAULT_SEO);
    const rows = await pool.d1.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'seo_%'").first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  describe('images must be in THIS store\'s media library', () => {
    it('are refused when missing, and when only another store has them', async () => {
      await media(beta, 'media/beta-only.png');
      const check = await checkSeoImages(alpha, { shareImageKey: 'media/beta-only.png', faviconKey: 'media/none.png' });
      expect(check.errors.shareImage).toMatch(/media library/);
      expect(check.errors.favicon).toMatch(/media library/);
    });

    it('are not stored by the guarded write either, whatever the page checked before', async () => {
      await media(beta, 'media/beta-only.png');
      const gone = await saveSeoSettings(alpha, { ...DEFAULT_SEO, homeTitle: 'T', shareImageKey: 'media/beta-only.png', faviconKey: 'media/none.png' });
      expect(gone.sort()).toEqual(['favicon', 'shareImage']);
      const seo = (await getStoreSettings(alpha)).seo;
      expect(seo).toMatchObject({ homeTitle: 'T', shareImageKey: '', faviconKey: '' });
    });

    it('a favicon must be a PNG or ICO', async () => {
      await media(alpha, 'media/photo.jpg', { mime: 'image/jpeg', width: 64, height: 64 });
      await media(alpha, 'media/icon.png', { width: 64, height: 64 });
      expect((await checkSeoImages(alpha, { shareImageKey: '', faviconKey: 'media/photo.jpg' })).errors.favicon).toMatch(/PNG or ICO/);
      expect((await checkSeoImages(alpha, { shareImageKey: '', faviconKey: 'media/icon.png' })).errors).toEqual({});
    });

    it('warn, without blocking, when too small or not square', async () => {
      await media(alpha, 'media/small.png', { width: 500, height: 250 });
      await media(alpha, 'media/tiny-fav.png', { width: 32, height: 16 });
      const check = await checkSeoImages(alpha, { shareImageKey: 'media/small.png', faviconKey: 'media/tiny-fav.png' });
      expect(check.errors).toEqual({});
      expect(check.warnings.shareImage).toHaveLength(1);
      expect(check.warnings.favicon).toHaveLength(2);
      const fine = await media(alpha, 'media/fine.png', { width: 1200, height: 630 });
      expect(fine.width).toBe(1200);
      expect((await checkSeoImages(alpha, { shareImageKey: 'media/fine.png', faviconKey: '' })).warnings.shareImage).toEqual([]);
    });
  });
});

describe.each(['product', 'category', 'page'] as const)('per-item fields: %s', (kind) => {
  it('save, load, and clear', async () => {
    const id = await add(alpha, kind, 'item');
    await media(alpha, 'media/item.png');
    expect(await loadItemSeo(alpha, kind, id)).toEqual(EMPTY_ITEM_SEO);
    expect(await saveItemSeo(alpha, kind, id, { metaTitle: 'T', metaDescription: 'D', shareImageKey: 'media/item.png' })).toBe('ok');
    expect(await loadItemSeo(alpha, kind, id)).toEqual({ metaTitle: 'T', metaDescription: 'D', shareImageKey: 'media/item.png' });
    expect(await saveItemSeo(alpha, kind, id, EMPTY_ITEM_SEO)).toBe('ok');
    expect(await loadItemSeo(alpha, kind, id)).toEqual(EMPTY_ITEM_SEO);
  });

  it("store A cannot read or edit store B's item, and A's own is untouched by the attempt", async () => {
    const mine = await add(alpha, kind, 'mine');
    const theirs = await add(beta, kind, 'theirs');
    await media(alpha, 'media/a.png');
    await media(beta, 'media/b.png');
    await saveItemSeo(beta, kind, theirs, { metaTitle: 'Beta secret title', metaDescription: 'Beta secret', shareImageKey: 'media/b.png' });

    // Reading B's row id through A's handle finds nothing.
    expect(await loadItemSeo(alpha, kind, theirs)).toEqual(EMPTY_ITEM_SEO);
    // Writing it changes nothing, and says the item is not there.
    expect(await saveItemSeo(alpha, kind, theirs, { metaTitle: 'HACKED', metaDescription: '', shareImageKey: '' })).toBe('missing');
    expect(await loadItemSeo(beta, kind, theirs)).toEqual({ metaTitle: 'Beta secret title', metaDescription: 'Beta secret', shareImageKey: 'media/b.png' });
    // And the reverse.
    expect(await loadItemSeo(beta, kind, mine)).toEqual(EMPTY_ITEM_SEO);
    expect(await saveItemSeo(beta, kind, mine, { metaTitle: 'HACKED', metaDescription: '', shareImageKey: '' })).toBe('missing');
    expect(await loadItemSeo(alpha, kind, mine)).toEqual(EMPTY_ITEM_SEO);
  });

  it("refuses a share image that is not in this store's library, in the write itself", async () => {
    const id = await add(alpha, kind, 'item');
    await media(beta, 'media/beta-only.png');
    expect(await saveItemSeo(alpha, kind, id, { metaTitle: 'T', metaDescription: '', shareImageKey: 'media/beta-only.png' })).toBe('image');
    expect(await saveItemSeo(alpha, kind, id, { metaTitle: 'T', metaDescription: '', shareImageKey: 'media/nothing.png' })).toBe('image');
    expect(await loadItemSeo(alpha, kind, id)).toEqual(EMPTY_ITEM_SEO);
    expect((await checkItemShareImage(alpha, 'media/beta-only.png')).error).toMatch(/media library/);
    expect((await checkItemShareImage(alpha, '')).error).toBeNull();
  });
});

describe('sitemap', () => {
  const ORIGIN = 'https://alpha.example';

  async function seed() {
    for (const kind of ['product', 'category', 'page'] as const) {
      await add(alpha, kind, `alpha-live-${kind}`);
      await add(beta, kind, `beta-live-${kind}`);
    }
    await add(alpha, 'product', 'alpha-inactive-product', false);
    await add(alpha, 'page', 'alpha-draft-page', false);
    await add(beta, 'product', 'beta-inactive-product', false);
  }

  it('lists this store\'s live items and never another store\'s', async () => {
    await seed();
    const locs = await loadSitemapLocs(alpha, ORIGIN, null, true);
    expect(locs).toEqual([
      `${ORIGIN}/`,
      `${ORIGIN}/categories/alpha-live-category`,
      `${ORIGIN}/products/alpha-live-product`,
      `${ORIGIN}/pages/alpha-live-page`,
    ]);
    expect(locs.join('\n')).not.toContain('beta');
    const betaLocs = await loadSitemapLocs(beta, 'https://beta.example', null, true);
    expect(betaLocs.join('\n')).not.toContain('alpha');
    expect(betaLocs).toContain('https://beta.example/products/beta-live-product');
  });

  it('leaves out inactive products and draft pages', async () => {
    await seed();
    const joined = (await loadSitemapLocs(alpha, ORIGIN, null, true)).join('\n');
    expect(joined).not.toContain('inactive');
    expect(joined).not.toContain('draft');
  });

  it('never lists the admin, cart, checkout, account or other private paths', async () => {
    await seed();
    for (const loc of await loadSitemapLocs(alpha, ORIGIN, null, true)) {
      const path = new URL(loc).pathname;
      expect(path, loc).not.toMatch(/^\/(app|op|cart|checkout|account|order|pay|api|express|partials)(\/|$)/);
    }
  });

  it('is empty when indexing is off, and the document has no <url>', async () => {
    await seed();
    const locs = await loadSitemapLocs(alpha, ORIGIN, null, false);
    expect(locs).toEqual([]);
    expect(sitemapXml(locs)).not.toContain('<url>');
    expect(sitemapXml(locs)).toContain('<urlset');
  });

  it('points at /products when the home page is overridden', async () => {
    await seed();
    expect((await loadSitemapLocs(alpha, ORIGIN, 'page:3', true))[0]).toBe(`${ORIGIN}/products`);
  });

  it('is well-formed XML for a store with items', async () => {
    await seed();
    const xml = sitemapXml(await loadSitemapLocs(alpha, ORIGIN, null, true));
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml.match(/<url><loc>/g)).toHaveLength(4);
  });
});

describe('robots.txt', () => {
  it('lists the sitemap and keeps crawlers out of the admin and API when indexing is on', () => {
    const body = robotsTxt({ origin: 'https://alpha.example', indexing: true, adminPrefix: '/app' });
    expect(body).toContain('Allow: /');
    expect(body).toContain('Disallow: /app/');
    expect(body).toContain('Disallow: /api/');
    expect(body).toContain('Sitemap: https://alpha.example/sitemap.xml');
  });

  it('disallows everything, and names no sitemap, when indexing is off', () => {
    const body = robotsTxt({ origin: 'https://alpha.example', indexing: false, adminPrefix: '/app' });
    expect(body).toBe('User-agent: *\nDisallow: /\n');
    expect(body).not.toMatch(/Sitemap|Allow/);
  });
});

describe('the media library counts search and sharing uses (invariant 10)', () => {
  const holders: Array<[string, () => Promise<void>, () => Promise<void>, RegExp]> = [
    [
      'the default share image',
      () => saveSeoSettings(alpha, { ...DEFAULT_SEO, shareImageKey: 'media/held.png' }).then(() => undefined),
      () => saveSeoSettings(alpha, DEFAULT_SEO).then(() => undefined),
      /Default share image/,
    ],
    [
      'the favicon',
      () => saveSeoSettings(alpha, { ...DEFAULT_SEO, faviconKey: 'media/held.png' }).then(() => undefined),
      () => saveSeoSettings(alpha, DEFAULT_SEO).then(() => undefined),
      /Favicon/,
    ],
    ...(['product', 'category', 'page'] as const).map((kind): [string, () => Promise<void>, () => Promise<void>, RegExp] => {
      let id = 0;
      return [
        `a ${kind}'s share image`,
        async () => {
          id = await add(alpha, kind, 'holder');
          await saveItemSeo(alpha, kind, id, { metaTitle: '', metaDescription: '', shareImageKey: 'media/held.png' });
        },
        async () => {
          await saveItemSeo(alpha, kind, id, EMPTY_ITEM_SEO);
        },
        new RegExp(`${kind === 'product' ? 'Product' : kind === 'category' ? 'Category' : 'Page'} holder \\(share image\\)`),
      ];
    }),
  ];

  it.each(holders)('keeps the file while %s uses it, says where, and frees it afterwards', async (_name, hold, release, label) => {
    const m = await media(alpha, 'media/held.png');
    await hold();

    const usage = await mediaUsage(alpha, m.id);
    expect(usage.seo).toHaveLength(1);
    expect(isUnused(usage)).toBe(false);
    expect(describeUsage(usage)).toContain('search and sharing');
    expect(usageLinks(usage)[0]).toMatchObject({ kind: 'seo', label: expect.stringMatching(label) });
    expect(usageLinks(usage)[0].href).toMatch(/^\/app\/(seo|products\/|categories\/|pages\/)/);
    expect(await deleteMediaRecord(alpha, m.id)).toBeNull();

    await release();
    expect(isUnused(await mediaUsage(alpha, m.id))).toBe(true);
    expect(await deleteMediaRecord(alpha, m.id)).toBe('media/held.png');
  });

  it("another store's use of the same key does not hold this store's file", async () => {
    const mine = await media(alpha, 'media/shared-name.png');
    await media(beta, 'media/shared-name.png');
    await saveSeoSettings(beta, { ...DEFAULT_SEO, shareImageKey: 'media/shared-name.png' });
    expect(isUnused(await mediaUsage(alpha, mine.id))).toBe(true);
    expect(await deleteMediaRecord(alpha, mine.id)).toBe('media/shared-name.png');
  });
});

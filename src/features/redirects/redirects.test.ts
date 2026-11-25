import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import {
  countRedirects,
  parseRedirectLines,
  redirectFor,
  replaceRedirects,
  shopifyRedirectFor,
  type RedirectRow,
} from './redirects';

describe('shopifyRedirectFor', () => {
  it.each([
    ['/collections/all', '/products'],
    ['/collections/yoga-mats', '/categories/yoga-mats'],
    ['/Collections/Yoga-Mats/', '/categories/yoga-mats'],
    ['/collections/home_gym', '/categories/home-gym'],
    ['/collections/yoga-mats/products/Cork_Mat', '/products/cork-mat'],
    ['/products/Cork_Mat', '/products/cork-mat'],
    ['/pages/About_Us', '/pages/about-us'],
    ['/blogs/guides', '/blog'],
    ['/blogs/guides/tagged/recovery', '/blog'],
    [
      '/blogs/guides/how-to-use-a-massage-gun-8-spots-for-full-body-recovery',
      '/blog/how-to-use-a-massage-gun-8-spots-for-full-body-recovery',
    ],
    ['/products/already-a-slug', null],
    ['/pages/already-a-slug', null],
    ['/cart', null],
    ['/collections', null],
  ])('%s -> %s', (path, expected) => {
    expect(shopifyRedirectFor(path)).toBe(expected);
  });
});

describe('parseRedirectLines', () => {
  it('reads comma and whitespace rows, skips blanks and comments', () => {
    expect(parseRedirectLines('# old site\n\n/Old-Page/?x=1 , /pages/new\n/sale https://example.com/sale\r\n')).toEqual({
      rows: [
        { from: '/old-page', to: '/pages/new' },
        { from: '/sale', to: 'https://example.com/sale' },
      ],
      errors: [],
    });
  });

  it('refuses a from that is not a path', () => {
    expect(parseRedirectLines('/a,/b\nold,/c').errors).toEqual([{ line: 2, message: 'From must be a path starting with /.' }]);
  });

  it('refuses a to that is not a path or an https URL', () => {
    expect(parseRedirectLines('/a,http://example.com').errors).toEqual([{ line: 1, message: 'To must be a path or an https URL.' }]);
  });

  it('refuses a duplicate from path', () => {
    expect(parseRedirectLines('/a,/b\n# note\n/A/,/c').errors).toEqual([{ line: 3, message: 'Duplicate from path.' }]);
  });

  it('refuses a redirect to itself', () => {
    expect(parseRedirectLines('/a,/A/').errors).toEqual([{ line: 1, message: 'Redirect points to itself.' }]);
  });

  it('refuses a two-row loop', () => {
    expect(parseRedirectLines('/a,/b\n/x,/y\n/b,/a').errors).toEqual([
      { line: 1, message: 'Redirect loop with line 3.' },
      { line: 3, message: 'Redirect loop with line 1.' },
    ]);
  });

  it('refuses more than 500 rows', () => {
    const text = ['# list', ...Array.from({ length: 501 }, (_, i) => `/old-${i},/new-${i}`)].join('\n');
    expect(parseRedirectLines(text).errors).toEqual([{ line: 502, message: 'Too many redirects (max 500).' }]);
  });
});

describe('redirects table', () => {
  let d1: D1Database;
  let dispose: () => Promise<void>;

  beforeAll(async () => {
    const opened = await openPoolDb();
    d1 = opened.d1;
    dispose = opened.dispose;
  }, 120_000);

  afterAll(async () => {
    await dispose();
  });

  beforeEach(async () => {
    await d1.prepare('DELETE FROM redirects').run();
  });

  const rows: RedirectRow[] = [
    { from: '/old-a', to: '/products/a' },
    { from: '/old-b', to: '/pages/b' },
    { from: '/products/cork_mat', to: '/products/special-cork' },
  ];

  it('replaces the whole list, so a second apply leaves the same 3 rows', { timeout: 120_000 }, async () => {
    const db = new TenantDb(d1, 'gfg');
    await replaceRedirects(db, rows);
    await replaceRedirects(db, rows);
    expect(await countRedirects(db)).toBe(3);
  });

  it('prefers a table row over the Shopify rule for the same path', { timeout: 120_000 }, async () => {
    const db = new TenantDb(d1, 'gfg');
    await replaceRedirects(db, rows);
    expect(await redirectFor(db, '/products/Cork_Mat/?ref=x')).toBe('/products/special-cork');
    expect(await redirectFor(db, '/products/Other_Mat')).toBe('/products/other-mat');
    expect(await redirectFor(db, '/cart')).toBeNull();
  });

  it('saves 200 rows across chunked inserts', { timeout: 120_000 }, async () => {
    const db = new TenantDb(d1, 'gfg');
    const many = Array.from({ length: 200 }, (_, i) => ({ from: `/old-${i}`, to: `/new-${i}` }));
    await replaceRedirects(db, many);
    expect(await countRedirects(db)).toBe(200);
    expect(await redirectFor(db, '/old-199')).toBe('/new-199');
  });

  it("does not show another store's rows", { timeout: 120_000 }, async () => {
    await replaceRedirects(new TenantDb(d1, 'gfg'), rows);
    const other = new TenantDb(d1, 'other');
    expect(await countRedirects(other)).toBe(0);
    expect(await redirectFor(other, '/old-a')).toBeNull();
  });
});

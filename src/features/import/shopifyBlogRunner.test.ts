import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { countingD1 } from '../../../test/helpers/counting-d1';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { toDbTime } from '../blog/validation';
import type { StorageProvider } from '../storage/provider';
import { TenantDb } from '../tenant/tenantDb';
import { parseArticlesJson, runShopifyBlogImport, type ShopifyBlogRunResult } from './shopifyBlogRunner';
import { IMAGE_HOST_ERROR, IMAGE_SIZE_ERROR, ORIGIN_ERROR, type FetchLike } from './shopifyRunner';

const ORIGIN = 'https://gofit.myshopify.com';
const FEED_URL = `${ORIGIN}/blogs/guides.atom`;
const CDN_A = 'https://cdn.shopify.com/s/files/1/0001/files/alpha.jpg?v=1&width=800';
const CDN_B = 'https://cdn.shopify.com/s/files/1/0001/files/beta.png?v=2';
const EVIL = 'https://evil.example/a.jpg';
const HANDLES = ['alpha-guide', 'beta-guide', 'gamma-guide'];
const PUBLISHED = ['2025-03-01T10:00:00-05:00', '2025-04-02T08:30:00-05:00', '2025-05-03T23:15:00+08:00'];

/** HTML escaped for an Atom <content type="html"> body, as Shopify does it. */
function esc(html: string): string {
  return html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A 3-entry feed shaped like Shopify's /blogs/<blog>.atom; `images[i]` are the <img> srcs in entry i. */
function feed(images: string[][]): string {
  const entries = HANDLES.map((handle, i) => {
    const imgs = (images[i] ?? []).map((src, n) => `<img src="${src.replace(/&/g, '&amp;')}" alt="Photo ${n + 1}">`).join('');
    const html = `<p>Intro for <strong>${handle}</strong> &amp; more.</p>${imgs}<h2>Steps</h2><ul><li>One</li><li>Two</li></ul>`;
    return `  <entry>
    <id>${ORIGIN}/blogs/guides/${1000 + i}</id>
    <published>${PUBLISHED[i]}</published>
    <updated>${PUBLISHED[i]}</updated>
    <link rel="alternate" type="text/html" href="${ORIGIN}/blogs/guides/${handle}"/>
    <title>Guide ${i + 1} &amp; tips</title>
    <author><name>Go Fitness Gear</name></author>
    <content type="html">${esc(html)}</content>
    <summary type="html">${esc(`<p>Summary of guide ${i + 1}.</p>`)}</summary>
  </entry>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xml:lang="en-US" xmlns="http://www.w3.org/2005/Atom">
  <id>${ORIGIN}/blogs/guides</id>
  <link rel="alternate" type="text/html" href="${ORIGIN}/blogs/guides"/>
  <link rel="self" type="application/atom+xml" href="${FEED_URL}"/>
  <title>Go Fitness Gear - Guides</title>
  <updated>2025-05-03T23:15:00+08:00</updated>
${entries.join('\n')}
</feed>`;
}

/** An n-entry feed in the same shape as feed(); entry i has two allowed CDN images with distinct URLs. */
function bigFeed(n: number): { xml: string; images: string[] } {
  const images: string[] = [];
  const entries = Array.from({ length: n }, (_, i) => {
    const handle = `guide-${i + 1}`;
    const srcs = [`https://cdn.shopify.com/s/files/1/0001/files/${handle}-a.jpg`, `https://cdn.shopify.com/s/files/1/0001/files/${handle}-b.png`];
    images.push(...srcs);
    const imgs = srcs.map((src, k) => `<img src="${src}" alt="Photo ${k + 1}">`).join('');
    const html = `<p>Intro for <strong>${handle}</strong>.</p>${imgs}`;
    const day = String(i + 1).padStart(2, '0');
    return `  <entry>
    <id>${ORIGIN}/blogs/guides/${2000 + i}</id>
    <published>2025-01-${day}T10:00:00Z</published>
    <updated>2025-01-${day}T10:00:00Z</updated>
    <link rel="alternate" type="text/html" href="${ORIGIN}/blogs/guides/${handle}"/>
    <title>Guide ${i + 1}</title>
    <author><name>Go Fitness Gear</name></author>
    <content type="html">${esc(html)}</content>
    <summary type="html">${esc(`<p>Summary of guide ${i + 1}.</p>`)}</summary>
  </entry>`;
  });
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xml:lang="en-US" xmlns="http://www.w3.org/2005/Atom">
  <id>${ORIGIN}/blogs/guides</id>
  <title>Go Fitness Gear - Guides</title>
${entries.join('\n')}
</feed>`;
  return { xml, images };
}

const image = (bytes: number, type: string) => () => new Response(new Uint8Array(bytes), { headers: { 'content-type': type } });

function mockFetch(routes: Record<string, () => Response>): { fetch: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetch: FetchLike = async (url) => {
    calls.push(url);
    const route = routes[url];
    return route ? route() : new Response('not found', { status: 404 });
  };
  return { fetch, calls };
}

function fakeStorage() {
  const put = vi.fn<StorageProvider['put']>(async () => undefined);
  return { storage: { put }, put };
}

describe('runShopifyBlogImport', () => {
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
    await d1.prepare('DELETE FROM post_media').run();
    await d1.prepare('DELETE FROM posts').run();
    await d1.prepare('DELETE FROM media').run();
  });

  const count = async (table: string): Promise<number> => {
    const row = await d1.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = 'gfg'`).first<{ n: number }>();
    return row?.n ?? 0;
  };

  const run = (fetch: FetchLike, storage: Pick<StorageProvider, 'put'>, dryRun: boolean, origin = ORIGIN) =>
    runShopifyBlogImport({ db: new TenantDb(d1, 'gfg'), storage, fetch, origin, blog: 'guides', dryRun });

  it('refuses a non-Shopify origin without any fetch', { timeout: 120_000 }, async () => {
    const { fetch, calls } = mockFetch({ [FEED_URL]: () => new Response(feed([])) });
    const { storage, put } = fakeStorage();
    const result = await run(fetch, storage, false, 'https://evil.example');
    expect(result).toEqual({ ok: false, error: ORIGIN_ERROR });
    expect(calls.length).toBe(0);
    expect(put).toHaveBeenCalledTimes(0);
    expect(await count('posts')).toBe(0);
  });

  it('refuses an image from another host but still creates the post', { timeout: 120_000 }, async () => {
    const { fetch, calls } = mockFetch({ [FEED_URL]: () => new Response(feed([[EVIL]])) });
    const { storage, put } = fakeStorage();
    const result = await run(fetch, storage, false);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imageIssues).toEqual([{ url: EVIL, message: IMAGE_HOST_ERROR }]);
    expect(put).toHaveBeenCalledTimes(0);
    expect(calls).toEqual([FEED_URL]);
    const post = await d1.prepare("SELECT status, cover_image_key FROM posts WHERE tenant_id = 'gfg' AND slug = 'alpha-guide'").first<{ status: string; cover_image_key: string | null }>();
    expect(post?.status).toBe('published');
    expect(post?.cover_image_key).toBeNull();
  });

  it('refuses an image over 5 MB', { timeout: 120_000 }, async () => {
    const { fetch } = mockFetch({ [FEED_URL]: () => new Response(feed([[CDN_A]])), [CDN_A]: image(5242881, 'image/jpeg') });
    const { storage, put } = fakeStorage();
    const result = await run(fetch, storage, false);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.imageIssues).toEqual([{ url: CDN_A, message: IMAGE_SIZE_ERROR }]);
    expect(put).toHaveBeenCalledTimes(0);
    expect(await count('media')).toBe(0);
    expect(await count('posts')).toBe(3);
  });

  it('creates 3 published posts with images, and a second apply changes nothing', { timeout: 120_000 }, async () => {
    const routes = {
      [FEED_URL]: () => new Response(feed([[CDN_A], [CDN_B, EVIL], []])),
      [CDN_A]: image(10, 'image/jpeg'),
      [CDN_B]: image(20, 'image/png'),
    };
    const { fetch } = mockFetch(routes);
    const { storage, put } = fakeStorage();
    const first = await run(fetch, storage, false);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.counts.postsCreated).toBe(3);
    expect(first.counts.imagesAllowed).toBe(2);
    expect(first.postsWithoutCover).toEqual(['gamma-guide']);
    expect(put.mock.calls.map((call) => call[0])).toEqual(['blog/import/alpha-guide/1.jpg', 'blog/import/beta-guide/1.png']);

    const { results } = await d1
      .prepare("SELECT slug, status, published_at, cover_image_key, title, excerpt, sections_json FROM posts WHERE tenant_id = 'gfg' ORDER BY slug")
      .all<{ slug: string; status: string; published_at: string; cover_image_key: string | null; title: string; excerpt: string; sections_json: string }>();
    expect(results.map((p) => p.slug)).toEqual(HANDLES);
    expect(results.map((p) => p.status)).toEqual(['published', 'published', 'published']);
    expect(results.map((p) => p.published_at)).toEqual(PUBLISHED.map((d) => toDbTime(new Date(d))));
    expect(results.map((p) => p.cover_image_key)).toEqual(['blog/import/alpha-guide/1.jpg', 'blog/import/beta-guide/1.png', null]);
    expect(results[0].title).toBe('Guide 1 & tips');
    expect(results[0].excerpt).toBe('Summary of guide 1.');
    expect(results[0].sections_json).toContain('/images/blog/import/alpha-guide/1.jpg');
    expect(results[1].sections_json).not.toContain('evil.example');
    expect(await count('media')).toBe(2);
    expect(await count('post_media')).toBe(2);

    const second = await run(fetch, storage, false);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.counts.postsCreated).toBe(0);
    expect(second.counts.postsUpdated).toBe(3);
    expect(second.counts.imagesSkipped).toBe(2);
    expect(await count('posts')).toBe(3);
    expect(put).toHaveBeenCalledTimes(2);
    expect(await count('media')).toBe(2);
  });

  it('imports 21 posts in chunks that each fit the per-request budget, then re-runs without growth', { timeout: 120_000 }, async () => {
    const big = bigFeed(21);
    const routes: Record<string, () => Response> = { [FEED_URL]: () => new Response(big.xml) };
    for (const src of big.images) routes[src] = image(10, src.endsWith('.png') ? 'image/png' : 'image/jpeg');
    const { fetch, calls } = mockFetch(routes);
    const { storage } = fakeStorage();
    const counter = countingD1(d1);
    const db = new TenantDb(counter.d1, 'gfg');

    const loop = async () => {
      const results: Array<Extract<ShopifyBlogRunResult, { ok: true }>> = [];
      let start: number | null = 0;
      while (start !== null && results.length < 50) {
        counter.reset();
        const fetchesBefore = calls.length;
        const result = await runShopifyBlogImport({ db, storage, fetch, origin: ORIGIN, blog: 'guides', dryRun: false, start });
        if (!result.ok) throw new Error(result.error);
        expect(counter.queries()).toBeLessThanOrEqual(40);
        expect(calls.length - fetchesBefore).toBeLessThanOrEqual(40);
        results.push(result);
        start = result.next;
      }
      return results;
    };

    const first = await loop();
    expect(first.length).toBeGreaterThanOrEqual(2);
    expect(first[0].range.from).toBe(0);
    for (const [i, result] of first.entries()) {
      expect(result.range.total).toBe(21);
      expect(result.range.to).toBeGreaterThan(result.range.from);
      if (i > 0) expect(result.range.from).toBe(first[i - 1].range.to);
    }
    expect(first[first.length - 1].range.to).toBe(21);
    expect(first[first.length - 1].next).toBeNull();
    const published = await d1.prepare("SELECT COUNT(*) AS n FROM posts WHERE tenant_id = 'gfg' AND status = 'published'").first<{ n: number }>();
    expect(published?.n).toBe(21);
    expect(await count('media')).toBe(42);

    const again = await loop();
    expect(again.reduce((sum, r) => sum + r.counts.postsCreated, 0)).toBe(0);
    expect(again.reduce((sum, r) => sum + r.counts.imagesCopied, 0)).toBe(0);
    expect(await count('posts')).toBe(21);
    expect(await count('media')).toBe(42);
  });

  it('dry run fetches only the feed and writes nothing', { timeout: 120_000 }, async () => {
    const { fetch, calls } = mockFetch({
      [FEED_URL]: () => new Response(feed([[CDN_A], [CDN_B, EVIL], []])),
      [CDN_A]: image(10, 'image/jpeg'),
      [CDN_B]: image(20, 'image/png'),
    });
    const { storage, put } = fakeStorage();
    const result = await run(fetch, storage, true);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.counts).toMatchObject({ posts: 3, imagesAllowed: 2, imagesRefused: 1, postsCreated: 0 });
    expect(result.postsWithoutCover).toEqual(['gamma-guide']);
    expect(result.existingSlugs).toEqual([]);
    expect(calls).toEqual([FEED_URL]);
    expect(put).toHaveBeenCalledTimes(0);
    expect(await count('posts')).toBe(0);
    expect(await count('media')).toBe(0);
  });

  it('dry run warns about a post with more images than one request can copy', { timeout: 120_000 }, async () => {
    const images = (n: number) => Array.from({ length: n }, (_, i) => `https://cdn.shopify.com/s/files/1/0001/files/big-${i + 1}.jpg`);
    const dryRun = async (n: number): Promise<ShopifyBlogRunResult> => {
      const { fetch } = mockFetch({ [FEED_URL]: () => new Response(feed([images(n), [], []])) });
      const { storage } = fakeStorage();
      return run(fetch, storage, true);
    };

    const seventeen = await dryRun(17);
    if (!seventeen.ok) throw new Error(seventeen.error);
    expect(seventeen.warnings).toContain(
      'alpha-guide has 17 images; one request can copy at most 16. Importing it may go over the Workers Free limit.',
    );

    const sixteen = await dryRun(16);
    if (!sixteen.ok) throw new Error(sixteen.error);
    expect(sixteen.warnings.filter((warning) => warning.includes('images; one request'))).toEqual([]);
  });
});

describe('parseArticlesJson', () => {
  it('reads the { articles: [...] } backup shape', () => {
    const parsed = parseArticlesJson(
      JSON.stringify({
        articles: [
          {
            handle: 'alpha-guide',
            title: 'Alpha',
            body: '<p>Hello</p>',
            summary: '<p>Sum</p>',
            isPublished: true,
            publishedAt: '2026-08-16T19:52:45Z',
            image: { url: 'https://cdn.shopify.com/s/files/1/0001/files/alpha.jpg', altText: 'Cover' },
          },
        ],
      }),
    );
    expect(Array.isArray(parsed)).toBe(true);
    if (!Array.isArray(parsed)) return;
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ handle: 'alpha-guide', title: 'Alpha', status: 'published' });
    expect(parsed[0].images[0]?.src).toContain('alpha.jpg');
  });

  it('reads the nested blogs.nodes backup shape and keeps unpublished posts as drafts', () => {
    const parsed = parseArticlesJson(
      JSON.stringify({
        data: {
          blogs: {
            nodes: [
              {
                handle: 'guides',
                articles: {
                  nodes: [{ handle: 'draft-guide', title: 'Draft', body: '<p>Soon</p>', isPublished: false }],
                },
              },
            ],
          },
        },
      }),
    );
    expect(Array.isArray(parsed)).toBe(true);
    if (!Array.isArray(parsed)) return;
    expect(parsed[0]).toMatchObject({ handle: 'draft-guide', status: 'draft' });
  });

  it('returns a message for bad JSON', () => {
    expect(parseArticlesJson('{')).toEqual({ error: 'Could not read the blog JSON.' });
  });
});

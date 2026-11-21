import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { TENANT_TABLES } from '../tenant/tables';
import type { ThemeComponent, ThemeEntry, ThemeManifest } from '../../themes/types';
import { loadSections, type SectionContext } from '../theme/sections';
import type { SectionInstance } from '../theme/installs';
import { deleteMediaRecord } from '../media/db';
import { loadItemSeo, saveItemSeo } from '../seo/store';
import { loadSitemapLocs, sitemapLocs } from '../seo/crawl';
import { capabilityFor, can } from '../auth/roles';
import { buildShellModel } from '../storefront/shell';
import {
  HAS_PUBLIC_POST_SQL,
  POSTS_PER_PAGE,
  hasPublicPosts,
  countPublishedPosts,
  createDraftPost,
  deletePost,
  findPostForRequest,
  getPost,
  getPostByPublicId,
  getPublishedPostBySlug,
  isLive,
  listPosts,
  listPublishedPosts,
  type Post,
} from './db';
import { postPreviewId } from './preview';
import { draftPreviewId } from '../storefront/draftPreview';
import { postSaveWarning, savePost } from './save';
import { NEW_POST_SECTIONS, postSections, sectionsMarkdown, serializeSections } from './sections';
import { postSlugify, slugProblem, uniquePostSlug } from './slug';
import { toDbTime, type PostStatus } from './validation';
import { paginate, postExcerpt } from './view';

/**
 * Customization 8: the per-store blog. A real local D1 with the real pooled migrations, the real feature code and the real
 * section loader. Only the theme is a stand-in (a manifest with the three section types), because rendering needs no Astro.
 */

let pool: Awaited<ReturnType<typeof openPoolDb>>;
let alpha: TenantDb;
let beta: TenantDb;

const NOW = new Date('2026-06-15T12:00:00Z');
const PAST = '2026-06-01 09:00:00';
const FUTURE = '2026-07-01 09:00:00';

beforeAll(async () => {
  pool = await openPoolDb();
  alpha = new TenantDb(pool.d1, 'alpha');
  beta = new TenantDb(pool.d1, 'beta');
});
afterAll(async () => {
  await pool?.dispose();
});

async function addPost(
  db: TenantDb,
  title: string,
  slug: string,
  opts: { status?: PostStatus; publishedAt?: string | null; sections?: SectionInstance[]; excerpt?: string } = {},
): Promise<Post> {
  const id = await createDraftPost(db, title, slug);
  const existing = (await getPost(db, id))!;
  const sections = opts.sections ?? NEW_POST_SECTIONS;
  await savePost(
    db,
    existing,
    {
      title,
      slug,
      excerpt: opts.excerpt ?? '',
      coverImageKey: '',
      text: sectionsMarkdown(sections),
      sections_json: serializeSections(sections),
      status: opts.status ?? 'draft',
      publishedAt: opts.publishedAt ?? null,
    },
    { now: NOW },
  );
  return (await getPost(db, id))!;
}

async function addMedia(tenant: string, key: string): Promise<number> {
  await pool.d1
    .prepare('INSERT INTO media (tenant_id, image_key, original_name, mime_type, size_bytes, public_id) VALUES (?, ?, ?, ?, 1, ?)')
    .bind(tenant, key, key, 'image/png', `med_${tenant}${key.length}${Math.random().toString(36).slice(2, 8)}`.slice(0, 20))
    .run();
  const row = await pool.d1
    .prepare('SELECT id FROM media WHERE tenant_id = ? AND image_key = ?')
    .bind(tenant, key)
    .first<{ id: number }>();
  return row!.id;
}

const claimCount = async (postId: number) =>
  (await pool.d1.prepare('SELECT COUNT(*) AS n FROM post_media WHERE post_id = ?').bind(postId).first<{ n: number }>())!.n;

describe('migration 0010: the posts table', () => {
  const sql = readFileSync(new URL('../../../migrations-pool/0010_blog.sql', import.meta.url), 'utf8');

  it('has the columns, the per-store unique slug and the list index the brief asks for', () => {
    for (const column of [
      'tenant_id', 'title', 'slug', 'excerpt', 'cover_image_key', 'sections_json', 'meta_title', 'meta_description',
      'share_image_key', 'status', 'published_at', 'created_at', 'updated_at',
    ]) {
      expect(sql, column).toMatch(new RegExp(`\\n\\s+${column}\\s`));
    }
    expect(sql).toMatch(/CREATE UNIQUE INDEX idx_posts_slug ON posts \(tenant_id, slug\)/);
    expect(sql).toMatch(/CREATE INDEX idx_posts_status_published ON posts \(tenant_id, status, published_at\)/);
    expect(sql).toMatch(/CHECK \(status IN \('draft', 'published'\)\)/);
  });

  it('is registered as tenant tables, so it can only be reached through a tenant handle', () => {
    expect(TENANT_TABLES.has('posts')).toBe(true);
    expect(TENANT_TABLES.has('post_media')).toBe(true);
  });

  it('applies to a real database: a status outside draft/published is refused, a duplicate slug in one store is refused', async () => {
    const insert = (tenant: string, slug: string, status: string) =>
      pool.d1
        .prepare('INSERT INTO posts (tenant_id, title, slug, status) VALUES (?, ?, ?, ?)')
        .bind(tenant, 'T', slug, status)
        .run();
    await expect(insert('alpha', 'mig-bogus', 'archived')).rejects.toThrow();
    await insert('alpha', 'mig-dupe', 'draft');
    await expect(insert('alpha', 'mig-dupe', 'draft')).rejects.toThrow(/UNIQUE/);
  });
});

describe('slugs', () => {
  it('builds a slug from the title and falls back to "post", never "product"', () => {
    expect(postSlugify('Hello, World!')).toBe('hello-world');
    expect(postSlugify('!!!')).toBe('post');
    expect(postSlugify('New product launch')).toBe('new-product-launch');
  });

  it('validates a typed slug', () => {
    expect(slugProblem('')).toBeNull();
    expect(slugProblem('  ')).toBeNull();
    expect(slugProblem('my-first-post')).toBeNull();
    expect(slugProblem('Hello, World!')).toBeNull(); // normalised, not refused
    expect(slugProblem('!!!')).toMatch(/letter or number/);
    expect(slugProblem('???---')).toMatch(/letter or number/);
    expect(slugProblem('a'.repeat(500))).toMatch(/80 characters/);
  });

  it('appends -2, -3 on a collision inside one store, and lets a post keep its own slug', async () => {
    const first = await addPost(alpha, 'Same', 'same-title');
    expect(await uniquePostSlug(alpha, 'Same Title')).toBe('same-title-2');
    await addPost(alpha, 'Same again', 'same-title-2');
    expect(await uniquePostSlug(alpha, 'Same Title')).toBe('same-title-3');
    expect(await uniquePostSlug(alpha, 'same-title', first.id)).toBe('same-title');
  });

  it('allows the same slug in two stores, as two separate posts', async () => {
    const a = await addPost(alpha, 'Hello', 'hello-both', { sections: [{ id: 's_a', type: 'rich-text', settings: { heading: '', body: 'Alpha text' } }] });
    expect(await uniquePostSlug(beta, 'hello-both')).toBe('hello-both');
    const b = await addPost(beta, 'Hello', 'hello-both', { sections: [{ id: 's_a', type: 'rich-text', settings: { heading: '', body: 'Beta text' } }] });
    expect(a.slug).toBe(b.slug);
    expect(a.id).not.toBe(b.id);
    expect(postSections((await getPost(alpha, a.id))!)[0].settings.body).toBe('Alpha text');
    expect(postSections((await getPost(beta, b.id))!)[0].settings.body).toBe('Beta text');
  });
});

describe('who can see a post: drafts and future-dated posts are 404 in public', () => {
  it('shows a published post whose date has passed', async () => {
    await addPost(alpha, 'Live', 'vis-live', { status: 'published', publishedAt: PAST });
    const found = await getPublishedPostBySlug(alpha, 'vis-live', NOW);
    expect(found?.title).toBe('Live');
    expect(isLive(found!, NOW)).toBe(true);
  });

  it('a draft is not found, even with a past date', async () => {
    await addPost(alpha, 'Draft', 'vis-draft', { status: 'draft', publishedAt: PAST });
    expect(await getPublishedPostBySlug(alpha, 'vis-draft', NOW)).toBeNull();
    expect(await findPostForRequest(alpha, 'vis-draft', { now: NOW })).toBeNull();
  });

  it('a published post dated in the future is scheduled: not found now, found once the date passes', async () => {
    const post = await addPost(alpha, 'Soon', 'vis-future', { status: 'published', publishedAt: FUTURE });
    expect(post.status).toBe('published');
    expect(isLive(post, NOW)).toBe(false);
    expect(await getPublishedPostBySlug(alpha, 'vis-future', NOW)).toBeNull();
    expect(await findPostForRequest(alpha, 'vis-future', { now: NOW })).toBeNull();
    expect((await getPublishedPostBySlug(alpha, 'vis-future', new Date('2026-07-01T09:00:00Z')))?.slug).toBe('vis-future');
  });

  it('a slug that does not exist is not found', async () => {
    expect(await findPostForRequest(alpha, 'no-such-post', { now: NOW })).toBeNull();
  });

  it('publishing with no date stamps the current time, and clearing the date of a live post keeps it', async () => {
    const stamped = await addPost(alpha, 'Stamped', 'vis-stamp', { status: 'published', publishedAt: null });
    expect(stamped.published_at).toBe(toDbTime(NOW));
    const again = await savePost(
      alpha,
      stamped,
      { title: 'Stamped', slug: 'vis-stamp', excerpt: '', coverImageKey: '', text: '', sections_json: '[]', status: 'published', publishedAt: null },
      { now: new Date('2026-09-09T00:00:00Z') },
    );
    expect(again.status).toBe('published');
    expect((await getPost(alpha, stamped.id))!.published_at).toBe(toDbTime(NOW));
  });
});

describe('?preview_post rules', () => {
  it('only a signed-in admin who may edit the catalog gets a preview id', () => {
    expect(postPreviewId('post_abcdefghjk', { role: 'owner' })).toBe('post_abcdefghjk');
    expect(postPreviewId('POST_ABCDEFGHJK', { role: 'platform' })).toBe('post_abcdefghjk');
    expect(postPreviewId('post_abcdefghjk', { role: 'staff' })).toBeNull();
    expect(postPreviewId('post_abcdefghjk', null)).toBeNull();
    expect(postPreviewId('post_abcdefghjk', undefined)).toBeNull();
  });

  it('ignores an id that is not a post id', () => {
    expect(postPreviewId('page_abcdefghjk', { role: 'owner' })).toBeNull();
    expect(postPreviewId('post_short', { role: 'owner' })).toBeNull();
    expect(postPreviewId('1', { role: 'owner' })).toBeNull();
    expect(postPreviewId('', { role: 'owner' })).toBeNull();
    expect(postPreviewId(null, { role: 'owner' })).toBeNull();
  });

  it('shows the previewed draft and scheduled post to the admin, and nobody else', async () => {
    const draft = await addPost(alpha, 'Hidden draft', 'prev-draft');
    const scheduled = await addPost(alpha, 'Hidden scheduled', 'prev-sched', { status: 'published', publishedAt: FUTURE });
    for (const post of [draft, scheduled]) {
      expect((await findPostForRequest(alpha, post.slug, { previewId: post.public_id!, now: NOW }))?.id).toBe(post.id);
      expect(await findPostForRequest(alpha, post.slug, { now: NOW })).toBeNull();
    }
  });

  it('a preview id for one post never reveals a different draft', async () => {
    const a = await addPost(alpha, 'Draft A', 'prev-a');
    const b = await addPost(alpha, 'Draft B', 'prev-b');
    expect(await findPostForRequest(alpha, b.slug, { previewId: a.public_id!, now: NOW })).toBeNull();
    expect(await findPostForRequest(alpha, a.slug, { previewId: a.public_id!, now: NOW })).not.toBeNull();
  });

  it('another store\'s admin cannot preview this store\'s draft: the id resolves against their own store only', async () => {
    const draft = await addPost(alpha, 'Alpha draft', 'prev-cross');
    expect(await findPostForRequest(beta, draft.slug, { previewId: draft.public_id!, now: NOW })).toBeNull();
    expect(draftPreviewId(draft.public_id, 'post', { role: 'owner' })).toBe(draft.public_id);
    expect(await getPostByPublicId(beta, draft.public_id!)).toBeNull();
    // Even a beta post with the very same slug is not reached with alpha's id.
    const betaDraft = await addPost(beta, 'Beta draft', 'prev-cross');
    expect(await findPostForRequest(beta, 'prev-cross', { previewId: draft.public_id!, now: NOW })).toBeNull();
    expect(await getPostByPublicId(beta, draft.public_id!)).toBeNull();
    expect(await findPostForRequest(beta, 'prev-cross', { previewId: betaDraft.public_id!, now: NOW })).not.toBeNull();
    expect(draftPreviewId(draft.public_id, 'post', null)).toBeNull();
  });

  it('the blog admin paths need the catalog capability, so staff cannot open them', () => {
    for (const path of ['/app/blog', '/app/blog/new', '/app/blog/post_x/edit', '/app/api/blog', '/app/api/blog/post_x', '/app/preview/post/post_abcdefghjk']) {
      expect(capabilityFor(path), path).toBe('catalog');
    }
    expect(can('owner', capabilityFor('/app/blog'))).toBe(true);
    expect(can('staff', capabilityFor('/app/blog'))).toBe(false);
  });
});

describe('tenant isolation', () => {
  it('beta cannot read, list or preview alpha\'s posts', async () => {
    const post = await addPost(alpha, 'Alpha secret', 'iso-secret', { status: 'published', publishedAt: PAST });
    const draft = await addPost(alpha, 'Alpha secret draft', 'iso-secret-draft');

    expect(await getPost(beta, post.id)).toBeNull();
    expect(await getPostByPublicId(beta, post.public_id!)).toBeNull();
    expect(await getPublishedPostBySlug(beta, 'iso-secret', NOW)).toBeNull();
    expect(await findPostForRequest(beta, 'iso-secret-draft', { previewId: draft.public_id!, now: NOW })).toBeNull();

    const betaAdminList = (await listPosts(beta)).map((p) => p.slug);
    expect(betaAdminList).not.toContain('iso-secret');
    expect(betaAdminList).not.toContain('iso-secret-draft');
    expect((await listPublishedPosts(beta, 1, { now: NOW })).map((p) => p.slug)).not.toContain('iso-secret');
    expect(await listPosts(beta, { search: 'secret' })).toEqual([]);
  });

  it('beta cannot overwrite or delete alpha\'s post', async () => {
    const post = await addPost(alpha, 'Alpha original', 'iso-write', { status: 'published', publishedAt: PAST });
    const before = (await getPost(alpha, post.id))!;

    await savePost(
      beta,
      before,
      { title: 'Hijacked', slug: 'hijacked', excerpt: 'x', coverImageKey: '', text: 'beta', sections_json: '[]', status: 'draft', publishedAt: null },
      { now: NOW },
    );
    await deletePost(beta, post.id);

    const after = (await getPost(alpha, post.id))!;
    expect(after.title).toBe('Alpha original');
    expect(after.slug).toBe('iso-write');
    expect(after.status).toBe('published');
    expect(after.sections_json).toBe(before.sections_json);
    expect(await getPublishedPostBySlug(beta, 'hijacked', NOW)).toBeNull();
  });

  it('beta cannot change alpha\'s post SEO fields', async () => {
    const post = await addPost(alpha, 'Alpha seo', 'iso-seo');
    expect(await saveItemSeo(beta, 'post', post.id, { metaTitle: 'Hijack', metaDescription: '', shareImageKey: '' })).toBe('missing');
    expect((await loadItemSeo(alpha, 'post', post.id)).metaTitle).toBe('');
    expect(await saveItemSeo(alpha, 'post', post.id, { metaTitle: 'Mine', metaDescription: 'Desc', shareImageKey: '' })).toBe('ok');
    expect((await loadItemSeo(alpha, 'post', post.id)).metaTitle).toBe('Mine');
  });

  it('a media claim in one store does not protect another store\'s file of the same key', async () => {
    const aMedia = await addMedia('alpha', 'uploads/shared-name.png');
    const bMedia = await addMedia('beta', 'uploads/shared-name.png');
    const post = await addPost(alpha, 'Uses image', 'iso-media', {
      sections: [{ id: 's_a', type: 'rich-text', settings: { heading: '', body: '![x](/images/uploads/shared-name.png)' } }],
    });
    expect(await claimCount(post.id)).toBe(1);
    expect(await deleteMediaRecord(alpha, aMedia)).toBeNull();
    expect(await deleteMediaRecord(beta, bMedia)).toBe('uploads/shared-name.png');
  });
});

describe('/blog listing: newest first, 12 to a page, friendly when empty', () => {
  let gamma: TenantDb;
  beforeAll(async () => {
    gamma = new TenantDb(pool.d1, 'gamma');
    // 30 live posts on distinct days, plus a draft and a scheduled one that must never show.
    for (let i = 1; i <= 30; i++) {
      const day = String(i).padStart(2, '0');
      await addPost(gamma, `Post ${i}`, `post-${i}`, { status: 'published', publishedAt: `2026-05-${day} 08:00:00` });
    }
    await addPost(gamma, 'A draft', 'a-draft');
    await addPost(gamma, 'Scheduled', 'scheduled', { status: 'published', publishedAt: FUTURE });
  });

  it('paginates at 12', async () => {
    expect(POSTS_PER_PAGE).toBe(12);
    expect(await countPublishedPosts(gamma, NOW)).toBe(30);
    const one = await listPublishedPosts(gamma, 1, { now: NOW });
    const two = await listPublishedPosts(gamma, 2, { now: NOW });
    const three = await listPublishedPosts(gamma, 3, { now: NOW });
    const four = await listPublishedPosts(gamma, 4, { now: NOW });
    expect([one.length, two.length, three.length, four.length]).toEqual([12, 12, 6, 0]);
    // Newest first, with no post repeated across pages.
    expect(one[0].slug).toBe('post-30');
    expect(one[11].slug).toBe('post-19');
    expect(two[0].slug).toBe('post-18');
    expect(three[5].slug).toBe('post-1');
    const all = [...one, ...two, ...three].map((p) => p.slug);
    expect(new Set(all).size).toBe(30);
    expect(all).not.toContain('a-draft');
    expect(all).not.toContain('scheduled');
  });

  it('works out the page window from ?page=', () => {
    expect(paginate(30, null, 12)).toEqual({ page: 1, totalPages: 3, outOfRange: false });
    expect(paginate(30, '3', 12)).toEqual({ page: 3, totalPages: 3, outOfRange: false });
    expect(paginate(30, '4', 12)).toEqual({ page: 4, totalPages: 3, outOfRange: true });
    // Anything that is not a plain whole number of 1 or more is page 1.
    for (const junk of ['abc', '0', '-2', '2.5', '', ' 2', '1e3', '9999999999']) {
      expect(paginate(30, junk, 12).page, junk).toBe(1);
    }
    expect(paginate(12, '2', 12).outOfRange).toBe(true);
    expect(paginate(13, '2', 12).outOfRange).toBe(false);
  });

  it('a store with no posts has an empty first page, not a missing one', async () => {
    const delta = new TenantDb(pool.d1, 'delta');
    expect(await countPublishedPosts(delta, NOW)).toBe(0);
    expect(await listPublishedPosts(delta, 1, { now: NOW })).toEqual([]);
    const window = paginate(0, null, POSTS_PER_PAGE);
    expect(window).toEqual({ page: 1, totalPages: 1, outOfRange: false });
    expect(paginate(0, '2', POSTS_PER_PAGE).outOfRange).toBe(true);
  });

  it('a draft-only store also reads as empty in public', async () => {
    const epsilon = new TenantDb(pool.d1, 'epsilon');
    await addPost(epsilon, 'Only a draft', 'only-draft');
    await addPost(epsilon, 'Only scheduled', 'only-scheduled', { status: 'published', publishedAt: FUTURE });
    expect(await countPublishedPosts(epsilon, NOW)).toBe(0);
    expect(await listPublishedPosts(epsilon, 1, { now: NOW })).toEqual([]);
  });

  it('shows the author\'s excerpt, else the first words of the post, as plain text', async () => {
    const zeta = new TenantDb(pool.d1, 'zeta');
    await addPost(zeta, 'Has excerpt', 'has-excerpt', { status: 'published', publishedAt: PAST, excerpt: 'My own summary.' });
    await addPost(zeta, 'No excerpt', 'no-excerpt', {
      status: 'published',
      publishedAt: '2026-06-02 09:00:00',
      sections: [{ id: 's_a', type: 'rich-text', settings: { heading: 'Big **heading**', body: 'Some *real* words here.' } }],
    });
    const list = await listPublishedPosts(zeta, 1, { now: NOW });
    const bySlug = Object.fromEntries(list.map((p) => [p.slug, p]));
    expect(postExcerpt(bySlug['has-excerpt'])).toBe('My own summary.');
    expect(bySlug['has-excerpt'].fallback_sections).toBe(''); // the long body is not loaded when it is not needed
    expect(postExcerpt(bySlug['no-excerpt'])).toBe('Big heading Some real words here.');
  });

  it('orders posts with the same date by id, newest first, so pages stay stable', async () => {
    const eta = new TenantDb(pool.d1, 'eta');
    for (const n of [1, 2, 3]) await addPost(eta, `Same day ${n}`, `same-day-${n}`, { status: 'published', publishedAt: PAST });
    expect((await listPublishedPosts(eta, 1, { now: NOW })).map((p) => p.slug)).toEqual(['same-day-3', 'same-day-2', 'same-day-1']);
  });
});

describe('the header Blog link follows the store having a public post', () => {
  const linkFor = async (db: TenantDb, now: Date = NOW) => {
    // Exactly the statement the middleware batches, read the way the middleware reads it.
    const [blog] = await db.batch([db.prepare(HAS_PUBLIC_POST_SQL).bind(toDbTime(now))]);
    const hasPublicPostsNow = (blog.results?.[0] as { has_posts?: number } | undefined)?.has_posts === 1;
    return buildShellModel({
      storeName: 'Shop', logoImageKey: null, imageBaseUrl: '', announcement: null, headerItems: [], footerItems: [],
      searchQuery: '', cartEnabled: true, accountsEnabled: false, hasPublicPosts: hasPublicPostsNow,
    }).headerLinks.map((l) => l.href);
  };

  it('no link for a store with no posts, only drafts, or only future-dated posts', async () => {
    const none = new TenantDb(pool.d1, 'nav-none');
    expect(await hasPublicPosts(none, NOW)).toBe(false);
    expect(await linkFor(none)).toEqual([]);

    const drafts = new TenantDb(pool.d1, 'nav-drafts');
    await addPost(drafts, 'Draft one', 'draft-one');
    await addPost(drafts, 'Draft dated', 'draft-dated', { status: 'draft', publishedAt: PAST });
    expect(await hasPublicPosts(drafts, NOW)).toBe(false);
    expect(await linkFor(drafts)).toEqual([]);

    const future = new TenantDb(pool.d1, 'nav-future');
    await addPost(future, 'Later', 'later', { status: 'published', publishedAt: FUTURE });
    expect(await hasPublicPosts(future, NOW)).toBe(false);
    expect(await linkFor(future)).toEqual([]);
  });

  it('appears once a post is published, and catches up when a scheduled post\'s date passes', async () => {
    const store = new TenantDb(pool.d1, 'nav-live');
    const post = await addPost(store, 'Soon', 'soon', { status: 'published', publishedAt: FUTURE });
    expect(await linkFor(store)).toEqual([]);
    // The same row, read after its publish date: no write needed, the date alone turns the link on.
    expect(await linkFor(store, new Date('2026-07-01T09:00:00Z'))).toEqual(['/blog']);

    const draft = await addPost(store, 'Now', 'now-post');
    expect(await linkFor(store)).toEqual([]);
    await savePost(
      store,
      draft,
      { title: 'Now', slug: 'now-post', excerpt: '', coverImageKey: '', text: '', sections_json: '[]', status: 'published', publishedAt: PAST },
      { now: NOW },
    );
    expect(await linkFor(store)).toEqual(['/blog']);

    // Unpublishing or deleting the last public post takes the link away again.
    const live = (await getPost(store, draft.id))!;
    await savePost(
      store,
      live,
      { title: 'Now', slug: 'now-post', excerpt: '', coverImageKey: '', text: '', sections_json: '[]', status: 'draft', publishedAt: PAST },
      { now: NOW },
    );
    expect(await linkFor(store)).toEqual([]);
    await savePost(
      store,
      live,
      { title: 'Now', slug: 'now-post', excerpt: '', coverImageKey: '', text: '', sections_json: '[]', status: 'published', publishedAt: PAST },
      { now: NOW },
    );
    expect(await linkFor(store)).toEqual(['/blog']);
    await deletePost(store, draft.id);
    expect(await linkFor(store)).toEqual([]);
    expect(post.id).not.toBe(draft.id);
  });

  it('another store\'s public post never turns the link on for this store', async () => {
    const withPosts = new TenantDb(pool.d1, 'nav-owner');
    const without = new TenantDb(pool.d1, 'nav-other');
    await addPost(withPosts, 'Public', 'public-one', { status: 'published', publishedAt: PAST });
    expect(await linkFor(withPosts)).toEqual(['/blog']);
    expect(await linkFor(without)).toEqual([]);
    expect(await hasPublicPosts(without, NOW)).toBe(false);
  });
});

describe('the store sitemap', () => {
  it('lists /blog and only the published, already-dated posts of that store', async () => {
    const theta = new TenantDb(pool.d1, 'theta');
    const iota = new TenantDb(pool.d1, 'iota');
    await addPost(theta, 'Live one', 'live-one', { status: 'published', publishedAt: PAST });
    await addPost(theta, 'Live two', 'live-two', { status: 'published', publishedAt: '2026-06-02 09:00:00' });
    await addPost(theta, 'Draft', 'draft-post');
    await addPost(theta, 'Scheduled', 'scheduled-post', { status: 'published', publishedAt: '2999-01-01 00:00:00' });
    await addPost(iota, 'Other store', 'other-store-post', { status: 'published', publishedAt: PAST });

    const origin = 'https://theta.example';
    const locs = await loadSitemapLocs(theta, origin, null, true);
    expect(locs).toContain(`${origin}/blog`);
    expect(locs).toContain(`${origin}/blog/live-one`);
    expect(locs).toContain(`${origin}/blog/live-two`);
    const joined = locs.join('\n');
    expect(joined).not.toContain('draft-post');
    expect(joined).not.toContain('scheduled-post');
    expect(joined).not.toContain('other-store-post');
    expect(locs.filter((loc) => loc.includes('/blog/'))).toHaveLength(2);
  });

  it('is empty of blog URLs when indexing is off, and when the store has no public post', async () => {
    const kappa = new TenantDb(pool.d1, 'kappa');
    await addPost(kappa, 'Draft only', 'kappa-draft');
    const none = await loadSitemapLocs(kappa, 'https://kappa.example', null, true);
    expect(none.join('\n')).not.toContain('/blog');
    const theta = new TenantDb(pool.d1, 'theta');
    expect(await loadSitemapLocs(theta, 'https://theta.example', null, false)).toEqual([]);
  });

  it('the pure rule: /blog first, then each post; nothing when there are none', () => {
    const base = { categories: [], products: [], pages: [] };
    expect(sitemapLocs('https://s.example', null, { ...base, posts: [{ slug: 'a' }, { slug: 'b' }] })).toEqual([
      'https://s.example/',
      'https://s.example/blog',
      'https://s.example/blog/a',
      'https://s.example/blog/b',
    ]);
    expect(sitemapLocs('https://s.example', null, { ...base, posts: [] })).toEqual(['https://s.example/']);
    expect(sitemapLocs('https://s.example', null, base)).toEqual(['https://s.example/']);
  });
});

describe('saving: media claims, the cover, and publishing', () => {
  const withImage = (key: string): SectionInstance[] => [
    { id: 's_a', type: 'rich-text', settings: { heading: '', body: `Text\n\n![pic](/images/${key})` } },
  ];

  it('claims the images a post embeds, so the library cannot delete them, and releases them when the post goes', async () => {
    const mediaId = await addMedia('alpha', 'uploads/claimed.png');
    const post = await addPost(alpha, 'Claims', 'claims-post', { sections: withImage('uploads/claimed.png') });
    expect(await claimCount(post.id)).toBe(1);
    expect(await deleteMediaRecord(alpha, mediaId)).toBeNull();
    await deletePost(alpha, post.id);
    expect(await claimCount(post.id)).toBe(0);
    expect(await deleteMediaRecord(alpha, mediaId)).toBe('uploads/claimed.png');
  });

  it('keeps a draft a draft when the text shows an image that is not in the library, and says so', async () => {
    const created = await createDraftPost(alpha, 'Ghost', 'ghost-post');
    const existing = (await getPost(alpha, created))!;
    const sections = withImage('uploads/ghost.png');
    const result = await savePost(
      alpha,
      existing,
      {
        title: 'Ghost', slug: 'ghost-post', excerpt: '', coverImageKey: '', text: sectionsMarkdown(sections),
        sections_json: serializeSections(sections), status: 'published', publishedAt: null,
      },
      { now: NOW },
    );
    expect(result.unresolved).toEqual(['uploads/ghost.png']);
    expect(result.publishRefused).toBe(true);
    expect(result.status).toBe('draft');
    expect(postSaveWarning(result)).toMatch(/not published/);
    expect((await getPost(alpha, created))!.status).toBe('draft');
  });

  it('never unpublishes a live post because an image went missing', async () => {
    const post = await addPost(alpha, 'Live then broken', 'live-broken', { status: 'published', publishedAt: PAST });
    const sections = withImage('uploads/gone.png');
    const result = await savePost(
      alpha,
      post,
      {
        title: post.title, slug: post.slug, excerpt: '', coverImageKey: '', text: sectionsMarkdown(sections),
        sections_json: serializeSections(sections), status: 'published', publishedAt: PAST,
      },
      { now: NOW },
    );
    expect(result.status).toBe('published');
    expect(result.publishRefused).toBe(false);
    expect(postSaveWarning(result)).toMatch(/live/);
  });

  it('holds the cover image as a library reference, and ignores a cover that is not in the library', async () => {
    const mediaId = await addMedia('alpha', 'uploads/cover.png');
    const post = await addPost(alpha, 'Covered', 'covered-post');
    const base = {
      title: 'Covered', slug: 'covered-post', excerpt: '', text: '', sections_json: '[]',
      status: 'draft' as const, publishedAt: null,
    };
    await savePost(alpha, post, { ...base, coverImageKey: 'uploads/cover.png' }, { now: NOW });
    expect((await getPost(alpha, post.id))!.cover_image_key).toBe('uploads/cover.png');
    expect(await deleteMediaRecord(alpha, mediaId)).toBeNull();

    await savePost(alpha, post, { ...base, coverImageKey: 'uploads/not-in-library.png' }, { now: NOW });
    expect((await getPost(alpha, post.id))!.cover_image_key).toBe('uploads/cover.png');

    await savePost(alpha, post, { ...base, coverImageKey: '' }, { now: NOW });
    expect((await getPost(alpha, post.id))!.cover_image_key).toBeNull();
    expect(await deleteMediaRecord(alpha, mediaId)).toBe('uploads/cover.png');
  });

  it('holds the share image the same way', async () => {
    const mediaId = await addMedia('alpha', 'uploads/share.png');
    const post = await addPost(alpha, 'Shared', 'shared-post');
    expect(await saveItemSeo(alpha, 'post', post.id, { metaTitle: '', metaDescription: '', shareImageKey: 'uploads/share.png' })).toBe('ok');
    expect(await deleteMediaRecord(alpha, mediaId)).toBeNull();
    expect(await saveItemSeo(alpha, 'post', post.id, { metaTitle: '', metaDescription: '', shareImageKey: 'uploads/missing.png' })).toBe('image');
    await saveItemSeo(alpha, 'post', post.id, { metaTitle: '', metaDescription: '', shareImageKey: '' });
    expect(await deleteMediaRecord(alpha, mediaId)).toBe('uploads/share.png');
  });

  it('admin search finds posts by title or address and treats % and _ literally', async () => {
    const lambda = new TenantDb(pool.d1, 'lambda');
    await addPost(lambda, '50% off sale', 'fifty-off');
    await addPost(lambda, 'Plain', 'plain-post');
    await addPost(lambda, 'Other', 'other-post');
    expect((await listPosts(lambda, { search: '50%' })).map((p) => p.slug)).toEqual(['fifty-off']);
    expect((await listPosts(lambda, { search: 'plain-post' })).map((p) => p.slug)).toEqual(['plain-post']);
    expect((await listPosts(lambda, { search: '_' })).map((p) => p.slug)).toEqual([]);
    expect((await listPosts(lambda)).length).toBe(3);
  });
});

describe('rich text in a post stays inert', () => {
  const manifest = {
    id: 'test', name: 'Test', version: '1.0.0', contract: '1', settings_schema: [], templates: {}, fonts: [],
    sections: {
      'rich-text': {
        label: 'Text block',
        schema: [
          { id: 'heading', type: 'text', label: 'Heading', default: 'About us' },
          { id: 'body', type: 'richtext', label: 'Text (Markdown)', default: 'Tell your story here.' },
        ],
      },
    },
  } as unknown as ThemeManifest;
  const Stub = (() => null) as unknown as ThemeComponent;
  const theme = { id: 'test', manifest, sections: { 'rich-text': Stub } } as unknown as ThemeEntry;
  const ctx = (): SectionContext => ({ db: alpha, imageBaseUrl: '', currency: 'USD', responseHeaders: new Headers(), delivery: undefined });

  it('escapes <script>, onerror and javascript: links through the same renderer the home page uses', async () => {
    const hostile: SectionInstance[] = [
      {
        id: 's_bad111',
        type: 'rich-text',
        settings: {
          heading: '<script>alert(0)</script>',
          body: 'Hi <script>alert(1)</script>\n\n<img src=x onerror=alert(2)>\n\n[click](javascript:alert(3))\n\n<a href="x" onclick="alert(4)">a</a>',
        },
      },
    ];
    const post = await addPost(alpha, 'Hostile', 'hostile-post', { status: 'published', publishedAt: PAST, sections: hostile });
    const stored = postSections((await getPost(alpha, post.id))!);
    const [rendered] = await loadSections(theme, stored, ctx());
    const html = (rendered.model as { html: string }).html;
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<a href="x"');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;');
  });

  it('a stored section list that is not valid is cleaned, never trusted', () => {
    expect(postSections({ sections_json: 'not json' })).toEqual([]);
    expect(postSections({ sections_json: '{"a":1}' })).toEqual([]);
    expect(postSections({ sections_json: '[{"id":"../x","type":"rich-text","settings":{}}]' })).toEqual([]);
    expect(postSections({ sections_json: '[]' })).toEqual([]);
  });

  it('a new draft starts with one empty text block', async () => {
    const id = await createDraftPost(alpha, 'Fresh', 'fresh-draft');
    const sections = postSections((await getPost(alpha, id))!);
    expect(sections).toHaveLength(1);
    expect(sections[0].type).toBe('rich-text');
  });
});

import { expect, test, type Page } from '@playwright/test';
import { A, B, PLATFORM_ORIGIN, adminUrl, authFile, localInput, shot, storeUrl, unique } from './support/helpers';

// C8: the blog (Admin -> Blog posts, /blog on the store). Store A starts with NO posts. Every test begins by removing any posts
// store A has and builds the state it needs, so the tests do not depend on each other or on run order.
test.use({ storageState: authFile('owner-a') });

const blogLink = (page: Page) => page.locator('a[href="/blog"]');

async function postIds(page: Page): Promise<string[]> {
  const ids = new Set<string>();
  for (let offset = 0; offset < 10; offset += 1) {
    const res = await page.request.get(adminUrl(A, `/blog${offset ? `?page=${offset + 1}` : ''}`));
    const found = [...(await res.text()).matchAll(/\/app\/blog\/(post_[0-9a-z]{10})\/edit/g)].map((m) => m[1]!);
    const before = ids.size;
    for (const id of found) ids.add(id);
    if (ids.size === before) break;
  }
  return [...ids];
}

async function deleteAllPosts(page: Page): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    const ids = await postIds(page);
    if (ids.length === 0) return;
    for (const id of ids) {
      await page.request.post(adminUrl(A, `/api/blog/${id}`), { form: { _action: 'delete' }, headers: { origin: A.origin }, maxRedirects: 0 });
    }
  }
}

/** Create a post through the same admin endpoints the forms post to. Returns its public id and slug. */
async function createPost(page: Page, title: string, opts: { publish?: boolean; publishedAt?: string } = {}): Promise<{ id: string; slug: string }> {
  const created = await page.request.post(adminUrl(A, '/api/blog'), { form: { title, slug: '' }, headers: { origin: A.origin }, maxRedirects: 0 });
  expect(created.status()).toBe(303);
  const id = /post_[0-9a-z]{10}/.exec(created.headers()['location'] ?? '')![0];
  if (opts.publish) {
    const saved = await page.request.post(adminUrl(A, `/api/blog/${id}`), {
      form: { title, _op: 'publish', ...(opts.publishedAt ? { published_at: opts.publishedAt } : {}) },
      headers: { origin: A.origin },
      maxRedirects: 0,
    });
    expect(saved.status()).toBe(303);
  }
  const edit = await (await page.request.get(adminUrl(A, `/blog/${id}/edit`))).text();
  const slug = /name="slug"\s+value="([^"]+)"/.exec(edit)?.[1] ?? '';
  return { id, slug };
}

test.beforeEach(async ({ page }) => deleteAllPosts(page));
test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: authFile('owner-a') });
  await deleteAllPosts(await context.newPage());
  await context.close();
});

test('with no posts there is no Blog link, and /blog shows a friendly empty state', async ({ page, request }, testInfo) => {
  await page.goto(storeUrl(A, '/'));
  await expect(blogLink(page)).toHaveCount(0);

  const res = await page.goto(storeUrl(A, '/blog'));
  expect(res!.status()).toBe(200);
  await expect(page.locator('[data-blog-empty]')).toContainText('No posts yet');
  await expect(page.locator('[data-blog-list]')).toHaveCount(0);
  await shot(page, testInfo, 'c8-blog-empty');

  // Nothing about the blog in the sitemap while it is empty.
  const sitemap = await (await request.get(storeUrl(A, '/sitemap.xml'))).text();
  expect(sitemap).not.toContain('/blog');
});

test('create a post, preview the draft as its admin, publish it, and the Blog link appears', async ({ page, browser, request }, testInfo) => {
  // Create, edit, publish and visit on a dev server: can pass 60 s when the machine is busy.
  test.setTimeout(240_000);
  const id = unique();
  const title = `E2E Post ${id}`;

  await page.goto(adminUrl(A, '/blog/new'));
  await page.locator('input[name="title"]').fill(title);
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: 'Edit post' })).toBeVisible();

  await page.getByLabel('Add a section').selectOption({ label: 'Text block' });
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const block = page.locator('[data-section-item]').first();
  await block.getByLabel('Text (Markdown)').fill(`Body of the e2e post ${id}.`);
  await page.getByLabel('Excerpt').fill(`Excerpt ${id}`);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await shot(page, testInfo, 'c8-blog-editor', { fullPage: true });

  const slug = (await page.locator('input[name="slug"]').inputValue()).trim();
  expect(slug).toBe(`e2e-post-${id}`);
  const previewHref = (await page.getByRole('link', { name: 'Preview' }).getAttribute('href'))!;
  expect(previewHref).toMatch(new RegExp(`^/blog/${slug}\\?preview_post=post_`));

  // A draft: everyone but its admin gets a 404, with or without the parameter, and there is still no Blog link.
  // (The admin's own preview is the next test: it hits a known bug.)
  const visitor = await browser.newContext();
  const anonymous = await visitor.newPage();
  expect((await anonymous.goto(storeUrl(A, `/blog/${slug}`)))!.status()).toBe(404);
  expect((await anonymous.goto(storeUrl(A, previewHref)))!.status()).toBe(404);
  await anonymous.goto(storeUrl(A, '/'));
  await expect(blogLink(anonymous)).toHaveCount(0);

  // Publish.
  await page.goto(adminUrl(A, '/blog'));
  await page.getByRole('link', { name: title, exact: true }).click();
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Save and publish' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  // The nav link appears, /blog lists the post, and the post page is public.
  await anonymous.goto(storeUrl(A, '/'));
  await expect(blogLink(anonymous).first()).toBeAttached();
  await anonymous.goto(storeUrl(A, '/blog'));
  const card = anonymous.locator('[data-blog-post]').filter({ hasText: title });
  await expect(card).toBeVisible();
  await expect(card).toContainText(`Excerpt ${id}`);
  await shot(anonymous, testInfo, 'c8-blog-list');
  expect((await anonymous.goto(storeUrl(A, `/blog/${slug}`)))!.status()).toBe(200);
  await expect(anonymous.getByText(`Body of the e2e post ${id}.`)).toBeVisible();
  await visitor.close();

  // It is in the sitemap now.
  const sitemap = await (await request.get(storeUrl(A, '/sitemap.xml'))).text();
  expect(sitemap).toContain(`/blog/${slug}`);
});

test('the Preview link shows a draft post to its signed-in admin', async ({ page }, testInfo) => {
  // BUG: the admin session cookie is Path=/app, so it is not sent to /blog/<slug>?preview_post=..., the middleware sees no
  // admin, and the Preview link in the post editor answers 404.
  test.fail(true, 'BUG: Preview link 404s for the admin because the Path=/app session cookie is not sent to /blog/...');
  const { id, slug } = await createPost(page, `E2E Preview Post ${unique()}`);
  await page.goto(adminUrl(A, `/blog/${id}/edit`));
  const previewHref = (await page.getByRole('link', { name: 'Preview' }).getAttribute('href'))!;
  expect(previewHref).toMatch(new RegExp(`^/blog/${slug}\\?preview_post=post_`));
  const res = await page.goto(storeUrl(A, previewHref));
  expect(res!.status()).toBe(200);
  await shot(page, testInfo, 'c8-blog-draft-preview');
});

test('a post page has its own title, Open Graph tags and BlogPosting JSON-LD', async ({ page }, testInfo) => {
  const id = unique();
  const title = `E2E Meta Post ${id}`;
  const { slug } = await createPost(page, title, { publish: true });

  await page.goto(storeUrl(A, `/blog/${slug}`));
  await expect(page).toHaveTitle(`${title} | ${A.name}`);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${A.origin}/blog/${slug}`);
  await expect(page.locator('meta[property="og:type"]')).toHaveAttribute('content', 'article');
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', `${title} | ${A.name}`);
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', `${A.origin}/blog/${slug}`);
  await expect(page.locator('meta[name="description"]')).toHaveCount(1);

  const jsonLd = JSON.parse((await page.locator('script[type="application/ld+json"]').first().textContent())!);
  expect(jsonLd['@type']).toBe('BlogPosting');
  expect(jsonLd.headline).toBe(title);
  expect(jsonLd.url).toBe(`${A.origin}/blog/${slug}`);
  expect(jsonLd.datePublished).toBeTruthy();
  await shot(page, testInfo, 'c8-blog-post');
});

test('draft and future-dated posts are 404 and absent from the list and the sitemap', async ({ page, browser, request }) => {
  const id = unique();
  const draft = await createPost(page, `E2E Draft Post ${id}`);
  const future = await createPost(page, `E2E Future Post ${id}`, { publish: true, publishedAt: localInput(60 * 24 * 3) });

  const visitor = await browser.newContext();
  const anonymous = await visitor.newPage();
  for (const { slug } of [draft, future]) {
    expect((await anonymous.goto(storeUrl(A, `/blog/${slug}`)))!.status(), `/blog/${slug}`).toBe(404);
  }
  await anonymous.goto(storeUrl(A, '/blog'));
  await expect(anonymous.locator('[data-blog-empty]')).toBeVisible();
  await anonymous.goto(storeUrl(A, '/'));
  await expect(blogLink(anonymous)).toHaveCount(0);
  const sitemap = await (await request.get(storeUrl(A, '/sitemap.xml'))).text();
  expect(sitemap).not.toContain(draft.slug);
  expect(sitemap).not.toContain(future.slug);
  await visitor.close();
});

test('with 13 posts /blog is paged 12 + the rest, and page 2 is its own canonical page', async ({ page }, testInfo) => {
  const id = unique();
  for (let n = 1; n <= 13; n += 1) await createPost(page, `E2E Bulk ${id} ${String(n).padStart(2, '0')}`, { publish: true });

  await page.goto(storeUrl(A, '/blog'));
  await expect(page.locator('[data-blog-post]')).toHaveCount(12);
  await expect(page.locator('[data-blog-pager]')).toContainText('Page 1 of 2');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${A.origin}/blog`);
  await shot(page, testInfo, 'c8-blog-page-1');

  await page.locator('[data-blog-pager]').getByRole('link', { name: /Older/ }).click();
  await expect(page).toHaveURL(`${A.origin}/blog?page=2`);
  await expect(page.locator('[data-blog-post]')).toHaveCount(1);
  await expect(page.locator('[data-blog-pager]')).toContainText('Page 2 of 2');
  // Page 2 names itself as the canonical page (not page 1).
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${A.origin}/blog?page=2`);
  await expect(page.locator('[data-blog-pager]').getByRole('link', { name: /Newer/ })).toHaveAttribute('href', '/blog');
  await shot(page, testInfo, 'c8-blog-page-2');
});

test('unpublishing the only post removes the Blog link and the post goes back to 404', async ({ page, browser }) => {
  const id = unique();
  const { id: postId, slug } = await createPost(page, `E2E Unpublish ${id}`, { publish: true });

  const visitor = await browser.newContext();
  const anonymous = await visitor.newPage();
  await anonymous.goto(storeUrl(A, '/'));
  await expect(blogLink(anonymous).first()).toBeAttached();

  await page.goto(adminUrl(A, `/blog/${postId}/edit`));
  await page.getByLabel('Published').uncheck();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  await anonymous.goto(storeUrl(A, '/'));
  await expect(blogLink(anonymous)).toHaveCount(0);
  expect((await anonymous.goto(storeUrl(A, `/blog/${slug}`)))!.status()).toBe(404);
  await visitor.close();
});

test("store B cannot see store A's posts, publicly or in its admin", async ({ page, browser }) => {
  const id = unique();
  const { id: postId, slug } = await createPost(page, `E2E Isolation ${id}`, { publish: true });

  // Public: B's blog is empty and A's post address is a 404 there.
  const visitor = await browser.newContext();
  const anonymous = await visitor.newPage();
  await anonymous.goto(storeUrl(A, `/blog/${slug}`));
  await expect(anonymous.getByRole('heading', { name: `E2E Isolation ${id}` }).first()).toBeVisible();
  await anonymous.goto(storeUrl(B, '/blog'));
  await expect(anonymous.locator('[data-blog-empty]')).toBeVisible();
  expect((await anonymous.goto(storeUrl(B, `/blog/${slug}`)))!.status()).toBe(404);

  // Admin: B's owner does not see it in the list, and A's post id opens nothing on B's side.
  const ownerB = await browser.newContext({ storageState: authFile('owner-b') });
  const adminB = await ownerB.newPage();
  await adminB.goto(`${PLATFORM_ORIGIN}/app/blog`);
  await expect(adminB.getByText(`E2E Isolation ${id}`)).toHaveCount(0);
  expect((await adminB.goto(`${PLATFORM_ORIGIN}/app/blog/${postId}/edit`))!.status()).toBe(404);
  await ownerB.close();
  await visitor.close();
});

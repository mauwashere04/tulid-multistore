import type { Page } from '@playwright/test';
import { B, PLATFORM_ORIGIN, activeStore, adminUrl, localInput, sessionFor, shot, storeUrl, unique } from './support/helpers';
import { expect, test, type AdminApi } from './support/test';

// C8: the blog. This file has its own store per project, seeded with no posts. Tests run one at a time, and the api
// fixture deletes only the posts that test created.
test.describe.configure({ mode: 'serial' });

const blogLink = (page: Page) => page.locator('a[href="/blog"]');

function trackPost(page: Page, api: AdminApi): void {
  const id = page.url().match(/post_[0-9a-z]{10}/)?.[0];
  if (!id) throw new Error(`no post id in ${page.url()}`);
  api.track('blog', id);
}

test('with no posts there is no Blog link, and /blog shows a friendly empty state', async ({ page, request }, testInfo) => {
  await page.goto(storeUrl(activeStore(), '/'));
  await expect(blogLink(page)).toHaveCount(0);

  const res = await page.goto(storeUrl(activeStore(), '/blog'));
  expect(res!.status()).toBe(200);
  await expect(page.locator('[data-blog-empty]')).toContainText('No posts yet');
  await expect(page.locator('[data-blog-list]')).toHaveCount(0);
  await shot(page, testInfo, 'c8-blog-empty');

  const sitemap = await (await request.get(storeUrl(activeStore(), '/sitemap.xml'))).text();
  expect(sitemap).not.toContain('/blog');
});

test('create a post, preview the draft as its admin, publish it, and the Blog link appears', async ({ page, api, browser, request, playwright }, testInfo) => {
  const suffix = unique();
  const title = `E2E Post ${suffix}`;

  await page.goto(adminUrl(activeStore(), '/blog/new'));
  await page.locator('input[name="title"]').fill(title);
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: 'Edit post' })).toBeVisible();
  trackPost(page, api);

  const before = await page.locator('[data-section-item]').count();
  await page.getByRole('combobox', { name: /^Add a section/ }).selectOption({ label: 'Text block' });
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('[data-section-item]')).toHaveCount(before + 1);
  await page.locator('[data-section-item]').nth(before).getByRole('textbox', { name: 'Text (Markdown)', exact: true }).fill(`Body of the e2e post ${suffix}.`);
  await page.getByRole('textbox', { name: /^Excerpt/ }).fill(`Excerpt ${suffix}`);
  await page.locator('form').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await shot(page, testInfo, 'c8-blog-editor', { fullPage: true });

  const slug = (await page.locator('input[name="slug"]').inputValue()).trim();
  expect(slug).toBe(`e2e-post-${suffix}`);
  const previewHref = (await page.getByRole('link', { name: 'Preview' }).getAttribute('href'))!;
  expect(previewHref).toMatch(/^\/app\/preview\/post\/post_/);

  const visitor = await browser.newContext();
  const anonymous = await visitor.newPage();
  expect((await anonymous.goto(storeUrl(activeStore(), `/blog/${slug}`)))!.status()).toBe(404);
  const loggedOut = await playwright.request.newContext({ storageState: { cookies: [], origins: [] } });
  const preview = await loggedOut.get(storeUrl(activeStore(), previewHref), { maxRedirects: 0 });
  expect(preview.status()).toBe(404);
  expect(await preview.text()).not.toContain(`Body of the e2e post ${suffix}.`);
  const oldQuery = await loggedOut.get(storeUrl(activeStore(), `/blog/${slug}?preview_post=post_abcdefghjk`), { maxRedirects: 0 });
  expect(oldQuery.status()).toBe(404);
  expect(await oldQuery.text()).not.toContain(`Body of the e2e post ${suffix}.`);
  await loggedOut.dispose();
  await anonymous.goto(storeUrl(activeStore(), '/'));
  await expect(blogLink(anonymous)).toHaveCount(0);

  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Save and publish' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  await anonymous.goto(storeUrl(activeStore(), '/'));
  await expect(blogLink(anonymous).first()).toBeAttached();
  await anonymous.goto(storeUrl(activeStore(), '/blog'));
  const card = anonymous.locator('[data-blog-post]').filter({ hasText: title });
  await expect(card).toBeVisible();
  await expect(card).toContainText(`Excerpt ${suffix}`);
  await shot(anonymous, testInfo, 'c8-blog-list');
  expect((await anonymous.goto(storeUrl(activeStore(), `/blog/${slug}`)))!.status()).toBe(200);
  await expect(anonymous.getByText(`Body of the e2e post ${suffix}.`)).toBeVisible();
  await visitor.close();

  const sitemap = await (await request.get(storeUrl(activeStore(), '/sitemap.xml'))).text();
  expect(sitemap).toContain(`/blog/${slug}`);
  expect(sitemap).not.toContain('bravo');
});

test('the Preview link shows a draft post to its signed-in admin @smoke', async ({ page, api }, testInfo) => {
  const suffix = unique();
  const { id } = await api.createPost(`E2E Preview Post ${suffix}`, `e2e-preview-post-${suffix}`);
  await page.goto(adminUrl(activeStore(), `/blog/${id}/edit`));
  const previewHref = (await page.getByRole('link', { name: 'Preview' }).getAttribute('href'))!;
  expect(previewHref).toMatch(/^\/app\/preview\/post\/post_/);
  const res = await page.goto(storeUrl(activeStore(), previewHref));
  expect(res!.status()).toBe(200);
  expect(res!.headers()['x-robots-tag'] ?? '').toContain('noindex');
  await shot(page, testInfo, 'c8-blog-draft-preview');
});

test('a post page has its own title, Open Graph tags and BlogPosting JSON-LD', async ({ page, api }, testInfo) => {
  const suffix = unique();
  const title = `E2E Meta Post ${suffix}`;
  const slug = `e2e-meta-${suffix}`;
  await api.createPost(title, slug, { publish: true });

  await page.goto(storeUrl(activeStore(), `/blog/${slug}`));
  await expect(page).toHaveTitle(`${title} | ${activeStore().name}`);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${activeStore().origin}/blog/${slug}`);
  await expect(page.locator('meta[property="og:type"]')).toHaveAttribute('content', 'article');
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', `${title} | ${activeStore().name}`);
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', `${activeStore().origin}/blog/${slug}`);
  await expect(page.locator('meta[name="description"]')).toHaveCount(1);

  const jsonLd = JSON.parse((await page.locator('script[type="application/ld+json"]').first().textContent())!);
  expect(jsonLd['@type']).toBe('BlogPosting');
  expect(jsonLd.headline).toBe(title);
  expect(jsonLd.url).toBe(`${activeStore().origin}/blog/${slug}`);
  expect(jsonLd.datePublished).toBeTruthy();
  await shot(page, testInfo, 'c8-blog-post');
});

test('draft and future-dated posts are 404 and absent from the list and the sitemap', async ({ page, api, browser, request }) => {
  const suffix = unique();
  const draft = await api.createPost(`E2E Draft Post ${suffix}`, `e2e-draft-post-${suffix}`);
  const future = await api.createPost(`E2E Future Post ${suffix}`, `e2e-future-post-${suffix}`, {
    publish: true,
    publishedAt: localInput(60 * 24 * 3),
  });

  const visitor = await browser.newContext();
  const anonymous = await visitor.newPage();
  for (const { slug } of [draft, future]) {
    expect((await anonymous.goto(storeUrl(activeStore(), `/blog/${slug}`)))!.status(), `/blog/${slug}`).toBe(404);
  }
  await anonymous.goto(storeUrl(activeStore(), '/blog'));
  await expect(anonymous.locator('[data-blog-empty]')).toBeVisible();
  await anonymous.goto(storeUrl(activeStore(), '/'));
  await expect(blogLink(anonymous)).toHaveCount(0);
  const sitemap = await (await request.get(storeUrl(activeStore(), '/sitemap.xml'))).text();
  expect(sitemap).not.toContain(draft.slug);
  expect(sitemap).not.toContain(future.slug);
  await visitor.close();
});

test('with 13 posts /blog is paged 12 + the rest, and page 2 is its own canonical page', async ({ page, api }, testInfo) => {
  const suffix = unique();
  for (let n = 1; n <= 13; n += 1) {
    const slug = `e2e-bulk-${suffix}-${String(n).padStart(2, '0')}`;
    await api.createPost(`E2E Bulk ${suffix} ${String(n).padStart(2, '0')}`, slug, { publish: true });
  }

  await page.goto(storeUrl(activeStore(), '/blog'));
  await expect(page.locator('[data-blog-post]')).toHaveCount(12);
  await expect(page.locator('[data-blog-pager]')).toContainText('Page 1 of 2');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${activeStore().origin}/blog`);
  await shot(page, testInfo, 'c8-blog-page-1');

  await page.locator('[data-blog-pager]').getByRole('link', { name: /Older/ }).click();
  await expect(page).toHaveURL(`${activeStore().origin}/blog?page=2`);
  await expect(page.locator('[data-blog-post]')).toHaveCount(1);
  await expect(page.locator('[data-blog-pager]')).toContainText('Page 2 of 2');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${activeStore().origin}/blog?page=2`);
  await expect(page.locator('[data-blog-pager]').getByRole('link', { name: /Newer/ })).toHaveAttribute('href', '/blog');
  await shot(page, testInfo, 'c8-blog-page-2');
});

test('unpublishing the only post removes the Blog link and the post goes back to 404', async ({ page, api, browser }) => {
  const suffix = unique();
  const slug = `e2e-unpublish-${suffix}`;
  const { id: postId } = await api.createPost(`E2E Unpublish ${suffix}`, slug, { publish: true });

  const visitor = await browser.newContext();
  const anonymous = await visitor.newPage();
  await anonymous.goto(storeUrl(activeStore(), '/'));
  await expect(blogLink(anonymous).first()).toBeAttached();

  await page.goto(adminUrl(activeStore(), `/blog/${postId}/edit`));
  await page.getByLabel('Published', { exact: true }).uncheck();
  await page.locator('form').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.')).toBeVisible();

  await anonymous.goto(storeUrl(activeStore(), '/'));
  await expect(blogLink(anonymous)).toHaveCount(0);
  expect((await anonymous.goto(storeUrl(activeStore(), `/blog/${slug}`)))!.status()).toBe(404);
  await visitor.close();
});

test("store B cannot see this store's posts, publicly or in its admin", async ({ page, api, browser }) => {
  const suffix = unique();
  const slug = `e2e-isolation-${suffix}`;
  const title = `E2E Isolation ${suffix}`;
  const { id: postId } = await api.createPost(title, slug, { publish: true });

  const visitor = await browser.newContext();
  const anonymous = await visitor.newPage();
  await anonymous.goto(storeUrl(activeStore(), `/blog/${slug}`));
  await expect(anonymous.getByRole('heading', { name: title }).first()).toBeVisible();
  await anonymous.goto(storeUrl(B, '/blog'));
  await expect(anonymous.locator('[data-blog-empty]')).toBeVisible();
  expect((await anonymous.goto(storeUrl(B, `/blog/${slug}`)))!.status()).toBe(404);

  const ownerB = await browser.newContext({ storageState: sessionFor(B) });
  const adminB = await ownerB.newPage();
  await adminB.goto(`${PLATFORM_ORIGIN}/app/blog`);
  await expect(adminB.getByText(title)).toHaveCount(0);
  expect((await adminB.goto(`${PLATFORM_ORIGIN}/app/blog/${postId}/edit`))!.status()).toBe(404);
  await ownerB.close();
  await visitor.close();
});

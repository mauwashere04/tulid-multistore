import { expect, test, type Page } from '@playwright/test';
import { A, adminUrl, authFile, chooseFromMedia, makePng, shot, storeUrl, unique, uploadImage } from './support/helpers';

// C3: store-level SEO and sharing (Admin -> SEO): home title and description, title format, default share image, favicon,
// and the indexing switch. The storefront must show them in <head>, the Open Graph tags and at /favicon.ico.
test.use({ storageState: authFile('owner-a') });

async function resetSeo(page: Page): Promise<void> {
  await page.goto(adminUrl(A, '/seo'));
  await page.locator('input[name="indexing"]').setChecked(true);
  await page.locator('input[name="home_title"]').fill('');
  await page.locator('textarea[name="home_description"]').fill('');
  await page.locator('input[name="title_format"]').fill('');
  for (const which of ['share', 'favicon']) {
    const remove = page.locator(`[data-image-remove="${which}"]`);
    if (await remove.isVisible()) await remove.click();
  }
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-flash]')).toHaveText('SEO settings saved');
}

test.afterEach(async ({ page }) => resetSeo(page));

test('the store SEO title, description, share image, favicon and title format reach the storefront', async ({ page, request }, testInfo) => {
  // An image upload plus several form round-trips on a dev server: can pass 60 s when the machine is busy.
  test.setTimeout(240_000);
  const id = unique();
  const shareName = `e2e-share-${id}.png`;
  const iconName = `e2e-icon-${id}.png`;
  await uploadImage(page, A, shareName, makePng(1200, 630, [30, 90, 160]));
  await uploadImage(page, A, iconName, makePng(96, 96, [200, 60, 60]));

  await page.goto(adminUrl(A, '/seo'));
  await page.locator('input[name="home_title"]').fill('E2E Meta Home Title');
  await page.locator('textarea[name="home_description"]').fill('E2E meta description for the home page.');
  await page.locator('input[name="title_format"]').fill('{page} :: {store}');
  await expect(page.locator('[data-format-preview]')).toHaveText('Blue Mug :: E2E Alpha Shop');
  await chooseFromMedia(page, shareName, 'seo-share');
  await chooseFromMedia(page, iconName, 'seo-favicon');
  await expect(page.locator('[data-image-thumb="share"]')).toBeVisible();
  await expect(page.locator('[data-image-thumb="favicon"]')).toBeVisible();
  await shot(page, testInfo, 'c3-seo-admin', { fullPage: true });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-flash]')).toHaveText('SEO settings saved');

  // Home page <head>.
  await page.goto(storeUrl(A, '/'));
  await expect(page).toHaveTitle('E2E Meta Home Title');
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', 'E2E meta description for the home page.');
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', 'E2E Meta Home Title');
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute('content', 'E2E meta description for the home page.');
  const ogImage = await page.locator('meta[property="og:image"]').getAttribute('content');
  expect(ogImage).toMatch(/^http:\/\/e2e-a\.localhost:8787\/images\//);
  await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute('content', ogImage!);
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
  // The share image really is served.
  expect((await request.get(ogImage!)).status()).toBe(200);

  // The store's favicon replaces the default icon in <head>, and /favicon.ico redirects to it.
  const iconHref = await page.locator('link[rel="icon"]').first().getAttribute('href');
  expect(iconHref).toContain('/images/');
  const favicon = await request.get(`${A.origin}/favicon.ico`, { maxRedirects: 0 });
  expect(favicon.status()).toBe(302);
  expect(favicon.headers()['location']).toContain('/images/');
  expect(favicon.headers()['location']).toContain(iconHref!.split('/images/')[1]);

  // Title format: other pages use it with the page name and store name.
  await page.goto(storeUrl(A, '/products/alpha-mug'));
  await expect(page).toHaveTitle('Alpha Mug :: E2E Alpha Shop');
  await shot(page, testInfo, 'c3-seo-product-page');
});

test('a store with no favicon of its own redirects /favicon.ico to the platform default, and the default title format has a pipe', async ({ page, request }) => {
  const favicon = await request.get(`${A.origin}/favicon.ico`, { maxRedirects: 0 });
  expect(favicon.status()).toBe(302);
  expect(favicon.headers()['location']).toBe('/favicon.svg');

  await page.goto(storeUrl(A, '/products/alpha-mug'));
  await expect(page).toHaveTitle('Alpha Mug | E2E Alpha Shop');
});

test('turning indexing off asks search engines to stay away (noindex) and turning it on removes that', async ({ page }) => {
  await page.goto(adminUrl(A, '/seo'));
  await page.locator('input[name="indexing"]').setChecked(false);
  await expect(page.getByText('Search engines will not list this store while this is off.')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-flash]')).toHaveText('SEO settings saved');

  await page.goto(storeUrl(A, '/'));
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

  await resetSeo(page);
  await page.goto(storeUrl(A, '/'));
  await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
});

test('a title longer than the limit is refused with an inline error', async ({ page }) => {
  await page.goto(adminUrl(A, '/seo'));
  // maxlength stops typing, so set the value past it the way a script (or a paste) could.
  await page.locator('input[name="home_title"]').evaluate((el: HTMLInputElement) => {
    el.removeAttribute('maxlength');
    el.value = 'x'.repeat(200);
  });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Nothing was saved');
});

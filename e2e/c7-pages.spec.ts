import type { Page } from '@playwright/test';
import { expect, test, type AdminApi } from './support/test';
import { activeStore, adminUrl, shot, storeUrl, unique } from './support/helpers';

// C7: content pages built from sections. Each test creates its own page on this spec's store. The api fixture deletes those pages.
test.describe.configure({ mode: 'serial' });

const items = (page: Page) => page.locator('[data-section-item]');
const labels = (page: Page) => items(page).locator('strong').allInnerTexts();

async function save(page: Page): Promise<void> {
  await Promise.all([
    page.waitForURL(/[?&]saved=1(?:&|#|$)/),
    page.locator('form').getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  await expect(page.getByText('Saved.')).toBeVisible();
}

async function viteOverlayText(page: Page): Promise<string> {
  const overlay = page.locator('vite-error-overlay');
  if ((await overlay.count()) === 0) return '';
  return overlay.evaluate((el) => ((el.shadowRoot ?? el).textContent ?? '').replace(/[ \t]+\n/g, '\n').trim());
}

async function addSection(page: Page, label: string): Promise<void> {
  const before = await items(page).count();
  await page.getByRole('combobox', { name: /^Add a section/ }).selectOption({ label });
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(items(page)).toHaveCount(before + 1);
}

async function removeNamed(page: Page, text: string): Promise<void> {
  const before = await items(page).count();
  await items(page).filter({ hasText: text }).getByRole('button', { name: 'Remove' }).click();
  await expect(items(page)).toHaveCount(before - 1);
}

function trackPage(page: Page, api: AdminApi): void {
  const id = page.url().match(/page_[0-9a-z]{10}/)?.[0];
  if (!id) throw new Error(`no page id in ${page.url()}`);
  api.track('pages', id);
}

test('a page of this test: add a Hero and a Product grid, reorder, edit, show on the store, then remove them', async ({ page, api, request }, testInfo) => {
  const suffix = unique();
  const title = `E2E Sections ${suffix}`;
  const slug = `e2e-sections-${suffix}`;
  const { id } = await api.createPage(title, slug);
  await page.goto(adminUrl(activeStore(), `/pages/${id}/edit`));
  await expect(page.getByRole('heading', { name: 'Edit page' })).toBeVisible();

  await addSection(page, 'Text block');
  await page.getByRole('textbox', { name: 'Text (Markdown)', exact: true }).fill('About the Alpha shop.');
  await save(page);
  const start = await labels(page);

  await addSection(page, 'Hero banner');
  await addSection(page, 'Product grid');
  expect(await labels(page)).toEqual([...start, 'Hero banner', 'Product grid']);

  const hero = items(page).filter({ has: page.locator('strong', { hasText: 'Hero banner' }) });
  await hero.getByRole('button', { name: 'Up', exact: true }).click();
  await expect.poll(() => labels(page)).toEqual([...start.slice(0, -1), 'Hero banner', start.at(-1), 'Product grid']);

  const heroNow = items(page).filter({ has: page.locator('strong', { hasText: 'Hero banner' }) });
  await heroNow.getByLabel('Heading', { exact: true }).fill(`E2E hero ${suffix}`);
  const textBlock = items(page).filter({ has: page.locator('strong', { hasText: 'Text block' }) });
  await textBlock.getByRole('textbox', { name: 'Text (Markdown)', exact: true }).fill(`About the Alpha shop. E2E edit ${suffix}.`);
  page.once('dialog', (dialog) => void dialog.accept());
  // The layout control sits over this button at the mobile width.
  await page.getByRole('button', { name: 'Save and publish' }).click({ force: true });
  await expect(page.getByText('Saved.')).toBeVisible();
  await shot(page, testInfo, 'c7-page-editor');

  await page.goto(storeUrl(activeStore(), `/pages/${slug}`));
  await expect(page.getByText(`E2E hero ${suffix}`)).toBeVisible();
  await expect(page.getByText(`E2E edit ${suffix}.`)).toBeVisible();
  await expect(page.locator('[data-page-sections]')).toBeVisible();
  await shot(page, testInfo, 'c7-page-published');

  await page.goto(adminUrl(activeStore(), `/pages/${id}/edit`));
  await removeNamed(page, 'Product grid');
  await removeNamed(page, 'Hero banner');
  await save(page);
  expect(await labels(page)).toEqual(start);
  const gone = await request.get(storeUrl(activeStore(), `/pages/${slug}`));
  expect(await gone.text()).not.toContain(`E2E hero ${suffix}`);
});

test('a page of this test can be edited with the section editor and shows the change', async ({ page, api }) => {
  const suffix = unique();
  const title = `E2E Policy ${suffix}`;
  const slug = `e2e-policy-${suffix}`;
  const heading = `E2E returns ${suffix}`;
  const { id } = await api.createPage(title, slug);
  await page.goto(adminUrl(activeStore(), `/pages/${id}/edit`));
  await addSection(page, 'Text block');
  await page.getByLabel('Heading', { exact: true }).fill(heading);
  await page.getByRole('textbox', { name: 'Text (Markdown)', exact: true }).fill(`Returns accepted within **30 days** (${suffix}).`);
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Save and publish' }).click({ force: true });
  await expect(page.getByText('Saved.')).toBeVisible();

  await page.goto(storeUrl(activeStore(), `/pages/${slug}`));
  await expect(page.getByRole('heading', { name: heading })).toBeVisible();
  await expect(page.locator('strong', { hasText: '30 days' })).toBeVisible();

  await page.goto(adminUrl(activeStore(), `/pages/${id}/edit`));
  await removeNamed(page, 'Text block');
  await save(page);
  expect(await labels(page)).toEqual([]);
});

test('the Preview link shows a draft page to its signed-in admin @smoke', async ({ page, api }, testInfo) => {
  const suffix = unique();
  await page.goto(adminUrl(activeStore(), '/pages/new'));
  await page.locator('input[name="title"]').fill(`E2E Preview ${suffix}`);
  await page.locator('input[name="slug"]').fill(`e2e-preview-${suffix}`);
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: 'Edit page' })).toBeVisible();
  trackPage(page, api);
  await addSection(page, 'Text block');
  await page.getByRole('textbox', { name: 'Text (Markdown)', exact: true }).fill(`Preview body ${suffix}.`);
  const overlayText = await viteOverlayText(page);
  if (overlayText) console.log(overlayText);
  await save(page);

  const previewHref = (await page.getByRole('link', { name: 'Preview' }).getAttribute('href'))!;
  expect(previewHref).toMatch(/^\/app\/preview\/page\/page_/);
  const res = await page.goto(storeUrl(activeStore(), previewHref));
  expect(res!.status()).toBe(200);
  expect(res!.headers()['x-robots-tag'] ?? '').toContain('noindex');
  await expect(page.getByText(`Preview body ${suffix}.`)).toBeVisible();
  await shot(page, testInfo, 'c7-page-draft-preview');
});

test('a draft page is a 404 for logged-out visitors (with or without ?preview_page), and publishing makes it render its sections', async ({ page, api, browser, playwright }, testInfo) => {
  const suffix = unique();
  const slug = `e2e-draft-${suffix}`;
  await page.goto(adminUrl(activeStore(), '/pages/new'));
  await page.locator('input[name="title"]').fill(`E2E Draft ${suffix}`);
  await page.locator('input[name="slug"]').fill(slug);
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: 'Edit page' })).toBeVisible();
  trackPage(page, api);

  await addSection(page, 'Text block');
  await page.getByLabel('Heading', { exact: true }).fill(`Draft heading ${suffix}`);
  await page.getByRole('textbox', { name: 'Text (Markdown)', exact: true }).fill(`Draft body ${suffix}.`);
  await expect(page.getByLabel('Published', { exact: true })).not.toBeChecked();
  await save(page);

  const previewHref = await page.getByRole('link', { name: 'Preview' }).getAttribute('href');
  expect(previewHref).toMatch(/^\/app\/preview\/page\/page_/);

  const visitor = await browser.newContext();
  const anonymous = await visitor.newPage();
  const plain = await anonymous.goto(storeUrl(activeStore(), `/pages/${slug}`));
  expect(plain!.status()).toBe(404);
  const loggedOut = await playwright.request.newContext({ storageState: { cookies: [], origins: [] } });
  const sneaky = await loggedOut.get(storeUrl(activeStore(), previewHref!), { maxRedirects: 0 });
  expect(sneaky.status()).toBe(404);
  expect(await sneaky.text()).not.toContain(`Draft body ${suffix}.`);
  const oldQuery = await loggedOut.get(storeUrl(activeStore(), `/pages/${slug}?preview_page=page_abcdefghjk`), { maxRedirects: 0 });
  expect(oldQuery.status()).toBe(404);
  expect(await oldQuery.text()).not.toContain(`Draft body ${suffix}.`);
  await loggedOut.dispose();

  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Save and publish' }).click({ force: true });
  await expect(page.getByText('Saved.')).toBeVisible();
  const live = await anonymous.goto(storeUrl(activeStore(), `/pages/${slug}`));
  expect(live!.status()).toBe(200);
  await expect(anonymous.getByText(`Draft body ${suffix}.`)).toBeVisible();
  await expect(anonymous.getByRole('heading', { name: `Draft heading ${suffix}` })).toBeVisible();
  await shot(anonymous, testInfo, 'c7-page-published-draft');
  await visitor.close();
});

test('a page nobody has edited as sections still shows its old Markdown content', async ({ page }) => {
  await page.goto(storeUrl(activeStore(), '/pages/legacy-markdown'));
  await expect(page.getByRole('heading', { name: 'Old heading' })).toBeVisible();
  await expect(page.getByText('Old Markdown body that nobody has touched.')).toBeVisible();
});

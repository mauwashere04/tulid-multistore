import type { Locator, Page } from '@playwright/test';
import { expect, test, type AdminApi } from './support/test';
import { activeStore, adminUrl, shot, storeUrl, unique } from './support/helpers';

// C7: content pages built from sections, edited in the shared visual editor (M8C part C). Each test creates its own page on
// this spec's store. The api fixture deletes those pages.
//
// The editor DOM these tests use: one top bar (Exit, the page name as the h1, the saved state, a Published switch, Save,
// Preview, Save and publish), a left panel that shows one screen at a time (the section list, one section's fields, the add
// picker, or Page settings) and a live preview iframe. Save is a fetch that answers JSON, so the URL does not change;
// "Save and publish" reloads the screen on ?saved=1.
test.describe.configure({ mode: 'serial' });

const side = (page: Page) => page.locator('[data-ve-side]');
const topBar = (page: Page) => page.locator('.sp-editor-bar');
const savedState = (page: Page) => page.locator('[data-ve-saved]');
const items = (page: Page) => page.locator('li[data-section-item]');
const selected = (page: Page) => page.locator('li[data-section-item][data-selected]');
const rowOf = (page: Page, label: string) => items(page).filter({ has: page.locator('.ve-row-label', { hasText: label }) });
const labels = async (page: Page) => (await items(page).locator('.ve-row-label').allTextContents()).map((text) => text.trim());
const box = (scope: Locator, name: string) => scope.getByRole('textbox', { name, exact: true });
const publishedSwitch = (page: Page) => page.getByRole('switch', { name: 'Published', exact: true });
const previewFrame = (page: Page) => page.frameLocator('iframe[title="Page preview"]');

/** Back to the section list (the editor shows one left-panel screen at a time). */
async function toList(page: Page): Promise<void> {
  if ((await side(page).getAttribute('data-screen')) === 'list') return;
  await side(page).locator('[data-ve-back]:visible').first().click();
  await expect(side(page)).toHaveAttribute('data-screen', 'list');
}

/** Adds a section from the picker cards. The new section opens, so its fields are the `selected` item. */
async function addSection(page: Page, label: string): Promise<void> {
  await toList(page);
  const before = await items(page).count();
  await page.locator('[data-ve-add-open]').click();
  await page.locator('[data-ve-add-type]').filter({ has: page.locator('b', { hasText: label }) }).click();
  await expect(items(page)).toHaveCount(before + 1);
  await expect(side(page)).toHaveAttribute('data-screen', 'settings');
}

/** Opens one section's fields from its row in the list. */
async function openSection(page: Page, label: string): Promise<Locator> {
  await toList(page);
  await rowOf(page, label).locator('.ve-row-label').click();
  await expect(side(page)).toHaveAttribute('data-screen', 'settings');
  return selected(page);
}

async function moveUp(page: Page, label: string): Promise<void> {
  await toList(page);
  const row = rowOf(page, label);
  await row.getByRole('button', { name: `Actions for ${label}` }).click();
  await row.getByRole('menuitem', { name: 'Move up' }).click();
}

async function removeNamed(page: Page, label: string): Promise<void> {
  await toList(page);
  const before = await items(page).count();
  const row = rowOf(page, label);
  await row.getByRole('button', { name: `Actions for ${label}` }).click();
  await row.getByRole('menuitem', { name: 'Remove' }).click();
  await expect(items(page)).toHaveCount(before - 1);
}

/** The top-bar Save: one JSON post to the page route, answered 200, then the saved state reads "Saved". Edit something first. */
async function save(page: Page): Promise<void> {
  const [reply] = await Promise.all([
    page.waitForResponse((res) => res.request().method() === 'POST' && /\/api\/pages\/page_[0-9a-z]{10}/.test(res.url())),
    topBar(page).getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  expect(reply.status()).toBe(200);
  await expect(savedState(page)).toHaveText('Saved');
}

/** "Save and publish": confirms while the page is a draft, posts, and the screen reloads on ?saved=1 with the "Saved." notice. */
async function saveAndPublish(page: Page): Promise<void> {
  page.once('dialog', (dialog) => void dialog.accept());
  await Promise.all([
    page.waitForURL(/[?&]saved=1(?:&|#|$)/),
    topBar(page).getByRole('button', { name: 'Save and publish', exact: true }).click(),
  ]);
  await expect(page.getByText('Saved.')).toBeVisible();
}

async function viteOverlayText(page: Page): Promise<string> {
  const overlay = page.locator('vite-error-overlay');
  if ((await overlay.count()) === 0) return '';
  return overlay.evaluate((el) => ((el.shadowRoot ?? el).textContent ?? '').replace(/[ \t]+\n/g, '\n').trim());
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
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();

  await addSection(page, 'Text block');
  await box(selected(page), 'Text (Markdown)').fill('About the Alpha shop.');
  await expect(savedState(page)).toHaveText('Unsaved changes');
  await save(page);
  // The preview frame shows the page: the live render, or (when the endpoint cannot render) the saved page after Save.
  await expect(previewFrame(page).locator('body')).toContainText('About the Alpha shop.', { timeout: 15_000 });
  const start = await labels(page);

  await addSection(page, 'Hero banner');
  await addSection(page, 'Product grid');
  await toList(page);
  expect(await labels(page)).toEqual([...start, 'Hero banner', 'Product grid']);

  await moveUp(page, 'Hero banner');
  await expect.poll(() => labels(page)).toEqual([...start.slice(0, -1), 'Hero banner', start.at(-1), 'Product grid']);

  const hero = await openSection(page, 'Hero banner');
  await box(hero, 'Heading').fill(`E2E hero ${suffix}`);
  const textBlock = await openSection(page, 'Text block');
  await box(textBlock, 'Text (Markdown)').fill(`About the Alpha shop. E2E edit ${suffix}.`);
  await saveAndPublish(page);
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
  const section = selected(page);
  await box(section, 'Heading').fill(heading);
  await box(section, 'Text (Markdown)').fill(`Returns accepted within **30 days** (${suffix}).`);
  await saveAndPublish(page);

  await page.goto(storeUrl(activeStore(), `/pages/${slug}`));
  await expect(page.getByRole('heading', { name: heading })).toBeVisible();
  await expect(page.locator('strong', { hasText: '30 days' })).toBeVisible();

  await page.goto(adminUrl(activeStore(), `/pages/${id}/edit`));
  await removeNamed(page, 'Text block');
  await save(page);
  expect(await labels(page)).toEqual([]);
});

test('Page settings (title) and the top-bar Published switch save with Save, and unpublishing hides the page again', async ({ page, api, browser }) => {
  const suffix = unique();
  const slug = `e2e-switch-${suffix}`;
  const renamed = `E2E Renamed ${suffix}`;
  const { id } = await api.createPage(`E2E Switch ${suffix}`, slug);
  await page.goto(adminUrl(activeStore(), `/pages/${id}/edit`));
  await expect(page.locator('[data-ve-pub-status]')).toHaveText('Hidden draft');
  await expect(publishedSwitch(page)).not.toBeChecked();

  await addSection(page, 'Text block');
  await box(selected(page), 'Text (Markdown)').fill(`Switch body ${suffix}.`);

  // Page settings is its own screen; the title there also renames the h1 in the top bar.
  await toList(page);
  await page.locator('[data-ve-meta-open]').click();
  await expect(side(page)).toHaveAttribute('data-screen', 'meta');
  await page.locator('[data-ve-meta-panel] input[name="title"]').fill(renamed);
  await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible();

  await publishedSwitch(page).check();
  await expect(page.locator('[data-ve-pub-status]')).toHaveText('Visible to shoppers');
  await save(page);
  // A saved title reloads the preview frame, which now shows the saved page.
  await expect(previewFrame(page).locator('body')).toContainText(`Switch body ${suffix}.`, { timeout: 15_000 });

  const visitor = await browser.newContext();
  const anonymous = await visitor.newPage();
  expect((await anonymous.goto(storeUrl(activeStore(), `/pages/${slug}`)))!.status()).toBe(200);
  await expect(anonymous.getByText(`Switch body ${suffix}.`)).toBeVisible();

  await publishedSwitch(page).uncheck();
  await expect(page.locator('[data-ve-pub-status]')).toHaveText('Hidden draft');
  await save(page);
  expect((await anonymous.goto(storeUrl(activeStore(), `/pages/${slug}`)))!.status()).toBe(404);
  await visitor.close();
});

test('the Preview link shows a draft page to its signed-in admin @smoke', async ({ page, api }, testInfo) => {
  const suffix = unique();
  const title = `E2E Preview ${suffix}`;
  await page.goto(adminUrl(activeStore(), '/pages/new'));
  await page.locator('input[name="title"]').fill(title);
  await page.locator('input[name="slug"]').fill(`e2e-preview-${suffix}`);
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  trackPage(page, api);
  await addSection(page, 'Text block');
  await box(selected(page), 'Text (Markdown)').fill(`Preview body ${suffix}.`);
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
  const title = `E2E Draft ${suffix}`;
  await page.goto(adminUrl(activeStore(), '/pages/new'));
  await page.locator('input[name="title"]').fill(title);
  await page.locator('input[name="slug"]').fill(slug);
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  trackPage(page, api);

  await addSection(page, 'Text block');
  const section = selected(page);
  await box(section, 'Heading').fill(`Draft heading ${suffix}`);
  await box(section, 'Text (Markdown)').fill(`Draft body ${suffix}.`);
  await expect(publishedSwitch(page)).not.toBeChecked();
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

  await saveAndPublish(page);
  const live = await anonymous.goto(storeUrl(activeStore(), `/pages/${slug}`));
  expect(live!.status()).toBe(200);
  await expect(anonymous.getByText(`Draft body ${suffix}.`)).toBeVisible();
  await expect(anonymous.getByRole('heading', { name: `Draft heading ${suffix}` })).toBeVisible();
  // A shopper's page carries none of the editor's preview markers.
  await expect(anonymous.locator('[data-ve-section]')).toHaveCount(0);
  await shot(anonymous, testInfo, 'c7-page-published-draft');
  await visitor.close();
});

test('a page nobody has edited as sections still shows its old Markdown content', async ({ page }) => {
  await page.goto(storeUrl(activeStore(), '/pages/legacy-markdown'));
  await expect(page.getByRole('heading', { name: 'Old heading' })).toBeVisible();
  await expect(page.getByText('Old Markdown body that nobody has touched.')).toBeVisible();
});

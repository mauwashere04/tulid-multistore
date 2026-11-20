import { expect, test, type Page } from '@playwright/test';
import { A, adminUrl, authFile, shot, storeUrl, unique } from './support/helpers';

// C7: content pages built from sections (Admin -> Pages): add, reorder and remove Hero / Text / Product grid sections, preview
// a draft as an admin, and keep old Markdown pages working until someone edits them.
test.use({ storageState: authFile('owner-a') });

async function openEditor(page: Page, title: string): Promise<void> {
  await page.goto(adminUrl(A, '/pages'));
  await page.getByRole('link', { name: title, exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Edit page' })).toBeVisible();
}

const items = (page: Page) => page.locator('[data-section-item]');
const labels = (page: Page) => items(page).locator('strong').allInnerTexts();
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).click();

async function addSection(page: Page, label: string): Promise<void> {
  const before = await items(page).count();
  await page.getByLabel('Add a section').selectOption({ label });
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(items(page)).toHaveCount(before + 1);
}

async function removeSection(page: Page, label: string, which: 'first' | 'last' = 'first'): Promise<void> {
  const before = await items(page).count();
  const matching = items(page).filter({ has: page.locator('strong', { hasText: label }) });
  await (which === 'first' ? matching.first() : matching.last()).getByRole('button', { name: 'Remove' }).click();
  await expect(items(page)).toHaveCount(before - 1);
}

test('the About page: add a Hero and a Product grid, reorder, edit, show on the store, then remove them again', async ({ page, request }, testInfo) => {
  // Eight form round-trips on a dev server: well past the 60 s default.
  test.setTimeout(240_000);
  const id = unique();
  await openEditor(page, 'About');
  const start = await labels(page);

  // Add Hero banner and Product grid after whatever is there.
  await addSection(page, 'Hero banner');
  await addSection(page, 'Product grid');
  expect(await labels(page)).toEqual([...start, 'Hero banner', 'Product grid']);

  // Reorder: move the Hero up one place.
  const hero = items(page).filter({ has: page.locator('strong', { hasText: 'Hero banner' }) });
  await hero.getByRole('button', { name: 'Up', exact: true }).click();
  await expect.poll(() => labels(page)).toEqual([...start.slice(0, -1), 'Hero banner', start.at(-1), 'Product grid']);

  // Edit the hero's heading and the page's own text, and save.
  const heroNow = items(page).filter({ has: page.locator('strong', { hasText: 'Hero banner' }) });
  await heroNow.getByLabel('Heading', { exact: true }).fill(`E2E hero ${id}`);
  const textBlock = items(page).filter({ has: page.locator('strong', { hasText: 'Text block' }) }).first();
  await textBlock.getByLabel('Text (Markdown)').fill(`About the Alpha shop. E2E edit ${id}.`);
  await save(page);
  await expect(page.getByText('Saved.')).toBeVisible();
  await shot(page, testInfo, 'c7-page-editor', { fullPage: true });

  // The published page shows every section, in order.
  await page.goto(storeUrl(A, '/pages/about'));
  await expect(page.getByText(`E2E hero ${id}`)).toBeVisible();
  await expect(page.getByText(`E2E edit ${id}.`)).toBeVisible();
  await expect(page.locator('[data-page-sections]')).toBeVisible();
  await shot(page, testInfo, 'c7-page-published', { fullPage: true });

  // Put the page back the way it was: remove what this test added, restore the text.
  await openEditor(page, 'About');
  await removeSection(page, 'Product grid');
  await removeSection(page, 'Hero banner');
  await items(page).filter({ has: page.locator('strong', { hasText: 'Text block' }) }).first().getByLabel('Text (Markdown)').fill('About the Alpha shop.');
  await save(page);
  await expect(page.getByText('Saved.')).toBeVisible();
  expect(await labels(page)).toEqual(start);
  const gone = await request.get(storeUrl(A, '/pages/about'));
  expect(await gone.text()).not.toContain(`E2E hero ${id}`);
});

test('a policy page can be edited with the section editor and shows the change', async ({ page }) => {
  const id = unique();
  await openEditor(page, 'Shipping policy');
  const start = await labels(page);
  await addSection(page, 'Text block');
  const added = items(page).last();
  await added.getByLabel('Heading', { exact: true }).fill(`E2E returns ${id}`);
  await added.getByLabel('Text (Markdown)').fill(`Returns accepted within **30 days** (${id}).`);
  await save(page);
  await expect(page.getByText('Saved.')).toBeVisible();

  await page.goto(storeUrl(A, '/pages/shipping-policy'));
  await expect(page.getByRole('heading', { name: `E2E returns ${id}` })).toBeVisible();
  await expect(page.locator('strong', { hasText: '30 days' })).toBeVisible();

  // Put the page back: remove the block this test added (the last one).
  await openEditor(page, 'Shipping policy');
  await removeSection(page, 'Text block', 'last');
  await save(page);
  await expect(page.getByText('Saved.')).toBeVisible();
  expect(await labels(page)).toEqual(start);
});

test('the Preview link shows a draft page to its signed-in admin', async ({ page }, testInfo) => {
  // BUG: the admin session cookie is Path=/app, so the browser never sends it to /pages/<slug>?preview_page=..., the
  // middleware (middleware.ts, resolveAdmin) sees no admin, and the Preview link in the page editor answers 404.
  test.fail(true, 'BUG: Preview link 404s for the admin because the Path=/app session cookie is not sent to /pages/...');
  // A timeout is not an "expected failure", so give the setup steps room when the machine is busy.
  test.setTimeout(240_000);
  const id = unique();
  await page.goto(adminUrl(A, '/pages/new'));
  await page.locator('input[name="title"]').fill(`E2E Preview ${id}`);
  await page.locator('input[name="slug"]').fill(`e2e-preview-${id}`);
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: 'Edit page' })).toBeVisible();
  await addSection(page, 'Text block');
  await items(page).last().getByLabel('Text (Markdown)').fill(`Preview body ${id}.`);
  await save(page);
  await expect(page.getByText('Saved.')).toBeVisible();
  const previewHref = (await page.getByRole('link', { name: 'Preview' }).getAttribute('href'))!;
  await page.goto(storeUrl(A, previewHref));
  await expect(page.getByText(`Preview body ${id}.`)).toBeVisible();
  await shot(page, testInfo, 'c7-page-draft-preview');
});

test('a draft page is a 404 for logged-out visitors (with or without ?preview_page), and publishing makes it render its sections', async ({ page, browser }, testInfo) => {
  const id = unique();
  const slug = `e2e-draft-${id}`;
  await page.goto(adminUrl(A, '/pages/new'));
  await page.locator('input[name="title"]').fill(`E2E Draft ${id}`);
  await page.locator('input[name="slug"]').fill(slug);
  await page.getByRole('button', { name: 'Create draft' }).click();
  await expect(page.getByRole('heading', { name: 'Edit page' })).toBeVisible();

  await addSection(page, 'Text block');
  await items(page).last().getByLabel('Heading', { exact: true }).fill(`Draft heading ${id}`);
  await items(page).last().getByLabel('Text (Markdown)').fill(`Draft body ${id}.`);
  await expect(page.getByLabel('Published')).not.toBeChecked();
  await save(page);
  await expect(page.getByText('Saved.')).toBeVisible();

  // The editor's Preview link names this page.
  const previewHref = await page.getByRole('link', { name: 'Preview' }).getAttribute('href');
  expect(previewHref).toMatch(new RegExp(`^/pages/${slug}\\?preview_page=page_`));

  // A logged-out visitor gets a 404, with or without the preview parameter.
  const visitor = await browser.newContext();
  const anonymous = await visitor.newPage();
  const plain = await anonymous.goto(storeUrl(A, `/pages/${slug}`));
  expect(plain!.status()).toBe(404);
  const sneaky = await anonymous.goto(storeUrl(A, previewHref!));
  expect(sneaky!.status()).toBe(404);
  await expect(anonymous.getByText(`Draft body ${id}.`)).toHaveCount(0);

  // Publish: now everyone sees it, built from its section.
  await page.goto(adminUrl(A, '/pages'));
  await page.getByRole('link', { name: `E2E Draft ${id}`, exact: true }).click();
  // Publishing a draft asks "Publish this page?" first.
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Save and publish' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  const live = await anonymous.goto(storeUrl(A, `/pages/${slug}`));
  expect(live!.status()).toBe(200);
  await expect(anonymous.getByText(`Draft body ${id}.`)).toBeVisible();
  await expect(anonymous.getByRole('heading', { name: `Draft heading ${id}` })).toBeVisible();
  await shot(anonymous, testInfo, 'c7-page-published-draft');
  await visitor.close();
});

test('a page nobody has edited as sections still shows its old Markdown content', async ({ page }) => {
  await page.goto(storeUrl(A, '/pages/legacy-markdown'));
  await expect(page.getByRole('heading', { name: 'Old heading' })).toBeVisible();
  await expect(page.getByText('Old Markdown body that nobody has touched.')).toBeVisible();
});

import { expect, test } from '@playwright/test';
import { A, B, PLATFORM_ORIGIN, authFile, shot, unique } from './support/helpers';

// The operator console at /op on the platform host. Signed in as the operator by global-setup (the real emailed-link flow).
test.use({ storageState: authFile('operator') });

test('the dashboard lists the stores with their address, status and currency', async ({ page }, testInfo) => {
  await page.goto(`${PLATFORM_ORIGIN}/op`);
  await expect(page.getByRole('heading', { name: 'Stores and sites' })).toBeVisible();
  await page.goto(`${PLATFORM_ORIGIN}/op/tools`);
  await expect(page.getByRole('heading', { name: 'Platform tools' })).toBeVisible();
  await expect(page.locator('#d1-counter')).toContainText('D1 used:');
  await page.goto(`${PLATFORM_ORIGIN}/op`);

  const rowA = page.locator(`tr[data-slug="${A.slug}"]`);
  await expect(rowA).toContainText('e2e-a.localhost');
  await expect(rowA).toContainText('Live');
  await expect(rowA).toContainText(/usd/i);

  const rowB = page.locator(`tr[data-slug="${B.slug}"]`);
  await expect(rowB).toContainText('none');
  await expect(rowB).toContainText(`/s/${B.slug}`);
  await shot(page, testInfo, 'platform-dashboard', { fullPage: true });
});

test('adding a store with no domain serves it at /s/<slug> at once, and it has a detail page', async ({ page, request }, testInfo) => {
  const slug = `e2e-new-${unique(testInfo)}`;
  await page.goto(`${PLATFORM_ORIGIN}/op/stores/new`);

  const form = page.locator('#create-form');
  await form.getByRole('textbox', { name: /^Slug/ }).fill(slug);
  await form.getByLabel('Store name', { exact: true }).fill(`New Shop ${slug}`);
  await form.getByLabel('Owner email', { exact: true }).fill(`owner-${slug}@e2e.test`);
  await form.getByLabel('Currency', { exact: true }).selectOption('usd');
  // Domain left empty on purpose: the store starts on /s/<slug>.
  await form.getByRole('button', { name: 'Create store' }).click();
  await expect(page).toHaveURL(`${PLATFORM_ORIGIN}/op`);
  await expect(page.getByText(`Store ${slug} created.`)).toBeVisible();

  const row = page.locator(`tr[data-slug="${slug}"]`);
  await expect(row).toBeVisible();
  await expect(row).toContainText(`/s/${slug}`);
  await shot(page, testInfo, 'platform-store-created', { fullPage: true });

  // Reachable at once at /s/<slug>.
  // A brand-new store has not finished the owner's setup wizard, so its storefront sends visitors to the setup page
  // (that is the store answering, not a 404). An unknown slug, in contrast, is a plain 404.
  const home = await request.get(`${PLATFORM_ORIGIN}/s/${slug}/`, { maxRedirects: 0 });
  expect(home.status()).toBe(302);
  expect(home.headers()['location']).toContain('/app/setup');
  expect((await request.get(`${PLATFORM_ORIGIN}/s/no-such-store-${slug}/`, { maxRedirects: 0 })).status()).toBe(404);

  // Its own detail page.
  await page.goto(`${PLATFORM_ORIGIN}/op/stores/${slug}`);
  await expect(page).toHaveURL(`${PLATFORM_ORIGIN}/op/stores/${slug}`);
  await expect(page.locator('main, body').first()).toContainText(slug);
  await shot(page, testInfo, 'platform-store-detail');
});

test('the retired /admin and /platform URLs permanently redirect to /app and /op', async ({ request }) => {
  const moved = async (from: string, to: string) => {
    const res = await request.get(from, { maxRedirects: 0 });
    expect(res.status(), `${from} should be a 301`).toBe(301);
    expect(res.headers()['location']).toBe(to);
  };
  await moved(`${PLATFORM_ORIGIN}/platform`, '/op');
  await moved(`${PLATFORM_ORIGIN}/platform/login?next=1`, '/op/login?next=1');
  await moved(`${A.origin}/admin`, '/app');
  await moved(`${A.origin}/admin/orders/5?tab=items`, '/app/orders/5?tab=items');
  await moved(`${A.origin}/admin/login`, '/app/login');
  await moved(`${A.origin}/api/admin/users`, '/app/api/users');
});

test('a store host never serves the operator console', async ({ request }) => {
  for (const path of ['/op', '/op/login']) {
    expect((await request.get(`${A.origin}${path}`, { maxRedirects: 0 })).status()).toBe(404);
  }
});

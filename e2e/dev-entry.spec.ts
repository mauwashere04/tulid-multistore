import { expect, test } from '@playwright/test';
import { PLATFORM_ORIGIN } from './support/helpers';

test('localhost:8787/ redirects to /op, and an unknown path is the platform 404 @smoke', async ({ page, request }) => {
  const root = await request.get('http://localhost:8787/', { maxRedirects: 0 });
  expect(root.status()).toBe(302);
  expect(root.headers()['location']).toBe('/op');

  const platform = await request.get(`${PLATFORM_ORIGIN}/`, { maxRedirects: 0 });
  expect(platform.status()).toBe(302);
  expect(platform.headers()['location']).toBe('/op');

  const missing = await request.get(`${PLATFORM_ORIGIN}/e2e-missing-page`);
  expect(missing.status()).toBe(404);
  const html = await missing.text();
  expect(html).toContain('<h1>Page not found</h1>');
  expect(html).toContain('tulid platform');
  expect(html).toContain('href="/op"');
  expect(html).toContain('href="/api/dev-links"');
  expect(html).not.toContain('alpha');
  expect(html).not.toContain('e2e-a');

  const res = await page.goto(`${PLATFORM_ORIGIN}/e2e-missing-page`);
  expect(res?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Operator console' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign-in links' })).toBeVisible();
});

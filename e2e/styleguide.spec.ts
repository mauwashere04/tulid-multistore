import { mkdirSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { A } from './support/helpers';

const OUT = 'e2e-results/design-match/round1';

async function shot(page: Page, testInfo: TestInfo, name: string, locator?: ReturnType<Page['locator']>): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const file = `${OUT}/${name}-${testInfo.project.name}.png`;
  if (locator) await locator.screenshot({ path: file });
  else await page.screenshot({ path: file, fullPage: true });
}

test('the admin styleguide renders at 1440 and 390 with no console errors @smoke', async ({ page }, testInfo) => {
  const errors: string[] = [];
  let watch = true;
  page.on('console', (msg) => {
    if (watch && msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (error) => {
    if (watch) errors.push(error.message);
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  const res = await page.goto(`${A.origin}/app/_styleguide`);
  expect(res?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Admin components' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add product' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'KPI cards' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /Product/ }).first()).toBeVisible();
  await shot(page, testInfo, 'styleguide-1440');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${A.origin}/app/_styleguide`);
  await expect(page.getByRole('heading', { name: 'Admin components' })).toBeVisible();
  await shot(page, testInfo, 'styleguide-390');
  expect(errors, errors.join('\n')).toEqual([]);
  watch = false;

  await page.setViewportSize({ width: 1440, height: 900 });
  const root = 'C:/dev/grok-bot-assets/tulid/storepier/design/handoff/html/admin';
  await page.goto(`file:///${root}/03-dashboard.html`);
  await shot(page, testInfo, 'ref-dashboard-kpi', page.locator('.grid.g4'));
  await page.goto(`file:///${root}/05-products.html`);
  await shot(page, testInfo, 'ref-products-table', page.locator('table.tbl').first());
  await page.goto(`file:///${root}/07-product-edit.html`);
  await shot(page, testInfo, 'ref-product-fields', page.locator('section.card').nth(2));
  await shot(page, testInfo, 'ref-product-badges', page.locator('table.tbl').first());
});

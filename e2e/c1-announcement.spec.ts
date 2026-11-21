import type { Page } from '@playwright/test';
import { expect, test } from './support/test';
import { activeStore, adminUrl, localInput, shot, storeUrl, unique } from './support/helpers';

// C1: the announcement bar. This file has its own store per project. Each test writes the whole bar, so nothing is left for the next one.
test.describe.configure({ mode: 'serial' });

interface Bar {
  enabled?: boolean;
  text: string;
  href?: string;
  linkLabel?: string;
  bg?: string;
  fg?: string;
  dismissible?: boolean;
  from?: string;
  to?: string;
}

async function saveBar(page: Page, bar: Bar): Promise<void> {
  await page.goto(adminUrl(activeStore(), '/announcement'));
  await page.getByRole('checkbox', { name: /^Show the bar/ }).setChecked(bar.enabled ?? true);
  await page.locator('input[name="text"]').fill(bar.text);
  await page.getByLabel('Link URL (optional)', { exact: true }).fill(bar.href ?? '');
  await page.getByRole('textbox', { name: /^Link label/ }).fill(bar.linkLabel ?? '');
  await page.getByLabel('Background', { exact: true }).fill(bar.bg ?? '');
  await page.getByLabel('Text', { exact: true }).fill(bar.fg ?? '');
  await page.getByRole('checkbox', { name: /^Let shoppers close it/ }).setChecked(bar.dismissible ?? false);
  await page.getByLabel('Show from', { exact: true }).fill(bar.from ?? '');
  await page.getByLabel('Hide after', { exact: true }).fill(bar.to ?? '');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-flash]')).toHaveText('Announcement bar saved');
}

test('a live bar shows its message, link and colours on the storefront @smoke', async ({ page }, testInfo) => {
  const text = `E2E sale ${unique()}: free shipping`;
  await saveBar(page, { text, href: '/products', linkLabel: 'Shop now', bg: '#112233', fg: '#ffeedd' });
  await expect(page.locator('[data-announcement-status]')).toContainText('Live on your storefront');
  await shot(page, testInfo, 'c1-announcement-admin');

  await page.goto(storeUrl(activeStore(), '/'));
  const bar = page.locator('[data-announcement]');
  await expect(bar).toBeVisible();
  await expect(bar).toContainText(text);
  await expect(bar).toHaveCSS('background-color', 'rgb(17, 34, 51)');
  await expect(bar).toHaveCSS('color', 'rgb(255, 238, 221)');
  const link = bar.getByRole('link', { name: 'Shop now' });
  await expect(link).toHaveAttribute('href', '/products');
  // Dismissible is off, so there is no close button.
  await expect(bar.getByRole('button', { name: 'Close announcement' })).toHaveCount(0);
  await shot(page, testInfo, 'c1-announcement-bar');
});

test('a shopper can close a dismissible bar, it stays closed on reload, and a new message brings it back', async ({ page }, testInfo) => {
  const text = `E2E dismiss ${unique()}`;
  await saveBar(page, { text, dismissible: true });

  await page.goto(storeUrl(activeStore(), '/'));
  const bar = page.locator('[data-announcement]');
  await expect(bar).toBeVisible();
  await page.getByRole('button', { name: 'Close announcement' }).click();
  await expect(bar).toBeHidden();
  await shot(page, testInfo, 'c1-announcement-dismissed');

  await page.reload();
  await expect(page.locator('[data-announcement]')).toBeHidden();
  // Another page of the same store keeps it closed too.
  await page.goto(storeUrl(activeStore(), '/products'));
  await expect(page.locator('[data-announcement]')).toBeHidden();

  // Editing the message is a different announcement: the dismissal no longer applies.
  await saveBar(page, { text: `${text} (updated)`, dismissible: true });
  await page.goto(storeUrl(activeStore(), '/'));
  await expect(page.locator('[data-announcement]')).toBeVisible();
});

test('a bar scheduled for the future is not shown yet', async ({ page }) => {
  const text = `E2E future ${unique()}`;
  await saveBar(page, { text, from: localInput(60), to: localInput(180) });
  await expect(page.locator('[data-announcement-status]')).toContainText('Scheduled. Not showing yet.');
  await page.goto(storeUrl(activeStore(), '/'));
  await expect(page.locator('[data-announcement]')).toHaveCount(0);
  await expect(page.getByText(text)).toHaveCount(0);
});

test('a bar whose schedule has ended is not shown', async ({ page }) => {
  const text = `E2E expired ${unique()}`;
  await saveBar(page, { text, from: localInput(-180), to: localInput(-60) });
  await expect(page.locator('[data-announcement-status]')).toContainText('Ended. Not showing.');
  await page.goto(storeUrl(activeStore(), '/'));
  await expect(page.locator('[data-announcement]')).toHaveCount(0);
});

test('a bar inside its schedule window is shown, and turning it off hides it', async ({ page }) => {
  const text = `E2E window ${unique()}`;
  await saveBar(page, { text, from: localInput(-60), to: localInput(60) });
  await page.goto(storeUrl(activeStore(), '/'));
  await expect(page.locator('[data-announcement]')).toContainText(text);

  await saveBar(page, { enabled: false, text });
  await expect(page.locator('[data-announcement-status]')).toContainText('Off. Your message is saved.');
  await page.goto(storeUrl(activeStore(), '/'));
  await expect(page.locator('[data-announcement]')).toHaveCount(0);
});

test('a bad colour is refused with an inline error and nothing is saved', async ({ page }) => {
  await page.goto(adminUrl(activeStore(), '/announcement'));
  await page.locator('input[name="text"]').fill('E2E bad colour');
  await page.getByLabel('Background', { exact: true }).fill('not-a-colour');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Nothing was saved');
});

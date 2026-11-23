import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEV_OPERATOR_EMAIL, DEV_PASSWORD, devOwnerEmail } from '../tools/lib/dev-accounts.mjs';

// Dev Fill in on the sample store and the operator console. Both widths are taken here.
const OUT = join(process.cwd(), 'e2e-results', 'design-match', 'round4c');
const ALPHA = 'http://alpha.localhost:8787';
const PLATFORM = 'http://platform.localhost:8787';
const CAPTION = 'Sign in with your password or a 6-digit email code.';

test.describe.configure({ mode: 'serial' });
test.use({ storageState: { cookies: [], origins: [] } });
test.beforeEach(({ }, testInfo) => {
  testInfo.skip(testInfo.project.name !== 'desktop', 'both widths are captured in the desktop project');
});

function frame(width: number): { width: number; height: number } {
  return { width, height: width === 1440 ? 900 : 844 };
}

async function save(page: Page, file: string, width: number): Promise<void> {
  await page.setViewportSize(frame(width));
  const dest = join(OUT, file);
  mkdirSync(dirname(dest), { recursive: true });
  const buffer = await page.screenshot({ scale: 'css' });
  writeFileSync(dest, buffer);
}

async function fillCredentials(page: Page, email: string): Promise<void> {
  await page.getByRole('button', { name: 'Fill in', exact: true }).click();
  await expect(page.locator('#email')).toHaveValue(email);
  await expect(page.locator('#password')).toHaveValue(DEV_PASSWORD);
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Account menu' }).click();
  const button = page.getByRole('button', { name: 'Sign out', exact: true });
  if (await button.count()) {
    await button.click();
    return;
  }
  await page.getByRole('link', { name: 'Sign out', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
}

async function signInWithCode(page: Page, email: string): Promise<void> {
  await fillCredentials(page, email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByRole('button', { name: 'Fill in code' }).click();
  await expect(page.locator('#code')).toHaveValue(/^\d{6}$/);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('dev Fill in signs in on the store and the platform @smoke @signin', async ({ page }) => {
  test.setTimeout(180_000);
  const owner = devOwnerEmail('alpha');

  await page.goto(`${ALPHA}/app/login`);
  await expect(page.getByRole('heading', { name: 'Sign in to your store' })).toBeVisible();
  await expect(page.getByText(CAPTION)).toBeVisible();
  await expect(page.getByText(owner)).toBeVisible();
  await save(page, 'app-signin-1440.png', 1440);
  await save(page, 'app-signin-390.png', 390);

  await fillCredentials(page, owner);
  await save(page, 'app-signin-filled.png', 1440);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/?$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  await signOut(page);
  await expect(page).toHaveURL(/\/app\/login$/);
  await signInWithCode(page, owner);
  await expect(page).toHaveURL(/\/app\/?$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  await page.context().clearCookies();
  await page.goto(`${PLATFORM}/op/login`);
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByText(CAPTION)).toBeVisible();
  await expect(page.getByText(DEV_OPERATOR_EMAIL)).toBeVisible();
  await save(page, 'op-signin-1440.png', 1440);
  await save(page, 'op-signin-390.png', 390);

  await fillCredentials(page, DEV_OPERATOR_EMAIL);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/op\/?$/);
  await expect(page.getByRole('heading', { name: 'Stores and sites' })).toBeVisible();

  await signOut(page);
  await expect(page).toHaveURL(/\/op\/login$/);
  await signInWithCode(page, DEV_OPERATOR_EMAIL);
  await expect(page).toHaveURL(/\/op\/?$/);
  await expect(page.getByRole('heading', { name: 'Stores and sites' })).toBeVisible();
});

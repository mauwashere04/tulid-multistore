import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { signLink } from '../tools/lib/links.mjs';
import {
  A,
  B,
  BOTH_OWNER,
  DEV_PASSWORD,
  OPERATOR,
  PLATFORM_ORIGIN,
  adminUrl,
  authAccount,
  operatorEmail,
  shot,
} from './support/helpers';

// Password is the primary sign-in for /op and /app. A 6-digit code is the alternative.
// Customers (/account) have a code and no password. Nothing signs anyone in on a GET.
const SENT = 'If that account exists, we sent a code.';
const INVALID = 'This link is invalid, expired, or already used.';

async function screen(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  mkdirSync('e2e-results/auth-screens', { recursive: true });
  const file = `e2e-results/auth-screens/${name}-${testInfo.project.name}.png`;
  await page.screenshot({ path: file, fullPage: true });
  await shot(page, testInfo, name);
}

async function signInWithPassword(page: Page, loginUrl: string, email: string): Promise<void> {
  await page.goto(loginUrl);
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(DEV_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

async function requestCode(page: Page, loginUrl: string, email: string): Promise<string> {
  await page.goto(loginUrl);
  await page.locator('#email-code, #email').last().fill(email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByText(SENT)).toBeVisible();
  return (await page.getByTestId('dev-code').innerText()).trim();
}

test.describe('the same answer for every address', () => {
  for (const [label, loginUrl, known] of [
    ['store admin on its own host', `${A.origin}/app/login`, A.owner],
    ['store admin on the platform host', `${PLATFORM_ORIGIN}/app/login`, B.owner],
    ['operator console', `${PLATFORM_ORIGIN}/op/login`, OPERATOR],
  ] as const) {
    test(`${label}: a known and an unknown address get the identical message`, async ({ page }, testInfo) => {
      await page.goto(loginUrl);
      await page.locator('#email-code, #email').last().fill(known);
      await page.getByRole('button', { name: 'Email me a code' }).click();
      const knownNote = page.getByText(SENT);
      await expect(knownNote).toBeVisible();
      const knownText = (await knownNote.innerText()).trim();
      await page.goto(loginUrl);
      await page.locator('#email-code, #email').last().fill(`nobody-${label.replaceAll(' ', '-')}@e2e.test`);
      await page.getByRole('button', { name: 'Email me a code' }).click();
      await expect(page.getByText(SENT)).toBeVisible();
      expect((await page.getByText(SENT).innerText()).trim()).toBe(knownText);
      await screen(page, testInfo, `auth-sent-${label.replaceAll(' ', '-')}`);
    });
  }
});

test('password sign-in on /app, then sign out, and /app asks for a sign-in again @smoke', async ({ page }, testInfo) => {
  const email = authAccount('a', testInfo.project.name);
  await page.goto(`${A.origin}/app/login`);
  await screen(page, testInfo, 'app-login');
  await signInWithPassword(page, `${A.origin}/app/login`, email);
  await expect(page).toHaveURL(`${A.origin}/app`);
  await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.top .ttl')).toHaveText('Home');
  await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Account menu' }).click();
  await expect(page.locator('#admin-account-menu')).toContainText(email);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(`${A.origin}/app/login`);
  await page.goto(`${A.origin}/app`);
  await expect(page).toHaveURL(`${A.origin}/app/login`);
});

test('operator signs in with a password and with the on-page code', async ({ page }, testInfo) => {
  await page.goto(`${PLATFORM_ORIGIN}/op/login`);
  await screen(page, testInfo, 'op-login');
  await signInWithPassword(page, `${PLATFORM_ORIGIN}/op/login`, operatorEmail(testInfo.project.name));
  await expect(page).toHaveURL(`${PLATFORM_ORIGIN}/op`);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('link', { name: 'Sign out', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(`${PLATFORM_ORIGIN}/op/login`);

  const code = await requestCode(page, `${PLATFORM_ORIGIN}/op/login`, operatorEmail(testInfo.project.name));
  expect(code).toMatch(/^\d{6}$/);
  await screen(page, testInfo, 'op-code-sent');
  await page.getByRole('button', { name: 'Fill in code' }).click();
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(`${PLATFORM_ORIGIN}/op`);
});

test('operator signs in from /op/login and lands on the stores dashboard @smoke', async ({ page }, testInfo) => {
  await signInWithPassword(page, `${PLATFORM_ORIGIN}/op/login`, operatorEmail(testInfo.project.name));
  await expect(page.getByRole('heading', { name: 'Stores and sites' })).toBeVisible();
  await expect(page.locator('#stores-table')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Stores and sites' })).toBeVisible();
  await expect(page.locator('#stores-table')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
});

test('store admin signs in with the on-page code, on its own host and on the platform host', async ({ page }, testInfo) => {
  const hostCode = await requestCode(page, `${A.origin}/app/login`, authAccount('both', testInfo.project.name));
  expect(hostCode).toMatch(/^\d{6}$/);
  await page.getByRole('button', { name: 'Fill in code' }).click();
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(`${A.origin}/app`);

  await page.context().clearCookies();
  const platformCode = await requestCode(page, `${PLATFORM_ORIGIN}/app/login`, authAccount('b', testInfo.project.name));
  expect(platformCode).toMatch(/^\d{6}$/);
  await screen(page, testInfo, 'app-code-sent');
  await page.getByRole('button', { name: 'Fill in code' }).click();
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/?$/);
  expect(new URL(page.url()).searchParams.has('store')).toBe(false);
  await page.goto(`${PLATFORM_ORIGIN}/app/users`);
  await expect(page.getByText(B.owner)).toBeVisible();
  await expect(page.getByText(A.owner)).toHaveCount(0);
});

test('a customer signs in with the on-page code', async ({ page }, testInfo) => {
  await page.goto(`${A.origin}/account/login`);
  await screen(page, testInfo, 'account-login');
  const email = `customer-${testInfo.project.name}@e2e.test`;
  await page.locator('#email').fill(email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByText(SENT)).toBeVisible();
  await expect(page.getByText('Codes last 10 minutes.')).toBeVisible();
  const code = (await page.getByTestId('dev-code').innerText()).trim();
  expect(code).toMatch(/^\d{6}$/);
  await screen(page, testInfo, 'account-code');
  await page.getByRole('button', { name: 'Sign in now' }).click();
  await expect(page).toHaveURL(`${A.origin}/account`);
});

test('an owner of two stores gets a store switcher after one sign-in', async ({ page }, testInfo) => {
  await page.goto(`${PLATFORM_ORIGIN}/app/login`);
  await screen(page, testInfo, 'app-login-platform');
  await signInWithPassword(page, `${PLATFORM_ORIGIN}/app/login`, BOTH_OWNER);
  await expect(page).toHaveURL(`${PLATFORM_ORIGIN}/app/stores`);
  await expect(page.getByRole('heading', { name: 'Your stores' })).toBeVisible();
  await expect(page.getByRole('link', { name: A.name })).toBeVisible();
  await expect(page.getByRole('button', { name: B.name })).toBeVisible();
  await screen(page, testInfo, 'store-switcher');
  await page.getByRole('button', { name: B.name }).click();
  await expect(page).toHaveURL(/\/app\/?$/);
  await page.goto(adminUrl(B, '/users'));
  await expect(page.getByText(B.owner)).toBeVisible();
  await expect(page.getByText(A.owner)).toHaveCount(0);
  await page.goto(`${PLATFORM_ORIGIN}/app/security`);
  await expect(page.getByRole('heading', { name: 'Security' })).toBeVisible();
  await screen(page, testInfo, 'change-password');
});

test('auth screens: forgot password, code entry, a bad code, and the platform 404', async ({ page }, testInfo) => {
  await page.goto(`${PLATFORM_ORIGIN}/app/forgot`);
  await expect(page.getByRole('heading', { name: 'Forgot password' })).toBeVisible();
  await expect(page.getByText('Codes last 10 minutes.')).toBeVisible();
  await screen(page, testInfo, 'forgot-password');

  await page.goto(`${PLATFORM_ORIGIN}/app/code`);
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Use a different email' })).toBeVisible();
  await screen(page, testInfo, 'code-entry');

  await page.locator('#email').fill(A.owner);
  await page.locator('#code').fill('000000');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('.note.er')).toHaveText('That code is invalid, expired, or already used.');
  await screen(page, testInfo, 'code-rejected');

  await page.goto(`${A.origin}/app/reset`);
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await screen(page, testInfo, 'set-password-code');

  await page.goto(`${PLATFORM_ORIGIN}/no-such-page`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await screen(page, testInfo, 'not-found');
});

test('a login link does not sign anyone in', async ({ page }) => {
  await page.goto(`${A.origin}/app/verify?token=not-a-real-token`);
  await expect(page.getByText(INVALID)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue' })).toHaveCount(0);

  const expired = signLink({ kind: 'login', slug: A.slug, email: A.owner, ttlSeconds: -120 });
  await page.goto(`${A.origin}/app/verify?token=${encodeURIComponent(expired.token)}`);
  await expect(page.getByText(INVALID)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue' })).toHaveCount(0);

  await page.goto(`${PLATFORM_ORIGIN}/app/verify?token=bogus`);
  await expect(page.getByText(INVALID)).toBeVisible();
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(/e2e|alpha|bravo|beta|gamma/i);
});

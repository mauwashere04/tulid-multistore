import { expect, test } from '@playwright/test';
import { signLink } from '../tools/lib/links.mjs';
import {
  A,
  B,
  OPERATOR,
  PLATFORM_ORIGIN,
  adminUrl,
  authAccount,
  capturedLinks,
  requestLink,
  shot,
  spendLink,
  spendLinkPathMode,
} from './support/helpers';

// Sign-in is by emailed single-use link only, and the answers never depend on whether an address or a store exists.
// These tests start signed out. Each sign-in uses an account of its own (authAccount): a store sends at most one link per
// address per minute, so reusing an address another test just used would silently send nothing.
const SENT = 'If that account exists, we sent a link.';
const INVALID = 'This link is invalid, expired, or already used.';

const sentMessage = async (page: import('@playwright/test').Page, loginUrl: string, email: string) => {
  await page.goto(loginUrl);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: /sign-in link/i }).click();
  const note = page.getByText(SENT);
  await expect(note).toBeVisible();
  return { text: (await note.innerText()).trim(), url: page.url() };
};

test.describe('generic sign-in answers', () => {
  for (const [label, loginUrl, known] of [
    ['store admin on its own host', `${A.origin}/app/login`, A.owner],
    ['store admin on the platform host', `${PLATFORM_ORIGIN}/app/login`, B.owner],
    ['operator console', `${PLATFORM_ORIGIN}/op/login`, OPERATOR],
  ] as const) {
    test(`${label}: a known and an unknown address get the identical message`, async ({ page }, testInfo) => {
      const withKnown = await sentMessage(page, loginUrl, known);
      const withUnknown = await sentMessage(page, loginUrl, 'nobody-at-all@e2e.test');
      expect(withKnown.text).toContain(SENT);
      expect(withUnknown.text).toBe(withKnown.text);
      expect(withUnknown.url).toBe(withKnown.url);
      await shot(page, testInfo, `auth-neutral-answer-${label.replaceAll(' ', '-')}`);
    });
  }

  test('the platform /app/login is one email-only page: no store picker, and ?store= is ignored', async ({ page, request }) => {
    await page.goto(`${PLATFORM_ORIGIN}/app/login`);
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(page.locator('select')).toHaveCount(0);
    await expect(page.locator('input[name="store"], input[name="slug"]')).toHaveCount(0);
    const text = await page.locator('body').innerText();
    expect(text).not.toContain(A.name);
    expect(text).not.toContain(B.name);

    // The oracle check: a real store and an invented one must produce byte-identical pages.
    const plain = await (await request.get(`${PLATFORM_ORIGIN}/app/login`)).text();
    const real = await (await request.get(`${PLATFORM_ORIGIN}/app/login?store=${B.slug}`)).text();
    const invented = await (await request.get(`${PLATFORM_ORIGIN}/app/login?store=no-such-store-xyz`)).text();
    expect(real).toBe(plain);
    expect(invented).toBe(plain);
  });
});

test('a single-store owner signs in with an emailed link, lands in their store, cannot reuse the link, and signs out', async ({ page, browser, request }, testInfo) => {
  const email = authAccount('a', testInfo.project.name);
  const link = await requestLink(page, request, { loginUrl: `${A.origin}/app/login`, who: A, email });
  expect(link.startsWith(`${A.origin}/app/verify`)).toBe(true);

  // A GET only shows a confirm button: a mail scanner opening the link must not spend it.
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByText(`Continue to the admin as ${email}`)).toBeVisible();
  await page.goto(link);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(`${A.origin}/app`);
  await expect(page.getByRole('link', { name: 'Log out' })).toBeVisible();
  await shot(page, testInfo, 'auth-owner-landed-in-store');

  // The same link, opened by someone else (a fresh browser), is spent.
  const stranger = await browser.newContext();
  const strangerPage = await stranger.newPage();
  await spendLink(strangerPage, link);
  await expect(strangerPage.getByText(INVALID)).toBeVisible();
  await expect(strangerPage.getByRole('alert')).not.toContainText(A.name);
  await expect(strangerPage).not.toHaveURL(/\/app\/?$/);
  await stranger.close();

  // Sign out: the session is gone and /app asks for a sign-in again.
  await page.getByRole('link', { name: 'Log out' }).click();
  await expect(page).toHaveURL(`${A.origin}/app/login`);
  await page.goto(`${A.origin}/app`);
  await expect(page).toHaveURL(`${A.origin}/app/login`);
});

test('a slug-only store owner signs in on the platform host by pressing the button on the emailed link', async ({ page, request }, testInfo) => {
  // BUG: on the platform host the confirm form posts the token in the body only, but addressing.ts adminTenant() reads a link's
  // store from the URL query only, so POST /app/verify is redirected (307) back to /app/login and nobody is signed in.
  test.fail(true, 'BUG: slug-only store sign-in link cannot be spent on the platform host (POST /app/verify has no ?token=)');
  const email = authAccount('b', testInfo.project.name);
  const link = await requestLink(page, request, { loginUrl: `${PLATFORM_ORIGIN}/app/login`, who: B, email });
  expect(link.startsWith(`${PLATFORM_ORIGIN}/app/verify`)).toBe(true);
  await spendLink(page, link);
  await expect(page).toHaveURL(`${PLATFORM_ORIGIN}/app`);
});

test('a slug-only store owner (link spent with the token in the URL) lands in their own store and sees only its people', async ({ page, request }, testInfo) => {
  // An account of its own: a second link for the address used by the BUG test above would not be sent within a minute.
  const email = authAccount('bw', testInfo.project.name);
  const link = await requestLink(page, request, { loginUrl: `${PLATFORM_ORIGIN}/app/login`, who: B, email });
  await spendLinkPathMode(page, link);
  await expect(page).toHaveURL(`${PLATFORM_ORIGIN}/app`);
  // The Users page lists only the signed-in store's people: store B's owner is there, store A's is not.
  await page.goto(`${PLATFORM_ORIGIN}/app/users`);
  await expect(page.getByText(B.owner)).toBeVisible();
  await expect(page.getByText(A.owner)).toHaveCount(0);
});

test('an owner of two stores gets one link per store and each link opens only its own store', async ({ page, request }, testInfo) => {
  const email = authAccount('both', testInfo.project.name);
  const knownA = new Set((await capturedLinks(request, A, email)).map((l) => l.url));
  const knownB = new Set((await capturedLinks(request, B, email)).map((l) => l.url));

  await page.goto(`${PLATFORM_ORIGIN}/app/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: /sign-in link/i }).click();
  // The visitor learns nothing about how many stores they own.
  await expect(page.getByText(SENT)).toBeVisible();
  const body = await page.locator('body').innerText();
  expect(body).not.toContain(A.name);
  expect(body).not.toContain(B.name);

  let linkA: string | undefined;
  let linkB: string | undefined;
  await expect
    .poll(
      async () => {
        linkA = (await capturedLinks(request, A, email)).map((l) => l.url).find((u) => !knownA.has(u));
        linkB = (await capturedLinks(request, B, email)).map((l) => l.url).find((u) => !knownB.has(u));
        return Boolean(linkA && linkB);
      },
      { message: 'one sign-in link for each of the two stores', timeout: 20_000 },
    )
    .toBe(true);
  expect(linkA).not.toBe(linkB);

  // Link for store A: signs in to A (its own host) and shows A's people only.
  await spendLink(page, linkA!);
  await expect(page).toHaveURL(`${A.origin}/app`);
  await page.goto(adminUrl(A, '/users'));
  await expect(page.getByText(A.owner)).toBeVisible();
  await expect(page.getByText(B.owner)).toHaveCount(0);
  await shot(page, testInfo, 'auth-two-store-owner-store-a');
});

test('a forged, expired or garbage link shows the same neutral page and names no store', async ({ page }) => {
  const garbage = await (async () => {
    await page.goto(`${A.origin}/app/verify?token=not-a-real-token`);
    return page;
  })();
  await expect(garbage.getByText(INVALID)).toBeVisible();
  await expect(garbage.getByRole('button', { name: 'Continue' })).toHaveCount(0);

  // Correctly signed with this server's AUTH_SECRET but already past its expiry time.
  const expired = signLink({ kind: 'login', slug: A.slug, email: A.owner, ttlSeconds: -120 });
  await page.goto(`${A.origin}/app/verify?token=${encodeURIComponent(expired.token)}`);
  await expect(page.getByText(INVALID)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue' })).toHaveCount(0);

  // On the platform host a token that names no store gives the same page, and the page names no store at all.
  await page.goto(`${PLATFORM_ORIGIN}/app/verify?token=bogus`);
  await expect(page.getByText(INVALID)).toBeVisible();
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(/e2e|alpha|bravo|beta|gamma/i);
});

test('operator: signs in at /op/login by emailed link, sees the console, and signs out', async ({ page, request }) => {
  // The operator's one-link-a-minute cooldown is kept in KV; the dev-only fixture route clears it.
  await request.post(`${PLATFORM_ORIGIN}/api/dev-platform`, { form: { action: 'reset' }, headers: { origin: PLATFORM_ORIGIN } });
  const link = await requestLink(page, request, { loginUrl: `${PLATFORM_ORIGIN}/op/login`, who: 'operator', email: OPERATOR });
  await spendLink(page, link);
  await expect(page).toHaveURL(`${PLATFORM_ORIGIN}/op`);
  await expect(page.getByRole('heading', { name: 'Stores' })).toBeVisible();
  // Sign out is a same-origin POST (the console's logout form); this browser's session cookie goes with the request.
  const out = await page.request.post(`${PLATFORM_ORIGIN}/op/logout`, { form: {}, headers: { origin: PLATFORM_ORIGIN }, maxRedirects: 0 });
  expect(out.status()).toBe(303);
  await page.goto(`${PLATFORM_ORIGIN}/op`);
  await expect(page).toHaveURL(`${PLATFORM_ORIGIN}/op/login`);
});

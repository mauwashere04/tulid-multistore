import { expect, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';
import { deflateSync } from 'node:zlib';
import { join } from 'node:path';
import { signSession } from '../../tools/lib/links.mjs';
import { DEV_PASSWORD, PLATFORM_ORIGIN, STORE_A, STORE_B } from './fixtures.mjs';

export { B_IDS, BOTH_OWNER, DEV_PASSWORD, OPERATOR, PLATFORM_ORIGIN, STORE_A, STORE_B, authAccount, operatorEmail } from './fixtures.mjs';

export interface Store {
  slug: string;
  name: string;
  host: string | null;
  origin: string;
  owner: string;
  userId: number;
}
export const A: Store = STORE_A;
export const B: Store = STORE_B;

/** The writer spec's store, set by e2e/support/test.ts for the duration of each test. One test runs per worker. */
export interface E2EScope {
  store: Store;
  project: string;
  workerIndex: number;
}
let currentScope: E2EScope | undefined;
export function beginScope(scope: E2EScope): void {
  currentScope = scope;
}
export function endScope(): void {
  currentScope = undefined;
}
export function activeStore(): Store {
  if (!currentScope) throw new Error('activeStore() called outside a writer spec');
  return currentScope.store;
}

/** Signed-in browser sessions made once by global-setup.ts (the operator, through the real emailed-link flow). */
export const AUTH_DIR = join(process.cwd(), 'e2e', '.auth');
export const authFile = (persona: 'operator') => join(AUTH_DIR, `${persona}.json`);

const SESSION_TTL = 7 * 24 * 60 * 60;

/** Opaque admin session cookie (sp-app, Path=/). A slug-only store's cookie is on the platform host. */
export function sessionFor(store: Store, ttlSeconds = SESSION_TTL) {
  const value = signSession({ slug: store.slug, userId: store.userId, role: 'owner', version: 1, ttlSeconds });
  const domain = store.host ? store.host.replace(/:\d+$/, '') : 'platform.localhost';
  return {
    cookies: [
      {
        name: 'sp-app',
        value,
        domain,
        path: '/',
        httpOnly: true,
        secure: false,
        sameSite: 'Lax' as const,
        expires: Math.floor(Date.now() / 1000) + ttlSeconds,
      },
    ],
    origins: [] as [],
  };
}

/** Where a store's public pages live: its own host, or /s/<slug> on the platform host for a slug-only store. */
export const storeBase = (s: Store): string => (s.host ? s.origin : `${PLATFORM_ORIGIN}/s/${s.slug}`);
export const storeUrl = (s: Store, path = '/'): string => `${storeBase(s)}${path}`;
/** Where its admin lives: /app on its own host, or /app on the platform host (the session names the store). */
export const adminBase = (s: Store): string => (s.host ? s.origin : PLATFORM_ORIGIN);
export const adminUrl = (s: Store, path = ''): string => `${adminBase(s)}/app${path}`;

// ── emailed sign-in links, read from the dev-only link viewer (/api/dev-links, BENCH_ENABLED=1) ────────────────────
export interface CapturedLink {
  at: string;
  slug: string;
  email: string;
  kind: 'login' | 'invite';
  url: string;
}

export async function capturedLinks(
  request: APIRequestContext,
  who: Store | 'operator',
  email: string,
  kind: 'login' | 'invite' = 'login',
): Promise<CapturedLink[]> {
  const base = who === 'operator' ? PLATFORM_ORIGIN : adminBase(who);
  // On the platform host the viewer needs ?slug= to show a store's links (without it, it shows the operator's).
  const slug = who !== 'operator' && !who.host ? `&slug=${who.slug}` : '';
  const res = await request.get(`${base}/api/dev-links?email=${encodeURIComponent(email)}&kind=${kind}${slug}`);
  expect(res.ok(), `link viewer answered ${res.status()}: is BENCH_ENABLED=1 in .dev.vars?`).toBeTruthy();
  return ((await res.json()) as { links: CapturedLink[] }).links;
}

/** The sign-in email box. Store forms label it "Email"; the operator form labels it "Operator email". Exact, so a store name cannot match. */
export function emailField(page: Page) {
  return page.getByLabel('Email', { exact: true }).or(page.getByLabel('Operator email', { exact: true }));
}

/**
 * Submit the sign-in form at `loginUrl` for `email` and return the link the app "emailed" (captured, not sent).
 * Delivery runs after the response, so this waits for the new link instead of assuming it is there.
 */
export async function requestLink(
  page: Page,
  request: APIRequestContext,
  opts: { loginUrl: string; who: Store | 'operator'; email: string; linksEmail?: string },
): Promise<string> {
  const known = new Set((await capturedLinks(request, opts.who, opts.linksEmail ?? opts.email)).map((l) => l.url));
  await page.goto(opts.loginUrl);
  await emailField(page).fill(opts.email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByText('If that account exists, we sent a code.')).toBeVisible();
  let fresh: CapturedLink | undefined;
  await expect
    .poll(
      async () => {
        const links = await capturedLinks(request, opts.who, opts.linksEmail ?? opts.email);
        fresh = links.filter((l) => !known.has(l.url)).at(-1);
        return fresh?.url ?? null;
      },
      { message: `a sign-in link for ${opts.email}`, timeout: 20_000 },
    )
    .not.toBeNull();
  return fresh!.url;
}

/** Open an emailed link and press its single confirm button (a GET never spends the link). */
export async function spendLink(page: Page, url: string): Promise<void> {
  await page.goto(url);
  // Scoped to the form: `astro dev` adds its own toolbar buttons to every page.
  await page.getByRole('button', { name: 'Continue' }).click();
}

/** Sign in with the documented local password. Leaves the page on `landing`. */
export async function signIn(
  page: Page,
  _request: APIRequestContext,
  opts: { loginUrl: string; who: Store | 'operator'; email: string; landing: RegExp; password?: string },
): Promise<void> {
  await page.goto(opts.loginUrl);
  await page.locator('#email').fill(opts.email);
  await page.locator('#password').fill(opts.password ?? DEV_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(opts.landing);
}

// ── screenshots ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Save a screenshot named `<name>-<project>.png` (for example c1-announcement-bar-desktop.png) and attach it to the report. */
export async function shot(page: Page, testInfo: TestInfo, name: string, opts: { fullPage?: boolean } = {}): Promise<void> {
  const file = `${name}-${testInfo.project.name}.png`;
  const path = testInfo.outputPath(file);
  await page.screenshot({ path, fullPage: opts.fullPage ?? false });
  await testInfo.attach(file, { path, contentType: 'image/png' });
}

// ── test images ─────────────────────────────────────────────────────────────────────────────────────────────────────
const CRC_TABLE = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
const crc32 = (buf: Buffer): number => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer): Buffer => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};

/** A solid-colour PNG of the given size, built in memory (no fixture files to keep). */
export function makePng(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = r;
    row[2 + x * 3] = g;
    row[3 + x * 3] = b;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Upload one image to a store's media library through the Media page, as an admin would. */
export async function uploadImage(page: Page, store: Store, name: string, png: Buffer): Promise<void> {
  await page.goto(adminUrl(store, '/media'));
  await page.locator('input[type="file"][name="files"]').setInputFiles({ name, mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: 'Upload' }).click();
  await expect(page.getByRole('img', { name })).toBeVisible();
}

/** In any form with a media picker: open it and choose the library image called `name`. */
export async function chooseFromMedia(page: Page, name: string, pickerId?: string): Promise<void> {
  const root = pickerId ? page.locator(`[data-media-picker="${pickerId}"]`) : page.locator('[data-media-picker]').first();
  await root.getByRole('button', { name: /Choose/ }).first().click();
  await root.getByRole('dialog').getByRole('button', { name }).click();
}

/** Today's date plus `minutes`, as the `YYYY-MM-DDTHH:mm` a datetime-local input takes (the stores run in UTC). */
export function localInput(minutesFromNow: number): string {
  return new Date(Date.now() + minutesFromNow * 60_000).toISOString().slice(0, 16);
}

/** Unique across projects and workers: `<project>-<workerIndex>-<6 base36 chars>`. */
export function unique(info?: { project: { name: string }; workerIndex: number }): string {
  const project = info?.project.name ?? currentScope?.project ?? 'na';
  const workerIndex = info?.workerIndex ?? currentScope?.workerIndex ?? 0;
  let token = '';
  while (token.length < 6) token += Math.random().toString(36).slice(2);
  return `${project}-${workerIndex}-${token.slice(0, 6)}`;
}

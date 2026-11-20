import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { A, B, PLATFORM_ORIGIN, adminUrl, authFile, makePng, unique, uploadImage } from './support/helpers';

// Store A's administrator must not be able to read or change anything of store B's, by id or by address. Everything runs as
// store A's owner (signed in by global-setup); store B's real ids are collected with store B's owner first.
test.use({ storageState: authFile('owner-a') });

const ids: { product: string; page: string; category: string; post: string; media: string } = {
  product: '',
  page: '',
  category: '',
  post: '',
  media: '',
};

const first = (html: string, pattern: RegExp): string => {
  const found = pattern.exec(html)?.[0];
  if (!found) throw new Error(`No ${pattern} in store B's admin page`);
  return found;
};

async function collectStoreBIds(browser: Browser): Promise<void> {
  const context = await browser.newContext({ storageState: authFile('owner-b') });
  const page = await context.newPage();
  const get = async (path: string) => (await context.request.get(`${PLATFORM_ORIGIN}/app${path}`)).text();

  const imageName = `e2e-iso-${unique()}.png`;
  await uploadImage(page, B, imageName, makePng(64, 64, [9, 99, 199]));
  ids.product = first(await get('/products'), /prod_[0-9a-z]{10}/);
  ids.page = first(await get('/pages'), /page_[0-9a-z]{10}/);
  ids.category = first(await get('/categories'), /cat_[0-9a-z]{10}/);

  const created = await context.request.post(`${PLATFORM_ORIGIN}/app/api/blog`, {
    form: { title: `E2E B only post ${unique()}`, slug: '' },
    headers: { origin: PLATFORM_ORIGIN },
    maxRedirects: 0,
  });
  ids.post = first(created.headers()['location'] ?? '', /post_[0-9a-z]{10}/);

  const media = (await (await context.request.get(`${PLATFORM_ORIGIN}/app/api/media?limit=5`)).json()) as { media: Array<{ id: string }> };
  ids.media = media.media[0]!.id;
  await context.close();
}

/** Is the thing still there, as store B's owner sees it? */
async function storeBStillHas(browser: Browser, path: string, id: string): Promise<boolean> {
  const context = await browser.newContext({ storageState: authFile('owner-b') });
  const html = await (await context.request.get(`${PLATFORM_ORIGIN}/app${path}`)).text();
  await context.close();
  return html.includes(id);
}

test.beforeAll(async ({ browser }) => collectStoreBIds(browser));

const refused = (status: number) => expect([401, 403, 404], `status ${status}`).toContain(status);

test("store A's admin cannot open store B's product, page, category or post by id", async ({ request }) => {
  for (const path of [
    `/products/${ids.product}/edit`,
    `/pages/${ids.page}/edit`,
    `/categories/${ids.category}/edit`,
    `/blog/${ids.post}/edit`,
  ]) {
    refused((await request.get(adminUrl(A, path), { maxRedirects: 0 })).status());
  }
});

test("store A's admin cannot change or delete store B's records through the admin API", async ({ request, browser }) => {
  const attempts: Array<[api: string, id: string, listing: string]> = [
    ['products', ids.product, '/products'],
    ['pages', ids.page, '/pages'],
    ['categories', ids.category, '/categories'],
    ['blog', ids.post, '/blog'],
    ['media', ids.media, '/media'],
  ];
  for (const [api, id] of attempts) {
    const res = await request.post(adminUrl(A, `/api/${api}/${id}`), {
      form: { _action: 'delete', title: 'hijacked', name: 'hijacked' },
      headers: { origin: A.origin },
      maxRedirects: 0,
    });
    refused(res.status());
  }
  // And B really kept all of it.
  for (const [, id, listing] of attempts) {
    expect(await storeBStillHas(browser, listing, id), `${id} still in store B's ${listing}`).toBe(true);
  }
});

test("store A's admin lists only store A's own people and orders", async ({ request }) => {
  const users = await (await request.get(adminUrl(A, '/users'))).text();
  expect(users).toContain(A.owner);
  expect(users).not.toContain(B.owner);
  const products = await (await request.get(adminUrl(A, '/products'))).text();
  expect(products).toContain('Alpha Mug');
  expect(products).not.toContain('Bravo Bell');
  expect(products).not.toContain(ids.product);
});

test("a session from one store is useless at the other (the cookie is host-only)", async ({ request }) => {
  const cookieOf = (persona: 'owner-a' | 'owner-b') => {
    const state = JSON.parse(readFileSync(authFile(persona), 'utf8')) as { cookies: Array<{ name: string; value: string }> };
    const session = state.cookies.find((c) => c.name === 'admin_session');
    if (!session) throw new Error(`no admin_session cookie in the ${persona} browser state`);
    return `${session.name}=${session.value}`;
  };
  // Store A's real session cookie, presented to store B's address...
  // (The platform host sends a store that has its own host to that host, 301; either way the answer is not the admin.)
  const page = await request.get(`${PLATFORM_ORIGIN}/app`, { headers: { cookie: cookieOf('owner-a') }, maxRedirects: 0 });
  expect([301, 303]).toContain(page.status());
  expect(page.headers()['location']).not.toContain(B.slug);
  expect([301, 401]).toContain((await request.get(`${PLATFORM_ORIGIN}/app/api/users`, { headers: { cookie: cookieOf('owner-a') }, maxRedirects: 0 })).status());
  // ...and store B's cookie presented to store A's host.
  const back = await request.get(`${A.origin}/app`, { headers: { cookie: cookieOf('owner-b') }, maxRedirects: 0 });
  expect(back.status()).toBe(303);
  expect(back.headers()['location']).toBe('/app/login');
  expect([303, 401]).toContain((await request.get(`${A.origin}/app/api/users`, { headers: { cookie: cookieOf('owner-b') }, maxRedirects: 0 })).status());
});

test("a store owner cannot reach the operator console", async ({ request }: { request: APIRequestContext }) => {
  expect((await request.get(`${A.origin}/op`, { maxRedirects: 0 })).status()).toBe(404);
  const onPlatform = await request.get(`${PLATFORM_ORIGIN}/op`, { maxRedirects: 0 });
  expect([303, 403]).toContain(onPlatform.status());
});

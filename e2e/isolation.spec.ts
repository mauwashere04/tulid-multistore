import { B, B_IDS, PLATFORM_ORIGIN, adminUrl, sessionFor } from './support/helpers';
import { expect, test } from './support/test';

// The writer store's administrator must not be able to read or change store B. Store B is read-only: its ids are seeded,
// and this file never writes to it. The session cookies are minted, not signed in through the UI.
const refused = (status: number) => expect([401, 403, 404], `status ${status}`).toContain(status);

test("this store's admin cannot open store B's product, page, category or post by id @smoke", async ({ request, store }) => {
  for (const path of [
    `/products/${B_IDS.product}/edit`,
    `/pages/${B_IDS.page}/edit`,
    `/categories/${B_IDS.category}/edit`,
    `/blog/${B_IDS.post}/edit`,
  ]) {
    refused((await request.get(adminUrl(store, path), { maxRedirects: 0 })).status());
  }
});

test("this store's admin cannot change or delete store B's records through the admin API", async ({ request, store, playwright }) => {
  const attempts: Array<[api: string, id: string, path: string]> = [
    ['products', B_IDS.product, `/products/${B_IDS.product}/edit`],
    ['pages', B_IDS.page, `/pages/${B_IDS.page}/edit`],
    ['categories', B_IDS.category, `/categories/${B_IDS.category}/edit`],
    ['blog', B_IDS.post, `/blog/${B_IDS.post}/edit`],
    ['media', B_IDS.media, `/media`],
  ];
  for (const [api, id] of attempts) {
    const res = await request.post(adminUrl(store, `/api/${api}/${id}`), {
      form: { _action: 'delete', title: 'hijacked', name: 'hijacked' },
      headers: { origin: new URL(store.origin).origin },
      maxRedirects: 0,
    });
    refused(res.status());
  }

  const ownerB = await playwright.request.newContext({
    storageState: sessionFor(B),
    extraHTTPHeaders: { origin: PLATFORM_ORIGIN },
  });
  for (const [, id, path] of attempts) {
    if (path === '/media') {
      const listed = await ownerB.get(`${PLATFORM_ORIGIN}/app/api/media?limit=20`);
      expect(listed.status(), `${id} still in store B`).toBe(200);
      expect(JSON.stringify(await listed.json())).toContain(id);
    } else {
      const res = await ownerB.get(`${PLATFORM_ORIGIN}/app${path}`, { maxRedirects: 0 });
      expect(res.status(), `${id} still in store B`).toBe(200);
    }
  }
  await ownerB.dispose();
});

test("this store's admin lists only this store's own people and products", async ({ request, store }) => {
  const users = await (await request.get(adminUrl(store, '/users'))).text();
  expect(users).toContain(store.owner);
  expect(users).not.toContain(B.owner);
  const products = await (await request.get(adminUrl(store, '/products'))).text();
  expect(products).toContain('Alpha Mug');
  expect(products).not.toContain('Bravo Bell');
  expect(products).not.toContain(B_IDS.product);
});

test('a session from one store is useless at the other (the cookie is host-only)', async ({ request, store }) => {
  const cookieOf = (who: typeof store | typeof B) => {
    const session = sessionFor(who).cookies[0];
    if (!session) throw new Error('no admin session cookie');
    return `${session.name}=${session.value}`;
  };
  const page = await request.get(`${PLATFORM_ORIGIN}/app`, { headers: { cookie: cookieOf(store) }, maxRedirects: 0 });
  expect([301, 303]).toContain(page.status());
  expect(page.headers()['location']).not.toContain(B.slug);
  expect([301, 401]).toContain(
    (await request.get(`${PLATFORM_ORIGIN}/app/api/users`, { headers: { cookie: cookieOf(store) }, maxRedirects: 0 })).status(),
  );
  const back = await request.get(`${new URL(store.origin).origin}/app`, { headers: { cookie: cookieOf(B) }, maxRedirects: 0 });
  expect(back.status()).toBe(303);
  expect(back.headers()['location']).toBe('/app/login');
  expect([303, 401]).toContain(
    (await request.get(`${new URL(store.origin).origin}/app/api/users`, { headers: { cookie: cookieOf(B) }, maxRedirects: 0 })).status(),
  );
});

test('a store owner cannot reach the operator console', async ({ request, store }) => {
  expect((await request.get(`${new URL(store.origin).origin}/op`, { maxRedirects: 0 })).status()).toBe(404);
  const onPlatform = await request.get(`${PLATFORM_ORIGIN}/op`, { maxRedirects: 0 });
  expect([303, 403]).toContain(onPlatform.status());
});

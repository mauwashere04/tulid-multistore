// Hostname -> D1 isolation check (M0 spike, extended in M1). Run against a running `wrangler dev` of the current
// build, after `node tools/seed-tenants.mjs`. Covers EVERY active store in tenants.json that has a seed-<slug>.sql
// (alpha, beta, and gamma once scripts/add-store.mjs --seed has added it).
//
//   node tools/isolation-check.mjs [--base http://127.0.0.1:8787] [--quiet]
//
// Requests use a Host header (the connection always goes to --base). It checks that:
//   1. each store's host shows only that store's products and store name (home and catalog), never another store's
//      or the legacy single-store products;
//   2. unknown hosts get 404, show no products, and cause zero tenant-DB calls (counter delta);
//   3. the cron handler ran for BOTH tenants: the per-tenant counters moved, and each tenant's own settings table
//      holds a fresh `cron_last_run` marker.
// Counters come from /api/dev-tenants (dev-only; needs BENCH_ENABLED=1 in dist/server/.dev.vars).
// Exit code 0 only if every check passes. Results are also written to .spike/isolation-check.json.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { FORM_HEADERS, form, multipart, noKeepAlive, req, waitForServer } from './lib/req.mjs';
import { d1Row, tenants } from './lib/links.mjs';

noKeepAlive();

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://127.0.0.1:8787';

// Every active store in tenants.json that has a seed-<slug>.sql is covered: its products and store name are read from
// that file, so a store added by scripts/add-store.mjs --seed (gamma) is checked the same way as alpha and beta.
const TENANTS = tenants().filter((t) => t.status === 'active' && existsSync(join(root, `seed-${t.slug}.sql`)));
const SLUGS = TENANTS.map((t) => t.slug);
const BINDING = Object.fromEntries(TENANTS.map((t) => [t.slug, t.dbBinding]));
const PRODUCTS = { legacy: ['Sample Tee', 'Sample Mug'] };
const PRODUCT_SLUGS = {};
const STORE_NAME = {};
for (const slug of SLUGS) {
  const sql = readFileSync(join(root, `seed-${slug}.sql`), 'utf8');
  const rows = [...sql.matchAll(/^SELECT '([^']+)', '([^']+)'/gm)];
  PRODUCTS[slug] = rows.map((m) => m[1]);
  PRODUCT_SLUGS[slug] = rows.map((m) => m[2]);
  STORE_NAME[slug] = /VALUES \('store_name', '([^']+)'\)/.exec(sql)?.[1] ?? slug;
}
const everyProduct = [...SLUGS.flatMap((s) => PRODUCTS[s]), ...PRODUCTS.legacy];

const checks = [];
const quiet = args.includes('--quiet'); // print failures and the summary only
function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  if (!ok || !quiet) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

await waitForServer(base);

async function counters() {
  const r = await req(base, '/api/dev-tenants', { host: 'alpha.localhost' });
  if (r.status !== 200) {
    console.error(`/api/dev-tenants answered ${r.status}. Is BENCH_ENABLED=1 in dist/server/.dev.vars, and is this the Phase 4 build?`);
    process.exit(1);
  }
  return JSON.parse(r.body);
}

// Baseline for the legacy-binding trap: zero it, so a previous run's deliberate negative control does not count.
await req(base, '/api/dev-tenants', {
  method: 'POST',
  host: 'alpha.localhost:8787',
  headers: FORM_HEADERS('http://alpha.localhost:8787'),
  body: form({ action: 'reset-legacy' }),
});

// 1. each host shows only its own data ------------------------------------------------------------------------
for (const tenant of SLUGS) {
  const others = SLUGS.filter((s) => s !== tenant);
  for (const path of ['/', '/products']) {
    const r = await req(base, path, { host: `${tenant}.localhost:8787` });
    const own = PRODUCTS[tenant].filter((p) => r.body.includes(p));
    const foreign = [...others.flatMap((s) => PRODUCTS[s]), ...PRODUCTS.legacy].filter((p) => r.body.includes(p));
    check(
      `${tenant}.localhost ${path}: 200, all ${PRODUCTS[tenant].length} own products, nothing foreign`,
      r.status === 200 && own.length === PRODUCTS[tenant].length && foreign.length === 0,
      `status ${r.status}, own ${own.length}/${PRODUCTS[tenant].length}, foreign [${foreign.join(', ')}]`,
    );
    const foreignNames = others.filter((s) => r.body.includes(STORE_NAME[s]));
    check(
      `${tenant}.localhost ${path}: shows "${STORE_NAME[tenant]}", no other store's name`,
      r.body.includes(STORE_NAME[tenant]) && foreignNames.length === 0,
      foreignNames.length ? `also shows ${foreignNames.join(', ')}` : '',
    );
  }
}

// Host matching is case-insensitive and ignores the port, but never matches a lookalike.
const upper = await req(base, '/', { host: 'ALPHA.LOCALHOST:8787' });
check('host match ignores case and port (ALPHA.LOCALHOST:8787 -> alpha)', upper.status === 200 && upper.body.includes('Alpha Anvil'));

// 2. unknown hosts: 404, no data, no tenant-DB call ------------------------------------------------------------
const before = await counters();
const unknownHosts = ['unknown.localhost', 'alpha.localhost.evil.com', 'xalpha.localhost', 'example.com', '127.0.0.1:8787'];
for (const h of unknownHosts) {
  for (const path of ['/', '/products']) {
    const r = await req(base, path, { host: h });
    const leaked = everyProduct.filter((p) => r.body.includes(p));
    check(`unknown host ${h} ${path}: 404 and no product data`, r.status === 404 && leaked.length === 0, `status ${r.status}`);
  }
}
const after = await counters();
const delta = (id) => (after.dbCalls[id] ?? 0) - (before.dbCalls[id] ?? 0);
check(
  `unknown hosts made no tenant-DB call (${SLUGS.join(', ')} counters unchanged)`,
  SLUGS.every((s) => delta(s) === 0),
  SLUGS.map((s) => `${s} +${delta(s)}`).join(', '),
);

// 3. cron touches both tenants ------------------------------------------------------------------------------------
const cronBefore = await counters();
const startedAt = new Date(Date.now() - 1000).toISOString(); // 1 s of slack for clock rounding
let cronStatus = 0;
let cronPath = '';
for (const p of ['/cdn-cgi/handler/scheduled', '/cdn-cgi/local/scheduled', '/__scheduled']) {
  const r = await req(base, p);
  if (r.status === 200) {
    cronStatus = r.status;
    cronPath = p;
    break;
  }
}
check('cron trigger accepted by wrangler dev', cronStatus === 200, cronPath || 'no scheduled endpoint answered 200');

// The handler runs inside waitUntil; poll briefly for both counters to move.
let cronAfter = cronBefore;
for (let i = 0; i < 20; i++) {
  cronAfter = await counters();
  if (SLUGS.every((s) => (cronAfter.cronRuns[s] ?? 0) > (cronBefore.cronRuns[s] ?? 0))) break;
  await new Promise((r) => setTimeout(r, 500));
}
for (const id of SLUGS) {
  const ran = (cronAfter.cronRuns[id] ?? 0) - (cronBefore.cronRuns[id] ?? 0);
  const touched = (cronAfter.dbCalls[id] ?? 0) - (cronBefore.dbCalls[id] ?? 0);
  check(`cron swept tenant ${id} (run counter +${ran}, DB calls +${touched})`, ran >= 1 && touched > 0);
}

// Independent evidence: each tenant's own DB holds the marker row the sweep wrote.
for (const binding of SLUGS.map((s) => BINDING[s])) {
  const res = spawnSync(
    process.execPath,
    [join(root, 'tools', 'wr.mjs'), 'd1', 'execute', binding, '--local', '--json', '--command', "SELECT value FROM settings WHERE key = 'cron_last_run'"],
    { cwd: root, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let marker = null;
  try {
    const out = res.stdout ?? '';
    marker = JSON.parse(out.slice(out.indexOf('[')))[0]?.results?.[0]?.value ?? null;
  } catch {
    marker = null;
  }
  check(`${binding} holds a fresh cron_last_run marker`, !!marker && marker >= startedAt, `marker ${marker}, since ${startedAt}`);
}

// 4. M1 cross-host cases ------------------------------------------------------------------------------------------
const H = Object.fromEntries(SLUGS.map((s) => [s, `${s}.localhost:8787`]));
const o = (slug) => `http://${H[slug]}`;
const get = (slug, path, cookie) => req(base, path, { host: H[slug], headers: cookie ? { cookie } : {} });
const post = (slug, path, fields, cookie, extra = {}) =>
  req(base, path, { method: 'POST', host: H[slug], headers: { ...FORM_HEADERS(o(slug)), ...(cookie ? { cookie } : {}), ...extra }, body: form(fields) });
const sessionOf = (res) => res.setCookie.find((c) => c.startsWith('admin_session='))?.split(';')[0] ?? null;

// Product pages (the M0 bug): each host serves its own product and 404s everything else.
for (const slug of SLUGS) {
  const own = PRODUCT_SLUGS[slug][0];
  // one product of every other store, plus the legacy sample product
  const foreign = ['sample-tee', ...SLUGS.filter((s) => s !== slug).map((s) => PRODUCT_SLUGS[s][0]), ...SLUGS.filter((s) => s !== slug).map((s) => PRODUCT_SLUGS[s][1])];
  const r = await get(slug, `/products/${own}`);
  check(`${slug}: /products/${own} is 200 and shows the product`, r.status === 200, `${r.status}`);
  for (const f of foreign) {
    const x = await get(slug, `/products/${f}`);
    check(`${slug}: /products/${f} is 404`, x.status === 404, `${x.status}`);
  }
  const apiOwn = await get(slug, `/api/products/${own}`);
  check(`${slug}: /api/products/${own} is 200`, apiOwn.status === 200, `${apiOwn.status}`);
  const apiForeign = await get(slug, `/api/products/${foreign[1]}`);
  check(`${slug}: /api/products/${foreign[1]} (another store's) is 404`, apiForeign.status === 404, `${apiForeign.status}`);
}

// One signed-in owner per store (dev-only invite route; the Worker issues and accepts the link itself).
const owners = {};
for (const slug of SLUGS) {
  await post(slug, '/api/dev-auth', { action: 'reset' });
  const inv = JSON.parse((await post(slug, '/api/dev-auth', { action: 'invite', email: `iso-${slug}@${slug}.test`, role: 'owner' })).body).url;
  const res = await post(slug, '/admin/verify', { token: new URL(inv).searchParams.get('token') });
  owners[slug] = sessionOf(res);
  check(`${slug}: test owner signed in`, !!owners[slug], `${res.status}`);
}

// Admin cookies and admin API calls never cross stores.
for (const [from, to] of SLUGS.flatMap((a) => SLUGS.filter((b) => b !== a).map((b) => [a, b]))) {
  const page = await get(to, '/admin', owners[from]);
  check(`${from} admin cookie on ${to}: /admin redirects to sign-in`, page.status === 303 && page.headers.location === '/admin/login', `${page.status}`);
  const api = await post(to, '/api/admin/stock', { product_id: 'prod_aaaaaaaaaa', stock: '1' }, owners[from]);
  check(`${from} admin cookie on ${to}: admin API is 401`, api.status === 401, `${api.status}`);
}

// Another store's product id through an admin API: the owner's own database has no such row.
const productId = (slug) => d1Row(BINDING[slug], `SELECT public_id FROM products WHERE slug = '${PRODUCT_SLUGS[slug][0]}'`)?.public_id;
const ids = Object.fromEntries(SLUGS.map((s) => [s, productId(s)]));
for (const [from, to] of SLUGS.flatMap((a) => SLUGS.filter((b) => b !== a).map((b) => [a, b]))) {
  const crossEdit = await post(from, `/api/admin/products/${ids[to]}`, { name: 'hijack', price: '1', stock: '1' }, owners[from]);
  check(`${from} owner: editing ${to}'s product id through the admin API is 404`, crossEdit.status === 404, `${crossEdit.status}`);
  const crossPage = await get(from, `/admin/products/${ids[to]}/edit`, owners[from]);
  check(`${from} owner: ${to}'s product edit page is not found`, crossPage.status === 404 || crossPage.status === 303, `${crossPage.status}`);
}
for (const slug of SLUGS) {
  const name = d1Row(BINDING[slug], `SELECT name FROM products WHERE slug = '${PRODUCT_SLUGS[slug][0]}'`)?.name;
  check(`${slug}'s product was not changed by any other store's owner`, name === PRODUCTS[slug][0], name);
}
const alphaProduct = ids.alpha;

// Cart: another store's product id adds nothing.
for (const other of SLUGS.filter((s) => s !== 'alpha')) {
  const cartAdd = await post('alpha', '/api/cart', { _action: 'add', product_id: ids[other] });
  check(`alpha: adding ${other}'s product id to the cart sets no cart`, !cartAdd.setCookie.some((c) => c.startsWith('cart=')), cartAdd.setCookie.map((c) => c.split('=')[0]).join(','));
}

// Images: an object uploaded to alpha is served by alpha only.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const mp = multipart({}, [{ name: 'files', filename: 'iso.png', type: 'image/png', data: png }]);
const up = await req(base, '/api/admin/media', {
  method: 'POST',
  host: H.alpha,
  headers: { origin: o('alpha'), cookie: owners.alpha, accept: 'application/json', 'content-type': mp.contentType },
  body: mp.body,
});
const imageKey = up.status === 200 ? JSON.parse(up.body).media?.[0]?.imageKey : null;
check('alpha: owner uploads an image', !!imageKey, `${up.status} ${imageKey ?? up.body.slice(0, 80)}`);
if (imageKey) {
  const own = await get('alpha', `/images/${imageKey}`);
  check("alpha: serves its own image", own.status === 200 && /image\/png/.test(own.headers['content-type'] ?? ''), `${own.status} ${own.headers['content-type']}`);
  for (const s of SLUGS.filter((x) => x !== 'alpha')) {
    const other = await get(s, `/images/${imageKey}`);
    check(`${s}: alpha's image key is 404`, other.status === 404, `${other.status}`);
    const climb = await get(s, `/images/..%2Ft%2Falpha%2F${encodeURIComponent(imageKey)}`);
    check(`${s}: climbing out of its prefix (..%2Ft%2Falpha%2F...) is 404`, climb.status === 404, `${climb.status}`);
    const climb2 = await get(s, `/images/t/alpha/${imageKey}`);
    check(`${s}: asking for the raw prefixed key (t/alpha/...) is 404`, climb2.status === 404, `${climb2.status}`);
  }
}

// Orders: a demo order placed on alpha has a token that only alpha knows.
const pdp = await get('alpha', '/products/alpha-anvil');
const addRes = await post('alpha', '/api/cart', { _action: 'add', product_id: alphaProduct ?? /value="(prod_[^"]+)"/.exec(pdp.body)?.[1] });
const cartCookie = addRes.setCookie.map((c) => c.split(';')[0]).join('; ');
const placed = await post('alpha', '/checkout', {
  method: 'demo', email: 'buyer@example.com', name: 'Iso Buyer', line1: '1 Test St', city: 'Springfield', postal: '12345', country: 'US',
}, cartCookie);
const payPath = placed.headers.location ?? '';
const orderToken = /\/pay\/([^/?#]+)/.exec(payPath)?.[1];
check('alpha: a demo order can be placed (POST /checkout -> /pay/<token>)', placed.status === 303 && !!orderToken, `${placed.status} ${payPath.slice(0, 40)}`);
if (orderToken) {
  check('alpha: its /pay page is 200', (await get('alpha', `/pay/${orderToken}`, cartCookie)).status === 200);
  const stA = await get('alpha', `/order/${orderToken}/status`);
  check('alpha: its /order/<token>/status is 200', stA.status === 200, `${stA.status}`);
  for (const s of SLUGS.filter((x) => x !== 'alpha')) {
    const pay = await get(s, `/pay/${orderToken}`);
    check(`${s}: alpha's order token on /pay is 404`, pay.status === 404, `${pay.status}`);
    const st = await get(s, `/order/${orderToken}/status`);
    check(`${s}: alpha's order token on /order/<token>/status is 404`, st.status === 404, `${st.status}`);
    // The /order/<token> page itself answers any well-formed token with the neutral "Confirming your order" page
    // (200) on purpose: the payment webhook may not have created the order yet. It must show no order data.
    const ord = await get(s, `/order/${orderToken}`);
    check(
      `${s}: alpha's order token on the /order page shows no order data`,
      ord.status === 200 && !/Thank you|Alpha Anvil|buyer@example\.com|Iso Buyer/.test(ord.body),
      `${ord.status}`,
    );
  }
}

// The legacy binding was never read during any of the above.
const afterRun = await counters();
check('legacy env.DB trap is installed', afterRun.legacy?.trapInstalled === true, afterRun.legacy?.trapError || '');
check('legacy env.DB was read 0 times during the whole run', afterRun.legacy?.reads === 0, `reads ${afterRun.legacy?.reads}`);

// NEGATIVE CONTROL: read env.DB on purpose. The trap must fire, and the assertion above must then fail.
const control = await post('alpha', '/api/dev-legacy-probe', {});
const controlBody = control.status === 200 ? JSON.parse(control.body) : {};
check('negative control: a deliberate env.DB read throws', controlBody.threw === true, controlBody.message ?? `status ${control.status}`);
const afterControl = await counters();
check('negative control: the trap counted it, so "0 legacy reads" would now FAIL', (afterControl.legacy?.reads ?? 0) >= 1, `reads ${afterControl.legacy?.reads}`);
await req(base, '/api/dev-tenants', { method: 'POST', host: H.alpha, headers: FORM_HEADERS(o('alpha')), body: form({ action: 'reset-legacy' }) });

const failed = checks.filter((c) => !c.ok);
mkdirSync(join(root, '.spike'), { recursive: true });
writeFileSync(join(root, '.spike', 'isolation-check.json'), JSON.stringify({ base, ranAt: new Date().toISOString(), checks, passed: failed.length === 0 }, null, 2) + '\n');
console.log(failed.length === 0 ? '\nISOLATION CHECK: PASS' : `\nISOLATION CHECK: FAIL (${failed.length} failing)`);
process.exit(failed.length === 0 ? 0 : 1);

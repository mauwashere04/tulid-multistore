// Checkout side-effect check. Run against a `wrangler dev` of this build (BENCH_ENABLED=1).
//
//   node tools/checkout-check.mjs                    demo rail ON  (ENABLE_DEMO_RAIL=1 in dist/server/.dev.vars)
//   node tools/checkout-check.mjs --expect-demo-off  demo rail OFF (the production default)
//
// ON:  200 GETs of /checkout?method=demo change nothing (stock, checkout_reservations, pending_payments, orders);
//      exactly one POST reserves exactly one unit.
// OFF: the demo rail is not offered, GET redirects to the cart, a POST creates nothing.
// Database counts are read straight from the pooled local D1, scoped to the alpha store (read-only SELECTs). Exit 0 only if every check passes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FORM_HEADERS, form, noKeepAlive, req, waitForServer } from './lib/req.mjs';
import { d1Row, root } from './lib/links.mjs';

noKeepAlive();
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://127.0.0.1:8787';
const expectOff = args.includes('--expect-demo-off');
const HOST = 'alpha.localhost:8787';
const ORIGIN = `http://${HOST}`;
const GETS = 200;

const checks = [];
const quiet = args.includes('--quiet'); // print failures and the summary only
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  if (!ok || !quiet) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const get = (path, cookie) => req(base, path, { host: HOST, headers: cookie ? { cookie } : {} });
const post = (path, fields, cookie) =>
  req(base, path, { method: 'POST', host: HOST, headers: { ...FORM_HEADERS(ORIGIN), ...(cookie ? { cookie } : {}) }, body: form(fields) });

function counts() {
  const row = d1Row(
    'alpha',
    `SELECT (SELECT stock FROM products WHERE tenant_id = :tenant AND slug = 'alpha-anvil') AS stock,
            (SELECT COUNT(*) FROM checkout_reservations WHERE tenant_id = :tenant) AS reservations,
            (SELECT COUNT(*) FROM pending_payments WHERE tenant_id = :tenant) AS pending,
            (SELECT COUNT(*) FROM orders WHERE tenant_id = :tenant) AS orders`,
  );
  return row;
}

await waitForServer(base);

// A one-item cart on alpha.
const pdp = await get('/products/alpha-anvil');
const productId = /name="product_id"\s+value="([^"]+)"/.exec(pdp.body)?.[1] ?? /value="(prod_[^"]+)"/.exec(pdp.body)?.[1];
if (!productId) {
  console.error('Could not find the alpha-anvil product id. Run node tools/seed-tenants.mjs first.');
  process.exit(1);
}
const add = await post('/api/cart', { _action: 'add', product_id: productId });
const cart = add.setCookie.map((c) => c.split(';')[0]).join('; ');
check('alpha: a one-item cart exists', !!cart, cart.slice(0, 40));

const demoFields = {
  method: 'demo', email: 'buyer@example.com', name: 'Check Buyer', line1: '1 Test St', city: 'Springfield', postal: '12345', country: 'US',
};

if (!expectOff) {
  const before = counts();
  console.log('before:', JSON.stringify(before));
  const statuses = new Map();
  for (let i = 0; i < GETS; i++) {
    const r = await get('/checkout?method=demo', cart);
    statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
  }
  const after = counts();
  console.log('after ' + GETS + ' GETs:', JSON.stringify(after), JSON.stringify([...statuses]));
  check(`${GETS} GETs of /checkout?method=demo all render (200, no redirect to /pay)`, statuses.get(200) === GETS, JSON.stringify([...statuses]));
  check('... stock unchanged', after.stock === before.stock, `${before.stock} -> ${after.stock}`);
  check('... checkout_reservations unchanged', after.reservations === before.reservations, `${before.reservations} -> ${after.reservations}`);
  check('... pending_payments unchanged', after.pending === before.pending, `${before.pending} -> ${after.pending}`);
  check('... orders unchanged', after.orders === before.orders, `${before.orders} -> ${after.orders}`);
  const page = await get('/checkout?method=demo', cart);
  check(
    'the GET page is a pre-filled form that POSTs to /checkout (nothing is submitted for the shopper)',
    /<form method="POST" action="\/checkout"/i.test(page.body) && /name="method" value="demo"/.test(page.body) && /demo@example\.com/.test(page.body),
  );

  const placed = await post('/checkout', demoFields, cart);
  const done = counts();
  console.log('after one POST:', JSON.stringify(done), placed.headers.location);
  check('one POST /checkout answers 303 to /pay/<token>', placed.status === 303 && /\/pay\//.test(placed.headers.location ?? ''), `${placed.status} ${placed.headers.location}`);
  check('... reserves exactly one unit of stock', done.stock === after.stock - 1, `${after.stock} -> ${done.stock}`);
  check('... creates exactly one reservation', done.reservations === after.reservations + 1, `${after.reservations} -> ${done.reservations}`);
  console.log(`(pending_payments ${after.pending} -> ${done.pending}; orders ${after.orders} -> ${done.orders}; the demo rail settles later on /pay)`);

  const methods = JSON.parse((await get('/api/checkout')).body);
  check('the demo rail is offered (flag on)', (methods.available_methods ?? []).includes('demo'), JSON.stringify(methods.available_methods));
} else {
  const before = counts();
  const methods = JSON.parse((await get('/api/checkout')).body);
  check('the demo rail is NOT offered by /api/checkout', !(methods.available_methods ?? []).includes('demo'), JSON.stringify(methods.available_methods));
  const g = await get('/checkout?method=demo', cart);
  check('GET /checkout?method=demo redirects to the cart', g.status === 303 && g.headers.location === '/cart', `${g.status} ${g.headers.location}`);
  const p = await post('/checkout', demoFields, cart);
  check('POST /checkout (demo) is refused and redirects to the cart', p.status === 303 && p.headers.location === '/cart', `${p.status} ${p.headers.location}`);
  const after = counts();
  check('... nothing was reserved or created', JSON.stringify(after) === JSON.stringify(before), JSON.stringify(after));
  const cartPage = await get('/cart', cart);
  check('the cart page has no demo button', !/Place demo order|method=demo/i.test(cartPage.body));
}

const failed = checks.filter((c) => !c.ok);
mkdirSync(join(root, '.spike'), { recursive: true });
writeFileSync(join(root, '.spike', `checkout-check${expectOff ? '-off' : ''}.json`), JSON.stringify({ base, ranAt: new Date().toISOString(), checks, passed: failed.length === 0 }, null, 2) + '\n');
console.log(failed.length === 0 ? `\nCHECKOUT CHECK${expectOff ? ' (demo off)' : ''}: PASS (${checks.length} checks)` : `\nCHECKOUT CHECK: FAIL (${failed.length} of ${checks.length} failing)`);
process.exit(failed.length === 0 ? 0 : 1);

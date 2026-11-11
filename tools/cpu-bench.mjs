// CPU / latency screen against a running `wrangler dev` (local workerd). LOCAL NUMBERS ARE A SCREEN ONLY:
// they are wall time on a developer machine, not Cloudflare CPU time, and the real limit (10 ms CPU per request
// on the free plan) can only be checked after a deploy.
//
//   node tools/cpu-bench.mjs [--base http://127.0.0.1:8787] [--n 200] [--host tenant.localhost]
//
// Part 1: home, catalog, product page, cart, checkout, admin login, admin orders, N requests each, p50/p95 wall.
// Part 2: /api/dev-bench (loopback + BENCH_ENABLED only): PBKDF2 hash and verify (100k iterations), two HMAC variants.
//         Reports the in-worker time (performance.now around the call) and the client round trip.
// Output: console, plus .spike/cpu-bench.json and .spike/cpu-bench.md.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FORM_HEADERS, form, percentile, req, waitForServer } from './lib/req.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const base = opt('--base', 'http://127.0.0.1:8787');
const N = Number(opt('--n', 200));
const host = opt('--host', undefined);
const WARMUP = 10;
const LIMIT_MS = 10;
const ADMIN_PASSWORD = 'spike-admin-pass-1'; // set by tools/setup-store.mjs

const r1 = (n) => (Number.isFinite(n) ? n.toFixed(1) : 'n/a');
const r2 = (n) => (Number.isFinite(n) ? n.toFixed(2) : 'n/a');
const cookieHeader = (setCookie) => setCookie.map((c) => c.split(';')[0]).join('; ');

await waitForServer(base);

// Guard self-check: the bench route must answer 404 for a non-loopback host, and 200 on loopback.
const guardOther = await req(base, '/api/dev-bench?op=noop', { host: 'bench-guard.example.com' });
const guardLoop = await req(base, '/api/dev-bench?op=noop', { host });
console.log(`bench route guard: non-loopback host -> ${guardOther.status} (want 404), loopback -> ${guardLoop.status} (want 200)`);
if (guardOther.status !== 404 || guardLoop.status !== 200) process.exit(1);
if (args.includes('--guard-only')) process.exit(0);

// --- sessions -------------------------------------------------------------------------------------------------
const login = await req(base, '/admin/login', {
  method: 'POST',
  host,
  headers: FORM_HEADERS(base),
  body: form({ password: ADMIN_PASSWORD }),
});
const adminCookie = cookieHeader(login.setCookie.filter((c) => c.startsWith('admin_session=')));
if (!adminCookie) throw new Error(`Admin login failed (status ${login.status}). Run tools/setup-store.mjs first.`);

const pdp = await req(base, '/products/sample-tee', { host });
const productId = /name="product_id"\s+value="([^"]+)"/.exec(pdp.body)?.[1] ?? /value="(prod_[^"]+)"/.exec(pdp.body)?.[1];
if (!productId) throw new Error('Could not find product_id on /products/sample-tee');
const add = await req(base, '/api/cart', {
  method: 'POST',
  host,
  headers: FORM_HEADERS(base),
  body: form({ _action: 'add', product_id: productId }),
});
const cartCookie = cookieHeader(add.setCookie);
if (!cartCookie) throw new Error(`Add to cart returned no cookie (status ${add.status})`);

// --- part 1: pages --------------------------------------------------------------------------------------------
const pages = [
  { name: 'home', path: '/' },
  { name: 'catalog', path: '/products' },
  { name: 'product page', path: '/products/sample-tee' },
  { name: 'cart (1 item)', path: '/cart', cookie: cartCookie },
  // Bare /checkout redirects to /cart unless a payment rail is configured, and demo is the only rail available
  // on a fresh store. The demo rail submits itself on GET: each request quotes shipping, reserves one unit of
  // stock and writes a pending order, so this is a WRITE path. It runs last so the writes cannot skew the others.
  { name: 'checkout (1 item, demo GET)', path: '/checkout?method=demo', cookie: cartCookie, last: true },
  { name: 'admin login', path: '/admin/login' },
  { name: 'admin orders', path: '/admin/orders', cookie: adminCookie },
  { name: 'noop API (floor)', path: '/api/dev-bench?op=noop' },
];

const pageRows = [];
const runOrder = [...pages.filter((p) => !p.last), ...pages.filter((p) => p.last)];
for (const p of runOrder) {
  const headers = p.cookie ? { cookie: p.cookie } : {};
  for (let i = 0; i < WARMUP; i++) await req(base, p.path, { host, headers });
  const times = [];
  const statuses = new Map();
  for (let i = 0; i < N; i++) {
    const r = await req(base, p.path, { host, headers });
    times.push(r.ms);
    statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
  }
  pageRows.push({
    name: p.name,
    path: p.path,
    n: N,
    status: [...statuses].map(([s, c]) => `${s}x${c}`).join(' '),
    p50: percentile(times, 50),
    p95: percentile(times, 95),
    max: Math.max(...times),
  });
  console.log(`${p.name.padEnd(28)} ${p.path.padEnd(26)} p50 ${r1(pageRows.at(-1).p50)} ms  p95 ${r1(pageRows.at(-1).p95)} ms  [${pageRows.at(-1).status}]`);
}

// --- part 2: crypto inside workerd ----------------------------------------------------------------------------
const ops = [
  { op: 'pbkdf2-hash', name: 'hashPassword (PBKDF2-SHA256, 100k)' },
  { op: 'pbkdf2-verify', name: 'verifyPassword (PBKDF2-SHA256, 100k)' },
  { op: 'hmac-magic', name: 'magic-link HMAC-SHA256 (import + 2 signs)' },
  { op: 'hmac-session', name: 'signSession (2 HMACs, existing code)' },
];
const cryptoRows = [];
for (const o of ops) {
  const probe = await req(base, `/api/dev-bench?op=${o.op}&n=1`, { host });
  if (probe.status !== 200) {
    console.error(`/api/dev-bench answered ${probe.status}. Is BENCH_ENABLED=1 in dist/server/.dev.vars and the host loopback?`);
    process.exit(1);
  }
  const inWorker = [];
  const wall = [];
  for (let i = 0; i < N; i++) {
    const r = await req(base, `/api/dev-bench?op=${o.op}&n=1`, { host });
    wall.push(r.ms);
    inWorker.push(JSON.parse(r.body).ms[0]);
  }
  // workerd's timer ticks in whole milliseconds, so a sub-millisecond op reads 0 or 1. For the HMAC ops, also
  // time batches of 200 calls inside one request and divide, to get a usable per-call average.
  let batchP50 = NaN;
  let batchP95 = NaN;
  if (o.op.startsWith('hmac')) {
    const perCall = [];
    for (let i = 0; i < 20; i++) {
      const r = await req(base, `/api/dev-bench?op=${o.op}&n=200`, { host });
      const ms = JSON.parse(r.body).ms;
      perCall.push(ms.reduce((a, b) => a + b, 0) / ms.length);
    }
    batchP50 = percentile(perCall, 50);
    batchP95 = percentile(perCall, 95);
  }
  cryptoRows.push({
    name: o.name,
    op: o.op,
    n: N,
    inWorkerP50: percentile(inWorker, 50),
    inWorkerP95: percentile(inWorker, 95),
    batchAvgP50: batchP50,
    batchAvgP95: batchP95,
    wallP50: percentile(wall, 50),
    wallP95: percentile(wall, 95),
  });
  const c = cryptoRows.at(-1);
  console.log(
    `${o.name.padEnd(44)} in-worker p50 ${r2(c.inWorkerP50)} p95 ${r2(c.inWorkerP95)} ms` +
      (Number.isFinite(batchP50) ? ` | per-call avg in batches of 200: p50 ${r2(batchP50)} p95 ${r2(batchP95)} ms` : '') +
      ` | round trip p50 ${r2(c.wallP50)} p95 ${r2(c.wallP95)} ms`,
  );
}

// --- report ---------------------------------------------------------------------------------------------------
const md = [
  `Local screen only (wall time on this machine, loopback, ${N} requests each after ${WARMUP} warm-up). Not Cloudflare CPU time.`,
  '',
  '| Page | Path | Status | p50 ms | p95 ms | max ms |',
  '|---|---|---|---|---|---|',
  ...pages
    .map((p) => pageRows.find((r) => r.name === p.name))
    .map((r) => `| ${r.name} | \`${r.path}\` | ${r.status} | ${r1(r.p50)} | ${r1(r.p95)} | ${r1(r.max)} |`),
  '',
  `| Crypto op (inside workerd) | in-worker p50 ms | in-worker p95 ms | vs ${LIMIT_MS} ms | per-call avg, batches of 200 (p50 / p95 ms) | round trip p50 ms | round trip p95 ms |`,
  '|---|---|---|---|---|---|---|',
  ...cryptoRows.map(
    (r) =>
      `| ${r.name} | ${r2(r.inWorkerP50)} | ${r2(r.inWorkerP95)} | ${r.inWorkerP95 > LIMIT_MS ? 'OVER' : 'under'} | ${
        Number.isFinite(r.batchAvgP50) ? `${r2(r.batchAvgP50)} / ${r2(r.batchAvgP95)}` : '-'
      } | ${r2(r.wallP50)} | ${r2(r.wallP95)} |`,
  ),
  '',
].join('\n');

mkdirSync(join(root, '.spike'), { recursive: true });
writeFileSync(join(root, '.spike', 'cpu-bench.json'), JSON.stringify({ base, n: N, pageRows, cryptoRows }, null, 2) + '\n');
writeFileSync(join(root, '.spike', 'cpu-bench.md'), md);
console.log('\nSaved .spike/cpu-bench.json and .spike/cpu-bench.md');

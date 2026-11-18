// CPU / latency screen against a running `wrangler dev` (local workerd). LOCAL NUMBERS ARE A SCREEN ONLY:
// they are wall time on a developer machine, not Cloudflare CPU time, and the real limit (10 ms CPU per request
// on the free plan) can only be checked after a deploy.
//
//   node tools/cpu-bench.mjs --as alpha.localhost [--n 200] [--base http://127.0.0.1:8787] [--crypto-only]
//
// Needs BENCH_ENABLED=1 in dist/server/.dev.vars (dev-only routes /api/dev-bench and /api/dev-auth).
// Part 1: home, catalog, product page, cart, checkout (render), admin login, admin orders, N requests each, p50/p95 wall.
//         The admin session comes from a dev-only owner invite accepted through /app/verify.
// Part 2: /api/dev-bench: PBKDF2 hash and verify (100k iterations, the retired scheme), HMAC, and the M1 sign-in
//         link and session operations. In-worker time (performance.now around the call, 1 ms resolution) and the
//         client round trip; the sub-millisecond operations are also timed in batches of 200.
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
const host = opt('--as', 'alpha.localhost'); // tenant hostname sent as the Host header
const cryptoOnly = args.includes('--crypto-only');
const hostHeader = `${host}:${new URL(base).port}`;
const origin = `http://${hostHeader}`;
const WARMUP = 10;
const LIMIT_MS = 10;

const r1 = (n) => (Number.isFinite(n) ? n.toFixed(1) : 'n/a');
const r2 = (n) => (Number.isFinite(n) ? n.toFixed(2) : 'n/a');
const cookieHeader = (setCookie) => setCookie.map((c) => c.split(';')[0]).join('; ');
const call = (path, opts = {}) => req(base, path, { host: hostHeader, ...opts });

await waitForServer(base);

// Guard self-check: the bench route must be refused for a non-loopback host (404 from the Worker; under `astro dev`, Vite's
// host filter answers 403 first), and answer 200 on a loopback one.
const guardOther = await req(base, '/api/dev-bench?op=noop', { host: 'bench-guard.example.com' });
const guardLoop = await call('/api/dev-bench?op=noop');
console.log(`bench route guard: non-loopback host -> ${guardOther.status} (want 404 or 403), ${host} -> ${guardLoop.status} (want 200)`);
if (![404, 403].includes(guardOther.status) || guardLoop.status !== 200) process.exit(1);
if (args.includes('--guard-only')) process.exit(0);

// --- part 1: pages --------------------------------------------------------------------------------------------
async function pagesBench() {
  // An owner session through the real invite flow (dev-only route issues the link).
  const inv = await call('/api/dev-auth', {
    method: 'POST',
    headers: FORM_HEADERS(origin),
    body: form({ action: 'invite', email: `bench@${host}`, role: 'owner' }),
  });
  if (inv.status !== 200) throw new Error(`/api/dev-auth answered ${inv.status}; is BENCH_ENABLED=1 set?`);
  const token = new URL(JSON.parse(inv.body).url).searchParams.get('token');
  const accepted = await call('/app/verify', { method: 'POST', headers: FORM_HEADERS(origin), body: form({ token }) });
  const adminCookie = cookieHeader(accepted.setCookie.filter((c) => c.startsWith('admin_session=')));
  if (!adminCookie) throw new Error(`Could not start an admin session (status ${accepted.status}).`);

  // A product page and a one-item cart. First product listed on the catalog page.
  const catalog = await call('/products');
  const slug = /href="\/products\/([a-z0-9-]+)"/.exec(catalog.body)?.[1];
  if (!slug) throw new Error('No product link found on /products');
  const pdp = await call(`/products/${slug}`);
  const productId = /name="product_id"\s+value="([^"]+)"/.exec(pdp.body)?.[1] ?? /value="(prod_[^"]+)"/.exec(pdp.body)?.[1];
  if (!productId) throw new Error(`Could not find product_id on /products/${slug}`);
  const add = await call('/api/cart', { method: 'POST', headers: FORM_HEADERS(origin), body: form({ _action: 'add', product_id: productId }) });
  const cartCookie = cookieHeader(add.setCookie);
  if (!cartCookie) throw new Error(`Add to cart returned no cookie (status ${add.status})`);

  const pages = [
    { name: 'home', path: '/' },
    { name: 'catalog', path: '/products' },
    { name: 'product page', path: `/products/${slug}` },
    { name: 'cart (1 item)', path: '/cart', cookie: cartCookie },
    { name: 'checkout (1 item, demo rail, GET)', path: '/checkout?method=demo', cookie: cartCookie },
    { name: 'admin login', path: '/app/login' },
    { name: 'admin orders', path: '/app/orders', cookie: adminCookie },
    { name: 'noop API (floor)', path: '/api/dev-bench?op=noop' },
  ];

  const pageRows = [];
  for (const p of pages) {
    const headers = p.cookie ? { cookie: p.cookie } : {};
    for (let i = 0; i < WARMUP; i++) await call(p.path, { headers });
    const times = [];
    const statuses = new Map();
    for (let i = 0; i < N; i++) {
      const r = await call(p.path, { headers });
      times.push(r.ms);
      statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
    }
    const row = {
      name: p.name,
      path: p.path,
      n: N,
      status: [...statuses].map(([s, c]) => `${s}x${c}`).join(' '),
      p50: percentile(times, 50),
      p95: percentile(times, 95),
      max: Math.max(...times),
    };
    pageRows.push(row);
    console.log(`${p.name.padEnd(36)} ${p.path.padEnd(26)} p50 ${r1(row.p50)} ms  p95 ${r1(row.p95)} ms  [${row.status}]`);
  }
  return pageRows;
}

// --- part 2: crypto inside workerd ----------------------------------------------------------------------------
const ops = [
  { op: 'pbkdf2-hash', name: 'hashPassword (PBKDF2-SHA256, 100k) [retired]' },
  { op: 'pbkdf2-verify', name: 'verifyPassword (PBKDF2-SHA256, 100k) [retired]' },
  { op: 'hmac-magic', name: 'magic-link HMAC-SHA256 (import + 2 signs)' },
  { op: 'hmac-session', name: 'signSession (2 HMACs, old session code)' },
  // The M1 sign-in scheme:
  { op: 'link-issue', name: 'M1 sign-in link: issue (sign)' },
  { op: 'link-verify', name: 'M1 sign-in link: verify' },
  { op: 'session-issue', name: 'M1 admin session cookie: issue' },
  { op: 'session-verify', name: 'M1 admin session cookie: verify' },
];

async function cryptoBench() {
  const cryptoRows = [];
  for (const o of ops) {
    const probe = await call(`/api/dev-bench?op=${o.op}&n=1`);
    if (probe.status !== 200) {
      console.error(`/api/dev-bench?op=${o.op} answered ${probe.status}. Is BENCH_ENABLED=1 in dist/server/.dev.vars and is --host a tenant host?`);
      process.exit(1);
    }
    const inWorker = [];
    const wall = [];
    for (let i = 0; i < N; i++) {
      const r = await call(`/api/dev-bench?op=${o.op}&n=1`);
      wall.push(r.ms);
      inWorker.push(JSON.parse(r.body).ms[0]);
    }
    // workerd's timer ticks in whole milliseconds, so a sub-millisecond op reads 0 or 1. For those ops, also time
    // batches of 200 calls inside one request and divide, to get a usable per-call average.
    let batchP50 = NaN;
    let batchP95 = NaN;
    if (/^(hmac|link|session)/.test(o.op)) {
      const perCall = [];
      for (let i = 0; i < 20; i++) {
        const r = await call(`/api/dev-bench?op=${o.op}&n=200`);
        const ms = JSON.parse(r.body).ms;
        perCall.push(ms.reduce((a, b) => a + b, 0) / ms.length);
      }
      batchP50 = percentile(perCall, 50);
      batchP95 = percentile(perCall, 95);
    }
    const row = {
      name: o.name,
      op: o.op,
      n: N,
      inWorkerP50: percentile(inWorker, 50),
      inWorkerP95: percentile(inWorker, 95),
      batchAvgP50: batchP50,
      batchAvgP95: batchP95,
      wallP50: percentile(wall, 50),
      wallP95: percentile(wall, 95),
    };
    cryptoRows.push(row);
    console.log(
      `${o.name.padEnd(48)} in-worker p50 ${r2(row.inWorkerP50)} p95 ${r2(row.inWorkerP95)} ms` +
        (Number.isFinite(batchP50) ? ` | per-call avg in batches of 200: p50 ${r2(batchP50)} p95 ${r2(batchP95)} ms` : '') +
        ` | round trip p50 ${r2(row.wallP50)} p95 ${r2(row.wallP95)} ms`,
    );
  }
  return cryptoRows;
}

const pageRows = cryptoOnly ? [] : await pagesBench();
const cryptoRows = await cryptoBench();

// --- report ---------------------------------------------------------------------------------------------------
const md = [
  `Local screen only (wall time on this machine, loopback, host ${host}, ${N} requests each after ${WARMUP} warm-up). Not Cloudflare CPU time.`,
  '',
  ...(pageRows.length
    ? [
        '| Page | Path | Status | p50 ms | p95 ms | max ms |',
        '|---|---|---|---|---|---|',
        ...pageRows.map((r) => `| ${r.name} | \`${r.path}\` | ${r.status} | ${r1(r.p50)} | ${r1(r.p95)} | ${r1(r.max)} |`),
        '',
      ]
    : []),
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
const suffix = cryptoOnly ? '-crypto' : '';
writeFileSync(join(root, '.spike', `cpu-bench${suffix}.json`), JSON.stringify({ base, host, n: N, pageRows, cryptoRows }, null, 2) + '\n');
writeFileSync(join(root, '.spike', `cpu-bench${suffix}.md`), md);
console.log(`\nSaved .spike/cpu-bench${suffix}.json and .spike/cpu-bench${suffix}.md`);

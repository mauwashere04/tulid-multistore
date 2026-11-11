// Hostname -> D1 isolation check for the M0 spike. Run against a running `wrangler dev` of the Phase 4 build,
// after `node tools/seed-tenants.mjs`.
//
//   node tools/isolation-check.mjs [--base http://127.0.0.1:8787]
//
// Requests use a Host header (the connection always goes to --base). It checks that:
//   1. alpha.localhost shows only alpha's products and store name (home and catalog), beta.localhost only beta's;
//      neither shows the other's products or the legacy single-store products;
//   2. unknown hosts get 404, show no products, and cause zero tenant-DB calls (counter delta);
//   3. the cron handler ran for BOTH tenants: the per-tenant counters moved, and each tenant's own settings table
//      holds a fresh `cron_last_run` marker.
// Counters come from /api/dev-tenants (dev-only; needs BENCH_ENABLED=1 in dist/server/.dev.vars).
// Exit code 0 only if every check passes. Results are also written to .spike/isolation-check.json.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { req, waitForServer } from './lib/req.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://127.0.0.1:8787';

const PRODUCTS = {
  alpha: ['Alpha Anvil', 'Alpha Lantern'],
  beta: ['Beta Bell', 'Beta Kettle', 'Beta Compass'],
  legacy: ['Sample Tee', 'Sample Mug'],
};
const STORE_NAME = { alpha: 'Alpha Store', beta: 'Beta Store' };

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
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

// 1. each host shows only its own data ------------------------------------------------------------------------
for (const tenant of ['alpha', 'beta']) {
  const other = tenant === 'alpha' ? 'beta' : 'alpha';
  for (const path of ['/', '/products']) {
    const r = await req(base, path, { host: `${tenant}.localhost:8787` });
    const own = PRODUCTS[tenant].filter((p) => r.body.includes(p));
    const foreign = [...PRODUCTS[other], ...PRODUCTS.legacy].filter((p) => r.body.includes(p));
    check(
      `${tenant}.localhost ${path}: 200, all ${PRODUCTS[tenant].length} own products, nothing foreign`,
      r.status === 200 && own.length === PRODUCTS[tenant].length && foreign.length === 0,
      `status ${r.status}, own ${own.length}/${PRODUCTS[tenant].length}, foreign [${foreign.join(', ')}]`,
    );
    check(
      `${tenant}.localhost ${path}: shows "${STORE_NAME[tenant]}", not "${STORE_NAME[other]}"`,
      r.body.includes(STORE_NAME[tenant]) && !r.body.includes(STORE_NAME[other]),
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
    const leaked = [...PRODUCTS.alpha, ...PRODUCTS.beta, ...PRODUCTS.legacy].filter((p) => r.body.includes(p));
    check(`unknown host ${h} ${path}: 404 and no product data`, r.status === 404 && leaked.length === 0, `status ${r.status}`);
  }
}
const after = await counters();
const delta = (id) => (after.dbCalls[id] ?? 0) - (before.dbCalls[id] ?? 0);
check(
  'unknown hosts made no tenant-DB call (alpha and beta counters unchanged)',
  delta('alpha') === 0 && delta('beta') === 0,
  `alpha +${delta('alpha')}, beta +${delta('beta')}`,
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
  if ((cronAfter.cronRuns.alpha ?? 0) > (cronBefore.cronRuns.alpha ?? 0) && (cronAfter.cronRuns.beta ?? 0) > (cronBefore.cronRuns.beta ?? 0)) break;
  await new Promise((r) => setTimeout(r, 500));
}
for (const id of ['alpha', 'beta']) {
  const ran = (cronAfter.cronRuns[id] ?? 0) - (cronBefore.cronRuns[id] ?? 0);
  const touched = (cronAfter.dbCalls[id] ?? 0) - (cronBefore.dbCalls[id] ?? 0);
  check(`cron swept tenant ${id} (run counter +${ran}, DB calls +${touched})`, ran >= 1 && touched > 0);
}

// Independent evidence: each tenant's own DB holds the marker row the sweep wrote.
for (const [id, binding] of [['alpha', 'DB_ALPHA'], ['beta', 'DB_BETA']]) {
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

const failed = checks.filter((c) => !c.ok);
mkdirSync(join(root, '.spike'), { recursive: true });
writeFileSync(join(root, '.spike', 'isolation-check.json'), JSON.stringify({ base, ranAt: new Date().toISOString(), checks, passed: failed.length === 0 }, null, 2) + '\n');
console.log(failed.length === 0 ? '\nISOLATION CHECK: PASS' : `\nISOLATION CHECK: FAIL (${failed.length} failing)`);
process.exit(failed.length === 0 ? 0 : 1);

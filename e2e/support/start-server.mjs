// What Playwright's webServer runs (playwright.config.ts). In order:
//   1. check .dev.vars has what the dev-only sign-in link viewer needs (BENCH_ENABLED=1, the operator address);
//   2. reset the LOCAL database to a fresh seeded state with the repo's own helper (tools/reset-local-db.mjs: wipes
//      .wrangler/state/v3/d1 and r2, migrates, seeds alpha/beta/gamma), then load the e2e stores (fixtures.mjs);
//   3. start `astro dev` on port 8787, the port the sample stores' canonical origins and sign-in links assume.
// Everything is local files: nothing here can reach a remote D1 (every wrangler call carries --local).
//
// If a dev server is ALREADY answering on 8787, Playwright reuses it and never runs this file: the database is then
// whatever that server has, and global-setup.ts says so if the e2e stores are missing.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mark } from '../../scripts/round-timing.mjs';
import { OPERATOR, PORT, seedSql } from './fixtures.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function fail(message) {
  console.error(`\n[e2e] ${message}\n`);
  process.exit(1);
}

// 1. .dev.vars ---------------------------------------------------------------------------------------------------
let vars = '';
try {
  vars = readFileSync(join(root, '.dev.vars'), 'utf8');
} catch {
  fail('.dev.vars is missing. Copy .dev.vars.example to .dev.vars and fill it in (see README, "Local setup").');
}
if (!/^BENCH_ENABLED=1\s*$/m.test(vars)) fail('.dev.vars needs BENCH_ENABLED=1: the e2e suite reads sign-in links from the dev-only link viewer.');
if (!new RegExp(`^PLATFORM_ADMINS=.*${OPERATOR.replace('.', '\\.')}`, 'm').test(vars)) fail(`.dev.vars needs PLATFORM_ADMINS=${OPERATOR} (the e2e operator).`);
if (!/^STOREPIER_BASE_ORIGIN=http:\/\/platform\.localhost:8787\s*$/m.test(vars)) fail('.dev.vars needs STOREPIER_BASE_ORIGIN=http://platform.localhost:8787.');

// 2. fresh database ----------------------------------------------------------------------------------------------
function secondsSince(started) {
  return ((Date.now() - started) / 1000).toFixed(1);
}

function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function seedFingerprint() {
  const rootSeeds = readdirSync(root)
    .filter((name) => /^seed.*\.sql$/i.test(name))
    .map((name) => join(root, name));
  const files = [
    ...filesUnder(join(root, 'migrations')),
    ...filesUnder(join(root, 'migrations-pool')),
    join(root, 'tools', 'sample-tenants.json'),
    ...rootSeeds,
    join(root, 'e2e', 'support', 'fixtures.mjs'),
  ]
    .map((file) => resolve(file))
    .filter((file, index, list) => existsSync(file) && list.indexOf(file) === index)
    .sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(relative(root, file).replaceAll('\\', '/'));
    hash.update('\0');
    hash.update(readFileSync(file));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function writeSeedMarker(hash) {
  const marker = join(root, '.wrangler', 'state', 'e2e-seed.marker');
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, `${hash}\n`);
}

function reuseSeededDb(hash) {
  if (process.env.E2E_FAST !== '1') return false;
  const marker = join(root, '.wrangler', 'state', 'e2e-seed.marker');
  const d1 = join(root, '.wrangler', 'state', 'v3', 'd1');
  if (!existsSync(marker) || !existsSync(d1)) return false;
  return readFileSync(marker, 'utf8').trim() === hash;
}

function watchDevPort(port, started) {
  const hosts = ['127.0.0.1', '::1'];
  let hostIndex = 0;
  const tryOnce = () => {
    const socket = connect({ host: hosts[hostIndex % hosts.length], port });
    hostIndex += 1;
    socket.unref();
    let settled = false;
    const again = () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      const timer = setTimeout(tryOnce, 250);
      timer.unref();
    };
    socket.setTimeout(1000);
    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      socket.end();
      mark('e2e: astro dev ready', (Date.now() - started) / 1000);
    });
    socket.once('timeout', again);
    socket.once('error', again);
  };
  tryOnce();
}

// 2. fresh database ----------------------------------------------------------------------------------------------
const fingerprint = seedFingerprint();
if (reuseSeededDb(fingerprint)) {
  console.log('[e2e] fast: reusing seeded DB');
  mark('e2e: reused seeded DB', 0);
  // Local only, so no run inherits limits from an earlier one.
  const tmp = join(root, '.wrangler', 'tmp');
  mkdirSync(tmp, { recursive: true });
  const limitsFile = join(tmp, 'e2e-reset-limits.sql');
  writeFileSync(limitsFile, 'DELETE FROM auth_throttle;\nDELETE FROM auth_codes;\nDELETE FROM popup_signup_limits;\nDELETE FROM email_daily_sends;\n');
  const resetLimitsStarted = Date.now();
  try {
    const cleared = spawnSync(process.execPath, [join(root, 'tools', 'wr.mjs'), 'd1', 'execute', 'DB_POOL', '--local', `--file=${limitsFile}`], {
      cwd: root,
      stdio: 'inherit',
      timeout: 300_000,
    });
    if (cleared.status !== 0) fail('Resetting local rate limits failed; see the wrangler output above.');
  } finally {
    rmSync(limitsFile, { force: true });
  }
  mark('e2e: reset rate limits', (Date.now() - resetLimitsStarted) / 1000);
} else {
  console.log('[e2e] resetting the local database (tools/reset-local-db.mjs) ...');
  const resetStarted = Date.now();
  const reset = spawnSync(process.execPath, [join(root, 'tools', 'reset-local-db.mjs')], { cwd: root, stdio: 'inherit', timeout: 900_000 });
  console.log(`[e2e] reset-local-db ${secondsSince(resetStarted)}s`);
  mark('e2e: reset-local-db', (Date.now() - resetStarted) / 1000);
  if (reset.status !== 0) fail('tools/reset-local-db.mjs failed; see its output above.');

  console.log('[e2e] loading the e2e stores ...');
  const tmp = join(root, '.wrangler', 'tmp');
  mkdirSync(tmp, { recursive: true });
  const seedFile = join(tmp, 'e2e-seed.sql');
  writeFileSync(seedFile, `${seedSql()}\n`);
  const e2eSeedStarted = Date.now();
  try {
    const seeded = spawnSync(process.execPath, [join(root, 'tools', 'wr.mjs'), 'd1', 'execute', 'DB_POOL', '--local', `--file=${seedFile}`], {
      cwd: root,
      stdio: 'inherit',
      timeout: 300_000,
    });
    console.log(`[e2e] e2e stores ${secondsSince(e2eSeedStarted)}s`);
    mark('e2e: e2e seed', (Date.now() - e2eSeedStarted) / 1000);
    if (seeded.status !== 0) fail('Loading the e2e seed failed; see the wrangler output above.');
  } finally {
    rmSync(seedFile, { force: true });
  }
  writeSeedMarker(fingerprint);
}

// 3. the dev server ----------------------------------------------------------------------------------------------
console.log(`[e2e] starting astro dev on port ${PORT} ...`);
const devStarted = Date.now();
const dev = spawn(`npm run dev -- --port ${PORT}`, {
  cwd: root,
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, STOREPIER_E2E: '1' },
});
dev.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => dev.kill());
watchDevPort(PORT, devStarted);

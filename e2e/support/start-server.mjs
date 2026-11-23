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
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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

console.log('[e2e] resetting the local database (tools/reset-local-db.mjs) ...');
const resetStarted = Date.now();
const reset = spawnSync(process.execPath, [join(root, 'tools', 'reset-local-db.mjs')], { cwd: root, stdio: 'inherit', timeout: 900_000 });
console.log(`[e2e] reset-local-db ${secondsSince(resetStarted)}s`);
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
  if (seeded.status !== 0) fail('Loading the e2e seed failed; see the wrangler output above.');
} finally {
  rmSync(seedFile, { force: true });
}

// 3. the dev server ----------------------------------------------------------------------------------------------
console.log(`[e2e] starting astro dev on port ${PORT} ...`);
const dev = spawn(`npm run dev -- --port ${PORT}`, {
  cwd: root,
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, STOREPIER_E2E: '1' },
});
dev.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => dev.kill());

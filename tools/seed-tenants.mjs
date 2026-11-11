// Create and seed the two LOCAL tenant databases for the M0 isolation spike: apply the repo's migrations to
// DB_ALPHA and DB_BETA, then load seed-alpha.sql / seed-beta.sql (different products and store names).
// Local only (--local); nothing touches Cloudflare. Stop wrangler dev first if a migration run complains.
//   node tools/seed-tenants.mjs
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wr = join(root, 'tools', 'wr.mjs');

function run(...args) {
  const res = spawnSync(process.execPath, [wr, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) {
    console.error(`wr ${args.join(' ')} failed (exit ${res.status}):\n${(res.stdout ?? '').slice(-1200)}\n${(res.stderr ?? '').slice(-1200)}`);
    process.exit(1);
  }
}

for (const [binding, file] of [
  ['DB_ALPHA', './seed-alpha.sql'],
  ['DB_BETA', './seed-beta.sql'],
]) {
  run('d1', 'migrations', 'apply', binding, '--local');
  console.log(`${binding}: migrations applied`);
  run('d1', 'execute', binding, '--local', `--file=${file}`);
  console.log(`${binding}: ${file} loaded`);
}

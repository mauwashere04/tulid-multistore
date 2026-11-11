// Reset the LOCAL D1 state to a clean seeded store: delete .wrangler/state/v3/d1, re-apply migrations, run the
// repo's seed.sql, and raise the sample tee's stock (GET /checkout?method=demo reserves one unit per request, so
// a 200-request bench would otherwise sell the product out).
//   node tools/reset-local-db.mjs        (stop wrangler dev first; the setup wizard must be re-run afterwards)
import { rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const d1Dir = join(root, '.wrangler', 'state', 'v3', 'd1');
const wr = join(root, 'tools', 'wr.mjs');

rmSync(d1Dir, { recursive: true, force: true });
console.log(`Deleted ${d1Dir}`);

function run(...args) {
  // timeout: a step that stalls (seen once on the UPDATE under a spawned child) fails loudly instead of hanging.
  const res = spawnSync(process.execPath, [wr, ...args], { cwd: root, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (res.status !== 0) {
    console.error(`wr ${args.join(' ')} failed:\n${(res.stdout ?? '').slice(-800)}\n${(res.stderr ?? '').slice(-800)}`);
    process.exit(1);
  }
}

run('d1', 'migrations', 'apply', 'DB', '--local');
console.log('Migrations applied.');
run('d1', 'execute', 'DB', '--local', '--file=./seed.sql');
console.log('seed.sql applied.');
run('d1', 'execute', 'DB', '--local', '--command', "UPDATE products SET stock = 100000 WHERE slug = 'sample-tee'");
console.log('Stock for sample-tee set to 100000.');

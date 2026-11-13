// Reset ALL local tenant state to a fresh seeded start: delete .wrangler/state/v3/d1 and r2 (every tenant database
// and uploaded object), then migrate and seed every tenant in src/features/tenant/tenants.json
// (tools/seed-tenants.mjs). Stop wrangler dev first. Local files only.
//   node tools/reset-local-db.mjs
import { rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
for (const dir of ['d1', 'r2']) {
  const p = join(root, '.wrangler', 'state', 'v3', dir);
  rmSync(p, { recursive: true, force: true });
  console.log(`Deleted ${p}`);
}
const res = spawnSync(process.execPath, [join(root, 'tools', 'seed-tenants.mjs')], { cwd: root, stdio: 'inherit', timeout: 600_000 });
process.exit(res.status ?? 1);

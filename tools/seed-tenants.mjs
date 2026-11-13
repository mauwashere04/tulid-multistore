// Create and seed the LOCAL tenant databases: for every tenant in src/features/tenant/tenants.json, apply the repo's
// migrations to its D1 binding, then load seed-<slug>.sql if that file exists (different products and store names
// per store). Local only (--local); nothing touches Cloudflare.
//   node tools/seed-tenants.mjs                 migrate + seed every active tenant
//   node tools/seed-tenants.mjs --migrate-only  migrations only (npm run db:migrate)
//   node tools/seed-tenants.mjs --slug alpha    one tenant
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wr = join(root, 'tools', 'wr.mjs');
const args = process.argv.slice(2);
const migrateOnly = args.includes('--migrate-only');
const only = args.includes('--slug') ? args[args.indexOf('--slug') + 1] : null;

function run(...a) {
  const res = spawnSync(process.execPath, [wr, ...a], {
    cwd: root,
    encoding: 'utf8',
    timeout: 600_000, // a fresh 40-file migration run is slow on Windows
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) {
    console.error(`wr ${a.join(' ')} failed (exit ${res.status}):\n${(res.stdout ?? '').slice(-1200)}\n${(res.stderr ?? '').slice(-1200)}`);
    process.exit(1);
  }
}

const registry = JSON.parse(readFileSync(join(root, 'src', 'features', 'tenant', 'tenants.json'), 'utf8'));
const tenants = registry.tenants.filter((t) => t.status !== 'suspended' && (!only || t.slug === only));
if (tenants.length === 0) {
  console.error('No matching tenants in tenants.json.');
  process.exit(1);
}

// Three categories per seeded store. Re-runs insert nothing that is already there.
const CATEGORIES = {
  alpha: [
    ['Lanterns', 'lanterns', ['alpha-lantern']],
    ['Hardware', 'hardware', ['alpha-anvil']],
    ['Workshop', 'workshop', ['alpha-lantern', 'alpha-anvil']],
  ],
  beta: [
    ['Bells', 'bells', ['beta-bell']],
    ['Kitchen', 'kitchen', ['beta-kettle']],
    ['Navigation', 'navigation', ['beta-compass']],
  ],
  gamma: [
    ['Gizmos', 'gizmos', ['gamma-gizmo']],
    ['Parts', 'parts', ['gamma-sprocket']],
    ['Featured', 'featured', ['gamma-gizmo', 'gamma-sprocket']],
  ],
};

function categoryStatements(rows) {
  const sql = [];
  for (const [name, slug, products] of rows) {
    sql.push(
      `INSERT INTO categories (name, slug) SELECT '${name}', '${slug}' WHERE NOT EXISTS (SELECT 1 FROM categories WHERE slug = '${slug}')`,
    );
    for (const product of products) {
      sql.push(
        `INSERT INTO product_categories (product_id, category_id) SELECT p.id, c.id FROM products p JOIN categories c ON c.slug = '${slug}' WHERE p.slug = '${product}' AND NOT EXISTS (SELECT 1 FROM product_categories pc WHERE pc.product_id = p.id AND pc.category_id = c.id)`,
      );
    }
  }
  return sql;
}

for (const t of tenants) {
  run('d1', 'migrations', 'apply', t.dbBinding, '--local');
  console.log(`${t.dbBinding} (${t.slug}): migrations applied`);
  const seed = `seed-${t.slug}.sql`;
  if (!migrateOnly && existsSync(join(root, seed))) {
    run('d1', 'execute', t.dbBinding, '--local', `--file=./${seed}`);
    console.log(`${t.dbBinding} (${t.slug}): ${seed} loaded`);
  }
  if (!migrateOnly && CATEGORIES[t.slug]) {
    for (const sql of categoryStatements(CATEGORIES[t.slug])) {
      run('d1', 'execute', t.dbBinding, '--local', '--command', sql);
    }
    console.log(`${t.dbBinding} (${t.slug}): categories seeded`);
  }
}

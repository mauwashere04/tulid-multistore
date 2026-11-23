// Create and seed the LOCAL pooled database (DB_POOL): apply migrations-pool/, then for every sample store in
// tools/sample-tenants.json write its registry rows (tenants + tenant_hostnames), load seed-<slug>.sql (products,
// settings and theme install, every row carrying the store's tenant_id) and its three categories. Local only
// (--local); nothing touches Cloudflare. Safe to run again: every statement is skipped when its row already exists.
//   node tools/seed-tenants.mjs                 migrate + seed every active sample store
//   node tools/seed-tenants.mjs --migrate-only  migrations only (npm run db:migrate)
//   node tools/seed-tenants.mjs --slug alpha    one store
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEV_PASSWORD, devOwnerEmail } from './lib/dev-accounts.mjs';
import { hashPasswordSync, readPepper } from './lib/password.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wr = join(root, 'tools', 'wr.mjs');
const args = process.argv.slice(2);
const migrateOnly = args.includes('--migrate-only');
const only = args.includes('--slug') ? args[args.indexOf('--slug') + 1] : null;

function run(...a) {
  const res = spawnSync(process.execPath, [wr, ...a], {
    cwd: root,
    encoding: 'utf8',
    timeout: 600_000, // a fresh migration run is slow on Windows
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) {
    console.error(`wr ${a.join(' ')} failed (exit ${res.status}):\n${(res.stdout ?? '').slice(-1200)}\n${(res.stderr ?? '').slice(-1200)}`);
    process.exit(1);
  }
}

/** One line per step: name, then seconds. Wrangler startup dominates, so each step is one process. */
function timed(name, fn) {
  const started = Date.now();
  fn();
  console.log(`${name} ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

const sample = JSON.parse(readFileSync(join(root, 'tools', 'sample-tenants.json'), 'utf8'));
const POOL = sample.pool.binding;
const tenants = sample.tenants.filter((t) => t.status !== 'suspended' && (!only || t.slug === only));
if (tenants.length === 0) {
  console.error('No matching sample stores in tools/sample-tenants.json.');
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

const q = (s) => `'${String(s).replaceAll("'", "''")}'`;

/** The tenants row and its hostnames. INSERT OR IGNORE: an existing store is left exactly as it is. */
function registrySql(t) {
  const lines = [
    `INSERT OR IGNORE INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at) VALUES (${q(t.slug)}, ${q(t.slug)}, ${q(t.name)}, ${q(t.status)}, ${q(POOL)}, ${q(t.currency)}, ${q(t.themeId)}, ${q(t.canonicalOrigin)}, ${q(t.createdAt)});`,
  ];
  t.hostnames.forEach((h, i) => {
    lines.push(`INSERT OR IGNORE INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (${q(h)}, ${q(t.slug)}, ${i === 0 ? 1 : 0});`);
  });
  return lines.join('\n');
}

function categoryStatements(tenantId, rows) {
  const t = q(tenantId);
  const sql = [];
  for (const [name, slug, products] of rows) {
    sql.push(
      `INSERT INTO categories (tenant_id, name, slug) SELECT ${t}, ${q(name)}, ${q(slug)} WHERE NOT EXISTS (SELECT 1 FROM categories WHERE tenant_id = ${t} AND slug = ${q(slug)})`,
    );
    for (const product of products) {
      sql.push(
        `INSERT INTO product_categories (tenant_id, product_id, category_id) SELECT ${t}, p.id, c.id FROM products p JOIN categories c ON c.slug = ${q(slug)} AND c.tenant_id = ${t} WHERE p.tenant_id = ${t} AND p.slug = ${q(product)} AND NOT EXISTS (SELECT 1 FROM product_categories pc WHERE pc.tenant_id = ${t} AND pc.product_id = p.id AND pc.category_id = c.id)`,
      );
    }
  }
  return sql;
}

timed('migrations', () => run('d1', 'migrations', 'apply', POOL, '--local'));

const tmp = join(root, '.wrangler', 'tmp');
mkdirSync(tmp, { recursive: true });

// The Fill-in owner for each sample store. Hashed with the same pepper the Worker reads from .dev.vars.
// INSERT OR IGNORE: a later e2e seed may insert its own accounts, and a re-run does not clobber a row.
// The dev sign-in page repairs a row whose hash does not match this password.
const devPasswordRecord = migrateOnly ? '' : hashPasswordSync(DEV_PASSWORD, readPepper(readFileSync(join(root, '.dev.vars'), 'utf8')));

function devOwnerSql(slug) {
  const email = devOwnerEmail(slug);
  return [
    `INSERT OR IGNORE INTO admin_users (tenant_id, email, role, status, credential_version) VALUES (${q(slug)}, ${q(email)}, 'owner', 'active', 1);`,
    `INSERT OR IGNORE INTO auth_accounts (email, password_record, must_set_password) VALUES (${q(email)}, ${q(devPasswordRecord)}, 0);`,
  ].join('\n');
}

// Registry, seed-<slug>.sql and categories are one file and one `d1 execute --file`.
// A separate execute per category statement was a fresh Wrangler process each time, and gamma's
// seven of those ran past the 10 minute reset limit. This path uploads no R2 objects.
for (const t of tenants) {
  if (migrateOnly) continue;
  timed(`seed ${t.slug}`, () => {
    const parts = [registrySql(t)];
    const seedName = `seed-${t.slug}.sql`;
    const seedPath = join(root, seedName);
    if (existsSync(seedPath)) parts.push(readFileSync(seedPath, 'utf8'));
    const categories = CATEGORIES[t.slug];
    if (categories) parts.push(categoryStatements(t.slug, categories).map((sql) => (sql.endsWith(';') ? sql : `${sql};`)).join('\n'));
    parts.push(devOwnerSql(t.slug));
    const file = join(tmp, `seed-tenant-${t.slug}.sql`);
    writeFileSync(file, `${parts.join('\n')}\n`);
    try {
      run('d1', 'execute', POOL, '--local', `--file=${file}`);
    } finally {
      rmSync(file, { force: true });
    }
  });
}

// Import a recorded Shopify-shaped export into one local store. No network.
//
//   node --experimental-strip-types scripts/import-shopify.mjs --store delta --dir test/fixtures --dry-run
//   node --experimental-strip-types scripts/import-shopify.mjs --store delta --dir test/fixtures --commit
//
// SHOPIFY_ADMIN_TOKEN, when set, only lets the CLI print the Admin URL it would have used.
// The request is never sent. Data always comes from the FAKE-* files in --dir.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminRequestPlan, normalizeShopifyExport } from '../src/features/import/shopify.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : '');

const store = opt('store');
const dir = resolve(root, opt('dir') || 'test/fixtures');
if (!store || (!flag('dry-run') && !flag('commit')) || (flag('dry-run') && flag('commit'))) {
  console.error('Usage: node --experimental-strip-types scripts/import-shopify.mjs --store <slug> (--dry-run | --commit) [--dir test/fixtures]');
  process.exit(2);
}

const readJson = (name) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
const normalized = normalizeShopifyExport({
  products: readJson('FAKE-products.json').products,
  pages: readJson('FAKE-pages.json').pages,
  articles: readJson('FAKE-articles.json').articles,
  redirects: readJson('FAKE-redirects.json').redirects,
  reviewsCsv: readFileSync(join(dir, 'FAKE-reviews.csv'), 'utf8'),
});

const token = process.env.SHOPIFY_ADMIN_TOKEN;
let admin = null;
if (token) {
  admin = adminRequestPlan(process.env.SHOPIFY_SHOP || 'fake-shop.myshopify.com', 'products', token);
}

const report = { ...normalized.report, adminCalled: false, adminUrl: admin?.url ?? null };
console.log(JSON.stringify(report, null, 2));
if (flag('dry-run')) process.exit(0);

const registry = JSON.parse(readFileSync(join(root, 'src/features/tenant/tenants.json'), 'utf8'));
const tenant = registry.tenants.find((row) => row.slug === store);
if (!tenant) {
  console.error(`No store "${store}" in tenants.json.`);
  process.exit(1);
}

const q = (value) => `'${String(value).replace(/'/g, "''")}'`;
const lines = [];
for (const product of normalized.products) {
  lines.push(
    `INSERT INTO products (name, slug, description, price_cents, currency, image_key, stock, active, public_id)
     SELECT ${q(product.name)}, ${q(product.slug)}, ${q(product.description)}, ${product.priceCents}, ${q(tenant.currency)}, ${product.image ? q(product.image.key) : 'NULL'}, ${product.stock}, ${product.active ? 1 : 0}, 'prod_' || lower(substr(hex(randomblob(10)),1,10))
     WHERE NOT EXISTS (SELECT 1 FROM products WHERE slug = ${q(product.slug)});`,
  );
  lines.push(
    `UPDATE products SET name = ${q(product.name)}, description = ${q(product.description)}, price_cents = ${product.priceCents}, image_key = ${product.image ? q(product.image.key) : 'NULL'}, stock = ${product.stock}, active = ${product.active ? 1 : 0}
     WHERE slug = ${q(product.slug)};`,
  );
}
for (const page of normalized.pages) {
  lines.push(
    `INSERT INTO pages (title, slug, body_markdown, published, public_id)
     SELECT ${q(page.title)}, ${q(page.slug)}, ${q(page.body)}, ${page.published ? 1 : 0}, 'page_' || lower(substr(hex(randomblob(10)),1,10))
     WHERE NOT EXISTS (SELECT 1 FROM pages WHERE slug = ${q(page.slug)});`,
  );
  lines.push(
    `UPDATE pages SET title = ${q(page.title)}, body_markdown = ${q(page.body)}, published = ${page.published ? 1 : 0}, updated_at = datetime('now')
     WHERE slug = ${q(page.slug)};`,
  );
}
for (const redirect of normalized.redirects) {
  lines.push(
    `INSERT INTO redirects (from_path, to_path) VALUES (${q(redirect.fromPath)}, ${q(redirect.toPath)})
     ON CONFLICT(from_path) DO UPDATE SET to_path = excluded.to_path;`,
  );
}
const slugs = [...new Set(normalized.reviews.map((review) => review.productSlug))];
if (slugs.length) {
  lines.push(`DELETE FROM product_reviews WHERE product_slug IN (${slugs.map(q).join(', ')});`);
  for (const review of normalized.reviews) {
    lines.push(
      `INSERT INTO product_reviews (product_slug, author, rating, body) VALUES (${q(review.productSlug)}, ${q(review.author)}, ${review.rating}, ${q(review.body)});`,
    );
  }
}
const sqlFile = join(root, '.platform', `import-${store}.sql`);
const { mkdirSync, writeFileSync } = await import('node:fs');
mkdirSync(join(root, '.platform'), { recursive: true });
writeFileSync(sqlFile, lines.join('\n'));

const wr = join(root, 'tools', 'wr.mjs');
const applied = spawnSync(process.execPath, [wr, 'd1', 'execute', tenant.dbBinding, '--local', `--file=${sqlFile}`], {
  cwd: root,
  encoding: 'utf8',
  timeout: 120_000,
});
if (applied.status !== 0) {
  console.error((applied.stdout ?? '').slice(-800));
  console.error((applied.stderr ?? '').slice(-800));
  process.exit(1);
}

for (const product of normalized.products) {
  if (!product.image) continue;
  const file = join(dir, product.image.file);
  if (!existsSync(file)) {
    console.error(`Missing fixture image ${file}`);
    process.exit(1);
  }
  const key = `t/${store}/${product.image.key}`;
  const put = spawnSync(
    process.execPath,
    [wr, 'r2', 'object', 'put', `minshop-images/${key}`, `--file=${file}`, '--local', '--content-type', 'image/png'],
    { cwd: root, encoding: 'utf8', timeout: 60_000 },
  );
  if (put.status !== 0) {
    console.error((put.stdout ?? '').slice(-400));
    console.error((put.stderr ?? '').slice(-400));
    process.exit(1);
  }
  console.log(`image ${key}`);
}

console.log(`committed into ${tenant.dbBinding} (${store})`);

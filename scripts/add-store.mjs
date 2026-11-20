// Add a store to the LOCAL pooled database (DB_POOL). A store is rows, not infrastructure: this writes the tenant, its
// hostnames (optional) and its default settings in one wrangler call, then optionally seeds sample data and issues the
// first owner's invitation link. Local D1 only: no login, no network, no Cloudflare API.
//
//   node --experimental-strip-types scripts/add-store.mjs --slug acme --name "Acme Mugs" [--owner owner@acme.test] \
//        [--hostname acme.localhost] [--currency usd] [--theme essentials] [--seed] [--force]
//
//   --slug       the store's id AND its public address: /s/<slug> on the platform host (3-40 chars of a-z, 0-9, -;
//                reserved words such as app, op, api, hooks, admin are refused: src/config/slugs.ts)
//   --hostname   optional. Without it the store is SLUG-ONLY: no tenant_hostnames row, reached at /s/<slug> on the
//                platform host. With it the store also answers on its own hostname (host mode).
//   --owner      optional. Issues a single-use owner invitation (7 days) and prints the link (/app/verify?token=...).
//   --seed       writes seed-<slug>.sql (two products, a store name, setup skipped) and loads it.
//
// Safe to run again: existing rows are left as they are (INSERT OR IGNORE), and a slug or hostname that belongs to a
// DIFFERENT store is refused before anything is written. Nothing is ever deleted. Stop `wrangler dev` first: writing the
// local SQLite files while it runs makes it reload and drop requests (refuses if port 8787 answers, unless --force).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSlug } from '../src/config/slugs.ts';
import { issueInvite, POOL, poolRow } from '../tools/lib/links.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ── arguments ───────────────────────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback = undefined) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const USAGE =
  'Usage: node --experimental-strip-types scripts/add-store.mjs --slug <slug> --name "<Store name>" [--owner <email>] [--hostname <host>] [--currency usd] [--theme essentials] [--seed] [--force]';
const slug = opt('slug');
if (!slug || flag('help')) {
  console.error(USAGE);
  process.exit(slug ? 0 : 2);
}
const input = {
  slug,
  name: opt('name', ''),
  owner: opt('owner', ''),
  hostname: opt('hostname', '') || null,
  currency: (opt('currency', 'usd') ?? 'usd').toLowerCase(),
  theme: opt('theme', 'essentials'),
};

// ── validation (before anything is written) ─────────────────────────────────────────────────────────────────
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const fail = (message, code = 1) => {
  console.error(message);
  process.exit(code);
};
const slugError = validateSlug(input.slug);
if (slugError) fail(slugError, 2);
if (!input.name.trim() || input.name.length > 80) fail('--name is required: 1 to 80 characters.', 2);
if (input.hostname !== null && !HOSTNAME.test(input.hostname)) fail(`--hostname "${input.hostname}": lowercase, no port, e.g. acme.localhost.`, 2);
if (!/^[a-z]{3}$/.test(input.currency)) fail('--currency: a 3-letter ISO 4217 code such as usd or eur.', 2);
if (!/^[a-z0-9-]+$/.test(input.theme)) fail('--theme: lowercase letters, digits and dashes.', 2);
if (input.owner && !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(input.owner)) fail('--owner must be an email address.', 2);

// ── safety: the dev server must not be running ──────────────────────────────────────────────────────────────
const serverUp = await new Promise((done) => {
  const s = net.connect({ host: '127.0.0.1', port: 8787 });
  s.setTimeout(700);
  s.on('connect', () => (s.destroy(), done(true)));
  s.on('timeout', () => (s.destroy(), done(false)));
  s.on('error', () => done(false));
});
if (serverUp && !flag('force')) {
  fail('Something is listening on 127.0.0.1:8787 (wrangler dev?). Stop it first: writing the local database under it makes it reload and drop requests. Use --force to ignore.', 3);
}

// ── where a slug-only store is canonical ────────────────────────────────────────────────────────────────────
function platformOrigin() {
  try {
    const m = /^STOREPIER_BASE_ORIGIN=(.+)$/m.exec(readFileSync(join(root, '.dev.vars'), 'utf8'));
    if (m?.[1].trim()) return new URL(m[1].trim()).origin;
  } catch {
    // no .dev.vars, or no such line: fall through to the sample platform host
  }
  const sample = JSON.parse(readFileSync(join(root, 'tools', 'sample-tenants.json'), 'utf8')).platform?.canonicalOrigin;
  return sample ?? 'http://platform.localhost:8787';
}
const canonicalOrigin = input.hostname ? `http://${input.hostname}:8787` : platformOrigin();

// ── refuse a slug or hostname that belongs to another store ─────────────────────────────────────────────────
const q = (s) => `'${String(s).replaceAll("'", "''")}'`;
const existing = poolRow(`SELECT id, slug FROM tenants WHERE id = ${q(slug)}`);
const slugOwner = poolRow(`SELECT id FROM tenants WHERE slug = ${q(slug)} AND id <> ${q(slug)}`);
const retired = poolRow(`SELECT tenant_id FROM tenant_slug_history WHERE old_slug = ${q(slug)} AND tenant_id <> ${q(slug)} AND expires_at > datetime('now')`);
if (slugOwner) fail(`The store address "${slug}" is already used by the store "${slugOwner.id}".`);
if (retired) fail(`The store address "${slug}" still redirects to the store "${retired.tenant_id}" (a renamed store keeps its old address for 90 days).`);
if (input.hostname) {
  const hostOwner = poolRow(`SELECT tenant_id FROM tenant_hostnames WHERE hostname = ${q(input.hostname)} AND tenant_id <> ${q(slug)}`);
  if (hostOwner) fail(`The hostname "${input.hostname}" belongs to the store "${hostOwner.tenant_id}".`);
  const platformHosts = [...(JSON.parse(readFileSync(join(root, 'tools', 'sample-tenants.json'), 'utf8')).platform?.hostnames ?? [])];
  if (platformHosts.includes(input.hostname)) fail(`The hostname "${input.hostname}" belongs to the platform host.`);
}

// ── run: wrangler through tools/wr.mjs (non-interactive) ────────────────────────────────────────────────────
function wr(...args) {
  const res = spawnSync(process.execPath, [join(root, 'tools', 'wr.mjs'), ...args], {
    cwd: root, encoding: 'utf8', timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) fail(`wrangler ${args.slice(0, 3).join(' ')} failed: ${(res.stdout ?? '').slice(-500)} ${(res.stderr ?? '').slice(-500)}`);
}

mkdirSync(join(root, '.platform'), { recursive: true });
const registryFile = join(root, '.platform', `add-store-${slug}.sql`);
const statements = [
  `INSERT OR IGNORE INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin) VALUES (${q(slug)}, ${q(slug)}, ${q(input.name.trim())}, 'active', ${q(POOL)}, ${q(input.currency)}, ${q(input.theme)}, ${q(canonicalOrigin)});`,
  ...(input.hostname
    ? [`INSERT OR IGNORE INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (${q(input.hostname)}, ${q(slug)}, 1);`]
    : []),
  `INSERT OR IGNORE INTO settings (tenant_id, key, value) VALUES (${q(slug)}, 'store_name', ${q(input.name.trim())});`,
  `INSERT OR IGNORE INTO settings (tenant_id, key, value) VALUES (${q(slug)}, 'time_zone', 'UTC');`,
];
writeFileSync(registryFile, `${statements.join('\n')}\n`);
try {
  wr('d1', 'execute', POOL, '--local', `--file=${registryFile}`);
} finally {
  rmSync(registryFile, { force: true });
}
console.log(existing ? `registry   ${slug}: already registered (nothing overwritten)` : `registry   ${slug}: registered (${input.hostname ? `host ${input.hostname}` : 'slug-only, no hostname'})`);

// Local fixture data: two products, a store name, setup skipped. Every row carries tenant_id.
if (flag('seed')) {
  const seedFile = join(root, `seed-${slug}.sql`);
  if (!existsSync(seedFile)) {
    const cap = slug.charAt(0).toUpperCase() + slug.slice(1);
    const t = q(slug);
    const product = (n, s, desc, price, stock) =>
      `INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)\nSELECT ${t}, ${q(n)}, ${q(s)}, ${q(desc)}, ${price}, ${stock}\nWHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = ${t} AND name = ${q(n)});\n`;
    const setting = (k, v) => `INSERT INTO settings (tenant_id, key, value) VALUES (${t}, '${k}', ${q(v)})\n  ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value;\n`;
    writeFileSync(
      seedFile,
      `-- Storepier local store ${slug.toUpperCase()} (tenant_id '${slug}', ${input.hostname ? `host ${input.hostname}` : 'slug-only: /s/' + slug}), seeded into the pooled DB_POOL. Generated by scripts/add-store.mjs --seed.\n` +
        `-- Local fixture data only: it also skips the first-run wizard. Every row carries tenant_id '${slug}'. Re-runnable.\n\n` +
        product(`${cap} Gizmo`, `${slug}-gizmo`, `Clever. Sold only by the ${cap} store.`, 4200, 25) +
        '\n' +
        product(`${cap} Sprocket`, `${slug}-sprocket`, `Toothy. Sold only by the ${cap} store.`, 1500, 80) +
        `\nUPDATE products SET public_id = 'prod_' || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = ${t} AND public_id IS NULL;\n\n` +
        setting('store_name', `${cap} Store`) +
        setting('time_zone', 'UTC') +
        setting('setup_complete', '1'),
    );
  }
  wr('d1', 'execute', POOL, '--local', `--file=./seed-${slug}.sql`);
  console.log(`seed       seed-${slug}.sql loaded`);
}

// The first owner's invitation: signed here with AUTH_SECRET from .dev.vars, recorded in the store's auth_tokens.
let inviteUrl = null;
if (input.owner) {
  inviteUrl = issueInvite({ slug, email: input.owner, role: 'owner' }).url;
  console.log(`invite     owner ${input.owner} (single use, 7 days)`);
}

const where = input.hostname
  ? `http://${input.hostname}:8787/  (and /s/${slug} on the platform host redirects there)`
  : `${platformOrigin()}/s/${slug}/  (slug-only: no hostname)`;
console.log(`\nStore "${slug}" is in the local pooled database. Open it at ${where}`);
console.log(
  input.hostname
    ? 'Admin: /app on the store\'s own hostname (sign in at /app/login).'
    : `Admin: sign in with the owner's email at ${platformOrigin()}/app/login (one email-only page for every store; the link arrives by email).`,
);
if (inviteUrl) console.log(`\nOwner invitation (shown once; single use):\n${inviteUrl}`);
console.log('\nNext: start the Worker (npm run preview, or npm run dev) and open the address above.');

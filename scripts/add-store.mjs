// Add a store to the LOCAL multi-tenant setup. Same six steps as the platform dashboard's create flow, run by the same
// engine (src/features/platform/provision.ts), against local D1 only. No login, no network, no Cloudflare API.
//
//   node --experimental-strip-types scripts/add-store.mjs --slug gamma --name "Gamma Store" --owner owner@gamma.test \
//        [--currency usd] [--hostname gamma.localhost] [--seed] [--acknowledge] [--extra-d1 N] [--force]
//
//   cap_check   counts the d1_databases in wrangler.jsonc (+ --extra-d1 N pretend ones for the demo, control, backup...);
//               refuses at 10, asks for --acknowledge when the new database would be the 9th or 10th
//   create_d1   adds binding DB_<SLUG> / database_name tulid-<slug> to wrangler.jsonc with a PLACEHOLDER database_id
//   migrate     wrangler d1 migrations apply DB_<SLUG> --local (through tools/wr.mjs)
//   register    adds the store to src/features/tenant/tenants.json as "provisioning"
//   redeploy    LOCAL MEANING: marks it "active". Run `npm run build` and restart `wrangler dev` to serve it.
//   invite      signs an owner invite and inserts its row into the new local database
//
// The job is recorded in .platform/jobs/<slug>.json; running the same command again resumes at the first step that is
// not done. Nothing is ever deleted. --seed also writes seed-<slug>.sql (two products and a store name, local fixture
// data for tools/isolation-check.mjs) and loads it. Stop `wrangler dev` first: writing the local SQLite files while it
// runs makes it reload and drop requests (the script refuses to run if port 8787 answers, unless --force).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bindingFor, dbNameFor, newJob, originFor, runJob, STEPS } from '../src/features/platform/provision.ts';
import { d1, d1Row, signLink } from '../tools/lib/links.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wranglerPath = join(root, 'wrangler.jsonc');
const tenantsPath = join(root, 'src', 'features', 'tenant', 'tenants.json');
const jobsDir = join(root, '.platform', 'jobs');

// ── arguments ───────────────────────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback = undefined) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const slug = opt('slug');
if (!slug || flag('help')) {
  console.error('Usage: node --experimental-strip-types scripts/add-store.mjs --slug <slug> --name "<Store name>" --owner <email> [--currency usd] [--hostname <slug>.localhost] [--theme essentials] [--seed] [--acknowledge] [--extra-d1 N]');
  process.exit(slug ? 0 : 2);
}
const input = {
  slug,
  storeName: opt('name', ''),
  ownerEmail: opt('owner', ''),
  currency: opt('currency', 'usd'),
  hostname: opt('hostname', `${slug}.localhost`),
  themeId: opt('theme', 'essentials'),
};
const extraD1 = Math.max(0, Number(opt('extra-d1', '0')) || 0);

// ── safety: the dev server must not be running ──────────────────────────────────────────────────────────────────
const serverUp = await new Promise((done) => {
  const s = net.connect({ host: '127.0.0.1', port: 8787 });
  s.setTimeout(700);
  s.on('connect', () => (s.destroy(), done(true)));
  s.on('timeout', () => (s.destroy(), done(false)));
  s.on('error', () => done(false));
});
if (serverUp && !flag('force')) {
  console.error('Something is listening on 127.0.0.1:8787 (wrangler dev?). Stop it first: writing the local databases under it makes it reload and drop requests. Use --force to ignore.');
  process.exit(3);
}

// ── wrangler.jsonc / tenants.json editing ───────────────────────────────────────────────────────────────────────
// wrangler.jsonc has only whole-line comments and trailing commas; strip both (enough for this file, not a general JSONC parser).
const readJsonc = (text) =>
  JSON.parse(text.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n').replace(/,(\s*[}\]])/g, '$1'));

function d1Bindings() {
  return (readJsonc(readFileSync(wranglerPath, 'utf8')).d1_databases ?? []).map((d) => ({ binding: d.binding, name: d.database_name, id: d.database_id }));
}

/** Insert one object at the end of the "d1_databases" array, keeping every comment and the rest of the file as is. */
function addD1Binding({ binding, name, id }) {
  const text = readFileSync(wranglerPath, 'utf8');
  const start = text.indexOf('"d1_databases"');
  if (start < 0) throw new Error('No "d1_databases" in wrangler.jsonc');
  const open = text.indexOf('[', start);
  let depth = 0;
  let close = -1;
  let inString = false;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (!inString && c === '/' && text[i + 1] === '/') {
      i = text.indexOf('\n', i) - 1; // skip a line comment
      if (i < 0) break;
      continue;
    }
    if (c === '"' && text[i - 1] !== '\\') inString = !inString;
    if (inString) continue;
    if (c === '[') depth++;
    if (c === ']' && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close < 0) throw new Error('Could not find the end of "d1_databases"');
  const before = text.slice(0, close).trimEnd();
  if (!before.endsWith('}')) throw new Error('Unexpected d1_databases layout; add the binding by hand');
  const entry = `{\n\t\t\t"binding": "${binding}",\n\t\t\t"database_name": "${name}",\n\t\t\t"database_id": "${id}",\n\t\t\t"migrations_dir": "migrations"\n\t\t}`;
  writeFileSync(wranglerPath, `${before},\n\t\t${entry}\n\t${text.slice(close)}`);
}

const readTenants = () => JSON.parse(readFileSync(tenantsPath, 'utf8'));
// Keep short string arrays on one line ("hostnames": ["a.localhost"]) so the file stays readable and diffs stay small.
const writeTenants = (doc) =>
  writeFileSync(
    tenantsPath,
    `${JSON.stringify(doc, null, 2).replace(/\[\s*((?:"[^"\n]*"\s*,?\s*)+)\]/g, (_m, inner) => `[${inner.trim().replace(/\s*,\s*/g, ', ')}]`)}\n`,
  );
const placeholderId = (name) => `00000000-0000-4000-8000-${createHash('sha1').update(name).digest('hex').slice(0, 12)}`;

// ── the local Provisioner ───────────────────────────────────────────────────────────────────────────────────────
const bindingOf = (db) => bindingFor(db.name.replace(/^tulid-/, ''));

const localProvisioner = {
  kind: 'local',
  async listD1() {
    const real = d1Bindings().map((d) => ({ name: d.name, id: d.id }));
    const pad = Array.from({ length: Math.max(0, extraD1 - real.length) }, (_, i) => ({ name: `pretend-${i + 1}`, id: placeholderId(`pretend-${i + 1}`) }));
    return [...real, ...pad];
  },
  async createD1(name) {
    const id = placeholderId(name);
    addD1Binding({ binding: bindingFor(name.replace(/^tulid-/, '')), name, id });
    return { name, id };
  },
  async runMigrations(db) {
    const binding = bindingOf(db);
    const count = () => {
      try {
        return Number(d1Row(binding, 'SELECT COUNT(*) AS n FROM d1_migrations')?.n ?? 0);
      } catch {
        return 0; // database file does not exist yet
      }
    };
    const before = count();
    const res = spawnSync(process.execPath, [join(root, 'tools', 'wr.mjs'), 'd1', 'migrations', 'apply', binding, '--local'], {
      cwd: root, encoding: 'utf8', timeout: 900_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (res.status !== 0) throw new Error(`wrangler migrations apply ${binding} failed: ${(res.stdout ?? '').slice(-500)} ${(res.stderr ?? '').slice(-500)}`);
    const after = count();
    return { applied: Array.from({ length: Math.max(0, after - before) }, (_, i) => `#${before + i + 1}`), skipped: Array.from({ length: before }, (_, i) => `#${i + 1}`) };
  },
  async registerStore(entry) {
    const doc = readTenants();
    const at = doc.tenants.findIndex((t) => t.slug === entry.slug);
    const row = {
      slug: entry.slug,
      hostnames: entry.hostnames,
      dbBinding: entry.dbBinding,
      canonicalOrigin: entry.canonicalOrigin,
      currency: entry.currency,
      themeId: entry.themeId,
      status: at >= 0 ? doc.tenants[at].status : entry.status,
      createdAt: new Date().toLocaleDateString('en-CA'), // YYYY-MM-DD, local date (alpha and beta use the same)
    };
    if (at >= 0) doc.tenants[at] = row;
    else doc.tenants.push(row);
    writeTenants(doc);
  },
  async redeploy({ slug: s }) {
    const doc = readTenants();
    const row = doc.tenants.find((t) => t.slug === s);
    if (!row) throw new Error(`${s} is not in tenants.json`);
    row.status = 'active';
    writeTenants(doc);
    return { versionId: `local-${new Date().toISOString()}` };
  },
  async insertInvite(db, row) {
    // Values come from a validated email, a fixed role and our own nonce/timestamp; check them before building SQL.
    if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(row.email)) throw new Error('Bad email');
    if (!/^[A-Za-z0-9_-]+$/.test(row.nonce) || !['owner', 'staff'].includes(row.role)) throw new Error('Bad invite row');
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(row.expiresAt)) throw new Error('Bad expiry');
    d1(
      bindingOf(db),
      `INSERT OR IGNORE INTO auth_tokens (nonce, kind, email, role, issued_by, expires_at) VALUES ('${row.nonce}', 'invite', '${row.email}', '${row.role}', 'scripts/add-store', '${row.expiresAt}')`,
    );
  },
};

// ── run ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const migrations = readdirSync(join(root, 'migrations'))
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((name) => ({ name, sql: '' })); // wrangler reads the files itself; the engine only needs the names

mkdirSync(jobsDir, { recursive: true });
const jobFile = join(jobsDir, `${slug}.json`);
let job = existsSync(jobFile) ? JSON.parse(readFileSync(jobFile, 'utf8')) : null;
if (job) console.log(`Resuming job ${job.id} (${job.status}${job.stoppedAt ? ` at ${job.stoppedAt}` : ''})`);
else job = newJob(`local-${slug}`, input, new Date());

const taken = {
  slugs: new Set(readTenants().tenants.map((t) => t.slug)),
  hostnames: new Set([...readTenants().tenants.flatMap((t) => t.hostnames), ...(readTenants().platform?.hostnames ?? [])]),
};
// The job's own earlier register step must not make it look like a duplicate of itself.
if (job.steps.find((s) => s.name === 'register')?.status === 'ok') {
  taken.slugs.delete(slug);
  taken.hostnames.delete(job.input.hostname);
}

const final = await runJob(
  job,
  {
    provisioner: localProvisioner,
    migrations,
    now: () => new Date(),
    taken,
    save: async (j) => {
      const copy = structuredClone(j);
      delete copy.result.inviteUrl; // a bearer token: shown once below, never stored
      writeFileSync(jobFile, `${JSON.stringify(copy, null, 2)}\n`);
    },
    async signOwnerInvite({ slug: s, email }) {
      const { token, payload, expiresAt } = signLink({ kind: 'invite', slug: s, email, role: 'owner', ttlSeconds: 7 * 24 * 3600 });
      return { token, nonce: payload.n, expiresAt };
    },
  },
  { acknowledge: flag('acknowledge') },
);

for (const s of final.steps) {
  console.log(`${s.status === 'ok' ? 'ok     ' : s.status === 'pending' ? 'pending' : s.status.toUpperCase().padEnd(7)} ${s.name}${s.error ? `  ${s.error}` : ''}`);
}
if (final.status !== 'done') {
  console.error(`\nJob ${final.status} at ${final.stoppedAt}. Nothing was deleted. ${final.status === 'blocked' ? 'Re-run with --acknowledge to continue.' : 'Fix the cause and run the same command again to resume.'}`);
  process.exit(final.status === 'blocked' ? 4 : 1);
}

// Default theme row. Local only: the live install so the new host renders a theme before the owner opens the editor.
// Values are the validated slug and a theme id that already passed themeIdFor's slug rule.
const theme = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.themeId) ? input.themeId : 'essentials';
const heading = input.storeName.replace(/["'\\]/g, '').slice(0, 80) || 'Welcome';
const themeSql = `INSERT INTO theme_installs (id, theme_id, theme_version, name, role, settings_json, sections_json)
SELECT 'ti_${slug}_live', '${theme}', '1.0.0', '${theme}', 'live', '{}',
  '[{"id":"s_hero","type":"hero","settings":{"heading":"${heading}","subheading":"","button_label":"Shop","button_href":"/products"}},{"id":"s_grid","type":"product-grid","settings":{"heading":"Catalog","limit":8}}]'
WHERE NOT EXISTS (SELECT 1 FROM theme_installs WHERE role = 'live');`;

function loadSql(binding, sql, label) {
  const file = join(root, '.platform', `_${label}.sql`);
  mkdirSync(join(root, '.platform'), { recursive: true });
  writeFileSync(file, sql);
  const res = spawnSync(process.execPath, [join(root, 'tools', 'wr.mjs'), 'd1', 'execute', binding, '--local', `--file=${file}`], {
    cwd: root, encoding: 'utf8', timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) {
    console.error(`${label} failed: ${(res.stdout ?? '').slice(-400)} ${(res.stderr ?? '').slice(-400)}`);
    process.exit(1);
  }
}

loadSql(bindingFor(slug), themeSql, `${slug}-theme`);
console.log(`default theme "${theme}" installed on ${bindingFor(slug)}`);

// Local fixture catalog (not part of the platform flow): products, one category, one page, store name.
if (flag('seed')) {
  const seedFile = join(root, `seed-${slug}.sql`);
  if (!existsSync(seedFile)) {
    const cap = slug.charAt(0).toUpperCase() + slug.slice(1);
    const q = (s) => s.replace(/'/g, "''");
    const product = (n, s, desc, price, stock) =>
      `INSERT INTO products (name, slug, description, price_cents, stock)\nSELECT '${q(n)}', '${s}', '${q(desc)}', ${price}, ${stock}\nWHERE NOT EXISTS (SELECT 1 FROM products WHERE slug = '${s}');\n`;
    writeFileSync(
      seedFile,
      `-- Local fixture catalog for ${slug} (binding ${bindingFor(slug)}, host ${input.hostname}). Generated by scripts/add-store.mjs --seed.\n` +
        `-- Fake goods only. Skips the first-run wizard. Differs from every other store on purpose.\n\n` +
        product(`${cap} Canvas Tote`, `${slug}-canvas-tote`, `A plain tote. Sold only by the ${cap} store.`, 2400, 40) +
        '\n' +
        product(`${cap} Enamel Mug`, `${slug}-enamel-mug`, `A speckled mug. Sold only by the ${cap} store.`, 1800, 55) +
        '\n' +
        product(`${cap} Linen Notebook`, `${slug}-linen-notebook`, `Blank pages. Sold only by the ${cap} store.`, 1200, 70) +
        '\n' +
        product(`${cap} Brass Keyring`, `${slug}-brass-keyring`, `A small ring. Sold only by the ${cap} store.`, 900, 100) +
        `\n` +
        `INSERT INTO categories (name, slug)\nSELECT '${q(cap)} Goods', '${slug}-goods'\nWHERE NOT EXISTS (SELECT 1 FROM categories WHERE slug = '${slug}-goods');\n\n` +
        `INSERT INTO product_categories (product_id, category_id)\nSELECT p.id, c.id FROM products p, categories c\nWHERE c.slug = '${slug}-goods' AND p.slug LIKE '${slug}-%'\n  AND NOT EXISTS (SELECT 1 FROM product_categories pc WHERE pc.product_id = p.id AND pc.category_id = c.id);\n\n` +
        `INSERT INTO pages (title, slug, body_markdown, published)\nSELECT 'About ${q(cap)}', 'about', 'This is a fake catalog for local development. Nothing here is a real shop.', 1\nWHERE NOT EXISTS (SELECT 1 FROM pages WHERE slug = 'about');\n\n` +
        `INSERT INTO settings (key, value) VALUES ('store_name', '${q(cap)} Store')\n  ON CONFLICT(key) DO UPDATE SET value = excluded.value;\n` +
        `INSERT INTO settings (key, value) VALUES ('time_zone', 'UTC')\n  ON CONFLICT(key) DO UPDATE SET value = excluded.value;\n` +
        `INSERT INTO settings (key, value) VALUES ('setup_complete', '1')\n  ON CONFLICT(key) DO UPDATE SET value = excluded.value;\n` +
        `INSERT INTO settings (key, value) VALUES ('email_notify_to', '${q(input.ownerEmail)}')\n  ON CONFLICT(key) DO UPDATE SET value = excluded.value;\n\n` +
        `UPDATE products SET public_id = 'prod_' || lower(substr(hex(randomblob(10)),1,10)) WHERE public_id IS NULL;\n` +
        `UPDATE categories SET public_id = 'cat_' || lower(substr(hex(randomblob(10)),1,10)) WHERE public_id IS NULL;\n` +
        `UPDATE pages SET public_id = 'page_' || lower(substr(hex(randomblob(10)),1,10)) WHERE public_id IS NULL;\n`,
    );
  }
  const res = spawnSync(process.execPath, [join(root, 'tools', 'wr.mjs'), 'd1', 'execute', bindingFor(slug), '--local', `--file=./seed-${slug}.sql`], {
    cwd: root, encoding: 'utf8', timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) {
    console.error(`seed failed: ${(res.stdout ?? '').slice(-400)} ${(res.stderr ?? '').slice(-400)}`);
    process.exit(1);
  }
  console.log(`seed-${slug}.sql loaded into ${bindingFor(slug)}`);
}

console.log(`\nStore "${slug}" is registered (binding ${bindingFor(slug)}, database ${dbNameFor(slug)}, ${originFor(input.hostname)}).`);
console.log('Owner invitation (single use, 7 days; shown once):');
console.log(final.result.inviteUrl);
console.log('\nNext: npm run build, then restart `npx wrangler dev -c dist/server/wrangler.json --persist-to .wrangler/state --port 8787`.');
console.log(`Steps: ${STEPS.join(' > ')}`);

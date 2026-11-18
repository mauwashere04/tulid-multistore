// One-off, LOCAL ONLY: copy the three per-store sample databases (alpha, beta, gamma) into the pooled DB_POOL, stamping
// every row with its store's tenant_id, then print row counts per table per store (source vs pool) and run an orphan
// check on every foreign key. Reads the old databases and writes only DB_POOL, always with --local. No network, no
// Cloudflare API, no remote database.
//
//   node tools/wr.mjs d1 migrations apply DB_POOL --local     (or: node tools/seed-tenants.mjs --migrate-only)
//   node scripts/migrate-to-pool.mjs                          copy + verify
//   node scripts/migrate-to-pool.mjs --counts-only            verify only (no writes)
//
// How ids are handled. Row ids in the pool are globally unique (one AUTOINCREMENT sequence per table for all stores),
// while each old database counted from 1. So every id is shifted by a per-table base: the pool's current MAX(id) for
// that table at the moment the store is copied. Every foreign key column (and the ids inside products.related_ids and
// the cart JSON of pending payments and reservations) is shifted by the base of the table it points to. The orphan
// check at the end proves each foreign key still resolves inside its own store.
//
// The script refuses to copy a store that already has a tenants row in the pool, so a second run cannot duplicate rows.
// The old bindings may stay commented out in wrangler.jsonc: this script declares them in a temporary config.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wr = join(root, 'tools', 'wr.mjs');
const countsOnly = process.argv.includes('--counts-only');

const sample = JSON.parse(readFileSync(join(root, 'tools', 'sample-tenants.json'), 'utf8'));
const POOL = sample.pool.binding;
const POOL_DB = { binding: POOL, database_name: sample.pool.database, database_id: '00000000-0000-4000-8000-000000000001' };
// The placeholder ids the old per-store bindings had in wrangler.jsonc; the same ids name the same local SQLite files.
const OLD_DB = {
  DB_ALPHA: { database_name: 'tulid-alpha', database_id: '00000000-0000-4000-8000-0000000000a1' },
  DB_BETA: { database_name: 'tulid-beta', database_id: '00000000-0000-4000-8000-0000000000b2' },
  DB_GAMMA: { database_name: 'tulid-gamma', database_id: '00000000-0000-4000-8000-cee4f31fe449' },
};

/**
 * Every tenant table, parents before children.
 *   id       the table has an `id INTEGER PRIMARY KEY AUTOINCREMENT` that must be shifted
 *   fks      column -> table it points to (shifted by that table's base)
 *   defer    self-referencing columns, written NULL first and filled in afterwards
 *   json     column -> kind of JSON whose ids must be shifted
 */
const TABLES = [
  { name: 'products', id: true, json: { related_ids: 'idList:products' } },
  { name: 'categories', id: true, fks: { parent_id: 'categories' }, defer: ['parent_id'] },
  { name: 'product_categories', fks: { product_id: 'products', category_id: 'categories' } },
  { name: 'product_images', id: true, fks: { product_id: 'products' } },
  { name: 'product_variants', id: true, fks: { product_id: 'products', image_id: 'product_images' } },
  { name: 'product_extras', id: true, fks: { product_id: 'products' } },
  { name: 'orders', id: true },
  // order_item_ids BEFORE order_items: a trigger on order_items inserts into it (INSERT OR IGNORE).
  { name: 'order_item_ids' },
  { name: 'order_items', id: true, fks: { order_id: 'orders', product_id: 'products', variant_id: 'product_variants' } },
  { name: 'order_guest_access' },
  { name: 'order_reference_aliases' },
  { name: 'order_notifications', fks: { order_id: 'orders' } },
  { name: 'order_inventory_exceptions', id: true, fks: { order_id: 'orders', product_id: 'products', variant_id: 'product_variants' } },
  { name: 'pending_payments', id: true, json: { items: 'cartItems' } },
  { name: 'checkout_reservations', json: { items: 'cartItems' } },
  { name: 'refunds', id: true, fks: { order_id: 'orders', reverses_refund_id: 'refunds' }, defer: ['reverses_refund_id'] },
  { name: 'refund_sync_events' },
  { name: 'shipping_labels', fks: { order_id: 'orders' } },
  { name: 'shipping_label_attempts', id: true, fks: { order_id: 'orders' } },
  { name: 'media', id: true },
  { name: 'pages', id: true },
  { name: 'page_media', fks: { page_id: 'pages', media_id: 'media' } },
  { name: 'menu_items', id: true, polymorphic: { column: 'target_id', by: 'target_type', to: { page: 'pages', product: 'products', category: 'categories' } } },
  { name: 'settings' },
  { name: 'admin_users', id: true },
  { name: 'auth_tokens' },
  { name: 'admin_audit', id: true, fks: { actor_id: 'admin_users' } },
  { name: 'theme_installs' },
];
const IGNORED_SOURCE_COLUMNS = new Set(['orders.refunded_cents']); // generated column: the pool recomputes it

// ── wrangler (local only) ────────────────────────────────────────────────────────────────────────────────────
const tmp = join(root, '.wrangler', 'tmp');
const configPath = join(tmp, 'migrate-to-pool.wrangler.jsonc');
const configRel = '.wrangler/tmp/migrate-to-pool.wrangler.jsonc';

function writeConfig() {
  mkdirSync(tmp, { recursive: true });
  const dbs = [POOL_DB, ...Object.entries(OLD_DB).map(([binding, d]) => ({ binding, ...d }))];
  writeFileSync(configPath, JSON.stringify({ name: 'migrate-to-pool', compatibility_date: '2026-07-20', d1_databases: dbs }, null, 2));
}

function wrangler(args) {
  const res = spawnSync(process.execPath, [wr, ...args, '-c', configRel, '--persist-to', '.wrangler/state'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 600_000,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) {
    throw new Error(`wrangler ${args.slice(0, 4).join(' ')} failed (exit ${res.status}):\n${(res.stdout ?? '').slice(-1500)}\n${(res.stderr ?? '').slice(-1500)}`);
  }
  return res.stdout ?? '';
}

/** Run SELECT statements (always --local) and return one rows array per statement, in order. */
function query(binding, statements) {
  const out = wrangler(['d1', 'execute', binding, '--local', '--json', '--command', statements.join('; ')]);
  const start = out.search(/^\[/m);
  if (start < 0) throw new Error(`No JSON from wrangler:\n${out.slice(-800)}`);
  let text = out.slice(start);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = JSON.parse(text.slice(0, text.lastIndexOf(']') + 1));
  }
  if (parsed.length !== statements.length) throw new Error(`Expected ${statements.length} result sets from ${binding}, got ${parsed.length}.`);
  return parsed.map((r) => r.results ?? []);
}

/** Run a SQL file against the pool (always --local). */
function execFile(file) {
  wrangler(['d1', 'execute', POOL, '--local', `--file=${file}`]);
}

// ── SQL helpers ──────────────────────────────────────────────────────────────────────────────────────────────
function lit(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`Cannot copy non-finite number ${v}`);
    return String(v);
  }
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'string') return `'${v.replaceAll("'", "''")}'`;
  throw new Error(`Cannot copy a ${typeof v} value (blob columns are not expected in these tables).`);
}
const q = (s) => `'${String(s).replaceAll("'", "''")}'`;

// ── copy ─────────────────────────────────────────────────────────────────────────────────────────────────────
function shiftJson(kind, text, base) {
  if (text === null || text === undefined) return text;
  try {
    const value = JSON.parse(text);
    if (kind === 'idList:products') {
      if (!Array.isArray(value)) return text;
      return JSON.stringify(value.map((n) => (Number.isInteger(n) ? n + (base.products ?? 0) : n)));
    }
    if (kind === 'cartItems') {
      if (!Array.isArray(value)) return text;
      for (const it of value) {
        if (it && Number.isInteger(it.productId)) it.productId += base.products ?? 0;
        if (it && Number.isInteger(it.variantId)) it.variantId += base.product_variants ?? 0;
      }
      return JSON.stringify(value);
    }
  } catch {
    // Not JSON: copy it as it is.
  }
  return text;
}

function buildCopySql(t, rowsByTable, destColumns, base) {
  const lines = [];
  lines.push(
    `INSERT INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at) VALUES (${q(t.slug)}, ${q(t.slug)}, ${q(t.name)}, ${q(t.status)}, ${q(POOL)}, ${q(t.currency)}, ${q(t.themeId)}, ${q(t.canonicalOrigin)}, ${q(t.createdAt)});`,
  );
  t.hostnames.forEach((h, i) => {
    lines.push(`INSERT INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (${q(h)}, ${q(t.slug)}, ${i === 0 ? 1 : 0});`);
  });

  for (const table of TABLES) {
    const rows = rowsByTable[table.name];
    if (rows.length === 0) continue;
    const dest = destColumns[table.name];
    const srcCols = Object.keys(rows[0]);
    const unknown = srcCols.filter((c) => !dest.has(c) && !IGNORED_SOURCE_COLUMNS.has(`${table.name}.${c}`));
    if (unknown.length) throw new Error(`${table.name}: source columns missing from the pool schema: ${unknown.join(', ')}`);
    const cols = srcCols.filter((c) => dest.has(c));
    const deferred = [];

    for (const row of rows) {
      const out = { ...row };
      if (table.id) out.id = row.id + (base[table.name] ?? 0);
      for (const [col, parent] of Object.entries(table.fks ?? {})) {
        if (out[col] === null || out[col] === undefined) continue;
        const shifted = out[col] + (base[parent] ?? 0);
        if (table.defer?.includes(col)) {
          deferred.push(`UPDATE ${table.name} SET ${col} = ${shifted} WHERE tenant_id = ${q(t.slug)} AND id = ${out.id};`);
          out[col] = null;
        } else {
          out[col] = shifted;
        }
      }
      if (table.polymorphic) {
        const { column, by, to } = table.polymorphic;
        const parent = to[row[by]];
        if (parent && row[column] !== null && row[column] !== undefined) out[column] = row[column] + (base[parent] ?? 0);
      }
      for (const [col, kind] of Object.entries(table.json ?? {})) out[col] = shiftJson(kind, out[col], base);
      lines.push(`INSERT INTO ${table.name} (tenant_id, ${cols.join(', ')}) VALUES (${q(t.slug)}, ${cols.map((c) => lit(out[c])).join(', ')});`);
    }
    lines.push(...deferred);
  }
  return lines.join('\n');
}

// ── verify ───────────────────────────────────────────────────────────────────────────────────────────────────
function relations() {
  const rels = [];
  for (const table of TABLES) {
    for (const [col, parent] of Object.entries(table.fks ?? {})) rels.push({ child: table.name, col, parent, where: '' });
    if (table.polymorphic) {
      for (const [type, parent] of Object.entries(table.polymorphic.to)) {
        rels.push({ child: table.name, col: table.polymorphic.column, parent, where: ` AND c.${table.polymorphic.by} = ${q(type)}` });
      }
    }
  }
  return rels;
}

function orphanCheck() {
  const rels = relations();
  const results = query(
    POOL,
    rels.map(
      (r) =>
        `SELECT COUNT(*) AS n FROM ${r.child} c LEFT JOIN ${r.parent} p ON p.id = c.${r.col} AND p.tenant_id = c.tenant_id WHERE c.${r.col} IS NOT NULL${r.where} AND p.id IS NULL`,
    ),
  );
  return rels.map((r, i) => ({ rel: `${r.child}.${r.col} -> ${r.parent}${r.where ? ' (' + r.where.split("'")[1] + ')' : ''}`, orphans: results[i][0]?.n ?? 0 }));
}

// ── main ─────────────────────────────────────────────────────────────────────────────────────────────────────
const tenants = sample.tenants.filter((t) => t.status !== 'suspended');
writeConfig();
let failed = false;
const report = [];
try {
  // The pool must be migrated already.
  const existing = new Set(query(POOL, ['SELECT id FROM tenants'])[0].map((r) => r.id));
  const destColumns = {};
  const info = query(POOL, TABLES.map((t) => `PRAGMA table_info(${t.name})`));
  TABLES.forEach((t, i) => (destColumns[t.name] = new Set(info[i].map((c) => c.name))));

  for (const t of tenants) {
    const names = TABLES.map((x) => x.name);
    if (!countsOnly) {
      if (existing.has(t.slug)) {
        console.log(`${t.slug}: already in ${POOL}, not copied again.`);
      } else {
        const sourceResults = query(t.dbBinding, names.map((n) => `SELECT * FROM ${n}${TABLES.find((x) => x.name === n).id ? ' ORDER BY id' : ''}`));
        const rowsByTable = Object.fromEntries(names.map((n, i) => [n, sourceResults[i]]));
        const idTables = TABLES.filter((x) => x.id).map((x) => x.name);
        const maxima = query(POOL, idTables.map((n) => `SELECT COALESCE(MAX(id), 0) AS m FROM ${n}`));
        const base = Object.fromEntries(idTables.map((n, i) => [n, maxima[i][0].m]));
        const file = join(tmp, `migrate-${t.slug}.sql`);
        writeFileSync(file, buildCopySql(t, rowsByTable, destColumns, base));
        try {
          execFile(file);
        } finally {
          rmSync(file, { force: true });
        }
        console.log(`${t.slug}: copied from ${t.dbBinding} into ${POOL}.`);
      }
    }

    const source = query(t.dbBinding, names.map((n) => `SELECT COUNT(*) AS n FROM ${n}`));
    const dest = query(POOL, names.map((n) => `SELECT COUNT(*) AS n FROM ${n} WHERE tenant_id = ${q(t.slug)}`));
    names.forEach((n, i) => report.push({ tenant: t.slug, table: n, source: source[i][0].n, pool: dest[i][0].n }));
  }

  const w = Math.max(...report.map((r) => r.table.length));
  console.log(`\n${'tenant'.padEnd(7)} ${'table'.padEnd(w)} ${'source'.padStart(7)} ${'pool'.padStart(7)}  match`);
  for (const r of report) {
    const ok = r.source === r.pool;
    if (!ok) failed = true;
    console.log(`${r.tenant.padEnd(7)} ${r.table.padEnd(w)} ${String(r.source).padStart(7)} ${String(r.pool).padStart(7)}  ${ok ? 'yes' : 'NO'}`);
  }
  for (const t of tenants) {
    const mine = report.filter((r) => r.tenant === t.slug);
    console.log(`${t.slug}: ${mine.reduce((a, r) => a + r.source, 0)} source rows, ${mine.reduce((a, r) => a + r.pool, 0)} pool rows`);
  }

  const orphans = orphanCheck();
  const bad = orphans.filter((o) => o.orphans > 0);
  console.log(`\nforeign keys checked: ${orphans.length}, with orphans: ${bad.length}`);
  for (const o of bad) console.log(`  ORPHANS ${o.orphans}  ${o.rel}`);
  if (bad.length) failed = true;
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  failed = true;
} finally {
  rmSync(configPath, { force: true });
}
console.log(failed ? '\nRESULT: MISMATCH, see above.' : '\nRESULT: row counts match for every table and store; no orphaned foreign keys.');
process.exit(failed ? 1 : 0);

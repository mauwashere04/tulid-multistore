// Printed once when `astro dev` is listening. Reads the local D1 file only (never a remote database)
// and lists the URLs a developer can open. An empty or missing database prints a seed hint.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ENTRY = 'http://localhost:8787';
const PLATFORM = 'http://platform.localhost:8787';

const EMPTY_HINT = [
  'No stores in the local database.',
  'Run npm run e2e:setup, or reset and seed with node tools/reset-local-db.mjs (npm run db:migrate, then npm run db:seed).',
].join('\n');

/**
 * @param {{ slug: string, name: string, hostnames: string[] }[]} stores
 * @param {{ missing?: boolean }} [opts]
 */
export function formatDevBanner(stores, opts = {}) {
  const lines = [
    'Storepier local dev',
    `  open           ${ENTRY}/`,
    `  operator       ${ENTRY}/op`,
    `                 ${PLATFORM}/op`,
    `  admin          ${ENTRY}/app`,
    `                 ${PLATFORM}/app`,
    `  sign-in links  ${ENTRY}/api/dev-links`,
    `                 ${PLATFORM}/api/dev-links`,
  ];
  if (opts.missing || stores.length === 0) {
    lines.push('', EMPTY_HINT);
    return lines.join('\n');
  }
  lines.push('', 'Stores');
  for (const store of stores) {
    lines.push(`  ${store.slug} — ${store.name}`);
    for (const host of store.hostnames) {
      lines.push(`    storefront  http://${host}:8787/`);
      lines.push(`    admin       http://${host}:8787/app`);
    }
    lines.push(`    storefront  ${PLATFORM}/s/${store.slug}`);
    lines.push(`    admin       ${PLATFORM}/app`);
  }
  return lines.join('\n');
}

function d1Files(root) {
  const dir = join(root, '.wrangler', 'state', 'v3', 'd1', 'miniflare-D1DatabaseObject');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite')
    .map((name) => join(dir, name));
}

/** Active stores in the local pooled database. `missing` is true when there is no local file or it cannot be read. */
export function readLocalStores(root) {
  const files = d1Files(root);
  if (files.length === 0) return { missing: true, stores: [] };
  for (const file of files) {
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'tenants'").get();
      if (!table) continue;
      const rows = db
        .prepare(
          `SELECT COALESCE(t.slug, t.id) AS slug, t.name AS name, h.hostname AS hostname
             FROM tenants t
             LEFT JOIN tenant_hostnames h ON h.tenant_id = t.id
            WHERE t.status = 'active'
            ORDER BY slug, h.is_primary DESC, h.hostname`,
        )
        .all();
      const bySlug = new Map();
      for (const row of rows) {
        let store = bySlug.get(row.slug);
        if (!store) {
          store = { slug: row.slug, name: row.name, hostnames: [] };
          bySlug.set(row.slug, store);
        }
        if (row.hostname && !store.hostnames.includes(row.hostname)) store.hostnames.push(row.hostname);
      }
      return { missing: false, stores: [...bySlug.values()] };
    } catch {
      continue;
    } finally {
      try {
        db?.close();
      } catch {
        // The file was not opened.
      }
    }
  }
  return { missing: true, stores: [] };
}

export function printDevBanner(root) {
  let banner;
  try {
    const { missing, stores } = readLocalStores(root);
    banner = formatDevBanner(stores, { missing: missing || stores.length === 0 });
  } catch {
    banner = formatDevBanner([], { missing: true });
  }
  console.log(`\n${banner}\n`);
}

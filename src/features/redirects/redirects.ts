import type { TenantDb } from '../tenant/tenantDb.ts';
import { slugify } from '../products/slug.ts';

/**
 * Old addresses that keep working after a store moves here (Round G4). A storefront request that would be a 404 is
 * answered with a 301: first from the store's own `redirects` table (filled by the operator in /op/tools), then from the
 * built-in Shopify path rules below. The middleware only asks on a 404, so a normal page costs no query.
 *
 * Every statement names its store with `:tenant`, so one store's redirects never apply to another.
 */

export interface RedirectRow {
  /** Normalized old path (normalizeFromPath). */
  from: string;
  /** A root-relative path or an https URL. */
  to: string;
}

export interface RedirectLineError {
  /** 1-based line in the pasted text. */
  line: number;
  message: string;
}

export const MAX_REDIRECTS = 500;
const MAX_BOUND_PARAMS = 90; // headroom under D1's hard limit of 100
/** Two values per row, plus one for :tenant. */
const ROWS_PER_INSERT = Math.floor((MAX_BOUND_PARAMS - 1) / 2);

export const FROM_ERROR = 'From must be a path starting with /.';
export const TO_ERROR = 'To must be a path or an https URL.';
export const DUPLICATE_ERROR = 'Duplicate from path.';
export const SELF_ERROR = 'Redirect points to itself.';
export const TOO_MANY_ERROR = `Too many redirects (max ${MAX_REDIRECTS}).`;
export const loopError = (otherLine: number) => `Redirect loop with line ${otherLine}.`;

/** The lookup form of a path: no query or fragment, lowercase, one trailing slash dropped ('/' stays '/'). */
export function normalizeFromPath(path: string): string | null {
  const bare = path.replace(/[?#].*$/s, '');
  if (!bare.startsWith('/') || bare.startsWith('//')) return null;
  const lower = bare.toLowerCase();
  return lower.length > 1 && lower.endsWith('/') ? lower.slice(0, -1) : lower;
}

/**
 * Where a Shopify storefront path lives on this platform, or null. Product and category slugs came from slugify(handle);
 * blog slugs are the Shopify handle exactly. A path that is already a valid address here is never redirected.
 */
export function shopifyRedirectFor(path: string): string | null {
  const normalized = normalizeFromPath(path);
  if (!normalized) return null;
  const parts = normalized.slice(1).split('/');
  if (parts.some((p) => p === '')) return null;
  const target = shopifyTarget(parts);
  return target && target !== normalized ? target : null;
}

function shopifyTarget(parts: string[]): string | null {
  const [first, a, b, c] = parts;
  switch (first) {
    case 'collections':
      if (parts.length === 2) return a === 'all' ? '/products' : `/categories/${slugify(a)}`;
      if (parts.length === 4 && b === 'products') return `/products/${slugify(c)}`;
      return null;
    case 'products':
    case 'pages':
      return parts.length === 2 && slugify(a) !== a ? `/${first}/${slugify(a)}` : null;
    case 'blogs':
      if (parts.length === 2) return '/blog';
      if (parts.length === 4 && b === 'tagged') return '/blog';
      if (parts.length === 3) return `/blog/${b}`;
      return null;
    default:
      return null;
  }
}

function validTo(to: string): boolean {
  return (to.startsWith('/') && !to.startsWith('//')) || /^https:\/\/[^\s/?#]+/.test(to);
}

/**
 * The operator's pasted list: one "from,to" per line (a comma or whitespace between them). Blank lines and lines
 * starting with # are skipped. Rows come back only for lines without an error; the caller refuses to save on any error.
 */
export function parseRedirectLines(text: string): { rows: RedirectRow[]; errors: RedirectLineError[] } {
  const rows: Array<RedirectRow & { line: number }> = [];
  const errors: RedirectLineError[] = [];
  const seen = new Set<string>();
  let entries = 0;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = i + 1;
    const trimmed = lines[i].trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    entries += 1;
    if (entries > MAX_REDIRECTS) {
      errors.push({ line, message: TOO_MANY_ERROR });
      break;
    }
    const parts = trimmed.split(/\s*,\s*|\s+/);
    const from = normalizeFromPath(parts[0]);
    const to = parts[1] ?? '';
    if (!from) errors.push({ line, message: FROM_ERROR });
    else if (parts.length !== 2 || !validTo(to)) errors.push({ line, message: TO_ERROR });
    else if (seen.has(from)) errors.push({ line, message: DUPLICATE_ERROR });
    else if (normalizeFromPath(to) === from) errors.push({ line, message: SELF_ERROR });
    else {
      seen.add(from);
      rows.push({ from, to, line });
    }
  }
  // A to-path that is another row's from-path pointing straight back would bounce a visitor forever.
  const byFrom = new Map(rows.map((r) => [r.from, r]));
  for (const row of rows) {
    const toPath = row.to.startsWith('/') ? normalizeFromPath(row.to) : null;
    const other = toPath ? byFrom.get(toPath) : undefined;
    if (other && normalizeFromPath(other.to) === row.from) errors.push({ line: row.line, message: loopError(other.line) });
  }
  errors.sort((x, y) => x.line - y.line);
  return { rows: rows.map(({ from, to }) => ({ from, to })), errors };
}

/** Replace this store's whole list in one batch: a failure leaves the old list in place. */
export async function replaceRedirects(db: TenantDb, rows: RedirectRow[]): Promise<void> {
  const inserts = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
    const chunk = rows.slice(i, i + ROWS_PER_INSERT);
    const values = chunk.map(() => '(?, ?)').join(', ');
    inserts.push(
      db
        .prepare(
          `INSERT INTO redirects (tenant_id, from_path, to_path)
           SELECT :tenant, column1, column2 FROM (VALUES ${values})`,
        )
        .bind(...chunk.flatMap((r) => [r.from, r.to])),
    );
  }
  await db.batch([db.prepare('DELETE FROM redirects WHERE tenant_id = :tenant').bind(), ...inserts]);
}

export async function countRedirects(db: TenantDb): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM redirects WHERE tenant_id = :tenant').bind().first<{ n: number }>();
  return row?.n ?? 0;
}

/** Where an old path should go: the store's own row first, then the Shopify rules, else null. One query. */
export async function redirectFor(db: TenantDb, rawPath: string): Promise<string | null> {
  const from = normalizeFromPath(rawPath);
  if (!from) return null;
  const row = await db
    .prepare('SELECT to_path FROM redirects WHERE tenant_id = :tenant AND from_path = ?')
    .bind(from)
    .first<{ to_path: string }>();
  return row?.to_path ?? shopifyRedirectFor(from);
}

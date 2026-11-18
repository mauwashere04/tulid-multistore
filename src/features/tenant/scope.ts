import { FTS_TABLES, PLATFORM_TABLES, TENANT_TABLES } from './tables.ts';

/**
 * Tenant scoping for raw SQL. Pure (no Workers imports) so the isolation test can load it under Node.
 *
 * Convention: a query written for tenantDb() names its tenant with the token `:tenant`, and every tenant table it
 * touches must be filtered or written with it:
 *
 *   SELECT * FROM orders WHERE tenant_id = :tenant AND email = ?1
 *   SELECT o.id FROM orders o JOIN order_items i ON i.order_id = o.id AND i.tenant_id = :tenant
 *     WHERE o.tenant_id = :tenant
 *   INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, ?1, ?2) ON CONFLICT(tenant_id, key) DO UPDATE ...
 *
 * scopeSql() refuses a statement that does not follow it and otherwise swaps `:tenant` for the tenant's id as a quoted
 * literal. The id is validated against a strict pattern first, so it cannot carry a quote. Values from users never
 * reach the SQL text; they are bound as parameters (?, ?1) as before.
 *
 * What this is NOT: a SQL parser. It proves each tenant table reference has a `tenant_id = :tenant` predicate (or, for
 * an INSERT, a tenant_id column) somewhere in the statement. It cannot prove the predicate is ANDed rather than ORed.
 * Keep scope predicates as plain AND conditions; the cross-tenant check in isolation.test.ts covers the helpers.
 */
export const TENANT_TOKEN = ':tenant';

export class TenantScopeError extends Error {
  sql: string;
  constructor(message: string, sql: string) {
    super(`${message}\n  SQL: ${sql.replace(/\s+/g, ' ').trim().slice(0, 240)}`);
    this.name = 'TenantScopeError';
    this.sql = sql;
  }
}

const TENANT_ID = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** A tenant id is a lowercase slug. Anything else is refused before it can reach SQL text. */
export function assertTenantId(id: unknown): string {
  if (typeof id !== 'string' || !TENANT_ID.test(id)) {
    throw new Error(`Invalid tenant id ${JSON.stringify(id)}: lowercase letters, digits and dashes only.`);
  }
  return id;
}

/**
 * Blank out comments and quoted strings (same length, so offsets still line up) and refuse quoted identifiers, which
 * would hide a table name from the checks below.
 */
export function maskSql(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      let j = i;
      while (j < sql.length && sql[j] !== '\n') j++;
      out += ' '.repeat(j - i);
      i = j;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      const j = end === -1 ? sql.length : end + 2;
      out += ' '.repeat(j - i);
      i = j;
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      const end = Math.min(j + 1, sql.length);
      out += "'" + ' '.repeat(Math.max(0, end - i - 2)) + (end - i >= 2 ? "'" : '');
      i = end;
      continue;
    }
    if (c === '"' || c === '`' || c === '[') {
      throw new TenantScopeError('Quoted identifiers are not allowed in tenant queries.', sql);
    }
    out += c;
    i++;
  }
  return out;
}

// Words that can follow a table name without being its alias.
const NOT_ALIAS = new Set([
  'where', 'on', 'set', 'join', 'left', 'right', 'inner', 'outer', 'cross', 'natural', 'full', 'order', 'group',
  'having', 'limit', 'offset', 'union', 'intersect', 'except', 'using', 'values', 'returning', 'select', 'window',
  'indexed', 'not', 'default', 'and', 'or', 'when', 'then', 'else', 'end', 'from', 'as', 'do', 'in', 'is', 'like',
]);

const NOT_ALIAS_SRC = [...NOT_ALIAS].join('|');
// An optional alias after a table name. The lookahead keeps a keyword (join, where, ...) out of the match, so the
// scan for the NEXT table reference still sees it.
const ALIAS_SRC = `(?:\\s+(?:as\\s+)?(?!(?:${NOT_ALIAS_SRC})\\b)([a-z_][a-z0-9_]*)\\b)?`;
const READ_REF = new RegExp(
  `\\b(from|join|update)\\s+(?:or\\s+(?:abort|fail|ignore|replace|rollback)\\s+)?([a-z_][a-z0-9_]*)\\b(\\s*\\.)?(\\s*\\()?${ALIAS_SRC}`,
  'g',
);
const COMMA_JOIN = new RegExp(`\\b(?:from|join)\\s+[a-z_][a-z0-9_]*\\b${ALIAS_SRC}\\s*,`);

interface Ref {
  table: string;
  qualifier: string;
}

/**
 * Check a statement for platformDb(): it may touch the registry tables and nothing else, so platform code cannot
 * reach a store's rows by accident. Tenant data from platform code goes through tenantDb(thatTenant).
 */
export function assertPlatformSql(sql: string): string {
  const body = maskSql(sql).toLowerCase().replace(/[\s;]+$/, '');
  if (body.includes(';')) throw new TenantScopeError('One statement per prepare().', sql);
  if (!/^\s*(with|select|insert|update|delete|replace)\b/.test(body)) {
    throw new TenantScopeError('Only SELECT, INSERT, UPDATE, DELETE and WITH statements may run through platformDb().', sql);
  }
  const ctes = cteNames(body);
  let touched = 0;
  const names: Array<[string, boolean]> = [];
  for (const m of body.matchAll(READ_REF)) {
    if (m[1] === 'update' && /\bdo\s+$/.test(body.slice(0, m.index ?? 0))) continue;
    names.push([m[2], !!m[4]]);
  }
  for (const m of body.matchAll(/\binto\s+([a-z_][a-z0-9_]*)\b/g)) names.push([m[1], false]);
  for (const [name, isFunction] of names) {
    if (PLATFORM_TABLES.has(name)) touched++;
    else if (ctes.has(name) || isFunction) continue;
    else if (TENANT_TABLES.has(name) || FTS_TABLES.has(name)) {
      throw new TenantScopeError(`"${name}" is a tenant table. Use tenantDb(tenant).`, sql);
    } else throw new TenantScopeError(`Unknown table "${name}".`, sql);
  }
  if (touched === 0) throw new TenantScopeError('No registry table in this statement.', sql);
  return sql;
}

/** Names defined by a leading WITH clause, which are legitimate FROM targets that are not tables. */
function cteNames(l: string): Set<string> {
  const names = new Set<string>();
  const m = /^\s*with\s+(?:recursive\s+)?/.exec(l);
  if (!m) return names;
  let i = m[0].length;
  for (;;) {
    const head = /^\s*([a-z_][a-z0-9_]*)\s*(?:\([^)]*\))?\s*as\s*(?:not\s+materialized\s*|materialized\s*)?\(/.exec(l.slice(i));
    if (!head) break;
    names.add(head[1]);
    i += head[0].length;
    let depth = 1;
    while (i < l.length && depth > 0) {
      if (l[i] === '(') depth++;
      else if (l[i] === ')') depth--;
      i++;
    }
    const comma = /^\s*,/.exec(l.slice(i));
    if (!comma) break;
    i += comma[0].length;
  }
  return names;
}

/**
 * Check a statement against the scoping convention and return it with `:tenant` replaced by the tenant's id.
 * Throws TenantScopeError for anything unscoped, unknown, or outside the tenant tables.
 */
export function scopeSql(sql: string, tenantId: string): string {
  const id = assertTenantId(tenantId);
  const masked = maskSql(sql);
  const l = masked.toLowerCase();

  const body = l.replace(/[\s;]+$/, '');
  if (body.includes(';')) throw new TenantScopeError('One statement per prepare().', sql);
  if (!/^\s*(with|select|insert|update|delete|replace)\b/.test(body)) {
    throw new TenantScopeError('Only SELECT, INSERT, UPDATE, DELETE and WITH statements may run through tenantDb().', sql);
  }

  if (COMMA_JOIN.test(body)) {
    throw new TenantScopeError('Comma joins are not allowed; use JOIN ... ON so every table can be scoped.', sql);
  }

  // A SET list must never assign tenant_id: `SET tenant_id = :tenant` would read as a scope predicate and move rows.
  for (const m of body.matchAll(/\bset\b([^]*?)(?=\bwhere\b|\breturning\b|$)/g)) {
    if (/(^|[\s,])tenant_id\s*=/.test(m[1])) throw new TenantScopeError('tenant_id cannot be assigned.', sql);
  }

  const ctes = cteNames(body);
  const reads: Ref[] = [];
  const ftsTables: string[] = [];

  // FROM / JOIN / UPDATE targets.
  for (const m of body.matchAll(READ_REF)) {
    const [, keyword, name, dot, paren, aliasWord] = m;
    if (keyword === 'update' && /\bdo\s+$/.test(body.slice(0, m.index ?? 0))) continue; // ON CONFLICT DO UPDATE SET
    if (dot) throw new TenantScopeError(`Schema-qualified table "${name}." is not allowed.`, sql);
    if (TENANT_TABLES.has(name)) {
      reads.push({ table: name, qualifier: aliasWord ?? name });
    } else if (FTS_TABLES.has(name)) {
      ftsTables.push(name);
    } else if (PLATFORM_TABLES.has(name)) {
      throw new TenantScopeError(`"${name}" is a platform table. Use platformDb().`, sql);
    } else if (ctes.has(name) || paren) {
      // A WITH name or a table-valued function (json_each, ...): nothing to scope.
    } else {
      throw new TenantScopeError(`Unknown table "${name}".`, sql);
    }
  }

  // INSERT / REPLACE targets need a column list that starts the tenant's id.
  const inserts: string[] = [];
  const insertRef = /\binto\s+([a-z_][a-z0-9_]*)\b(\s*\.)?\s*(\(([^)]*)\))?/g;
  for (const m of body.matchAll(insertRef)) {
    const [, name, dot, , cols] = m;
    if (dot) throw new TenantScopeError(`Schema-qualified table "${name}." is not allowed.`, sql);
    if (PLATFORM_TABLES.has(name)) throw new TenantScopeError(`"${name}" is a platform table. Use platformDb().`, sql);
    if (!TENANT_TABLES.has(name)) throw new TenantScopeError(`Unknown table "${name}".`, sql);
    const columns = (cols ?? '').split(',').map((c) => c.trim());
    if (!cols || !columns.includes('tenant_id')) {
      throw new TenantScopeError(`INSERT INTO ${name} needs an explicit column list that includes tenant_id.`, sql);
    }
    inserts.push(name);
  }

  if (reads.length === 0 && inserts.length === 0) {
    throw new TenantScopeError('No tenant table in this statement. A query run through tenantDb() must read or write one.', sql);
  }

  for (const fts of ftsTables) {
    const mirrors = FTS_TABLES.get(fts)!;
    if (!reads.some((r) => r.table === mirrors)) {
      throw new TenantScopeError(`${fts} holds every tenant's text; join ${mirrors} and scope it by tenant_id.`, sql);
    }
  }

  // Scope predicates: [qualifier.]tenant_id = :tenant (either order).
  const qualified = new Map<string, number>();
  let unqualified = 0;
  let predicates = 0;
  const forward = /(?:\b([a-z_][a-z0-9_]*)\s*\.\s*)?\btenant_id\s*=\s*:tenant\b/g;
  const reverse = /:tenant\b\s*=\s*(?:\b([a-z_][a-z0-9_]*)\s*\.\s*)?\btenant_id\b/g;
  for (const re of [forward, reverse]) {
    for (const m of body.matchAll(re)) {
      predicates++;
      if (m[1]) qualified.set(m[1], (qualified.get(m[1]) ?? 0) + 1);
      else unqualified++;
    }
  }

  // Every read reference needs its own predicate: a qualified one for its alias or table name, else an unqualified one.
  const need = new Map<string, number>();
  for (const r of reads) need.set(r.qualifier, (need.get(r.qualifier) ?? 0) + 1);
  let uncovered = 0;
  for (const [q, n] of need) uncovered += Math.max(0, n - (qualified.get(q) ?? 0));
  if (unqualified < uncovered) {
    const missing = [...need.keys()].join(', ');
    throw new TenantScopeError(`Unscoped query: every tenant table needs "tenant_id = :tenant" (${missing}).`, sql);
  }

  // Every INSERT needs the tenant id among its values: a :tenant that is not a predicate.
  const occurrences = [...body.matchAll(/:tenant\b/g)].length;
  if (occurrences - predicates < inserts.length) {
    throw new TenantScopeError('INSERT must supply :tenant as the tenant_id value.', sql);
  }

  // A conflict target must be able to tell tenants apart.
  for (const m of body.matchAll(/\bon\s+conflict\s*\(\s*([a-z_][a-z0-9_]*)/g)) {
    if (m[1] !== 'tenant_id') throw new TenantScopeError('ON CONFLICT target must start with tenant_id.', sql);
  }

  // Swap the token for the literal. `masked` has the same length as `sql`, so offsets match.
  let out = '';
  let last = 0;
  for (const m of masked.matchAll(/:tenant\b/g)) {
    const at = m.index ?? 0;
    out += sql.slice(last, at) + `'${id}'`;
    last = at + m[0].length;
  }
  return out + sql.slice(last);
}

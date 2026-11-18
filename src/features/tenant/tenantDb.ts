import type { D1Database, D1PreparedStatement, D1Result } from '@cloudflare/workers-types';
import { assertPlatformSql, assertTenantId, scopeSql, TenantScopeError } from './scope.ts';
import { TENANT_TABLES } from './tables.ts';

/**
 * The two database handles application code is allowed to hold. Pure (takes the D1 binding as an argument), so the
 * isolation test can build them over a local D1. The Worker builds them in context.ts.
 *
 * TenantDb: every statement is checked by scopeSql() before it reaches D1, and the helpers below (select, insert,
 * update, remove) add `tenant_id` themselves. There is no exec(), dump() or unscoped prepare().
 * PlatformDb: the tenant registry (tenants, tenant_hostnames) and nothing else.
 *
 * Statements keep their D1 type, so existing `db.prepare(sql).bind(...).first()` code and `db.batch([...])` work
 * unchanged once the SQL names its tenant with `:tenant`.
 */
export type Value = string | number | null;
export type Where = Record<string, Value | readonly Value[]>;

const IDENT = /^[a-z_][a-z0-9_]*$/;
const ORDER_BY = /^[a-z_][a-z0-9_]*(?:\s+(?:asc|desc))?(?:\s*,\s*[a-z_][a-z0-9_]*(?:\s+(?:asc|desc))?)*$/i;
const MAX_IN = 100;

function column(name: string): string {
  if (!IDENT.test(name)) throw new Error(`Invalid column name ${JSON.stringify(name)}.`);
  if (name === 'tenant_id') throw new Error('tenant_id is set by tenantDb, never by the caller.');
  return name;
}

function table(name: string): string {
  if (!TENANT_TABLES.has(name)) throw new Error(`"${name}" is not a tenant table.`);
  return name;
}

/** `col = ?`, `col IS NULL` or `col IN (?, ?)` joined with AND. Values are bound, never interpolated. */
function conditions(where: Where | undefined, params: Value[]): string[] {
  const out: string[] = [];
  for (const [name, value] of Object.entries(where ?? {})) {
    const c = column(name);
    if (Array.isArray(value)) {
      if (value.length === 0) {
        out.push('0 = 1');
      } else if (value.length > MAX_IN) {
        throw new Error(`IN list for ${c} has ${value.length} values; the limit is ${MAX_IN}.`);
      } else {
        out.push(`${c} IN (${value.map(() => '?').join(', ')})`);
        params.push(...(value as readonly Value[]));
      }
    } else if (value === null) {
      out.push(`${c} IS NULL`);
    } else {
      out.push(`${c} = ?`);
      params.push(value as Value);
    }
  }
  return out;
}

export interface SelectOptions {
  columns?: readonly string[];
  where?: Where;
  /** `col`, `col DESC`, or a comma list of those. */
  orderBy?: string;
  limit?: number;
  offset?: number;
}

export class TenantDb {
  readonly tenantId: string;
  private readonly d1: D1Database;

  constructor(d1: D1Database, tenantId: string) {
    this.d1 = d1;
    this.tenantId = assertTenantId(tenantId);
  }

  /** Prepare a statement written with `:tenant`. Throws TenantScopeError when it is not scoped. */
  prepare(sql: string): D1PreparedStatement {
    return this.d1.prepare(scopeSql(sql, this.tenantId));
  }

  /** Run statements that came from prepare() on this handle (or another tenantDb/platformDb) in one D1 batch. */
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    return this.d1.batch<T>(statements);
  }

  /** SELECT rows of this tenant. */
  async select<T = Record<string, unknown>>(tableName: string, options: SelectOptions = {}): Promise<T[]> {
    const params: Value[] = [];
    const cols = options.columns?.length ? options.columns.map((c) => column(c)).join(', ') : '*';
    const where = ['tenant_id = :tenant', ...conditions(options.where, params)].join(' AND ');
    let sql = `SELECT ${cols} FROM ${table(tableName)} WHERE ${where}`;
    if (options.orderBy !== undefined) {
      if (!ORDER_BY.test(options.orderBy)) throw new Error(`Invalid orderBy ${JSON.stringify(options.orderBy)}.`);
      sql += ` ORDER BY ${options.orderBy}`;
    }
    if (options.limit !== undefined) {
      sql += ` LIMIT ${Math.max(0, Math.floor(options.limit))}`;
      if (options.offset !== undefined) sql += ` OFFSET ${Math.max(0, Math.floor(options.offset))}`;
    }
    const { results } = await this.prepare(sql)
      .bind(...params)
      .all<T>();
    return results ?? [];
  }

  /** The first matching row of this tenant, or null. */
  async selectOne<T = Record<string, unknown>>(tableName: string, options: SelectOptions = {}): Promise<T | null> {
    return (await this.select<T>(tableName, { ...options, limit: 1 }))[0] ?? null;
  }

  /** INSERT one row for this tenant. `row` must not contain tenant_id. */
  insert(tableName: string, row: Record<string, Value>): Promise<D1Result> {
    const names = Object.keys(row).map((c) => column(c));
    if (names.length === 0) throw new Error('insert() needs at least one column.');
    const sql = `INSERT INTO ${table(tableName)} (tenant_id, ${names.join(', ')}) VALUES (:tenant, ${names.map(() => '?').join(', ')})`;
    return this.prepare(sql)
      .bind(...names.map((n) => row[n]))
      .run();
  }

  /** UPDATE rows of this tenant. `where` is required, so a forgotten filter cannot rewrite a whole table. */
  update(tableName: string, set: Record<string, Value>, where: Where): Promise<D1Result> {
    const names = Object.keys(set).map((c) => column(c));
    if (names.length === 0) throw new Error('update() needs at least one column.');
    const params: Value[] = names.map((n) => set[n]);
    const conds = conditions(where, params);
    if (conds.length === 0) throw new Error('update() needs a where condition.');
    const sql = `UPDATE ${table(tableName)} SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE tenant_id = :tenant AND ${conds.join(' AND ')}`;
    return this.prepare(sql)
      .bind(...params)
      .run();
  }

  /** DELETE rows of this tenant. `where` is required. (Named remove because delete is a reserved word.) */
  remove(tableName: string, where: Where): Promise<D1Result> {
    const params: Value[] = [];
    const conds = conditions(where, params);
    if (conds.length === 0) throw new Error('remove() needs a where condition.');
    const sql = `DELETE FROM ${table(tableName)} WHERE tenant_id = :tenant AND ${conds.join(' AND ')}`;
    return this.prepare(sql)
      .bind(...params)
      .run();
  }
}

/** The tenant registry. Platform code only: it has no tenant scope and reaches no tenant table. */
export class PlatformDb {
  private readonly d1: D1Database;

  constructor(d1: D1Database) {
    this.d1 = d1;
  }

  prepare(sql: string): D1PreparedStatement {
    return this.d1.prepare(assertPlatformSql(sql));
  }

  /** One D1 batch. Provisioning mixes registry statements with a new tenant's own (tenantDb(...).prepare). */
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    return this.d1.batch<T>(statements);
  }
}

export { TenantScopeError };

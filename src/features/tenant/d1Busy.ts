import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';

/**
 * Local D1 is one SQLite file shared by every store. Parallel e2e workers write it at the same time and SQLite
 * answers SQLITE_BUSY, which the page turns into a 500. A busy write did not commit, so retrying it is safe.
 * Remote D1 does not return this error. The attempts are bounded.
 */
const BUSY = /SQLITE_BUSY|database is locked/i;
const ATTEMPTS = 6;

const rawStatement = new WeakMap<object, D1PreparedStatement>();

function busy(err: unknown): boolean {
  return BUSY.test(err instanceof Error ? err.message : String(err));
}

async function retry<T>(run: () => Promise<T>): Promise<T> {
  let wait = 30;
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (attempt >= ATTEMPTS - 1 || !busy(err)) throw err;
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait *= 2;
    }
  }
}

function wrapStatement(stmt: D1PreparedStatement): D1PreparedStatement {
  const proxy = new Proxy(stmt, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (prop === 'bind') {
        return (...args: unknown[]) => {
          const bound = (value as (...a: unknown[]) => D1PreparedStatement).apply(target, args);
          return wrapStatement(bound);
        };
      }
      if (prop === 'run' || prop === 'all' || prop === 'raw' || prop === 'first') {
        return (...args: unknown[]) => retry(() => (value as (...a: unknown[]) => Promise<unknown>).apply(target, args));
      }
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  rawStatement.set(proxy, stmt);
  return proxy;
}

/** Wrap a D1 binding so a transient lock is retried. Statements stay the objects D1's batch expects. */
export function withBusyRetry(db: D1Database): D1Database {
  return new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop === 'prepare') {
        return (sql: string) => wrapStatement(value.call(target, sql));
      }
      if (prop === 'batch' || prop === 'exec') {
        return (...args: unknown[]) => {
          if (prop === 'batch' && Array.isArray(args[0])) {
            args[0] = args[0].map((stmt) => (stmt && typeof stmt === 'object' ? rawStatement.get(stmt) ?? stmt : stmt));
          }
          return retry(() => value.apply(target, args));
        };
      }
      return value.bind(target);
    },
  });
}

import type { D1Database } from '@cloudflare/workers-types';

/**
 * Wraps a real D1 so every prepare() adds 1 to a counter; everything else passes through. A TenantDb built on it
 * therefore counts each statement once, including each statement inside a batch.
 */
export function countingD1(d1: D1Database): { d1: D1Database; queries: () => number; reset: () => void } {
  let queries = 0;
  const counted = new Proxy(d1, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql: string) => {
          queries += 1;
          return target.prepare(sql);
        };
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return {
    d1: counted,
    queries: () => queries,
    reset: () => {
      queries = 0;
    },
  };
}

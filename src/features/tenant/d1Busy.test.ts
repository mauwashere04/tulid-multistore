import { describe, expect, it } from 'vitest';
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { withBusyRetry } from './d1Busy';

function locked(times: number) {
  let runs = 0;
  const stmt = {
    bind() {
      return stmt;
    },
    async run() {
      runs += 1;
      if (runs <= times) throw new Error('D1_ERROR: database is locked: SQLITE_BUSY');
      return { success: true, runs };
    },
  };
  return { stmt, runs: () => runs };
}

describe('local D1 busy retry', () => {
  it('retries a locked write and then returns the result', async () => {
    const gate = locked(2);
    const db = withBusyRetry({ prepare: () => gate.stmt } as unknown as D1Database);
    const result = await db.prepare('INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, ?, ?)').bind('a', 'b').run();
    expect(result.success).toBe(true);
    expect(gate.runs()).toBe(3);
  });

  it('does not retry an error that is not a lock', async () => {
    let runs = 0;
    const stmt = {
      bind() {
        return stmt;
      },
      async run() {
        runs += 1;
        throw new Error('no such table: settings');
      },
    };
    const db = withBusyRetry({ prepare: () => stmt } as unknown as D1Database);
    await expect(db.prepare('INSERT INTO settings VALUES (1)').run()).rejects.toThrow(/no such table/);
    expect(runs).toBe(1);
  });

  it('passes the underlying statement to batch, not the wrapper', async () => {
    const seen: unknown[] = [];
    const stmt = { bind: () => stmt } as unknown as D1PreparedStatement;
    const db = withBusyRetry({
      prepare: () => stmt,
      batch: async (statements: unknown[]) => {
        seen.push(...statements);
        return [];
      },
    } as unknown as D1Database);
    await db.batch([db.prepare('SELECT 1')]);
    expect(seen).toEqual([stmt]);
  });
});

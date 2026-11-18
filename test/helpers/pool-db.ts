import { readdirSync, readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import type { D1Database } from '@cloudflare/workers-types';

/**
 * A real local D1 with the real pooled migrations (migrations-pool/) applied, for tests that need the registry or a
 * tenant table. Same approach as src/features/tenant/isolation.test.ts. Call dispose() in afterAll.
 */
const MIGRATIONS = new URL('../../migrations-pool/', import.meta.url);

/** A migration file as single statements: a trigger runs to its `END;` line, anything else to the next `;` at line end. */
function statements(sql: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  let inTrigger = false;
  for (const line of sql.split(/\r?\n/)) {
    if (current.length === 0 && (line.trim() === '' || line.trim().startsWith('--'))) continue;
    if (current.length === 0) inTrigger = /^\s*create\s+trigger\b/i.test(line);
    current.push(line);
    const end = inTrigger ? line.trim() === 'END;' : line.trimEnd().endsWith(';');
    if (end) {
      out.push(current.join('\n'));
      current = [];
    }
  }
  return out;
}

export async function openPoolDb(): Promise<{ d1: D1Database; dispose(): Promise<void> }> {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok") } }',
    compatibilityDate: '2026-07-20',
    d1Databases: ['DB'],
  });
  const d1 = (await mf.getD1Database('DB')) as unknown as D1Database;
  for (const file of readdirSync(MIGRATIONS).filter((f: string) => f.endsWith('.sql')).sort()) {
    for (const stmt of statements(readFileSync(new URL(file, MIGRATIONS), 'utf8'))) {
      await d1.prepare(stmt).run();
    }
  }
  return { d1, dispose: () => mf.dispose() };
}

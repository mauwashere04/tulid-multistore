import type { TenantDb } from '../tenant/tenantDb';
import demoSql from '../../../seed-demo.sql?raw';

/**
 * Optional demo catalog (30 products across 6 categories), offered as a checkbox
 * in the first-run setup wizard. The SQL lives in seed-demo.sql at the repo root and
 * is bundled here as a raw string so the Worker can run it — every insert is
 * `WHERE NOT EXISTS`, so it's safe to re-run. Each statement names its store with
 * `:tenant`; TenantDb.prepare() checks that and swaps in the store's id, so the file
 * only runs through here, never through `wrangler d1 execute`.
 */

/** Split the static, comment-annotated seed file into executable statements. */
function statements(sql: string): string[] {
  return sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--')) // drop comment lines
    .join('\n')
    .split(';') // every ';' in seed-demo.sql is a statement terminator
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** True when there are no products yet — so seeding is a first-run-only offer. */
export async function catalogIsEmpty(db: TenantDb): Promise<boolean> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM products WHERE tenant_id = :tenant')
    .first<{ n: number }>();
  return (row?.n ?? 0) === 0;
}

/** Load the demo catalog into D1. Idempotent (guarded inserts); runs in one batch. */
export async function seedDemoCatalog(db: TenantDb): Promise<void> {
  const stmts = statements(demoSql);
  if (stmts.length === 0) return;
  await db.batch(stmts.map((s) => db.prepare(s)));
}

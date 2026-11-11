/**
 * The Free plan allows 10 D1 databases PER ACCOUNT, and every database counts: stores, the demo store, any control or
 * backup database. This is the pre-flight rule for creating one more. Pure (no imports) so the dashboard, the tests
 * and scripts/add-store.mjs all use the same code.
 *
 *   existing databases   creating one more
 *   0 .. 7               allowed
 *   8                    the new one is the 9th database: allowed only after the operator acknowledges the warning
 *   9                    the new one is the 10th and last free slot: same acknowledgement
 *   10 or more           REFUSED. Nothing is created.
 *
 * The warning is where the operator decides between Workers Paid ($5/mo) and the shared-database refactor from the
 * plan. Nothing upgrades or refactors automatically.
 */
export const D1_FREE_LIMIT = 10;
export const D1_WARN_FROM_NEW_COUNT = 9;

export type CapDecision =
  | { action: 'allow'; existing: number; resulting: number }
  | { action: 'warn'; existing: number; resulting: number; message: string }
  | { action: 'refuse'; existing: number; resulting: number; message: string };

export function checkD1Cap(existing: number, limit = D1_FREE_LIMIT): CapDecision {
  const resulting = existing + 1;
  if (existing >= limit) {
    return {
      action: 'refuse',
      existing,
      resulting,
      message: `This account already has ${existing} of ${limit} D1 databases. Nothing was created. Decide between Workers Paid ($5/mo) and the shared-database refactor before adding another store.`,
    };
  }
  if (resulting >= D1_WARN_FROM_NEW_COUNT) {
    return {
      action: 'warn',
      existing,
      resulting,
      message: `This store would be database ${resulting} of ${limit}${
        resulting === limit ? ' (the last free slot)' : ''
      }. After it, ${limit - resulting} free slot${limit - resulting === 1 ? ' remains' : 's remain'}. Past ${limit} you must choose Workers Paid ($5/mo) or the shared-database refactor; nothing upgrades automatically.`,
    };
  }
  return { action: 'allow', existing, resulting };
}

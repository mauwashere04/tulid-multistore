import { tenantDb } from '../tenant/context';
import { childrenOf, listCategories } from '../categories/db';

/** Top-level categories as pill links for GFG empty states. Pages load this; theme snippets stay props-only. */
export async function loadCategoryPills(limit = 5): Promise<{ name: string; slug: string }[]> {
  return childrenOf(await listCategories(tenantDb()), null)
    .slice(0, limit)
    .map((category) => ({ name: category.name, slug: category.slug }));
}

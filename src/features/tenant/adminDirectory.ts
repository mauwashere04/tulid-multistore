import type { D1Database } from '@cloudflare/workers-types';

/**
 * The one read that crosses stores for the sign-in page: which active stores does this email administer?
 *
 * Why it exists: there is no store picker before sign-in, so the platform host's sign-in asks for an email only and
 * finds the stores itself. The answer never reaches the visitor. It decides where sign-in links are sent: one link per
 * store, each emailed to the address, so the person sees only their own stores, in their own inbox.
 *
 * Why it is here and not on tenantDb(): that handle is built so a statement can only ever see one store. This statement
 * is the single, reviewed exception, it returns store IDS and nothing else, and it takes an email, not a store. It reads
 * one shard (the pooled database); a store on another shard is reached by its own hostname's sign-in until shards exist.
 */
export const ADMIN_STORES_SQL = `SELECT a.tenant_id AS id
  FROM admin_users a
  JOIN tenants t ON t.id = a.tenant_id
 WHERE a.email = ?1 AND a.status = 'active' AND t.status = 'active'
 ORDER BY a.tenant_id
 LIMIT 25`;

/** Store ids whose active admins include `email` (already lowercased by the caller). */
export async function storesForAdminEmail(d1: D1Database, email: string): Promise<string[]> {
  const { results } = await d1.prepare(ADMIN_STORES_SQL).bind(email.trim().toLowerCase()).all<{ id: string }>();
  return (results ?? []).map((row) => row.id);
}

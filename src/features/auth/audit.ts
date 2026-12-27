import { tenantDb } from '../tenant/context';
import type { TenantDb } from '../tenant/tenantDb';
import type { Role } from './roles';

/**
 * Append-only trail of privileged admin actions (admin_audit). One INSERT per call. A failed write is logged and
 * never blocks the action itself: an outage of the audit table must not take the store's admin down.
 */
export interface Actor {
  id: number;
  email: string;
  role: Role;
}

export type AuditAction =
  | 'login'
  | 'login_failed'
  | 'logout'
  | 'invite_issued'
  | 'invite_accepted'
  | 'invite_revoked'
  | 'role_changed'
  | 'user_disabled'
  | 'user_enabled'
  | 'sessions_revoked'
  | 'store_jump'
  | 'order_fulfilled'
  | 'order_unfulfilled'
  | 'refund'
  | 'refund_recorded'
  | 'refund_voided'
  | 'refund_synced'
  | 'product_created'
  | 'product_updated'
  | 'product_deleted'
  | 'stock_changed'
  | 'settings_changed'
  | 'theme_draft_created'
  | 'theme_draft_saved'
  | 'theme_draft_deleted'
  | 'theme_published'
  | 'domain_connected'
  | 'domain_refreshed'
  | 'domain_removed'
  | 'domain_made_primary'
  | 'supplier_order_pushed';

export async function audit(
  actor: Actor | null | undefined,
  action: AuditAction,
  target?: string | null,
  detail?: unknown,
  request?: Request,
  db: TenantDb = tenantDb(),
): Promise<void> {
  try {
    const text = detail === undefined ? null : (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1000);
    await db
      .prepare(
        'INSERT INTO admin_audit (tenant_id, actor_id, actor_email, actor_role, action, target, detail, ip) VALUES (:tenant, ?1, ?2, ?3, ?4, ?5, ?6, ?7)',
      )
      .bind(
        actor?.id ?? null,
        actor?.email ?? null,
        actor?.role ?? null,
        action,
        target ?? null,
        text,
        request?.headers.get('cf-connecting-ip') ?? null,
      )
      .run();
  } catch (err) {
    console.error('audit write failed:', action, err instanceof Error ? err.message : err);
  }
}

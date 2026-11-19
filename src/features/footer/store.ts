import type { TenantDb } from '../tenant/tenantDb';
import { getStoreSettings, type SettingKey } from '../settings/db';
import { footerRows, type FooterSettings } from './footer';

/** The store's footer. Scoped to the tenant by the handle: there is no way to name another store here. */
export async function loadFooter(db: TenantDb): Promise<FooterSettings> {
  return (await getStoreSettings(db)).footer;
}

/**
 * Replace the footer in ONE batch, so a failure part-way never leaves (say) new links with the old contact line. A
 * cleared field deletes its row; defaults are stored by absence.
 */
export async function saveFooter(db: TenantDb, footer: FooterSettings): Promise<void> {
  const statements = footerRows(footer).map(([key, value]) =>
    value === null
      ? db.prepare('DELETE FROM settings WHERE tenant_id = :tenant AND key = ?').bind(key as SettingKey)
      : db
          .prepare(
            `INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, ?, ?)
             ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
          )
          .bind(key, value),
  );
  await db.batch(statements);
}

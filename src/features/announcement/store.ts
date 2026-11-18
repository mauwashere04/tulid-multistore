import type { TenantDb } from '../tenant/tenantDb';
import { getStoreSettings, type SettingKey } from '../settings/db';
import { announcementRows, type AnnouncementConfig } from './announcement';

/** The store's announcement bar. Scoped to the tenant by the handle: there is no way to name another store here. */
export async function loadAnnouncement(db: TenantDb): Promise<AnnouncementConfig> {
  return (await getStoreSettings(db)).announcementBar;
}

/**
 * Replace the bar in ONE batch, so a failure part-way never leaves (say) new text with the old schedule. A cleared
 * field deletes its row; defaults are stored by absence like every other setting.
 */
export async function saveAnnouncement(db: TenantDb, config: AnnouncementConfig): Promise<void> {
  const statements = announcementRows(config).map(([key, value]) =>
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

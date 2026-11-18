import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { getStoreSettings } from '../settings/db';
import { DEFAULT_ANNOUNCEMENT, type AnnouncementConfig } from './announcement';
import { loadAnnouncement, saveAnnouncement } from './store';

let pool: Awaited<ReturnType<typeof openPoolDb>>;
let alpha: TenantDb;
let beta: TenantDb;

beforeAll(async () => {
  pool = await openPoolDb();
  alpha = new TenantDb(pool.d1, 'alpha');
  beta = new TenantDb(pool.d1, 'beta');
});
afterAll(async () => {
  await pool?.dispose();
});

const full: AnnouncementConfig = {
  enabled: true,
  text: 'Alpha sale',
  href: '/sale',
  linkLabel: 'Shop',
  bgColor: '#112233',
  textColor: '#ffffff',
  startsAt: '2026-12-01T14:00:00.000Z',
  endsAt: '2026-12-05T23:30:00.000Z',
  dismissible: true,
};

describe('announcement storage', () => {
  it('loads defaults for a store that never configured a bar', async () => {
    expect(await loadAnnouncement(alpha)).toEqual(DEFAULT_ANNOUNCEMENT);
  });

  it('saves and loads every field', async () => {
    await saveAnnouncement(alpha, full);
    expect(await loadAnnouncement(alpha)).toEqual(full);
  });

  it("tenant A's bar is invisible to tenant B, and B's save does not touch A's", async () => {
    await saveAnnouncement(alpha, full);
    expect(await loadAnnouncement(beta)).toEqual(DEFAULT_ANNOUNCEMENT);

    await saveAnnouncement(beta, { ...DEFAULT_ANNOUNCEMENT, text: 'Beta only', bgColor: '#abcdef' });
    expect(await loadAnnouncement(alpha)).toEqual(full);
    expect(await loadAnnouncement(beta)).toMatchObject({ text: 'Beta only', bgColor: '#abcdef', href: '' });

    // Straight from the table too, so a read that merely ignored a column cannot hide a leak.
    const leaked = await alpha
      .prepare("SELECT value FROM settings WHERE tenant_id = :tenant AND key = 'announcement'")
      .first<{ value: string }>();
    expect(leaked?.value).toBe('Alpha sale');
  });

  it('keeps the text but stops showing when switched off', async () => {
    await saveAnnouncement(alpha, { ...full, enabled: false });
    const loaded = await loadAnnouncement(alpha);
    expect(loaded.enabled).toBe(false);
    expect(loaded.text).toBe('Alpha sale');
  });

  it('removes a field when it is cleared instead of leaving the old value behind', async () => {
    await saveAnnouncement(alpha, full);
    await saveAnnouncement(alpha, { ...full, href: '', linkLabel: '', startsAt: '', endsAt: '', dismissible: false });
    expect(await loadAnnouncement(alpha)).toMatchObject({ href: '', linkLabel: '', startsAt: '', endsAt: '', dismissible: false });
  });

  it('feeds the same config to the storefront through getStoreSettings', async () => {
    await saveAnnouncement(alpha, full);
    expect((await getStoreSettings(alpha)).announcementBar).toEqual(full);
    expect((await getStoreSettings(beta)).announcementBar.text).toBe('Beta only');
  });

  it('upgrades a legacy store (text + link only) with no writes: on, undismissible, theme colours', async () => {
    const legacy = new TenantDb(pool.d1, 'legacy');
    await legacy.prepare("INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, 'announcement', 'Old text')").run();
    await legacy.prepare("INSERT INTO settings (tenant_id, key, value) VALUES (:tenant, 'announcement_href', '/old')").run();
    expect(await loadAnnouncement(legacy)).toEqual({ ...DEFAULT_ANNOUNCEMENT, text: 'Old text', href: '/old' });
  });
});

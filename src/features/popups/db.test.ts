import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { TENANT_TABLES } from '../tenant/tables';
import { createMediaRecord, deleteMediaRecord } from '../media/db';
import { describeUsage, isUnused, mediaUsage, usageLinks } from '../media/usage';
import {
  countPopups,
  createPopup,
  deletePopup,
  duplicatePopup,
  getPopupByPublicId,
  listEnabledPopups,
  listPopups,
  movePopup,
  reorderPopups,
  setPopupEnabled,
  updatePopup,
} from './db';
import { recordSignup } from './signups';
import { DEFAULT_POPUP, MAX_POPUPS, type PopupConfig } from './popup';
import { popupCandidates } from './eligibility';
import { readFileSync } from 'node:fs';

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
beforeEach(async () => {
  // Raw handle: test setup only. Children first.
  for (const table of ['popup_signups', 'popup_signup_limits', 'popups', 'media']) {
    await pool.d1.prepare(`DELETE FROM ${table}`).run();
  }
});

const cfg = (o: Partial<PopupConfig> = {}): PopupConfig => ({ ...DEFAULT_POPUP, heading: 'Hello', ...o });
const make = async (db: TenantDb, o: Partial<PopupConfig> = {}): Promise<string> => {
  const r = await createPopup(db, cfg(o));
  if (!r.ok) throw new Error(`create failed: ${r.error}`);
  return r.publicId;
};
const headings = async (db: TenantDb) => (await listPopups(db)).map((p) => p.heading);

describe('migration 0005', () => {
  it('registers every table it creates as a tenant table', () => {
    const sql = readFileSync(new URL('../../../migrations-pool/0005_popups.sql', import.meta.url), 'utf8');
    const created = [...sql.matchAll(/^\s*CREATE TABLE\s+(?:IF NOT EXISTS\s+)?([a-z_][a-z0-9_]*)/gim)].map((m) => m[1]);
    expect(created).toEqual(['popups', 'popup_signups', 'popup_signup_limits']);
    for (const table of created) expect(TENANT_TABLES.has(table), table).toBe(true);
  });
});

describe('storage', () => {
  it('creates, reads back every field, and lists in priority order', async () => {
    const full = cfg({
      type: 'promo', heading: 'Sale', body: 'Big', buttonLabel: 'Shop', buttonHref: '/sale', triggerType: 'scroll', triggerValue: 40,
      frequencyType: 'days', frequencyDays: 3, pagesMode: 'paths', paths: ['/a', '/b'], startsAt: '2026-12-01T14:00:00.000Z',
      endsAt: '2026-12-05T23:30:00.000Z', layout: 'slide_in', bgColor: '#112233', textColor: '#fefefe', enabled: false,
    });
    const id = await make(alpha, full);
    await make(alpha, { heading: 'Second' });
    const stored = await getPopupByPublicId(alpha, id);
    expect(stored).toMatchObject({ ...full, publicId: id, position: 0 });
    expect(await headings(alpha)).toEqual(['Sale', 'Second']);
    expect(id).toMatch(/^pop_[0-9a-hjkmnp-tv-z]{10}$/);
  });

  it('only the switched-on popups are what the storefront chooses from', async () => {
    await make(alpha, { heading: 'On' });
    await make(alpha, { heading: 'Off', enabled: false });
    expect((await listEnabledPopups(alpha)).map((p) => p.heading)).toEqual(['On']);
    expect(popupCandidates(await listEnabledPopups(alpha), '/', new Date()).length).toBe(1);
  });

  it('updates a popup in place and toggles it', async () => {
    const id = await make(alpha);
    expect(await updatePopup(alpha, id, cfg({ heading: 'Changed', bgColor: '#000000' }))).toBe('ok');
    expect(await getPopupByPublicId(alpha, id)).toMatchObject({ heading: 'Changed', bgColor: '#000000', position: 0 });
    expect(await setPopupEnabled(alpha, id, false)).toBe(true);
    expect((await getPopupByPublicId(alpha, id))?.enabled).toBe(false);
    expect(await updatePopup(alpha, 'pop_zzzzzzzzzz', cfg())).toBe('missing');
  });
});

describe('at most 10 popups per store', () => {
  it('refuses the 11th, per store, and allows another after a delete', async () => {
    const ids: string[] = [];
    for (let i = 0; i < MAX_POPUPS; i++) ids.push(await make(alpha, { heading: `P${i}` }));
    expect(await countPopups(alpha)).toBe(MAX_POPUPS);

    expect(await createPopup(alpha, cfg())).toEqual({ ok: false, error: 'limit' });
    expect(await duplicatePopup(alpha, ids[0])).toEqual({ ok: false, error: 'limit' });
    expect(await countPopups(alpha)).toBe(MAX_POPUPS);

    // Another store is not affected by alpha being full.
    expect((await createPopup(beta, cfg())).ok).toBe(true);

    await deletePopup(alpha, ids[3]);
    expect((await createPopup(alpha, cfg({ heading: 'Again' }))).ok).toBe(true);
    expect(await countPopups(alpha)).toBe(MAX_POPUPS);
  });
});

describe('tenant isolation', () => {
  it("store A cannot see, change, toggle, duplicate, move, delete or sign up to store B's popups", async () => {
    const mine = await make(alpha, { heading: 'Alpha popup' });
    const theirs = await make(beta, { heading: 'Beta popup' });

    // Lists are per store, whichever way they are read.
    expect(await headings(alpha)).toEqual(['Alpha popup']);
    expect(await headings(beta)).toEqual(['Beta popup']);
    expect((await listEnabledPopups(alpha)).map((p) => p.heading)).toEqual(['Alpha popup']);
    expect(await countPopups(alpha)).toBe(1);

    // Another store's id resolves to nothing, so there is nothing to read or open.
    expect(await getPopupByPublicId(alpha, theirs)).toBeNull();

    // Writes aimed at it change nothing.
    expect(await updatePopup(alpha, theirs, cfg({ heading: 'HACKED' }))).toBe('missing');
    expect(await setPopupEnabled(alpha, theirs, false)).toBe(false);
    expect(await duplicatePopup(alpha, theirs)).toEqual({ ok: false, error: 'missing' });
    expect(await movePopup(alpha, theirs, 'up')).toBe(false);
    expect(await deletePopup(alpha, theirs)).toBe(false);
    expect(await recordSignup(alpha, theirs, 'x@example.com')).toBe('unavailable');
    await reorderPopups(alpha, [theirs, mine]);

    expect(await headings(beta)).toEqual(['Beta popup']);
    expect((await getPopupByPublicId(beta, theirs))?.enabled).toBe(true);
    const row = await pool.d1.prepare('SELECT COUNT(*) AS n FROM popup_signups').first<{ n: number }>();
    expect(row?.n).toBe(0);
    // ...and its own popup is untouched by all of that.
    expect(await headings(alpha)).toEqual(['Alpha popup']);
  });

  it('the same email is a separate sign-up in each store, and neither store lists the other', async () => {
    const a = await make(alpha);
    const b = await make(beta);
    expect(await recordSignup(alpha, a, 'same@example.com')).toBe('created');
    expect(await recordSignup(beta, b, 'same@example.com')).toBe('created');
    const rows = await pool.d1.prepare('SELECT tenant_id FROM popup_signups ORDER BY tenant_id').all<{ tenant_id: string }>();
    expect(rows.results.map((r) => r.tenant_id)).toEqual(['alpha', 'beta']);
  });

  it('deleting a popup deletes its sign-ups and only its own', async () => {
    const a = await make(alpha);
    const a2 = await make(alpha);
    const b = await make(beta);
    await recordSignup(alpha, a, 'one@example.com');
    await recordSignup(alpha, a2, 'two@example.com');
    await recordSignup(beta, b, 'three@example.com');

    expect(await deletePopup(alpha, a)).toBe(true);
    const left = await pool.d1.prepare('SELECT email FROM popup_signups ORDER BY email').all<{ email: string }>();
    expect(left.results.map((r) => r.email)).toEqual(['three@example.com', 'two@example.com']);
    expect(await headings(beta)).toHaveLength(1);
  });
});

describe('duplicate', () => {
  it('copies to the end, switched off, without sign-ups', async () => {
    const id = await make(alpha, { heading: 'Original', bgColor: '#123456', pagesMode: 'paths', paths: ['/a'] });
    await make(alpha, { heading: 'Other' });
    await recordSignup(alpha, id, 'a@example.com');

    const copy = await duplicatePopup(alpha, id);
    expect(copy.ok).toBe(true);
    const all = await listPopups(alpha);
    expect(all.map((p) => p.heading)).toEqual(['Original', 'Other', 'Copy of Original']);
    expect(all[2]).toMatchObject({ enabled: false, bgColor: '#123456', pagesMode: 'paths', paths: ['/a'], position: 2 });
    expect(all[2].publicId).not.toBe(id);
    const n = await pool.d1.prepare('SELECT COUNT(*) AS n FROM popup_signups').first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it('keeps the copied heading within its limit', async () => {
    const id = await make(alpha, { heading: 'x'.repeat(80) });
    await duplicatePopup(alpha, id);
    expect((await listPopups(alpha))[1].heading).toHaveLength(80);
  });
});

describe('priority order', () => {
  it('reorders to the given list, ignores strangers, and keeps unnamed popups after the named ones', async () => {
    const [a, b, c, d] = [await make(alpha, { heading: 'A' }), await make(alpha, { heading: 'B' }), await make(alpha, { heading: 'C' }), await make(alpha, { heading: 'D' })];
    const foreign = await make(beta, { heading: 'Foreign' });

    await reorderPopups(alpha, [c, foreign, 'pop_zzzzzzzzzz', a, c]);
    expect(await headings(alpha)).toEqual(['C', 'A', 'B', 'D']);
    expect(await headings(beta)).toEqual(['Foreign']);
    expect((await getPopupByPublicId(beta, foreign))?.position).toBe(0);

    await reorderPopups(alpha, [d, b, a, c]);
    expect(await headings(alpha)).toEqual(['D', 'B', 'A', 'C']);
  });

  it('moves one step up or down and stops at the ends', async () => {
    const a = await make(alpha, { heading: 'A' });
    const b = await make(alpha, { heading: 'B' });
    const c = await make(alpha, { heading: 'C' });
    expect(await movePopup(alpha, a, 'up')).toBe(false);
    expect(await movePopup(alpha, c, 'down')).toBe(false);
    expect(await movePopup(alpha, c, 'up')).toBe(true);
    expect(await headings(alpha)).toEqual(['A', 'C', 'B']);
    expect(await movePopup(alpha, a, 'down')).toBe(true);
    expect(await headings(alpha)).toEqual(['C', 'A', 'B']);
    void b;
  });

  it('puts a new popup last', async () => {
    await make(alpha, { heading: 'A' });
    await make(alpha, { heading: 'B' });
    await deletePopup(alpha, (await listPopups(alpha))[0].publicId);
    await make(alpha, { heading: 'C' });
    expect(await headings(alpha)).toEqual(['B', 'C']);
  });
});

describe('images come from the media library (invariant 10)', () => {
  const media = (db: TenantDb, key: string) =>
    createMediaRecord(db, { image_key: key, original_name: `${key}.png`, mime_type: 'image/png', size_bytes: 1000, width: 800, height: 600 });

  it('refuses a key that is not in THIS store\'s library, including one only another store has', async () => {
    await media(beta, 'media/beta-only.png');
    expect(await createPopup(alpha, cfg({ imageKey: 'media/beta-only.png' }))).toEqual({ ok: false, error: 'image' });
    expect(await createPopup(alpha, cfg({ imageKey: 'media/nothing.png' }))).toEqual({ ok: false, error: 'image' });
    const id = await make(alpha);
    expect(await updatePopup(alpha, id, cfg({ imageKey: 'media/beta-only.png' }))).toBe('image');
    expect((await getPopupByPublicId(alpha, id))?.imageKey).toBe('');
  });

  it('carries the picture size from the media row', async () => {
    await media(alpha, 'media/mine.png');
    const id = await make(alpha, { imageKey: 'media/mine.png' });
    expect(await getPopupByPublicId(alpha, id)).toMatchObject({ imageKey: 'media/mine.png', imageWidth: 800, imageHeight: 600 });
  });

  it('keeps the file while a popup shows it, says where it is used, and frees it afterwards', async () => {
    const m = await media(alpha, 'media/held.png');
    const id = await make(alpha, { heading: 'Holds it', imageKey: 'media/held.png' });

    const usage = await mediaUsage(alpha, m.id);
    expect(usage.popups).toHaveLength(1);
    expect(isUnused(usage)).toBe(false);
    expect(describeUsage(usage)).toContain('Holds it');
    expect(usageLinks(usage)).toEqual([
      { href: `/app/popups/${id}`, label: 'Holds it', kind: 'popup', title: 'Edit the Holds it popup' },
    ]);
    expect(await deleteMediaRecord(alpha, m.id)).toBeNull();

    await updatePopup(alpha, id, cfg({ imageKey: '' }));
    expect(isUnused(await mediaUsage(alpha, m.id))).toBe(true);
    expect(await deleteMediaRecord(alpha, m.id)).toBe('media/held.png');
  });

  it("another store's popup does not hold this store's file, even with the same key", async () => {
    const mine = await media(alpha, 'media/shared-name.png');
    await media(beta, 'media/shared-name.png');
    await make(beta, { imageKey: 'media/shared-name.png' });
    expect(isUnused(await mediaUsage(alpha, mine.id))).toBe(true);
    expect(await deleteMediaRecord(alpha, mine.id)).toBe('media/shared-name.png');
  });
});

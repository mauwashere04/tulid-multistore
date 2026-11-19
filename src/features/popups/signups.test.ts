import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { createPopup, deletePopup, getPopupByPublicId, setPopupEnabled } from './db';
import { DEFAULT_POPUP, type PopupConfig } from './popup';
import {
  buildSignupsExport,
  countSignups,
  countSignupsByPopup,
  exportSignups,
  hashIp,
  HONEYPOT_FIELD,
  listSignups,
  processSignup,
  SIGNUP_LIMIT,
  takeSignupSlot,
  type SignupInput,
} from './signups';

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
  for (const table of ['popup_signups', 'popup_signup_limits', 'popups']) await pool.d1.prepare(`DELETE FROM ${table}`).run();
});

const NOW = new Date('2026-12-02T12:00:00Z');
const make = async (db: TenantDb, o: Partial<PopupConfig> = {}): Promise<string> => {
  const r = await createPopup(db, { ...DEFAULT_POPUP, heading: 'Join', ...o });
  if (!r.ok) throw new Error(r.error);
  return r.publicId;
};
const signup = (db: TenantDb, popupId: string, o: Partial<SignupInput> = {}) =>
  processSignup(db, { popupId, email: 'shopper@example.com', honeypot: '', ip: '203.0.113.7', now: NOW, ...o });
const rows = async () =>
  (await pool.d1.prepare('SELECT tenant_id, popup_id, email FROM popup_signups ORDER BY id').all<{ tenant_id: string; popup_id: number; email: string }>()).results;

describe('sign-up', () => {
  it('stores the email with its popup and time, normalized', async () => {
    const id = await make(alpha);
    const r = await signup(alpha, id, { email: '  Shopper@Example.COM ' });
    expect(r).toEqual({ status: 200, body: { ok: true }, outcome: 'created' });
    const popup = await getPopupByPublicId(alpha, id);
    const stored = await pool.d1.prepare('SELECT tenant_id, popup_id, email, created_at FROM popup_signups').all<Record<string, unknown>>();
    expect(stored.results).toHaveLength(1);
    expect(stored.results[0]).toMatchObject({ tenant_id: 'alpha', popup_id: popup?.id, email: 'shopper@example.com' });
    expect(String(stored.results[0].created_at)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  describe('dedupe per store + email', () => {
    it('answers a repeat exactly like a first sign-up, and stores one row', async () => {
      const id = await make(alpha);
      const first = await signup(alpha, id);
      const again = await signup(alpha, id, { email: 'SHOPPER@example.com' });
      expect(again.status).toBe(first.status);
      expect(again.body).toEqual(first.body);
      expect(again.outcome).toBe('duplicate');
      expect(await rows()).toHaveLength(1);
    });

    it('keeps one row when the same address comes through a second popup of the store', async () => {
      const one = await make(alpha);
      const two = await make(alpha);
      await signup(alpha, one);
      await signup(alpha, two);
      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(await countSignups(alpha, (await getPopupByPublicId(alpha, one))!.id)).toBe(1);
      expect(await countSignups(alpha, (await getPopupByPublicId(alpha, two))!.id)).toBe(0);
    });

    it('is per store: another store keeps its own row for the same address', async () => {
      await signup(alpha, await make(alpha));
      await signup(beta, await make(beta));
      expect((await rows()).map((r) => r.tenant_id)).toEqual(['alpha', 'beta']);
    });
  });

  describe('honeypot', () => {
    it('looks like a success to the bot and stores nothing', async () => {
      const id = await make(alpha);
      const r = await signup(alpha, id, { honeypot: 'http://spam.example' });
      expect(r).toEqual({ status: 200, body: { ok: true }, outcome: 'honeypot' });
      expect(await rows()).toHaveLength(0);
    });

    it('does no database work at all, so it cannot be used to spend the limit or the database', async () => {
      const id = await make(alpha);
      for (let i = 0; i < 20; i++) await signup(alpha, id, { honeypot: 'x' });
      const hits = await pool.d1.prepare('SELECT COUNT(*) AS n FROM popup_signup_limits').first<{ n: number }>();
      expect(hits?.n).toBe(0);
    });

    it('names the field the popup renders', () => {
      expect(HONEYPOT_FIELD).toBe('company_website');
    });
  });

  describe('rate limit per address', () => {
    it(`allows ${SIGNUP_LIMIT.max} attempts in a window and refuses the next`, async () => {
      const id = await make(alpha);
      for (let i = 0; i < SIGNUP_LIMIT.max; i++) {
        expect((await signup(alpha, id, { email: `p${i}@example.com` })).status, `attempt ${i + 1}`).toBe(200);
      }
      const blocked = await signup(alpha, id, { email: 'late@example.com' });
      expect(blocked).toMatchObject({ status: 429, outcome: 'rate_limited', body: { ok: false } });
      expect(await rows()).toHaveLength(SIGNUP_LIMIT.max);
    });

    it('counts a bad email as an attempt too', async () => {
      const id = await make(alpha);
      for (let i = 0; i < SIGNUP_LIMIT.max; i++) expect((await signup(alpha, id, { email: 'nope' })).status).toBe(400);
      expect((await signup(alpha, id)).status).toBe(429);
    });

    it('is per address: someone else is not blocked', async () => {
      const id = await make(alpha);
      for (let i = 0; i < SIGNUP_LIMIT.max + 1; i++) await signup(alpha, id, { email: `p${i}@example.com` });
      expect((await signup(alpha, id, { ip: '198.51.100.9' })).status).toBe(200);
    });

    it('is per store: the same address in another store starts fresh', async () => {
      const a = await make(alpha);
      const b = await make(beta);
      for (let i = 0; i < SIGNUP_LIMIT.max + 1; i++) await signup(alpha, a, { email: `p${i}@example.com` });
      expect((await signup(alpha, a, { email: 'z@example.com' })).status).toBe(429);
      expect((await signup(beta, b)).status).toBe(200);
    });

    it('starts over in the next window and sweeps the old one', async () => {
      const id = await make(alpha);
      for (let i = 0; i < SIGNUP_LIMIT.max + 1; i++) await signup(alpha, id, { email: `p${i}@example.com` });
      const later = new Date(NOW.getTime() + (SIGNUP_LIMIT.windowSeconds + 1) * 1000);
      expect((await signup(alpha, id, { email: 'fresh@example.com', now: later })).status).toBe(200);
      const buckets = await pool.d1.prepare('SELECT bucket, hits FROM popup_signup_limits').all<{ bucket: number; hits: number }>();
      expect(buckets.results).toHaveLength(1);
      expect(buckets.results[0].hits).toBe(1);
    });

    it('takes the last slot once, even when attempts arrive together', async () => {
      const hash = await hashIp('alpha', '203.0.113.50');
      const results = await Promise.all(Array.from({ length: SIGNUP_LIMIT.max + 3 }, () => takeSignupSlot(alpha, hash, NOW.getTime())));
      expect(results.filter(Boolean)).toHaveLength(SIGNUP_LIMIT.max);
    });

    it('never stores the address itself', async () => {
      await signup(alpha, await make(alpha), { ip: '203.0.113.7' });
      const stored = await pool.d1.prepare('SELECT ip_hash FROM popup_signup_limits').all<{ ip_hash: string }>();
      expect(stored.results[0].ip_hash).toMatch(/^[0-9a-f]{32}$/);
      expect(JSON.stringify(stored.results)).not.toContain('203.0.113.7');
      expect(await hashIp('alpha', '203.0.113.7')).not.toBe(await hashIp('beta', '203.0.113.7'));
    });
  });

  describe('email format', () => {
    it.each(['', 'plain', 'a@b', 'a b@c.co', '@c.co', 'a@@c.co'])('rejects %j with 400 and stores nothing', async (email) => {
      const r = await signup(alpha, await make(alpha), { email });
      expect(r).toMatchObject({ status: 400, outcome: 'invalid', body: { ok: false, error: expect.stringMatching(/valid email/i) } });
      expect(await rows()).toHaveLength(0);
    });
  });

  describe('which popups take sign-ups', () => {
    it('answers 404 for an unknown id and a malformed one', async () => {
      expect((await signup(alpha, 'pop_zzzzzzzzzz')).status).toBe(404);
      expect((await signup(alpha, 'nonsense')).status).toBe(404);
      expect((await signup(alpha, "pop_x'; DROP TABLE popups;--")).status).toBe(404);
      expect(await rows()).toHaveLength(0);
    });

    it("answers 404 for another store's popup, and stores nothing in either store", async () => {
      const theirs = await make(beta);
      const r = await signup(alpha, theirs);
      expect(r).toMatchObject({ status: 404, outcome: 'unavailable' });
      expect(await rows()).toHaveLength(0);
    });

    it('answers 404 for a popup that is off, or that is not a newsletter popup', async () => {
      const off = await make(alpha);
      await setPopupEnabled(alpha, off, false);
      const promo = await make(alpha, { type: 'promo', buttonLabel: 'Go', buttonHref: '/x' });
      expect((await signup(alpha, off)).status).toBe(404);
      expect((await signup(alpha, promo, { email: 'b@example.com' })).status).toBe(404);
      expect(await rows()).toHaveLength(0);
    });
  });
});

describe("the owner's view", () => {
  it('lists and counts only that popup\'s sign-ups, newest first', async () => {
    const one = await make(alpha);
    const two = await make(alpha);
    await signup(alpha, one, { email: 'a@example.com' });
    await signup(alpha, two, { email: 'b@example.com' });
    await pool.d1.prepare("UPDATE popup_signups SET created_at = '2026-12-01 10:00:00' WHERE email = 'a@example.com'").run();
    await signup(alpha, one, { email: 'c@example.com', ip: '198.51.100.1' });
    await pool.d1.prepare("UPDATE popup_signups SET created_at = '2026-12-02 10:00:00' WHERE email = 'c@example.com'").run();

    const popupOne = (await getPopupByPublicId(alpha, one))!;
    expect((await listSignups(alpha, popupOne.id)).map((r) => r.email)).toEqual(['c@example.com', 'a@example.com']);
    expect(await countSignups(alpha, popupOne.id)).toBe(2);
    const byPopup = await countSignupsByPopup(alpha);
    expect([...byPopup.values()].sort()).toEqual([1, 2]);
  });

  it("another store's handle sees none of it, even holding the row id", async () => {
    const id = await make(alpha);
    await signup(alpha, id);
    const popup = (await getPopupByPublicId(alpha, id))!;
    expect(await listSignups(beta, popup.id)).toEqual([]);
    expect(await exportSignups(beta, popup.id)).toEqual([]);
    expect(await countSignups(beta, popup.id)).toBe(0);
    expect((await countSignupsByPopup(beta)).size).toBe(0);
  });

  it('removes the sign-ups with the popup', async () => {
    const id = await make(alpha);
    await signup(alpha, id);
    await deletePopup(alpha, id);
    expect(await rows()).toHaveLength(0);
  });
});

describe('CSV export', () => {
  it("contains this store's popup's addresses and nothing else", async () => {
    const mine = await make(alpha);
    const other = await make(alpha);
    const theirs = await make(beta);
    await signup(alpha, mine, { email: 'mine1@example.com' });
    await signup(alpha, mine, { email: 'mine2@example.com', ip: '198.51.100.2' });
    await signup(alpha, other, { email: 'other-popup@example.com', ip: '198.51.100.3' });
    await signup(beta, theirs, { email: 'beta@example.com' });

    const out = await buildSignupsExport(alpha, mine);
    expect(out?.filename).toBe(`signups-${mine}.csv`);
    const lines = out!.csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('Email,Signed up (UTC)');
    expect(lines.slice(1).map((l) => l.split(',')[0])).toEqual(['mine1@example.com', 'mine2@example.com']);
    expect(out!.csv).not.toContain('beta@example.com');
    expect(out!.csv).not.toContain('other-popup@example.com');
  });

  it("is null for another store's popup id, so the route answers 404 and leaks nothing", async () => {
    const theirs = await make(beta);
    await signup(beta, theirs, { email: 'beta@example.com' });
    expect(await buildSignupsExport(alpha, theirs)).toBeNull();
    expect(await buildSignupsExport(alpha, 'pop_zzzzzzzzzz')).toBeNull();
    expect(await buildSignupsExport(alpha, 'garbage')).toBeNull();
    expect((await buildSignupsExport(beta, theirs))?.csv).toContain('beta@example.com');
  });

  it('is a header only when nobody signed up', async () => {
    expect((await buildSignupsExport(alpha, await make(alpha)))?.csv).toBe('Email,Signed up (UTC)\r\n');
  });

  it('defuses an address a spreadsheet would run as a formula', async () => {
    const id = await make(alpha);
    await signup(alpha, id, { email: '=cmd@example.com' });
    expect((await buildSignupsExport(alpha, id))?.csv).toContain("'=cmd@example.com");
  });
});

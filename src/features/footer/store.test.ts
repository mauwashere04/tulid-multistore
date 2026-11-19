import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { getStoreSettings } from '../settings/db';
import { DEFAULT_FOOTER, buildFooterInfo, currentYear, type FooterSettings } from './footer';
import { footerInfoHtml } from './render';
import { loadFooter, saveFooter } from './store';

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
  // Raw handle: test setup only.
  await pool.d1.prepare('DELETE FROM settings').run();
});

const alphaFooter: FooterSettings = {
  socials: [
    { network: 'instagram', url: 'https://instagram.com/alpha-mugs' },
    { network: 'facebook', url: 'https://facebook.com/alpha-mugs' },
  ],
  about: 'Alpha makes mugs.',
  email: 'hi@alpha.example',
  phone: '+63 917 000 0001',
  address: '1 Alpha Street',
  copyright: 'Alpha {year}',
};

const betaFooter: FooterSettings = {
  socials: [{ network: 'tiktok', url: 'https://tiktok.com/@beta-bells' }],
  about: 'Beta rings bells.',
  email: '',
  phone: '',
  address: '',
  copyright: '',
};

/** What a store's storefront would draw: the same chain Layout.astro runs, from the store's own settings. */
async function storefrontFooter(db: TenantDb, storeName: string): Promise<string> {
  const settings = await getStoreSettings(db);
  return footerInfoHtml(buildFooterInfo(settings.footer, { storeName, year: currentYear(new Date('2026-06-01T00:00:00Z'), 'UTC') }));
}

describe('footer storage', () => {
  it('starts empty for a store that never set a footer', async () => {
    expect(await loadFooter(alpha)).toEqual(DEFAULT_FOOTER);
  });

  it('saves and loads every field, through the same settings the storefront reads', async () => {
    await saveFooter(alpha, alphaFooter);
    expect(await loadFooter(alpha)).toEqual(alphaFooter);
    expect((await getStoreSettings(alpha)).footer).toEqual(alphaFooter);
  });

  it('keeps the owner order of the links', async () => {
    await saveFooter(alpha, alphaFooter);
    expect((await loadFooter(alpha)).socials.map((s) => s.network)).toEqual(['instagram', 'facebook']);
    await saveFooter(alpha, { ...alphaFooter, socials: [...alphaFooter.socials].reverse() });
    expect((await loadFooter(alpha)).socials.map((s) => s.network)).toEqual(['facebook', 'instagram']);
  });

  it('removes a field when it is cleared instead of leaving the old value behind', async () => {
    await saveFooter(alpha, alphaFooter);
    await saveFooter(alpha, { ...alphaFooter, socials: [], phone: '', copyright: '' });
    expect(await loadFooter(alpha)).toEqual({ ...alphaFooter, socials: [], phone: '', copyright: '' });
    await saveFooter(alpha, DEFAULT_FOOTER);
    const left = await pool.d1.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'footer_%'").first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});

describe('tenant isolation', () => {
  it("store A's footer is invisible to store B, and B's save does not touch A's", async () => {
    await saveFooter(alpha, alphaFooter);
    expect(await loadFooter(beta)).toEqual(DEFAULT_FOOTER);
    expect((await getStoreSettings(beta)).footer).toEqual(DEFAULT_FOOTER);

    await saveFooter(beta, betaFooter);
    expect(await loadFooter(alpha)).toEqual(alphaFooter);
    expect(await loadFooter(beta)).toEqual(betaFooter);

    // Straight from the table too, so a read that merely ignored a column cannot hide a leak.
    const aboutOfAlpha = await alpha.prepare("SELECT value FROM settings WHERE tenant_id = :tenant AND key = 'footer_about'").first<{ value: string }>();
    const aboutOfBeta = await beta.prepare("SELECT value FROM settings WHERE tenant_id = :tenant AND key = 'footer_about'").first<{ value: string }>();
    expect(aboutOfAlpha?.value).toBe('Alpha makes mugs.');
    expect(aboutOfBeta?.value).toBe('Beta rings bells.');
    const rows = await pool.d1.prepare("SELECT tenant_id, COUNT(*) AS n FROM settings WHERE key LIKE 'footer_%' GROUP BY tenant_id ORDER BY tenant_id").all<{ tenant_id: string; n: number }>();
    expect(rows.results.map((r) => r.tenant_id)).toEqual(['alpha', 'beta']);
  });

  it("clearing B's footer leaves A's alone", async () => {
    await saveFooter(alpha, alphaFooter);
    await saveFooter(beta, betaFooter);
    await saveFooter(beta, DEFAULT_FOOTER);
    expect(await loadFooter(alpha)).toEqual(alphaFooter);
    expect(await loadFooter(beta)).toEqual(DEFAULT_FOOTER);
  });

  it("B's storefront never shows A's links, text or contact details, and A's never shows B's", async () => {
    await saveFooter(alpha, alphaFooter);
    await saveFooter(beta, betaFooter);

    const forBeta = await storefrontFooter(beta, 'Beta Bells');
    for (const aLeak of ['alpha-mugs', 'instagram.com', 'facebook.com', 'Alpha makes mugs', 'hi@alpha.example', '917 000 0001', '1 Alpha Street', 'Alpha 2026', 'on Instagram']) {
      expect(forBeta, aLeak).not.toContain(aLeak);
    }
    expect(forBeta).toContain('https://tiktok.com/@beta-bells');
    expect(forBeta).toContain('Beta Bells on TikTok');
    expect(forBeta).toContain('© 2026 Beta Bells');

    const forAlpha = await storefrontFooter(alpha, 'Alpha Mugs');
    for (const bLeak of ['beta-bells', 'tiktok.com', 'Beta rings bells', 'Beta Bells']) expect(forAlpha, bLeak).not.toContain(bLeak);
    expect(forAlpha).toContain('Alpha Mugs on Instagram');
    expect(forAlpha).toContain('Alpha 2026');
  });

  it("a store with no footer shows no other store's, just its own copyright line", async () => {
    await saveFooter(alpha, alphaFooter);
    const html = await storefrontFooter(beta, 'Beta Bells');
    expect(html).toContain('© 2026 Beta Bells');
    expect(html).not.toMatch(/<(ul|a|svg|li)\b/);
    expect(html).not.toContain('Alpha');
  });
});

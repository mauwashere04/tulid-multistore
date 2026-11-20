import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { TENANT_TABLES } from '../tenant/tables';
import { orderConfirmationEmail } from './orderConfirmation';
import { loginLinkEmail } from './loginLink';
import type { Order, OrderItemWithImage } from '../orders/db';
import { EMAIL_KINDS, EMPTY_WORDING, type EmailKind, type WordingValues } from './wording';
import { listEmailWording, loadEmailWording, resetEmailWording, saveEmailWording } from './wordingStore';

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
  await pool.d1.prepare('DELETE FROM email_wording').run();
});

const parts = (over: Partial<WordingValues>): WordingValues => ({ ...EMPTY_WORDING, ...over });
const rowCount = async () => (await pool.d1.prepare('SELECT COUNT(*) AS n FROM email_wording').first<{ n: number }>())?.n;

describe('the email_wording table', () => {
  it('is created by migration 0008 and is a tenant table, so only tenantDb() can reach it', () => {
    const sql = readFileSync(new URL('../../../migrations-pool/0008_email_wording.sql', import.meta.url), 'utf8');
    const created = [...sql.matchAll(/^\s*CREATE TABLE\s+(?:IF NOT EXISTS\s+)?([a-z_][a-z0-9_]*)/gim)].map((m) => m[1]);
    expect(created).toEqual(['email_wording']);
    expect(TENANT_TABLES.has('email_wording')).toBe(true);
    expect(sql).toMatch(/PRIMARY KEY \(tenant_id, email_kind\)/);
  });
});

describe('saving and listing', () => {
  it('starts empty: a store that never edits has no row', async () => {
    expect(await listEmailWording(alpha)).toEqual({});
    expect(await loadEmailWording(alpha)).toEqual({});
    expect(await rowCount()).toBe(0);
  });

  it('keeps only the parts that have text', async () => {
    await saveEmailWording(alpha, 'order_shipped', parts({ subject: 'On its way, {{customer_name}}', footerNote: 'Line 1\nLine 2' }));
    expect(await listEmailWording(alpha)).toEqual({
      order_shipped: { subject: 'On its way, {{customer_name}}', footerNote: 'Line 1\nLine 2' },
    });
  });

  it('replaces all five parts of an email together', async () => {
    await saveEmailWording(alpha, 'order_confirmation', parts({ subject: 'A', heading: 'B', intro: 'C', buttonLabel: 'D', footerNote: 'E' }));
    await saveEmailWording(alpha, 'order_confirmation', parts({ heading: 'Only this now' }));
    expect(await listEmailWording(alpha)).toEqual({ order_confirmation: { heading: 'Only this now' } });
    expect(await rowCount()).toBe(1);
  });

  it('removes the row when everything is emptied, so defaults are stored by absence', async () => {
    await saveEmailWording(alpha, 'order_confirmation', parts({ subject: 'A' }));
    expect(await rowCount()).toBe(1);
    await saveEmailWording(alpha, 'order_confirmation', EMPTY_WORDING);
    expect(await rowCount()).toBe(0);
    expect(await listEmailWording(alpha)).toEqual({});
  });

  it('keeps each email separate', async () => {
    for (const kind of EMAIL_KINDS) await saveEmailWording(alpha, kind, parts({ subject: `Subject for ${kind}` }));
    const wording = await listEmailWording(alpha);
    expect(Object.keys(wording).sort()).toEqual([...EMAIL_KINDS].sort());
    for (const kind of EMAIL_KINDS) expect(wording[kind]).toEqual({ subject: `Subject for ${kind}` });
  });

  it('ignores a row for an email this version does not know', async () => {
    await pool.d1.prepare("INSERT INTO email_wording (tenant_id, email_kind, subject) VALUES ('alpha', 'retired_email', 'Old')").run();
    await saveEmailWording(alpha, 'order_shipped', parts({ subject: 'Known' }));
    expect(await listEmailWording(alpha)).toEqual({ order_shipped: { subject: 'Known' } });
  });
});

describe('reset to default', () => {
  it('puts one part back and leaves the other four', async () => {
    await saveEmailWording(alpha, 'order_confirmation', parts({ subject: 'S', heading: 'H', intro: 'I', buttonLabel: 'B', footerNote: 'F' }));
    await resetEmailWording(alpha, 'order_confirmation', 'heading');
    expect(await listEmailWording(alpha)).toEqual({ order_confirmation: { subject: 'S', intro: 'I', buttonLabel: 'B', footerNote: 'F' } });
    await resetEmailWording(alpha, 'order_confirmation', 'buttonLabel');
    await resetEmailWording(alpha, 'order_confirmation', 'footerNote');
    await resetEmailWording(alpha, 'order_confirmation', 'subject');
    expect(await listEmailWording(alpha)).toEqual({ order_confirmation: { intro: 'I' } });
  });

  it('removes the row with the last part, and does nothing for an email with no row', async () => {
    await saveEmailWording(alpha, 'refund_full', parts({ intro: 'Only one' }));
    await resetEmailWording(alpha, 'refund_full', 'intro');
    expect(await rowCount()).toBe(0);
    await resetEmailWording(alpha, 'refund_partial', 'subject');
    expect(await rowCount()).toBe(0);
  });

  it("does not touch another email's wording, or another store's", async () => {
    await saveEmailWording(alpha, 'refund_full', parts({ subject: 'Full' }));
    await saveEmailWording(alpha, 'refund_partial', parts({ subject: 'Partial' }));
    await saveEmailWording(beta, 'refund_full', parts({ subject: 'Beta full' }));
    await resetEmailWording(alpha, 'refund_full', 'subject');
    expect(await listEmailWording(alpha)).toEqual({ refund_partial: { subject: 'Partial' } });
    expect(await listEmailWording(beta)).toEqual({ refund_full: { subject: 'Beta full' } });
  });
});

describe("one store's wording never reaches another store's email", () => {
  const order = {
    id: 7,
    public_id: 'ord_k7m2qx8vn6',
    email: 'buyer@example.com',
    amount_total_cents: 1000,
    shipping_cents: 0,
    discount_cents: 0,
    tax_cents: 0,
    currency: 'usd',
    payment_method: 'stripe',
    ship_address: JSON.stringify({ name: 'Alex' }),
  } as unknown as Order;
  const item = { name: 'Mug', price_cents: 1000, quantity: 1, file_key: null, image_key: null } as unknown as OrderItemWithImage;
  const confirmation = (wording: Awaited<ReturnType<typeof loadEmailWording>>) =>
    orderConfirmationEmail(order, [item], 'https://shop.example', 'Shop', 'original', 'https://shop.example/order/otk_x', wording);

  it("store A's wording is in A's email and nowhere in B's", async () => {
    await saveEmailWording(alpha, 'order_confirmation', parts({ subject: 'ALPHA-SUBJECT {{order_number}}', heading: 'ALPHA-HEADING', footerNote: 'ALPHA-FOOTER' }));

    const mine = confirmation(await loadEmailWording(alpha));
    expect(mine.subject).toMatch(/^ALPHA-SUBJECT /);
    expect(mine.html).toContain('ALPHA-HEADING');
    expect(mine.html).toContain('ALPHA-FOOTER');

    const theirs = confirmation(await loadEmailWording(beta));
    expect(theirs).toEqual(confirmation({}));
    for (const text of [theirs.subject, theirs.html, theirs.text]) expect(text).not.toContain('ALPHA');
  });

  it('holds for the sign-in email too, and in both directions', async () => {
    await saveEmailWording(alpha, 'customer_sign_in', parts({ heading: 'ALPHA-WELCOME' }));
    await saveEmailWording(beta, 'customer_sign_in', parts({ heading: 'BETA-WELCOME' }));
    const a = loginLinkEmail('c@example.com', 'https://a.example/verify', 'A', await loadEmailWording(alpha));
    const b = loginLinkEmail('c@example.com', 'https://b.example/verify', 'B', await loadEmailWording(beta));
    expect(a.html).toContain('ALPHA-WELCOME');
    expect(a.html).not.toContain('BETA');
    expect(b.html).toContain('BETA-WELCOME');
    expect(b.html).not.toContain('ALPHA');
  });

  it("B's save, reset and clear leave A's rows as they were", async () => {
    await saveEmailWording(alpha, 'order_shipped', parts({ subject: 'A ships' }));
    await saveEmailWording(beta, 'order_shipped', parts({ subject: 'B ships', heading: 'B head' }));
    await resetEmailWording(beta, 'order_shipped', 'subject');
    await saveEmailWording(beta, 'order_shipped', EMPTY_WORDING);
    expect(await listEmailWording(alpha)).toEqual({ order_shipped: { subject: 'A ships' } });
    expect(await listEmailWording(beta)).toEqual({});
    const rows = await pool.d1.prepare('SELECT tenant_id, email_kind FROM email_wording').all<{ tenant_id: string; email_kind: string }>();
    expect(rows.results).toEqual([{ tenant_id: 'alpha', email_kind: 'order_shipped' }]);
  });
});

describe('loadEmailWording never stops an email from being sent', () => {
  it('answers with no wording, and logs, when the database cannot', async () => {
    const broken = {
      prepare() {
        throw new Error('no such table: email_wording');
      },
    } as unknown as TenantDb;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await loadEmailWording(broken)).toEqual({});
      expect(log).toHaveBeenCalledTimes(1);
      expect(String(log.mock.calls[0][0])).toContain('built-in text');
    } finally {
      log.mockRestore();
    }
  });

  it('is strict where the admin page needs the truth', async () => {
    const broken = {
      prepare() {
        throw new Error('database unavailable');
      },
    } as unknown as TenantDb;
    await expect(listEmailWording(broken)).rejects.toThrow('database unavailable');
  });
});

describe('every email kind can be stored', () => {
  it.each(EMAIL_KINDS)('%s', async (kind: EmailKind) => {
    await saveEmailWording(alpha, kind, parts({ intro: 'x' }));
    expect((await listEmailWording(alpha))[kind]).toEqual({ intro: 'x' });
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { toMinorUnits } from '../../money';
import { TenantDb } from '../tenant/tenantDb';
import { recordPaidOrder } from '../orders/db';
import { getPendingByHash, pendingToPaidOrder } from '../payments/lightning/pending';
import { clearPayPalTokenCache, createPayPalProvider } from '../payments/paypal';
import type { CreateCheckoutParams } from '../payments/provider';
import type { ShippingConfig } from '../shipping/calculator';
import {
  FIRST_ORDER_ONLY_ERROR,
  INACTIVE_CODE_ERROR,
  quoteDiscountedDelivery,
  resolveDiscountCode,
  type DiscountCode,
} from './codes';

const WELCOME10: DiscountCode = {
  code: 'WELCOME10',
  kind: 'percent',
  value: 10,
  firstOrderOnly: true,
  active: true,
};

/** Default US Standard ($5) with GFG's free-shipping threshold ($75). */
const US_SHIPPING: ShippingConfig = {
  enabled: true,
  zones: [
    {
      countries: ['US'],
      rates: [{ label: 'Standard', amountCents: 500 }],
      freeOverCents: 7500,
    },
  ],
};

const ADDRESS = {
  name: 'Mau A',
  line1: '1 Main',
  line2: null,
  city: 'Miami',
  state: 'FL',
  postal: '33101',
  country: 'US',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function purchaseAmount(init: RequestInit | undefined): Record<string, unknown> | null {
  if (typeof init?.body !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(init.body);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.purchase_units)) return null;
  const unit = parsed.purchase_units[0];
  if (!isRecord(unit) || !isRecord(unit.amount)) return null;
  return unit.amount;
}

function money(value: unknown): number {
  return typeof value === 'string' ? toMinorUnits(Number(value), 'USD') : NaN;
}

function breakdownSums(amount: Record<string, unknown>): boolean {
  if (!isRecord(amount.breakdown)) return false;
  const parts = ['item_total', 'shipping', 'discount', 'tax_total'] as const;
  const values = parts.map((key) => {
    const part = amount.breakdown;
    if (!isRecord(part) || !isRecord(part[key])) return NaN;
    return money(part[key].value);
  });
  const [item, shipping, discount, tax] = values;
  if (item === undefined || shipping === undefined || discount === undefined || tax === undefined) return false;
  return item + shipping - discount + tax === money(amount.value);
}

describe('discount codes', () => {
  let pool: { d1: D1Database; dispose(): Promise<void> };
  let db: TenantDb;

  beforeAll(async () => {
    pool = await openPoolDb();
    db = new TenantDb(pool.d1, 'gfg');
  }, 120_000);

  afterAll(async () => {
    await pool.dispose();
  });

  beforeEach(async () => {
    await db.prepare('DELETE FROM order_notifications WHERE tenant_id = :tenant').run();
    await db.prepare('DELETE FROM order_items WHERE tenant_id = :tenant').run();
    await db.prepare('DELETE FROM order_inventory_exceptions WHERE tenant_id = :tenant').run();
    await db.prepare('DELETE FROM orders WHERE tenant_id = :tenant').run();
    await db.prepare('DELETE FROM pending_payments WHERE tenant_id = :tenant').run();
  });

  it('WELCOME10 takes 10% off 11270 and keeps free shipping', { timeout: 120_000 }, async () => {
    const applied = await resolveDiscountCode(db, [WELCOME10], 'WELCOME10', 11270, 'new@example.com');
    expect(applied).toEqual({ ok: true, discountCents: 1127, code: 'WELCOME10' });
    if (!applied.ok) return;
    const after = 11270 - applied.discountCents;
    expect(after).toBe(10143);
    expect(after >= 7500).toBe(true);
    const shipping = quoteDiscountedDelivery(US_SHIPPING, 'US', after);
    expect(shipping).toEqual({ label: 'Free shipping', amountCents: 0 });
    expect(after + (shipping?.amountCents ?? -1)).toBe(10143);
  });

  it('WELCOME10 on 8000 falls under $75 so the US standard rate applies', { timeout: 120_000 }, async () => {
    const applied = await resolveDiscountCode(db, [WELCOME10], 'WELCOME10', 8000, 'new@example.com');
    expect(applied).toEqual({ ok: true, discountCents: 800, code: 'WELCOME10' });
    if (!applied.ok) return;
    const after = 8000 - applied.discountCents;
    expect(after).toBe(7200);
    expect(after < 7500).toBe(true);
    expect(quoteDiscountedDelivery(US_SHIPPING, 'US', after)).toEqual({
      label: 'Standard',
      amountCents: 500,
    });
  });

  it('refuses a second paid order by the same email', { timeout: 120_000 }, async () => {
    await recordPaidOrder(db, {
      providerSessionId: 'paid-welcome-1',
      publicId: 'ord_paidwelcome1',
      email: 'buyer@example.com',
      amountTotalCents: 10143,
      currency: 'usd',
      paymentMethod: 'paypal',
      items: [],
    });
    const again = await resolveDiscountCode(db, [WELCOME10], 'WELCOME10', 11270, 'buyer@example.com');
    expect(again).toEqual({ ok: false, error: FIRST_ORDER_ONLY_ERROR });
    expect(FIRST_ORDER_ONLY_ERROR).toBe('This code is for first orders only');
  });

  it('accepts a lower-case welcome10', { timeout: 120_000 }, async () => {
    const applied = await resolveDiscountCode(db, [WELCOME10], 'welcome10', 11270, 'new@example.com');
    expect(applied).toEqual({ ok: true, discountCents: 1127, code: 'WELCOME10' });
  });

  it('refuses an inactive code', { timeout: 120_000 }, async () => {
    const inactive: DiscountCode = { ...WELCOME10, active: false };
    const applied = await resolveDiscountCode(db, [inactive], 'WELCOME10', 11270, 'new@example.com');
    expect(applied).toEqual({ ok: false, error: INACTIVE_CODE_ERROR });
    expect(INACTIVE_CODE_ERROR).toBe('This code is not active.');
  });

  it('PayPal breakdown sums to amount.value for both discounted carts', { timeout: 120_000 }, async () => {
    clearPayPalTokenCache();
    const fetchMock = vi.fn<typeof fetch>();
    let created = 0;
    fetchMock.mockImplementation(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.endsWith('/v1/oauth2/token')) {
        return jsonResponse({ access_token: 'tok', expires_in: 3200 });
      }
      created += 1;
      return jsonResponse({
        id: created === 1 ? 'PP-D1' : 'PP-D2',
        links: [{ rel: 'payer-action', href: 'https://paypal.test/go' }],
      });
    });
    const provider = createPayPalProvider(db, {
      clientId: 'discount-client',
      secret: 'discount-secret',
      env: 'sandbox',
      storeName: 'GFG',
      returnUrl: 'https://shop.example/hooks/paypal/return',
      fetch: fetchMock,
    });

    const free: CreateCheckoutParams = {
      lineItems: [
        { name: 'Lifting Belt', amountCents: 4346, currency: 'usd', quantity: 2, sku: 'BELT-1' },
        { name: 'Wrist Wraps', amountCents: 2578, currency: 'usd', quantity: 1, sku: 'WRAP-1' },
      ],
      successUrl: 'https://shop.example/order/ok',
      cancelUrl: 'https://shop.example/cart',
      metadata: { public_id: 'ord_disc000001', reservation_id: 'ord_disc000001' },
      orderItemsJson: JSON.stringify([{ id: 1, q: 2, n: 'Lifting Belt', p: 4346 }]),
      discountCents: 1127,
      selectedShipping: {
        label: 'Free shipping',
        amountCents: 0,
        weightGrams: null,
        deliveryMethod: 'shipping',
        address: ADDRESS,
        email: 'new@example.com',
      },
    };
    const standard: CreateCheckoutParams = {
      lineItems: [{ name: 'Jump Rope', amountCents: 8000, currency: 'usd', quantity: 1 }],
      successUrl: 'https://shop.example/order/ok',
      cancelUrl: 'https://shop.example/cart',
      metadata: { public_id: 'ord_disc000002', reservation_id: 'ord_disc000002' },
      orderItemsJson: JSON.stringify([{ id: 2, q: 1, n: 'Jump Rope', p: 8000 }]),
      discountCents: 800,
      selectedShipping: {
        label: 'Standard',
        amountCents: 500,
        weightGrams: null,
        deliveryMethod: 'shipping',
        address: ADDRESS,
        email: 'new@example.com',
      },
    };

    await provider.createCheckout(free);
    await provider.createCheckout(standard);

    const freeCall = fetchMock.mock.calls.find((call) => String(call[0]).endsWith('/v2/checkout/orders'));
    const standardCall = fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/v2/checkout/orders'))[1];
    const freeAmount = purchaseAmount(freeCall?.[1]);
    const standardAmount = purchaseAmount(standardCall?.[1]);
    expect(freeAmount?.value).toBe('101.43');
    expect(freeAmount?.breakdown).toEqual({
      item_total: { currency_code: 'USD', value: '112.70' },
      shipping: { currency_code: 'USD', value: '0.00' },
      discount: { currency_code: 'USD', value: '11.27' },
      tax_total: { currency_code: 'USD', value: '0.00' },
    });
    expect(standardAmount?.value).toBe('77.00');
    expect(standardAmount?.breakdown).toEqual({
      item_total: { currency_code: 'USD', value: '80.00' },
      shipping: { currency_code: 'USD', value: '5.00' },
      discount: { currency_code: 'USD', value: '8.00' },
      tax_total: { currency_code: 'USD', value: '0.00' },
    });
    expect(freeAmount && breakdownSums(freeAmount)).toBe(true);
    expect(standardAmount && breakdownSums(standardAmount)).toBe(true);

    const pending = await getPendingByHash(db, 'PP-D1');
    if (!pending) throw new Error('missing pending PayPal row');
    expect(pending.amount_total_cents).toBe(10143);
    expect(pendingToPaidOrder(pending).discountCents).toBe(1127);
  });
});

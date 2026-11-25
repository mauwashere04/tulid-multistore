import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { recordPaidOrder } from '../orders/db';
import { getGuestAccess } from '../orders/guestAccess';
import type { CheckoutLineItem, CreateCheckoutParams } from './provider';
import {
  clearPayPalTokenCache,
  createPayPalProvider,
  payPalBaseUrl,
  settlePayPalReturn,
  type PayPalConfig,
} from './paypal';

const CLIENT = 'client';
const SECRET = 'secret';
const RETURN_URL = 'https://shop.example/hooks/paypal/return';
const ORIGIN = 'https://shop.example';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function headerValue(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

function capturedBody(orderId: string, captureId: string, value: string) {
  return {
    id: orderId,
    status: 'COMPLETED',
    purchase_units: [
      {
        payments: {
          captures: [
            {
              id: captureId,
              status: 'COMPLETED',
              amount: { currency_code: 'USD', value },
            },
          ],
        },
      },
    ],
  };
}

const selectedShipping: NonNullable<CreateCheckoutParams['selectedShipping']> = {
  label: 'Free US shipping',
  amountCents: 0,
  weightGrams: 1200,
  deliveryMethod: 'shipping',
  email: 'alex@example.com',
  address: {
    name: 'Alex Rivera',
    line1: '100 Main St',
    line2: null,
    city: 'Miami',
    state: 'FL',
    postal: '33101',
    country: 'US',
  },
};

const beltAndWraps: CheckoutLineItem[] = [
  { name: 'Lifting Belt', amountCents: 4346, currency: 'usd', quantity: 2, sku: 'BELT-1' },
  { name: 'Wrist Wraps', amountCents: 2578, currency: 'usd', quantity: 1, sku: 'WRAP-1' },
];

describe('PayPal Orders v2', () => {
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
    clearPayPalTokenCache();
    await db.prepare('DELETE FROM order_notifications WHERE tenant_id = :tenant').run();
    await db.prepare('DELETE FROM order_items WHERE tenant_id = :tenant').run();
    await db.prepare('DELETE FROM order_inventory_exceptions WHERE tenant_id = :tenant').run();
    await db.prepare('DELETE FROM orders WHERE tenant_id = :tenant').run();
    await db.prepare('DELETE FROM pending_payments WHERE tenant_id = :tenant').run();
    await db.prepare('DELETE FROM order_guest_access WHERE tenant_id = :tenant').run();
    await db.prepare('DELETE FROM products WHERE tenant_id = :tenant').run();
  });

  it('T1 payPalBaseUrl selects sandbox or live', () => {
    expect(payPalBaseUrl('sandbox')).toBe('https://api-m.sandbox.paypal.com');
    expect(payPalBaseUrl('live')).toBe('https://api-m.paypal.com');
  });

  it('T2 createCheckout sends the Orders v2 payload and stores pending_payments', { timeout: 120_000 }, async () => {
    const beltId = await insertProduct(db, 'Lifting Belt', 'lifting-belt', 4346);
    const wrapId = await insertProduct(db, 'Wrist Wraps', 'wrist-wraps', 2578);
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/oauth2/token')) {
        return jsonResponse({ access_token: 'tok-1', expires_in: 32400 });
      }
      return jsonResponse({
        id: 'PP-ORDER-1',
        status: 'CREATED',
        links: [{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=PP-ORDER-1' }],
      });
    });
    const provider = createPayPalProvider(db, config(mockFetch));
    const result = await provider.createCheckout({
      lineItems: beltAndWraps,
      successUrl: 'https://shop.example/order/ok',
      cancelUrl: 'https://shop.example/checkout?cancelled=1',
      metadata: { public_id: 'ord_test000001', reservation_id: 'ord_test000001' },
      orderItemsJson: JSON.stringify([
        { id: beltId, q: 2, n: 'Lifting Belt', p: 4346 },
        { id: wrapId, q: 1, n: 'Wrist Wraps', p: 2578 },
      ]),
      selectedShipping,
    });

    expect(result.url).toBe('https://www.sandbox.paypal.com/checkoutnow?token=PP-ORDER-1');
    expect(String(mockFetch.mock.calls[1]?.[0])).toBe('https://api-m.sandbox.paypal.com/v2/checkout/orders');
    expect(headerValue(mockFetch.mock.calls[1]?.[1], 'PayPal-Request-Id')).toBe('create-ord_test000001');
    const raw = mockFetch.mock.calls[1]?.[1]?.body;
    const parsed: unknown = JSON.parse(typeof raw === 'string' ? raw : '');
    if (!isRecord(parsed)) throw new Error('create body was not an object');
    expect(parsed.intent).toBe('CAPTURE');
    const units = parsed.purchase_units;
    if (!Array.isArray(units) || !isRecord(units[0])) throw new Error('missing purchase unit');
    const unit = units[0];
    expect(unit.reference_id).toBe('ord_test000001');
    expect(unit.custom_id).toBe('ord_test000001');
    expect(unit.amount).toEqual({
      currency_code: 'USD',
      value: '112.70',
      breakdown: {
        item_total: { currency_code: 'USD', value: '112.70' },
        shipping: { currency_code: 'USD', value: '0.00' },
        discount: { currency_code: 'USD', value: '0.00' },
        tax_total: { currency_code: 'USD', value: '0.00' },
      },
    });
    expect(unit.items).toEqual([
      {
        name: 'Lifting Belt',
        unit_amount: { currency_code: 'USD', value: '43.46' },
        quantity: '2',
        sku: 'BELT-1',
      },
      {
        name: 'Wrist Wraps',
        unit_amount: { currency_code: 'USD', value: '25.78' },
        quantity: '1',
        sku: 'WRAP-1',
      },
    ]);
    if (!isRecord(parsed.payment_source) || !isRecord(parsed.payment_source.paypal)) {
      throw new Error('missing payment source');
    }
    const experience = parsed.payment_source.paypal.experience_context;
    if (!isRecord(experience)) throw new Error('missing experience context');
    expect(experience.user_action).toBe('PAY_NOW');
    expect(experience.shipping_preference).toBe('SET_PROVIDED_ADDRESS');
    expect(experience.cancel_url).toBe('https://shop.example/checkout?cancelled=1');

    const pending = await db
      .prepare(
        `SELECT payment_hash, backend, amount_total_cents, currency
           FROM pending_payments WHERE tenant_id = :tenant AND payment_hash = ?`,
      )
      .bind('PP-ORDER-1')
      .first<{
        payment_hash: string;
        backend: string;
        amount_total_cents: number;
        currency: string;
      }>();
    expect(pending).toEqual({
      payment_hash: 'PP-ORDER-1',
      backend: 'paypal',
      amount_total_cents: 11270,
      currency: 'usd',
    });
  });

  it('T3 caches the OAuth token and uses the live base URL', { timeout: 120_000 }, async () => {
    let orders = 0;
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/oauth2/token')) return jsonResponse({ access_token: 'tok-live', expires_in: 32400 });
      orders += 1;
      const id = `PP-LIVE-${orders}`;
      return jsonResponse({
        id,
        status: 'CREATED',
        links: [{ rel: 'payer-action', href: `https://www.paypal.com/checkoutnow?token=${id}` }],
      });
    });
    const provider = createPayPalProvider(
      db,
      config(mockFetch, { clientId: 'live-client', secret: 'live-secret', env: 'live' }),
    );
    await provider.createCheckout({
      lineItems: [{ name: 'Belt', amountCents: 1000, currency: 'usd', quantity: 1 }],
      successUrl: `${ORIGIN}/ok`,
      cancelUrl: `${ORIGIN}/cancel`,
      metadata: { public_id: 'ord_live000001' },
    });
    await provider.createCheckout({
      lineItems: [{ name: 'Belt', amountCents: 1000, currency: 'usd', quantity: 1 }],
      successUrl: `${ORIGIN}/ok`,
      cancelUrl: `${ORIGIN}/cancel`,
      metadata: { public_id: 'ord_live000002' },
    });

    expect(mockFetch).toHaveBeenCalledTimes(3);
    const urls = mockFetch.mock.calls.map((call) => String(call[0]));
    expect(urls.filter((url) => url === 'https://api-m.paypal.com/v1/oauth2/token')).toHaveLength(1);
    expect(urls.filter((url) => url === 'https://api-m.paypal.com/v2/checkout/orders')).toHaveLength(2);
    expect(headerValue(mockFetch.mock.calls[0]?.[1], 'authorization')).toBe(
      `Basic ${btoa('live-client:live-secret')}`,
    );
  });

  it('T4 settlePayPalReturn records one order and is idempotent', { timeout: 120_000 }, async () => {
    await insertProduct(db, 'Lifting Belt', 'lifting-belt', 4346);
    await insertProduct(db, 'Wrist Wraps', 'wrist-wraps', 2578);
    await seedGuest(db, 'ord_test000001', 'otk_testguest01');
    await seedPending(db, 'ord_test000001', 'PP-ORDER-1', 11270);
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/oauth2/token')) return jsonResponse({ access_token: 'tok-1', expires_in: 32400 });
      return jsonResponse(capturedBody('PP-ORDER-1', 'CAP-1', '112.70'));
    });

    const first = await settle(db, 'PP-ORDER-1', mockFetch);
    expect(first).toEqual({ status: 303, location: 'https://shop.example/order/otk_testguest01' });
    const captureCall = mockFetch.mock.calls.find((call) => String(call[0]).endsWith('/capture'));
    expect(headerValue(captureCall?.[1], 'PayPal-Request-Id')).toBe('capture-PP-ORDER-1');
    expect(await orderCount(db)).toBe(1);
    const order = await db
      .prepare(
        `SELECT payment_method, provider_session_id, provider_payment_id, amount_total_cents, status
           FROM orders WHERE tenant_id = :tenant`,
      )
      .first<{
        payment_method: string;
        provider_session_id: string;
        provider_payment_id: string;
        amount_total_cents: number;
        status: string;
      }>();
    expect(order).toEqual({
      payment_method: 'paypal',
      provider_session_id: 'PP-ORDER-1',
      provider_payment_id: 'CAP-1',
      amount_total_cents: 11270,
      status: 'paid',
    });

    const second = await settle(db, 'PP-ORDER-1', mockFetch);
    expect(second).toEqual({ status: 303, location: 'https://shop.example/order/otk_testguest01' });
    expect(await orderCount(db)).toBe(1);
  });

  it('T5 ORDER_ALREADY_CAPTURED falls back to GET and records the capture', { timeout: 120_000 }, async () => {
    await insertProduct(db, 'Lifting Belt', 'lifting-belt', 4346);
    await insertProduct(db, 'Wrist Wraps', 'wrist-wraps', 2578);
    await seedGuest(db, 'ord_test000002', 'otk_testguest02');
    await seedPending(db, 'ord_test000002', 'PP-ORDER-2', 11270);
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/oauth2/token')) return jsonResponse({ access_token: 'tok-1', expires_in: 32400 });
      if (url.endsWith('/capture')) {
        return jsonResponse(
          { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] },
          422,
        );
      }
      return jsonResponse(capturedBody('PP-ORDER-2', 'CAP-2', '112.70'));
    });

    const result = await settle(db, 'PP-ORDER-2', mockFetch);
    expect(result.status).toBe(303);
    expect(await orderCount(db)).toBe(1);
    const order = await db
      .prepare('SELECT provider_payment_id FROM orders WHERE tenant_id = :tenant')
      .first<{ provider_payment_id: string }>();
    expect(order?.provider_payment_id).toBe('CAP-2');
  });

  it('T6 a capture amount mismatch records nothing and returns 409', { timeout: 120_000 }, async () => {
    await seedPending(db, 'ord_test000003', 'PP-ORDER-3', 11270);
    const mockFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/oauth2/token')) return jsonResponse({ access_token: 'tok-1', expires_in: 32400 });
      return jsonResponse(capturedBody('PP-ORDER-3', 'CAP-3', '112.69'));
    });

    const result = await settle(db, 'PP-ORDER-3', mockFetch);
    expect(result).toMatchObject({ status: 409, publicId: 'ord_test000003' });
    expect(await orderCount(db)).toBe(0);
  });
});

function config(fetchImpl: typeof fetch, overrides: Partial<PayPalConfig> = {}): PayPalConfig {
  return {
    clientId: CLIENT,
    secret: SECRET,
    env: 'sandbox',
    returnUrl: RETURN_URL,
    fetch: fetchImpl,
    ...overrides,
  };
}

async function insertProduct(db: TenantDb, name: string, slug: string, priceCents: number): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO products (tenant_id, name, slug, price_cents, currency, stock, active)
       VALUES (:tenant, ?, ?, ?, 'usd', 20, 1)
       RETURNING id`,
    )
    .bind(name, slug, priceCents)
    .first<{ id: number }>();
  if (!row) throw new Error(`product ${slug} was not inserted`);
  return row.id;
}

async function seedGuest(db: TenantDb, publicId: string, token: string): Promise<void> {
  await db
    .prepare(
      'INSERT INTO order_guest_access (tenant_id, order_public_id, access_token) VALUES (:tenant, ?, ?)',
    )
    .bind(publicId, token)
    .run();
}

async function seedPending(db: TenantDb, publicId: string, hash: string, cents: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO pending_payments
         (tenant_id, public_id, payment_hash, backend, amount_total_cents, currency, reservation_id)
       VALUES (:tenant, ?, ?, 'paypal', ?, 'usd', NULL)`,
    )
    .bind(publicId, hash, cents)
    .run();
}

async function orderCount(db: TenantDb): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM orders WHERE tenant_id = :tenant')
    .first<{ n: number }>();
  return row?.n ?? 0;
}

function settle(db: TenantDb, token: string, fetchImpl: typeof fetch) {
  return settlePayPalReturn(db, {
    token,
    config: config(fetchImpl),
    origin: ORIGIN,
    recordOrder: async (result) => {
      if (result.order) await recordPaidOrder(db, result.order);
    },
    guestToken: async (publicId) => (await getGuestAccess(db, publicId))?.access_token ?? null,
  });
}

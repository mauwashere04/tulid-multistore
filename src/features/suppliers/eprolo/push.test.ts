import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../../test/helpers/pool-db';
import { TenantDb } from '../../tenant/tenantDb';
import { setSetting } from '../../settings/db';
import type { EproloNewOrder, EproloOrder } from './client';
import { pushOrderToEprolo, NOT_CONNECTED_ERROR } from './push';
import { autoPushPaidOrder, pushOrderNow } from './runtime';
import { getSupplierOrder, replaceProductLinks } from './store';

const ADDRESS = JSON.stringify({ name: 'Alex Rivera', line1: '100 Main St', city: 'Miami', state: 'FL', postal: '33101', country: 'US' });

let pool: { d1: D1Database; dispose(): Promise<void> };
let db: TenantDb;
let seq = 0;

async function seedProduct(linked: boolean): Promise<number> {
  seq++;
  const row = await db
    .prepare(
      `INSERT INTO products (tenant_id, name, slug, price_cents, currency, stock, active)
       VALUES (:tenant, ?, ?, 2500, 'usd', 10, 1) RETURNING id`,
    )
    .bind(`Product ${seq}`, `product-${seq}`)
    .first<{ id: number }>();
  if (!row) throw new Error('product not inserted');
  if (linked) {
    await replaceProductLinks(db, row.id, [
      { productId: row.id, variantId: 0, externalProductId: `P${seq}`, externalVariantId: `V${seq}`, externalSku: null, costCents: 900 },
    ]);
  }
  return row.id;
}

async function seedOrder(opts: { method?: string; status?: string; linked?: boolean } = {}): Promise<number> {
  const productId = await seedProduct(opts.linked ?? true);
  seq++;
  const order = await db
    .prepare(
      `INSERT INTO orders (tenant_id, provider_session_id, email, amount_total_cents, currency, status, public_id, ship_address, payment_method)
       VALUES (:tenant, ?, 'alex@example.com', 2500, 'usd', ?, ?, ?, ?) RETURNING id`,
    )
    .bind(`sess_${seq}`, opts.status ?? 'paid', `ord_test${seq}`, ADDRESS, opts.method ?? 'paypal')
    .first<{ id: number }>();
  if (!order) throw new Error('order not inserted');
  await db
    .prepare(
      `INSERT INTO order_items (tenant_id, order_id, product_id, name, price_cents, quantity)
       VALUES (:tenant, ?, ?, 'Belt', 2500, 2)`,
    )
    .bind(order.id, productId)
    .run();
  return order.id;
}

function fakeClient(impl: (order: EproloNewOrder) => Promise<EproloOrder>) {
  const createOrder = vi.fn(impl);
  return { client: { createOrder }, createOrder };
}

const orderNumber = () => '1001';

beforeAll(async () => {
  pool = await openPoolDb();
  db = new TenantDb(pool.d1, 'alpha');
}, 120_000);

afterAll(async () => {
  await pool?.dispose();
});

describe('pushOrderToEprolo', () => {
  it('pushes a paid, linked order once and records the EPROLO order code', async () => {
    const id = await seedOrder();
    const { client, createOrder } = fakeClient(async (o) => ({ order_id: o.order_id, orderid: '9200522' }));
    const first = await pushOrderToEprolo({ db, client, orderNumber }, id);
    expect(first).toEqual({ status: 'pushed', externalOrderId: '9200522' });
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(createOrder.mock.calls[0]?.[0]).toMatchObject({
      order_id: `ord_test${seq}`,
      order_number: '1001',
      orderItemlist: [{ quantity: 2 }],
    });
    const row = await getSupplierOrder(db, id);
    expect(row).toMatchObject({ status: 'pushed', external_order_id: '9200522', attempts: 1, last_error: null });
  });

  it('never pushes the same order twice, even when called concurrently', async () => {
    const id = await seedOrder();
    const { client, createOrder } = fakeClient(async (o) => ({ order_id: o.order_id, orderid: 'X1' }));
    const results = await Promise.all([
      pushOrderToEprolo({ db, client, orderNumber }, id),
      pushOrderToEprolo({ db, client, orderNumber }, id),
    ]);
    const again = await pushOrderToEprolo({ db, client, orderNumber }, id);
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.status === 'pushed')).toHaveLength(1);
    expect(again).toEqual({ status: 'skipped', reason: 'already' });
  });

  it('never pushes demo orders, and never claims them', async () => {
    const id = await seedOrder({ method: 'demo' });
    const { client, createOrder } = fakeClient(async (o) => ({ order_id: o.order_id }));
    expect(await pushOrderToEprolo({ db, client, orderNumber }, id)).toEqual({ status: 'skipped', reason: 'demo' });
    expect(createOrder).not.toHaveBeenCalled();
    expect(await getSupplierOrder(db, id)).toBeNull();
  });

  it('skips unpaid and unlinked orders without a supplier row', async () => {
    const { client, createOrder } = fakeClient(async (o) => ({ order_id: o.order_id }));
    const unpaid = await seedOrder({ status: 'pending' });
    const unlinked = await seedOrder({ linked: false });
    expect(await pushOrderToEprolo({ db, client, orderNumber }, unpaid)).toEqual({ status: 'skipped', reason: 'not_paid' });
    expect(await pushOrderToEprolo({ db, client, orderNumber }, unlinked)).toEqual({ status: 'skipped', reason: 'not_linked' });
    expect(createOrder).not.toHaveBeenCalled();
    expect(await getSupplierOrder(db, unlinked)).toBeNull();
  });

  it('records an EPROLO failure in last_error, then a retry can succeed', async () => {
    const id = await seedOrder();
    const failing = fakeClient(async () => {
      throw new Error('EPROLO error 2001: insufficient balance');
    });
    expect(await pushOrderToEprolo({ db, client: failing.client, orderNumber }, id)).toEqual({
      status: 'failed',
      error: 'EPROLO error 2001: insufficient balance',
    });
    expect(await getSupplierOrder(db, id)).toMatchObject({ status: 'failed', last_error: 'EPROLO error 2001: insufficient balance' });

    const working = fakeClient(async (o) => ({ order_id: o.order_id, orderid: 'R2' }));
    expect(await pushOrderToEprolo({ db, client: working.client, orderNumber }, id)).toEqual({ status: 'pushed', externalOrderId: 'R2' });
    expect(await getSupplierOrder(db, id)).toMatchObject({ status: 'pushed', attempts: 2, last_error: null });
  });

  it('records "not connected" when there is no client', async () => {
    const id = await seedOrder();
    expect(await pushOrderToEprolo({ db, client: null, orderNumber }, id)).toEqual({ status: 'failed', error: NOT_CONNECTED_ERROR });
  });
});

describe('autoPushPaidOrder (the payment-webhook hook)', () => {
  beforeEach(async () => {
    await setSetting(db, 'eprolo_enabled', '1');
    await setSetting(db, 'eprolo_auto_push', '1');
    await setSetting(db, 'eprolo_mode', null);
  });

  it('does nothing while auto-push is off', async () => {
    await setSetting(db, 'eprolo_auto_push', null);
    const fetchMock = vi.fn<typeof fetch>();
    const id = await seedOrder();
    expect(await autoPushPaidOrder(db, id, 'paypal', (i, init) => fetchMock(i, init))).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never pushes a demo order, even with auto-push on', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const id = await seedOrder({ method: 'demo' });
    expect(await autoPushPaidOrder(db, id, 'demo', (i, init) => fetchMock(i, init))).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('resolves (never rejects) when EPROLO is unreachable, and stores the error', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    const id = await seedOrder();
    const outcome = await autoPushPaidOrder(db, id, 'paypal', (i, init) => fetchMock(i, init));
    expect(outcome).toEqual({ status: 'failed', error: 'EPROLO could not be reached.' });
    expect(await getSupplierOrder(db, id)).toMatchObject({ status: 'failed', last_error: 'EPROLO could not be reached.' });
    errors.mockRestore();
  });

  it('pushes in sandbox with the test keys through the signed client', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ code: '0', msg: 'ok', data: { orderid: 'SBX1' } }), { status: 200 }));
    const id = await seedOrder();
    expect(await autoPushPaidOrder(db, id, 'stripe', (i, init) => fetchMock(i, init))).toEqual({ status: 'pushed', externalOrderId: 'SBX1' });
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('apiKey')).toBe('TEST_8888888_Key');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/add_order.html');
  });

  it('Retry push (pushOrderNow) re-sends a failed order', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const id = await seedOrder();
    await autoPushPaidOrder(db, id, 'paypal', vi.fn<typeof fetch>().mockRejectedValue(new TypeError('down')));
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ code: '0', msg: 'ok', data: { orderid: 'R9' } }), { status: 200 }));
    expect(await pushOrderNow(db, id, (i, init) => fetchMock(i, init))).toEqual({ status: 'pushed', externalOrderId: 'R9' });
    errors.mockRestore();
  });
});

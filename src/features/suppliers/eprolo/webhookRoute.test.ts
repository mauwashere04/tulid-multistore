import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { env } from 'cloudflare:workers';
import { openPoolDb } from '../../../../test/helpers/pool-db';
import { TenantDb } from '../../tenant/tenantDb';
import { md5 } from './md5';

// The real route (/hooks/eprolo -> pages/api/webhook/eprolo.ts) over a real pooled D1. Only the request-scoped tenant
// and the email transport are stubbed; queueing the shipped notification stays real, so "one email" is a DB fact.
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../tenant/context', () => ({
  tenantDb: () => state.db,
  currentTenant: () => ({ slug: 'alpha' }),
}));
vi.mock('../../tenant/storeUrl', () => ({ storeBaseUrl: () => 'https://shop.example' }));
const { deliver } = vi.hoisted(() => ({ deliver: vi.fn(async () => {}) }));
vi.mock('../../email/outbox', () => ({ deliverOrderNotifications: deliver }));

const { POST } = await import('../../../pages/api/webhook/eprolo');
const { setSecret } = await import('../../secrets/store');
const { claimSupplierOrder, getSupplierOrder, markSupplierOrderPushed } = await import('./store');
const { getOrder } = await import('../../orders/db');

const SIGN_KEY = 'b2c1f0e9d8';
let pool: { d1: D1Database; dispose(): Promise<void> };
let db: TenantDb;
let seq = 0;

async function seedPushedOrder(push = true): Promise<{ id: number; publicId: string }> {
  seq++;
  const publicId = `ord_hook${seq}`;
  const row = await db
    .prepare(
      `INSERT INTO orders (tenant_id, provider_session_id, email, amount_total_cents, currency, status, public_id, payment_method)
       VALUES (:tenant, ?, 'alex@example.com', 2500, 'usd', 'paid', ?, 'paypal') RETURNING id`,
    )
    .bind(`hook_${seq}`, publicId)
    .first<{ id: number }>();
  if (!row) throw new Error('order not inserted');
  if (push) {
    await claimSupplierOrder(db, row.id);
    await markSupplierOrderPushed(db, row.id, `EP${seq}`);
  }
  return { id: row.id, publicId };
}

function hook(body: string, signature: string | null = md5(body + SIGN_KEY)): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (signature) headers.md5sign = signature;
  const request = new Request('https://shop.example/hooks/eprolo', { method: 'POST', body, headers });
  return Promise.resolve(POST({ request, locals: {} } as never));
}

async function shippedNotifications(orderId: number): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM order_notifications WHERE tenant_id = :tenant AND order_id = ? AND kind = 'order-shipped'`)
    .bind(orderId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

beforeAll(async () => {
  pool = await openPoolDb();
  db = new TenantDb(pool.d1, 'alpha');
  state.db = db;
  env.SECRETS_KEK = 'unit-test-kek';
  await setSecret(db, 'eprolo_webhook_sign_key', SIGN_KEY);
}, 120_000);

afterAll(async () => {
  delete env.SECRETS_KEK;
  await pool?.dispose();
});

describe('/hooks/eprolo', () => {
  it('applies tracking, fulfils the order and answers EPROLO’s success envelope', async () => {
    const { id, publicId } = await seedPushedOrder();
    const body = JSON.stringify([
      {
        order_id: publicId,
        line_items_ids: '1',
        tracking_number: '1Z999AA10123456784',
        tracking_company: 'UPS',
        tracking_channel: 'UPS Ground',
        tracking_url: 'https://www.ups.com/track?tracknum=1Z999AA10123456784',
        stock_status: 1,
        createtime: '2026-12-28 10:00:00',
      },
    ]);
    const res = await hook(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: '0', msg: 'success' });

    const order = await getOrder(db, id);
    expect(order).toMatchObject({ fulfillment_status: 'fulfilled', tracking_number: '1Z999AA10123456784', tracking_carrier: 'ups' });
    expect(await getSupplierOrder(db, id)).toMatchObject({ status: 'shipped', tracking_company: 'UPS' });
    expect(await shippedNotifications(id)).toBe(1);
  });

  it('is idempotent: a re-delivered push changes nothing and sends no second email', async () => {
    const { id, publicId } = await seedPushedOrder();
    const body = JSON.stringify([{ order_id: publicId, tracking_number: '9400111899223', tracking_company: 'USPS' }]);
    deliver.mockClear();
    expect((await hook(body)).status).toBe(200);
    expect((await hook(body)).status).toBe(200);
    expect((await hook(body)).status).toBe(200);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(await shippedNotifications(id)).toBe(1);
    expect(await getSupplierOrder(db, id)).toMatchObject({ status: 'shipped', tracking_number: '9400111899223' });
  });

  it('rejects a bad signature without touching the order', async () => {
    const { id, publicId } = await seedPushedOrder();
    const body = JSON.stringify([{ order_id: publicId, tracking_number: 'T1' }]);
    const res = await hook(body, md5(body + 'wrong-key'));
    expect(res.status).toBe(401);
    expect((await getOrder(db, id))?.fulfillment_status).toBe('unfulfilled');
    expect((await hook(body, null)).status).toBe(401);
  });

  it('ignores orders this store never pushed, and unknown orders', async () => {
    const { id, publicId } = await seedPushedOrder(false);
    const body = JSON.stringify([
      { order_id: publicId, tracking_number: 'T2' },
      { order_id: 'ord_does_not_exist', tracking_number: 'T3' },
      { order_id: publicId },
    ]);
    const res = await hook(body);
    expect(res.status).toBe(200);
    expect((await getOrder(db, id))?.fulfillment_status).toBe('unfulfilled');
    expect(await shippedNotifications(id)).toBe(0);
  });

  it('answers 400 to a signed body that is not JSON', async () => {
    expect((await hook('not json')).status).toBe(400);
  });
});

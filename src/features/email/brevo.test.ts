import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { dispatch, dueJobs, validateJobs } from '../cron/dispatcher';
import { PlatformDb, TenantDb } from '../tenant/tenantDb';
import { BREVO_ENDPOINT, createBrevoEmail } from './brevo';
import { BREVO_DAILY_CAP, EmailCapReachedError, sentToday, takeSendSlot, withDailyCap } from './dailyCap';
import type { EmailMessage } from './provider';
import { createEmailOutboxJob, drainEmailQueue, EMAIL_OUTBOX_JOB, withOverflowQueue } from './queue';
import { createSmtpEmail } from './smtp';

/**
 * The platform email account over a real local D1 (real pooled migrations) with fetch mocked: the Brevo request, the
 * daily cap, the overflow queue in the store's outbox, and the cron job that drains it.
 */
let d1: D1Database;
let dispose: () => Promise<void>;
let platform: PlatformDb;

const fetchMock = vi.fn();
const ok = () => new Response(JSON.stringify({ messageId: '<id@brevo>' }), { status: 201 });

const message = (n: number): EmailMessage => ({
  to: `buyer${n}@example.com`,
  subject: `Order #${n}`,
  html: `<p>Order ${n}</p>`,
  text: `Order ${n}`,
});

const brevo = () => createBrevoEmail('test-api-key', { email: 'hello@storepier.example', name: 'Acme Mugs via Storepier', replyTo: 'owner@acme.example' });

beforeAll(async () => {
  ({ d1, dispose } = await openPoolDb());
  platform = new PlatformDb(d1);
});

afterAll(async () => {
  await dispose?.();
});

beforeEach(async () => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => ok());
  vi.stubGlobal('fetch', fetchMock);
  await d1.prepare('DELETE FROM email_daily_sends').run();
  await d1.prepare('DELETE FROM outbox').run();
});

afterEach(() => vi.unstubAllGlobals());

const pendingRows = async (tenantId: string) =>
  (
    await d1
      .prepare("SELECT delivery_state, attempts, payload FROM outbox WHERE tenant_id = ?1 AND type = 'email.send' ORDER BY created_at, rowid")
      .bind(tenantId)
      .all<{ delivery_state: string; attempts: number; payload: string }>()
  ).results ?? [];

describe('Brevo adapter', () => {
  it('posts the message to the transactional API with the platform sender and the store Reply-To', async () => {
    await brevo().send(message(1));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(BREVO_ENDPOINT);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['api-key']).toBe('test-api-key');
    expect(JSON.parse(String(init.body))).toEqual({
      sender: { email: 'hello@storepier.example', name: 'Acme Mugs via Storepier' },
      to: [{ email: 'buyer1@example.com' }],
      subject: 'Order #1',
      htmlContent: '<p>Order 1</p>',
      textContent: 'Order 1',
      replyTo: { email: 'owner@acme.example' },
    });
  });

  it('throws when Brevo rejects the send', async () => {
    fetchMock.mockImplementation(async () => new Response('{"code":"unauthorized"}', { status: 401 }));
    await expect(brevo().send(message(1))).rejects.toThrow(/Brevo send failed \(401\)/);
  });

  it('the SMTP adapter is a stub that fails loudly', async () => {
    const smtp = createSmtpEmail({ host: 'smtp.gmail.com', port: 465, username: 'u', password: 'p', from: { email: 'u@gmail.com', name: 'U' } });
    await expect(smtp.send(message(1))).rejects.toThrow(/not implemented/);
  });
});

describe('daily cap', () => {
  it('is 250 a day, under the 300 Brevo allows', () => {
    expect(BREVO_DAILY_CAP).toBe(250);
  });

  it('sends up to the cap, then stops calling Brevo', async () => {
    const capped = withDailyCap(brevo(), platform, 3);
    for (let n = 1; n <= 3; n++) await capped.send(message(n));
    await expect(capped.send(message(4))).rejects.toBeInstanceOf(EmailCapReachedError);
    await expect(capped.send(message(5))).rejects.toBeInstanceOf(EmailCapReachedError);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await sentToday(platform)).toBe(3);
  });

  it('counts per UTC day: a new day starts from zero', async () => {
    const monday = new Date('2026-11-16T23:59:00Z');
    const tuesday = new Date('2026-11-17T00:01:00Z');
    expect(await takeSendSlot(platform, 1, monday)).toBe(true);
    expect(await takeSendSlot(platform, 1, monday)).toBe(false);
    expect(await takeSendSlot(platform, 1, tuesday)).toBe(true);
    expect(await sentToday(platform, monday)).toBe(1);
    expect(await sentToday(platform, tuesday)).toBe(1);
  });

  it('does not let concurrent sends pass the cap', async () => {
    const capped = withDailyCap(brevo(), platform, 5);
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, n) => capped.send(message(n))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(await sentToday(platform)).toBe(5);
  });

  it('a send Brevo rejects gives its slot back', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('down', { status: 503 }));
    const capped = withDailyCap(brevo(), platform, 2);
    await expect(capped.send(message(1))).rejects.toThrow(/503/);
    expect(await sentToday(platform)).toBe(0);
    await capped.send(message(2));
    await capped.send(message(3));
    expect(await sentToday(platform)).toBe(2);
  });
});

describe('overflow: over the cap, the email waits in the store outbox', () => {
  it('queues instead of failing, and keeps each store to its own queue', async () => {
    const acme = new TenantDb(d1, 'acme');
    const beta = new TenantDb(d1, 'beta');
    const capped = withDailyCap(brevo(), platform, 1);

    await withOverflowQueue(capped, acme).send(message(1)); // takes the only slot
    await withOverflowQueue(capped, acme).send(message(2)); // queued
    await withOverflowQueue(capped, beta).send(message(3)); // queued, in beta's outbox

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const acmeRows = await pendingRows('acme');
    expect(acmeRows).toHaveLength(1);
    expect(acmeRows[0].delivery_state).toBe('pending');
    expect(JSON.parse(acmeRows[0].payload)).toEqual(message(2));
    expect(await pendingRows('beta')).toHaveLength(1);
  });

  it('still surfaces a real provider failure', async () => {
    fetchMock.mockImplementation(async () => new Response('bad request', { status: 400 }));
    const acme = new TenantDb(d1, 'acme');
    await expect(withOverflowQueue(withDailyCap(brevo(), platform, 5), acme).send(message(1))).rejects.toThrow(/400/);
    expect(await pendingRows('acme')).toHaveLength(0);
  });

  it('drains oldest first once there is room, and stops again at the cap', async () => {
    const acme = new TenantDb(d1, 'acme');
    const day1 = () => new Date('2026-11-16T12:00:00Z');
    const day2 = () => new Date('2026-11-17T00:02:00Z');

    const today = withDailyCap(brevo(), platform, 1, day1);
    const queued = withOverflowQueue(today, acme);
    for (let n = 1; n <= 4; n++) await queued.send(message(n)); // 1 sent, 3 queued
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Same day: no room, nothing moves.
    expect(await drainEmailQueue(acme, today)).toEqual({ sent: 0, failed: 0, capped: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Next UTC day with a cap of 2: two go out, the third waits.
    const tomorrow = withDailyCap(brevo(), platform, 2, day2);
    expect(await drainEmailQueue(acme, tomorrow)).toEqual({ sent: 2, failed: 0, capped: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const sentTo = fetchMock.mock.calls.slice(1).map(([, init]) => JSON.parse(String((init as RequestInit).body)).to[0].email);
    expect(sentTo).toEqual(['buyer2@example.com', 'buyer3@example.com']);

    const rows = await pendingRows('acme');
    expect(rows.map((r) => r.delivery_state)).toEqual(['delivered', 'delivered', 'pending']);
  });

  it('gives up on a message after repeated provider failures, without blocking the rest', async () => {
    const acme = new TenantDb(d1, 'acme');
    const full = withDailyCap(brevo(), platform, 0);
    await withOverflowQueue(full, acme).send(message(1));

    fetchMock.mockImplementation(async () => new Response('rejected', { status: 400 }));
    const roomy = withDailyCap(brevo(), platform, 100);
    for (let pass = 1; pass <= 5; pass++) {
      expect(await drainEmailQueue(acme, roomy)).toEqual({ sent: 0, failed: 1, capped: false });
    }
    const [row] = await pendingRows('acme');
    expect(row).toMatchObject({ delivery_state: 'failed', attempts: 5 });
    // Failed sends did not use up the day.
    expect(await sentToday(platform)).toBe(0);
    expect(await drainEmailQueue(acme, roomy)).toEqual({ sent: 0, failed: 0, capped: false });
  });
});

describe('the email-outbox cron job', () => {
  const TICK = 2 * 60_000;

  it('is a valid dispatcher job that runs on every 2-minute tick', () => {
    const job = createEmailOutboxJob({ tenants: async () => [], drain: async () => ({ sent: 0, failed: 0, capped: false }) });
    expect(job.name).toBe(EMAIL_OUTBOX_JOB);
    expect(() => validateJobs([job])).not.toThrow();
    for (const tick of [0, 1, 2, 7]) expect(dueJobs([job], tick * TICK)).toEqual([job]);
  });

  it('sends each store its queued email through the dispatcher', async () => {
    const stores = { acme: new TenantDb(d1, 'acme'), beta: new TenantDb(d1, 'beta') };
    const full = withDailyCap(brevo(), platform, 0);
    await withOverflowQueue(full, stores.acme).send(message(1));
    await withOverflowQueue(full, stores.beta).send(message(2));
    expect(fetchMock).not.toHaveBeenCalled();

    const roomy = withDailyCap(brevo(), platform, 100);
    const job = createEmailOutboxJob<keyof typeof stores>({
      tenants: async () => ['acme', 'beta'],
      drain: (id) => drainEmailQueue(stores[id], roomy),
    });
    const outcomes = await dispatch([job], 10 * TICK);

    expect(outcomes).toMatchObject([{ name: EMAIL_OUTBOX_JOB, ok: true }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await pendingRows('acme'))[0].delivery_state).toBe('delivered');
    expect((await pendingRows('beta'))[0].delivery_state).toBe('delivered');
  });

  it('stops the pass at the cap and survives one store failing', async () => {
    const drained: string[] = [];
    const job = createEmailOutboxJob<string>({
      tenants: async () => ['broken', 'capped', 'never'],
      drain: async (id) => {
        drained.push(id);
        if (id === 'broken') throw new Error('database unavailable');
        return { sent: 0, failed: 0, capped: id === 'capped' };
      },
    });
    const outcomes = await dispatch([job], 0);
    expect(outcomes).toMatchObject([{ name: EMAIL_OUTBOX_JOB, ok: true }]);
    expect(drained).toEqual(['broken', 'capped']);
  });
});

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { PlatformDb, TenantDb } from '../tenant/tenantDb';
import {
  EmailBudgetReachedError,
  EmailCapReachedError,
  sentToday,
  storeSentToday,
  withDailyCap,
  type SharedBudget,
} from './dailyCap';
import type { EmailMessage, EmailProvider } from './provider';
import { drainEmailQueue, withOverflowQueue } from './queue';

let d1: D1Database;
let dispose: () => Promise<void>;
let platform: PlatformDb;

const NOW = new Date('2026-11-24T12:00:00.000Z');
const clock = () => NOW;

const message = (n: number, category?: EmailMessage['category']): EmailMessage => ({
  to: `buyer${n}@example.com`,
  subject: `Note ${n}`,
  html: `<p>${n}</p>`,
  text: String(n),
  ...(category ? { category } : {}),
});

const fake = (): EmailProvider & { send: ReturnType<typeof vi.fn> } => ({ send: vi.fn(async () => {}) });

const budget = (tenantId: string, dailyLimit: number, reserve = 50): SharedBudget => ({
  reserve,
  store: { tenantId, dailyLimit },
});

beforeAll(async () => {
  ({ d1, dispose } = await openPoolDb());
  platform = new PlatformDb(d1);
});

afterAll(async () => {
  await dispose?.();
});

beforeEach(async () => {
  await d1.prepare('DELETE FROM email_daily_sends').run();
  await d1.prepare('DELETE FROM outbox').run();
});

afterEach(() => vi.unstubAllGlobals());

describe('shared email budget', () => {
  it('lets order mail ignore the store budget', async () => {
    const provider = fake();
    const capped = withDailyCap(provider, platform, 250, clock, budget('acme', 2));
    for (let n = 1; n <= 5; n++) await capped.send(message(n, 'order'));
    expect(provider.send).toHaveBeenCalledTimes(5);
    expect(await storeSentToday(platform, 'acme', NOW)).toBe(0);
    expect(await sentToday(platform, NOW)).toBe(5);
  });

  it('makes other and customer mail share the store budget', async () => {
    const provider = fake();
    const capped = withDailyCap(provider, platform, 250, clock, budget('acme', 2));
    await capped.send(message(1));
    await capped.send(message(2, 'customer'));
    await expect(capped.send(message(3, 'customer'))).rejects.toBeInstanceOf(EmailBudgetReachedError);
    expect(provider.send).toHaveBeenCalledTimes(2);
    expect(await sentToday(platform, NOW)).toBe(2);
  });

  it('stops customer mail at the reserve and still sends auth and order mail', async () => {
    const provider = fake();
    const capped = withDailyCap(provider, platform, 60, clock, budget('acme', 100, 50));
    for (let n = 1; n <= 10; n++) await capped.send(message(n, 'customer'));
    await expect(capped.send(message(11, 'customer'))).rejects.toSatisfy(
      (error: unknown) => error instanceof EmailCapReachedError && !(error instanceof EmailBudgetReachedError),
    );
    await capped.send(message(12, 'auth'));
    await capped.send(message(13, 'order'));
    expect(provider.send).toHaveBeenCalledTimes(12);
  });

  it('gives each store its own budget', async () => {
    const provider = fake();
    const acme = withDailyCap(provider, platform, 250, clock, budget('acme', 2));
    const beta = withDailyCap(provider, platform, 250, clock, budget('beta', 2));
    await acme.send(message(1));
    await acme.send(message(2));
    await beta.send(message(3));
    await beta.send(message(4));
    await expect(acme.send(message(5))).rejects.toBeInstanceOf(EmailBudgetReachedError);
    await expect(beta.send(message(6))).rejects.toBeInstanceOf(EmailBudgetReachedError);
    expect(provider.send).toHaveBeenCalledTimes(4);
  });

  it('gives both slots back when the provider rejects the send', async () => {
    const provider: EmailProvider = { send: vi.fn(async () => { throw new Error('nope'); }) };
    const capped = withDailyCap(provider, platform, 250, clock, budget('acme', 5));
    await expect(capped.send(message(1, 'customer'))).rejects.toThrow('nope');
    expect(await storeSentToday(platform, 'acme', NOW)).toBe(0);
    expect(await sentToday(platform, NOW)).toBe(0);
  });

  it('keeps the old account-wide cap when no budget is passed', async () => {
    const provider = fake();
    const capped = withDailyCap(provider, platform, 1, clock);
    await capped.send(message(1));
    await expect(capped.send(message(2))).rejects.toBeInstanceOf(EmailCapReachedError);
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it('prunes counters older than 7 days, including per-store rows', async () => {
    await d1.prepare('INSERT INTO email_daily_sends (day, sent) VALUES (?1, 3)').bind('2026-11-16').run();
    await d1.prepare('INSERT INTO email_daily_sends (day, sent) VALUES (?1, 2)').bind('2026-11-16#acme').run();
    await d1.prepare('INSERT INTO email_daily_sends (day, sent) VALUES (?1, 4)').bind('2026-11-18').run();
    const provider = fake();
    await withDailyCap(provider, platform, 250, clock).send(message(1, 'order'));
    const rows = await d1.prepare('SELECT day FROM email_daily_sends ORDER BY day').all<{ day: string }>();
    expect(rows.results?.map((row) => row.day)).toEqual(['2026-11-18', '2026-11-24']);
  });

  it('keeps an order category when a capped send waits in the queue', async () => {
    const blocked = fake();
    const queued = withOverflowQueue(withDailyCap(blocked, platform, 0, clock, budget('acme', 2, 0)), new TenantDb(d1, 'acme'));
    await queued.send(message(1, 'order'));
    expect(blocked.send).not.toHaveBeenCalled();
    const sender = fake();
    await drainEmailQueue(new TenantDb(d1, 'acme'), withDailyCap(sender, platform, 5, clock, budget('acme', 2, 0)));
    expect(sender.send).toHaveBeenCalledWith(expect.objectContaining({ category: 'order' }));
  });
});

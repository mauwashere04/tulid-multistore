import type { PlatformDb } from '../tenant/tenantDb';
import type { EmailProvider } from './provider';

/**
 * The daily cap on the platform's shared email account.
 *
 * Brevo's free tier allows 300 sends a day for the whole account, every store together. Storepier stops at 250, which
 * leaves room for sends Brevo counts that we did not (a retry it accepted twice, a test from its dashboard).
 * The count is one row per UTC day in the platform table email_daily_sends. Taking a slot is a single conditional
 * UPSERT, so two sends racing for the last slot cannot both get it.
 */
export const BREVO_DAILY_CAP = 250;

/** Thrown instead of sending when today's slots are used up. queue.ts turns it into "send it tomorrow". */
export class EmailCapReachedError extends Error {
  constructor(cap: number) {
    super(`Daily email cap reached (${cap} sends). The message was not sent.`);
    this.name = 'EmailCapReachedError';
  }
}

/** The UTC day a send is counted against: YYYY-MM-DD. */
export const utcDay = (now: Date = new Date()): string => now.toISOString().slice(0, 10);

/** Take one of today's slots. False when the cap is reached (nothing is counted). `key` defaults to the UTC day. */
export async function takeSendSlot(db: PlatformDb, cap = BREVO_DAILY_CAP, now: Date = new Date(), key = utcDay(now)): Promise<boolean> {
  if (cap <= 0) return false;
  const result = await db
    .prepare(
      `INSERT INTO email_daily_sends (day, sent) VALUES (?1, 1)
       ON CONFLICT(day) DO UPDATE SET sent = sent + 1 WHERE sent < ?2`,
    )
    .bind(key, cap)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Give a slot back after a send that the provider did not accept. */
export async function releaseSendSlot(db: PlatformDb, now: Date = new Date(), key = utcDay(now)): Promise<void> {
  await db.prepare('UPDATE email_daily_sends SET sent = sent - 1 WHERE day = ?1 AND sent > 0').bind(key).run();
}

/** How many sends have been counted today. */
export async function sentToday(db: PlatformDb, now: Date = new Date()): Promise<number> {
  const row = await db.prepare('SELECT sent FROM email_daily_sends WHERE day = ?1').bind(utcDay(now)).first<{ sent: number }>();
  return row?.sent ?? 0;
}

/** How many budgeted sends this store has counted today. */
export async function storeSentToday(db: PlatformDb, tenantId: string, now: Date = new Date()): Promise<number> {
  const row = await db.prepare('SELECT sent FROM email_daily_sends WHERE day = ?1').bind(storeDayKey(tenantId, now)).first<{ sent: number }>();
  return row?.sent ?? 0;
}

/** Slots kept back for order and sign-in mail. Customer and other mail stop at cap - reserve. */
export const PRIORITY_RESERVE = 50;
/** The most one store may send through the shared account in a day, whatever its plan says. */
export const SHARED_STORE_DAILY_MAX = 40;

/** Per-store counter for one UTC day. Sorts with the global day row, so one `day < cutoff` delete prunes both. */
export const storeDayKey = (tenantId: string, now: Date = new Date()): string => `${utcDay(now)}#${tenantId}`;

/** This store has used its own daily budget on the shared account. Queued like the account-wide cap. */
export class EmailBudgetReachedError extends EmailCapReachedError {
  constructor() {
    super(0);
    this.name = 'EmailBudgetReachedError';
    this.message = "This store's daily email budget on the shared account is used up.";
  }
}

/** Per-store limit and the reserve held for order and sign-in mail. */
export interface SharedBudget {
  reserve: number;
  store?: { tenantId: string; dailyLimit: number };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Drop counters older than 7 days, then take the global slot. One batch, so the prune rides with the upsert. */
async function takeGlobalSlot(db: PlatformDb, cap: number, now: Date): Promise<boolean> {
  if (cap <= 0) return false;
  const [, upsert] = await db.batch([
    db.prepare('DELETE FROM email_daily_sends WHERE day < ?1').bind(utcDay(new Date(now.getTime() - 7 * DAY_MS))),
    db
      .prepare(
        `INSERT INTO email_daily_sends (day, sent) VALUES (?1, 1)
         ON CONFLICT(day) DO UPDATE SET sent = sent + 1 WHERE sent < ?2`,
      )
      .bind(utcDay(now), cap),
  ]);
  return (upsert.meta?.changes ?? 0) > 0;
}

/**
 * Wrap a provider so every send first takes a slot. Over the cap it throws EmailCapReachedError without calling the
 * provider; a send the provider rejects gives its slot back.
 *
 * With a budget, customer and other mail also take a per-store slot and may not use the reserve. Order and auth mail
 * skip the store row and may use the whole cap. No budget keeps the old account-wide count.
 */
export function withDailyCap(
  provider: EmailProvider,
  db: PlatformDb,
  cap = BREVO_DAILY_CAP,
  clock: () => Date = () => new Date(),
  budget?: SharedBudget,
): EmailProvider {
  return {
    async send(msg) {
      const now = clock();
      const category = msg.category ?? 'other';
      const budgeted = budget != null && (category === 'customer' || category === 'other');
      const storeKey = budgeted && budget.store ? storeDayKey(budget.store.tenantId, now) : null;
      if (storeKey && budget?.store && !(await takeSendSlot(db, budget.store.dailyLimit, now, storeKey))) {
        throw new EmailBudgetReachedError();
      }
      const globalCap = budgeted && budget ? cap - budget.reserve : cap;
      if (!(await takeGlobalSlot(db, globalCap, now))) {
        if (storeKey) await releaseSendSlot(db, now, storeKey).catch(() => {});
        throw new EmailCapReachedError(cap);
      }
      try {
        await provider.send(msg);
      } catch (err) {
        await releaseSendSlot(db, now).catch(() => {});
        if (storeKey) await releaseSendSlot(db, now, storeKey).catch(() => {});
        throw err;
      }
    },
  };
}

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

/** Take one of today's slots. False when the cap is reached (nothing is counted). */
export async function takeSendSlot(db: PlatformDb, cap = BREVO_DAILY_CAP, now: Date = new Date()): Promise<boolean> {
  if (cap <= 0) return false;
  const result = await db
    .prepare(
      `INSERT INTO email_daily_sends (day, sent) VALUES (?1, 1)
       ON CONFLICT(day) DO UPDATE SET sent = sent + 1 WHERE sent < ?2`,
    )
    .bind(utcDay(now), cap)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** Give a slot back after a send that the provider did not accept. */
export async function releaseSendSlot(db: PlatformDb, now: Date = new Date()): Promise<void> {
  await db.prepare('UPDATE email_daily_sends SET sent = sent - 1 WHERE day = ?1 AND sent > 0').bind(utcDay(now)).run();
}

/** How many sends have been counted today. */
export async function sentToday(db: PlatformDb, now: Date = new Date()): Promise<number> {
  const row = await db.prepare('SELECT sent FROM email_daily_sends WHERE day = ?1').bind(utcDay(now)).first<{ sent: number }>();
  return row?.sent ?? 0;
}

/**
 * Wrap a provider so every send first takes a slot. Over the cap it throws EmailCapReachedError without calling the
 * provider; a send the provider rejects gives its slot back.
 */
export function withDailyCap(
  provider: EmailProvider,
  db: PlatformDb,
  cap = BREVO_DAILY_CAP,
  clock: () => Date = () => new Date(),
): EmailProvider {
  return {
    async send(msg) {
      const now = clock();
      if (!(await takeSendSlot(db, cap, now))) throw new EmailCapReachedError(cap);
      try {
        await provider.send(msg);
      } catch (err) {
        await releaseSendSlot(db, now).catch(() => {});
        throw err;
      }
    },
  };
}

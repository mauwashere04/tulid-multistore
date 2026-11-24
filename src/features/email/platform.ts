import type { PlatformDb } from '../tenant/tenantDb';
import { createBrevoEmail } from './brevo';
import { BREVO_DAILY_CAP, withDailyCap } from './dailyCap';
import type { EmailProvider } from './provider';

/** The Worker secrets the platform Brevo account is read from. No store settings. */
export interface PlatformMailVars {
  BREVO_API_KEY?: string;
  BREVO_SENDER_EMAIL?: string;
}

/** The platform account's key and sender, or null when either secret is missing or blank. */
export function platformSender(vars: PlatformMailVars): { apiKey: string; senderEmail: string } | null {
  const apiKey = vars.BREVO_API_KEY?.trim();
  const senderEmail = vars.BREVO_SENDER_EMAIL?.trim();
  if (!apiKey || !senderEmail) return null;
  return { apiKey, senderEmail };
}

/**
 * The platform Brevo account for mail that has no store: operator and platform-host admin sign-in.
 * There is no store outbox here. A code that misses today's cap is not queued — a 10-minute code
 * delivered later by the cron is useless — so over the cap the send throws EmailCapReachedError.
 */
export function createPlatformEmail(vars: PlatformMailVars, db: PlatformDb, cap = BREVO_DAILY_CAP): EmailProvider | null {
  const sender = platformSender(vars);
  if (!sender) return null;
  return withDailyCap(createBrevoEmail(sender.apiKey, { email: sender.senderEmail, name: 'Storepier' }), db, cap);
}

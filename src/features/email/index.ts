import { currentTenant, platformDb, tenantDb } from '../tenant/context';
import { env } from 'cloudflare:workers';
import { getConfig } from '../../config';
import { getPlan } from '../../config/plans';
import { getStoreSettings, type StoreSettings } from '../settings/db';
import { getSecret } from '../secrets/store';
import type { EmailProvider } from './provider';
import { createCloudflareEmail } from './cloudflare';
import { createResendEmail } from './resend';
import { createBrevoEmail } from './brevo';
import { PRIORITY_RESERVE, SHARED_STORE_DAILY_MAX, withDailyCap } from './dailyCap';
import { createPlatformEmail, platformSender, type PlatformMailVars } from './platform';
import { withOverflowQueue } from './queue';

export type { EmailProvider, EmailMessage } from './provider';

/**
 * The active email provider, or null when email is disabled/unconfigured (callers
 * treat null as "skip"). Configured entirely in the admin dashboard (D1): the
 * on/off switch, provider, and from-address are runtime settings; the Resend API
 * key lives encrypted in the vault. The build-time `config.email` supplies only the
 * fallback from-address/name. Async because it reads D1.
 *
 * Pass `settings` when the caller already has them (middleware puts them on
 * `locals.settings`, the webhook routes load them to pick a rail) — the settings
 * read is a full-table scan on a path that may already have done it, and on a
 * distant D1 primary each avoided round trip is worth ~100ms+.
 *
 * Storepier: a store that has not set up its own provider (no Resend key, no Cloudflare binding) sends through the
 * PLATFORM's Brevo account when one is configured (the BREVO_API_KEY secret and BREVO_SENDER_EMAIL), so email works
 * with no domain and no per-store setup. That account is shared and capped per day (dailyCap.ts). By default a send
 * over the cap is queued in the store's outbox and delivered later by the cron (queue.ts); pass
 * `{ overflow: 'throw' }` to get the cap error instead, which is what the cron itself does.
 */
export interface EmailProviderOptions {
  overflow?: 'queue' | 'throw';
}

/** The platform's shared Brevo account for this store, or null when it is not configured. */
function platformBrevo(s: StoreSettings, options: EmailProviderOptions): EmailProvider | null {
  const sender = platformSender(env as unknown as PlatformMailVars);
  if (!sender) return null;
  const storeName = s.emailFromName ?? s.storeName ?? getConfig().email.fromName;
  const tenant = currentTenant();
  let planEmails: number;
  try {
    planEmails = getPlan(tenant.plan).limits.emails;
  } catch {
    planEmails = getPlan('free').limits.emails;
  }
  const capped = withDailyCap(
    createBrevoEmail(sender.apiKey, { email: sender.senderEmail, name: `${storeName} via Storepier`, replyTo: s.emailFrom }),
    platformDb(),
    undefined,
    undefined,
    { reserve: PRIORITY_RESERVE, store: { tenantId: tenant.id, dailyLimit: Math.min(planEmails, SHARED_STORE_DAILY_MAX) } },
  );
  return options.overflow === 'throw' ? capped : withOverflowQueue(capped, tenantDb());
}

/** Sign-in mail with no store in scope. Null when the platform Brevo account is not configured. */
export function getPlatformEmailProvider(): EmailProvider | null {
  return createPlatformEmail(env as unknown as PlatformMailVars, platformDb());
}

export async function getEmailProvider(
  settings?: StoreSettings,
  options: EmailProviderOptions = {},
): Promise<EmailProvider | null> {
  const s = settings ?? (await getStoreSettings(tenantDb()));
  if (!s.emailEnabled) return null;

  const cfg = getConfig().email;
  // Sender display name: explicit from-name → runtime store name → build-time default.
  const from = { email: s.emailFrom ?? cfg.from, name: s.emailFromName ?? s.storeName ?? cfg.fromName };

  if (s.emailProvider === 'resend') {
    const apiKey = await getSecret(tenantDb(), 'resend_api_key');
    if (!apiKey) return platformBrevo(s, options);
    return createResendEmail(apiKey, from);
  }

  // 'cloudflare' — the send_email binding (Workers Paid plan).
  const binding = env.EMAIL;
  if (!binding) return platformBrevo(s, options);
  return createCloudflareEmail(binding, from);
}

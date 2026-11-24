import { env } from 'cloudflare:workers';
import { getConfig } from '../../config';
import { getEmailProvider } from '../email';
import { adminLinkEmail } from '../email/authLink';
import { getSetting } from '../settings/db';
import { currentTenant, tenantDb } from '../tenant/context';
import { adminUrl } from '../tenant/storeUrl';

/**
 * Hand an admin sign-in or invite link to the person it is for.
 *
 * Production: through the store's EmailProvider (the same port the order emails and the customer login link use).
 * Local development (BENCH_ENABLED=1 in .dev.vars): NO provider is called. The link is logged and kept in a small
 * in-memory list that the dev-only links route (src/dev-routes) returns, so flows can be tested without email.
 * A store with no email provider configured simply cannot deliver links; it logs that, never the link itself.
 */
export interface CapturedLink {
  at: string;
  slug: string;
  email: string;
  kind: 'login' | 'invite';
  url: string;
  /** Present only in local capture. Never written to a log line. */
  code?: string;
}

const captured: CapturedLink[] = [];
const MAX_CAPTURED = 50;

export function capturedLinks(): readonly CapturedLink[] {
  return captured;
}

export const devCapture = () => (env as unknown as { BENCH_ENABLED?: string }).BENCH_ENABLED === '1';

/** Keep a link in the in-memory dev list (callers check devCapture() first). `slug` is '_platform' for operator links. */
export function captureLink(entry: Omit<CapturedLink, 'at'>): void {
  captured.push({ at: new Date().toISOString(), ...entry });
  if (captured.length > MAX_CAPTURED) captured.shift();
  console.log(JSON.stringify({ event: 'auth_link_captured', slug: entry.slug, kind: entry.kind, email: entry.email, url: entry.url }));
}

export async function deliverAdminLink(opts: {
  email: string;
  token: string;
  kind: 'login' | 'invite';
  origin?: string;
}): Promise<'sent' | 'captured' | 'undeliverable'> {
  const tenant = currentTenant();
  // Built from the store's own address, not the request origin: in path mode the link must also name the store.
  const url = adminUrl(tenant, `/verify?token=${encodeURIComponent(opts.token)}`, { absolute: true });

  if (devCapture()) {
    captureLink({ slug: tenant.slug, email: opts.email, kind: opts.kind, url });
    return 'captured';
  }

  const emailer = await getEmailProvider();
  if (!emailer) {
    console.error(JSON.stringify({ event: 'auth_link_undeliverable', slug: tenant.slug, kind: opts.kind, reason: 'no email provider' }));
    return 'undeliverable';
  }
  try {
    const storeName = (await getSetting(tenantDb(), 'store_name')) || getConfig().storeName;
    await emailer.send({ ...adminLinkEmail(opts.email, url, storeName, opts.kind, opts.kind === 'invite' ? '7 days' : '15 minutes'), category: 'auth' });
    return 'sent';
  } catch (err) {
    console.error('Admin link email failed:', err instanceof Error ? err.message : err);
    return 'undeliverable';
  }
}

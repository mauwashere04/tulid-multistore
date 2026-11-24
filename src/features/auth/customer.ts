import { currentTenant, tenantDb } from '../tenant/context';
import { storeUrl } from '../tenant/storeUrl';
import type { AstroCookies } from 'astro';
import { getConfig } from '../../config';
import { getSetting } from '../settings/db';
import { getEmailProvider } from '../email';
import { loginLinkEmail } from '../email/loginLink';
import { loadEmailWording } from '../email/wordingStore';
import { signToken, verifyToken } from './token';
import { authConfigured, deriveSecret } from './derive';
import { sessionCookieName, sessionCookieOptions } from './cookies';
import { SESSION_LIMITS } from './sessionPolicy';
import { createSession, deleteSession, readSession } from './store';

/**
 * Customer links and cookies are signed with a per-store key (derive(AUTH_SECRET, "customer:<slug>")), so a customer
 * session from one store is not valid at another even though the Worker holds one AUTH_SECRET.
 */
const signingSecret = async (): Promise<string | null> => (authConfigured() ? deriveSecret('customer') : null);

/**
 * Customer accounts are code-only. The session is a row in auth_sessions bound to this store;
 * the cookie is an opaque id (sp-acct on http, __Host-sp-acct on https, Path=/).
 */
const MAGIC_TTL = 15 * 60; // leftover signed-token helper used only by the unused requestLogin path

const now = () => Date.now() / 1000;
const normalize = (email: string) => email.trim().toLowerCase();

/**
 * Accounts are usable only when the feature is on AND the signing secret is set.
 * The on/off flag is the Settings → Features toggle (D1 `accounts_enabled`),
 * falling back to the build-time `features.accounts` default when unset.
 */
export async function accountsEnabled(): Promise<boolean> {
  const override = await getSetting(tenantDb(), 'accounts_enabled');
  const on = override == null ? getConfig().features.accounts : override === '1';
  if (!on || !authConfigured()) return false;
  // Local development has no email provider. The code is shown on the page instead.
  if (import.meta.env.DEV) return true;
  return (await getEmailProvider()) !== null;
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/**
 * Email a magic sign-in link. From the caller's view this always "succeeds" — we
 * never reveal whether anything is attached to the address (there's no account
 * record to enumerate). In dev the link is also logged so you can test without
 * email delivery. `_origin` is no longer used: the link is built from the store's own address (storeUrl), which a
 * request origin cannot express for a store that lives under /s/<slug>.
 */
export async function requestLogin(email: string, _origin?: string): Promise<void> {
  const secret = await signingSecret();
  if (!secret) return;
  const addr = normalize(email);
  const token = await signToken(addr, secret, MAGIC_TTL, now());
  const link = storeUrl(currentTenant(), `/account/verify?token=${encodeURIComponent(token)}`, { absolute: true });

  if (import.meta.env.DEV) console.log(`[magic-link] ${addr} → ${link}`);

  const emailer = await getEmailProvider();
  if (emailer) {
    try {
      const storeName = (await getSetting(tenantDb(), 'store_name')) || getConfig().storeName;
      // This store's own wording for the sign-in email (Admin → Emails); never throws, falls back to the built-in text.
      await emailer.send({ ...loginLinkEmail(addr, link, storeName, await loadEmailWording(tenantDb())), category: 'customer' });
    } catch (err) {
      console.error('Login email failed:', err);
    }
  }
}

/** Verify a magic-link token → the email it was issued for, or null. */
export async function verifyLoginToken(token: string | null): Promise<string | null> {
  const secret = await signingSecret();
  if (!secret) return null;
  return verifyToken(token, secret, now());
}

function customerCookie(secure: boolean): string {
  return sessionCookieName('customer', secure);
}

/** Issue the session cookie for a verified email. The row is bound to this store. */
export async function setCustomerSession(
  cookies: AstroCookies,
  email: string,
  secure: boolean,
): Promise<void> {
  const session = await createSession({
    kind: 'customer',
    email: normalize(email),
    purpose: 'session',
    activeTenantId: currentTenant().id,
  });
  cookies.set(customerCookie(secure), session.id, sessionCookieOptions(secure, SESSION_LIMITS.customer.absolute));
}

export async function clearCustomerSession(cookies: AstroCookies, secure = false): Promise<void> {
  const name = customerCookie(secure);
  const value = cookies.get(name)?.value;
  if (value) await deleteSession(value);
  cookies.delete(name, { path: '/' });
}

/** The logged-in customer's email, when the session belongs to this store. */
export async function getCustomerEmail(cookies: AstroCookies): Promise<string | null> {
  const secure = false;
  const names = [sessionCookieName('customer', true), sessionCookieName('customer', secure)];
  for (const name of names) {
    const row = await readSession(cookies.get(name)?.value, 'customer');
    if (row && row.purpose === 'session' && row.active_tenant_id === currentTenant().id) return row.email;
  }
  return null;
}

import { currentTenant, tenantDb } from '../tenant/context';
import { storeCookiePath, storeUrl } from '../tenant/storeUrl';
import type { AstroCookies } from 'astro';
import { getConfig } from '../../config';
import { getSetting } from '../settings/db';
import { getEmailProvider } from '../email';
import { loginLinkEmail } from '../email/loginLink';
import { loadEmailWording } from '../email/wordingStore';
import { signToken, verifyToken } from './token';
import { authConfigured, deriveSecret } from './derive';

/**
 * Customer links and cookies are signed with a per-store key (derive(AUTH_SECRET, "customer:<slug>")), so a customer
 * session from one store is not valid at another even though the Worker holds one AUTH_SECRET.
 */
const signingSecret = async (): Promise<string | null> => (authConfigured() ? deriveSecret('customer') : null);

/**
 * Passwordless customer auth (magic-link). Default adapter for the storefront
 * "accounts" feature — no passwords stored, so no hashing/reset/breach liability.
 * Reuses the signed-token primitive (token.ts) for both the login link and the
 * session cookie, and the EmailProvider seam to deliver the link. Swapping to
 * OAuth = replacing this module; the /account pages depend on these functions.
 */
const MAGIC_TTL = 15 * 60; // login link valid 15 min
const SESSION_TTL = 30 * 24 * 3600; // session cookie valid 30 days
const COOKIE = 'customer_session';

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
      await emailer.send(loginLinkEmail(addr, link, storeName, await loadEmailWording(tenantDb())));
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

/** Issue the signed session cookie for a verified email. */
export async function setCustomerSession(
  cookies: AstroCookies,
  email: string,
  secure: boolean,
): Promise<void> {
  const secret = await signingSecret();
  if (!secret) return;
  const token = await signToken(email, secret, SESSION_TTL, now());
  cookies.set(COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    // '/s/<slug>' on the shared platform host, so one store's customer session is not sent to another's pages.
    path: storeCookiePath(currentTenant()),
    maxAge: SESSION_TTL,
  });
}

export function clearCustomerSession(cookies: AstroCookies): void {
  cookies.delete(COOKIE, { path: storeCookiePath(currentTenant()) });
}

/** The logged-in customer's email (verified session cookie), or null. */
export async function getCustomerEmail(cookies: AstroCookies): Promise<string | null> {
  const secret = await signingSecret();
  if (!secret) return null;
  return verifyToken(cookies.get(COOKIE)?.value ?? null, secret, now());
}

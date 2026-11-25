import { currentTenant, tenantDb } from '../tenant/context';
import type { AstroCookies } from 'astro';
import { getConfig } from '../../config';
import { getSetting } from '../settings/db';
import { getEmailProvider } from '../email';
import { authConfigured } from './derive';
import { sessionCookieName, sessionCookieOptions } from './cookies';
import { SESSION_LIMITS } from './sessionPolicy';
import { createSession, deleteSession, readSession } from './store';

/**
 * Customer accounts are code-only. The session is a row in auth_sessions bound to this store;
 * the cookie is an opaque id (sp-acct on http, __Host-sp-acct on https, Path=/).
 */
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

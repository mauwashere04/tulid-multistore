/**
 * Session cookies. The value is an opaque id. Production (https) uses the __Host- prefix, which
 * requires Secure, Path=/, and no Domain. Local http cannot set that prefix, so development uses
 * the unprefixed name with Secure omitted. The e2e suite signs in over http and relies on that.
 */
import type { SessionKind } from './sessionPolicy';

const NAMES: Record<SessionKind, { secure: string; dev: string }> = {
  operator: { secure: '__Host-sp-op', dev: 'sp-op' },
  admin: { secure: '__Host-sp-app', dev: 'sp-app' },
  customer: { secure: '__Host-sp-acct', dev: 'sp-acct' },
};

export function sessionCookieName(kind: SessionKind, secure: boolean): string {
  return secure ? NAMES[kind].secure : NAMES[kind].dev;
}

export function sessionCookieOptions(secure: boolean, maxAge: number): {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  path: '/';
  maxAge: number;
} {
  return { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge };
}

/** True when the Cookie header carries this audience's session, under either name. */
export function cookieHeaderHas(header: string | null | undefined, kind: SessionKind): boolean {
  const names = [NAMES[kind].secure, NAMES[kind].dev];
  return (header ?? '')
    .split(';')
    .some((part) => names.some((name) => part.trim().startsWith(`${name}=`)));
}

/**
 * Sign-in, codes, passwords, logout, and the store switcher. One function builds every auth response
 * so the pages stay thin and the wording cannot drift. Nothing here signs anyone in on a GET.
 */
import type { AstroCookies } from 'astro';
import { env } from 'cloudflare:workers';
import { findStoresForAdminEmail, platformDb, tenantDb } from '../tenant/context';
import { getSecret } from '../secrets/store';
import { activeTenantById } from '../tenant/registry';
import { storeOrigin } from '../tenant/storeUrl';
import { isPlatformAdmin } from '../platform/platformAuth';
import { authMailer } from './authMail';
import { turnstileDecision } from './authTurnstile';
import { TURNSTILE_FIELD, turnstileVerdict } from './turnstile';
import { devCapture, captureLink } from './delivery';
import { looksLikeEmail, normalizeAddress } from './signin';
import { hashPassword, passwordPolicy, passwordPolicyMessage, verifyPassword } from './password';
import { CODE_TTL_SECONDS, codeIssueDecision, hashCode, randomCode } from './codes';
import { clearPasswordFailures, passwordCooldown, recordPasswordFailure, takeCodeSendSlot, throttleIpKey } from './throttle';
import { sessionCookieName, sessionCookieOptions } from './cookies';
import { SESSION_LIMITS, type SessionKind } from './sessionPolicy';
import {
  applyCodeVerdict,
  codeTimestamps,
  createSession,
  deleteOtherSessions,
  deleteSession,
  ensureAccount,
  getAccount,
  insertCode,
  latestCode,
  readSession,
  savePassword,
  setSessionPurpose,
  setSessionTenant,
  type SessionRow,
} from './store';
import { judgeCode } from './codes';
import {
  asStoreScreen,
  operatorCodeScreen,
  operatorForgotScreen,
  operatorLoginScreen,
  operatorLogoutScreen,
  operatorResetScreen,
  operatorSecurityScreen,
  peekDevCode,
  rememberDevCode,
  type OperatorScreen,
} from './operatorScreen';
import {
  SIGNIN_COPY,
  SIGNIN_HEADERS,
  codeEntryBody,
  codeRequestBody,
  devAssistHtml,
  loginBody,
  logoutBody,
  neutralDocument,
  noteHtml,
  screen,
  securityExtra,
  setPasswordBody,
  storesBody,
} from './signinPages';

export type Audience = 'operator' | 'admin' | 'customer';
export type AuthScreen = 'login' | 'code' | 'forgot' | 'reset' | 'logout' | 'security' | 'stores';

export interface AuthAstro {
  request: Request;
  url: URL;
  cookies: AstroCookies;
  redirect: (path: string, status?: 301 | 302 | 303 | 307 | 308) => Response;
  locals: {
    tenant?: { id: string; slug: string; name?: string; urlSlug?: string; hostnames?: string[] };
    settings?: { turnstileEnabled?: boolean; turnstileSiteKey?: string | null };
    cfContext?: { waitUntil?: (p: Promise<unknown>) => void };
  };
}

function present(audience: Audience, astro: AuthAstro, screen: OperatorScreen): OperatorScreen {
  if (audience !== 'admin') return screen;
  const tenant = astro.locals.tenant;
  const domain = tenant?.hostnames?.[0] || (tenant?.urlSlug || tenant?.slug ? `/s/${tenant?.urlSlug || tenant?.slug}` : '');
  const store = tenant?.name && domain ? { name: tenant.name, domain } : undefined;
  const shown = asStoreScreen(screen, store, tenant?.slug ? `owner@${tenant.slug}.test` : null);
  shown.turnstileSiteKey = storeTurnstileKey('admin', astro) ?? undefined;
  return shown;
}

/** The site key for a store sign-in widget, or null when Turnstile is off or this is not a store. */
function storeTurnstileKey(audience: Audience, astro: AuthAstro): string | null {
  if (audience !== 'customer' && audience !== 'admin') return null;
  if (!astro.locals.tenant) return null;
  if (astro.locals.settings?.turnstileEnabled !== true) return null;
  const key = astro.locals.settings.turnstileSiteKey;
  return key ? key : null;
}

/**
 * Store sign-in may continue. Operator and platform-host screens have no store
 * setting, so they pass. Off skips the secret and siteverify. On, a missing
 * secret or a bad token fails. An outage fails a customer and lets an admin through.
 */
async function turnstileOk(audience: Audience, form: FormData | null, astro: AuthAstro): Promise<boolean> {
  if (audience === 'operator' || !astro.locals.tenant) return true;
  const enabled = astro.locals.settings?.turnstileEnabled === true;
  if (!enabled) return true;
  const secret = await getSecret(tenantDb(), 'turnstile_secret_key');
  const verdict = secret
    ? await turnstileVerdict(form?.get(TURNSTILE_FIELD) as string | null, secret, astro.request.headers.get('cf-connecting-ip'))
    : null;
  if (verdict === 'unavailable') console.error(JSON.stringify({ event: 'turnstile_unavailable', audience }));
  return turnstileDecision(audience, { enabled, hasSecret: Boolean(secret), verdict }) === 'pass';
}

const KICKER: Record<Audience, string> = {
  operator: 'Operator console',
  admin: 'Store admin',
  customer: 'Your account',
};

function paths(audience: Audience) {
  const base = audience === 'operator' ? '/op' : audience === 'admin' ? '/app' : '/account';
  return {
    home: base,
    login: `${base}/login`,
    code: `${base}/code`,
    forgot: `${base}/forgot`,
    reset: `${base}/reset`,
    logout: `${base}/logout`,
    security: `${base}/security`,
    stores: `${base}/stores`,
  };
}

function page(title: string, body: string): Response {
  return new Response(neutralDocument(title, body), { status: 200, headers: { ...SIGNIN_HEADERS } });
}

function pepper(): string {
  const value = String((env as { AUTH_PASSWORD_PEPPER?: string }).AUTH_PASSWORD_PEPPER ?? '').trim();
  if (!value) throw new Error('AUTH_PASSWORD_PEPPER is not set.');
  return value;
}

let dummyHash: Promise<string> | null = null;
function dummyHashFor(value: string): Promise<string> {
  dummyHash ??= hashPassword('not-a-real-password-value', value);
  return dummyHash;
}

function secureOf(url: URL): boolean {
  return url.protocol === 'https:';
}

function setCookie(cookies: AstroCookies, kind: SessionKind, id: string, secure: boolean): void {
  cookies.set(sessionCookieName(kind, secure), id, sessionCookieOptions(secure, SESSION_LIMITS[kind].absolute));
}

function clearCookie(cookies: AstroCookies, kind: SessionKind, secure: boolean): void {
  cookies.delete(sessionCookieName(kind, secure), { path: '/' });
}

async function current(astro: AuthAstro, kind: SessionKind): Promise<SessionRow | null> {
  return readSession(astro.cookies.get(sessionCookieName(kind, secureOf(astro.url)))?.value, kind);
}

async function allowed(audience: Audience, email: string, tenantId: string | null): Promise<boolean> {
  if (audience === 'operator') return isPlatformAdmin(email);
  if (audience === 'customer') return true;
  const stores = await findStoresForAdminEmail(email);
  if (tenantId) return stores.includes(tenantId);
  return stores.length > 0;
}

async function land(audience: Audience, email: string, sessionId: string, tenantId: string | null): Promise<string> {
  const p = paths(audience);
  if (audience === 'operator') return p.home;
  if (audience === 'customer') return p.home;
  const stores = await findStoresForAdminEmail(email);
  if (tenantId && stores.includes(tenantId)) {
    await setSessionTenant(sessionId, tenantId);
    return p.home;
  }
  if (stores.length === 1) {
    const only = stores[0]!;
    const tenant = await activeTenantById(only, platformDb());
    if (tenant && tenant.hostnames.length === 0) {
      await setSessionTenant(sessionId, only);
      return p.home;
    }
  }
  return p.stores;
}

function sent(audience: Audience, astro: AuthAstro, dev: boolean, code: string | null, email: string, next: 'code' | 'reset'): Response | OperatorScreen {
  const p = paths(audience);
  const action = next === 'reset' ? p.reset : p.code;
  if (audience === 'operator' || audience === 'admin') {
    if (dev && code) rememberDevCode(true, audience, email, code);
    return present(audience, astro, operatorCodeScreen({
      dev,
      action,
      email,
      notice: SIGNIN_COPY.sent,
      code: dev ? code : null,
      backHref: p.login,
      forgotHref: p.forgot,
      resend: { action: next === 'reset' ? p.forgot : p.login, seconds: 60, intent: next === 'reset' ? undefined : 'code' },
    }));
  }
  const body = screen({
    kicker: KICKER[audience],
    heading: 'Check your email',
    notice: SIGNIN_COPY.sent,
    lead: SIGNIN_COPY.codeLife,
    body: `<p class="auth-fine"><a class="auth-link" href="${action}">Enter a code</a></p>${devAssistHtml(dev, code, action, email)}`,
  });
  return page('Check your email', body);
}

async function issueCode(
  audience: Audience,
  email: string,
  purpose: 'login' | 'reset',
  tenantId: string | null,
  astro: AuthAstro,
): Promise<Response | OperatorScreen> {
  const exists = await allowed(audience, email, tenantId);
  const stamps = exists ? await codeTimestamps(email, audience, purpose, audience === 'customer' ? tenantId : null) : [];
  const decision = codeIssueDecision(stamps, Math.floor(Date.now() / 1000));
  let code: string | null = null;
  let secret: string;
  try {
    secret = pepper();
  } catch {
    console.error(JSON.stringify({ event: 'auth_unconfigured' }));
    return sent(audience, astro, false, null, email, purpose === 'reset' ? 'reset' : 'code');
  }
  const ipOk = await takeCodeSendSlot(platformDb(), await throttleIpKey(astro.request), Math.floor(Date.now() / 1000));
  if (!ipOk) console.error(JSON.stringify({ event: 'code_ip_capped', audience }));
  if (exists && decision === 'ok' && ipOk) {
    code = randomCode();
    if (audience !== 'customer') await ensureAccount(email);
    await insertCode({
      email,
      audience,
      tenantId: audience === 'customer' ? tenantId : null,
      purpose,
      code,
      pepper: secret,
    });
    const link = new URL(purpose === 'reset' ? paths(audience).forgot : paths(audience).code, astro.url.origin).href;
    deliver(audience, email, code, link, astro);
  } else {
    await hashCode('000000', secret).catch(() => undefined);
  }
  const dev = import.meta.env.DEV === true;
  return sent(audience, astro, dev, dev ? code : null, email, purpose === 'reset' ? 'reset' : 'code');
}

function deliver(audience: Audience, email: string, code: string, link: string, astro: AuthAstro): void {
  const slug = audience === 'operator' ? '_platform' : (astro.locals.tenant?.slug ?? '_account');
  if (devCapture()) captureLink({ slug, email, kind: 'login', url: link, code });
  const work = sendCodeMail(audience, email, code, link).catch((error) => {
    console.error(JSON.stringify({ event: 'code_undeliverable', message: error instanceof Error ? error.message : 'send failed' }));
  });
  const wait = astro.locals.cfContext?.waitUntil?.bind(astro.locals.cfContext);
  if (wait) wait(work);
}

async function sendCodeMail(audience: Audience, email: string, code: string, link: string): Promise<void> {
  if (devCapture()) return;
  const { provider, scope } = await authMailer(audience);
  if (!provider) {
    console.error(JSON.stringify({ event: 'code_undeliverable', reason: 'no email provider', scope }));
    return;
  }
  await provider.send({
    to: email,
    category: audience === 'customer' ? 'customer' : 'auth',
    subject: 'Your sign-in code',
    text: `Your sign-in code is ${code}.\n\nCodes last 10 minutes and work once.\n\nThis page only opens the code form. It does not sign you in:\n${link}\n\nIf you didn't request this, you can ignore this email.`,
    html: `<p>Your sign-in code is <strong>${code}</strong>.</p><p>Codes last 10 minutes and work once.</p><p><a href="${link}">Enter your code</a></p>`,
  });
}

async function sendChangedMail(audience: Audience, email: string, astro: AuthAstro): Promise<void> {
  const work = (async () => {
    if (devCapture()) {
      captureLink({ slug: astro.locals.tenant?.slug ?? '_platform', email, kind: 'login', url: 'password-changed' });
      return;
    }
    const { provider, scope } = await authMailer(audience);
    if (!provider) {
      console.error(JSON.stringify({ event: 'password_notice_failed', reason: 'no email provider', scope }));
      return;
    }
    await provider.send({
      to: email,
      category: audience === 'customer' ? 'customer' : 'auth',
      subject: 'Your password was changed',
      text: `Your password was just changed.\n\nIf this was not you, open the sign-in page and choose Forgot password.\n\nThis email does not contain your password.`,
      html: `<p>Your password was just changed.</p><p>If this was not you, open the sign-in page and choose Forgot password.</p><p>This email does not contain your password.</p>`,
    });
  })().catch((error) => {
    console.error(JSON.stringify({ event: 'password_notice_failed', message: error instanceof Error ? error.message : 'send failed' }));
  });
  const wait = astro.locals.cfContext?.waitUntil?.bind(astro.locals.cfContext);
  if (wait) wait(work);
}

function loginScreen(audience: Audience, astro: AuthAstro, error?: string, notice?: string, email = ''): Response | OperatorScreen {
  const p = paths(audience);
  if (audience === 'operator' || audience === 'admin') {
    return present(audience, astro, operatorLoginScreen({ dev: import.meta.env.DEV === true, email, error, notice, action: p.login, forgotHref: p.forgot }));
  }
  const customer = audience === 'customer';
  const body = screen({
    kicker: KICKER[audience],
    heading: 'Sign in',
    lead: customer ? 'We email you a 6-digit code. There is no password.' : 'Sign in with your email and password, or email yourself a code.',
    error,
    notice,
    body: customer ? codeRequestBody({ action: p.login, turnstileSiteKey: storeTurnstileKey('customer', astro) }) : loginBody({ action: p.login, forgotHref: p.forgot }),
  });
  return page('Sign in', body);
}

function codeScreen(audience: Audience, astro: AuthAstro, email: string | undefined, error?: string, action?: string): Response | OperatorScreen {
  const p = paths(audience);
  if (audience === 'operator' || audience === 'admin') {
    const dev = import.meta.env.DEV === true;
    const reset = action === p.reset;
    return present(audience, astro, operatorCodeScreen({
      dev,
      action: action ?? p.code,
      email,
      error,
      code: peekDevCode(dev, audience, email),
      backHref: p.login,
      forgotHref: reset ? undefined : p.forgot,
      resend: email ? { action: reset ? p.forgot : p.login, seconds: 0, intent: reset ? undefined : 'code' } : undefined,
    }));
  }
  const body = screen({
    kicker: KICKER[audience],
    heading: 'Enter your code',
    lead: SIGNIN_COPY.codeLife,
    error,
    body: codeEntryBody({ action: action ?? p.code, email, resendHref: action === p.reset ? p.forgot : p.login }),
  });
  return page('Enter your code', body);
}

function forgotScreen(audience: Audience, astro: AuthAstro, error?: string, email = ''): Response | OperatorScreen {
  const p = paths(audience);
  if (audience === 'operator' || audience === 'admin') {
    return present(audience, astro, operatorForgotScreen({ email, error, action: p.forgot, loginHref: p.login }));
  }
  const body = screen({
    kicker: KICKER[audience],
    heading: 'Forgot password',
    lead: 'We email you a code. Then you choose a new password and sign in again.',
    error,
    body: codeRequestBody({ action: p.forgot }),
  });
  return page('Forgot password', body);
}

function resetScreen(audience: Audience, astro: AuthAstro, error?: string): Response | OperatorScreen {
  const p = paths(audience);
  if (audience === 'operator' || audience === 'admin') {
    return present(audience, astro, operatorResetScreen({ action: p.reset, error, loginHref: p.login }));
  }
  const body = screen({
    kicker: KICKER[audience],
    heading: 'Set a password',
    lead: 'At least 15 characters. Then sign in with it.',
    error,
    body: setPasswordBody({ action: p.reset }),
  });
  return page('Set a password', body);
}

export function authResponse(audience: 'customer', which: AuthScreen, astro: AuthAstro): Promise<Response>;
export function authResponse(audience: 'admin' | 'operator', which: AuthScreen, astro: AuthAstro): Promise<Response | OperatorScreen>;
export async function authResponse(audience: Audience, which: AuthScreen, astro: AuthAstro): Promise<Response | OperatorScreen> {
  const p = paths(audience);
  const secure = secureOf(astro.url);
  const tenantId = astro.locals.tenant?.id ?? null;
  const form = astro.request.method === 'POST' ? await astro.request.formData().catch(() => null) : null;
  const intent = String(form?.get('intent') ?? '');
  let session = await current(astro, audience);

  if (which === 'login' && astro.request.method === 'GET') {
    if (session?.purpose === 'session') return astro.redirect(audience === 'admin' ? await land(audience, session.email, session.id, tenantId) : p.home, 303);
    const notice = astro.url.searchParams.get('saved') === '1' ? SIGNIN_COPY.passwordSaved : undefined;
    return loginScreen(audience, astro, undefined, notice);
  }

  if (which === 'login' && form) {
    const email = normalizeAddress(String(form.get('email') ?? ''));
    if (!looksLikeEmail(email)) return loginScreen(audience, astro, SIGNIN_COPY.badEmail, undefined, email);
    if (!(await turnstileOk(audience, form, astro))) return loginScreen(audience, astro, SIGNIN_COPY.botCheck, undefined, email);
    if (intent === 'code' || audience === 'customer') return issueCode(audience, email, 'login', tenantId, astro);
    return passwordSignIn(audience, email, String(form.get('password') ?? ''), tenantId, astro);
  }

  if (which === 'code' && astro.request.method === 'GET') return codeScreen(audience, astro, astro.url.searchParams.get('email') ?? undefined);
  if (which === 'code' && form) return submitCode(audience, form, 'login', tenantId, astro);

  if (which === 'forgot' && audience !== 'customer') {
    if (astro.request.method === 'GET') return forgotScreen(audience, astro);
    const email = normalizeAddress(String(form?.get('email') ?? ''));
    if (!looksLikeEmail(email)) return forgotScreen(audience, astro, SIGNIN_COPY.badEmail, email);
    if (!(await turnstileOk(audience, form, astro))) return forgotScreen(audience, astro, SIGNIN_COPY.botCheck, email);
    return issueCode(audience, email, 'reset', tenantId, astro);
  }

  if (which === 'reset' && audience !== 'customer') {
    const ready = session && (session.purpose === 'set-password' || session.purpose === 'reset');
    if (!ready && form?.get('code')) return submitCode(audience, form, 'reset', tenantId, astro);
    if (!ready) {
      const email = String(form?.get('email') ?? astro.url.searchParams.get('email') ?? '') || undefined;
      return codeScreen(audience, astro, email, astro.request.method === 'POST' ? SIGNIN_COPY.badCode : undefined, p.reset);
    }
    if (astro.request.method === 'GET') return resetScreen(audience, astro);
    return saveNewPassword(audience, session, form, astro);
  }

  if (which === 'logout') {
    if (astro.request.method === 'GET') {
      if (!session) return astro.redirect(p.login, 303);
      const cancelHref = session.purpose === 'session' ? p.home : p.login;
      if (audience === 'operator' || audience === 'admin') {
        return present(audience, astro, operatorLogoutScreen({ action: p.logout, cancelHref }));
      }
      const body = screen({
        kicker: KICKER[audience],
        heading: 'Sign out',
        lead: 'Sign out of this device?',
        body: logoutBody({ action: p.logout, cancelHref }),
      });
      return page('Sign out', body);
    }
    if (session) await deleteSession(session.id);
    clearCookie(astro.cookies, audience, secure);
    return astro.redirect(p.login, 303);
  }

  if (which === 'security') {
    if (!session || session.purpose !== 'session') return astro.redirect(p.login, 303);
    if (astro.request.method === 'POST' && form?.get('everywhere') === '1') {
      await deleteOtherSessions(audience, session.email, null);
      clearCookie(astro.cookies, audience, secure);
      return astro.redirect(p.login, 303);
    }
    let notice = '';
    let error = '';
    if (astro.request.method === 'POST' && audience !== 'customer') {
      const outcome = await changePassword(audience, session, form, astro);
      if (outcome === 'ok') notice = SIGNIN_COPY.passwordChanged;
      else error = outcome;
    }
    if (audience === 'operator' || audience === 'admin') {
      return present(
        audience,
        astro,
        operatorSecurityScreen({
          action: p.security,
          homeHref: p.home,
          error: error || undefined,
          notice: notice || undefined,
          backLabel: audience === 'admin' ? 'Back to home' : 'Back to stores',
        }),
      );
    }
    const body = screen({
      kicker: KICKER[audience],
      heading: 'Security',
      lead: audience === 'customer' ? 'Sign out of every device that is using this account.' : 'Change your password, or sign out everywhere.',
      error: error || undefined,
      notice: notice || undefined,
      body: (audience === 'customer' ? '' : setPasswordBody({ action: p.security, current: true })) + securityExtra({ logoutAllAction: p.security }),
    });
    return page('Security', body);
  }

  if (which === 'stores' && audience === 'admin') {
    if (!session || session.purpose !== 'session') return astro.redirect(p.login, 303);
    if (form) {
      const storeId = String(form.get('store') ?? '');
      const stores = await findStoresForAdminEmail(session.email);
      if (stores.includes(storeId)) {
        await setSessionTenant(session.id, storeId);
        const tenant = await activeTenantById(storeId, platformDb());
        if (tenant && tenant.hostnames.length > 0) return astro.redirect(`${storeOrigin(tenant)}/app`, 303);
        return astro.redirect(p.home, 303);
      }
    }
    const stores = await findStoresForAdminEmail(session.email);
    const cards = [];
    for (const id of stores) {
      const tenant = await activeTenantById(id, platformDb());
      if (!tenant) continue;
      const external = tenant.hostnames.length > 0 && !tenant.hostnames.includes(astro.url.hostname);
      cards.push({ id, name: tenant.name, href: external ? `${storeOrigin(tenant)}/app` : null });
    }
    const body = screen({
      kicker: KICKER.admin,
      heading: 'Your stores',
      lead: 'Choose a store. Access stays with that store.',
      body: storesBody(cards, p.stores),
    });
    return page('Your stores', body);
  }

  return astro.redirect(p.login, 303);
}

async function passwordSignIn(audience: Audience, email: string, password: string, tenantId: string | null, astro: AuthAstro): Promise<Response | OperatorScreen> {
  const ipKey = await throttleIpKey(astro.request);
  const now = Math.floor(Date.now() / 1000);
  const wait = await passwordCooldown(platformDb(), email, ipKey, now);
  if (wait > 0) return loginScreen(audience, astro, SIGNIN_COPY.passwordWait(Math.max(1, Math.ceil(wait / 60))), undefined, email);
  let secret: string;
  try {
    secret = pepper();
  } catch {
    console.error(JSON.stringify({ event: 'auth_unconfigured' }));
    return loginScreen(audience, astro, SIGNIN_COPY.badPassword, undefined, email);
  }
  const account = await getAccount(email);
  const stored = account?.password_record;
  const result = stored ? await verifyPassword(password, stored, secret) : { ok: false, rehash: false };
  if (!stored) await verifyPassword(password, await dummyHashFor(secret), secret);
  if (!result.ok || !(await allowed(audience, email, tenantId))) {
    if (!result.ok) await recordPasswordFailure(platformDb(), email, ipKey, now);
    return loginScreen(audience, astro, SIGNIN_COPY.badPassword, undefined, email);
  }
  await clearPasswordFailures(platformDb(), email, ipKey);
  if (result.rehash) await savePassword(email, await hashPassword(password, secret));
  const purpose = account?.must_set_password ? 'set-password' : 'session';
  const session = await createSession({ kind: audience, email, purpose, activeTenantId: tenantId });
  setCookie(astro.cookies, audience, session.id, secureOf(astro.url));
  if (purpose === 'set-password') return astro.redirect(paths(audience).reset, 303);
  return astro.redirect(await land(audience, email, session.id, tenantId), 303);
}

async function submitCode(audience: Audience, form: FormData, purpose: 'login' | 'reset', tenantId: string | null, astro: AuthAstro): Promise<Response | OperatorScreen> {
  const email = normalizeAddress(String(form.get('email') ?? ''));
  const code = String(form.get('code') ?? '').trim();
  const scopedTenant = audience === 'customer' ? tenantId : null;
  const again = purpose === 'reset' ? paths(audience).reset : paths(audience).code;
  if (!looksLikeEmail(email) || !/^\d{6}$/.test(code)) return codeScreen(audience, astro, email, SIGNIN_COPY.badCode, again);
  let secret: string;
  try {
    secret = pepper();
  } catch {
    console.error(JSON.stringify({ event: 'auth_unconfigured' }));
    return codeScreen(audience, astro, email, SIGNIN_COPY.badCode, again);
  }
  const row = await latestCode(email, audience, purpose, scopedTenant);
  const verdict = judgeCode(
    row ? { hash: row.code_hash, expiresAt: row.expires_at, attempts: row.attempts, usedAt: row.used_at } : null,
    await hashCode(code, secret),
    Math.floor(Date.now() / 1000),
  );
  if (row && verdict.row) await applyCodeVerdict(row.id, verdict.row);
  if (verdict.verdict !== 'ok' || !(await allowed(audience, email, tenantId))) return codeScreen(audience, astro, email, SIGNIN_COPY.badCode, again);
  const account = await getAccount(email);
  const needsPassword = audience !== 'customer' && (!account?.password_record || account.must_set_password === 1);
  const sessionPurpose = purpose === 'reset' ? 'reset' : needsPassword ? 'set-password' : 'session';
  const session = await createSession({ kind: audience, email, purpose: sessionPurpose, activeTenantId: scopedTenant });
  setCookie(astro.cookies, audience, session.id, secureOf(astro.url));
  if (sessionPurpose !== 'session') return astro.redirect(paths(audience).reset, 303);
  return astro.redirect(await land(audience, email, session.id, tenantId), 303);
}

async function saveNewPassword(audience: Audience, session: SessionRow, form: FormData | null, astro: AuthAstro): Promise<Response | OperatorScreen> {
  const password = String(form?.get('password') ?? '');
  const confirm = String(form?.get('confirm') ?? '');
  const policy = passwordPolicyMessage(passwordPolicy(password));
  if (policy) return resetScreen(audience, astro, policy);
  if (password !== confirm) return resetScreen(audience, astro, SIGNIN_COPY.passwordMismatch);
  let secret: string;
  try {
    secret = pepper();
  } catch {
    console.error(JSON.stringify({ event: 'auth_unconfigured' }));
    return resetScreen(audience, astro, 'Sign-in is not available right now.');
  }
  await savePassword(session.email, await hashPassword(password, secret));
  const resetting = session.purpose === 'reset';
  if (resetting) {
    await deleteOtherSessions(audience, session.email, null);
    clearCookie(astro.cookies, audience, secureOf(astro.url));
    await sendChangedMail(audience, session.email, astro);
    return astro.redirect(`${paths(audience).login}?saved=1`, 303);
  }
  await setSessionPurpose(session.id, 'session');
  return astro.redirect(await land(audience, session.email, session.id, astro.locals.tenant?.id ?? session.active_tenant_id), 303);
}

async function changePassword(audience: Audience, session: SessionRow, form: FormData | null, astro: AuthAstro): Promise<string> {
  const currentPassword = String(form?.get('current') ?? '');
  const password = String(form?.get('password') ?? '');
  const confirm = String(form?.get('confirm') ?? '');
  const policy = passwordPolicyMessage(passwordPolicy(password));
  if (policy) return policy;
  if (password !== confirm) return SIGNIN_COPY.passwordMismatch;
  const secret = pepper();
  const account = await getAccount(session.email);
  const check = account?.password_record ? await verifyPassword(currentPassword, account.password_record, secret) : { ok: false, rehash: false };
  if (!check.ok) return 'Current password is incorrect.';
  await savePassword(session.email, await hashPassword(password, secret));
  await deleteOtherSessions(audience, session.email, session.id);
  await sendChangedMail(audience, session.email, astro);
  return 'ok';
}

export { noteHtml, CODE_TTL_SECONDS };

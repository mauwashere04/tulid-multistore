/**
 * Every signed-out screen, as one document. No inline style attributes: public/auth.css is the design,
 * the same paper, ink, and serif as the admin. A page never names a store.
 */
import { turnstileWidget } from './authTurnstile';

export const CODE_MINUTES = 10;

export const SIGNIN_COPY = {
  /** After any valid-looking address, whether or not an account exists. */
  sent: 'If that account exists, we sent a code.',
  codeLife: 'Codes last 10 minutes.',
  sendAnother: 'Send a new code',
  badCode: 'That code is invalid, expired, or already used.',
  /** A link that cannot be used. Links never sign anyone in. */
  invalidLink: 'This link is invalid, expired, or already used. Request a new one.',
  badEmail: 'Enter a valid email address.',
  badPassword: 'Email or password is incorrect.',
  passwordWait: (minutes: number) => `Too many attempts. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
  botCheck: 'Please complete the security check and try again.',
  tooManyRequests: 'Too many requests. Try again shortly.',
  passwordShort: 'Use at least 15 characters.',
  passwordMismatch: 'Type the same password in both fields.',
  passwordSaved: 'Password saved. Sign in with it.',
  passwordChanged: 'Your password was changed. Other sessions were signed out.',
} as const;

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

const SCRIPT = `(function(){document.querySelectorAll('[data-reveal]').forEach(function(btn){btn.addEventListener('click',function(){var input=document.getElementById(btn.getAttribute('data-reveal'));if(!input)return;var show=input.type==='password';input.type=show?'text':'password';btn.textContent=show?'Hide':'Show';});});})();`;

/** A whole page. `body` is markup from the helpers below. */
export function neutralDocument(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title><link rel="preload" href="/fonts/figtree-latin.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/sp-fonts.css"><link rel="stylesheet" href="/auth.css"></head><body class="auth"><main class="auth-main">${body}</main><script>${SCRIPT}</script></body></html>`;
}

export const SIGNIN_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
} as const;

export function noteHtml(kind: 'ok' | 'error', text: string): string {
  const role = kind === 'error' ? 'alert' : 'status';
  return `<p class="auth-note auth-note-${kind === 'error' ? 'err' : 'ok'}" role="${role}">${escapeHtml(text)}</p>`;
}

function field(id: string, name: string, label: string, type: string, extra = ''): string {
  return `<label class="auth-label" for="${id}">${escapeHtml(label)}</label><input class="auth-input" id="${id}" name="${name}" type="${type}" ${extra}>`;
}

function passwordField(id: string, name: string, label: string, autocomplete: string, required = true): string {
  const req = required ? 'required ' : '';
  return `<div class="auth-pw"><label class="auth-label" for="${id}">${escapeHtml(label)}</label><input class="auth-input" id="${id}" name="${name}" type="password" autocomplete="${autocomplete}" maxlength="128" ${req}><button type="button" class="auth-reveal" data-reveal="${id}">Show</button></div>`;
}

function button(label: string, intent: string, secondary = false): string {
  const cls = secondary ? 'auth-btn auth-btn-secondary' : 'auth-btn';
  return `<button class="${cls}" type="submit" name="intent" value="${intent}">${escapeHtml(label)}</button>`;
}

export interface ScreenOpts {
  kicker: string;
  heading: string;
  lead?: string;
  error?: string;
  notice?: string;
  body: string;
}

export function screen(opts: ScreenOpts): string {
  return [
    `<p class="auth-brand">Storepier</p>`,
    `<p class="auth-kicker">${escapeHtml(opts.kicker)}</p>`,
    `<h1 class="auth-h1">${escapeHtml(opts.heading)}</h1>`,
    opts.lead ? `<p class="auth-lead">${escapeHtml(opts.lead)}</p>` : '',
    `<div class="auth-card">`,
    opts.error ? noteHtml('error', opts.error) : '',
    opts.notice ? noteHtml('ok', opts.notice) : '',
    opts.body,
    `</div>`,
  ].join('');
}

/** Password form plus the code alternative. Customer pages do not use this. */
export function loginBody(opts: { action: string; forgotHref: string }): string {
  return [
    `<form method="POST" action="${escapeHtml(opts.action)}">`,
    field('email', 'email', 'Email', 'email', 'required autofocus autocomplete="username" maxlength="254"'),
    passwordField('password', 'password', 'Password', 'current-password'),
    button('Sign in', 'password'),
    `</form>`,
    `<form method="POST" action="${escapeHtml(opts.action)}">`,
    field('email-code', 'email', 'Email', 'email', 'required autocomplete="email" maxlength="254"'),
    button('Email me a code', 'code', true),
    `</form>`,
    `<p class="auth-fine"><a class="auth-link" href="${escapeHtml(opts.forgotHref)}">Forgot password</a></p>`,
    `<p class="auth-fine">${escapeHtml(SIGNIN_COPY.codeLife)}</p>`,
  ].join('');
}

export function codeRequestBody(opts: { action: string; turnstileSiteKey?: string | null }): string {
  return [
    `<form method="POST" action="${escapeHtml(opts.action)}">`,
    field('email', 'email', 'Email', 'email', 'required autofocus autocomplete="email" maxlength="254"'),
    turnstileWidget(opts.turnstileSiteKey),
    button('Email me a code', 'code'),
    `</form>`,
    `<p class="auth-fine">${escapeHtml(SIGNIN_COPY.codeLife)}</p>`,
  ].join('');
}

export function codeEntryBody(opts: { action: string; email?: string; resendHref: string }): string {
  const hidden = opts.email ? `<input type="hidden" name="email" value="${escapeHtml(opts.email)}">` : field('email', 'email', 'Email', 'email', 'required autocomplete="email" maxlength="254"');
  return [
    `<form method="POST" action="${escapeHtml(opts.action)}">`,
    hidden,
    field('code', 'code', 'Code', 'text', 'required inputmode="numeric" autocomplete="one-time-code" minlength="6" maxlength="6" pattern="[0-9]{6}"'),
    button('Sign in', 'code'),
    `</form>`,
    `<p class="auth-fine">${escapeHtml(SIGNIN_COPY.codeLife)}</p>`,
    `<p class="auth-fine"><a class="auth-link" href="${escapeHtml(opts.resendHref)}">${escapeHtml(SIGNIN_COPY.sendAnother)}</a></p>`,
  ].join('');
}

/**
 * The code a local dev server may show. Production (`dev: false`) returns an empty string and
 * does not interpolate the code, even if the caller has one.
 */
export function devAssistHtml(dev: boolean, code: string | null, action: string, email: string): string {
  if (!dev || !code) return '';
  return [
    `<div class="auth-dev">`,
    `<p class="auth-dev-label">Development code</p>`,
    `<p class="auth-code" data-testid="dev-code">${escapeHtml(code)}</p>`,
    `<form method="POST" action="${escapeHtml(action)}">`,
    `<input type="hidden" name="email" value="${escapeHtml(email)}">`,
    `<input type="hidden" name="code" value="${escapeHtml(code)}">`,
    `<input type="hidden" name="intent" value="code">`,
    `<button class="auth-btn" type="submit">Sign in now</button>`,
    `</form>`,
    `</div>`,
  ].join('');
}

export function setPasswordBody(opts: { action: string; current?: boolean }): string {
  return [
    `<form method="POST" action="${escapeHtml(opts.action)}">`,
    opts.current ? passwordField('current', 'current', 'Current password', 'current-password') : '',
    passwordField('password', 'password', 'New password', 'new-password'),
    passwordField('confirm', 'confirm', 'New password again', 'new-password'),
    button(opts.current ? 'Change password' : 'Save password', 'password'),
    `</form>`,
    `<p class="auth-fine">At least 15 characters. Any characters are fine.</p>`,
  ].join('');
}

export function logoutBody(opts: { action: string; cancelHref: string }): string {
  return [
    `<form method="POST" action="${escapeHtml(opts.action)}">`,
    button('Sign out', 'logout'),
    `</form>`,
    `<p class="auth-fine"><a class="auth-link" href="${escapeHtml(opts.cancelHref)}">Cancel</a></p>`,
  ].join('');
}

export function storesBody(stores: readonly { id: string; name: string; href: string | null }[], action: string): string {
  if (stores.length === 0) return `<p class="auth-lead">No stores are on this account yet.</p>`;
  return `<ul class="auth-list">${stores
    .map((store) => {
      if (store.href) {
        return `<li><a class="auth-btn" href="${escapeHtml(store.href)}">${escapeHtml(store.name)}</a></li>`;
      }
      return `<li><form method="POST" action="${escapeHtml(action)}"><input type="hidden" name="store" value="${escapeHtml(store.id)}"><button class="auth-btn" type="submit">${escapeHtml(store.name)}</button></form></li>`;
    })
    .join('')}</ul>`;
}

export function securityExtra(opts: { logoutAllAction: string }): string {
  return [
    `<form method="POST" action="${escapeHtml(opts.logoutAllAction)}">`,
    `<input type="hidden" name="everywhere" value="1">`,
    button('Sign out of all sessions', 'everywhere', true),
    `</form>`,
  ].join('');
}

/** Kept for the invite confirm page: a POST, never a GET, and it does not start a session by itself. */
export function confirmBody(opts: { heading: string; action: string; token: string; summary: string; button: string }): string {
  return screen({
    kicker: 'Store admin',
    heading: opts.heading,
    body: `<form method="POST" action="${escapeHtml(opts.action)}"><input type="hidden" name="token" value="${escapeHtml(opts.token)}"><p class="auth-lead">${escapeHtml(opts.summary)}</p><button class="auth-btn" type="submit">${escapeHtml(opts.button)}</button></form>`,
  });
}

export function invalidLinkBody(heading: string, loginHref: string): string {
  return screen({
    kicker: 'Store admin',
    heading,
    error: SIGNIN_COPY.invalidLink,
    body: `<p class="auth-fine"><a class="auth-link" href="${escapeHtml(loginHref)}">${escapeHtml(SIGNIN_COPY.sendAnother)}</a></p>`,
  });
}

/** @deprecated Magic-link form. Login pages use loginBody. Still built so a caller cannot drift the sent copy. */
export function signInFormBody(opts: { action: string; heading: string; label: string; error?: string }): string {
  return screen({
    kicker: 'Store admin',
    heading: opts.heading,
    error: opts.error,
    body: loginBody({ action: opts.action, forgotHref: `${opts.action.replace(/\/login$/, '')}/forgot` }),
  });
}

export function sentBody(heading: string): string {
  return screen({
    kicker: 'Store admin',
    heading,
    notice: SIGNIN_COPY.sent,
    lead: SIGNIN_COPY.codeLife,
    body: '',
  });
}

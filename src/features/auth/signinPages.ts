/**
 * The words and markup of the admin and operator sign-in surfaces, in one pure place.
 *
 * Why one place: sign-in must never reveal which stores or accounts exist. Every answer a visitor can get before they are
 * signed in is written here once, so "an address that exists" and "an address that does not" cannot drift into different
 * wording, and the neutral pages below carry no store name, slug or hostname at all. The documents are complete HTML pages
 * of their own (no storefront layout, which would show a store's name and menu), so a request that resolves to a real
 * store and one that resolves to nothing return the same bytes.
 */

/** What a visitor is told. These strings are the whole vocabulary of the sign-in answers. */
export const SIGNIN_COPY = {
  /** After ANY valid-looking address is submitted: an admin's, a stranger's, or one that belongs to no store. */
  sent: (minutes: number) => `If that account exists, we sent a link. It works once and expires in ${minutes} minutes.`,
  /** A link that cannot be used: bad signature, expired, already used, a store that is gone, an account since disabled. */
  invalidLink: 'This link is invalid, expired, or already used. Request a new one.',
  /** Depends only on what was typed, never on who exists. */
  badEmail: 'Enter a valid email address.',
  botCheck: 'Verification failed — please try again.',
  /** The sign-in rate limiter's answer (src/features/auth/rateLimit.ts) names no store, account or address. */
  tooManyRequests: 'Too many requests. Try again shortly.',
} as const;

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c]);

const STYLE =
  'font-family:system-ui,sans-serif;max-width:24rem;margin:15vh auto;padding:0 1rem;color:#111';
const NOTE = 'margin:0 0 1rem;padding:.6rem .75rem;border-radius:.4rem;font-size:.9rem';

/** A whole page. `body` is trusted markup built by the functions below (their dynamic values are already escaped). */
export function neutralDocument(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title></head><body style="${STYLE}">${body}</body></html>`;
}

export const noteHtml = (kind: 'ok' | 'error', text: string): string =>
  `<p role="${kind === 'error' ? 'alert' : 'status'}" style="${NOTE};${kind === 'error' ? 'background:#fef2f2;color:#b91c1c' : 'background:#f0fdf4;color:#166534'}">${escapeHtml(text)}</p>`;

/** The email form. `action` is a public admin path (adminPath('/login')), never a store address. */
export function signInFormBody(opts: { action: string; heading: string; label: string; error?: string }): string {
  return `<h1 style="font-size:1.25rem">${escapeHtml(opts.heading)}</h1>${opts.error ? noteHtml('error', opts.error) : ''}<form method="POST" action="${escapeHtml(opts.action)}"><label for="email">${escapeHtml(opts.label)}</label><br><input id="email" name="email" type="email" required autofocus autocomplete="email" maxlength="254" style="width:100%;padding:.5rem;margin:.5rem 0;box-sizing:border-box"><button type="submit" style="padding:.5rem 1rem">Email me a sign-in link</button></form>`;
}

export const sentBody = (heading: string, minutes: number): string =>
  `<h1 style="font-size:1.25rem">${escapeHtml(heading)}</h1>${noteHtml('ok', SIGNIN_COPY.sent(minutes))}`;

export const invalidLinkBody = (heading: string, loginHref: string): string =>
  `<h1 style="font-size:1.25rem">${escapeHtml(heading)}</h1>${noteHtml('error', SIGNIN_COPY.invalidLink)}<p><a href="${escapeHtml(loginHref)}">Back to sign in</a></p>`;

/** The "press to continue" page a valid emailed link lands on (a GET must not spend the link, see verify.astro). */
export function confirmBody(opts: { heading: string; action: string; token: string; summary: string; button: string }): string {
  return `<h1 style="font-size:1.25rem">${escapeHtml(opts.heading)}</h1><form method="POST" action="${escapeHtml(opts.action)}"><input type="hidden" name="token" value="${escapeHtml(opts.token)}"><p>${escapeHtml(opts.summary)}</p><button type="submit" style="padding:.5rem 1rem">${escapeHtml(opts.button)}</button></form>`;
}

/** Headers every sign-in page carries: never cached, never indexed, and no Referer to leak the link's token onward. */
export const SIGNIN_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
} as const;

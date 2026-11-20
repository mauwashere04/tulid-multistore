import type { AstroCookies } from 'astro';
import { adminPath } from '../../config/addressing';
import { WORDING_FIELDS, isEmailKind, type EmailKind, type WordingErrors, type WordingValues } from './wording';

/**
 * Keeping what the owner typed when an email's save is refused. The same idea as the category editor's draft
 * (features/categories/contentDraft.ts): the form posts to an API route and answers with a redirect, which carries no form
 * values, so the route stashes the email's fields (and its errors) in a short-lived cookie scoped to the Emails page, and the
 * page reads it once and shows the fields as typed with their errors inline.
 *
 * A cookie holds about 4 KB, so the two long fields are cut to what fits. That only matters for a value over its limit, which
 * the editor's script refuses before it is posted, so a script-free post keeps the first part of it.
 */

const COOKIE = 'email_draft';
/** Encoded bytes for the whole value, under the ~4 KB a browser keeps, with room for the cookie's own name and flags. */
const BUDGET = 3200;
const ERROR_MAX = 240;

export interface EmailDraft {
  kind: EmailKind;
  values: WordingValues;
  errors: WordingErrors;
}

export function stashEmailDraft(cookies: AstroCookies, draft: EmailDraft): void {
  const errors: WordingErrors = {};
  for (const field of WORDING_FIELDS) {
    const message = draft.errors[field];
    if (message) errors[field] = message.slice(0, ERROR_MAX);
  }
  const values: WordingValues = { ...draft.values };
  for (const field of WORDING_FIELDS) values[field] = values[field].slice(0, 1000);
  const encode = () => JSON.stringify({ k: draft.kind, v: values, e: errors });
  // Shorten the longest field until the whole fits.
  for (let guard = 0; guard < 400 && encodeURIComponent(encode()).length > BUDGET; guard += 1) {
    const longest = WORDING_FIELDS.reduce((a, b) => (values[b].length > values[a].length ? b : a));
    if (values[longest].length === 0) break;
    values[longest] = values[longest].slice(0, Math.floor(values[longest].length * 0.8));
  }
  cookies.set(COOKIE, encode(), {
    path: adminPath('/emails'),
    maxAge: 120,
    httpOnly: true,
    sameSite: 'lax',
  });
}

/** The pending draft, if any, and clear it. A malformed cookie is treated as no draft. */
export function takeEmailDraft(cookies: AstroCookies): EmailDraft | null {
  const raw = cookies.get(COOKIE)?.value;
  if (!raw) return null;
  cookies.delete(COOKIE, { path: adminPath('/emails') });
  try {
    const parsed = JSON.parse(raw) as { k?: unknown; v?: Record<string, unknown>; e?: Record<string, unknown> };
    if (!isEmailKind(parsed.k)) return null;
    const values = { subject: '', heading: '', intro: '', buttonLabel: '', footerNote: '' } as WordingValues;
    const errors: WordingErrors = {};
    for (const field of WORDING_FIELDS) {
      const value = parsed.v?.[field];
      if (typeof value === 'string') values[field] = value.slice(0, 1000);
      const message = parsed.e?.[field];
      if (typeof message === 'string') errors[field] = message.slice(0, ERROR_MAX);
    }
    return { kind: parsed.k, values, errors };
  } catch {
    return null;
  }
}

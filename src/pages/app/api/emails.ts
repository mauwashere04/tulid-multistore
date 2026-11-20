import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { audit } from '../../../features/auth/audit';
import { adminPath } from '../../../config/addressing';
import {
  EMAIL_SPECS,
  FIELD_RULES,
  FORM_FIELDS,
  WORDING_FIELDS,
  isEmailKind,
  isWordingField,
  parseWording,
  type WordingField,
} from '../../../features/email/wording';
import { resetEmailWording, saveEmailWording } from '../../../features/email/wordingStore';
import { stashEmailDraft } from '../../../features/email/wordingDraft';

export const prerender = false;

/**
 * POST /app/api/emails — save one email's wording, or reset one part of it to the built-in text.
 *
 * The same shape as the category editor's save: everything is read and checked BEFORE anything is written, a refusal stashes
 * what was typed (and its errors) in a draft cookie for the Emails page to show inline, and the answer is always a redirect
 * back to the page. Every statement is scoped to THIS store by tenantDb(); the email is named by a fixed list, never by
 * the request.
 */
export const POST: APIRoute = async ({ request, cookies, locals, redirect }) => {
  const form = await request.formData();
  const kind = String(form.get('kind') ?? '');
  const page = adminPath('/emails');
  if (!isEmailKind(kind)) return redirect(page, 303);
  const spec = EMAIL_SPECS[kind];
  const back = () => redirect(`${page}#${kind}`, 303);
  const flash = (message: string) =>
    cookies.set('flash', message, { path: page, maxAge: 15, httpOnly: true, sameSite: 'lax' });

  const typed: Partial<Record<WordingField, string>> = {};
  for (const field of WORDING_FIELDS) {
    const value = form.get(FORM_FIELDS[field]);
    typed[field] = typeof value === 'string' ? value : '';
  }
  const parsed = parseWording(typed);
  const db = tenantDb();

  const reset = String(form.get('_reset') ?? '');
  if (reset !== '') {
    if (!isWordingField(reset)) return back();
    await resetEmailWording(db, kind, reset);
    // Never the content: the audit trail records that the wording changed, not what it said.
    await audit(locals.admin, 'settings_changed', 'email_wording', { email: kind, reset }, request);
    // The other parts keep what was typed in them, unsaved, so a reset never throws away an edit in progress.
    const values = { ...(parsed.ok ? parsed.value : parsed.values), [reset]: '' };
    stashEmailDraft(cookies, { kind, values, errors: {} });
    flash(`${spec.label}: ${FIELD_RULES[reset].label.toLowerCase()} is back to the built-in text.`);
    return back();
  }

  if (!parsed.ok) {
    stashEmailDraft(cookies, { kind, values: parsed.values, errors: parsed.errors });
    return back();
  }

  await saveEmailWording(db, kind, parsed.value);
  await audit(locals.admin, 'settings_changed', 'email_wording', { email: kind }, request);
  flash(`${spec.label} saved.`);
  return back();
};

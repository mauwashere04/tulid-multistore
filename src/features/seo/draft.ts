import type { AstroCookies } from 'astro';
import { adminPath } from '../../config/addressing';
import { ITEM_SEO_FIELDS, type ItemSeoErrors } from './seo';

/**
 * Keeping what the owner typed when a product, category or page save is refused because of its SEO fields.
 *
 * Those three forms post to an API route and answer with a redirect back to the edit page, and a redirect carries no form
 * values. So the route stashes the SEO block (and its errors) in a short-lived cookie scoped to the admin, and the edit
 * page reads it once and shows the fields as typed with their errors inline. Nothing else on the form is kept this way:
 * the rest of those forms keep their existing behaviour.
 */

const COOKIE = 'seo_draft';
// A cookie holds about 4 KB. The fields are small by design; this only bounds a hostile or pasted-in value.
const KEEP = { [ITEM_SEO_FIELDS.title]: 300, [ITEM_SEO_FIELDS.description]: 700, [ITEM_SEO_FIELDS.image]: 220 } as const;

export interface SeoDraft {
  values: Record<string, string>;
  errors: ItemSeoErrors;
}

export function stashSeoDraft(cookies: AstroCookies, draft: SeoDraft): void {
  const values: Record<string, string> = {};
  for (const [field, max] of Object.entries(KEEP)) values[field] = (draft.values[field] ?? '').slice(0, max);
  cookies.set(COOKIE, JSON.stringify({ values, errors: draft.errors }), {
    path: adminPath(),
    maxAge: 120,
    httpOnly: true,
    sameSite: 'lax',
  });
}

/** The pending draft, if any, and clear it. A malformed cookie is treated as no draft. */
export function takeSeoDraft(cookies: AstroCookies): SeoDraft | null {
  const raw = cookies.get(COOKIE)?.value;
  if (!raw) return null;
  cookies.delete(COOKIE, { path: adminPath() });
  try {
    const parsed = JSON.parse(raw) as Partial<SeoDraft>;
    const values: Record<string, string> = {};
    for (const field of Object.keys(KEEP)) values[field] = typeof parsed.values?.[field] === 'string' ? parsed.values[field] : '';
    const errors: ItemSeoErrors = {};
    for (const field of ['title', 'description', 'image'] as const) {
      const message = parsed.errors?.[field];
      if (typeof message === 'string') errors[field] = message.slice(0, 300);
    }
    return { values, errors };
  } catch {
    return null;
  }
}

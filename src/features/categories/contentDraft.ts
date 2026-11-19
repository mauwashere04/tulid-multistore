import type { AstroCookies } from 'astro';
import { adminPath } from '../../config/addressing';
import type { CategoryContentErrors, CategoryContentValues } from './content';

/**
 * Keeping what the owner typed when a category save is refused because of its image or description.
 *
 * The category form posts to an API route and answers with a redirect back to the edit page, and a redirect carries no
 * form values. So the route stashes this block (and its errors) in a short-lived cookie scoped to the admin, and the edit
 * page reads it once and shows the fields as typed with their errors inline. It is the same idea as the Search & sharing
 * draft (features/seo/draft.ts), in its own cookie.
 *
 * A cookie holds about 4 KB, so the description is cut to whatever fits. That only matters for a description that is already
 * over its limit, which the editor's script refuses before it is ever posted; a script-free post keeps its first part.
 */

const COOKIE = 'category_draft';
/** Encoded bytes for the whole value, under the ~4 KB a browser keeps, with room for the cookie's own name and flags. */
const BUDGET = 3200;
const ERROR_MAX = 240;

export interface CategoryContentDraft {
  values: CategoryContentValues;
  errors: CategoryContentErrors;
}

const FIELDS = ['image', 'imageAlt', 'description'] as const;

export function stashCategoryDraft(cookies: AstroCookies, draft: CategoryContentDraft): void {
  const errors: CategoryContentErrors = {};
  for (const field of FIELDS) {
    const message = draft.errors[field];
    if (message) errors[field] = message.slice(0, ERROR_MAX);
  }
  const encode = (description: string) =>
    JSON.stringify({
      v: { i: draft.values.image.slice(0, 220), a: draft.values.alt.slice(0, 300), d: description, b: draft.values.banner ? 1 : 0 },
      e: errors,
    });
  let description = draft.values.description;
  while (description.length > 0 && encodeURIComponent(encode(description)).length > BUDGET) {
    description = description.slice(0, Math.floor(description.length * 0.8));
  }
  cookies.set(COOKIE, encode(description), {
    path: adminPath(),
    maxAge: 120,
    httpOnly: true,
    sameSite: 'lax',
  });
}

/** The pending draft, if any, and clear it. A malformed cookie is treated as no draft. */
export function takeCategoryDraft(cookies: AstroCookies): CategoryContentDraft | null {
  const raw = cookies.get(COOKIE)?.value;
  if (!raw) return null;
  cookies.delete(COOKIE, { path: adminPath() });
  try {
    const parsed = JSON.parse(raw) as { v?: Record<string, unknown>; e?: Record<string, unknown> };
    const text = (value: unknown): string => (typeof value === 'string' ? value : '');
    const errors: CategoryContentErrors = {};
    for (const field of FIELDS) {
      const message = parsed.e?.[field];
      if (typeof message === 'string') errors[field] = message.slice(0, ERROR_MAX);
    }
    return {
      values: { image: text(parsed.v?.i), alt: text(parsed.v?.a), description: text(parsed.v?.d), banner: parsed.v?.b === 1 },
      errors,
    };
  } catch {
    return null;
  }
}

/**
 * The JSON answer of the page and blog save routes when the visual editor saves in the background (M8C part C).
 *
 * The routes keep their form contract: a plain form post still gets a redirect to the edit page with `?error=`,
 * `?warning=` or `?saved=1`. The editor script sends `X-Requested-With: ve-fetch` and gets the same outcome as JSON, so
 * both paths run the same validation and write the same data.
 */

export const VE_FETCH_HEADER = 'x-requested-with';
export const VE_FETCH_VALUE = 've-fetch';

export interface ContentReply {
  /** False when the save was refused or only partly done. */
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** The page or post state after the save (true = visible to shoppers), when the save got that far. */
  published: boolean | null;
  /** The slug the server settled on, when the save got that far. */
  slug: string | null;
  /** Where a plain form post would have gone. The editor reloads there after "Save and publish". */
  redirect: string;
}

export function wantsJson(request: Request): boolean {
  return request.headers.get(VE_FETCH_HEADER) === VE_FETCH_VALUE;
}

/** Turns the query a route would redirect with (`?error=..`, `?warning=..`, `?saved=1`) into the JSON reply. */
export function replyFromQuery(
  query: string,
  redirect: string,
  extra: { published?: boolean; slug?: string } = {},
): ContentReply {
  const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query);
  const error = params.get('error');
  const warning = params.get('warning');
  return {
    ok: !error,
    errors: error ? [error] : [],
    warnings: warning ? [warning] : [],
    published: extra.published ?? null,
    slug: extra.slug ?? null,
    redirect,
  };
}

/** Type guard for the browser: is `value` a reply with the shape above? */
export function isContentReply(value: unknown): value is ContentReply {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  const strings = (x: unknown) => Array.isArray(x) && x.every((item) => typeof item === 'string');
  return (
    typeof v.ok === 'boolean' &&
    strings(v.errors) &&
    strings(v.warnings) &&
    (v.published === null || typeof v.published === 'boolean') &&
    (v.slug === null || typeof v.slug === 'string') &&
    typeof v.redirect === 'string'
  );
}

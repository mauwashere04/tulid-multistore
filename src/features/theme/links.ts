/**
 * Link fields of the theme editor (a hero's "Button link", a newsletter's sign-up address, ...).
 *
 * These are plain `text` fields in a theme manifest, so nothing in the schema says "this is a URL". They are recognised by
 * id (`button_href`, `secondary_href`, `signup_action`, `*_url`, `*_link`) and checked here, ONCE, for the server (which
 * refuses to save a bad one) and for the editor's browser script (which says so before the owner has to wait for a save).
 *
 * Allowed: nothing (no link), a path on the store (`/products`), an in-page anchor (`#reviews`), and `https:`, `mailto:`
 * or `tel:` links. Everything else is refused, above all `javascript:` and `data:`, which would run script when a shopper
 * clicks the button, and `//host` / `/\host`, which look like paths but leave the store.
 */

/** A schema field id that holds a link. */
const LINK_FIELD = /(?:^|_)(?:href|url|link|action)$/;

export const isLinkFieldId = (fieldId: string): boolean => LINK_FIELD.test(fieldId);

export const LINK_ERROR = 'Use a link that starts with /, #, https://, mailto: or tel:';

// A control character anywhere is refused: browsers drop tabs and newlines inside a URL, so "/<TAB>/evil.com" is "//evil.com".
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const SAFE_PROTOCOLS = new Set(['https:', 'mailto:', 'tel:']);

/** True when `value` may be stored in a link field. An empty value is allowed: it means "no link". */
export function isAllowedLink(value: string): boolean {
  const href = value.trim();
  if (href === '') return true;
  if (CONTROL.test(href)) return false;
  if (href.startsWith('/')) return !href.startsWith('//') && !href.includes('\\');
  if (href.startsWith('#')) return true;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (!SAFE_PROTOCOLS.has(url.protocol)) return false;
  // "https://" or "mailto:" with nothing after it is not a link.
  return url.protocol === 'https:' ? url.hostname !== '' : url.pathname !== '';
}

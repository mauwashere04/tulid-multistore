/**
 * Owner-pasted tracking code (Google tag / GA4, Meta Pixel) printed in the
 * storefront <head>. Stored as the `head_code` setting; '' means off.
 */

export const HEAD_CODE_MAX = 20000;

const TOO_LONG = `Head code is too long (max ${HEAD_CODE_MAX} characters).`;
const BAD_TAGS = 'Head code must not contain <html>, <head>, </head> or <body> tags.';

export type HeadCodeResult = { ok: true; value: string } | { ok: false; error: string };

/** Trim and check a pasted snippet. Document-structure tags would break the page, so they are refused. */
export function validateHeadCode(raw: string): HeadCodeResult {
  const value = raw.trim();
  if (value === '') return { ok: true, value };
  if (value.length > HEAD_CODE_MAX) return { ok: false, error: TOO_LONG };
  if (/<html|<head|<\/head|<body/i.test(value)) return { ok: false, error: BAD_TAGS };
  return { ok: true, value };
}

/** Print only real storefront views: never when empty, never in an admin preview. */
export function shouldPrintHeadCode(input: { headCode: string; preview: boolean }): boolean {
  return input.headCode !== '' && !input.preview;
}

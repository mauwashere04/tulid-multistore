import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SEO,
  DEFAULT_TITLE_FORMAT,
  DESCRIPTION_MAX,
  TITLE_FORMAT_MAX,
  TITLE_MAX,
  clampText,
  faviconTypeError,
  faviconWarnings,
  formatTitle,
  iconMimeType,
  isImageKey,
  parseItemSeo,
  parseSeoSettings,
  seoRows,
  shareImageWarnings,
  titleFormatError,
  validateSeoForm,
  type SeoErrors,
} from './seo';

const errorsOf = (input: Record<string, string>): SeoErrors => {
  const r = validateSeoForm(input);
  return r.ok ? {} : r.errors;
};

describe('title format', () => {
  it('defaults to "{page} | {store}"', () => {
    expect(DEFAULT_TITLE_FORMAT).toBe('{page} | {store}');
    expect(formatTitle(DEFAULT_TITLE_FORMAT, 'Blue Mug', 'Acme')).toBe('Blue Mug | Acme');
  });

  it('puts the name and the store wherever the format says', () => {
    expect(formatTitle('{store}: {page}', 'Blue Mug', 'Acme')).toBe('Acme: Blue Mug');
    expect(formatTitle('{page}', 'Blue Mug', 'Acme')).toBe('Blue Mug');
    expect(formatTitle('Buy {page} - {page} at {store}', 'Mug', 'Acme')).toBe('Buy Mug - Mug at Acme');
  });

  it('never re-expands what a name contains, or treats it as a replacement pattern', () => {
    expect(formatTitle('{page} | {store}', '{store} $& $1', 'Acme')).toBe('{store} $& $1 | Acme');
  });

  it('falls back to the default for a format that is empty or invalid', () => {
    expect(formatTitle('', 'Mug', 'Acme')).toBe('Mug | Acme');
    expect(formatTitle('no placeholder', 'Mug', 'Acme')).toBe('Mug | Acme');
    expect(formatTitle('{page} {nope}', 'Mug', 'Acme')).toBe('Mug | Acme');
  });

  it('accepts only a format with {page} and no unknown placeholder', () => {
    expect(titleFormatError('')).toBeNull();
    expect(titleFormatError('{page} | {store}')).toBeNull();
    expect(titleFormatError('{page}')).toBeNull();
    expect(titleFormatError('{store}')).toMatch(/needs \{page\}/);
    expect(titleFormatError('{page} {shop}')).toMatch(/Unknown placeholder \{shop\}/);
    expect(titleFormatError(`{page}${'x'.repeat(TITLE_FORMAT_MAX)}`)).toMatch(/characters/);
  });
});

describe('clampText', () => {
  it('flattens whitespace and leaves short text alone', () => {
    expect(clampText('  a \n  b\t c ', 50)).toBe('a b c');
  });
  it('cuts on a word with an ellipsis, within the limit', () => {
    const out = clampText('word '.repeat(60), DESCRIPTION_MAX);
    expect(out.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(out.endsWith('…')).toBe(true);
    expect(out).not.toMatch(/wor…$/);
  });
});

describe('store settings storage', () => {
  it('has the documented defaults: index on, default format, nothing else set', () => {
    expect(DEFAULT_SEO).toEqual({ homeTitle: '', homeDescription: '', titleFormat: '{page} | {store}', shareImageKey: '', faviconKey: '', indexing: true });
    expect(parseSeoSettings(new Map())).toEqual(DEFAULT_SEO);
  });

  it('round-trips through its rows, storing defaults by absence', () => {
    const seo = { homeTitle: 'Acme: mugs', homeDescription: 'Hand-made mugs.', titleFormat: '{store} - {page}', shareImageKey: 'media/aa.png', faviconKey: 'media/bb.png', indexing: false };
    const rows = seoRows(seo);
    expect(Object.fromEntries(rows)).toEqual({
      seo_home_title: 'Acme: mugs',
      seo_home_description: 'Hand-made mugs.',
      seo_title_format: '{store} - {page}',
      seo_share_image: 'media/aa.png',
      seo_favicon: 'media/bb.png',
      seo_indexing: '0',
    });
    const map = new Map(rows.filter((r): r is [string, string] => r[1] !== null));
    expect(parseSeoSettings(map)).toEqual(seo);
    // Defaults write nothing.
    expect(seoRows(DEFAULT_SEO).every(([, value]) => value === null)).toBe(true);
  });

  it('drops anything corrupt instead of rendering it', () => {
    const map = new Map([
      ['seo_title_format', '{page} {bogus}'],
      ['seo_share_image', '../../etc/passwd'],
      ['seo_favicon', 'javascript:alert(1)'],
      ['seo_home_title', 'x'.repeat(500)],
      ['seo_indexing', 'maybe'],
    ]);
    expect(parseSeoSettings(map)).toMatchObject({ titleFormat: DEFAULT_TITLE_FORMAT, shareImageKey: '', faviconKey: '', indexing: true });
    expect(parseSeoSettings(map).homeTitle).toHaveLength(TITLE_MAX);
  });
});

describe('store form validation (limits are enforced on the server)', () => {
  const ok = { home_title: 'Acme', home_description: 'Mugs.', title_format: '', share_image: '', favicon: '', indexing: '1' };

  it('accepts a good form and normalizes an empty format to the default', () => {
    const r = validateSeoForm(ok);
    expect(r.ok && r.value).toEqual({ ...DEFAULT_SEO, homeTitle: 'Acme', homeDescription: 'Mugs.' });
  });

  it('reads the indexing checkbox: present = on, absent = off', () => {
    const on = validateSeoForm({ ...ok, indexing: '1' });
    expect(on.ok && on.value.indexing).toBe(true);
    const { indexing: _omitted, ...withoutIndexing } = ok;
    const off = validateSeoForm(withoutIndexing);
    expect(off.ok && off.value.indexing).toBe(false);
  });

  it('title: 70 characters at most', () => {
    expect(errorsOf({ ...ok, home_title: 'x'.repeat(TITLE_MAX) }).homeTitle).toBeUndefined();
    expect(errorsOf({ ...ok, home_title: 'x'.repeat(TITLE_MAX + 1) }).homeTitle).toContain(String(TITLE_MAX));
  });

  it('description: 160 characters at most', () => {
    expect(errorsOf({ ...ok, home_description: 'x'.repeat(DESCRIPTION_MAX) }).homeDescription).toBeUndefined();
    expect(errorsOf({ ...ok, home_description: 'x'.repeat(DESCRIPTION_MAX + 1) }).homeDescription).toContain(String(DESCRIPTION_MAX));
  });

  it('refuses a bad title format and a malformed image key, all at once', () => {
    const errors = errorsOf({ ...ok, title_format: 'no placeholder', share_image: '../x', favicon: 'a b' });
    expect(Object.keys(errors).sort()).toEqual(['favicon', 'shareImage', 'titleFormat']);
  });
});

describe('item fields', () => {
  it('accepts empty fields (everything falls back)', () => {
    expect(parseItemSeo({})).toEqual({ ok: true, value: { metaTitle: '', metaDescription: '', shareImageKey: '' } });
  });

  it('trims, and enforces 70 / 160 on the server', () => {
    const good = parseItemSeo({ seo_title: '  Blue Mug  ', seo_description: ' Nice. ', seo_image: 'media/aa.png' });
    expect(good).toEqual({ ok: true, value: { metaTitle: 'Blue Mug', metaDescription: 'Nice.', shareImageKey: 'media/aa.png' } });
    const bad = parseItemSeo({ seo_title: 'x'.repeat(71), seo_description: 'y'.repeat(161), seo_image: 'not a key!' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(Object.keys(bad.errors).sort()).toEqual(['description', 'image', 'title']);
      // What was typed comes back so the form can keep it.
      expect(bad.values.seo_title).toHaveLength(71);
      expect(bad.values.seo_description).toHaveLength(161);
    }
  });

  it('limits are inclusive', () => {
    expect(parseItemSeo({ seo_title: 'x'.repeat(70), seo_description: 'y'.repeat(160) }).ok).toBe(true);
  });
});

describe('image rules', () => {
  it('knows a media key from anything else', () => {
    for (const good of ['media/0123456789abcdef0123.png', 'media/x.webp', 'products/a-b_c.jpg']) expect(isImageKey(good), good).toBe(true);
    for (const bad of ['', '/etc/passwd', '../x', 'a/../b', 'has space.png', 'x'.repeat(201), 'a\u0000b']) expect(isImageKey(bad), bad).toBe(false);
  });

  it('warns about a share image under 600×315 and only then', () => {
    expect(shareImageWarnings({ width: 599, height: 400 })).toHaveLength(1);
    expect(shareImageWarnings({ width: 800, height: 314 })).toHaveLength(1);
    expect(shareImageWarnings({ width: 600, height: 315 })).toEqual([]);
    expect(shareImageWarnings({ width: 1200, height: 630 })).toEqual([]);
    expect(shareImageWarnings({ width: null, height: null })).toEqual([]);
    expect(shareImageWarnings(null)).toEqual([]);
    expect(shareImageWarnings({ width: 500, height: 200 })[0]).toContain('1200×630');
  });

  it('warns about a favicon that is not square, or smaller than 48×48', () => {
    expect(faviconWarnings({ width: 64, height: 64 })).toEqual([]);
    expect(faviconWarnings({ width: 48, height: 48 })).toEqual([]);
    expect(faviconWarnings({ width: 32, height: 32 })).toHaveLength(1);
    expect(faviconWarnings({ width: 64, height: 48 })).toHaveLength(1);
    expect(faviconWarnings({ width: 32, height: 16 })).toHaveLength(2);
    expect(faviconWarnings(null)).toEqual([]);
  });

  it('takes a PNG or an ICO as a favicon, and nothing else', () => {
    for (const type of ['image/png', 'image/x-icon', 'image/vnd.microsoft.icon', 'IMAGE/PNG']) expect(faviconTypeError(type), type).toBeNull();
    for (const type of ['image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', '', null, undefined]) expect(faviconTypeError(type), String(type)).toMatch(/PNG or ICO/);
  });

  it('gives the favicon link its type from the file extension', () => {
    expect(iconMimeType('media/aa.png')).toBe('image/png');
    expect(iconMimeType('media/aa.ICO')).toBe('image/x-icon');
    expect(iconMimeType('media/aa.jpg')).toBeNull();
  });
});

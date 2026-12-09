import { describe, expect, it } from 'vitest';
import { validateThemeDocument, validateThemeZip, THEME_PACKAGE_MESSAGES, THEME_ZIP_LIMITS } from './package';
import type { ThemeManifest } from '../../themes/types';

const manifest = {
  id: 'sari',
  name: 'Sari',
  version: '1.0.0',
  contract: 'storefront-1',
  settings_schema: [
    { id: 'color_brand', type: 'color', label: 'Brand', default: '#12352b', cssVar: '--color-brand' },
    { id: 'logo', type: 'image', label: 'Logo', default: null },
  ],
  sections: {
    hero: {
      label: 'Hero',
      schema: [
        { id: 'heading', type: 'text', label: 'Heading', default: 'Welcome' },
        { id: 'image', type: 'image', label: 'Image', default: null },
      ],
    },
  },
  templates: { index: ['hero'] },
  fonts: [{ id: 'figtree', family: 'Figtree', stack: 'sans-serif', files: [], license: 'OFL-1.1' }],
} as ThemeManifest;

const ctx = {
  bases: new Map([['sari', manifest]]),
  mediaKeys: new Set(['theme/logo.png']),
  collections: new Set<string>(),
};

const example = {
  format: 'storepier-theme-data',
  formatVersion: 1,
  name: 'My theme',
  base: 'sari',
  settings: { color_brand: '#12352B' },
  sections: [{ id: 's1', type: 'hero', settings: { heading: 'Hello' } }],
};

const inflate = async (data: Uint8Array) => data;

function u16(n: number): number[] {
  return [n & 255, (n >> 8) & 255];
}
function u32(n: number): number[] {
  return [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
}
function join(parts: Array<number[] | Uint8Array>): Uint8Array {
  const chunks = parts.map((part) => (part instanceof Uint8Array ? part : Uint8Array.from(part)));
  const out = new Uint8Array(chunks.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of chunks) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
function zipStored(files: { name: string; text: string; flag?: number }[]): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const data = encoder.encode(file.text);
    const local = join([
      u32(0x04034b50),
      u16(20),
      u16(file.flag ?? 0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(data.length),
      u32(data.length),
      u16(name.length),
      u16(0),
      name,
      data,
    ]);
    const central = join([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(file.flag ?? 0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(data.length),
      u32(data.length),
      u16(name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      name,
    ]);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cd = join(centrals);
  const eocd = join([u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cd.length), u32(offset), u16(0)]);
  return join([...locals, cd, eocd]);
}

describe('theme package', () => {
  it('accepts a theme-data json document', () => {
    const result = validateThemeDocument(example, ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.base).toBe('sari');
    expect(result.data.name).toBe('My theme');
    expect(result.data.settings.color_brand).toBe('#12352b');
    expect(result.data.sections[0]?.settings.heading).toBe('Hello');
  });

  it('accepts a zip with storepier-theme.json at the root', async () => {
    const bytes = zipStored([{ name: 'storepier-theme.json', text: JSON.stringify(example) }]);
    const result = await validateThemeZip(bytes, inflate, ctx);
    expect(result.ok).toBe(true);
  });

  it('rejects the wrong format', () => {
    const result = validateThemeDocument({ ...example, format: 'other' }, ctx);
    expect(result).toEqual({ ok: false, error: THEME_PACKAGE_MESSAGES.format });
  });

  it('rejects an unknown base', () => {
    const result = validateThemeDocument({ ...example, base: 'nope' }, ctx);
    expect(result).toEqual({ ok: false, error: THEME_PACKAGE_MESSAGES.base });
  });

  it('rejects a bad colour', () => {
    const result = validateThemeDocument({ ...example, settings: { color_brand: 'red' } }, ctx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('#rrggbb');
  });

  it('rejects an unknown section type', () => {
    const result = validateThemeDocument(
      { ...example, sections: [{ id: 's1', type: 'banner', settings: {} }] },
      ctx,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('banner');
  });

  it('rejects a zip that contains theme code', async () => {
    const bytes = zipStored([
      { name: 'storepier-theme.json', text: JSON.stringify(example) },
      { name: 'Header.astro', text: '---' },
    ]);
    const result = await validateThemeZip(bytes, inflate, ctx);
    expect(result).toEqual({ ok: false, error: THEME_PACKAGE_MESSAGES.code });
  });

  it('rejects a document over 200 KB', () => {
    const result = validateThemeDocument('x'.repeat(THEME_ZIP_LIMITS.json + 1), ctx);
    expect(result).toEqual({ ok: false, error: THEME_PACKAGE_MESSAGES.tooBig });
  });

  it('rejects an encrypted zip', async () => {
    const bytes = zipStored([{ name: 'storepier-theme.json', text: JSON.stringify(example), flag: 1 }]);
    const result = await validateThemeZip(bytes, inflate, ctx);
    expect(result).toEqual({ ok: false, error: THEME_PACKAGE_MESSAGES.encrypted });
  });
});

import { describe, expect, it } from 'vitest';
import { LINK_ERROR, isAllowedLink, isLinkFieldId } from './links';
import { coerceField, readEditorForm } from './editor';
import { safeHref } from './sections';
import type { SettingField, ThemeManifest } from '../../themes/types';
import type { ThemeInstall } from './installs';

// A link a shopper can click is a script-injection door if it can be `javascript:`. The renderer already drops a bad link
// (safeHref), but the editor used to save it silently and show "Saved", so the owner never learned the button was dead.
// These tests pin the rule the SERVER now enforces on every save (the autosave included) and that the editor repeats.
describe('isAllowedLink', () => {
  it.each(['', '   ', '/', '/products', '/products?sort=new#top', '#reviews', 'https://example.com/a?b=1', 'mailto:hi@shop.com', 'tel:+639171234567'])(
    'allows %j',
    (value) => expect(isAllowedLink(value)).toBe(true),
  );

  it.each([
    'javascript:alert(1)',
    ' JavaScript:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'http://example.com',
    '//evil.example.com',
    '/\\evil.example.com',
    '/\t/evil.example.com',
    'https://',
    'mailto:',
    'ftp://example.com',
    'products',
    'example.com',
  ])('refuses %j', (value) => expect(isAllowedLink(value)).toBe(false));
});

describe('isLinkFieldId', () => {
  it('recognises the manifest ids that hold a link, and nothing else', () => {
    for (const id of ['button_href', 'secondary_href', 'signup_action', 'logo_url', 'cta_link', 'href']) expect(isLinkFieldId(id)).toBe(true);
    for (const id of ['heading', 'button_label', 'subheading', 'hrefs_note', 'eyebrow']) expect(isLinkFieldId(id)).toBe(false);
  });
});

const manifest = { fonts: [] } as unknown as ThemeManifest;
const linkField: SettingField = { id: 'button_href', type: 'text', label: 'Button link', default: '/products' };
const labelField: SettingField = { id: 'button_label', type: 'text', label: 'Button label', default: 'Shop' };

describe('coerceField on a link field', () => {
  it('stores a good link trimmed and refuses a script link', () => {
    expect(coerceField(linkField, '  /products ', manifest, new Set())).toBe('/products');
    expect(coerceField(linkField, 'javascript:alert(1)', manifest, new Set())).toBeUndefined();
  });

  it('leaves an ordinary text field alone, whatever it contains', () => {
    expect(coerceField(labelField, 'javascript:alert(1)', manifest, new Set())).toBe('javascript:alert(1)');
  });
});

describe('readEditorForm with a bad link', () => {
  const heroManifest = {
    id: 't',
    fonts: [],
    settings_schema: [],
    sections: { hero: { label: 'Hero', schema: [linkField, labelField] } },
    templates: {},
  } as unknown as ThemeManifest;
  const themes = { t: { id: 't', manifest: heroManifest } } as never;
  const existing = {
    id: 'i',
    themeId: 't',
    name: 'Draft',
    settings: {},
    sections: [{ id: 's_1', type: 'hero', settings: { button_href: '/products', button_label: 'Shop' } }],
  } as unknown as ThemeInstall;

  const formWith = (href: string) => {
    const form = new FormData();
    form.set('theme_id', 't');
    form.append('order', 's_1');
    form.set('type_s_1', 'hero');
    form.set('sec_s_1_button_href', href);
    form.set('sec_s_1_button_label', 'Shop now');
    return form;
  };

  it('reports the field by its form name, keeps the old link and never stores the script', () => {
    const result = readEditorForm(formWith('javascript:alert(1)'), existing, themes, new Set(), new Map(), { kind: 'save' });
    expect(result.fieldErrors).toEqual({ sec_s_1_button_href: LINK_ERROR });
    expect(result.sections[0].settings.button_href).toBe('/products');
    expect(JSON.stringify(result)).not.toContain('javascript:');
  });

  it('reports nothing for a good link', () => {
    const result = readEditorForm(formWith('https://example.com'), existing, themes, new Set(), new Map(), { kind: 'save' });
    expect(result.fieldErrors).toEqual({});
    expect(result.sections[0].settings.button_href).toBe('https://example.com');
  });
});

describe('safeHref (what a shopper is actually given)', () => {
  it('passes every link the editor accepts and drops the rest', () => {
    expect(safeHref('/products')).toBe('/products');
    expect(safeHref('#reviews')).toBe('#reviews');
    expect(safeHref('mailto:hi@shop.com')).toBe('mailto:hi@shop.com');
    expect(safeHref('tel:+639171234567')).toBe('tel:+639171234567');
    expect(safeHref('https://example.com')).toBe('https://example.com/');
    expect(safeHref('javascript:alert(1)')).toBe('');
    expect(safeHref('//evil.example.com')).toBe('');
  });
});

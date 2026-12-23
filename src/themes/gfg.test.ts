import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { THEMES, THEME_IDS } from './registry';
import { THEME_CARD_COPY, HIDDEN_FROM_PICKER, pickerThemes } from './picker';
import { THEMES_WITH_PREVIEW_IMAGE, themePreviewSrc, themeWireId } from './previews';
import { DEFAULT_THEME_ID, getTheme } from './resolve';
import { defaultSectionsFor, defaultsFor } from '../features/theme/editor';
import { benefitsModel, newsletterModel, resolveSection, reviewsModel } from '../features/theme/sections';

const ids = (list: { id: string }[]) => list.map((theme) => theme.id);
const GFG = getTheme('gfg');

describe('gfg registration', () => {
  it('is in the registry beside every theme it must not break', () => {
    // Protects the stores already on a launch template: adding a theme must not drop or rename another.
    expect(THEME_IDS).toEqual(expect.arrayContaining(['sari', 'court', 'bloom', 'essentials', 'essentials-fork', 'gfg']));
    expect(THEMES.gfg?.id).toBe('gfg');
  });

  it('resolves by id and still falls back to the default for an unknown id', () => {
    expect(getTheme('gfg').id).toBe('gfg');
    expect(getTheme('nope').id).toBe(DEFAULT_THEME_ID);
    expect(getTheme('constructor').id).toBe(DEFAULT_THEME_ID);
  });

  it('provides the six storefront components, a layout, and a stylesheet at its versioned path', () => {
    for (const name of ['Header', 'Footer', 'Catalog', 'ProductCard', 'ProductDetail', 'ContentPage'] as const) {
      expect(GFG.components[name], name).toBeTruthy();
    }
    expect(GFG.Layout).toBeTruthy();
    expect(GFG.cssHref).toBe(`/_themes/gfg/${GFG.manifest.version}/theme.css`);
  });

  it('has a component for every section its manifest declares, and an index template', () => {
    expect(Object.keys(GFG.sections).sort()).toEqual(Object.keys(GFG.manifest.sections).sort());
    expect(GFG.templates.index).toBeTruthy();
  });

  it('starts a new store on hero, categories, a product grid, benefits and the newsletter band', () => {
    const types = defaultSectionsFor(GFG.manifest).map((section) => section.type);
    expect(types).toEqual(['hero', 'categories', 'product-grid', 'benefits', 'newsletter']);
  });
});

describe('gfg in the theme picker', () => {
  it('is listed after Sari, Court and Bloom for a store on the default theme', () => {
    expect(ids(pickerThemes())).toEqual(['sari', 'court', 'bloom', 'gfg']);
  });

  it('keeps Essentials and Essentials Fork hidden unless a store is already on them', () => {
    expect(HIDDEN_FROM_PICKER.has('gfg')).toBe(false);
    expect(ids(pickerThemes('essentials'))).toEqual(['sari', 'court', 'bloom', 'gfg', 'essentials']);
    expect(ids(pickerThemes('gfg'))).toEqual(['sari', 'court', 'bloom', 'gfg']);
  });

  it('has card copy and a font pair for every listed theme', () => {
    for (const theme of pickerThemes()) {
      const copy = THEME_CARD_COPY[theme.id];
      expect(copy?.description, theme.id).toBeTruthy();
      expect(copy?.fontPair, theme.id).toBeTruthy();
    }
    expect(THEME_CARD_COPY.gfg?.fontPair).toBe('Work Sans');
  });

  it('shows a thumbnail for Sari, Court, Bloom and gfg, and the CSS wireframe for anything else', () => {
    expect(THEMES_WITH_PREVIEW_IMAGE).toEqual(['sari', 'court', 'bloom', 'gfg']);
    expect(themePreviewSrc('sari')).toBe('/theme-previews/theme-sari-desktop.jpg');
    expect(themePreviewSrc('court')).toBe('/theme-previews/theme-court-desktop.jpg');
    expect(themePreviewSrc('bloom')).toBe('/theme-previews/theme-bloom-desktop.jpg');
    expect(themePreviewSrc('gfg')).toBe('/theme-previews/theme-gfg-desktop.svg');
    expect(themePreviewSrc('essentials')).toBeNull();
    expect(themePreviewSrc('constructor')).toBeNull();
    expect(themePreviewSrc(undefined)).toBeNull();
    expect(themeWireId('gfg')).toBe('gfg');
    expect(themeWireId('essentials')).toBe('plain');
    expect(themeWireId(undefined)).toBe('plain');
  });

  it('has a real, non-empty file in public/ behind every thumbnail it points at', () => {
    // Protects against the card pointing at a picture that was never copied in, which leaves only the wireframe.
    const folder = new URL('../../public/theme-previews/', import.meta.url);
    const present = readdirSync(folder);
    for (const id of THEMES_WITH_PREVIEW_IMAGE) {
      const name = themePreviewSrc(id)!.replace('/theme-previews/', '');
      expect(present, name).toContain(name);
      expect(readFileSync(new URL(name, folder), 'utf8').length, name).toBeGreaterThan(500);
    }
  });
});

describe('gfg section models', () => {
  const values = (type: string, stored: Record<string, string | number | boolean | null> = {}) =>
    resolveSection(GFG.manifest.sections[type]!.schema, stored);

  it('builds four benefits from the defaults and skips an emptied slot', () => {
    expect(benefitsModel(values('benefits')).items.map((item) => item.icon)).toEqual(['athlete', 'durable', 'shipping', 'returns']);
    const emptied = benefitsModel(values('benefits', { title_2: '', body_2: '' }));
    expect(emptied.items).toHaveLength(3);
  });

  it('renders no reviews until a real quote is entered, and clamps the rating', () => {
    expect(reviewsModel(values('reviews')).items).toEqual([]);
    const model = reviewsModel(values('reviews', { quote_1: 'Holds up.', name_1: 'A. Athlete', rating_1: 4, quote_2: '   ' }));
    expect(model.items).toEqual([{ quote: 'Holds up.', name: 'A. Athlete', role: '', rating: 4 }]);
    expect(reviewsModel(values('reviews', { quote_1: 'x', rating_1: 99 })).items[0]?.rating).toBe(5);
  });

  it('only posts the newsletter form to an https address', () => {
    expect(newsletterModel(values('newsletter')).signupAction).toBe('');
    expect(newsletterModel(values('newsletter', { signup_action: 'https://example.com/join' })).signupAction).toBe('https://example.com/join');
    expect(newsletterModel(values('newsletter', { signup_action: '/api/join' })).signupAction).toBe('');
    expect(newsletterModel(values('newsletter', { signup_action: 'javascript:alert(1)' })).signupAction).toBe('');
    expect(newsletterModel(values('newsletter', { button_href: '//evil.example' })).buttonHref).toBe('');
  });

  it('seeds a store with the manifest defaults', () => {
    const defaults = defaultsFor(GFG.manifest.settings_schema);
    expect(defaults.color_brand).toBe('#206602');
    expect(defaults.color_dark).toBe('#171A14');
    expect(defaults.radius).toBe(8);
  });
});

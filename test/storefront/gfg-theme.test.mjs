import { afterEach, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CONTRACT_FILES, SETTING_TYPES, packageThemes, registrySource, themeCssHref, validatePackage } from '../../scripts/theme-registry.mjs';
import { themeCss } from '../../scripts/theme-css.mjs';
import { discoverThemeIds } from '../../scripts/themes.mjs';

// Deliberately .mjs: reads the filesystem, and tsconfig.compilerOptions.types is pinned to the Cloudflare types.
// Same reason as boundary.test.mjs.

const GFG_DIR = 'src/themes/gfg';
const manifest = JSON.parse(readFileSync(`${GFG_DIR}/theme.json`, 'utf8'));
const tokens = readFileSync(`${GFG_DIR}/tokens.css`, 'utf8');
const themeCssSource = readFileSync(`${GFG_DIR}/assets/theme.css`, 'utf8');

const roots = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
});

/** A throwaway project root holding a copy of the gfg package, with theme.json rewritten by `change`. */
function fixture(change) {
  const root = mkdtempSync(join(tmpdir(), 'gfg-theme-'));
  roots.push(root);
  mkdirSync(join(root, 'src/themes'), { recursive: true });
  cpSync(GFG_DIR, join(root, 'src/themes/gfg'), { recursive: true });
  const copy = JSON.parse(readFileSync(`${GFG_DIR}/theme.json`, 'utf8'));
  change(copy);
  writeFileSync(join(root, 'src/themes/gfg/theme.json'), JSON.stringify(copy));
  return root;
}

describe('gfg theme.json', () => {
  it('passes the package validator the build runs', () => {
    expect(() => validatePackage('gfg')).not.toThrow();
    expect(manifest).toMatchObject({ id: 'gfg', name: 'Go Fitness Gear', version: expect.stringMatching(/^1\.\d+\.\d+$/), contract: 'storefront-1' });
  });

  it('ships every file the storefront contract needs', () => {
    // validatePackage checks existence; this names what it is checking so a rename fails loudly here too.
    expect(CONTRACT_FILES).toEqual(['Header', 'Footer', 'Catalog', 'ProductCard', 'ProductDetail', 'ContentPage']);
    expect(() => validatePackage('gfg')).not.toThrow();
  });

  it('is found by discovery and compiled into the generated registry', () => {
    expect(discoverThemeIds()).toContain('gfg');
    expect(packageThemes().map((theme) => theme.id)).toEqual(
      expect.arrayContaining(['bloom', 'court', 'essentials', 'essentials-fork', 'gfg', 'sari']),
    );
    const source = registrySource();
    expect(source).toContain("'gfg': {");
    expect(source).toContain(`cssHref: '${themeCssHref(manifest)}'`);
    expect(source).toContain("import GfgSectionNewsletter from './gfg/sections/newsletter.astro';");
    // The file the app imports is the one the generator writes, so a hand edit that drifts is caught.
    expect(readFileSync('src/themes/registry.ts', 'utf8')).toBe(source);
  });

  it('declares only known setting types, unique ids, and sane defaults', () => {
    const fontIds = new Set(manifest.fonts.map((font) => font.id));
    const all = [manifest.settings_schema, ...Object.values(manifest.sections).map((section) => section.schema)];
    for (const schema of all) {
      const seen = new Set();
      for (const field of schema) {
        expect(SETTING_TYPES, field.id).toContain(field.type);
        expect(seen.has(field.id), `duplicate ${field.id}`).toBe(false);
        seen.add(field.id);
        if (field.type === 'color') expect(field.default, field.id).toMatch(/^#[0-9a-fA-F]{6}$/);
        if (field.type === 'font') expect(fontIds.has(field.default), field.id).toBe(true);
        if (field.type === 'range') {
          expect(field.default, field.id).toBeGreaterThanOrEqual(field.min);
          expect(field.default, field.id).toBeLessThanOrEqual(field.max);
        }
      }
    }
  });

  it('keeps the default home page to declared sections', () => {
    for (const entry of manifest.templates.index) expect(manifest.sections[entry.split(':')[0]], entry).toBeTruthy();
  });

  it('rejects a bad contract version, a bad colour and an undeclared section', () => {
    expect(() => validatePackage('gfg', fixture((m) => { m.contract = 'storefront-9'; }))).toThrow(/contract/);
    expect(() => validatePackage('gfg', fixture((m) => { m.settings_schema[0].default = 'green'; }))).toThrow(/#rrggbb/);
    expect(() => validatePackage('gfg', fixture((m) => { delete m.sections.reviews; }))).toThrow(/reviews\.astro is not declared/);
  });

  it('rejects an id that does not match its directory and a font that does not exist', () => {
    expect(() => validatePackage('gfg', fixture((m) => { m.id = 'other'; }))).toThrow(/must equal the directory name/);
    expect(() => validatePackage('gfg', fixture((m) => { m.settings_schema.find((f) => f.id === 'font_body').default = 'ghost'; }))).toThrow(/not one of the theme's fonts/);
  });
});

describe('gfg CSS and token resolution', () => {
  const declared = new Set([...tokens.matchAll(/(--[a-z][a-z0-9-]*)\s*:/g)].map((match) => match[1]));

  it('declares every custom property a theme setting drives', () => {
    const fields = manifest.settings_schema.filter((field) => field.cssVar);
    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) expect(declared.has(field.cssVar), `${field.id} -> ${field.cssVar}`).toBe(true);
  });

  it('has editor defaults that match the stylesheet tokens, so a fresh store looks like the static CSS', () => {
    for (const field of manifest.settings_schema.filter((f) => f.cssVar && f.type === 'color')) {
      const match = tokens.match(new RegExp(`${field.cssVar}\\s*:\\s*(#[0-9a-fA-F]{6})`));
      expect(match?.[1].toLowerCase(), field.cssVar).toBe(field.default.toLowerCase());
    }
    const radius = manifest.settings_schema.find((field) => field.id === 'radius');
    expect(tokens).toMatch(new RegExp(`${radius.cssVar}\\s*:\\s*${radius.default}${radius.unit}`));
  });

  it('only reads custom properties the tokens file defines', () => {
    const used = [...themeCssSource.matchAll(/var\(\s*(--[a-z][a-z0-9-]*)/g)].map((match) => match[1]);
    expect(used.length).toBeGreaterThan(0);
    for (const name of new Set(used)) expect(declared.has(name), `${name} is read but never defined`).toBe(true);
  });

  it('starts its stylesheet from its own tokens and keeps the Shopify palette', () => {
    expect(themeCssSource.startsWith('@import "../tokens.css";')).toBe(true);
    for (const colour of ['#206602', '#171A14', '#F8F9FA', '#6ED95D']) expect(tokens.toUpperCase()).toContain(colour);
  });

  it('declares the tokens that generate utilities inside @theme, and the layout tokens outside it', () => {
    const theme = tokens.slice(tokens.indexOf('@theme'), tokens.indexOf('}', tokens.indexOf('@theme')));
    for (const name of ['--color-brand', '--color-paper', '--color-surface', '--font-sans', '--radius-lg']) expect(theme).toContain(`${name}:`);
    expect(theme).not.toContain('--prose-');
    expect(tokens).toContain(':root {');
  });

  it('selects gfg in its generated Tailwind entry and leaves every sibling out of the scan', () => {
    const css = themeCss('gfg');
    expect(css).toContain('This file selects: gfg');
    expect(css).toContain('@import "../../themes/gfg/tokens.css";');
    expect(css).not.toContain('@source not "../../themes/gfg"');
    for (const sibling of ['sari', 'court', 'bloom', 'essentials', 'essentials-fork']) {
      expect(css).toContain(`@source not "../../themes/${sibling}";`);
    }
    expect(readFileSync('src/styles/themes/gfg.css', 'utf8')).toBe(css);
  });

  it('is excluded from every sibling theme scan', () => {
    for (const sibling of ['sari', 'court', 'bloom']) {
      expect(themeCss(sibling)).toContain('@source not "../../themes/gfg";');
    }
  });
});

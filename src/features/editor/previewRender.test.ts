import { describe, expect, it } from 'vitest';
import { THEMES } from '../../themes/registry';
import { defaultsFor } from '../theme/editor';
import { buildThemeVars } from '../theme/vars';
import type { RenderedSection } from '../theme/sections';
import { previewThemeVars, renderFragment, wrapSection } from './previewRender';

const manifest = THEMES.gfg.manifest;
const section = (id: string, type: string): RenderedSection => ({ id, type, Component: null, model: { id } });

describe('preview fragment rendering', () => {
  it('wraps a section with its id and type, the same way the preview page does', () => {
    expect(wrapSection('s_a1b2c3', 'hero', '<p>x</p>')).toBe('<div data-ve-section="s_a1b2c3" data-ve-type="hero"><p>x</p></div>');
  });

  it('refuses an id or type that is not attribute-safe', () => {
    expect(wrapSection('a"b', 'hero', '<p>x</p>')).toBe('');
    expect(wrapSection('s_a1b2c3', 'he ro', '<p>x</p>')).toBe('');
    expect(wrapSection('', 'hero', '<p>x</p>')).toBe('');
  });

  it('renders sections in order through the given renderer', async () => {
    const seen: string[] = [];
    const html = await renderFragment([section('s_aaaaaa', 'hero'), section('s_bbbbbb', 'rich-text')], async (s) => {
      seen.push(s.id);
      return `<i>${s.type}</i>`;
    });
    expect(seen).toEqual(['s_aaaaaa', 's_bbbbbb']);
    expect(html).toBe(
      '<div data-ve-section="s_aaaaaa" data-ve-type="hero"><i>hero</i></div><div data-ve-section="s_bbbbbb" data-ve-type="rich-text"><i>rich-text</i></div>',
    );
  });

  it('renders nothing for no sections', async () => {
    expect(await renderFragment([], async () => 'x')).toBe('');
  });
});

describe('preview theme variables', () => {
  it('includes variables equal to the theme default, which the saved style may still override', () => {
    const settings = defaultsFor(manifest.settings_schema);
    expect(buildThemeVars(manifest, settings)).toBe('');
    const css = previewThemeVars(manifest, settings);
    expect(css).toContain('--color-brand:#206602');
    expect(css.startsWith(':root{')).toBe(true);
    expect(css.endsWith('}')).toBe(true);
  });

  it('carries a changed value', () => {
    const css = previewThemeVars(manifest, { ...defaultsFor(manifest.settings_schema), color_brand: '#112233', radius: 12 });
    expect(css).toContain('--color-brand:#112233');
    expect(css).toContain('--radius-lg:12px');
  });

  it('skips an invalid value and never emits characters that end a declaration or the style element', () => {
    const css = previewThemeVars(manifest, { ...defaultsFor(manifest.settings_schema), color_brand: 'red;}</style>' });
    expect(css).not.toContain('red');
    expect(css).not.toMatch(/[<>]/);
  });
});

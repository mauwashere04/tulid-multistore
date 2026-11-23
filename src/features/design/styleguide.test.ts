import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { styleguideStatus } from './styleguide';

const css = () => readFileSync(new URL('../../styles/sp.css', import.meta.url), 'utf8');

describe('admin styleguide', () => {
  it('is not served in production', () => {
    expect(styleguideStatus(false)).toBe(404);
    expect(styleguideStatus(true)).toBe(200);
  });

  it('keeps the approved admin tokens and leaves storefront themes out', () => {
    const sheet = css();
    expect(sheet).toContain('--sp-accent:#F2B23A');
    expect(sheet).toContain('--sp-forest:#12352B');
    expect(sheet).toContain('--sp-font-sans:\'Figtree\'');
    expect(sheet).toContain('--sp-font-display:\'Bricolage Grotesque\'');
    expect(sheet).not.toContain('[data-theme');
  });

  it('defines the handoff extension tokens and uses them', () => {
    const sheet = css();
    const tokens = [
      '--sp-text-disabled:#56635B',
      '--sp-border-input:#B9C6BD',
      '--sp-mango-edge:#D99A22',
      '--sp-focus-halo:#CFE1D8',
      '--sp-row-hover:#F8FAF7',
      '--sp-radius-dialog:16px',
      '--sp-shadow-dialog:0 24px 64px rgba(18,32,27,.28)',
      '--sp-danger-hover:#8E1B12',
      '--sp-input-h-touch:48px',
    ];
    for (const token of tokens) {
      expect(sheet).toContain(token);
      const name = token.slice(0, token.indexOf(':'));
      expect(sheet).toContain(`var(${name})`);
    }
    expect(sheet).toContain('prefers-reduced-motion');
    expect(sheet).toContain('decimal-leading-zero');
    expect(sheet).toContain('minmax(0, 1fr)');
  });

  it('keeps raw hex out of the shared components', () => {
    const dir = new URL('../../components/sp/', import.meta.url);
    const files = readdirSync(dir).filter((name) => name.endsWith('.astro'));
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      const text = readFileSync(new URL(name, dir), 'utf8').replace(/var\(--sp-[^)]+\)/g, '');
      expect(text, name).not.toMatch(/#[0-9A-Fa-f]{3,8}\b/);
    }
  });

  it('renders the products row and numbered empty steps', () => {
    const table = readFileSync(new URL('../../components/sp/DataTable.astro', import.meta.url), 'utf8');
    expect(table).toContain('indeterminate');
    expect(table).toContain('sku');
    expect(table).toContain('class="spark"');
    expect(table).toContain('More actions for');
    const empty = readFileSync(new URL('../../components/sp/EmptyState.astro', import.meta.url), 'utf8');
    expect(empty).toContain('<ol class="steps">');
    expect(empty).toContain('<b>{step.title}</b>');
  });
});

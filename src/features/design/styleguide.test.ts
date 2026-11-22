import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { styleguideStatus } from './styleguide';

describe('admin styleguide', () => {
  it('is not served in production', () => {
    expect(styleguideStatus(false)).toBe(404);
    expect(styleguideStatus(true)).toBe(200);
  });

  it('keeps the approved admin tokens and leaves storefront themes out', () => {
    const css = readFileSync(new URL('../../styles/sp.css', import.meta.url), 'utf8');
    expect(css).toContain('--sp-accent:#F2B23A');
    expect(css).toContain('--sp-forest:#12352B');
    expect(css).toContain('--sp-font-sans:\'Figtree\'');
    expect(css).toContain('--sp-font-display:\'Bricolage Grotesque\'');
    expect(css).not.toContain('[data-theme');
  });
});

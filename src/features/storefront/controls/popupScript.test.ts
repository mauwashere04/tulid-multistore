import { describe, expect, it } from 'vitest';
import { POPUP_SCRIPT } from './popupScript';

describe('popup script: the scroll trigger on a page too short to scroll', () => {
  it('is still valid JavaScript', () => {
    // Compiles only (nothing runs): a syntax slip in the inline script would otherwise show up as a popup that never opens.
    expect(() => new Function(POPUP_SCRIPT)).not.toThrow();
  });

  it('falls back to a delayed open when the page cannot scroll, and re-checks before opening', () => {
    const scrollBranch = POPUP_SCRIPT.slice(POPUP_SCRIPT.indexOf("if (type === 'scroll')"), POPUP_SCRIPT.indexOf("else if (type === 'exit')"));
    expect(scrollBranch).toContain('cannotScroll');
    expect(scrollBranch).toMatch(/setTimeout\(function \(\) \{\s*if \(cannotScroll\(\)\)/);
    expect(scrollBranch).toMatch(/\},\s*3000\)/);
    // The scroll listener is dropped before the delayed open, so the popup cannot fire twice.
    expect(scrollBranch).toMatch(/removeEventListener\('scroll', onScroll\);\s*fire\(0\);\s*\}\s*\}, 3000\)/);
  });

  it('keeps the normal scroll rule for pages that can scroll', () => {
    expect(POPUP_SCRIPT).toContain('(y / max) * 100 >= value');
  });
});

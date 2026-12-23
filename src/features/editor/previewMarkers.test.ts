import { describe, expect, it } from 'vitest';

/**
 * The visual editor's markers must never reach a shopper. The markers are the section wrappers (`data-ve-section`,
 * `data-ve-type`), the root (`data-ve-root`) and the bridge script (`<PreviewBridge />`, which loads `bridge.client`).
 * They belong to an admin previewing inside the editor, which is `Astro.locals.themePreview === true`.
 *
 * A unit test cannot render a whole storefront page (it needs a tenant and a database), so this pins the source, the same
 * way `src/pages/app/emails.test.ts` does: the three public documents keep the markers inside their `preview` branch only,
 * and no other storefront file (a layout, a theme, a section) carries them. The end-to-end check that a published page and
 * post carry no `[data-ve-section]` is in e2e/c7-pages.spec.ts and e2e/c8-blog.spec.ts.
 */

const everything = import.meta.glob(['/src/**/*.astro', '/src/**/*.ts', '!/src/**/*.test.ts', '!/src/**/*.d.ts'], {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

const MARKER = /data-ve-section|data-ve-root|data-ve-type|PreviewBridge|bridge\.client/;
const DOCUMENTS = ['/src/pages/index.astro', '/src/features/pages/PageDocument.astro', '/src/features/blog/PostDocument.astro'];

/** The source without its `preview ? ( ... ) :` branch and without import lines: what a shopper's page is built from. */
function shopperPart(path: string): string {
  const src = everything[path];
  const open = src.indexOf('preview ? (');
  const close = /<PreviewBridge \/>\s*<\/>\s*\) :/.exec(src);
  expect(open, `${path}: the preview branch`).toBeGreaterThan(-1);
  expect(close, `${path}: the end of the preview branch`).not.toBeNull();
  const outside = src.slice(0, open) + src.slice((close as RegExpExecArray).index + (close as RegExpExecArray)[0].length);
  return outside.replace(/^import .*$/gm, '');
}

describe('editor markers on public pages', () => {
  it('finds the sources it checks', () => {
    expect(Object.keys(everything).length).toBeGreaterThan(100);
    for (const path of DOCUMENTS) expect(everything[path], path).toBeTruthy();
  });

  it.each(DOCUMENTS)('%s: the markers sit only inside the preview branch', (path) => {
    expect(everything[path]).toMatch(/data-ve-section/);
    expect(everything[path]).toMatch(/<PreviewBridge \/>/);
    expect(shopperPart(path)).not.toMatch(MARKER);
  });

  it.each(DOCUMENTS)('%s: the preview branch is gated on the admin preview flag, and on nothing a shopper can send', (path) => {
    expect(everything[path]).toMatch(/const preview = Astro\.locals\.themePreview === true;/);
  });

  it('no other storefront file carries a marker or loads the bridge', () => {
    const allowed = (path: string) =>
      DOCUMENTS.includes(path) || path.startsWith('/src/features/editor/') || path === '/src/components/editor/VisualEditor.astro';
    const offenders = Object.entries(everything)
      .filter(([path, src]) => MARKER.test(src) && !allowed(path))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it('the preview banner in the layout is also for the preview flag only', () => {
    const layout = everything['/src/layouts/Layout.astro'];
    const banner = layout.indexOf('data-theme-preview');
    expect(banner).toBeGreaterThan(-1);
    expect(layout.lastIndexOf('Astro.locals.themePreview && (', banner)).toBeGreaterThan(-1);
  });

  it('only the preview component imports the bridge script', () => {
    const importers = Object.entries(everything)
      .filter(([, src]) => /bridge\.client/.test(src))
      .map(([path]) => path)
      .filter((path) => !path.endsWith('/bridge.client.ts'));
    expect(importers).toEqual(['/src/features/editor/PreviewBridge.astro']);
  });
});

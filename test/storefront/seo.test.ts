import { describe, expect, it } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import SeoHead from '../../src/features/seo/SeoHead.astro';
import { buildHead, type HeadContext, type PageSeoInput } from '../../src/features/seo/head';
import { DEFAULT_SEO, EMPTY_ITEM_SEO, type SeoSettings } from '../../src/features/seo/seo';

/**
 * The search and sharing tags a storefront page gets. SeoHead.astro writes what buildHead (features/seo/head.ts) decided;
 * Layout.astro renders it for every theme. This renders the real component and checks the markup.
 */

const ORIGIN = 'https://shop.example';

const context = (seo: Partial<SeoSettings> = {}, o: Partial<HeadContext> = {}): HeadContext => ({
  storeName: 'Acme',
  seo: { ...DEFAULT_SEO, ...seo },
  pathname: '/products/blue-mug',
  absoluteUrl: (path) => `${ORIGIN}${path}`,
  mediaUrl: (key) => `/images/${key}`,
  assetHref: (url) => url,
  ...o,
});

const render = async (page: PageSeoInput, seo: Partial<SeoSettings> = {}, o: Partial<HeadContext> = {}): Promise<string> =>
  (await AstroContainer.create()).renderToString(SeoHead as never, { props: { head: buildHead(page, context(seo, o)) } });

/** Every `<meta>` and `<link>` tag as an attribute map, and the title. */
function tags(html: string) {
  const attrs = (tag: string): Record<string, string> =>
    Object.fromEntries([...tag.matchAll(/([a-z:-]+)(?:="([^"]*)")?/g)].slice(1).map((m) => [m[1], m[2] ?? '']));
  return {
    metas: [...html.matchAll(/<meta\s[^>]*>/g)].map((m) => attrs(m[0])),
    links: [...html.matchAll(/<link\s[^>]*>/g)].map((m) => attrs(m[0])),
    title: /<title>([^<]*)<\/title>/.exec(html)?.[1],
  };
}
const meta = (html: string, key: 'name' | 'property', value: string) => tags(html).metas.find((m) => m[key] === value)?.content;

const product: PageSeoInput = {
  title: 'Blue Mug',
  description: 'A hand-made blue mug.',
  image: '/images/media/main.png',
  item: EMPTY_ITEM_SEO,
  ogType: 'product',
};

describe('the head of a product page', () => {
  it('outputs the title, description, canonical, Open Graph and Twitter tags', async () => {
    const html = await render(product, { shareImageKey: 'media/store.png', homeDescription: 'Acme sells mugs.' });
    const t = tags(html);
    expect(t.title).toBe('Blue Mug | Acme');
    expect(meta(html, 'name', 'description')).toBe('A hand-made blue mug.');
    expect(t.links.find((l) => l.rel === 'canonical')?.href).toBe(`${ORIGIN}/products/blue-mug`);
    expect(meta(html, 'property', 'og:type')).toBe('product');
    expect(meta(html, 'property', 'og:site_name')).toBe('Acme');
    expect(meta(html, 'property', 'og:title')).toBe('Blue Mug | Acme');
    expect(meta(html, 'property', 'og:description')).toBe('A hand-made blue mug.');
    expect(meta(html, 'property', 'og:url')).toBe(`${ORIGIN}/products/blue-mug`);
    expect(meta(html, 'property', 'og:image')).toBe(`${ORIGIN}/images/media/main.png`);
    expect(meta(html, 'name', 'twitter:card')).toBe('summary_large_image');
    expect(meta(html, 'name', 'twitter:title')).toBe('Blue Mug | Acme');
    expect(meta(html, 'name', 'twitter:description')).toBe('A hand-made blue mug.');
    expect(meta(html, 'name', 'twitter:image')).toBe(`${ORIGIN}/images/media/main.png`);
    expect(html).not.toContain('noindex');
  });

  it('is og:type website on every other page', async () => {
    expect(meta(await render({ title: 'Mugs' }), 'property', 'og:type')).toBe('website');
  });

  it("uses the item's own meta title, description and share image when it has them", async () => {
    const html = await render({
      ...product,
      item: { metaTitle: 'Hand-made blue mug', metaDescription: 'Typed by the owner.', shareImageKey: 'media/share.png' },
    });
    expect(tags(html).title).toBe('Hand-made blue mug');
    expect(meta(html, 'property', 'og:title')).toBe('Hand-made blue mug');
    expect(meta(html, 'name', 'description')).toBe('Typed by the owner.');
    expect(meta(html, 'property', 'og:image')).toBe(`${ORIGIN}/images/media/share.png`);
  });

  it('puts og:image and twitter:image on absolute URLs', async () => {
    const html = await render(product);
    expect(meta(html, 'property', 'og:image')).toMatch(/^https:\/\//);
    expect(meta(html, 'name', 'twitter:image')).toMatch(/^https:\/\//);
  });

  it('has a canonical with no query string', async () => {
    const html = await render({ ...product, canonical: `${ORIGIN}/products/blue-mug?utm_source=x&variant=2#reviews` });
    expect(tags(html).links.find((l) => l.rel === 'canonical')?.href).toBe(`${ORIGIN}/products/blue-mug`);
    expect(meta(html, 'property', 'og:url')).toBe(`${ORIGIN}/products/blue-mug`);
    expect(html).not.toMatch(/canonical[^>]*\?/);
  });
});

describe('never an empty tag', () => {
  const pages: Array<[string, PageSeoInput, Partial<SeoSettings>]> = [
    ['home, nothing set', {}, {}],
    ['a page with no description, no image', { title: 'About' }, {}],
    ['a product with everything', product, { shareImageKey: 'media/store.png', faviconKey: 'media/fav.png', homeDescription: 'Acme.' }],
    ['an item with empty overrides', { title: 'Mugs', item: EMPTY_ITEM_SEO }, { indexing: false }],
    ['a product that only has a store default image', { title: 'Mug', item: EMPTY_ITEM_SEO }, { shareImageKey: 'media/store.png' }],
  ];

  it.each(pages)('%s', async (_name, page, seo) => {
    const html = await render(page, seo, { pathname: '/' });
    expect(html).not.toMatch(/content=""/);
    expect(html).not.toMatch(/href=""/);
    expect(html).not.toMatch(/\scontent(\s|>)/);
    expect(html).not.toMatch(/<title><\/title>/);
    expect(tags(html).title?.trim()).toBeTruthy();
    for (const m of tags(html).metas) expect(Object.values(m).every((v) => v !== ''), JSON.stringify(m)).toBe(true);
    expect(meta(html, 'name', 'description')).toBeTruthy();
    expect(html).not.toContain('undefined');
  });

  it('leaves out the image tags when there is no image, and says "summary" rather than a large card with nothing in it', async () => {
    const html = await render({ title: 'About', item: EMPTY_ITEM_SEO });
    expect(html).not.toContain('og:image');
    expect(html).not.toContain('twitter:image');
    expect(meta(html, 'name', 'twitter:card')).toBe('summary');
  });
});

describe('search engines toggle', () => {
  it('adds noindex to the page when indexing is off, and only then', async () => {
    const off = await render(product, { indexing: false });
    expect(meta(off, 'name', 'robots')).toBe('noindex, nofollow');
    const on = await render(product, { indexing: true });
    expect(meta(on, 'name', 'robots')).toBeUndefined();
    expect(on).not.toContain('noindex');
  });
});

describe('favicon', () => {
  it('falls back to the platform icons when the store has not set one', async () => {
    const icons = tags(await render(product)).links.filter((l) => /icon/.test(l.rel));
    expect(icons.map((l) => l.href)).toEqual(['/favicon.ico', '/favicon.svg', '/apple-touch-icon.png']);
  });

  it("uses the store's own favicon in place of the default one", async () => {
    const icons = tags(await render(product, { faviconKey: 'media/fav.png' })).links.filter((l) => /icon/.test(l.rel));
    expect(icons.map((l) => [l.rel, l.href])).toEqual([
      ['icon', '/images/media/fav.png'],
      ['apple-touch-icon', '/apple-touch-icon.png'],
    ]);
    expect(icons[0].type).toBe('image/png');
  });
});

// ── where the head comes from ───────────────────────────────────────────────────────────────────────────────────

describe('one shared head for every theme', () => {
  const sources = import.meta.glob('/src/{layouts,themes}/**/*.{astro,ts}', { eager: true, query: '?raw', import: 'default' }) as Record<
    string,
    string
  >;
  const themeFiles = Object.keys(sources).filter((f) => f.startsWith('/src/themes/'));

  it('is rendered by Layout.astro, from buildHead, in the <head>', () => {
    const layout = sources['/src/layouts/Layout.astro'];
    expect(layout).toMatch(/import SeoHead from '..\/features\/seo\/SeoHead\.astro'/);
    expect(layout).toMatch(/buildHead\(/);
    const head = layout.slice(layout.indexOf('<head>'), layout.indexOf('</head>'));
    expect(head).toContain('<SeoHead head={head} />');
    // The head's own tags are not written in the layout either: one place decides them.
    expect(head).not.toMatch(/<title|rel="canonical"|property="og:|name="twitter:|name="description"|rel="icon"/);
  });

  it("is not written by any theme, so a theme can never bypass the owner's SEO settings or the noindex switch", () => {
    expect(themeFiles.length).toBeGreaterThan(20);
    const packaged = Object.keys(import.meta.glob('/src/themes/*/theme.json')).map((f) => f.replace('theme.json', 'Header.astro'));
    expect(packaged.length).toBeGreaterThan(0);
    expect(themeFiles.filter((f) => /\/Header\.astro$/.test(f))).toEqual(expect.arrayContaining(packaged));
    const owners = themeFiles.filter((f) =>
      /<title[\s>]|rel=["']canonical|property=["']og:|name=["']twitter:|name=["']description["']|name=["']robots["']|rel=["'](shortcut )?icon["']|apple-touch-icon|SeoHead|buildHead/.test(
        sources[f],
      ),
    );
    expect(owners).toEqual([]);
  });

  it("passes the item's fields from the product, category and page routes", () => {
    const pages = import.meta.glob('/src/pages/{products,categories,pages}/*.astro', { eager: true, query: '?raw', import: 'default' }) as Record<
      string,
      string
    >;
    for (const file of ['/src/pages/products/[slug].astro', '/src/pages/categories/[slug].astro']) {
      expect(pages[file], file).toMatch(/\sseo=\{/);
    }
    // The page route renders the same document the draft preview uses, and that document passes the item's SEO fields.
    expect(pages['/src/pages/pages/[slug].astro']).toContain('<PageDocument');
    const docs = import.meta.glob('/src/features/pages/PageDocument.astro', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
    expect(docs['/src/features/pages/PageDocument.astro']).toMatch(/\sseo=\{/);
    expect(pages['/src/pages/products/[slug].astro']).toContain('ogType="product"');
  });
});

import { describe, expect, it } from 'vitest';
import { buildHead, DEFAULT_ICONS, stripQueryAndHash, type HeadContext, type PageSeoInput } from './head';
import { DEFAULT_SEO, EMPTY_ITEM_SEO, defaultSiteDescription, formatTitle, type ItemSeo, type SeoSettings } from './seo';
import { categorySeoFallbacks } from '../storefront/categoryIntro';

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

const item = (o: Partial<ItemSeo> = {}): ItemSeo => ({ ...EMPTY_ITEM_SEO, ...o });
const head = (page: PageSeoInput, seo: Partial<SeoSettings> = {}, o: Partial<HeadContext> = {}) => buildHead(page, context(seo, o));

describe('title fallback order', () => {
  it('1. the item\'s meta title, used exactly as typed (the format is not applied)', () => {
    expect(head({ title: 'Blue Mug', item: item({ metaTitle: 'Hand-made blue mug' }) }).title).toBe('Hand-made blue mug');
  });
  it("2. the item's name in the store's title format", () => {
    expect(head({ title: 'Blue Mug', item: item() }).title).toBe('Blue Mug | Acme');
    expect(head({ title: 'Blue Mug' }, { titleFormat: '{store} / {page}' }).title).toBe('Acme / Blue Mug');
  });
  it('on the home page: the home title as typed, then the store name', () => {
    expect(head({}, { homeTitle: 'Acme — hand-made mugs' }, { pathname: '/' }).title).toBe('Acme — hand-made mugs');
    expect(head({}, {}, { pathname: '/' }).title).toBe('Acme');
  });
  it('never an empty title, even with no store name', () => {
    expect(head({}, {}, { storeName: '   ', pathname: '/' }).title).toBe('Store');
  });
});

describe('description fallback order', () => {
  it('1. the meta description', () => {
    const h = head({ description: 'From the text.', item: item({ metaDescription: 'Typed by the owner.' }) }, { homeDescription: 'Store.' });
    expect(h.description).toBe('Typed by the owner.');
  });
  it("2. the first 160 characters of the item's text", () => {
    const text = `${'word '.repeat(60)}`;
    const h = head({ description: text, item: item() }, { homeDescription: 'Store.' });
    expect(h.description.length).toBeLessThanOrEqual(160);
    expect(h.description.startsWith('word word')).toBe(true);
  });
  it("3. the store's home description", () => {
    expect(head({ item: item() }, { homeDescription: 'Hand-made mugs.' }).description).toBe('Hand-made mugs.');
    expect(head({}, { homeDescription: 'Hand-made mugs.' }, { pathname: '/' }).description).toBe('Hand-made mugs.');
  });
  it('4. "Shop <store>."', () => {
    expect(head({ title: 'Blue Mug', item: item() }).description).toBe('Shop Acme.');
  });
  it('is never longer than 160 characters', () => {
    expect(head({ item: item({ metaDescription: 'x '.repeat(200) }) }).description.length).toBeLessThanOrEqual(160);
  });
});

describe('image fallback order', () => {
  it("1. the item's share image", () => {
    const h = head({ image: '/images/media/main.png', item: item({ shareImageKey: 'media/share.png' }) }, { shareImageKey: 'media/store.png' });
    expect(h.image).toBe(`${ORIGIN}/images/media/share.png`);
  });
  it("2. the item's main image", () => {
    const h = head({ image: '/images/media/main.png', item: item() }, { shareImageKey: 'media/store.png' });
    expect(h.image).toBe(`${ORIGIN}/images/media/main.png`);
  });
  it("3. the store's default share image", () => {
    expect(head({ item: item() }, { shareImageKey: 'media/store.png' }).image).toBe(`${ORIGIN}/images/media/store.png`);
  });
  it('4. none', () => {
    expect(head({ item: item() }).image).toBeNull();
  });
  it('is always absolute, and an image on another origin is left as it is', () => {
    expect(head({ image: '/images/a.png' }).image).toBe(`${ORIGIN}/images/a.png`);
    expect(head({ image: 'https://cdn.example/a.png' }).image).toBe('https://cdn.example/a.png');
    expect(head({ item: item({ shareImageKey: 'media/s.png' }) }, {}, { mediaUrl: (k) => `https://cdn.example/${k}` }).image).toBe('https://cdn.example/media/s.png');
  });
});

describe('canonical URL', () => {
  it('is built from the path alone, never carrying a query string', () => {
    expect(head({}, {}, { pathname: '/categories/mugs' }).canonical).toBe(`${ORIGIN}/categories/mugs`);
  });
  it('strips a query string or fragment even from an override', () => {
    expect(head({ canonical: `${ORIGIN}/products?sort=price&page=2#top` }).canonical).toBe(`${ORIGIN}/products`);
    expect(stripQueryAndHash('https://x.example/a?b=1')).toBe('https://x.example/a');
    expect(stripQueryAndHash('https://x.example/a#frag')).toBe('https://x.example/a');
    expect(stripQueryAndHash('https://x.example/a')).toBe('https://x.example/a');
  });
  it('a blog list page is its own canonical from page 2 on, and page 1 stays plain /blog', () => {
    const blog = (canonicalPage?: number) => head({ canonicalPage }, {}, { pathname: '/blog' }).canonical;
    expect(blog()).toBe(`${ORIGIN}/blog`);
    expect(blog(1)).toBe(`${ORIGIN}/blog`);
    expect(blog(2)).toBe(`${ORIGIN}/blog?page=2`);
    expect(blog(13)).toBe(`${ORIGIN}/blog?page=13`);
  });
  it('ignores a page number that is not a real page, and never lets any other query through', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(head({ canonicalPage: bad }, {}, { pathname: '/blog' }).canonical, String(bad)).toBe(`${ORIGIN}/blog`);
    }
    // Other routes pass no page number, so their queries are still stripped.
    expect(head({ canonical: `${ORIGIN}/products?page=2&sort=price` }).canonical).toBe(`${ORIGIN}/products`);
    expect(head({}, {}, { pathname: '/pages/faq' }).canonical).toBe(`${ORIGIN}/pages/faq`);
  });
  it('keeps the /s/<slug> prefix on a path-mode blog page', () => {
    const h = head({ canonicalPage: 3 }, {}, { pathname: '/blog', absoluteUrl: (p) => `https://platform.example/s/acme${p}` });
    expect(h.canonical).toBe('https://platform.example/s/acme/blog?page=3');
  });
  it('uses the store address function, so a path-mode store keeps its /s/<slug> prefix', () => {
    const h = head({}, {}, { pathname: '/products/mug', absoluteUrl: (p) => `https://platform.example/s/acme${p}` });
    expect(h.canonical).toBe('https://platform.example/s/acme/products/mug');
  });
});

describe('a blank store name never leaves "Shop ." or a dangling separator', () => {
  it('the description falls back to a sentence with no store name', () => {
    expect(head({ title: 'Blue Mug' }, {}, { storeName: '   ' }).description).toBe('Browse our products.');
    expect(head({ title: 'Blue Mug' }, {}, { storeName: '' }).description).not.toMatch(/Shop \.|Shop\s*$/);
    expect(head({ title: 'Blue Mug' }).description).toBe('Shop Acme.');
    expect(defaultSiteDescription('  Acme  ')).toBe('Shop Acme.');
  });
  it('formatTitle drops the separator of a blank part, and leaves a real format alone', () => {
    expect(formatTitle('{page} | {store}', 'Blue Mug', '')).toBe('Blue Mug');
    expect(formatTitle('{page} | {store}', 'Blue Mug', '   ')).toBe('Blue Mug');
    expect(formatTitle('{store} - {page}', '', 'Acme')).toBe('Acme');
    expect(formatTitle('{page} | {store}', 'Blue Mug', 'Acme')).toBe('Blue Mug | Acme');
    expect(formatTitle('{page} -', 'Blue Mug', 'Acme')).toBe('Blue Mug -');
  });
  it('the title never ends in a separator even when the store name is blank', () => {
    expect(head({ title: 'Blue Mug' }, {}, { storeName: '' }).title).toBe('Blue Mug | Store');
  });
});

describe('the sitemap link (slug-only stores)', () => {
  it('is the address the layout passes, and absent otherwise', () => {
    expect(head({}, {}, { sitemapHref: '/s/acme/sitemap.xml' }).sitemap).toBe('/s/acme/sitemap.xml');
    expect(head({}).sitemap).toBeNull();
    expect(head({}, {}, { sitemapHref: null }).sitemap).toBeNull();
  });
  it('is dropped when the owner has switched indexing off (the sitemap is empty then)', () => {
    expect(head({}, { indexing: false }, { sitemapHref: '/s/acme/sitemap.xml' }).sitemap).toBeNull();
  });
});

describe('robots and the product type', () => {
  it('adds noindex only when indexing is off', () => {
    expect(head({}).robots).toBeNull();
    expect(head({}, { indexing: false }).robots).toBe('noindex, nofollow');
  });
  it('is a product on product pages, a website elsewhere', () => {
    expect(head({ ogType: 'product' }).ogType).toBe('product');
    expect(head({}).ogType).toBe('website');
  });
});

describe('favicon', () => {
  it('falls back to the platform icons when the store has none', () => {
    expect(head({}).icons).toEqual(DEFAULT_ICONS);
  });
  it("uses the store's own icon instead of the default one, and keeps the touch icon declared", () => {
    const h = head({}, { faviconKey: 'media/fav.png' });
    expect(h.icons).toEqual([
      { rel: 'icon', href: '/images/media/fav.png', type: 'image/png' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', sizes: '180x180' },
    ]);
    // Nothing left over to compete with it (an SVG would win over a PNG).
    expect(h.icons.some((i) => i.href === '/favicon.svg' || i.href === '/favicon.ico')).toBe(false);
  });
  it('takes the address through the store, so path mode is right', () => {
    const h = head({}, { faviconKey: 'media/fav.ico' }, { assetHref: (u) => `/s/acme${u}` });
    expect(h.icons[0]).toEqual({ rel: 'icon', href: '/s/acme/images/media/fav.ico', type: 'image/x-icon' });
  });
});

describe('a category page: its image and description sit right after its own search fields', () => {
  const DESCRIPTION = '<p>Hand <strong>made</strong> mugs, glazed in our studio.</p>';
  // What the category page hands the head (categorySeoFallbacks), then the category's own meta fields.
  const category = (o: { description?: string; imageKey?: string | null; own?: Partial<ItemSeo> } = {}, seo: Partial<SeoSettings> = {}) =>
    head({ title: 'Mugs', ...categorySeoFallbacks({ description: o.description ?? '', imageKey: o.imageKey ?? null }), item: item(o.own) }, seo, {
      pathname: '/categories/mugs',
    });

  describe('description', () => {
    it("1. the category's own meta description", () => {
      expect(category({ description: DESCRIPTION, own: { metaDescription: 'Typed by the owner.' } }, { homeDescription: 'Store.' }).description).toBe(
        'Typed by the owner.',
      );
    });
    it('2. the category description, as plain text of at most 160 characters', () => {
      expect(category({ description: DESCRIPTION }, { homeDescription: 'Store.' }).description).toBe('Hand made mugs, glazed in our studio.');
      const long = category({ description: `<p>${'word '.repeat(80)}</p>` }, { homeDescription: 'Store.' }).description;
      expect(long.length).toBeLessThanOrEqual(160);
      expect(long).not.toContain('<');
    });
    it("3. the store's home description", () => {
      expect(category({}, { homeDescription: 'Hand-made mugs.' }).description).toBe('Hand-made mugs.');
      expect(category({ description: '<script>x()</script>' }, { homeDescription: 'Hand-made mugs.' }).description).toBe('Hand-made mugs.');
    });
    it('4. "Shop <store>."', () => {
      expect(category().description).toBe('Shop Acme.');
    });
  });

  describe('share image', () => {
    const own = { shareImageKey: 'media/share.png' };
    it("1. the category's own share image", () => {
      expect(category({ imageKey: 'media/cat.png', own }, { shareImageKey: 'media/store.png' }).image).toBe(`${ORIGIN}/images/media/share.png`);
    });
    it('2. the category image', () => {
      expect(category({ imageKey: 'media/cat.png' }, { shareImageKey: 'media/store.png' }).image).toBe(`${ORIGIN}/images/media/cat.png`);
    });
    it("3. the store's default share image", () => {
      expect(category({}, { shareImageKey: 'media/store.png' }).image).toBe(`${ORIGIN}/images/media/store.png`);
    });
    it('4. none', () => {
      expect(category().image).toBeNull();
    });
    it('keeps a category image on another origin as it is', () => {
      const page = { title: 'Mugs', ...categorySeoFallbacks({ description: '', imageKey: 'media/cat.png', baseUrl: 'https://cdn.example' }), item: item() };
      expect(head(page).image).toBe('https://cdn.example/media/cat.png');
    });
  });
});

import { describe, expect, it } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import CategoryIntro from '../../src/features/storefront/controls/CategoryIntro.astro';
import { READ_MORE_SCRIPT } from '../../src/features/storefront/controls/categoryIntroScript';
import {
  COLLAPSE_MIN_BLOCKS,
  COLLAPSE_MIN_CHARS,
  buildCategoryIntro,
  categorySeoFallbacks,
  type CategoryIntroInput,
} from '../../src/features/storefront/categoryIntro';
import type { StorefrontCategoryIntro } from '../../src/features/storefront/models';
import { categoryTileImageKey } from '../../src/features/categories/content';

/**
 * A category's banner and description (Admin → a category), drawn by <CategoryIntro> under the title on the category
 * page, which every theme shares.
 */

const render = async (props: Record<string, unknown>) =>
  (await AstroContainer.create()).renderToString(CategoryIntro as never, { props });

const input = (o: Partial<CategoryIntroInput> = {}): CategoryIntroInput => ({
  name: 'Mugs',
  imageKey: null,
  imageAlt: '',
  description: '',
  showBanner: true,
  width: null,
  height: null,
  ...o,
});

const LONG = `<p>${'Hand made mugs, thrown and glazed one at a time in our studio. '.repeat(4)}</p>`;

describe('buildCategoryIntro', () => {
  it('is null when there is nothing to show, so nothing renders', () => {
    expect(buildCategoryIntro(input())).toBeNull();
    expect(buildCategoryIntro(input({ description: '   ' }))).toBeNull();
    expect(buildCategoryIntro(input({ description: '<script>x()</script>' }))).toBeNull();
    // An image the owner turned the banner off for, and no text: nothing for the page.
    expect(buildCategoryIntro(input({ imageKey: 'media/mugs.png', showBanner: false }))).toBeNull();
  });

  describe('the banner toggle', () => {
    it('shows the image as a banner when on', () => {
      const intro = buildCategoryIntro(input({ imageKey: 'media/mugs.png', showBanner: true }));
      expect(intro?.banner).not.toBeNull();
      expect(intro?.descriptionHtml).toBe('');
    });

    it('leaves the banner out when off, keeping the description', () => {
      const intro = buildCategoryIntro(input({ imageKey: 'media/mugs.png', showBanner: false, description: '<p>Hi</p>' }));
      expect(intro).toEqual({ banner: null, descriptionHtml: '<p>Hi</p>', collapsible: false });
    });

    it('has no banner without an image, however the switch is set', () => {
      const intro = buildCategoryIntro(input({ imageKey: null, showBanner: true, description: '<p>Hi</p>' }));
      expect(intro?.banner).toBeNull();
    });
  });

  describe('the banner image', () => {
    it("takes the file's size so the page does not shift, and the category's name as alt text by default", () => {
      const banner = buildCategoryIntro(input({ imageKey: 'media/mugs.png', width: 1600, height: 600 }))!.banner!;
      expect(banner).toMatchObject({ width: 1600, height: 600, fixedRatio: false });
      expect(banner.image).toMatchObject({ src: '/images/media/mugs.png', alt: 'Mugs' });
    });

    it('uses the alt text the owner wrote', () => {
      const banner = buildCategoryIntro(input({ imageKey: 'media/mugs.png', imageAlt: 'Blue mugs on a shelf' }))!.banner!;
      expect(banner.image.alt).toBe('Blue mugs on a shelf');
    });

    it('draws a file of unknown size in the recommended 1600×600 shape instead of guessing', () => {
      const banner = buildCategoryIntro(input({ imageKey: 'media/old.png', width: null, height: null }))!.banner!;
      expect(banner).toMatchObject({ width: 1600, height: 600, fixedRatio: true });
      expect(buildCategoryIntro(input({ imageKey: 'media/old.png', width: 0, height: 0 }))!.banner!.fixedRatio).toBe(true);
    });

    it('is fetched first in the first screen, and lazy only when it is below the fold', () => {
      expect(buildCategoryIntro(input({ imageKey: 'media/mugs.png' }))!.banner!.image.priority).toBe(true);
      expect(buildCategoryIntro(input({ imageKey: 'media/mugs.png' }), { belowFold: true })!.banner!.image.priority).toBe(false);
    });

    it('has a responsive srcset when the store delivers resized images, and a plain src when it does not', () => {
      const plain = buildCategoryIntro(input({ imageKey: 'media/mugs.png' }))!.banner!.image;
      expect(plain.srcset).toBeUndefined();

      const resized = buildCategoryIntro(input({ imageKey: 'media/mugs.png' }), { baseUrl: 'https://cdn.example.com', delivery: 'cloudflare' })!.banner!.image;
      expect(resized.srcset).toMatch(/128w/);
      expect(resized.srcset).toMatch(/1024w/);
      expect(resized.sizes).toBe('(min-width: 1024px) 1024px, 100vw');
      expect(resized.src).toContain('width=768');
    });
  });

  describe('the description', () => {
    it('is cleaned again on the way out, whatever the row holds', () => {
      const intro = buildCategoryIntro(input({ description: '<p>ok</p><script>alert(1)</script><a href="javascript:alert(1)">x</a>' }))!;
      expect(intro.descriptionHtml).toBe('<p>ok</p><p>x</p>');
    });

    it('collapses behind "Read more" only when it is long', () => {
      expect(buildCategoryIntro(input({ description: '<p>Short.</p>' }))!.collapsible).toBe(false);
      expect(buildCategoryIntro(input({ description: LONG }))!.collapsible).toBe(true);
      const threeBlocks = `<ul>${'<li>a</li>'.repeat(COLLAPSE_MIN_BLOCKS)}</ul>`;
      expect(buildCategoryIntro(input({ description: threeBlocks }))!.collapsible).toBe(true);
      const justFits = `<p>${'x'.repeat(COLLAPSE_MIN_CHARS)}</p>`;
      expect(buildCategoryIntro(input({ description: justFits }))!.collapsible).toBe(false);
      expect(buildCategoryIntro(input({ description: `<p>${'x'.repeat(COLLAPSE_MIN_CHARS + 1)}</p>` }))!.collapsible).toBe(true);
    });

    it('never collapses an image on its own', () => {
      expect(buildCategoryIntro(input({ imageKey: 'media/mugs.png' }))!.collapsible).toBe(false);
    });
  });
});

describe('<CategoryIntro>', () => {
  it('renders nothing for no model', async () => {
    expect((await render({ intro: null })).trim()).toBe('');
  });

  it('renders nothing for empty fields: no image, no text, no button, no script', async () => {
    const html = await render({ intro: buildCategoryIntro(input()) });
    expect(html.trim()).toBe('');
    const textOnly = await render({ intro: buildCategoryIntro(input({ description: '<p>Just text.</p>' })) });
    expect(textOnly).not.toContain('<img');
    expect(textOnly).not.toContain('data-category-banner');
    const imageOnly = await render({ intro: buildCategoryIntro(input({ imageKey: 'media/mugs.png', width: 1600, height: 600 })) });
    expect(imageOnly).not.toContain('data-category-description');
    expect(imageOnly).not.toContain('<button');
    expect(imageOnly).not.toContain('<script');
  });

  it('draws the banner with its size, alt text and first-screen loading', async () => {
    const html = await render({ intro: buildCategoryIntro(input({ imageKey: 'media/mugs.png', imageAlt: 'Blue mugs', width: 1600, height: 600 })) });
    const img = html.match(/<img\b[^>]*>/)![0];
    expect(img).toContain('src="/images/media/mugs.png"');
    expect(img).toContain('alt="Blue mugs"');
    expect(img).toContain('width="1600"');
    expect(img).toContain('height="600"');
    expect(img).toContain('loading="eager"');
    expect(img).toContain('fetchpriority="high"');
    expect(img).toContain('decoding="async"');
    expect(img).not.toContain('aspect-[8/3]');
  });

  it('is lazy only below the fold', async () => {
    const html = await render({ intro: buildCategoryIntro(input({ imageKey: 'media/mugs.png', width: 1600, height: 600 }), { belowFold: true }) });
    const img = html.match(/<img\b[^>]*>/)![0];
    expect(img).toContain('loading="lazy"');
    expect(img).not.toContain('fetchpriority="high"');
  });

  it('writes the srcset and sizes when the model has them, and fixes the shape of a file of unknown size', async () => {
    const resized = await render({
      intro: buildCategoryIntro(input({ imageKey: 'media/old.png' }), { baseUrl: 'https://cdn.example.com', delivery: 'cloudflare' }),
    });
    const img = resized.match(/<img\b[^>]*>/)![0];
    expect(img).toMatch(/srcset="[^"]*128w[^"]*1024w/);
    expect(img).toContain('sizes="(min-width: 1024px) 1024px, 100vw"');
    expect(img).toContain('aspect-[8/3]');
  });

  it('shows the cleaned description under the banner, as markup', async () => {
    const html = await render({
      intro: buildCategoryIntro(input({ imageKey: 'media/mugs.png', description: '<p>Hand <strong>made</strong> <a href="/sale">sale</a></p><ul><li>One</li></ul>' })),
    });
    expect(html).toContain('id="category-description"');
    expect(html).toContain('<p>Hand <strong>made</strong> <a href="/sale" rel="noopener noreferrer">sale</a></p>');
    expect(html).toContain('<ul><li>One</li></ul>');
    expect(html.indexOf('data-category-banner')).toBeLessThan(html.indexOf('data-category-description'));
  });

  it('cannot be made to show a script or a javascript: link by a hostile description', async () => {
    const html = await render({
      intro: buildCategoryIntro(input({ description: '<p>ok</p><script>alert(1)</script><a href="javascript:alert(1)" onclick="alert(2)">x</a><img src=x onerror=alert(3)>' })),
    });
    expect(html).toContain('<p>ok</p>');
    expect(html).not.toContain('alert');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
  });

  describe('Read more', () => {
    it('is a button with aria-expanded, hidden until a script finds the text is taller than three lines', async () => {
      const html = await render({ intro: buildCategoryIntro(input({ description: LONG })) });
      const button = html.match(/<button\b[^>]*>/)![0];
      expect(button).toContain('data-read-more');
      expect(button).toContain('aria-expanded="false"');
      expect(button).toContain('aria-controls="category-description"');
      expect(button).toMatch(/\bhidden\b/);
      expect(html).toContain('Read more');
      expect(html).toContain('<script');
      // The text is complete in the markup: without a script nothing is cut.
      expect(html).not.toContain('line-clamp-3"');
      expect(html).toContain('Hand made mugs');
    });

    it('is not there for a short description', async () => {
      const html = await render({ intro: buildCategoryIntro(input({ description: '<p>Short.</p>' })) });
      expect(html).not.toContain('<button');
      expect(html).not.toContain('<script');
    });
  });
});

describe('the Read more script', () => {
  /** A minimal page: one intro, whose text is `overflow`ing its three lines or not. */
  function run(overflow: boolean) {
    const classes = new Set<string>();
    const rootAttrs = new Map<string, string>();
    const buttonAttrs = new Map<string, string>([['aria-expanded', 'false']]);
    const listeners: Record<string, () => void> = {};
    const box = {
      scrollHeight: overflow ? 120 : 60,
      clientHeight: 60,
      classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) },
    };
    const button = {
      hidden: true,
      textContent: 'Read more',
      getAttribute: (n: string) => buttonAttrs.get(n) ?? null,
      setAttribute: (n: string, v: string) => buttonAttrs.set(n, v),
      addEventListener: (event: string, fn: () => void) => void (listeners[event] = fn),
    };
    const root = {
      getAttribute: (n: string) => rootAttrs.get(n) ?? null,
      setAttribute: (n: string, v: string) => rootAttrs.set(n, v),
      querySelector: (selector: string) => (selector.includes('description') ? box : button),
    };
    const document = { querySelectorAll: () => [root] };
    new Function('document', READ_MORE_SCRIPT)(document);
    return { classes, button, listeners, buttonAttrs };
  }

  it('collapses a long text to three lines and toggles it, keeping aria-expanded true to what is shown', () => {
    const page = run(true);
    expect(page.classes.has('line-clamp-3')).toBe(true);
    expect(page.button.hidden).toBe(false);
    expect(page.buttonAttrs.get('aria-expanded')).toBe('false');

    page.listeners.click();
    expect(page.classes.has('line-clamp-3')).toBe(false);
    expect(page.buttonAttrs.get('aria-expanded')).toBe('true');
    expect(page.button.textContent).toBe('Read less');

    page.listeners.click();
    expect(page.classes.has('line-clamp-3')).toBe(true);
    expect(page.buttonAttrs.get('aria-expanded')).toBe('false');
    expect(page.button.textContent).toBe('Read more');
  });

  it('leaves a text that already fits alone, with no button', () => {
    const page = run(false);
    expect(page.classes.has('line-clamp-3')).toBe(false);
    expect(page.button.hidden).toBe(true);
    expect(page.listeners.click).toBeUndefined();
  });
});

describe('category tiles', () => {
  it("use the category's image when set, else keep today's first product image", () => {
    expect(categoryTileImageKey({ image_key: 'media/cat.png' }, 'media/first.png')).toBe('media/cat.png');
    expect(categoryTileImageKey({ image_key: null }, 'media/first.png')).toBe('media/first.png');
    expect(categoryTileImageKey({}, null)).toBeNull();
  });
});

describe('search and sharing fallbacks the category page passes on', () => {
  it('gives the description as plain text of at most 160 characters, and the image as a URL', () => {
    const f = categorySeoFallbacks({ description: `<p>Hand <strong>made</strong> mugs.</p><p>${'word '.repeat(60)}</p>`, imageKey: 'media/cat.png' });
    expect(f.description!.length).toBeLessThanOrEqual(160);
    expect(f.description!.startsWith('Hand made mugs. word')).toBe(true);
    expect(f.description).not.toContain('<');
    expect(f.image).toBe('/images/media/cat.png');
    expect(categorySeoFallbacks({ description: '', imageKey: 'media/cat.png', baseUrl: 'https://cdn.example' }).image).toBe('https://cdn.example/media/cat.png');
  });

  it('gives nothing for empty fields, so the head falls through to the store', () => {
    expect(categorySeoFallbacks({ description: '', imageKey: null })).toEqual({ description: undefined, image: undefined });
    expect(categorySeoFallbacks({ description: '<script>x()</script>', imageKey: undefined })).toEqual({ description: undefined, image: undefined });
  });
});

describe('every theme renders the component', () => {
  const themeFooters = import.meta.glob('/src/themes/*/Footer.astro', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
  const themeFiles = import.meta.glob('/src/themes/**/*.astro', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
  const page = import.meta.glob('/src/pages/categories/*.astro', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;

  it('has nine themes', () => {
    expect(Object.keys(themeFooters).sort()).toEqual([
      '/src/themes/bloom/Footer.astro',
      '/src/themes/court/Footer.astro',
      '/src/themes/default/Footer.astro',
      '/src/themes/essentials-fork/Footer.astro',
      '/src/themes/essentials/Footer.astro',
      '/src/themes/gfg/Footer.astro',
      '/src/themes/market/Footer.astro',
      '/src/themes/sari/Footer.astro',
      '/src/themes/studio/Footer.astro',
    ]);
  });

  it('is drawn by the one category page every theme serves, once, whatever the theme', () => {
    const files = Object.keys(page);
    expect(files).toEqual(['/src/pages/categories/[slug].astro']);
    const source = page[files[0]];
    expect(source).toMatch(/import CategoryIntro from '\.\.\/\.\.\/features\/storefront\/controls\/CategoryIntro\.astro'/);
    expect(source.match(/<CategoryIntro\b/g)).toHaveLength(1);
    expect(source).toMatch(/<CategoryIntro\s+intro=\{intro\}\s*\/>/);
    // Not inside a condition, and the only thing the page takes from the theme is its product card.
    expect(source).not.toMatch(/\{[^{}]*&&\s*<CategoryIntro/);
    expect(source.match(/themeFor\(/g)).toHaveLength(1);
    expect(source).toMatch(/themeFor\(Astro\.locals\)\.components\.ProductCard/);
  });

  it('is fed from the category itself: the media row, its alt text, banner switch and description', () => {
    const source = Object.values(page)[0];
    expect(source).toMatch(/buildCategoryIntro\(/);
    expect(source).toMatch(/category\.image_alt/);
    expect(source).toMatch(/category\.description/);
    expect(source).toMatch(/category\.show_banner/);
    expect(source).toMatch(/getMediaByKey\(tenantDb\(\), category\.image_key\)/);
    expect(source).toMatch(/categorySeoFallbacks\(/);
    expect(source).toMatch(/description=\{seoFallbacks\.description\}/);
    expect(source).toMatch(/image=\{seoFallbacks\.image\}/);
  });

  it('is never written out by a theme itself, so no theme can show it differently', () => {
    const files = Object.keys(themeFiles).filter((file) => !file.endsWith('/.astro'));
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      expect(themeFiles[file], file).not.toMatch(/CategoryIntro|data-category-(intro|banner|description)|category-description/);
    }
  });
});

describe('the category intro model', () => {
  it('is a plain model: a theme-free shape of banner, description and a collapse flag', () => {
    const intro: StorefrontCategoryIntro | null = buildCategoryIntro(input({ imageKey: 'media/mugs.png', description: '<p>Hi</p>' }));
    expect(Object.keys(intro!).sort()).toEqual(['banner', 'collapsible', 'descriptionHtml']);
  });
});

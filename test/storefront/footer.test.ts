import { describe, expect, it } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import Essentials from '../../src/themes/essentials/Footer.astro';
import EssentialsFork from '../../src/themes/essentials-fork/Footer.astro';
import DefaultTheme from '../../src/themes/default/Footer.astro';
import Market from '../../src/themes/market/Footer.astro';
import Studio from '../../src/themes/studio/Footer.astro';
import Bloom from '../../src/themes/bloom/Footer.astro';
import Court from '../../src/themes/court/Footer.astro';
import Sari from '../../src/themes/sari/Footer.astro';
import Gfg from '../../src/themes/gfg/Footer.astro';
import StoreFooterInfo from '../../src/features/storefront/controls/StoreFooterInfo.astro';
import { buildShellModel, type ShellInput } from '../../src/features/storefront/shell';
import { footerInfoHtml } from '../../src/features/footer/render';
import { DEFAULT_FOOTER, buildFooterInfo, type FooterSettings } from '../../src/features/footer/footer';
import type { MenuItem } from '../../src/features/navigation/db';

/**
 * The footer content every theme draws: <StoreFooterInfo> (features/storefront/controls), fed by the shell model's
 * footerInfo, which Layout.astro builds from the store's Admin → Footer settings.
 */

const footer: FooterSettings = {
  socials: [
    { network: 'instagram', url: 'https://instagram.com/acme' },
    { network: 'facebook', url: 'https://facebook.com/acme' },
  ],
  about: 'Hand-made mugs from Cebu.',
  email: 'hello@acme.com',
  phone: '+63 917 123 4567',
  address: '1 Mango St, Cebu City',
  copyright: '',
};

const input = (o: Partial<ShellInput> = {}): ShellInput => ({
  storeName: 'Acme Mugs',
  logoImageKey: null,
  imageBaseUrl: '',
  announcement: null,
  headerItems: [],
  footerItems: [{ text: 'Privacy', href: '/pages/privacy', available: true } as MenuItem],
  searchQuery: '',
  cartEnabled: true,
  accountsEnabled: false,
  ...o,
});

const withFooter = (f: FooterSettings = footer) => buildShellModel(input({ footerInfo: buildFooterInfo(f, { storeName: 'Acme Mugs', year: 2026 }) }));

const render = async (component: unknown, props: Record<string, unknown>) => (await AstroContainer.create()).renderToString(component as never, { props });

// Themes whose footer composes <StoreFooterInfo>. GFG draws the same footerInfo with its own markup, so it has its own block below.
const themes = {
  essentials: Essentials,
  'essentials-fork': EssentialsFork,
  default: DefaultTheme,
  market: Market,
  studio: Studio,
  bloom: Bloom,
  court: Court,
  sari: Sari,
};

describe.each(Object.entries(themes))('%s footer', (_id, Footer) => {
  it('renders the shared footer-info component', async () => {
    const html = await render(Footer, { model: withFooter() });
    expect(html).toContain('data-footer-info');
    expect(html).toContain('Hand-made mugs from Cebu.');
    expect(html).toContain('href="mailto:hello@acme.com"');
    expect(html).toContain('href="tel:+639171234567"');
    expect(html).toContain('aria-label="Acme Mugs on Instagram"');
    expect(html).toContain('aria-label="Acme Mugs on Facebook"');
    expect(html).toContain('© 2026 Acme Mugs');
  });

  it('draws the social links as 44px, new-tab, noopener links with inline SVG icons', async () => {
    const html = await render(Footer, { model: withFooter() });
    const links = [...html.matchAll(/<a [^>]*data-network="[^"]*"[^>]*>/g)].map((m) => m[0]);
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toContain('target="_blank"');
      expect(link).toContain('rel="noopener noreferrer"');
      expect(link).toMatch(/\bh-11\b/);
      expect(link).toMatch(/\bw-11\b/);
    }
    expect(html.match(/<svg/g)).toHaveLength(2);
  });

  it('keeps the merchant footer links beside it', async () => {
    const html = await render(Footer, { model: withFooter() });
    expect(html).toContain('href="/pages/privacy"');
    expect(html).toContain('aria-label="Footer"');
  });

  it('renders nothing for a store that set no footer but its copyright line', async () => {
    const html = await render(Footer, { model: withFooter(DEFAULT_FOOTER) });
    expect(html).toContain('data-footer-info');
    expect(html).toContain('© 2026 Acme Mugs');
    for (const absent of ['data-footer-about', 'data-footer-contact', 'data-footer-socials', '<svg', 'mailto:', 'tel:']) {
      expect(html, absent).not.toContain(absent);
    }
    expect(html).not.toMatch(/<(ul|li)>\s*<\/(ul|li)>/);
  });

  it('falls back to its own plain copyright line when the shell carries no footer info', async () => {
    const html = await render(Footer, { model: buildShellModel(input()) });
    expect(html).not.toContain('data-footer-info');
    expect(html).toContain('Acme Mugs');
  });

  it('never shows one store\'s links in another store\'s footer', async () => {
    const other = withFooter({ ...DEFAULT_FOOTER, socials: [{ network: 'tiktok', url: 'https://tiktok.com/@other' }] });
    const html = await render(Footer, { model: other });
    expect(html).toContain('https://tiktok.com/@other');
    expect(html).not.toContain('instagram.com/acme');
    expect(html).not.toContain('hello@acme.com');
  });
});

// GFG's footer reads the same shell model (footerInfo) but lays it out itself: a Support column and its own bottom bar.
describe('gfg footer', () => {
  it('shows the store\'s about text, contact line, social links and copyright', async () => {
    const html = await render(Gfg, { model: withFooter() });
    expect(html).toContain('Hand-made mugs from Cebu.');
    expect(html).toContain('href="mailto:hello@acme.com"');
    expect(html).toContain('href="tel:+639171234567"');
    expect(html).toContain('aria-label="Acme Mugs on Instagram"');
    expect(html).toContain('aria-label="Acme Mugs on Facebook"');
    expect(html).toContain('© 2026 Acme Mugs');
  });

  it('opens each social link in a new tab with noopener, and keeps the merchant footer links', async () => {
    const html = await render(Gfg, { model: withFooter() });
    const links = [...html.matchAll(/<a [^>]*aria-label="Acme Mugs on [^"]*"[^>]*>/g)].map((m) => m[0]);
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toContain('target="_blank"');
      expect(link).toContain('rel="noopener"');
    }
    expect(html).toContain('href="/pages/privacy"');
  });

  it('shows no Support column for a store that set no contact or social links', async () => {
    const html = await render(Gfg, { model: withFooter(DEFAULT_FOOTER) });
    expect(html).toContain('© 2026 Acme Mugs');
    for (const absent of ['Support', 'mailto:', 'tel:', 'aria-label="Acme Mugs on']) expect(html, absent).not.toContain(absent);
  });

  it('falls back to its own plain copyright line when the shell carries no footer info', async () => {
    const html = await render(Gfg, { model: buildShellModel(input()) });
    expect(html).toContain('Acme Mugs');
    expect(html).not.toContain('Hand-made mugs');
  });

  it('never shows one store\'s links in another store\'s footer', async () => {
    const other = withFooter({ ...DEFAULT_FOOTER, socials: [{ network: 'tiktok', url: 'https://tiktok.com/@other' }] });
    const html = await render(Gfg, { model: other });
    expect(html).toContain('https://tiktok.com/@other');
    expect(html).not.toContain('instagram.com/acme');
    expect(html).not.toContain('hello@acme.com');
  });
});

describe('StoreFooterInfo', () => {
  it('renders nothing for no info', async () => {
    expect((await render(StoreFooterInfo, { info: null })).trim()).toBe('');
  });

  it('is exactly the markup the Admin preview shows', async () => {
    const info = buildFooterInfo(footer, { storeName: 'Acme Mugs', year: 2026 });
    expect((await render(StoreFooterInfo, { info })).trim()).toBe(footerInfoHtml(info));
  });

  it('lets a theme pass its colours', async () => {
    const info = buildFooterInfo(footer, { storeName: 'Acme Mugs', year: 2026 });
    const html = await render(StoreFooterInfo, { info, class: 'text-gray-500', linkClass: 'hover:text-black' });
    expect(html).toContain('text-gray-500');
    expect(html).toContain('hover:text-black');
  });
});

describe('every theme renders the component', () => {
  const sources = import.meta.glob('/src/themes/*/Footer.astro', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
  const layout = import.meta.glob('/src/layouts/Layout.astro', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;

  it('has exactly nine theme footers: eight import and use the component, gfg draws footerInfo itself', () => {
    const files = Object.keys(sources).sort();
    expect(files).toEqual([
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
    for (const file of files.filter((f) => f !== '/src/themes/gfg/Footer.astro')) {
      expect(sources[file], file).toMatch(/import StoreFooterInfo from '\.\.\/\.\.\/features\/storefront\/controls\/StoreFooterInfo\.astro'/);
      expect(sources[file], file).toMatch(/<StoreFooterInfo\b[^>]*info=\{model\.footerInfo\}/);
    }
    // GFG has its own layout for the same data: it must still read the shell model's footerInfo, not a copy of the settings.
    expect(sources['/src/themes/gfg/Footer.astro']).toMatch(/model\.footerInfo/);
    // The eight component-based themes are exactly the ones the per-theme block above renders.
    expect(Object.keys(themes)).toHaveLength(8);
  });

  it('is fed by Layout.astro from the store\'s own settings, in the shell model', () => {
    const source = layout['/src/layouts/Layout.astro'];
    expect(source).toMatch(/buildFooterInfo\(\s*Astro\.locals\.settings\?\.footer/);
    expect(source).toMatch(/buildShellModel\(\{[\s\S]*footerInfo,/);
  });
});

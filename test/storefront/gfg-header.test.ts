import { describe, expect, it } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import Header from '../../src/themes/gfg/Header.astro';
import { buildShellModel, type ShellInput } from '../../src/features/storefront/shell';
import type { MenuItem } from '../../src/features/navigation/db';

const menuItem = (text: string, href: string): MenuItem => ({ text, href, available: true }) as MenuItem;

const input = (overrides: Partial<ShellInput> = {}): ShellInput => ({
  storeName: 'Go Fitness Gear',
  logoImageKey: null,
  imageBaseUrl: '',
  announcement: null,
  headerItems: [],
  footerItems: [],
  searchQuery: '',
  cartEnabled: true,
  accountsEnabled: true,
  hasPublicPosts: true,
  ...overrides,
});

const render = async (model: unknown) =>
  (await AstroContainer.create()).renderToString(Header as never, { props: { model } });

const categories = [
  menuItem('Strength Training', '/categories/strength-training'),
  menuItem('Cardio', '/categories/cardio'),
  menuItem('Recovery', '/categories/recovery'),
  menuItem('Apparel', '/categories/apparel'),
  menuItem('Accessories', '/categories/accessories'),
];

describe('gfg header shop dropdown', () => {
  it('collapses category links into a Shop menu and keeps Guides, About, Contact on the bar', async () => {
    const html = await render(
      buildShellModel(
        input({
          headerItems: [...categories, menuItem('About Us', '/pages/about-us')],
        }),
      ),
    );

    expect(html).toContain('data-gfg-shop-nav');
    expect(html).toContain('aria-haspopup="true"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('href="/products"');
    expect(html).toContain('Shop All');
    expect(html).toContain('>Guides<');
    expect(html).toContain('href="/pages/about-us"');
    expect(html).toContain('href="/pages/contact"');
    for (const category of categories) {
      expect(html).toContain(`href="${category.href}"`);
    }
    expect(html).toContain('data-nav-disclosure');
    expect(html).toContain('data-gfg-mshop');
    expect(html).not.toContain('class="gfg-nav"><a href="/categories/');
  });

  it('injects About and Contact once, in Guides then About then Contact order', async () => {
    const html = await render(buildShellModel(input({ headerItems: categories })));
    const desktop = html.slice(html.indexOf('data-gfg-shop-nav'), html.indexOf('data-gfg-nav-disc'));

    expect(desktop.indexOf('>Guides<')).toBeGreaterThan(-1);
    expect(desktop.indexOf('>Guides<')).toBeLessThan(desktop.indexOf('>About<'));
    expect(desktop.indexOf('>About<')).toBeLessThan(desktop.indexOf('>Contact<'));
    expect(html.match(/href="\/pages\/about-us"/g)?.length).toBe(2);
    expect(html.match(/href="\/pages\/contact"/g)?.length).toBe(2);
  });

  it('falls back to the flat StoreNav when there are no category links', async () => {
    const html = await render(buildShellModel(input({ headerItems: [menuItem('About', '/pages/about-us')] })));

    expect(html).not.toContain('data-gfg-shop-nav');
    expect(html).toContain('data-nav-disclosure');
    expect(html).toContain('href="/pages/about-us"');
    expect(html).toContain('href="/pages/contact"');
  });
});

import { describe, expect, it } from 'vitest';
import { BLOG_LINK, buildShellModel, type ShellInput } from './shell';
import type { MenuItem } from '../navigation/db';
import { toPublicPath } from '../../config/addressing';
import { isPublicStorefrontPath, responseCacheControl, PUBLIC_CACHE_CONTROL } from '../cache/public';

const item = (text: string, href: string): MenuItem => ({
  id: 1, publicId: null, location: 'header', targetType: 'page', targetId: 1, position: 0,
  label: null, text, targetName: text, href, available: true, targetExists: true,
});

const input = (headerItems: MenuItem[], hasPublicPosts?: boolean): ShellInput => ({
  storeName: 'Shop',
  logoImageKey: null,
  imageBaseUrl: '',
  announcement: null,
  headerItems,
  footerItems: [],
  searchQuery: '',
  cartEnabled: true,
  accountsEnabled: false,
  hasPublicPosts,
});

describe('the built-in Blog link', () => {
  it('is in the header of a store that has a public post, even one with no menu at all', () => {
    expect(buildShellModel(input([], true)).headerLinks).toEqual([{ text: 'Blog', href: '/blog' }]);
  });

  it('is absent when the store has no public post, or when that is not known', () => {
    expect(buildShellModel(input([], false)).headerLinks).toEqual([]);
    expect(buildShellModel(input([])).headerLinks).toEqual([]);
    expect(buildShellModel(input([item('About', '/pages/about')], false)).headerLinks.map((l) => l.text)).toEqual(['About']);
  });

  it('comes after the merchant\'s own links, and is not added to the footer', () => {
    const model = buildShellModel(input([item('About', '/pages/about'), item('Shipping', '/pages/shipping')], true));
    expect(model.headerLinks.map((l) => l.text)).toEqual(['About', 'Shipping', 'Blog']);
    expect(model.headerLinks.at(-1)).toBe(BLOG_LINK);
    expect(model.footerLinks).toEqual([]);
  });

  it('points at /blog on a store hostname and under /s/<slug> in path mode, where /blog is a public cacheable page', () => {
    expect(toPublicPath(BLOG_LINK.href, { storeBase: '' })).toBe('/blog');
    expect(toPublicPath(BLOG_LINK.href, { storeBase: '/s/acme' })).toBe('/s/acme/blog');
    expect(toPublicPath('/blog/hello?x=1', { storeBase: '/s/acme' })).toBe('/s/acme/blog/hello?x=1');
    expect(toPublicPath('/blog?page=2', { storeBase: '/s/acme' })).toBe('/s/acme/blog?page=2');
    expect(isPublicStorefrontPath('/blog')).toBe(true);
    expect(isPublicStorefrontPath('/blog/hello')).toBe(true);
    expect(isPublicStorefrontPath('/blogger')).toBe(false);
    expect(responseCacheControl('/blog', 200, null)).toBe(PUBLIC_CACHE_CONTROL);
    expect(responseCacheControl('/blog/hello', 404, null)).not.toBe(PUBLIC_CACHE_CONTROL);
  });
});

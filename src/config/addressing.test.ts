import { describe, expect, it } from 'vitest';
import {
  RESERVED_SLUGS,
  adminApiPath,
  adminPath,
  classify,
  isStaticPath,
  operatorPath,
  parseBaseOrigin,
  previewCarry,
  toPublicPath,
  toPublicSrcset,
  validateSlug,
} from './addressing';

describe('validateSlug', () => {
  it('accepts lowercase letters, digits and dashes, 3 to 40 characters', () => {
    for (const slug of ['abc', 'acme-mugs', 'shop42', 'a'.repeat(40)]) expect(validateSlug(slug)).toBeNull();
  });

  it('rejects the wrong length or characters', () => {
    for (const slug of ['', 'ab', 'a'.repeat(41), 'Acme', 'acme mugs', 'acme_mugs', 'acme.mugs', 'café', 'a/b']) {
      expect(validateSlug(slug)).toMatch(/3 to 40 characters/);
    }
  });

  it('rejects every reserved word the public layout uses', () => {
    for (const word of ['app', 'api', 'hooks', 'admin', 'platform', 'www', 'assets']) {
      expect(RESERVED_SLUGS.has(word)).toBe(true);
      expect(validateSlug(word)).toMatch(/reserved/);
    }
    // Too short to be slugs at all, and reserved as well.
    expect(RESERVED_SLUGS.has('op')).toBe(true);
    expect(RESERVED_SLUGS.has('s')).toBe(true);
    expect(validateSlug('op')).not.toBeNull();
    expect(validateSlug('s')).not.toBeNull();
  });
});

describe('parseBaseOrigin', () => {
  it('is empty when unset and an origin otherwise', () => {
    expect(parseBaseOrigin(undefined)).toBe('');
    expect(parseBaseOrigin('  ')).toBe('');
    expect(parseBaseOrigin('https://storepier.mau.workers.dev/')).toBe('https://storepier.mau.workers.dev');
    expect(parseBaseOrigin('http://platform.localhost:8787')).toBe('http://platform.localhost:8787');
  });

  it('refuses plain http off loopback, and anything with a path', () => {
    expect(() => parseBaseOrigin('http://storepier.example.com')).toThrow();
    expect(() => parseBaseOrigin('https://storepier.example.com/s')).toThrow();
  });
});

describe('classify: redirects from the retired prefixes', () => {
  it('/admin -> /app, keeping the subpath, on both kinds of host', () => {
    for (const host of ['store', 'platform'] as const) {
      expect(classify('/admin', host)).toEqual({ kind: 'redirect', to: '/app' });
      expect(classify('/admin/orders/12', host)).toEqual({ kind: 'redirect', to: '/app/orders/12' });
      expect(classify('/api/admin/products/7', host)).toEqual({ kind: 'redirect', to: '/app/api/products/7' });
    }
  });

  it('/platform -> /op, keeping the subpath', () => {
    expect(classify('/platform', 'platform')).toEqual({ kind: 'redirect', to: '/op' });
    expect(classify('/platform/login', 'platform')).toEqual({ kind: 'redirect', to: '/op/login' });
  });

  it('does not mistake a longer word for a prefix', () => {
    expect(classify('/administrator', 'store')).toEqual({ kind: 'store', slug: null, inner: '/administrator' });
    expect(classify('/apple', 'store')).toEqual({ kind: 'store', slug: null, inner: '/apple' });
  });
});

describe('classify: a store hostname', () => {
  it('serves store pages at the root', () => {
    expect(classify('/', 'store')).toEqual({ kind: 'store', slug: null, inner: '/' });
    expect(classify('/products/mug', 'store')).toEqual({ kind: 'store', slug: null, inner: '/products/mug' });
    expect(classify('/api/cart', 'store')).toEqual({ kind: 'store', slug: null, inner: '/api/cart' });
  });

  it('serves /app and /app/api as real routes (their inner path is their public path) and maps /app/preview onto the admin API', () => {
    expect(classify('/app', 'store')).toEqual({ kind: 'admin', inner: '/app', preview: false });
    expect(classify('/app/orders/12', 'store')).toEqual({ kind: 'admin', inner: '/app/orders/12', preview: false });
    expect(classify('/app/api/products/7', 'store')).toEqual({ kind: 'admin', inner: '/app/api/products/7', preview: false });
    expect(classify('/app/preview/products/mug', 'store')).toEqual({ kind: 'admin', inner: '/products/mug', preview: true });
    expect(classify('/app/preview', 'store')).toEqual({ kind: 'admin', inner: '/', preview: true });
    // Draft page and post previews stay on their /app path so the Path=/app session cookie is sent.
    expect(classify('/app/preview/page/page_abcdefghjk', 'store')).toEqual({
      kind: 'admin',
      inner: '/app/preview/page/page_abcdefghjk',
      preview: false,
    });
    expect(classify('/app/preview/post/post_abcdefghjk', 'platform')).toEqual({
      kind: 'admin',
      inner: '/app/preview/post/post_abcdefghjk',
      preview: false,
    });
  });

  it('maps /hooks and /api/v1, and exposes only the public API', () => {
    expect(classify('/hooks', 'store')).toEqual({ kind: 'hook', slug: null, inner: '/api/webhook' });
    expect(classify('/hooks/stripe', 'store')).toEqual({ kind: 'hook', slug: null, inner: '/api/webhook/stripe' });
    expect(classify('/api/v1/products', 'store')).toEqual({ kind: 'api', slug: null, inner: '/api/products' });
    expect(classify('/api/v1/products/mug', 'store')).toEqual({ kind: 'api', slug: null, inner: '/api/products/mug' });
    expect(classify('/api/v1/cart', 'store')).toEqual({ kind: 'notfound' });
    expect(classify('/api/v1/admin/users', 'store')).toEqual({ kind: 'notfound' });
    expect(classify('/api/v1', 'store')).toEqual({ kind: 'notfound' });
  });

  it('never serves the operator console', () => {
    expect(classify('/op', 'store')).toEqual({ kind: 'notfound' });
    expect(classify('/op/login', 'store')).toEqual({ kind: 'notfound' });
  });
});

describe('classify: the platform host', () => {
  it('serves stores under /s/<slug>', () => {
    expect(classify('/s/acme', 'platform')).toEqual({ kind: 'store', slug: 'acme', inner: '/' });
    expect(classify('/s/acme/', 'platform')).toEqual({ kind: 'store', slug: 'acme', inner: '/' });
    expect(classify('/s/acme/products/mug', 'platform')).toEqual({ kind: 'store', slug: 'acme', inner: '/products/mug' });
    expect(classify('/s/acme/api/cart', 'platform')).toEqual({ kind: 'store', slug: 'acme', inner: '/api/cart' });
    expect(classify('/s', 'platform')).toEqual({ kind: 'notfound' });
    expect(classify('/s/', 'platform')).toEqual({ kind: 'notfound' });
  });

  it('keeps the admin, the operator console and other stores out of a store prefix', () => {
    expect(classify('/s/acme/admin/orders', 'platform')).toEqual({ kind: 'redirect', to: '/app/orders' });
    expect(classify('/s/acme/api/admin/users', 'platform')).toEqual({ kind: 'notfound' });
    expect(classify('/s/acme/platform', 'platform')).toEqual({ kind: 'notfound' });
    expect(classify('/s/acme/op', 'platform')).toEqual({ kind: 'notfound' });
    expect(classify('/s/acme/s/other', 'platform')).toEqual({ kind: 'notfound' });
  });

  it('serves the operator console, webhooks and the public API', () => {
    expect(classify('/op', 'platform')).toEqual({ kind: 'operator', inner: '/op' });
    expect(classify('/op/login', 'platform')).toEqual({ kind: 'operator', inner: '/op/login' });
    expect(classify('/hooks/acme/stripe', 'platform')).toEqual({ kind: 'hook', slug: 'acme', inner: '/api/webhook/stripe' });
    expect(classify('/hooks/acme', 'platform')).toEqual({ kind: 'hook', slug: 'acme', inner: '/api/webhook' });
    expect(classify('/hooks', 'platform')).toEqual({ kind: 'notfound' });
    expect(classify('/api/v1/stores/acme/products', 'platform')).toEqual({ kind: 'api', slug: 'acme', inner: '/api/products' });
    expect(classify('/api/v1/products', 'platform')).toEqual({ kind: 'notfound' });
  });

  it('has nothing at store-page paths without a store', () => {
    expect(classify('/', 'platform')).toEqual({ kind: 'landing' });
    expect(classify('/products/mug', 'platform')).toEqual({ kind: 'notfound' });
    expect(classify('/api/cart', 'platform')).toEqual({ kind: 'notfound' });
  });

  it('passes static files through untouched', () => {
    expect(isStaticPath('/_astro/app.abc.js')).toBe(true);
    expect(classify('/_astro/app.abc.js', 'platform')).toEqual({ kind: 'passthrough' });
    expect(classify('/favicon.svg', 'store')).toEqual({ kind: 'passthrough' });
    expect(isStaticPath('/fonts/figtree-latin.woff2')).toBe(true);
    expect(isStaticPath('/sp-fonts.css')).toBe(true);
    // Template thumbnails on /app/theme must stay root-relative in path mode, never /s/<slug>/theme-previews/...
    expect(isStaticPath('/theme-previews/theme-gfg-desktop.svg')).toBe(true);
    expect(toPublicPath('/theme-previews/theme-sari-desktop.jpg', { storeBase: '/s/gofitnessgear' })).toBe('/theme-previews/theme-sari-desktop.jpg');
    expect(isStaticPath('/auth.css')).toBe(true);
    expect(classify('/auth.css', 'platform')).toEqual({ kind: 'passthrough' });
    expect(classify('/fonts/figtree-latin.woff2', 'store')).toEqual({ kind: 'passthrough' });
    expect(classify('/sp-fonts.css', 'store')).toEqual({ kind: 'passthrough' });
    expect(classify('/@vite/client', 'platform')).toEqual({ kind: 'passthrough' });
    expect(classify('/@id/astro/runtime/client/dev-toolbar/entrypoint.js', 'store')).toEqual({ kind: 'passthrough' });
  });

  it('treats /src and /node_modules as static only in dev', () => {
    expect(isStaticPath('/src/styles/admin.css', true)).toBe(true);
    expect(isStaticPath('/node_modules/vite/dist/client/client.mjs', true)).toBe(true);
    expect(isStaticPath('/src/styles/admin.css', false)).toBe(false);
    expect(isStaticPath('/node_modules/vite/dist/client/client.mjs', false)).toBe(false);
    expect(isStaticPath('/@vite/client', false)).toBe(true);
    expect(isStaticPath('/@fs/C:/dev/file', false)).toBe(true);
  });
});

describe('adminPath, adminApiPath, operatorPath', () => {
  it('mount a page-relative path under /app, /app/api and /op', () => {
    expect(adminPath()).toBe('/app');
    expect(adminPath('/')).toBe('/app');
    expect(adminPath('/orders/ord_1')).toBe('/app/orders/ord_1');
    expect(adminPath('/products?sort=stock&dir=asc')).toBe('/app/products?sort=stock&dir=asc');
    expect(adminPath('/settings#email')).toBe('/app/settings#email');
    expect(adminPath('?msg=setup-complete')).toBe('/app?msg=setup-complete');
    expect(adminPath('orders')).toBe('/app/orders');
    expect(adminApiPath('/orders/ord_1')).toBe('/app/api/orders/ord_1');
    expect(adminApiPath('/media?limit=48')).toBe('/app/api/media?limit=48');
    expect(operatorPath()).toBe('/op');
    expect(operatorPath('/login')).toBe('/op/login');
  });

  it('build paths that classify() serves as the admin, its API and the operator console', () => {
    expect(classify(adminPath('/orders'), 'store')).toMatchObject({ kind: 'admin', inner: '/app/orders' });
    expect(classify(adminApiPath('/orders/ord_1'), 'store')).toMatchObject({ kind: 'admin', inner: '/app/api/orders/ord_1' });
    expect(classify(operatorPath('/login'), 'platform')).toEqual({ kind: 'operator', inner: '/op/login' });
  });
});

describe('preview links keep the previewed theme', () => {
  const preview = (carry?: string) => ({ storeBase: '/s/acme', preview: true, carry });

  it('reads the selector from a request, only in a safe shape', () => {
    expect(previewCarry(new URLSearchParams('preview_theme=essentials&t=1'))).toBe('preview_theme=essentials');
    expect(previewCarry(new URLSearchParams('preview_install=inst_1-a'))).toBe('preview_install=inst_1-a');
    expect(previewCarry(new URLSearchParams('preview_theme=a&preview_install=b'))).toBe('preview_install=b');
    expect(previewCarry(new URLSearchParams('preview_theme=Bad%20Value'))).toBeUndefined();
    expect(previewCarry(new URLSearchParams('x=1'))).toBeUndefined();
  });

  it('adds it to storefront links so clicking Products stays in the previewed theme', () => {
    const ctx = preview('preview_theme=essentials');
    expect(toPublicPath('/products', ctx)).toBe('/app/preview/products?preview_theme=essentials');
    expect(toPublicPath('/products?page=2', ctx)).toBe('/app/preview/products?page=2&preview_theme=essentials');
    expect(toPublicPath('/products#top', ctx)).toBe('/app/preview/products?preview_theme=essentials#top');
    expect(toPublicPath('/', ctx)).toBe('/app/preview/?preview_theme=essentials');
  });

  it('does not duplicate it, does not tag image URLs, and is safe to apply twice', () => {
    const ctx = preview('preview_theme=essentials');
    expect(toPublicPath('/products?preview_theme=essentials', ctx)).toBe('/app/preview/products?preview_theme=essentials');
    expect(toPublicPath('/images/media/a.webp', ctx)).toBe('/app/preview/images/media/a.webp');
    const once = toPublicPath('/products', ctx);
    expect(toPublicPath(once, ctx)).toBe(once);
  });

  it('adds nothing outside a preview or when no theme is selected', () => {
    expect(toPublicPath('/products', { storeBase: '/s/acme', carry: 'preview_theme=essentials' })).toBe('/s/acme/products');
    expect(toPublicPath('/products', preview())).toBe('/app/preview/products');
  });
});

describe('toPublicPath', () => {
  const pathMode = { storeBase: '/s/acme' };
  const hostMode = { storeBase: '' };

  it('prefixes store links in path mode and leaves them alone on a store hostname', () => {
    expect(toPublicPath('/', pathMode)).toBe('/s/acme/');
    expect(toPublicPath('/products/mug?x=1#top', pathMode)).toBe('/s/acme/products/mug?x=1#top');
    expect(toPublicPath('/api/cart', pathMode)).toBe('/s/acme/api/cart');
    expect(toPublicPath('/products/mug', hostMode)).toBe('/products/mug');
  });

  it('leaves /app and /op links alone in both modes: they are public paths already', () => {
    for (const ctx of [pathMode, hostMode]) {
      expect(toPublicPath('/app', ctx)).toBe('/app');
      expect(toPublicPath('/app/orders/12?tab=items', ctx)).toBe('/app/orders/12?tab=items');
      expect(toPublicPath('/app/api/products/7', ctx)).toBe('/app/api/products/7');
    }
    expect(toPublicPath('/op/login', { storeBase: null })).toBe('/op/login');
  });

  it('leaves everything that is not a page-tree link unchanged, so it is safe to apply twice', () => {
    for (const link of ['products/mug', '#top', '?page=2', 'https://example.com/x', '//cdn.example.com/x.js', 'mailto:a@b.co', '/_astro/x.css', '/favicon.svg', '/fonts/figtree-latin.woff2', '/sp-fonts.css', '/@vite/client', '/@id/C:/dev/tulid-multistore/src/pages/app/media/index.astro', '/src/styles/admin.css', '/node_modules/vite/dist/client/client.mjs']) {
      expect(toPublicPath(link, pathMode)).toBe(link);
    }
    for (const link of ['/products/mug', '/app/orders', '/op', '/']) {
      const once = toPublicPath(link, pathMode);
      expect(toPublicPath(once, pathMode)).toBe(once);
    }
    expect(toPublicPath('/products/mug', { storeBase: null })).toBe('/products/mug');
  });

  it('does not add a store query to admin links', () => {
    const ctx = { storeBase: '/s/acme' };
    expect(toPublicPath('/app/login', ctx)).toBe('/app/login');
    expect(toPublicPath('/app/verify?token=abc', ctx)).toBe('/app/verify?token=abc');
    expect(toPublicPath('/products/mug', ctx)).toBe('/s/acme/products/mug');
    expect(toPublicPath('/app/login', ctx)).not.toContain('store=');
  });

  it('keeps a theme preview inside the admin, where the session cookie is sent', () => {
    expect(toPublicPath('/?preview_install=abc', hostMode)).toBe('/app/preview/?preview_install=abc');
    expect(toPublicPath('/pages/faq?preview_page=page_abc', hostMode)).toBe('/pages/faq?preview_page=page_abc');
    expect(toPublicPath('/blog/hello?preview_post=post_abc', pathMode)).toBe('/s/acme/blog/hello?preview_post=post_abc');
    expect(toPublicPath('/products/mug', { storeBase: '', preview: true })).toBe('/app/preview/products/mug');
    expect(toPublicPath('/app/theme', { storeBase: '', preview: true })).toBe('/app/theme');
  });

  it('no longer maps the retired prefixes: source emits /app and /op itself, and classify() redirects stale links', () => {
    // A stale /admin link is just an unknown storefront path here; the request for it is answered with a redirect.
    expect(toPublicPath('/admin/orders', pathMode)).toBe('/s/acme/admin/orders');
    expect(toPublicPath('/platform', { storeBase: null })).toBe('/platform');
  });

  it('rewrites each url in a srcset', () => {
    expect(toPublicSrcset('/images/a.jpg 1x, /images/b.jpg 2x', pathMode)).toBe('/s/acme/images/a.jpg 1x, /s/acme/images/b.jpg 2x');
    expect(toPublicSrcset('https://cdn.example.com/a.jpg 480w', pathMode)).toBe('https://cdn.example.com/a.jpg 480w');
  });
});

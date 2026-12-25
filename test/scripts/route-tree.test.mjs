import { existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { classify } from '../../src/config/addressing.ts';

// /app and /op are real routes: src/pages/app (its API in src/pages/app/api) and src/pages/op. The old trees are gone
// and their public prefixes only redirect. These tests keep it that way: a page added back under src/pages/admin
// would be unreachable (the middleware answers /admin with a redirect), so it must fail here, not silently.

const pages = fileURLToPath(new URL('../../src/pages/', import.meta.url));

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = `${dir}/${name}`;
    return statSync(full).isDirectory() ? files(full) : [full.slice(pages.length)];
  });
}

describe('the page tree', () => {
  it('no longer has the retired admin, admin API or platform trees', () => {
    for (const retired of ['admin', 'api/admin', 'platform']) {
      expect(existsSync(`${pages}${retired}`), `src/pages/${retired} must not exist`).toBe(false);
    }
  });

  it('has the admin at src/pages/app and its API at src/pages/app/api', () => {
    for (const page of ['index.astro', 'login.astro', 'verify.astro', 'jump.astro', 'orders/index.astro', 'theme.astro']) {
      expect(existsSync(`${pages}app/${page}`), `src/pages/app/${page}`).toBe(true);
    }
    for (const api of ['products.ts', 'orders/[id].ts', 'theme.ts', 'users.ts']) {
      expect(existsSync(`${pages}app/api/${api}`), `src/pages/app/api/${api}`).toBe(true);
    }
  });

  it('has the operator console at src/pages/op', () => {
    for (const page of ['index.astro', 'login.astro', 'verify.astro', 'logout.astro', 'tools/index.astro', 'tools/import.astro', 'tools/redirects.astro', 'tools/invitations.astro', 'tools/activity.astro', 'stores/new.astro']) {
      expect(existsSync(`${pages}op/${page}`), `src/pages/op/${page}`).toBe(true);
    }
  });

  it('has no 404 stub standing in for /app or /op', () => {
    const catchAlls = [...files(`${pages}app`), ...files(`${pages}op`)].filter((f) => /\[\.\.\.[^\]]+\]/.test(f));
    expect(catchAlls).toEqual([]);
  });
});

describe('a public /app or /op path is its own page-tree path', () => {
  it.each(['/app', '/app/orders/ord_1', '/app/api/products', '/app/login'])('%s on a store host', (path) => {
    expect(classify(path, 'store')).toEqual({ kind: 'admin', inner: path, preview: false });
    expect(classify(path, 'platform')).toEqual({ kind: 'admin', inner: path, preview: false });
  });

  it.each(['/op', '/op/login', '/op/verify'])('%s on the platform host, and a 404 on a store host', (path) => {
    expect(classify(path, 'platform')).toEqual({ kind: 'operator', inner: path });
    expect(classify(path, 'store')).toEqual({ kind: 'notfound' });
  });
});

describe('the retired prefixes redirect, on every host', () => {
  it.each([
    ['/admin', '/app'],
    ['/admin/', '/app/'],
    ['/admin/orders/5', '/app/orders/5'],
    ['/api/admin', '/app/api'],
    ['/api/admin/products/7', '/app/api/products/7'],
    ['/platform', '/op'],
    ['/platform/login', '/op/login'],
  ])('%s -> %s', (from, to) => {
    expect(classify(from, 'store')).toEqual({ kind: 'redirect', to });
    expect(classify(from, 'platform')).toEqual({ kind: 'redirect', to });
  });

  it('does not treat look-alike paths as retired', () => {
    expect(classify('/administrator', 'store')).toEqual({ kind: 'store', slug: null, inner: '/administrator' });
    expect(classify('/platforms', 'store')).toEqual({ kind: 'store', slug: null, inner: '/platforms' });
  });

  it('sends a store-prefixed admin link to /app without a store query', () => {
    expect(classify('/s/acme/admin/orders', 'platform')).toEqual({ kind: 'redirect', to: '/app/orders' });
  });
});

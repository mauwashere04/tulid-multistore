import { describe, expect, it } from 'vitest';
import { RESERVED_SLUGS, normalizeHostnameInput, validateHostname, validateSlug } from './slugs';

/** What the "Add store" form and the store page rely on. A wrong rule here lets a bad address into the registry. */
describe('validateSlug', () => {
  it('accepts lowercase letters, digits and inner dashes, 3 to 40 characters', () => {
    for (const slug of ['abc', 'a1b', '123', 'acme-mugs', 'shop42', 'a-b-c', 'a'.repeat(40)]) {
      expect(validateSlug(slug), slug).toBeNull();
    }
  });

  it('rejects the wrong length', () => {
    for (const slug of ['', 'a', 'ab', 'a'.repeat(41)]) expect(validateSlug(slug), slug).toMatch(/3 to 40 characters/);
  });

  it('rejects uppercase, spaces, underscores, dots, slashes and non-ASCII', () => {
    for (const slug of ['Acme', 'ACME', 'acme mugs', 'acme_mugs', 'acme.mugs', 'a/b', 'café', 'acme!', ' acme', 'acme\n']) {
      expect(validateSlug(slug), JSON.stringify(slug)).toMatch(/lowercase letters, digits and dashes/);
    }
  });

  it('rejects a leading or trailing dash', () => {
    for (const slug of ['-acme', 'acme-', '-acme-', '---']) expect(validateSlug(slug), slug).toMatch(/start or end with a dash/);
  });

  it('rejects the words the router and the page tree use', () => {
    for (const word of ['app', 'op', 'api', 's', 'hooks', 'admin', 'platform', 'www']) {
      expect(RESERVED_SLUGS.has(word), word).toBe(true);
    }
    // 3 characters or more, so they fail on the reserved list rather than on length.
    for (const word of ['app', 'api', 'hooks', 'admin', 'platform', 'www', 'stores', 'v1', 'products', 'checkout']) {
      if (word.length >= 3) expect(validateSlug(word), word).toMatch(/reserved/);
    }
    expect(validateSlug('op')).not.toBeNull();
    expect(validateSlug('s')).not.toBeNull();
  });

  it('does not reserve look-alikes', () => {
    for (const slug of ['apps', 'my-app', 'api2', 'shop-admin', 'platforms']) expect(validateSlug(slug), slug).toBeNull();
  });

  it('reserves the name of every top-level page, so a new page cannot be shadowed by a store', () => {
    const names = [
      ...new Set(
        Object.keys(import.meta.glob('../pages/**/*.{ts,astro}'))
          .map((key) => key.slice('../pages/'.length).split('/')[0])
          .filter((f) => !f.includes('.test.') && !f.startsWith('404') && !f.startsWith('index'))
          .map((f) => f.replace(/\.(astro|ts)$/, '').replace(/\.(txt|xml|ico)$/, '')),
      ),
    ];
    expect(names.length).toBeGreaterThan(10);
    const missing = names.filter((n) => !RESERVED_SLUGS.has(n));
    expect(missing, `add these to RESERVED_SLUGS in src/config/slugs.ts: ${missing.join(', ')}`).toEqual([]);
  });
});

describe('normalizeHostnameInput', () => {
  it('reduces whatever was typed to a bare lowercase hostname', () => {
    const cases: Array<[string, string]> = [
      ['shop.example.com', 'shop.example.com'],
      ['  Shop.Example.COM  ', 'shop.example.com'],
      ['https://shop.example.com', 'shop.example.com'],
      ['HTTP://Shop.Example.com/', 'shop.example.com'],
      ['https://shop.example.com/products/mug?x=1#top', 'shop.example.com'],
      ['shop.example.com/', 'shop.example.com'],
      ['shop.example.com:8443', 'shop.example.com'],
      ['shop.example.com.', 'shop.example.com'],
      ['https://user:pw@shop.example.com:443/path', 'shop.example.com'],
      ['', ''],
      ['   ', ''],
    ];
    for (const [typed, expected] of cases) expect(normalizeHostnameInput(typed), typed).toBe(expected);
    expect(normalizeHostnameInput(null)).toBe('');
    expect(normalizeHostnameInput(undefined)).toBe('');
  });

  it('is idempotent', () => {
    const once = normalizeHostnameInput('HTTPS://Shop.Example.com/a');
    expect(normalizeHostnameInput(once)).toBe(once);
  });
});

describe('validateHostname', () => {
  it('accepts ordinary hostnames, including a dev .localhost name', () => {
    for (const h of ['shop.example.com', 'a.b.c.example.co.uk', 'xn--caf-dma.example.com', 'gamma.localhost', 'localhost', 'my-shop.io']) {
      expect(validateHostname(h), h).toBeNull();
    }
  });

  it('rejects anything that is not a bare hostname', () => {
    for (const h of ['', 'shop example.com', '-shop.example.com', 'shop-.example.com', 'shop..example.com', '.example.com', 'shop_1.example.com', 'shop.example.com/x', 'Shop.Example.com', 'a'.repeat(64) + '.com']) {
      expect(validateHostname(h), JSON.stringify(h)).toMatch(/Domain/);
    }
  });
});

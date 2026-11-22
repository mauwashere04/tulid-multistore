import { describe, expect, it } from 'vitest';
import {
  CACHE_TAG,
  addCacheTags,
  normalizeCacheTags,
  productCacheTags,
  responseCacheTags,
} from './tags';

describe('cache tags', () => {
  it('classifies public response families for one store', () => {
    expect(responseCacheTags('/products/mug', 200, 'acme')).toEqual(['acme:catalog', 'acme:shell']);
    expect(responseCacheTags('/pages/about', 200, 'acme')).toEqual(['acme:catalog', 'acme:shell']);
    expect(responseCacheTags('/s/acme/products/mug', 200, 'acme')).toEqual(['acme:catalog', 'acme:shell']);
    expect(responseCacheTags('/api/products/mug', 200, 'acme')).toEqual(['acme:catalog']);
    expect(responseCacheTags('/app/preview/products/mug', 200, 'acme')).toEqual([]);
    expect(responseCacheTags('/app/orders', 200, 'acme')).toEqual([]);
    expect(responseCacheTags('/cart', 200, 'acme')).toEqual([]);
    expect(responseCacheTags('/products/missing', 404, 'acme')).toEqual([]);
    expect(responseCacheTags('/products/mug', 200, 'beta')).toEqual(['beta:catalog', 'beta:shell']);
  });

  it('merges generic and route-specific tags deterministically', () => {
    const headers = new Headers({ 'cache-tag': CACHE_TAG.product('prod_abc123') });
    addCacheTags(headers, [
      CACHE_TAG.catalog,
      CACHE_TAG.product('prod_abc123'),
      CACHE_TAG.shell,
    ]);
    expect(headers.get('cache-tag')).toBe('catalog,product:prod_abc123,shell');
  });

  it('rejects values Cloudflare would silently discard', () => {
    expect(() => normalizeCacheTags(['has space'])).toThrow('Invalid cache tag');
    expect(() => normalizeCacheTags(['has,comma'])).toThrow('Invalid cache tag');
    expect(() => normalizeCacheTags(['café'])).toThrow('Invalid cache tag');
  });

  it('builds unique tags only from prefixed public product ids', () => {
    expect(productCacheTags(['prod_b', 'prod_a', 'prod_b', null, '7'], 'acme')).toEqual([
      'acme:product:prod_a',
      'acme:product:prod_b',
    ]);
  });
});

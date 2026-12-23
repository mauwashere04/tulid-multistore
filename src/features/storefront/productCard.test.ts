import { describe, it, expect } from 'vitest';
import type { Product } from '../products/db';
import { buildProductCard, cardImageKeys, cardPriceLabel } from './productCard';

const product = (over: Partial<Product> = {}): Product =>
  ({
    id: 1,
    public_id: 'prod_0000000001',
    name: 'Mug',
    slug: 'mug',
    price_cents: 1500,
    image_key: 'media/one.webp',
    stock: 5,
    active: 1,
    ...over,
  }) as Product;

const opts = { currency: 'usd' };

describe('cardImageKeys', () => {
  it('leads with the product image, then the gallery, each once', () => {
    expect(cardImageKeys('media/a.webp', ['media/a.webp', 'media/b.webp', 'media/c.webp'])).toEqual([
      'media/a.webp',
      'media/b.webp',
      'media/c.webp',
    ]);
  });

  it('skips a missing or empty first image so the next gallery image leads', () => {
    expect(cardImageKeys(null, ['media/b.webp'])).toEqual(['media/b.webp']);
    expect(cardImageKeys('', ['', 'media/b.webp'])).toEqual(['media/b.webp']);
  });

  it('is empty when there is nothing, which is when the placeholder is right', () => {
    expect(cardImageKeys(null, [])).toEqual([]);
  });
});

describe('buildProductCard images', () => {
  it('shows the next gallery image instead of the placeholder when the product image is empty', () => {
    const card = buildProductCard(product({ image_key: null }), opts, { galleryKeys: ['media/two.webp', 'media/three.webp'] });
    expect(card.image.src).toBe('/images/media/two.webp');
    expect(card.image.fallbacks).toEqual(['/images/media/three.webp']);
  });

  it('keeps the product image first and offers the rest as load-failure fallbacks', () => {
    const card = buildProductCard(product(), opts, { galleryKeys: ['media/one.webp', 'media/two.webp'] });
    expect(card.image.src).toBe('/images/media/one.webp');
    expect(card.image.fallbacks).toEqual(['/images/media/two.webp']);
  });

  it('uses the placeholder only when the product has no image at all, with no fallbacks', () => {
    const card = buildProductCard(product({ image_key: null }), opts, { galleryKeys: [] });
    expect(card.image.src).toBe('/placeholder.png');
    expect(card.image.fallbacks).toBeUndefined();
  });
});

describe('card price', () => {
  it('shows From <cheapest> when variants cost different amounts', () => {
    expect(cardPriceLabel(1500, 'usd', { min: 1200, max: 2400 })).toBe('From $12.00');
    expect(buildProductCard(product(), opts, { galleryKeys: [], priceRange: { min: 1200, max: 2400 } }).formattedPrice).toBe(
      'From $12.00',
    );
  });

  it('shows the plain price when every variant costs the same, or there are none', () => {
    expect(cardPriceLabel(1500, 'usd', { min: 1200, max: 1200 })).toBe('$12.00');
    expect(cardPriceLabel(1500, 'usd')).toBe('$15.00');
    expect(buildProductCard(product(), opts).formattedPrice).toBe('$15.00');
  });
});

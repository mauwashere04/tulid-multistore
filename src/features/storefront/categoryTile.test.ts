import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildCategoryTile } from './categoryTile';

const options = { href: '/categories/mugs', baseUrl: '' };
const input = { name: 'Mugs', slug: 'mugs', imageKey: null, imageAlt: null, description: null };

describe('buildCategoryTile', () => {
  it('uses the category image, with its alt text or else the name', () => {
    const tile = buildCategoryTile({ ...input, imageKey: 'media/mugs.jpg', imageAlt: 'A stack of mugs' }, options);
    expect(tile.image?.src).toContain('media/mugs.jpg');
    expect(tile.image?.alt).toBe('A stack of mugs');
    expect(buildCategoryTile({ ...input, imageKey: 'media/mugs.jpg' }, options).image?.alt).toBe('Mugs');
  });

  it('has no image object at all when there is no image (a clean fallback, no placeholder)', () => {
    expect(buildCategoryTile(input, options).image).toBeNull();
  });

  it('turns the stored description into one line of plain text', () => {
    const tile = buildCategoryTile({ ...input, description: '<p>Hand <strong>thrown</strong> mugs.</p><ul><li>Dishwasher safe</li></ul>' }, options);
    expect(tile.description).toBe('Hand thrown mugs. Dishwasher safe');
    expect(tile.description).not.toMatch(/[<>]/);
  });

  it('an empty or missing description is the empty string, never "undefined" or "null"', () => {
    for (const description of [null, undefined, '', '   ', '<p></p>']) {
      expect(buildCategoryTile({ ...input, description }, options).description).toBe('');
    }
  });

  it('falls back to a default name rather than rendering an empty heading', () => {
    expect(buildCategoryTile({ ...input, name: '   ' }, options).name).toBe('Category');
  });
});

describe('CategoryTile.astro', () => {
  const source = readFileSync(new URL('./controls/CategoryTile.astro', import.meta.url), 'utf8');
  it('fills the tile with the image (object-cover) and clamps the description to two lines', () => {
    expect(source).toContain('object-cover');
    expect(source).toContain('-webkit-line-clamp:2');
  });
  it('writes no <img> or description paragraph without a value', () => {
    expect(source).toContain('image && (');
    expect(source).toContain("tile.description !== '' && (");
  });
});

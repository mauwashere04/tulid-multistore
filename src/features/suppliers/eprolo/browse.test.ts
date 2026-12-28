import { describe, expect, it, vi } from 'vitest';
import type { EproloProduct, EproloProductListQuery } from './client';
import {
  BROWSE_PAGE_SIZE,
  SEARCH_PAGE_SIZE,
  SEARCH_WINDOW,
  browseEprolo,
  browseParams,
  inCategory,
  matchesKeyword,
  parseBrowseQuery,
} from './browse';

function product(id: string, title: string, extra: Partial<EproloProduct> = {}): EproloProduct {
  return { id, title, status: 1, body_html: null, imagefirst: null, variantlist: [], imagelist: [], optionlist: [], ...extra };
}

function lister(pages: { mine?: (q: EproloProductListQuery) => EproloProduct[]; all?: (page: number) => EproloProduct[] }) {
  const searchProducts = vi.fn(async (q: EproloProductListQuery = {}) => pages.mine?.(q) ?? []);
  const getAllProducts = vi.fn(async (page = 1) => pages.all?.(page) ?? []);
  return { client: { searchProducts, getAllProducts }, searchProducts, getAllProducts };
}

describe('parseBrowseQuery', () => {
  it('reads source, page, keyword and a numeric category', () => {
    const q = parseBrowseQuery(new URLSearchParams('source=all&page=3&q=%20yoga%20%20mat%20&category=24'));
    expect(q).toEqual({ source: 'all', page: 3, keyword: 'yoga mat', categoryId: '24' });
  });

  it('is null without a source and drops a non-numeric category', () => {
    expect(parseBrowseQuery(new URLSearchParams('q=mat'))).toBeNull();
    expect(parseBrowseQuery(new URLSearchParams('source=mine&category=24;drop&page=-2'))).toEqual({
      source: 'mine',
      page: 1,
      keyword: '',
      categoryId: '',
    });
  });

  it('browseParams keeps the search across pages', () => {
    const q = { source: 'all' as const, page: 1, keyword: 'mat', categoryId: '24' };
    expect(browseParams(q, 2).toString()).toBe('source=all&q=mat&category=24&page=2');
    expect(browseParams({ ...q, keyword: '', categoryId: '' }, 1).toString()).toBe('source=all');
  });
});

describe('matching', () => {
  const belt = product('10086926', 'KNOW DREAM women&#039;s Leather Belt', {
    wareTypeId: ',24,19,',
    variantlist: [{ id: '1', title: null, sku: 'SKU-BLK-42', productid: '10086926', imagesid: null, option1: null, option2: null, option3: null, cost: 1, weight: null, inventory_quantity: null, position: null }],
  });

  it('matches every word against title (entities decoded), id and SKU', () => {
    expect(matchesKeyword(belt, "women's belt")).toBe(true);
    expect(matchesKeyword(belt, 'LEATHER')).toBe(true);
    expect(matchesKeyword(belt, 'sku-blk')).toBe(true);
    expect(matchesKeyword(belt, '10086926')).toBe(true);
    expect(matchesKeyword(belt, 'belt wallet')).toBe(false);
    expect(matchesKeyword(belt, '')).toBe(true);
  });

  it('matches a category id inside ",24,19," without partial hits', () => {
    expect(inCategory(belt, '19')).toBe(true);
    expect(inCategory(belt, '24')).toBe(true);
    expect(inCategory(belt, '4')).toBe(false);
    expect(inCategory(belt, '')).toBe(true);
    expect(inCategory(product('1', 'x'), '24')).toBe(false);
  });
});

describe('browseEprolo', () => {
  it('browses this account from EPROLO page_index 0 and passes the category to product_list.html', async () => {
    const full = Array.from({ length: BROWSE_PAGE_SIZE }, (_, i) => product(String(i), `P${i}`));
    const { client, searchProducts } = lister({ mine: () => full });
    const result = await browseEprolo(client, { source: 'mine', page: 1, keyword: '', categoryId: '24' });
    expect(searchProducts).toHaveBeenCalledWith({ page_index: 0, page_size: BROWSE_PAGE_SIZE, wareTypeId: '24' });
    expect(result).toMatchObject({ nextPage: 2, searched: false, scanned: null });
    expect(result.products).toHaveLength(BROWSE_PAGE_SIZE);
  });

  it('browses the catalogue one EPROLO page at a time (page starts at 1)', async () => {
    const { client, getAllProducts } = lister({ all: () => [product('1', 'A')] });
    const result = await browseEprolo(client, { source: 'all', page: 4, keyword: '', categoryId: '' });
    expect(getAllProducts).toHaveBeenCalledWith(4);
    expect(result.nextPage).toBe(5);
  });

  it('searches a window of catalogue pages, filtering by keyword and category', async () => {
    const { client, getAllProducts } = lister({
      all: (page) =>
        page > 7
          ? []
          : [
              product(`${page}a`, `Yoga mat ${page}`, { wareTypeId: page % 2 ? ',24,' : ',11,' }),
              product(`${page}b`, `Phone case ${page}`, { wareTypeId: ',24,' }),
            ],
    });
    const first = await browseEprolo(client, { source: 'all', page: 1, keyword: 'yoga', categoryId: '24' });
    expect(getAllProducts.mock.calls.map((c) => c[0])).toEqual([1, 2, 3, 4, 5]);
    expect(first.products.map((p) => p.id)).toEqual(['1a', '3a', '5a']);
    expect(first).toMatchObject({ nextPage: 2, scanned: { from: 1, to: 5 }, searched: true });

    getAllProducts.mockClear();
    const second = await browseEprolo(client, { source: 'all', page: 2, keyword: 'yoga', categoryId: '24' });
    expect(getAllProducts.mock.calls.map((c) => c[0])).toEqual([6, 7, 8, 9, 10]);
    expect(second.products.map((p) => p.id)).toEqual(['7a']);
    // Page 8 was empty: the catalogue ended, so there is no next page.
    expect(second).toMatchObject({ nextPage: null, scanned: { from: 6, to: 8 } });
  });

  it('searches this account in 200-product pages and stops at a short page', async () => {
    const { client, searchProducts } = lister({
      mine: (q) =>
        q.page_index === 0
          ? Array.from({ length: SEARCH_PAGE_SIZE }, (_, i) => product(`m${i}`, i === 7 ? 'Yoga block' : `Thing ${i}`))
          : [product('last', 'Yoga strap')],
    });
    const result = await browseEprolo(client, { source: 'mine', page: 1, keyword: 'yoga', categoryId: '' });
    expect(searchProducts).toHaveBeenCalledTimes(SEARCH_WINDOW);
    expect(searchProducts.mock.calls[0]?.[0]).toEqual({ page_index: 0, page_size: SEARCH_PAGE_SIZE, wareTypeId: undefined });
    expect(result.products.map((p) => p.id)).toEqual(['m7', 'last']);
    expect(result).toMatchObject({ nextPage: null, scanned: { from: 0, to: 1 } });
  });
});

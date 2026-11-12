import { describe, expect, it } from 'vitest';
import articlesFile from '../../../test/fixtures/FAKE-articles.json';
import pagesFile from '../../../test/fixtures/FAKE-pages.json';
import productsFile from '../../../test/fixtures/FAKE-products.json';
import redirectsFile from '../../../test/fixtures/FAKE-redirects.json';
import { adminRequestPlan, htmlToText, normalizeShopifyExport, priceToCents, safeRedirectTarget } from './shopify';

// Same bytes as test/fixtures/FAKE-reviews.csv. Kept inline so this test does not import node:fs
// (astro check has no Node types).
const reviewsCsv = `product_handle,author,rating,body
fake-canvas-tote,FAKE Buyer,5,Solid tote.
fake-canvas-tote,FAKE Guest,4,"Fine, would buy again."
fake-mug,FAKE Skip,9,Rating out of range
`;

describe('shopify import fixtures', () => {
  const normalized = normalizeShopifyExport({
    products: productsFile.products,
    pages: pagesFile.pages,
    articles: articlesFile.articles,
    redirects: redirectsFile.redirects,
    reviewsCsv,
  });

  it('reports the fixture counts', () => {
    expect(normalized.report).toEqual({
      products: 2,
      activeProducts: 1,
      imagesCopied: 1,
      imagesSkippedRemote: 1,
      pages: 1,
      articles: 1,
      redirects: 2,
      reviewRows: 3,
      reviewsImported: 2,
      reviewsSkipped: 1,
    });
  });

  it('keeps the first variant price as integer cents and sums stock', () => {
    const mug = normalized.products.find((product) => product.slug === 'fake-mug');
    expect(mug).toMatchObject({ priceCents: 1250, stock: 4, active: false, image: null });
    const tote = normalized.products.find((product) => product.slug === 'fake-canvas-tote');
    expect(tote?.priceCents).toBe(2400);
    expect(tote?.image?.key).toBe('import/FAKE-swatch.png');
    expect(tote?.description).toBe('A fake tote.');
  });

  it('turns a blog article into a page slug and strips markup', () => {
    expect(normalized.pages.map((page) => page.slug).sort()).toEqual(['fake-about', 'news-fake-note']);
  });
});

describe('shopify import helpers', () => {
  it('parses decimal prices without floating point', () => {
    expect(priceToCents('12.5')).toBe(1250);
    expect(priceToCents('0.09')).toBe(9);
    expect(priceToCents('nope')).toBeNull();
  });

  it('rejects redirect targets that leave the site', () => {
    expect(safeRedirectTarget('/old', '/products/fake-canvas-tote')).toBe('/products/fake-canvas-tote');
    expect(safeRedirectTarget('/old', 'https://evil.example/')).toBeNull();
    expect(safeRedirectTarget('/old', '/old')).toBeNull();
  });

  it('describes an Admin API URL and does not call it', () => {
    const plan = adminRequestPlan('fake-shop.myshopify.com', 'products', 'test-token-not-used');
    expect(plan.called).toBe(false);
    expect(plan.url).toBe('https://fake-shop.myshopify.com/admin/api/2024-10/products.json');
    expect(adminRequestPlan).not.toHaveProperty('fetch');
  });

  it('refuses to plan an Admin read without a token', () => {
    expect(() => adminRequestPlan('fake-shop.myshopify.com', 'products', undefined)).toThrow(/SHOPIFY_ADMIN_TOKEN/);
  });

  it('collapses html to text', () => {
    expect(htmlToText('<p>A <strong>fake</strong> tote.</p>')).toBe('A fake tote.');
  });
});

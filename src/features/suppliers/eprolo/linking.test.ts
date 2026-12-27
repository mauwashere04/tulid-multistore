import { describe, expect, it } from 'vitest';
import type { EproloProduct, EproloVariant } from './client';
import { planLinks } from './linking';
import { decodeEntities, htmlToText, retailPriceCents, safeImageUrl } from './importer';

function variant(id: string, over: Partial<EproloVariant> = {}): EproloVariant {
  return {
    id,
    title: null,
    sku: null,
    productid: 'P1',
    imagesid: null,
    option1: null,
    option2: null,
    option3: null,
    cost: '5.00',
    weight: 200,
    inventory_quantity: 10,
    position: 1,
    ...over,
  };
}

function product(variants: EproloVariant[]): EproloProduct {
  return { id: 'P1', title: 'Belt', status: 1, body_html: null, imagefirst: null, variantlist: variants, imagelist: [], optionlist: [] };
}

describe('planLinks', () => {
  it('links a product without variants to EPROLO’s only variant', () => {
    const plan = planLinks({ productId: 5, localVariants: [], product: product([variant('V1')]) });
    expect(plan).toEqual({
      ok: true,
      unmatched: [],
      links: [{ productId: 5, variantId: 0, externalProductId: 'P1', externalVariantId: 'V1', externalSku: null, costCents: 500 }],
    });
  });

  it('asks for a choice when a single product meets several EPROLO variants', () => {
    const plan = planLinks({ productId: 5, localVariants: [], product: product([variant('V1'), variant('V2')]) });
    expect(plan.ok).toBe(false);
    const chosen = planLinks({ productId: 5, localVariants: [], product: product([variant('V1'), variant('V2')]), explicit: new Map([[0, 'V2']]) });
    expect(chosen.ok && chosen.links[0]?.externalVariantId).toBe('V2');
  });

  it('matches store variants by SKU, then by label, and reports the rest', () => {
    const remote = [variant('VS', { option1: 'Small', sku: 'BELT-S' }), variant('VM', { option1: 'Medium' })];
    const plan = planLinks({
      productId: 5,
      localVariants: [
        { id: 11, label: 'S', sku: 'belt-s' },
        { id: 12, label: 'medium', sku: null },
        { id: 13, label: 'XL', sku: null },
      ],
      product: product(remote),
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.links.map((l) => [l.variantId, l.externalVariantId])).toEqual([
      [11, 'VS'],
      [12, 'VM'],
    ]);
    expect(plan.unmatched).toEqual(['XL']);
  });

  it('an explicit choice wins, and one from another product is refused', () => {
    const remote = [variant('VS', { sku: 'S' }), variant('VM')];
    const plan = planLinks({ productId: 5, localVariants: [{ id: 11, label: 'S', sku: 'S' }], product: product(remote), explicit: new Map([[11, 'VM']]) });
    expect(plan.ok && plan.links[0]?.externalVariantId).toBe('VM');
    const bad = planLinks({ productId: 5, localVariants: [{ id: 11, label: 'S', sku: 'S' }], product: product(remote), explicit: new Map([[11, 'OTHER']]) });
    expect(bad.ok).toBe(false);
  });
});

describe('import helpers', () => {
  it('prices from cost with a markup, or a fixed price', () => {
    expect(retailPriceCents(1000, 100, null)).toBe(2000);
    expect(retailPriceCents(999, 35, null)).toBe(1349);
    expect(retailPriceCents(1000, 100, 2999)).toBe(2999);
    expect(retailPriceCents(0, 50, null)).toBe(1);
  });

  it('turns supplier HTML into plain text', () => {
    expect(htmlToText('<p>Features:</p><p>Strong&nbsp;&amp; light<br/>Size &#039;L&#039;</p><script>x()</script>')).toBe(
      "Features:\nStrong & light\nSize 'L'",
    );
    expect(decodeEntities('&lt;b&gt; &#x41;')).toBe('<b> A');
  });

  it('accepts only https image URLs on a public host name', () => {
    expect(safeImageUrl('//ae01.alicdn.com/kf/a.jpg')).toBe('https://ae01.alicdn.com/kf/a.jpg');
    expect(safeImageUrl('http://cdn.example.com/a.jpg')).toBe('https://cdn.example.com/a.jpg');
    expect(safeImageUrl('https://127.0.0.1/a.jpg')).toBeNull();
    expect(safeImageUrl('https://localhost/a.jpg')).toBeNull();
    expect(safeImageUrl('ftp://cdn.example.com/a.jpg')).toBeNull();
    expect(safeImageUrl('')).toBeNull();
  });
});

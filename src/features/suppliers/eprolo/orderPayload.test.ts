import { describe, expect, it } from 'vitest';
import { buildEproloOrder, linkForItem, type PayloadLink } from './orderPayload';

const address = JSON.stringify({
  name: 'Alex Rivera',
  line1: '100 Main St',
  line2: 'Apt 4',
  city: 'Miami',
  state: 'FL',
  postal: '33101',
  country: 'us',
  phone: '+1 305 555 0100',
});
const order = { public_id: 'ord_abc', email: 'alex@example.com', ship_address: address };
const links: PayloadLink[] = [
  { product_id: 1, variant_id: 0, external_product_id: 'P1', external_variant_id: 'V1' },
  { product_id: 2, variant_id: 20, external_product_id: 'P2', external_variant_id: 'V2-S' },
  { product_id: 2, variant_id: 21, external_product_id: 'P2', external_variant_id: 'V2-L' },
];

describe('linkForItem', () => {
  it('prefers the variant link, then the product link', () => {
    expect(linkForItem({ product_id: 2, variant_id: 21 }, links)?.external_variant_id).toBe('V2-L');
    expect(linkForItem({ product_id: 1, variant_id: 5 }, links)?.external_variant_id).toBe('V1');
    expect(linkForItem({ product_id: 2, variant_id: 99 }, links)).toBeNull();
    expect(linkForItem({ product_id: null, variant_id: null }, links)).toBeNull();
  });
});

describe('buildEproloOrder', () => {
  it('maps a paid order to the New Order body', () => {
    const result = buildEproloOrder({
      order,
      orderNumber: '1042',
      items: [
        { name: 'Belt', product_id: 1, variant_id: null, quantity: 2 },
        { name: 'Wraps L', product_id: 2, variant_id: 21, quantity: 1 },
        { name: 'Gift card', product_id: 9, variant_id: null, quantity: 1 },
      ],
      links,
    });
    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.payload).toEqual({
      order_id: 'ord_abc',
      order_number: '1042',
      tax_cost: 0,
      shipping_name: 'Alex Rivera',
      shipping_country: 'United States',
      shipping_country_code: 'US',
      shipping_province: 'FL',
      shipping_province_code: 'FL',
      shipping_city: 'Miami',
      shipping_address: '100 Main St',
      shipping_address2: 'Apt 4',
      shipping_post_code: '33101',
      shipping_phone: '+1 305 555 0100',
      email: 'alex@example.com',
      orderItemlist: [
        { variantsid: 'V1', quantity: 2 },
        { variantsid: 'V2-L', quantity: 1 },
      ],
    });
    expect(result.unlinked).toEqual(['Gift card']);
  });

  it('merges lines that order the same EPROLO variant', () => {
    const result = buildEproloOrder({
      order,
      orderNumber: '1',
      items: [
        { name: 'Belt', product_id: 1, variant_id: null, quantity: 1 },
        { name: 'Belt', product_id: 1, variant_id: null, quantity: 3 },
      ],
      links,
    });
    expect(result.kind === 'ok' && result.payload.orderItemlist).toEqual([{ variantsid: 'V1', quantity: 4 }]);
  });

  it('is not_linked when no line is linked', () => {
    expect(buildEproloOrder({ order, orderNumber: '1', items: [{ name: 'X', product_id: 9, variant_id: null, quantity: 1 }], links }).kind).toBe(
      'not_linked',
    );
  });

  it('refuses an incomplete address, naming what is missing', () => {
    const result = buildEproloOrder({
      order: { ...order, ship_address: JSON.stringify({ name: 'A', city: 'Miami', country: 'USA' }) },
      orderNumber: '1',
      items: [{ name: 'Belt', product_id: 1, variant_id: null, quantity: 1 }],
      links,
    });
    expect(result).toEqual({ kind: 'error', error: 'The shipping address is missing: street address, country.' });
  });

  it('refuses a linked line without an EPROLO variant', () => {
    const result = buildEproloOrder({
      order,
      orderNumber: '1',
      items: [{ name: 'Belt', product_id: 1, variant_id: null, quantity: 1 }],
      links: [{ product_id: 1, variant_id: 0, external_product_id: 'P1', external_variant_id: null }],
    });
    expect(result.kind).toBe('error');
  });

  it('falls back to the city when the address has no state', () => {
    const result = buildEproloOrder({
      order: { ...order, ship_address: JSON.stringify({ name: 'A', line1: '1 St', city: 'Singapore', country: 'SG' }) },
      orderNumber: '1',
      items: [{ name: 'Belt', product_id: 1, variant_id: null, quantity: 1 }],
      links,
    });
    expect(result.kind === 'ok' && result.payload.shipping_province).toBe('Singapore');
  });
});

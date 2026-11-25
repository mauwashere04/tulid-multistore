import { describe, it, expect } from 'vitest';
import { purchaseEventScript, type PurchaseItem } from './purchase';

const item = (over: Partial<PurchaseItem>): PurchaseItem => ({
  product_id: 1,
  public_id: null,
  name: 'Kettlebell',
  price_cents: 4346,
  quantity: 1,
  ...over,
});

const items = [item({ product_id: 7, quantity: 2 }), item({ product_id: 9, name: 'Mat', price_cents: 2578 })];
const order = { ref: 'ABC123', amount_total_cents: 2 * 4346 + 2578, currency: 'usd' };

describe('purchaseEventScript', () => {
  it('fires one guarded purchase for dataLayer, gtag and the Meta Pixel', () => {
    const script = purchaseEventScript(order, items);
    expect(script).not.toBeNull();
    expect(script).toContain('sp_purchase_ABC123');
    expect(script).toContain('"transaction_id":"ABC123"');
    expect(script).toContain('"value":112.7');
    expect(script).toContain('"currency":"USD"');
    expect(script).toContain("dataLayer.push({ event: 'purchase'");
    expect(script).toContain("gtag('event', 'purchase'");
    expect(script).toContain("fbq('track', 'Purchase'");
    expect(script).toContain('eventID');
    expect(script).toContain('"content_ids":["7","9"]');
    expect(script).toContain('"num_items":3');
  });

  it('cannot be closed by a product name', () => {
    const script = purchaseEventScript(order, [item({ name: '</script><b>' })]);
    expect(script).not.toContain('</script>');
    expect(script).toContain('\\u003c/script>');
  });

  it('is null for a zero total', () => {
    expect(purchaseEventScript({ ...order, amount_total_cents: 0 }, items)).toBeNull();
  });

  it('is null with no items', () => {
    expect(purchaseEventScript(order, [])).toBeNull();
  });
});

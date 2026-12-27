import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { confirmationSummary } from './confirmation';

const page = readFileSync(new URL('../../pages/order/[token].astro', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../themes/gfg/assets/theme.css', import.meta.url), 'utf8');

const base = {
  shipping_cents: 0,
  shipping_label: null,
  discount_cents: 0,
  tax_cents: 0,
  delivery_method: null,
  ship_address: null,
};
const items = [
  { price_cents: 2500, quantity: 2 },
  { price_cents: 1000, quantity: 1 },
];

describe('confirmationSummary', () => {
  it('counts units and sums line totals for the subtotal', () => {
    const s = confirmationSummary(base, items);
    expect(s.itemCount).toBe(3);
    expect(s.subtotalCents).toBe(6000);
  });

  it('labels shipping with the stored method and reads the address snapshot', () => {
    const s = confirmationSummary(
      {
        ...base,
        delivery_method: 'shipping',
        shipping_cents: 795,
        shipping_label: 'Standard',
        ship_address: JSON.stringify({
          name: 'Ana Cruz',
          line1: '12 Main St',
          line2: null,
          city: 'Austin',
          state: 'TX',
          postal: '78701',
          country: 'US',
        }),
      },
      items,
    );
    expect(s.shipping).toEqual({ label: 'Shipping (Standard)', cents: 795 });
    expect(s.shippingMethod).toBe('Standard');
    expect(s.addressLines).toEqual(['Ana Cruz', '12 Main St', 'Austin, TX, 78701', 'US']);
  });

  it('keeps a free shipping row (0 cents) when the order ships', () => {
    const s = confirmationSummary({ ...base, delivery_method: 'shipping' }, items);
    expect(s.shipping).toEqual({ label: 'Shipping', cents: 0 });
  });

  it('has no shipping row, method or address for a digital-only order', () => {
    const s = confirmationSummary(base, items);
    expect(s.shipping).toBeNull();
    expect(s.shippingMethod).toBeNull();
    expect(s.addressLines).toEqual([]);
  });

  it('shows pickup without an address and tolerates a corrupt snapshot', () => {
    expect(confirmationSummary({ ...base, delivery_method: 'pickup' }, items).shipping).toEqual({ label: 'Pickup', cents: 0 });
    expect(confirmationSummary({ ...base, ship_address: '{nope' }, items).addressLines).toEqual([]);
  });

  it('passes discount and tax through, never negative', () => {
    const s = confirmationSummary({ ...base, discount_cents: 500, tax_cents: -1 }, items);
    expect(s.discountCents).toBe(500);
    expect(s.taxCents).toBe(0);
  });
});

describe('order confirmation page', () => {
  it('keeps guest capability-token security', () => {
    expect(page).toContain('isAccessToken(token)');
    expect(page).toContain('isLegacyPublicId(token)');
    expect(page).toContain("return new Response('Not found', { status: 404 })");
    expect(page).toContain("Astro.response.headers.set('cache-control', 'private, no-store')");
    expect(page).toContain("Astro.response.headers.set('referrer-policy', 'no-referrer')");
  });

  it('clears the cart, prints the purchase event and keeps the polling fallback', () => {
    expect(page).toContain('if (order) clearCart(Astro.cookies)');
    expect(page).toContain('purchaseEventScript({ ...order, ref: orderRef }, items)');
    expect(page).toContain('<script is:inline set:html={purchaseScript} />');
    expect(page).toContain('<meta http-equiv="refresh" content="3" />');
    expect(page).toMatch(/<div class="oc-wrap oc-pending">[\s\S]*<div class="oc-card">/);
  });

  it('renders the summary totals, order details and the Continue shopping CTA', () => {
    for (const text of ['Order summary', '<dt>Subtotal</dt>', '{summary.shipping.label}', "'Free'", '<dt>Discount</dt>', '<dt>Total</dt>', 'Order details', '<dt>Contact</dt>', '<dt>Shipping address</dt>', '<dt>Shipping method</dt>', '<dt>Payment</dt>']) {
      expect(page).toContain(text);
    }
    expect(page).toContain('{order.currency.toUpperCase()}');
    expect(page).toContain('<a class="oc-cta" href={shopHref}>Continue shopping <span aria-hidden="true">&rarr;</span></a>');
    expect(page).toContain('Need help? Email <a href={supportHref}>{supportEmail}</a>');
    expect(page).toContain('Astro.locals.settings?.footer?.email');
  });

  it('keeps downloads behind the access token and the refund guard, and refund amounts only', () => {
    expect(page).toContain('items.some((item) => item.file_key) && isAccessToken(token)');
    expect(page).toContain('order.refunded_cents >= order.amount_total_cents');
    expect(page).toContain('Unavailable after refund');
    expect(page).toContain('href={`/order/${token}/download/${item.public_id}`}');
    expect(page).toContain('order.refunded_cents > 0');
    expect(page).not.toMatch(/refund_review_reason|external_note|internal_note/);
  });

  it('has no status pills or badges', () => {
    expect(page).not.toMatch(/class="[^"]*(badge|pill|chip)/i);
    expect(page).not.toMatch(/<Badge\b/);
  });

  it('is styled by the gfg theme', () => {
    for (const rule of ['.oc-confirm', '.oc-check', '.oc-grid', '.oc-card', '.oc-item', '.oc-totals', '.oc-total-final', '.oc-paid', '.oc-side', '.oc-details', '.oc-cta', '.oc-help', '.oc-next']) {
      expect(css).toContain(rule);
    }
    expect(css).toContain('grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.9fr)');
    expect(css).toContain('.co-edit-link');
  });
});

describe('edited files are clean UTF-8', () => {
  it('has no mojibake', () => {
    for (const text of [page, css]) {
      expect(text).not.toMatch(/\u00C3|\u00E2\u20AC|[\u0080-\u009F]/);
    }
  });
});

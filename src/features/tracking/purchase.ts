import type { Order, OrderItem } from '../orders/db';

/** The order fields the purchase event needs, plus the customer-facing reference the page shows. */
export type PurchaseOrder = Pick<Order, 'amount_total_cents' | 'currency'> & { ref: string };
export type PurchaseItem = Pick<OrderItem, 'product_id' | 'public_id' | 'name' | 'price_cents' | 'quantity'>;

const toMajor = (cents: number): number => Number((cents / 100).toFixed(2));

/** JSON for an inline <script>: every "<" escaped so data can never close the script element. */
const safeJson = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');

/**
 * Inline JS that fires one purchase event per order (GA4 dataLayer, gtag, Meta Pixel),
 * guarded in localStorage so a reload does not count it twice.
 * Null when there is nothing to report (no items, or a zero total).
 */
export function purchaseEventScript(order: PurchaseOrder, items: PurchaseItem[]): string | null {
  if (items.length === 0 || order.amount_total_cents <= 0) return null;
  const transactionId = order.ref;
  const value = toMajor(order.amount_total_cents);
  const currency = order.currency.toUpperCase();
  // OrderItem carries no product public id, so the product id stands in.
  const lines = items.map((it) => ({
    item_id: it.product_id != null ? String(it.product_id) : (it.public_id ?? ''),
    item_name: it.name,
    price: toMajor(it.price_cents),
    quantity: it.quantity,
  }));
  const ecommerce = { transaction_id: transactionId, value, currency, items: lines };
  const pixel = {
    value,
    currency,
    content_type: 'product',
    content_ids: lines.map((l) => l.item_id),
    num_items: lines.reduce((n, l) => n + l.quantity, 0),
  };
  return [
    '(function () {',
    `  var key = ${safeJson(`sp_purchase_${transactionId}`)};`,
    '  try {',
    '    if (localStorage.getItem(key)) return;',
    "    localStorage.setItem(key, '1');",
    '  } catch (e) {}',
    `  var ecommerce = ${safeJson(ecommerce)};`,
    '  window.dataLayer = window.dataLayer || [];',
    "  window.dataLayer.push({ event: 'purchase', ecommerce: ecommerce });",
    "  if (typeof gtag === 'function') gtag('event', 'purchase', ecommerce);",
    `  if (typeof fbq === 'function') fbq('track', 'Purchase', ${safeJson(pixel)}, { eventID: ecommerce.transaction_id });`,
    '})();',
  ].join('\n');
}

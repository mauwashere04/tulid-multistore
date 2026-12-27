import type { Order, OrderItem, ShippingAddress } from './db';

/** What the customer's order confirmation shows besides the line items, all read from the stored order row. */
export interface ConfirmationSummary {
  itemCount: number;
  subtotalCents: number;
  /** null = no delivery on this order (digital-only or legacy), so no Shipping row. */
  shipping: { label: string; cents: number } | null;
  discountCents: number;
  taxCents: number;
  shippingMethod: string | null;
  addressLines: string[];
}

function readShipAddress(raw: string | null): ShippingAddress | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as ShippingAddress) : null;
  } catch {
    return null;
  }
}

export function confirmationSummary(
  order: Pick<
    Order,
    'shipping_cents' | 'shipping_label' | 'discount_cents' | 'tax_cents' | 'delivery_method' | 'ship_address'
  >,
  items: Pick<OrderItem, 'price_cents' | 'quantity'>[],
): ConfirmationSummary {
  const itemCount = items.reduce((sum, it) => sum + it.quantity, 0);
  const subtotalCents = items.reduce((sum, it) => sum + it.price_cents * it.quantity, 0);
  const pickup = order.delivery_method === 'pickup';
  const shippingLabel = order.shipping_label?.trim() || null;
  const shippingMethod = shippingLabel ?? (pickup ? 'Pickup' : null);
  const ship = pickup ? null : readShipAddress(order.ship_address);
  const hasDelivery =
    order.delivery_method != null || shippingLabel != null || order.shipping_cents > 0 || ship != null;
  const shipping = hasDelivery
    ? {
        label: pickup ? 'Pickup' : shippingLabel ? `Shipping (${shippingLabel})` : 'Shipping',
        cents: order.shipping_cents,
      }
    : null;
  const addressLines = ship
    ? [
        ship.name,
        ship.line1,
        ship.line2,
        [ship.city, ship.state, ship.postal].filter(Boolean).join(', '),
        ship.country,
      ].filter((line): line is string => typeof line === 'string' && line.trim() !== '')
    : [];
  return {
    itemCount,
    subtotalCents,
    shipping,
    discountCents: Math.max(0, order.discount_cents),
    taxCents: Math.max(0, order.tax_cents),
    shippingMethod,
    addressLines,
  };
}

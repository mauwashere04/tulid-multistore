import type { EproloNewOrder, EproloOrderItemInput } from './client';

/**
 * A paid StorePier order -> EPROLO's New Order body. Pure, so the mapping is unit-tested field by field.
 *
 * Only order lines linked to EPROLO are sent; anything else is fulfilled by the store itself. A line resolves to its
 * variant's link, else to the product-level link (variant_id 0). Lines with the same EPROLO variant are merged.
 */
export interface PayloadOrder {
  public_id: string | null;
  email: string | null;
  ship_address: string | null;
}

export interface PayloadItem {
  name: string;
  product_id: number | null;
  variant_id: number | null;
  quantity: number;
}

export interface PayloadLink {
  product_id: number;
  variant_id: number;
  external_product_id: string;
  external_variant_id: string | null;
}

export type BuildResult =
  | { kind: 'not_linked' }
  | { kind: 'error'; error: string }
  | { kind: 'ok'; payload: EproloNewOrder; unlinked: string[] };

interface Address {
  name?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal?: string | null;
  country?: string | null;
  phone?: string | null;
}

/** The link that fulfils one order line, or null. */
export function linkForItem(item: Pick<PayloadItem, 'product_id' | 'variant_id'>, links: PayloadLink[]): PayloadLink | null {
  if (item.product_id == null) return null;
  const own = links.filter((l) => l.product_id === item.product_id);
  return (
    (item.variant_id != null ? own.find((l) => l.variant_id === item.variant_id) : undefined) ??
    own.find((l) => l.variant_id === 0) ??
    null
  );
}

function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

const clean = (v: string | null | undefined): string => (v ?? '').trim();

export function buildEproloOrder(input: {
  order: PayloadOrder;
  orderNumber: string;
  items: PayloadItem[];
  links: PayloadLink[];
}): BuildResult {
  const { order, items, links } = input;
  const lines: EproloOrderItemInput[] = [];
  const unlinked: string[] = [];
  for (const item of items) {
    const link = linkForItem(item, links);
    if (!link) {
      unlinked.push(item.name);
      continue;
    }
    if (!link.external_variant_id) {
      return { kind: 'error', error: `"${item.name}" is linked to EPROLO product ${link.external_product_id} but has no EPROLO variant.` };
    }
    const existing = lines.find((l) => l.variantsid === link.external_variant_id);
    if (existing) existing.quantity += item.quantity;
    else lines.push({ variantsid: link.external_variant_id, quantity: item.quantity });
  }
  if (lines.length === 0) return { kind: 'not_linked' };

  if (!order.public_id) return { kind: 'error', error: 'The order has no public ID to send as the EPROLO order_id.' };

  let address: Address | null = null;
  try {
    address = order.ship_address ? (JSON.parse(order.ship_address) as Address) : null;
  } catch {
    address = null;
  }
  if (!address) return { kind: 'error', error: 'The order has no shipping address.' };
  const name = clean(address.name);
  const line1 = clean(address.line1);
  const city = clean(address.city);
  const country = clean(address.country).toUpperCase();
  const missing = [!name && 'name', !line1 && 'street address', !city && 'city', !/^[A-Z]{2}$/.test(country) && 'country']
    .filter(Boolean)
    .join(', ');
  if (missing) return { kind: 'error', error: `The shipping address is missing: ${missing}.` };
  const province = clean(address.state) || city;

  const payload: EproloNewOrder = {
    order_id: order.public_id,
    order_number: input.orderNumber,
    tax_cost: 0,
    shipping_name: name,
    shipping_country: countryName(country),
    shipping_country_code: country,
    shipping_province: province,
    shipping_province_code: province,
    shipping_city: city,
    shipping_address: line1,
    shipping_address2: clean(address.line2),
    shipping_post_code: clean(address.postal),
    shipping_phone: clean(address.phone),
    email: clean(order.email),
    orderItemlist: lines,
  };
  return { kind: 'ok', payload, unlinked };
}

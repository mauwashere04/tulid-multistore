import { formatPrice, getConfig } from '../../config';
import type { Order, OrderItemWithImage, ShippingAddress } from '../orders/db';
import { orderReference } from '../orders/number';
import {
  productEmailImageUrl,
  type ImageDelivery,
} from '../products/image';
import { carrierName, trackingUrl } from '../orders/tracking';
import type { EmailTheme } from './emailTheme';
import { DEFAULT_EMAIL_THEME } from './emailTheme';
import type { EmailMessage } from './provider';
import { customerNameOf, resolveWording, wordingHtml, type EmailWording } from './wording';
import {
  emailShell,
  emailButton,
  emailLabel,
  emailItemsTable,
  escapeHtml,
  type TotalRow,
} from './layout';

/** A 48px product thumbnail cell (absolute URL so email clients can fetch it).
 *  `new URL` resolves both an absolute image base (R2 domain) and the relative
 *  /images route against the site origin. */
const thumbCell = (
  imageKey: string | null,
  baseUrl: string,
  imageDelivery: ImageDelivery,
  theme?: EmailTheme,
): string => {
  const tone = theme ?? DEFAULT_EMAIL_THEME;
  const src = productEmailImageUrl(
    imageKey,
    baseUrl,
    getConfig().images.baseUrl,
    imageDelivery,
  );
  return `<td style="width:60px;padding:10px 0;border-bottom:1px solid ${tone.line};"><img src="${escapeHtml(src)}" width="48" height="48" alt="" style="display:block;border-radius:4px;object-fit:cover;background:${tone.paper};" /></td>`;
};

/** Shipping / discount / tax / total, in the order they appear on a receipt. */
function totalRows(order: Order, money: (cents: number) => string): TotalRow[] {
  return [
    ...(order.shipping_cents > 0 ? [{ label: 'Shipping', amount: money(order.shipping_cents) }] : []),
    ...(order.discount_cents > 0
      ? [{ label: 'Discount', amount: `&minus;${money(order.discount_cents)}` }]
      : []),
    ...(order.tax_cents > 0 ? [{ label: 'Tax', amount: money(order.tax_cents) }] : []),
    { label: 'Total', amount: money(order.amount_total_cents), strong: true },
  ];
}

/** One-line-per-field shipping address, blank lines dropped. */
function formatShipAddress(order: Order): string {
  if (!order.ship_address) return '-';
  const a = JSON.parse(order.ship_address) as ShippingAddress;
  return [
    a.name,
    a.line1,
    a.line2,
    [a.city, a.state, a.postal].filter(Boolean).join(', '),
    a.country,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Build the order-confirmation email for a paid order. `order.email` must be set.
 * `baseUrl` is the site origin (e.g. https://shop.example.com) for the order link.
 */
export function orderConfirmationEmail(
  order: Order,
  items: OrderItemWithImage[],
  baseUrl: string,
  storeName: string,
  imageDelivery: ImageDelivery = 'original',
  /** Tokenized guest link (allowlisted email position); null = omit the link. */
  guestOrderUrl?: string | null,
  /** The store's own wording (Admin → Emails). Absent or empty parts use the built-in text below. */
  wording?: EmailWording | null,
  theme?: EmailTheme,
): EmailMessage {
  const cfg = getConfig();
  const num = orderReference(order.public_id, order.id, cfg.orderNumber);
  const money = (cents: number) => formatPrice(cents, order.currency);
  const orderUrl = guestOrderUrl ?? null;
  const hasDigital = items.some((item) => Boolean(item.file_key));
  const w = resolveWording(wording, 'order_confirmation', {
    store_name: storeName,
    order_number: num,
    customer_name: customerNameOf(order),
    customer_email: order.email ?? '',
    order_total: money(order.amount_total_cents),
  });

  const rows = items.map(
    (it) => `${it.name} × ${it.quantity}: ${money(it.price_cents * it.quantity)}`,
  );

  const text = [
    w.heading ?? `Thanks for your order!`,
    ...(w.intro ? [``, w.intro] : []),
    ``,
    `Order #${num}, ${storeName}`,
    ``,
    ...rows,
    ...(order.shipping_cents > 0 ? [`Shipping: ${money(order.shipping_cents)}`] : []),
    ...(order.discount_cents > 0 ? [`Discount: -${money(order.discount_cents)}`] : []),
    ...(order.tax_cents > 0 ? [`Tax: ${money(order.tax_cents)}`] : []),
    `Total: ${money(order.amount_total_cents)}`,
    ...(hasDigital && orderUrl ? [``, `Your download is ready.`] : []),
    ...(orderUrl ? [``, `${w.buttonLabel ?? 'View your order'}: ${orderUrl}`] : []),
    ...(w.footerNote ? [``, w.footerNote] : []),
  ].join('\n');

  const html = emailShell({
    storeName,
    heading: w.heading ?? 'Thanks for your order',
    subheading:
      w.intro !== undefined ? wordingHtml(w.intro) : `Order #${num} is confirmed. We'll email you again when it ships.`,
    body:
      emailItemsTable(
        items.map((it) => ({
          thumb: thumbCell(it.image_key, baseUrl, imageDelivery, theme),
          name: it.name,
          quantity: it.quantity,
          amount: money(it.price_cents * it.quantity),
        })),
        totalRows(order, money),
        theme,
      ) +
      (hasDigital && orderUrl
        ? `<p style="margin:20px 0 0;font-size:14px;">Your download is ready.</p>`
        : '') +
      (orderUrl ? emailButton(orderUrl, w.buttonLabel ?? 'View your order', theme) : ''),
    footer: w.footerNote !== undefined ? wordingHtml(w.footerNote) : `Questions about this order? Just reply to this email.`,
  }, theme);

  return {
    to: order.email!,
    subject: w.subject ?? `Your ${storeName} order #${num}`,
    html,
    text,
  };
}

/**
 * Build the store-owner "new order" notification. `to` is the owner address;
 * `baseUrl` is the store's base URL (for image thumbnails) and `adminOrderLink` the absolute admin link to this
 * order, built with adminUrl() so a path-mode store is named in it (/app is shared by every store).
 */
export function orderNotificationEmail(
  order: Order,
  items: OrderItemWithImage[],
  to: string,
  baseUrl: string,
  storeName: string,
  adminOrderLink: string,
  imageDelivery: ImageDelivery = 'original',
  theme?: EmailTheme,
): EmailMessage {
  const publicId = order.public_id ?? '—';
  // ASCII hyphen on purpose: a non-ASCII char anywhere in a header forces RFC
  // 2047 encoded-words, which read as "=?utf-8?b?...?=" in raw logs. The em
  // dashes in the BODY are fine — bodies declare their charset.
  const subjectPublicId = order.public_id ? ` - ${order.public_id}` : '';
  const money = (cents: number) => formatPrice(cents, order.currency);
  const shipText = formatShipAddress(order);
  const adminUrl = adminOrderLink;

  const rows = items.map(
    (it) => `${it.name} × ${it.quantity}: ${money(it.price_cents * it.quantity)}`,
  );

  const text = [
    `New order #${order.id}`,
    `Public ID: ${publicId}`,
    ``,
    `Customer: ${order.email ?? '-'}`,
    ``,
    `Ship to:`,
    shipText,
    ``,
    ...rows,
    ...(order.shipping_cents > 0 ? [`Shipping: ${money(order.shipping_cents)}`] : []),
    ...(order.discount_cents > 0 ? [`Discount: -${money(order.discount_cents)}`] : []),
    ...(order.tax_cents > 0 ? [`Tax: ${money(order.tax_cents)}`] : []),
    `Total: ${money(order.amount_total_cents)}`,
    ``,
    `View in admin: ${adminUrl}`,
  ].join('\n');

  const html = emailShell({
    storeName,
    heading: `New order #${order.id}`,
    subheading: `${money(order.amount_total_cents)} from ${escapeHtml(order.email ?? 'an unknown address')}`,
    body:
      emailLabel('Order identifiers', theme) +
      `<p style="margin:0;font-size:14px;line-height:1.6;">Order #${order.id}<br><span style="font-family:monospace;">${escapeHtml(publicId)}</span></p>` +
      emailLabel('Ship to', theme) +
      `<p style="margin:0;font-size:14px;line-height:1.6;">${escapeHtml(shipText).replace(/\n/g, '<br>')}</p>` +
      emailItemsTable(
        items.map((it) => ({
          thumb: thumbCell(it.image_key, baseUrl, imageDelivery, theme),
          name: it.name,
          quantity: it.quantity,
          amount: money(it.price_cents * it.quantity),
        })),
        totalRows(order, money),
        theme,
      ) +
      emailButton(adminUrl, 'View in admin', theme),
  }, theme);

  return {
    to,
    subject: `New ${storeName} order #${order.id}${subjectPublicId}`,
    html,
    text,
  };
}

/** Build the "your order has shipped" email. `order.email` must be set. */
export function orderShippedEmail(
  order: Order,
  storeName: string,
  /** Tokenized guest link (allowlisted email position); null = omit the link. */
  guestOrderUrl?: string | null,
  /** The store's own wording (Admin → Emails). Absent or empty parts use the built-in text below. */
  wording?: EmailWording | null,
  theme?: EmailTheme,
): EmailMessage {
  const tone = theme ?? DEFAULT_EMAIL_THEME;
  const cfg = getConfig();
  const num = orderReference(order.public_id, order.id, cfg.orderNumber);
  const url = trackingUrl(order.tracking_carrier, order.tracking_number);
  const orderUrl = guestOrderUrl ?? null;
  const w = resolveWording(wording, 'order_shipped', {
    store_name: storeName,
    order_number: num,
    customer_name: customerNameOf(order),
    customer_email: order.email ?? '',
    carrier: order.tracking_number ? carrierName(order.tracking_carrier) : '',
    tracking_number: order.tracking_number ?? '',
  });

  const text = [
    w.heading ?? `Your order #${num} has shipped!`,
    ...(w.intro ? [``, w.intro] : []),
    ...(order.tracking_number
      ? [
          ``,
          `Carrier: ${carrierName(order.tracking_carrier)}`,
          `Tracking: ${order.tracking_number}`,
          ...(url ? [`${w.buttonLabel ?? 'Track it'}: ${url}`] : []),
        ]
      : []),
    ...(orderUrl ? [``, `${w.buttonLabel ?? 'View your order'}: ${orderUrl}`] : []),
    ...(w.footerNote ? [``, w.footerNote] : []),
  ].join('\n');

  const trackingHtml = order.tracking_number
    ? emailLabel('Tracking', theme) +
      `<p style="margin:0;font-size:14px;line-height:1.6;">
        ${escapeHtml(carrierName(order.tracking_carrier))}<br>
        ${
          url
            ? `<a href="${url}" style="color:${tone.brand};font-weight:600;">${escapeHtml(order.tracking_number)}</a>`
            : escapeHtml(order.tracking_number)
        }
      </p>`
    : '';

  const html = emailShell({
    storeName,
    heading: w.heading ?? 'Your order is on its way',
    subheading: w.intro !== undefined ? wordingHtml(w.intro) : `Order #${num} shipped.`,
    body:
      trackingHtml +
      (url
        ? emailButton(url, w.buttonLabel ?? 'Track your package', theme)
        : orderUrl
          ? emailButton(orderUrl, w.buttonLabel ?? 'View your order', theme)
          : ''),
    footer:
      w.footerNote !== undefined
        ? wordingHtml(w.footerNote)
        : orderUrl && url
          ? `Order details: <a href="${orderUrl}" style="color:${tone.muted};">${orderUrl}</a>`
          : undefined,
  }, theme);

  return {
    to: order.email!,
    subject: w.subject ?? `Your ${storeName} order #${num} has shipped`,
    html,
    text,
  };
}

/**
 * Refund notice. Sent once per newly recognised refund — the amount the total
 * just advanced by, not the cumulative total — so a partial refund followed by
 * another reads as two distinct amounts rather than one growing number.
 *
 * `refundedCents` is the running total, shown only when it differs from this
 * refund, i.e. when there was an earlier one.
 */
export function orderRefundedEmail(
  order: Order,
  refundCents: number,
  refundedCents: number,
  storeName: string,
  /** Tokenized guest link (allowlisted email position); null = omit the link. */
  guestOrderUrl?: string | null,
  /** The store's own wording (Admin → Emails). Absent or empty parts use the built-in text below. */
  wording?: EmailWording | null,
  theme?: EmailTheme,
): EmailMessage {
  const tone = theme ?? DEFAULT_EMAIL_THEME;
  const cfg = getConfig();
  const num = orderReference(order.public_id, order.id, cfg.orderNumber);
  const orderUrl = guestOrderUrl ?? null;
  const full = refundedCents >= order.amount_total_cents;
  const remaining = Math.max(0, order.amount_total_cents - refundedCents);
  const method = order.payment_method;

  // How the money actually gets back differs per rail, and the honest answer is
  // "it depends on your bank" for cards. Saying nothing invites a support email.
  const timing =
    method === 'stripe' || method === null
      ? 'Card refunds usually appear within 5-10 business days, depending on your bank.'
      : 'The refund was sent back over the same payment method you used.';

  // Prices in the ORDER's currency, not the store's current one — an order
  // placed before a currency change must still read back in what was charged.
  const money = (cents: number) => formatPrice(cents, order.currency);

  const priorLine =
    refundedCents > refundCents ? `Total refunded so far: ${money(refundedCents)}` : null;

  // A whole-order refund and a partial one are two emails with their own wording.
  const w = resolveWording(wording, full ? 'refund_full' : 'refund_partial', {
    store_name: storeName,
    order_number: num,
    customer_name: customerNameOf(order),
    customer_email: order.email ?? '',
    refund_amount: money(refundCents),
    total_refunded: money(refundedCents),
  });

  const text = [
    w.heading ?? (full ? `Your order #${num} has been refunded.` : `A refund was issued for order #${num}.`),
    ...(w.intro ? [``, w.intro] : []),
    ``,
    `Refunded: ${money(refundCents)}`,
    ...(priorLine ? [priorLine] : []),
    ...(full ? [] : [`Still paid: ${money(remaining)}`]),
    ``,
    timing,
    ...(orderUrl ? [``, `${w.buttonLabel ?? 'View your order'}: ${orderUrl}`] : []),
    ...(w.footerNote ? [``, w.footerNote] : []),
  ].join('\n');

  const rows: TotalRow[] = [
    { label: 'Refunded', amount: money(refundCents), strong: true },
    ...(priorLine ? [{ label: 'Total refunded', amount: money(refundedCents) }] : []),
    ...(full ? [] : [{ label: 'Still paid', amount: money(remaining) }]),
  ];

  const html = emailShell({
    storeName,
    heading: w.heading ?? (full ? 'Your order has been refunded' : 'A refund is on its way'),
    subheading: w.intro !== undefined ? wordingHtml(w.intro) : `Order #${num}`,
    body:
      emailLabel('Refund', theme) +
      `<table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;">${rows
        .map(
          (r) =>
            `<tr><td style="padding:4px 0;font-size:14px;color:${tone.muted};">${escapeHtml(r.label)}</td>` +
            `<td align="right" style="padding:4px 0;font-size:14px;${r.strong ? 'font-weight:600;' : ''}">${escapeHtml(r.amount)}</td></tr>`,
        )
        .join('')}</table>` +
      `<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:${tone.muted};">${escapeHtml(timing)}</p>` +
      (orderUrl ? emailButton(orderUrl, w.buttonLabel ?? 'View your order', theme) : ''),
    footer: w.footerNote !== undefined ? wordingHtml(w.footerNote) : undefined,
  }, theme);

  return {
    to: order.email!,
    subject:
      w.subject ??
      (full
        ? `Your ${storeName} order #${num} has been refunded`
        : `A refund for your ${storeName} order #${num}`),
    html,
    text,
  };
}

import { getConfig } from '../../config';
import type { Order } from '../orders/db';
import { orderReference } from '../orders/number';
import type { EmailTheme } from './emailTheme';
import { DEFAULT_EMAIL_THEME } from './emailTheme';
import type { EmailMessage } from './provider';
import { emailShell, emailButton, escapeHtml } from './layout';
import { customerNameOf, resolveWording, wordingHtml, type EmailWording } from './wording';

/**
 * Build the guest-link reissue email. Sent when support rotates an order's
 * access token (a reported forwarded/leaked link): the previous links stop
 * working the moment the rotation lands, so this message is the only path the
 * replacement credential is allowed to travel — admin output never shows it.
 * `guestOrderUrl` is the tokenized /order/<token> link, an allowlisted
 * customer-email token position. `order.email` must be set.
 */
export function guestLinkReissueEmail(
  order: Order,
  storeName: string,
  guestOrderUrl: string,
  /** The store's own wording (Admin → Emails). Absent or empty parts use the built-in text below. */
  wording?: EmailWording | null,
  theme?: EmailTheme,
): EmailMessage {
  const tone = theme ?? DEFAULT_EMAIL_THEME;
  const num = orderReference(order.public_id, order.id, getConfig().orderNumber);
  const w = resolveWording(wording, 'order_link_reissued', {
    store_name: storeName,
    order_number: num,
    customer_name: customerNameOf(order),
    customer_email: order.email ?? '',
  });

  const text = [
    w.heading ?? `Here is a fresh link to your ${storeName} order #${num}.`,
    ...(w.intro ? [``, w.intro] : []),
    ``,
    `Any links from earlier emails no longer work — use this one from now on:`,
    guestOrderUrl,
    ``,
    ...(w.footerNote
      ? [w.footerNote]
      : [`If you didn't ask for a new link, you can ignore this email; the new link`, `still shows your order as usual.`]),
  ].join('\n');

  const html = emailShell({
    storeName,
    heading: w.heading ?? 'Your new order link',
    subheading: w.intro !== undefined ? wordingHtml(w.intro) : `A fresh link for order #${escapeHtml(num)}.`,
    body:
      `<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:${tone.muted};">` +
      `Any links from earlier emails no longer work — use this one from now on.</p>` +
      emailButton(guestOrderUrl, w.buttonLabel ?? 'View your order', theme),
    footer: w.footerNote !== undefined ? wordingHtml(w.footerNote) : `If you didn't ask for a new link, you can ignore this email.`,
  }, theme);

  return {
    to: order.email!,
    subject: w.subject ?? `Your new ${storeName} order link (#${num})`,
    html,
    text,
  };
}

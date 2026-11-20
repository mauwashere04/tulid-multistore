import { describe, expect, it } from 'vitest';
import { formatPrice, getConfig } from '../../config';
import type { Order, OrderItemWithImage } from '../orders/db';
import { orderReference } from '../orders/number';
import type { EmailMessage } from './provider';
import { orderConfirmationEmail, orderRefundedEmail, orderShippedEmail } from './orderConfirmation';
import { guestLinkReissueEmail } from './guestLinkReissue';
import { loginLinkEmail } from './loginLink';
import { escapeHtml } from './layout';
import {
  EMAIL_SPECS,
  WORDING_FIELDS,
  renderTemplate,
  wordingHtml,
  type EmailKind,
  type EmailWording,
  type WordingField,
  type WordingValues,
} from './wording';

/**
 * Every customer email reads the store's own wording first and falls back to its built-in text, part by part. The built-in
 * text is exactly what these emails said before the wording could be edited.
 */

const LINK = 'https://shop.example/order/otk_abc';
const SIGN_IN_LINK = 'https://shop.example/account/verify?token=t';

const order = (over: Partial<Order> = {}): Order =>
  ({
    id: 42,
    public_id: 'ord_k7m2qx8vn6',
    provider_session_id: 'cs_1',
    email: 'buyer@example.com',
    amount_total_cents: 4800,
    shipping_cents: 0,
    discount_cents: 0,
    tax_cents: 0,
    currency: 'usd',
    status: 'paid',
    payment_method: 'stripe',
    provider_payment_id: 'pi_1',
    provider_refunded_cents: 0,
    external_refunded_cents: 0,
    refunded_cents: 0,
    fulfillment_status: 'fulfilled',
    tracking_carrier: null,
    tracking_number: null,
    ship_address: JSON.stringify({ name: 'Alex Rivera', line1: '1 Main St' }),
    created_at: '2026-01-01',
    ...over,
  }) as unknown as Order;

const ITEM = {
  id: 1,
  order_id: 42,
  product_id: 1,
  variant_id: null,
  name: 'Mug',
  price_cents: 2400,
  quantity: 2,
  public_id: null,
  file_key: null,
  file_name: null,
  file_mime: null,
  file_size_bytes: null,
  downloads: 0,
  image_key: null,
  product_public_id: null,
} as unknown as OrderItemWithImage;

const NUM = orderReference('ord_k7m2qx8vn6', 42, getConfig().orderNumber);
const money = (cents: number) => formatPrice(cents, 'usd');
const SHIP_URL = 'https://www.ups.com/track?tracknum=1Z999';
const base = { store_name: 'Acme', order_number: NUM, customer_name: 'Alex Rivera', customer_email: 'buyer@example.com' };

interface Case {
  kind: EmailKind;
  /** The email, built the way its sender builds it, with this store's wording (or none). */
  build: (wording?: EmailWording | null, orderOver?: Partial<Order>) => EmailMessage;
  /** The tags the builder offers, with the values this fixture gives them. */
  tags: Record<string, string>;
}

const CASES: Case[] = [
  {
    kind: 'order_confirmation',
    build: (w, o) => orderConfirmationEmail(order(o), [ITEM], 'https://shop.example', 'Acme', 'original', LINK, w),
    tags: { ...base, order_total: money(4800) },
  },
  {
    kind: 'order_shipped',
    build: (w, o) => orderShippedEmail(order({ tracking_carrier: 'ups', tracking_number: '1Z999', ...o }), 'Acme', LINK, w),
    tags: { ...base, carrier: 'UPS', tracking_number: '1Z999' },
  },
  {
    kind: 'refund_full',
    build: (w, o) => orderRefundedEmail(order({ refunded_cents: 4800, ...o }), 4800, 4800, 'Acme', LINK, w),
    tags: { ...base, refund_amount: money(4800), total_refunded: money(4800) },
  },
  {
    kind: 'refund_partial',
    build: (w, o) => orderRefundedEmail(order({ refunded_cents: 1200, ...o }), 1200, 1200, 'Acme', LINK, w),
    tags: { ...base, refund_amount: money(1200), total_refunded: money(1200) },
  },
  {
    kind: 'order_link_reissued',
    build: (w, o) => guestLinkReissueEmail(order(o), 'Acme', LINK, w),
    tags: base,
  },
  {
    kind: 'customer_sign_in',
    build: (w) => loginLinkEmail('buyer@example.com', SIGN_IN_LINK, 'Acme', w),
    tags: { store_name: 'Acme', customer_email: 'buyer@example.com', expires_in: '15 minutes' },
  },
];

const wordingOf = (kind: EmailKind, parts: Partial<WordingValues>): EmailWording => {
  const wording: EmailWording = {};
  wording[kind] = parts;
  return wording;
};

const only = (field: WordingField, text: string): Partial<WordingValues> => {
  const parts: Partial<WordingValues> = {};
  parts[field] = text;
  return parts;
};

const FULL: WordingValues = {
  subject: 'Re: {{order_number}} at {{store_name}}',
  heading: 'Hello {{customer_name}}',
  intro: 'First line for {{order_number}}\nSecond line from {{store_name}}',
  buttonLabel: 'Open {{store_name}}',
  footerNote: 'Footer one\nFooter two {{store_name}}',
};

describe('the built-in text is what these emails always said', () => {
  it('order confirmation', () => {
    const msg = CASES[0].build();
    expect(msg.subject).toBe(`Your Acme order #${NUM}`);
    expect(msg.text).toBe(
      ['Thanks for your order!', '', `Order #${NUM}, Acme`, '', `Mug × 2: ${money(4800)}`, `Total: ${money(4800)}`, '', `View your order: ${LINK}`].join('\n'),
    );
    expect(msg.html).toContain('Thanks for your order');
    expect(msg.html).toContain(`Order #${NUM} is confirmed. We'll email you again when it ships.`);
    expect(msg.html).toContain('Questions about this order? Just reply to this email.');
  });

  it('order shipped', () => {
    const msg = CASES[1].build();
    expect(msg.subject).toBe(`Your Acme order #${NUM} has shipped`);
    expect(msg.text).toBe(
      [`Your order #${NUM} has shipped!`, '', 'Carrier: UPS', 'Tracking: 1Z999', `Track it: ${SHIP_URL}`, '', `View your order: ${LINK}`].join('\n'),
    );
    expect(msg.html).toContain('Your order is on its way');
    expect(msg.html).toContain('>Track your package</a>');
    expect(msg.html).toContain('Order details:');
  });

  it('refunds, whole and partial', () => {
    const timing = 'Card refunds usually appear within 5-10 business days, depending on your bank.';
    expect(CASES[2].build().subject).toBe(`Your Acme order #${NUM} has been refunded`);
    expect(CASES[2].build().html).toContain('Your order has been refunded');
    const partial = CASES[3].build();
    expect(partial.subject).toBe(`A refund for your Acme order #${NUM}`);
    expect(partial.text).toBe(
      [`A refund was issued for order #${NUM}.`, '', `Refunded: ${money(1200)}`, `Still paid: ${money(3600)}`, '', timing, '', `View your order: ${LINK}`].join('\n'),
    );
    expect(partial.html).toContain('A refund is on its way');
  });

  it('new order link', () => {
    const msg = CASES[4].build();
    expect(msg.subject).toBe(`Your new Acme order link (#${NUM})`);
    expect(msg.text).toBe(
      [
        `Here is a fresh link to your Acme order #${NUM}.`,
        '',
        'Any links from earlier emails no longer work — use this one from now on:',
        LINK,
        '',
        "If you didn't ask for a new link, you can ignore this email; the new link",
        'still shows your order as usual.',
      ].join('\n'),
    );
    expect(msg.html).toContain("If you didn't ask for a new link, you can ignore this email.");
  });

  it('customer sign-in link', () => {
    const msg = CASES[5].build();
    expect(msg.subject).toBe('Sign in to Acme');
    expect(msg.text).toBe(
      `Click to sign in to Acme:\n\n${SIGN_IN_LINK}\n\nThis link expires in 15 minutes. If you didn't request it, ignore this email.`,
    );
    expect(msg.html).toContain('This link expires in 15 minutes and can only be used once.');
    expect(msg.html).toContain("If you didn't request this, you can safely ignore this email.");
  });

  it.each(CASES)('$kind: the catalog templates are the built-in text, so the admin page shows the truth', ({ kind, build, tags }) => {
    const spec = EMAIL_SPECS[kind];
    const msg = build();
    expect(msg.subject).toBe(renderTemplate(spec.defaults.subject, tags));
    expect(msg.html).toContain(escapeHtml(renderTemplate(spec.defaults.heading, tags)));
    expect(msg.html).toContain(renderTemplate(spec.defaults.intro, tags));
    expect(msg.html).toContain(`>${escapeHtml(renderTemplate(spec.defaults.buttonLabel, tags))}</a>`);
    if (spec.defaults.footerNote !== '') expect(msg.html).toContain(renderTemplate(spec.defaults.footerNote, tags));
  });
});

describe.each(CASES)('$kind: the store wording', ({ kind, build, tags }) => {
  const spec = EMAIL_SPECS[kind];
  const baseline = build();

  it('changes nothing when there is none, or it is empty, or it is for another email', () => {
    const emptyParts: WordingValues = { subject: '', heading: '', intro: '', buttonLabel: '', footerNote: '' };
    const other: EmailKind = kind === 'order_shipped' ? 'order_confirmation' : 'order_shipped';
    for (const wording of [undefined, null, {}, wordingOf(kind, emptyParts), wordingOf(kind, { subject: '  ', intro: '\n' }), wordingOf(other, FULL)]) {
      expect(build(wording)).toEqual(baseline);
    }
  });

  it('replaces every part, with the tags filled in', () => {
    const msg = build(wordingOf(kind, FULL));
    const subject = renderTemplate(FULL.subject, tags);
    const heading = renderTemplate(FULL.heading, tags);
    const intro = renderTemplate(FULL.intro, tags);
    const button = renderTemplate(FULL.buttonLabel, tags);
    const footer = renderTemplate(FULL.footerNote, tags);

    expect(msg.subject).toBe(subject);
    expect(msg.html).toContain(escapeHtml(heading));
    expect(msg.html).toContain(wordingHtml(intro));
    expect(msg.html).toContain(`>${escapeHtml(button)}</a>`);
    expect(msg.html).toContain(wordingHtml(footer));
    expect(msg.text).toContain(heading);
    expect(msg.text).toContain(intro);
    expect(msg.text).toContain(footer);

    // None of the built-in text is left where the store wrote its own.
    expect(msg.subject).not.toBe(baseline.subject);
    expect(msg.html).not.toContain(renderTemplate(spec.defaults.intro, tags));
    if (spec.defaults.heading.length > 8) expect(msg.html).not.toContain(escapeHtml(renderTemplate(spec.defaults.heading, tags)));
    if (spec.defaults.footerNote !== '') expect(msg.html).not.toContain(renderTemplate(spec.defaults.footerNote, tags));
    // The To address and the plain-text and HTML parts still exist: only the wording moved.
    expect(msg.to).toBe(baseline.to);
    expect(msg.html.length).toBeGreaterThan(0);
  });

  it.each(WORDING_FIELDS)('replaces only the %s when only that is written', (field) => {
    const typed = 'Custom {{store_name}}';
    const msg = build(wordingOf(kind, only(field, typed)));
    const written = renderTemplate(typed, tags);
    if (field === 'subject') {
      expect(msg.subject).toBe(written);
      // The subject is a header: the body is exactly what it was.
      expect(msg.html).toBe(baseline.html);
      expect(msg.text).toBe(baseline.text);
    } else {
      expect(msg.subject).toBe(baseline.subject);
      expect(msg.html).toContain(escapeHtml(written));
      expect(msg.html).not.toBe(baseline.html);
    }
  });

  it('shows a tag the email does not have as typed, and fills in the ones it does', () => {
    const msg = build(wordingOf(kind, { intro: 'Hi {{first_name}}, store {{store_name}}, {{ nope }}' }));
    expect(msg.html).toContain('Hi {{first_name}}, store Acme, {{ nope }}');
    expect(msg.text).toContain('Hi {{first_name}}, store Acme, {{ nope }}');
  });

  it('escapes the text wherever it goes into HTML, and keeps line breaks', () => {
    const msg = build(
      wordingOf(kind, {
        heading: 'Fish & chips <3 "quoted"',
        intro: 'Line 1\nLine 2 <img src=x onerror=alert(1)> <script>alert(2)</script>',
        footerNote: 'a < b & c\nsecond',
      }),
    );
    expect(msg.html).toContain('Fish &amp; chips &lt;3 &quot;quoted&quot;');
    expect(msg.html).toContain('Line 1<br>Line 2');
    expect(msg.html).toContain('a &lt; b &amp; c<br>second');
    // The order email legitimately has product thumbnails, so check the injected tag, not any <img.
    expect(msg.html).not.toContain('<img src=x');
    expect(msg.html).not.toContain('onerror=');
    expect(msg.html).not.toContain('<script');
    expect(msg.html).not.toContain('alert');
    expect(msg.text).toContain('Line 1\nLine 2');
  });
});

describe('what a customer controls cannot change the email', () => {
  it('a name that looks like markup or a tag is shown as text, in the body and the subject', () => {
    const wording = wordingOf('order_confirmation', { subject: 'For {{customer_name}}', heading: 'Hi {{customer_name}}' });
    const msg = CASES[0].build(wording, { ship_address: JSON.stringify({ name: '<b>Mallory</b> {{store_name}}' }) });
    expect(msg.html).toContain('Hi &lt;b&gt;Mallory&lt;/b&gt; {{store_name}}');
    expect(msg.html).not.toContain('<b>Mallory');
    // One pass: the {{store_name}} inside the name is not expanded.
    expect(msg.subject).toBe('For <b>Mallory</b> {{store_name}}');
  });

  it('a name with a line break cannot add a header line to the subject', () => {
    const wording = wordingOf('order_confirmation', { subject: 'Hi {{customer_name}}' });
    const msg = CASES[0].build(wording, { ship_address: JSON.stringify({ name: 'Alex\r\nBcc: attacker@example.com' }) });
    expect(msg.subject).toBe('Hi Alex Bcc: attacker@example.com');
    expect(msg.subject).not.toMatch(/[\r\n]/);
  });

  it('the customer name is "there" when the order has none', () => {
    const wording = wordingOf('order_confirmation', { heading: 'Hi {{customer_name}}' });
    expect(CASES[0].build(wording, { ship_address: null }).html).toContain('Hi there');
  });
});

describe('emails with more than one built-in form', () => {
  it('a whole-order refund and a partial refund have their own wording', () => {
    const wording = wordingOf('refund_partial', { heading: 'Part of your money is coming back', subject: 'Partial refund' });
    expect(CASES[2].build(wording)).toEqual(CASES[2].build());
    const partial = CASES[3].build(wording);
    expect(partial.subject).toBe('Partial refund');
    expect(partial.html).toContain('Part of your money is coming back');
  });

  it('the refund amount tags use the order currency', () => {
    const wording = wordingOf('refund_partial', { intro: 'We sent back {{refund_amount}} of {{total_refunded}}' });
    const msg = CASES[3].build(wording, { currency: 'eur' });
    const euros = formatPrice(1200, 'eur');
    expect(euros).toContain('€');
    expect(msg.html).toContain(`We sent back ${euros} of ${euros}`);
  });

  it('the shipped button label applies to the tracking link and to the order link alike', () => {
    const wording = wordingOf('order_shipped', { buttonLabel: 'Follow it' });
    expect(CASES[1].build(wording).html).toContain('>Follow it</a>');
    // A carrier with no tracking page: the button is the order link, whose built-in label differs.
    const noLink = { tracking_carrier: 'other', tracking_number: '123' };
    expect(CASES[1].build(undefined, noLink).html).toContain('>View your order</a>');
    expect(CASES[1].build(wording, noLink).html).toContain('>Follow it</a>');
  });

  it('the shipped footer note replaces the order-details link', () => {
    const wording = wordingOf('order_shipped', { footerNote: 'Thanks for waiting!' });
    const msg = CASES[1].build(wording);
    expect(msg.html).toContain('Thanks for waiting!');
    expect(msg.html).not.toContain('Order details:');
  });

  it('a button label is not invented where the email has no link to put in it', () => {
    const msg = orderConfirmationEmail(order(), [ITEM], 'https://shop.example', 'Acme', 'original', null, wordingOf('order_confirmation', { buttonLabel: 'Open it' }));
    expect(msg.html).not.toContain('Open it');
    expect(msg.text).not.toContain('Open it');
  });

  it('the sign-in expiry tag says how long the link works', () => {
    const msg = CASES[5].build(wordingOf('customer_sign_in', { intro: 'Quick: it works for {{expires_in}}.' }));
    expect(msg.html).toContain('Quick: it works for 15 minutes.');
  });
});

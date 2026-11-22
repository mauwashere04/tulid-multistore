import { escapeHtml } from './layout';

/**
 * Editable wording for the emails a store sends its customers (Admin → Emails; migration 0008). Pure: no database, no
 * runtime bindings (AGENTS invariant 8), no DOM, so one set of rules serves the admin page, its live preview, the message
 * builders and the tests.
 *
 * Five parts of each email can be replaced: the subject, the heading, the intro line under the heading, the button's
 * label and the small note under the card. Empty means "use the built-in text", and the built-in text is not touched:
 * the message builders only take a different path for a part that has a non-empty replacement, so a store that never
 * edits anything sends exactly what it always did. The built-in texts are also written down here (EMAIL_SPECS defaults),
 * as the templates the admin page shows and previews, and a test keeps them equal to what the builders really send.
 *
 * Replacements are PLAIN TEXT with line breaks, never HTML. They may hold {{merge_tags}}, and only the tags the email
 * already has. A tag that is not one of them is left as typed: it is text, not an error.
 */

export const WORDING_FIELDS = ['subject', 'heading', 'intro', 'buttonLabel', 'footerNote'] as const;
export type WordingField = (typeof WORDING_FIELDS)[number];

export interface FieldRule {
  label: string;
  /** Characters, after cleaning. */
  max: number;
  /** Line breaks are kept (intro and note). A subject, heading or button is one line. */
  multiline: boolean;
}

export const FIELD_RULES: Record<WordingField, FieldRule> = {
  subject: { label: 'Subject', max: 150, multiline: false },
  heading: { label: 'Heading', max: 100, multiline: false },
  intro: { label: 'Intro text', max: 600, multiline: true },
  buttonLabel: { label: 'Button label', max: 40, multiline: false },
  footerNote: { label: 'Footer note', max: 400, multiline: true },
};

/** The names the form posts, and the columns they are stored in. */
export const FORM_FIELDS: Record<WordingField, string> = {
  subject: 'subject',
  heading: 'heading',
  intro: 'intro',
  buttonLabel: 'button_label',
  footerNote: 'footer_note',
};

export const EMAIL_KINDS = [
  'order_confirmation',
  'order_shipped',
  'refund_full',
  'refund_partial',
  'order_link_reissued',
  'customer_sign_in',
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

export const isEmailKind = (value: unknown): value is EmailKind =>
  typeof value === 'string' && (EMAIL_KINDS as readonly string[]).includes(value);

export const isWordingField = (value: unknown): value is WordingField =>
  typeof value === 'string' && (WORDING_FIELDS as readonly string[]).includes(value);

export interface TagSpec {
  /** Written {{name}}. */
  name: string;
  description: string;
  /** What the preview shows for it. */
  sample: string;
}

export interface EmailSpec {
  kind: EmailKind;
  label: string;
  /** One sentence: when a customer gets it. */
  when: string;
  tags: TagSpec[];
  /** The built-in text of each part, as a template. '' = the email has none of its own for that part. */
  defaults: Record<WordingField, string>;
  /** Said under a field whose built-in text is not a fixed sentence, or that only appears sometimes. */
  notes: Partial<Record<WordingField, string>>;
}

const STORE_NAME: TagSpec = { name: 'store_name', description: 'Your store name', sample: 'Your Store' };
const ORDER_NUMBER: TagSpec = { name: 'order_number', description: "The order number, as the customer sees it (without the #)", sample: '1042' };
const CUSTOMER_NAME: TagSpec = {
  name: 'customer_name',
  description: 'The name on the order, or "there" when the order has none',
  sample: 'Alex Rivera',
};
const CUSTOMER_EMAIL: TagSpec = { name: 'customer_email', description: "The customer's email address", sample: 'alex@example.com' };

const BUTTON_WHEN_LINK = 'Shown when the customer has an order link.';

export const EMAIL_SPECS: Record<EmailKind, EmailSpec> = {
  order_confirmation: {
    kind: 'order_confirmation',
    label: 'Order confirmation',
    when: 'Sent when an order is paid.',
    tags: [
      STORE_NAME,
      ORDER_NUMBER,
      CUSTOMER_NAME,
      CUSTOMER_EMAIL,
      { name: 'order_total', description: 'The order total with its currency', sample: '$48.00' },
    ],
    defaults: {
      subject: 'Your {{store_name}} order #{{order_number}}',
      heading: 'Thanks for your order',
      intro: "Order #{{order_number}} is confirmed. We'll email you again when it ships.",
      buttonLabel: 'View your order',
      footerNote: 'Questions about this order? Just reply to this email.',
    },
    notes: { buttonLabel: BUTTON_WHEN_LINK },
  },
  order_shipped: {
    kind: 'order_shipped',
    label: 'Order shipped',
    when: 'Sent when an order is marked as fulfilled.',
    tags: [
      STORE_NAME,
      ORDER_NUMBER,
      CUSTOMER_NAME,
      CUSTOMER_EMAIL,
      { name: 'carrier', description: 'The carrier, when tracking was entered', sample: 'UPS' },
      { name: 'tracking_number', description: 'The tracking number, when entered', sample: '1Z999AA10123456784' },
    ],
    defaults: {
      subject: 'Your {{store_name}} order #{{order_number}} has shipped',
      heading: 'Your order is on its way',
      intro: 'Order #{{order_number}} shipped.',
      buttonLabel: 'Track your package',
      footerNote: '',
    },
    notes: {
      buttonLabel: 'Tracking link when there is one, otherwise a link to the order ("View your order").',
      footerNote: 'By default a link to the order details is shown when there is a tracking link.',
    },
  },
  refund_full: {
    kind: 'refund_full',
    label: 'Refund: whole order',
    when: 'Sent when the whole order has been refunded.',
    tags: [
      STORE_NAME,
      ORDER_NUMBER,
      CUSTOMER_NAME,
      CUSTOMER_EMAIL,
      { name: 'refund_amount', description: 'The amount refunded this time', sample: '$48.00' },
      { name: 'total_refunded', description: 'The total refunded on the order so far', sample: '$48.00' },
    ],
    defaults: {
      subject: 'Your {{store_name}} order #{{order_number}} has been refunded',
      heading: 'Your order has been refunded',
      intro: 'Order #{{order_number}}',
      buttonLabel: 'View your order',
      footerNote: '',
    },
    notes: { buttonLabel: BUTTON_WHEN_LINK },
  },
  refund_partial: {
    kind: 'refund_partial',
    label: 'Refund: part of an order',
    when: 'Sent when part of an order has been refunded.',
    tags: [
      STORE_NAME,
      ORDER_NUMBER,
      CUSTOMER_NAME,
      CUSTOMER_EMAIL,
      { name: 'refund_amount', description: 'The amount refunded this time', sample: '$12.00' },
      { name: 'total_refunded', description: 'The total refunded on the order so far', sample: '$12.00' },
    ],
    defaults: {
      subject: 'A refund for your {{store_name}} order #{{order_number}}',
      heading: 'A refund is on its way',
      intro: 'Order #{{order_number}}',
      buttonLabel: 'View your order',
      footerNote: '',
    },
    notes: { buttonLabel: BUTTON_WHEN_LINK },
  },
  order_link_reissued: {
    kind: 'order_link_reissued',
    label: 'New order link',
    when: 'Sent when you issue a customer a fresh order link (the old links stop working).',
    tags: [STORE_NAME, ORDER_NUMBER, CUSTOMER_NAME, CUSTOMER_EMAIL],
    defaults: {
      subject: 'Your new {{store_name}} order link (#{{order_number}})',
      heading: 'Your new order link',
      intro: 'A fresh link for order #{{order_number}}.',
      buttonLabel: 'View your order',
      footerNote: "If you didn't ask for a new link, you can ignore this email.",
    },
    notes: {},
  },
  customer_sign_in: {
    kind: 'customer_sign_in',
    label: 'Customer sign-in code',
    when: 'Sent when a customer asks to sign in. The link only opens the code page. It does not sign them in.',
    tags: [
      STORE_NAME,
      CUSTOMER_EMAIL,
      { name: 'expires_in', description: 'How long the code works', sample: '10 minutes' },
    ],
    defaults: {
      subject: 'Sign in to {{store_name}}',
      heading: 'Your code',
      intro: 'Codes last {{expires_in}} and work once. Opening the page does not sign you in.',
      buttonLabel: 'Enter code',
      footerNote: "If you didn't request this, you can ignore this email.",
    },
    notes: {},
  },
};

// ── cleaning ──────────────────────────────────────────────────────────────────────────────────────────────────

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/**
 * Plain text only. Anything that looks like markup is removed (a script or style element with its content, comments, and
 * every tag), control characters go, and a single-line field loses its line breaks. A "<" that is not a tag ("1 < 2",
 * "<3") is text and stays. Whatever remains is still escaped wherever it is put into HTML, so this is cleanliness for the
 * owner, not the only protection.
 */
export function sanitizeWording(field: WordingField, input: string): string {
  let text = String(input ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|style)\b[\s\S]*$/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[!?][^>]*>/g, '')
    .replace(/<\/?[a-zA-Z][^<>]*>/g, '')
    .replace(/\t/g, ' ')
    .replace(CONTROL_CHARS, '');
  if (FIELD_RULES[field].multiline) {
    text = text
      .split('\n')
      .map((line) => line.replace(/ +/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');
  } else {
    text = text.replace(/\s+/g, ' ');
  }
  return text.trim();
}

// ── validation ────────────────────────────────────────────────────────────────────────────────────────────────

export type WordingValues = Record<WordingField, string>;
export type WordingErrors = Partial<Record<WordingField, string>>;
export type WordingResult =
  | { ok: true; value: WordingValues }
  | { ok: false; errors: WordingErrors; values: WordingValues };

export const EMPTY_WORDING: WordingValues = { subject: '', heading: '', intro: '', buttonLabel: '', footerNote: '' };

export function lengthError(field: WordingField, length: number): string | null {
  const { label, max } = FIELD_RULES[field];
  return length > max ? `${label} can be up to ${max} characters. This is ${length}.` : null;
}

/** Raw form fields -> cleaned values to store, or every problem at once (the form shows what was typed, cleaned). */
export function parseWording(input: Partial<Record<WordingField, string | null | undefined>>): WordingResult {
  const values = { ...EMPTY_WORDING };
  const errors: WordingErrors = {};
  for (const field of WORDING_FIELDS) {
    values[field] = sanitizeWording(field, input[field] ?? '');
    const problem = lengthError(field, values[field].length);
    if (problem) errors[field] = problem;
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors, values } : { ok: true, value: values };
}

// ── merge tags ────────────────────────────────────────────────────────────────────────────────────────────────

export type TagValues = Record<string, string>;

/**
 * Replace {{tag}} (spaces inside the braces are fine, the name is not case sensitive) with its value. A name that is not in
 * `values` is left exactly as typed. One pass: a value that itself contains "{{...}}" (a customer's name) is not expanded.
 */
export function renderTemplate(template: string, values: TagValues): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (match, name: string) => {
    const key = name.toLowerCase();
    return Object.hasOwn(values, key) ? values[key] : match;
  });
}

/** Text -> HTML: escaped, with line breaks kept. The only way wording reaches an HTML email. */
export const wordingHtml = (text: string): string => escapeHtml(text).replace(/\n/g, '<br>');

/** The name on an order, for {{customer_name}}: from the shipping address, else "there" (so "Hi {{customer_name}}" reads well). */
export function customerNameOf(order: { ship_address: string | null }): string {
  if (!order.ship_address) return 'there';
  try {
    const address = JSON.parse(order.ship_address) as { name?: unknown } | null;
    const name = typeof address?.name === 'string' ? address.name.replace(CONTROL_CHARS, '').replace(/\s+/g, ' ').trim() : '';
    return name === '' ? 'there' : name.slice(0, 80);
  } catch {
    return 'there';
  }
}

// ── what a store has chosen ───────────────────────────────────────────────────────────────────────────────────

/** A store's replacements, only the parts that are not empty. Loaded by wordingStore.ts. */
export type EmailWording = Partial<Record<EmailKind, Partial<WordingValues>>>;

/** The replacements for one email, with their tags filled in. Only parts the store has replaced are present. */
export type ResolvedWording = Partial<Record<WordingField, string>>;

/**
 * The store's wording for one email, ready to use: cleaned again (a row written another way is still plain text), tags
 * replaced, line breaks kept or collapsed as the field requires. A part with no replacement, or whose replacement comes out
 * empty (just a tag with no value), is absent, and the builder uses its own text for it.
 */
export function resolveWording(wording: EmailWording | null | undefined, kind: EmailKind, tags: TagValues): ResolvedWording {
  const stored = wording?.[kind];
  const out: ResolvedWording = {};
  if (!stored) return out;
  for (const field of WORDING_FIELDS) {
    const template = stored[field];
    if (typeof template !== 'string' || template.trim() === '') continue;
    let text = renderTemplate(sanitizeWording(field, template), tags).replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '');
    text = FIELD_RULES[field].multiline ? text.trim() : text.replace(/\s+/g, ' ').trim();
    if (text !== '') out[field] = text;
  }
  return out;
}

// ── preview ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface WordingPreview {
  subject: string;
  heading: string;
  intro: string;
  buttonLabel: string;
  footerNote: string;
  /** Which parts show the built-in text because the field is empty. */
  usesDefault: Record<WordingField, boolean>;
}

/** The sample value of each tag of an email, with the real store name. */
export function sampleTags(spec: EmailSpec, storeName: string): TagValues {
  const values: TagValues = {};
  for (const tag of spec.tags) values[tag.name] = tag.name === 'store_name' ? storeName : tag.sample;
  return values;
}

/**
 * What the email would say with these values: each part's replacement when there is one, else the built-in text, with tags
 * filled in from `tags`. The admin page renders this on the server and the editor's script renders it again as you type.
 */
export function previewWording(spec: EmailSpec, values: Partial<Record<WordingField, string>>, tags: TagValues): WordingPreview {
  const wording: EmailWording = {};
  wording[spec.kind] = values;
  const resolved = resolveWording(wording, spec.kind, tags);
  const text = {} as Record<WordingField, string>;
  const usesDefault = {} as Record<WordingField, boolean>;
  for (const field of WORDING_FIELDS) {
    const own = resolved[field];
    usesDefault[field] = own === undefined;
    text[field] = own ?? renderTemplate(spec.defaults[field], tags);
  }
  return { ...text, usesDefault };
}

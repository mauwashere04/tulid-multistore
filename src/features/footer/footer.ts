import type { StorefrontFooterInfo } from '../storefront/models';
import { isValidEmail, normalizeEmail } from '../popups/email';

/**
 * The footer a store owner sets up without code: social links, an "about" blurb, a contact line and the copyright line.
 * Pure: no database, no runtime bindings (AGENTS invariant 8), so the Admin page (its script too), the storefront and the
 * tests share one set of rules.
 *
 * Storage is the per-tenant `settings` key/value table (no migration), like the announcement bar and SEO:
 *   footer_socials    JSON [{"network":"instagram","url":"https://..."}] of the links that are set, in the owner's order
 *   footer_about      the blurb
 *   footer_email, footer_phone, footer_address
 *   footer_copyright  the copyright template; absent = "© {year} {store}"
 * An absent key means the default (nothing shown), and a cleared field deletes its row.
 */

export const ABOUT_MAX = 300;
export const ADDRESS_MAX = 200;
export const COPYRIGHT_MAX = 120;
export const PHONE_MAX = 30;
export const URL_MAX = 300;
export const EMAIL_MAX = 254;

export const DEFAULT_COPYRIGHT = '© {year} {store}';

export interface Network {
  id: string;
  label: string;
  /** A link must be on one of these domains, or a subdomain of one (www.instagram.com, m.facebook.com). */
  domains: readonly string[];
  placeholder: string;
}

/** The networks, in their default order. */
export const NETWORKS: readonly Network[] = [
  { id: 'facebook', label: 'Facebook', domains: ['facebook.com'], placeholder: 'https://facebook.com/yourstore' },
  { id: 'instagram', label: 'Instagram', domains: ['instagram.com'], placeholder: 'https://instagram.com/yourstore' },
  { id: 'tiktok', label: 'TikTok', domains: ['tiktok.com'], placeholder: 'https://tiktok.com/@yourstore' },
  { id: 'x', label: 'X', domains: ['x.com', 'twitter.com'], placeholder: 'https://x.com/yourstore' },
  { id: 'youtube', label: 'YouTube', domains: ['youtube.com'], placeholder: 'https://youtube.com/@yourstore' },
  { id: 'pinterest', label: 'Pinterest', domains: ['pinterest.com'], placeholder: 'https://pinterest.com/yourstore' },
  { id: 'linkedin', label: 'LinkedIn', domains: ['linkedin.com'], placeholder: 'https://linkedin.com/company/yourstore' },
  { id: 'whatsapp', label: 'WhatsApp', domains: ['wa.me', 'api.whatsapp.com'], placeholder: 'https://wa.me/639171234567' },
  { id: 'shopee', label: 'Shopee', domains: ['shopee.ph'], placeholder: 'https://shopee.ph/yourstore' },
  { id: 'lazada', label: 'Lazada', domains: ['lazada.com.ph'], placeholder: 'https://lazada.com.ph/shop/yourstore' },
];

const BY_ID = new Map(NETWORKS.map((n) => [n.id, n]));
export const networkById = (id: string): Network | undefined => BY_ID.get(id);
export const NETWORK_IDS: readonly string[] = NETWORKS.map((n) => n.id);

export interface SocialLink {
  network: string;
  url: string;
}

export interface FooterSettings {
  /** Only links that are set, in the owner's order. */
  socials: SocialLink[];
  about: string;
  email: string;
  phone: string;
  address: string;
  /** '' = the default template. */
  copyright: string;
}

export const DEFAULT_FOOTER: FooterSettings = { socials: [], about: '', email: '', phone: '', address: '', copyright: '' };

// ── fields ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** null = acceptable (an empty link is acceptable: it hides the icon). Only https, and only the network's own domain. */
export function socialUrlError(networkId: string, raw: string): string | null {
  const network = BY_ID.get(networkId);
  if (!network) return 'Unknown network.';
  const url = raw.trim();
  if (url === '') return null;
  const domains = network.domains.join(' or ');
  if (url.length > URL_MAX) return `Keep the link to ${URL_MAX} characters.`;
  if (!/^https:\/\//i.test(url)) return `Use the full link, starting with https:// (for example ${network.placeholder}).`;
  if (/[\s\u0000-\u001f\u007f\\]/.test(url)) return 'This link has spaces or characters a link cannot have.';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `This is not a valid link. Use an address on ${domains}.`;
  }
  // A look-alike (instagram.com.evil.example, evil-instagram.com) or a hidden login (https://instagram.com@evil.example)
  // must not pass for the network.
  const host = parsed.hostname.toLowerCase();
  const onDomain = network.domains.some((d) => host === d || host.endsWith(`.${d}`));
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || !onDomain) {
    return `This does not look like a ${network.label} link. Use an address on ${domains}.`;
  }
  return null;
}

export function emailError(raw: string): string | null {
  const email = raw.trim();
  if (email === '') return null;
  if (email.length > EMAIL_MAX) return `Keep the email to ${EMAIL_MAX} characters.`;
  return isValidEmail(normalizeEmail(email)) ? null : 'Enter a valid email address, like hello@yourstore.com.';
}

/** Digits, spaces and + ( ) - only, with a believable number of digits. */
export function phoneError(raw: string): string | null {
  const phone = raw.trim();
  if (phone === '') return null;
  if (phone.length > PHONE_MAX) return `Keep the phone number to ${PHONE_MAX} characters.`;
  if (!/^[0-9 +()-]+$/.test(phone)) return 'Use digits, spaces and + ( ) - only.';
  const digits = phone.replace(/\D/g, '').length;
  return digits >= 5 && digits <= 20 ? null : 'A phone number has between 5 and 20 digits.';
}

export function copyrightError(raw: string): string | null {
  const text = raw.trim();
  if (text === '') return null;
  if (text.length > COPYRIGHT_MAX) return `Keep the copyright line to ${COPYRIGHT_MAX} characters.`;
  const unknown = [...text.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).find((name) => name !== 'year' && name !== 'store');
  return unknown === undefined ? null : `Unknown placeholder {${unknown}}. Use {year} and {store}.`;
}

/** `© {year} {store}` + (2026, "Acme") -> "© 2026 Acme". One pass, so a store name can never be re-expanded. */
export function renderCopyright(template: string, values: { year: number; store: string }): string {
  const source = template.trim() === '' || copyrightError(template) ? DEFAULT_COPYRIGHT : template;
  return source.replace(/\{(year|store)\}/g, (_match, name: string) => (name === 'year' ? String(values.year) : values.store)).replace(/[ \t]+/g, ' ').trim();
}

/** The calendar year in `timeZone` (the store's), falling back to UTC for a zone the runtime does not know. */
export function currentYear(now: Date, timeZone: string): number {
  try {
    return Number(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric' }).format(now));
  } catch {
    return now.getUTCFullYear();
  }
}

const cleanText = (raw: string) => raw.replace(/\r\n?/g, '\n').trim();

// ── persistence shape ──────────────────────────────────────────────────────────────────────────────────────────

/** Rows -> settings. Anything that fails validation is dropped, so a corrupt row degrades to "not shown". */
export function parseFooterSettings(map: ReadonlyMap<string, string>): FooterSettings {
  const socials: SocialLink[] = [];
  try {
    const parsed: unknown = JSON.parse(map.get('footer_socials') ?? '[]');
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        const network = typeof entry?.network === 'string' ? entry.network : '';
        const url = typeof entry?.url === 'string' ? entry.url.trim() : '';
        if (url !== '' && socialUrlError(network, url) === null && !socials.some((s) => s.network === network)) {
          socials.push({ network, url });
        }
      }
    }
  } catch {
    // A row that is not JSON shows no links.
  }
  const text = (key: string, max: number) => cleanText(map.get(key) ?? '').slice(0, max);
  const email = (map.get('footer_email') ?? '').trim();
  const phone = (map.get('footer_phone') ?? '').trim();
  const copyright = (map.get('footer_copyright') ?? '').trim();
  return {
    socials,
    about: text('footer_about', ABOUT_MAX),
    email: emailError(email) === null ? email : '',
    phone: phoneError(phone) === null ? phone : '',
    address: text('footer_address', ADDRESS_MAX),
    copyright: copyrightError(copyright) === null ? copyright : '',
  };
}

/** Settings -> [key, value] writes. null deletes the row, so defaults are stored by absence. */
export function footerRows(footer: FooterSettings): Array<[string, string | null]> {
  const orNull = (v: string) => (v === '' ? null : v);
  return [
    ['footer_socials', footer.socials.length > 0 ? JSON.stringify(footer.socials) : null],
    ['footer_about', orNull(footer.about)],
    ['footer_email', orNull(footer.email)],
    ['footer_phone', orNull(footer.phone)],
    ['footer_address', orNull(footer.address)],
    ['footer_copyright', orNull(footer.copyright)],
  ];
}

// ── the form ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Field name -> message. Social links are `social_<network>`; the rest are `about`, `email`, `phone`, `address`, `copyright`. */
export type FooterErrors = Record<string, string>;
export type FooterFormInput = Record<string, string | undefined | null>;

/**
 * The networks in the order the form shows them: the links that are set first, in the owner's order, then the empty ones
 * in the default order.
 */
export function orderedNetworks(socials: readonly SocialLink[]): string[] {
  const set = socials.map((s) => s.network).filter((id) => BY_ID.has(id));
  return [...new Set([...set, ...NETWORK_IDS])];
}

/** A posted order (any garbage, any length) -> every known network exactly once; strangers dropped, missing ones last. */
export function normalizeOrder(posted: readonly string[]): string[] {
  return [...new Set([...posted.filter((id) => BY_ID.has(id)), ...NETWORK_IDS])];
}

/** Move one network a step. The no-JavaScript way to reorder: the page re-renders with the new order and saves nothing. */
export function moveNetwork(order: readonly string[], id: string, direction: 'up' | 'down'): string[] {
  const next = normalizeOrder(order);
  const at = next.indexOf(id);
  const to = direction === 'up' ? at - 1 : at + 1;
  if (at === -1 || to < 0 || to >= next.length) return next;
  [next[at], next[to]] = [next[to], next[at]];
  return next;
}

/**
 * The form read field by field: `value` holds only the parts that are valid (an unset or bad link is simply not in it),
 * `errors` says what is wrong with the rest. The Admin preview uses `value` while the owner types; saving requires
 * `errors` to be empty. `order` is the networks as the form lists them.
 */
export function readFooterForm(
  input: FooterFormInput,
  order: readonly string[],
): { value: FooterSettings; errors: FooterErrors } {
  const get = (key: string) => (input[key] ?? '').toString();
  const errors: FooterErrors = {};

  const socials: SocialLink[] = [];
  for (const network of normalizeOrder(order)) {
    const url = get(`social_${network}`).trim();
    if (url === '') continue;
    const problem = socialUrlError(network, url);
    if (problem) errors[`social_${network}`] = problem;
    else socials.push({ network, url });
  }

  const about = cleanText(get('about'));
  if (about.length > ABOUT_MAX) errors.about = `Keep the text to ${ABOUT_MAX} characters (it is ${about.length}).`;

  const email = get('email').trim();
  const emailProblem = emailError(email);
  if (emailProblem) errors.email = emailProblem;

  const phone = get('phone').trim();
  const phoneProblem = phoneError(phone);
  if (phoneProblem) errors.phone = phoneProblem;

  const address = cleanText(get('address'));
  if (address.length > ADDRESS_MAX) errors.address = `Keep the address to ${ADDRESS_MAX} characters (it is ${address.length}).`;

  const copyright = get('copyright').trim();
  const copyrightProblem = copyrightError(copyright);
  if (copyrightProblem) errors.copyright = copyrightProblem;

  return {
    value: {
      socials,
      about: errors.about ? '' : about,
      email: errors.email ? '' : email,
      phone: errors.phone ? '' : phone,
      address: errors.address ? '' : address,
      copyright: errors.copyright ? '' : copyright,
    },
    errors,
  };
}

export type FooterValidation = { ok: true; value: FooterSettings } | { ok: false; errors: FooterErrors };

export function validateFooterForm(input: FooterFormInput, order: readonly string[]): FooterValidation {
  const { value, errors } = readFooterForm(input, order);
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}

// ── the storefront model ───────────────────────────────────────────────────────────────────────────────────────

/** `tel:` takes digits and a leading +; the spaces, brackets and dashes the owner typed are for people. */
export function telHref(phone: string): string {
  return `tel:${phone.trim().startsWith('+') ? '+' : ''}${phone.replace(/\D/g, '')}`;
}

/** `mailto:` with anything outside a safe set percent-encoded, so no character of a valid address can end the address. */
export function mailtoHref(email: string): string {
  // encodeURIComponent leaves ! ' ( ) * ~ alone, so the percent-encoding is done by hand: a valid address is ASCII.
  const encode = (c: string) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;
  return `mailto:${email.trim().replace(/[^A-Za-z0-9@.+_-]/g, encode)}`;
}

/**
 * What the storefront renders for `footer`: the About text, a contact line (only the parts that are set), the social links
 * in the owner's order, and the copyright line with {year} and {store} replaced. Empty parts are simply absent.
 */
export function buildFooterInfo(footer: FooterSettings, context: { storeName: string; year: number }): StorefrontFooterInfo {
  const contact: StorefrontFooterInfo['contact'] = [];
  if (footer.email) contact.push({ kind: 'email', text: footer.email, href: mailtoHref(footer.email) });
  if (footer.phone) contact.push({ kind: 'phone', text: footer.phone, href: telHref(footer.phone) });
  if (footer.address) contact.push({ kind: 'address', text: footer.address, href: null });
  return {
    about: footer.about,
    contact,
    socials: footer.socials.flatMap((s) => {
      const network = BY_ID.get(s.network);
      return network
        ? [{ network: network.id, label: network.label, href: s.url, ariaLabel: `${context.storeName} on ${network.label}` }]
        : [];
    }),
    copyright: renderCopyright(footer.copyright, { year: context.year, store: context.storeName }),
  };
}

import type { StorefrontAnnouncement } from '../storefront/models';
import { isWithinWindow, zonedLocalToUtc } from './schedule';

/**
 * The announcement bar a store owner runs without code. Pure: no database, no runtime bindings (AGENTS invariant 8),
 * so every rule below is unit-tested and the same module serves the admin page, the storefront and the tests.
 *
 * Storage is the per-tenant `settings` key/value table, which is why no migration is needed: a new field is a new key,
 * and an absent key means the default. `announcement` (the text) and `announcement_href` are the two keys stores
 * already have; everything else is new and optional.
 */

export const ANNOUNCEMENT_MAX_LENGTH = 200;
export const LINK_LABEL_MAX_LENGTH = 40;
const HREF_MAX_LENGTH = 2000;

export interface AnnouncementConfig {
  /** Master switch, separate from the text so a message can be kept while the bar is off. Default on. */
  enabled: boolean;
  text: string;
  /** '' = no link. A relative path (`/sale`) or an http(s) URL. */
  href: string;
  /** '' = the whole message is the link. */
  linkLabel: string;
  /** '' = follow the theme. Otherwise #rrggbb, lower case. */
  bgColor: string;
  textColor: string;
  /** UTC ISO strings, '' = open on that side. */
  startsAt: string;
  endsAt: string;
  dismissible: boolean;
}

export const DEFAULT_ANNOUNCEMENT: AnnouncementConfig = {
  enabled: true,
  text: '',
  href: '',
  linkLabel: '',
  bgColor: '',
  textColor: '',
  startsAt: '',
  endsAt: '',
  dismissible: false,
};

export type AnnouncementField = 'text' | 'href' | 'linkLabel' | 'bgColor' | 'textColor' | 'startsAt' | 'endsAt';
export type AnnouncementErrors = Partial<Record<AnnouncementField, string>>;

const HEX = /^#[0-9a-f]{6}$/i;

/** null = acceptable. Only a same-site path or an http(s) URL is ever rendered into an <a>. */
export function hrefError(href: string): string | null {
  if (href === '') return null;
  const message = 'Use a path like /sale or a full http(s) URL.';
  if (href.length > HREF_MAX_LENGTH || /[\s\u0000-\u001f\u007f\\]/.test(href)) return message;
  if (href.startsWith('/')) return href.startsWith('//') ? message : null;
  try {
    const url = new URL(href);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname ? null : message;
  } catch {
    return message;
  }
}

const normalizedHex = (value: string): string => (HEX.test(value) ? value.toLowerCase() : '');
const validIso = (value: string | undefined): string => {
  const ms = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? '' : new Date(ms).toISOString();
};

// ── persistence shape ──────────────────────────────────────────────────────────────────────────────────────────

/** Rows -> config. Anything that fails validation is dropped, so a corrupt row degrades to the default. */
export function parseAnnouncementSettings(map: ReadonlyMap<string, string>): AnnouncementConfig {
  const href = map.get('announcement_href') ?? '';
  return {
    // Absent = on. Stores that had text before this feature existed therefore stay on.
    enabled: map.get('announcement_enabled') !== '0',
    text: map.get('announcement') ?? '',
    href: hrefError(href) === null ? href : '',
    linkLabel: (map.get('announcement_label') ?? '').slice(0, LINK_LABEL_MAX_LENGTH),
    bgColor: normalizedHex(map.get('announcement_bg') ?? ''),
    textColor: normalizedHex(map.get('announcement_fg') ?? ''),
    startsAt: validIso(map.get('announcement_start')),
    endsAt: validIso(map.get('announcement_end')),
    dismissible: map.get('announcement_dismissible') === '1',
  };
}

/** Config -> [key, value] writes. null deletes the row, so defaults are stored by absence. */
export function announcementRows(config: AnnouncementConfig): Array<[string, string | null]> {
  const orNull = (v: string) => (v === '' ? null : v);
  return [
    ['announcement', orNull(config.text)],
    ['announcement_enabled', config.enabled ? null : '0'],
    ['announcement_href', orNull(config.href)],
    ['announcement_label', orNull(config.linkLabel)],
    ['announcement_bg', orNull(config.bgColor)],
    ['announcement_fg', orNull(config.textColor)],
    ['announcement_start', orNull(config.startsAt)],
    ['announcement_end', orNull(config.endsAt)],
    ['announcement_dismissible', config.dismissible ? '1' : null],
  ];
}

// ── form validation ────────────────────────────────────────────────────────────────────────────────────────────

export type AnnouncementFormInput = Record<string, string | undefined | null>;
export type AnnouncementValidation =
  | { ok: true; value: AnnouncementConfig }
  | { ok: false; errors: AnnouncementErrors };

/**
 * Raw form fields -> a saved config, or every problem at once (the page re-renders the form with what was typed).
 * `timeZone` is the store's: schedule inputs are wall-clock time there and are stored as UTC.
 */
export function validateAnnouncementForm(input: AnnouncementFormInput, timeZone: string): AnnouncementValidation {
  const get = (key: string) => (input[key] ?? '').toString().trim();
  const errors: AnnouncementErrors = {};

  const enabled = get('enabled') === '1';
  const text = get('text');
  if (text.length > ANNOUNCEMENT_MAX_LENGTH) {
    errors.text = `Keep the message to ${ANNOUNCEMENT_MAX_LENGTH} characters (it is ${text.length}).`;
  } else if (enabled && text === '') {
    errors.text = 'Write a message, or switch the bar off.';
  }

  const href = get('href');
  const hrefProblem = hrefError(href);
  if (hrefProblem) errors.href = hrefProblem;

  const linkLabel = get('link_label');
  if (linkLabel.length > LINK_LABEL_MAX_LENGTH) {
    errors.linkLabel = `Keep the link label to ${LINK_LABEL_MAX_LENGTH} characters.`;
  } else if (linkLabel !== '' && href === '') {
    errors.linkLabel = 'Add a link URL for this label, or clear the label.';
  }

  const color = (key: string, field: 'bgColor' | 'textColor'): string => {
    const value = get(key);
    if (value !== '' && !HEX.test(value)) {
      errors[field] = 'Use a colour like #1a2b3c (six hex digits).';
      return '';
    }
    return value.toLowerCase();
  };
  const bgColor = color('bg_color', 'bgColor');
  const textColor = color('text_color', 'textColor');

  const when = (key: string, field: 'startsAt' | 'endsAt'): string => {
    const value = get(key);
    if (value === '') return '';
    const utc = zonedLocalToUtc(value, timeZone);
    if (utc === null) errors[field] = 'Enter a valid date and time.';
    return utc ?? '';
  };
  const startsAt = when('starts_at', 'startsAt');
  const endsAt = when('ends_at', 'endsAt');
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    errors.endsAt = 'The end must be after the start.';
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: { enabled, text, href, linkLabel, bgColor, textColor, startsAt, endsAt, dismissible: get('dismissible') === '1' },
  };
}

// ── storefront ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a shopper's dismissal is remembered against. Only the words and the link count: recolouring or rescheduling a
 * message the shopper already closed should not bring it back, but editing it should. FNV-1a, because the value only
 * has to differ when the input does, and it must be computable synchronously on the server.
 */
export function announcementVersion(config: Pick<AnnouncementConfig, 'text' | 'href' | 'linkLabel'>): string {
  const source = `${config.text}\n${config.href}\n${config.linkLabel}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

export interface AnnouncementViewOptions {
  /** Maps a store-relative path onto the store's public address (storeUrl). */
  resolveHref: (path: string) => string;
  /** Origins that count as this store, for deciding whether an absolute link is internal. */
  internalOrigins: readonly string[];
}

/** The bar to render for `now`, or null when it is off, empty, or outside its schedule. */
export function buildAnnouncementView(
  config: AnnouncementConfig,
  now: Date,
  options: AnnouncementViewOptions,
): StorefrontAnnouncement | null {
  if (!config.enabled || config.text === '') return null;
  if (!isWithinWindow(config.startsAt, config.endsAt, now)) return null;

  let href: string | null = null;
  let external = false;
  if (config.href !== '') {
    if (config.href.startsWith('/')) {
      href = options.resolveHref(config.href);
    } else {
      href = config.href;
      external = !options.internalOrigins.includes(new URL(config.href).origin);
    }
  }
  return {
    text: config.text,
    href,
    linkLabel: href && config.linkLabel !== '' ? config.linkLabel : null,
    external,
    bgColor: config.bgColor || null,
    textColor: config.textColor || null,
    dismissible: config.dismissible,
    version: announcementVersion(config),
    endsAt: config.endsAt || null,
  };
}

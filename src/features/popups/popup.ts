import { hrefError } from '../announcement/announcement';
import { utcToZonedLocal, zonedLocalToUtc } from '../announcement/schedule';
import { parsePaths } from './paths';

/**
 * The popups a store owner builds without code. Pure: no database, no runtime bindings (AGENTS invariant 8), so the
 * rules below serve the admin form, the storefront and the tests alike. Storage is in db.ts, eligibility in
 * eligibility.ts, what a shopper's browser does in features/storefront/controls/popupScript.ts.
 */

export const MAX_POPUPS = 10;
export const HEADING_MAX = 80;
export const BODY_MAX = 400;
export const BUTTON_LABEL_MAX = 30;
export const SUCCESS_MAX = 160;

export const DEFAULT_SUBSCRIBE_LABEL = 'Subscribe';
export const DEFAULT_SUCCESS_MESSAGE = 'Thanks for subscribing!';

export const TIME_RANGE = { min: 0, max: 60 } as const;
export const SCROLL_RANGE = { min: 10, max: 90 } as const;
export const DAYS_RANGE = { min: 1, max: 365 } as const;

export const POPUP_TYPES = ['newsletter', 'promo', 'announcement'] as const;
export const TRIGGER_TYPES = ['time', 'scroll', 'exit'] as const;
export const FREQUENCY_TYPES = ['every_visit', 'session', 'days', 'once'] as const;
export const PAGES_MODES = ['all', 'home', 'paths'] as const;
export const LAYOUTS = ['modal', 'slide_in'] as const;

export type PopupType = (typeof POPUP_TYPES)[number];
export type TriggerType = (typeof TRIGGER_TYPES)[number];
export type FrequencyType = (typeof FREQUENCY_TYPES)[number];
export type PagesMode = (typeof PAGES_MODES)[number];
export type PopupLayout = (typeof LAYOUTS)[number];

/** What the owner edits. `imageKey`, `startsAt`, `endsAt` use '' for "none"; schedule values are UTC ISO strings. */
export interface PopupConfig {
  /** Off keeps the popup (and its signups) but shows it nowhere. */
  enabled: boolean;
  type: PopupType;
  heading: string;
  body: string;
  /** A media library key. */
  imageKey: string;
  /** Promo: the button text. Newsletter: the submit button's text. */
  buttonLabel: string;
  /** Promo only. */
  buttonHref: string;
  /** Newsletter only. */
  successMessage: string;
  triggerType: TriggerType;
  /** Seconds for 'time'; percent for 'scroll'; for 'exit' the seconds a touch device waits instead. */
  triggerValue: number;
  frequencyType: FrequencyType;
  /** Read only when frequencyType is 'days'. */
  frequencyDays: number;
  pagesMode: PagesMode;
  /** Read only when pagesMode is 'paths'. */
  paths: string[];
  startsAt: string;
  endsAt: string;
  layout: PopupLayout;
  bgColor: string;
  textColor: string;
}

/** A stored popup. `imageWidth`/`imageHeight` come from the media row, so the image can reserve its space. */
export interface Popup extends PopupConfig {
  id: number;
  publicId: string;
  /** Priority: the lowest position that is eligible wins. */
  position: number;
  imageWidth: number | null;
  imageHeight: number | null;
  createdAt: string;
  updatedAt: string;
}

export const DEFAULT_POPUP: PopupConfig = {
  enabled: true,
  type: 'newsletter',
  heading: '',
  body: '',
  imageKey: '',
  buttonLabel: '',
  buttonHref: '',
  successMessage: '',
  triggerType: 'time',
  triggerValue: 5,
  frequencyType: 'session',
  frequencyDays: 7,
  pagesMode: 'all',
  paths: [],
  startsAt: '',
  endsAt: '',
  layout: 'modal',
  bgColor: '#ffffff',
  textColor: '#111827',
};

export type PopupField =
  | 'type'
  | 'heading'
  | 'body'
  | 'imageKey'
  | 'buttonLabel'
  | 'buttonHref'
  | 'successMessage'
  | 'triggerType'
  | 'triggerValue'
  | 'frequencyType'
  | 'frequencyDays'
  | 'pagesMode'
  | 'paths'
  | 'startsAt'
  | 'endsAt'
  | 'layout'
  | 'bgColor'
  | 'textColor';
export type PopupErrors = Partial<Record<PopupField, string>>;

const HEX = /^#[0-9a-f]{6}$/i;
const IMAGE_KEY = /^[a-z0-9][a-z0-9/_.-]{0,199}$/i;

const oneOf = <T extends string>(list: readonly T[], value: string): value is T => (list as readonly string[]).includes(value);

/** A whole number written with digits only, or null. '1e1', '-3', '2.5' and ' ' are all null. */
function wholeNumber(value: string): number | null {
  return /^\d{1,6}$/.test(value) ? Number(value) : null;
}

// ── persistence shape ──────────────────────────────────────────────────────────────────────────────────────────

/** The row as D1 returns it, joined to the media row for the image's size. */
export interface PopupRow {
  id: number;
  public_id: string;
  enabled: number;
  position: number;
  type: string;
  heading: string;
  body: string;
  image_key: string | null;
  button_label: string;
  button_href: string;
  success_message: string;
  trigger_type: string;
  trigger_value: number;
  frequency_type: string;
  frequency_days: number;
  pages_mode: string;
  pages_paths: string;
  starts_at: string | null;
  ends_at: string | null;
  layout: string;
  bg_color: string;
  text_color: string;
  created_at: string;
  updated_at: string;
  image_width?: number | null;
  image_height?: number | null;
}

/**
 * Row -> popup. The table's CHECKs already limit the enums, so an unexpected value means a hand-edited row; it falls
 * back to the default rather than throwing, because one bad row must not take a storefront page down.
 */
export function rowToPopup(row: PopupRow): Popup {
  const pick = <T extends string>(list: readonly T[], value: string, fallback: T): T => (oneOf(list, value) ? value : fallback);
  return {
    id: row.id,
    publicId: row.public_id,
    position: row.position,
    enabled: row.enabled === 1,
    type: pick(POPUP_TYPES, row.type, 'announcement'),
    heading: row.heading,
    body: row.body,
    imageKey: row.image_key ?? '',
    buttonLabel: row.button_label,
    buttonHref: hrefError(row.button_href) === null ? row.button_href : '',
    successMessage: row.success_message,
    triggerType: pick(TRIGGER_TYPES, row.trigger_type, 'time'),
    triggerValue: row.trigger_value,
    frequencyType: pick(FREQUENCY_TYPES, row.frequency_type, 'session'),
    frequencyDays: row.frequency_days,
    pagesMode: pick(PAGES_MODES, row.pages_mode, 'all'),
    paths: row.pages_paths.split('\n').filter((p) => p !== ''),
    startsAt: row.starts_at ?? '',
    endsAt: row.ends_at ?? '',
    layout: pick(LAYOUTS, row.layout, 'modal'),
    bgColor: HEX.test(row.bg_color) ? row.bg_color.toLowerCase() : DEFAULT_POPUP.bgColor,
    textColor: HEX.test(row.text_color) ? row.text_color.toLowerCase() : DEFAULT_POPUP.textColor,
    imageWidth: row.image_width ?? null,
    imageHeight: row.image_height ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ── form <-> config ────────────────────────────────────────────────────────────────────────────────────────────

export type PopupFormValues = Record<string, string>;

/** A config as the form's fields (strings), schedule shown in the store's time zone. */
export function popupToFormValues(config: PopupConfig, timeZone: string): PopupFormValues {
  return {
    enabled: config.enabled ? '1' : '',
    type: config.type,
    heading: config.heading,
    body: config.body,
    image_key: config.imageKey,
    button_label: config.buttonLabel,
    button_href: config.buttonHref,
    success_message: config.successMessage,
    trigger_type: config.triggerType,
    trigger_value: String(config.triggerValue),
    frequency_type: config.frequencyType,
    frequency_days: String(config.frequencyDays),
    pages_mode: config.pagesMode,
    paths: config.paths.join('\n'),
    starts_at: utcToZonedLocal(config.startsAt, timeZone),
    ends_at: utcToZonedLocal(config.endsAt, timeZone),
    layout: config.layout,
    bg_color: config.bgColor,
    text_color: config.textColor,
  };
}

export type PopupValidation = { ok: true; value: PopupConfig } | { ok: false; errors: PopupErrors };

/**
 * Raw form fields -> a config, or every problem at once (the page re-renders the form with what was typed).
 * Only the fields that matter for the chosen type, trigger, frequency and pages are checked or kept: a promo's link is
 * not validated on a newsletter popup, and is dropped when it is saved as one.
 * `timeZone` is the store's: schedule inputs are wall-clock time there and are stored as UTC.
 */
export function validatePopupForm(input: Record<string, string | undefined | null>, timeZone: string): PopupValidation {
  const get = (key: string) => (input[key] ?? '').toString().trim();
  const errors: PopupErrors = {};

  const typeRaw = get('type');
  const type: PopupType = oneOf(POPUP_TYPES, typeRaw) ? typeRaw : 'newsletter';
  if (!oneOf(POPUP_TYPES, typeRaw)) errors.type = 'Choose a popup type.';

  // The heading names the dialog for screen readers, so every type has one.
  const heading = get('heading');
  if (heading === '') errors.heading = 'Write a heading.';
  else if (heading.length > HEADING_MAX) errors.heading = `Keep the heading to ${HEADING_MAX} characters (it is ${heading.length}).`;

  const body = get('body');
  if (body.length > BODY_MAX) errors.body = `Keep the text to ${BODY_MAX} characters (it is ${body.length}).`;
  else if (type === 'announcement' && body === '') errors.body = 'An announcement needs a message.';

  const imageKey = get('image_key');
  if (imageKey !== '' && !IMAGE_KEY.test(imageKey)) errors.imageKey = 'Choose an image from your media library.';

  let buttonLabel = get('button_label');
  let buttonHref = get('button_href');
  let successMessage = get('success_message');
  if (buttonLabel.length > BUTTON_LABEL_MAX) {
    errors.buttonLabel = `Keep the button text to ${BUTTON_LABEL_MAX} characters.`;
  } else if (type === 'promo' && buttonLabel === '') {
    errors.buttonLabel = 'Write the button text.';
  }
  if (type === 'promo') {
    const problem = buttonHref === '' ? 'Add a link for the button. Use a path like /sale or a full http(s) URL.' : hrefError(buttonHref);
    if (problem) errors.buttonHref = problem;
  } else {
    buttonHref = '';
  }
  if (type === 'announcement') buttonLabel = '';
  if (type === 'newsletter') {
    if (successMessage.length > SUCCESS_MAX) errors.successMessage = `Keep the success message to ${SUCCESS_MAX} characters.`;
  } else {
    successMessage = '';
  }

  const triggerRaw = get('trigger_type');
  const triggerType: TriggerType = oneOf(TRIGGER_TYPES, triggerRaw) ? triggerRaw : 'time';
  if (!oneOf(TRIGGER_TYPES, triggerRaw)) errors.triggerType = 'Choose when the popup appears.';
  const range = triggerType === 'scroll' ? SCROLL_RANGE : TIME_RANGE;
  const triggerNumber = wholeNumber(get('trigger_value'));
  const triggerValue = triggerNumber !== null && triggerNumber >= range.min && triggerNumber <= range.max ? triggerNumber : null;
  if (triggerValue === null) {
    errors.triggerValue =
      triggerType === 'scroll'
        ? `Enter a whole percentage from ${SCROLL_RANGE.min} to ${SCROLL_RANGE.max}.`
        : triggerType === 'exit'
          ? `Enter a whole number of seconds from ${TIME_RANGE.min} to ${TIME_RANGE.max} for phones and tablets.`
          : `Enter a whole number of seconds from ${TIME_RANGE.min} to ${TIME_RANGE.max}.`;
  }

  const frequencyRaw = get('frequency_type');
  const frequencyType: FrequencyType = oneOf(FREQUENCY_TYPES, frequencyRaw) ? frequencyRaw : 'session';
  if (!oneOf(FREQUENCY_TYPES, frequencyRaw)) errors.frequencyType = 'Choose how often the popup appears.';
  let frequencyDays = DEFAULT_POPUP.frequencyDays;
  if (frequencyType === 'days') {
    const days = wholeNumber(get('frequency_days'));
    if (days === null || days < DAYS_RANGE.min || days > DAYS_RANGE.max) {
      errors.frequencyDays = `Enter a whole number of days from ${DAYS_RANGE.min} to ${DAYS_RANGE.max}.`;
    } else {
      frequencyDays = days;
    }
  }

  const pagesRaw = get('pages_mode');
  const pagesMode: PagesMode = oneOf(PAGES_MODES, pagesRaw) ? pagesRaw : 'all';
  if (!oneOf(PAGES_MODES, pagesRaw)) errors.pagesMode = 'Choose where the popup appears.';
  let paths: string[] = [];
  if (pagesMode === 'paths') {
    const parsed = parsePaths(input.paths ?? '');
    if (parsed.ok) paths = parsed.paths;
    else errors.paths = parsed.error;
  }

  const when = (key: string, field: 'startsAt' | 'endsAt'): string => {
    const value = get(key);
    if (value === '') return '';
    const utc = zonedLocalToUtc(value, timeZone);
    if (utc === null) errors[field] = 'Enter a valid date and time.';
    return utc ?? '';
  };
  const startsAt = when('starts_at', 'startsAt');
  const endsAt = when('ends_at', 'endsAt');
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) errors.endsAt = 'The end must be after the start.';

  const layoutRaw = get('layout');
  const layout: PopupLayout = oneOf(LAYOUTS, layoutRaw) ? layoutRaw : 'modal';
  if (!oneOf(LAYOUTS, layoutRaw)) errors.layout = 'Choose a layout.';

  const colour = (key: string, field: 'bgColor' | 'textColor'): string => {
    const value = get(key);
    if (!HEX.test(value)) {
      errors[field] = 'Use a colour like #1a2b3c (six hex digits).';
      return '';
    }
    return value.toLowerCase();
  };
  const bgColor = colour('bg_color', 'bgColor');
  const textColor = colour('text_color', 'textColor');

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      enabled: get('enabled') === '1',
      type,
      heading,
      body,
      imageKey,
      buttonLabel,
      buttonHref,
      successMessage,
      triggerType,
      triggerValue: triggerValue ?? DEFAULT_POPUP.triggerValue,
      frequencyType,
      frequencyDays,
      pagesMode,
      paths,
      startsAt,
      endsAt,
      layout,
      bgColor,
      textColor,
    },
  };
}

// ── content hash ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a shopper's "already seen it" is remembered against. Only the words, picture and link count: recolouring,
 * rescheduling or re-targeting a popup a shopper already saw should not bring it back, but rewriting it should.
 * FNV-1a, because the value only has to differ when the input does and must be computable synchronously.
 */
export function popupContentHash(
  popup: Pick<PopupConfig, 'type' | 'heading' | 'body' | 'imageKey' | 'buttonLabel' | 'buttonHref' | 'successMessage'>,
): string {
  const source = [popup.type, popup.heading, popup.body, popup.imageKey, popup.buttonLabel, popup.buttonHref, popup.successMessage].join('\n');
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

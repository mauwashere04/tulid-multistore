/**
 * Search and sharing settings a store owner controls without code. Pure: no database, no runtime bindings (AGENTS
 * invariant 8), so one set of rules serves the Admin pages, the storefront head and the tests.
 *
 * Two levels:
 *   - the STORE (Admin → SEO): home page title and description, the title format, a default share image, a favicon,
 *     and whether search engines may index the store at all. Stored in the per-store `settings` table, so a new field is
 *     a new key and an absent key means the default (no migration), like the announcement bar.
 *   - an ITEM (a product, category or page): an optional meta title, meta description and share image. Stored as
 *     columns on the item's own row (migration 0006), so they follow the row's tenant scope and are deleted with it.
 *
 * What the storefront head does with them (the fallback order) is in head.ts.
 */

export const TITLE_MAX = 70;
export const DESCRIPTION_MAX = 160;
export const TITLE_FORMAT_MAX = 80;

/** `{page}` is the item's name (or the page title); `{store}` is the store name. */
export const DEFAULT_TITLE_FORMAT = '{page} | {store}';

/** What social sites show best, and the size below which the owner is warned. */
export const SHARE_IMAGE_RECOMMENDED = { width: 1200, height: 630 } as const;
export const SHARE_IMAGE_MIN = { width: 600, height: 315 } as const;
export const FAVICON_MIN = { width: 48, height: 48 } as const;
/** ICO is listed because browsers take it, though the media library's upload rules decide what can be chosen. */
export const FAVICON_MIME_TYPES: readonly string[] = ['image/png', 'image/x-icon', 'image/vnd.microsoft.icon'];

export interface SeoSettings {
  /** '' = the store name. Used exactly as typed. */
  homeTitle: string;
  /** '' = a plain "Shop <store>." sentence. */
  homeDescription: string;
  /** Always a valid format (the default when unset). */
  titleFormat: string;
  /** Media library key, '' = none. */
  shareImageKey: string;
  /** Media library key, '' = the default icon. */
  faviconKey: string;
  /** Off adds noindex to every page, empties the sitemap and disallows everything in robots.txt. Default on. */
  indexing: boolean;
}

export const DEFAULT_SEO: SeoSettings = {
  homeTitle: '',
  homeDescription: '',
  titleFormat: DEFAULT_TITLE_FORMAT,
  shareImageKey: '',
  faviconKey: '',
  indexing: true,
};

/** An item's own overrides. Empty strings mean "fall back" (see head.ts). */
export interface ItemSeo {
  metaTitle: string;
  metaDescription: string;
  shareImageKey: string;
}

export const EMPTY_ITEM_SEO: ItemSeo = { metaTitle: '', metaDescription: '', shareImageKey: '' };

/** Media keys look like `media/<20 hex>.png`. Anything outside this shape is never stored or looked up. */
const IMAGE_KEY = /^[a-z0-9][a-z0-9/_.-]{0,199}$/i;
export const isImageKey = (value: string): boolean => IMAGE_KEY.test(value) && !value.includes('..');

// ── title format ───────────────────────────────────────────────────────────────────────────────────────────────

/** null = acceptable. An empty format is acceptable: it means "use the default". */
export function titleFormatError(format: string): string | null {
  if (format === '') return null;
  if (format.length > TITLE_FORMAT_MAX) return `Keep the format to ${TITLE_FORMAT_MAX} characters.`;
  const unknown = [...format.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).filter((name) => name !== 'page' && name !== 'store');
  if (unknown.length > 0) return `Unknown placeholder {${unknown[0]}}. Use {page} and {store}.`;
  if (!format.includes('{page}')) return 'The format needs {page}, which is replaced by the page name.';
  return null;
}

/** `{page} | {store}` + ("Blue Mug", "Acme") -> "Blue Mug | Acme". One pass, so a name can never be re-expanded. */
export function formatTitle(format: string, page: string, store: string): string {
  const pattern = titleFormatError(format) === null && format !== '' ? format : DEFAULT_TITLE_FORMAT;
  let out = pattern.replace(/\{(page|store)\}/g, (_match, name: string) => (name === 'page' ? page : store)).replace(/\s+/g, ' ').trim();
  // A blank name must not leave its separator behind ("Blue Mug |", "| Acme"). Only when a part is blank: a deliberate
  // format around real names is left exactly as typed.
  if (page.trim() === '' || store.trim() === '') out = out.replace(/^[\s|\-–—·:,/]+|[\s|\-–—·:,/]+$/g, '');
  return out === '' ? page.trim() || store.trim() : out;
}

/** The description a page falls back to when nothing else is set. A blank store name gets a sentence with no dangling "Shop .". */
export function defaultSiteDescription(storeName: string): string {
  const name = storeName.trim();
  return name === '' ? 'Browse our products.' : `Shop ${name}.`;
}

/** Plain text, one line, at most `max` characters, cut on a word boundary with an ellipsis. */
export function clampText(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

// ── persistence shape (store level) ────────────────────────────────────────────────────────────────────────────

/** Rows -> settings. Anything that fails validation is dropped, so a corrupt row degrades to the default. */
export function parseSeoSettings(map: ReadonlyMap<string, string>): SeoSettings {
  const format = map.get('seo_title_format') ?? '';
  const key = (name: string) => {
    const value = map.get(name) ?? '';
    return isImageKey(value) ? value : '';
  };
  return {
    homeTitle: (map.get('seo_home_title') ?? '').slice(0, TITLE_MAX),
    homeDescription: (map.get('seo_home_description') ?? '').slice(0, DESCRIPTION_MAX),
    titleFormat: format !== '' && titleFormatError(format) === null ? format : DEFAULT_TITLE_FORMAT,
    shareImageKey: key('seo_share_image'),
    faviconKey: key('seo_favicon'),
    indexing: map.get('seo_indexing') !== '0',
  };
}

/** Settings -> [key, value] writes. null deletes the row, so defaults are stored by absence. */
export function seoRows(seo: SeoSettings): Array<[string, string | null]> {
  const orNull = (v: string) => (v === '' ? null : v);
  return [
    ['seo_home_title', orNull(seo.homeTitle)],
    ['seo_home_description', orNull(seo.homeDescription)],
    ['seo_title_format', seo.titleFormat === DEFAULT_TITLE_FORMAT ? null : seo.titleFormat],
    ['seo_share_image', orNull(seo.shareImageKey)],
    ['seo_favicon', orNull(seo.faviconKey)],
    ['seo_indexing', seo.indexing ? null : '0'],
  ];
}

// ── form validation ────────────────────────────────────────────────────────────────────────────────────────────

export type SeoField = 'homeTitle' | 'homeDescription' | 'titleFormat' | 'shareImage' | 'favicon';
export type SeoErrors = Partial<Record<SeoField, string>>;
export type FormInput = Record<string, string | undefined | null>;
export type SeoValidation = { ok: true; value: SeoSettings } | { ok: false; errors: SeoErrors };

/**
 * Raw form fields -> settings, or every problem at once (the page re-renders the form with what was typed). Length
 * limits are enforced here, on the server, whatever the browser's maxlength allowed. That an image is really in THIS
 * store's media library is checked separately (store.ts), because it needs the database.
 */
export function validateSeoForm(input: FormInput): SeoValidation {
  const get = (key: string) => (input[key] ?? '').toString().trim();
  const errors: SeoErrors = {};

  const homeTitle = get('home_title');
  if (homeTitle.length > TITLE_MAX) errors.homeTitle = `Keep the title to ${TITLE_MAX} characters (it is ${homeTitle.length}).`;
  const homeDescription = get('home_description');
  if (homeDescription.length > DESCRIPTION_MAX) {
    errors.homeDescription = `Keep the description to ${DESCRIPTION_MAX} characters (it is ${homeDescription.length}).`;
  }

  const format = get('title_format');
  const formatProblem = titleFormatError(format);
  if (formatProblem) errors.titleFormat = formatProblem;

  const image = (name: string, field: 'shareImage' | 'favicon'): string => {
    const value = get(name);
    if (value !== '' && !isImageKey(value)) {
      errors[field] = 'Choose an image from your media library.';
      return '';
    }
    return value;
  };
  const shareImageKey = image('share_image', 'shareImage');
  const faviconKey = image('favicon', 'favicon');

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      homeTitle,
      homeDescription,
      titleFormat: format === '' ? DEFAULT_TITLE_FORMAT : format,
      shareImageKey,
      faviconKey,
      // A checkbox: present = on. Absent from a form that was posted without it = off.
      indexing: get('indexing') === '1',
    },
  };
}

// ── item level ─────────────────────────────────────────────────────────────────────────────────────────────────

export type ItemSeoField = 'title' | 'description' | 'image';
export type ItemSeoErrors = Partial<Record<ItemSeoField, string>>;
export type ItemSeoValidation = { ok: true; value: ItemSeo } | { ok: false; errors: ItemSeoErrors; values: Record<string, string> };

/** The form fields an item's SEO block posts. */
export const ITEM_SEO_FIELDS = { title: 'seo_title', description: 'seo_description', image: 'seo_image' } as const;

/** Read a product, category or page form's SEO block. Length limits are enforced here as well as in the browser. */
export function parseItemSeo(input: FormInput): ItemSeoValidation {
  const get = (key: string) => (input[key] ?? '').toString().trim();
  const values = {
    [ITEM_SEO_FIELDS.title]: get(ITEM_SEO_FIELDS.title),
    [ITEM_SEO_FIELDS.description]: get(ITEM_SEO_FIELDS.description),
    [ITEM_SEO_FIELDS.image]: get(ITEM_SEO_FIELDS.image),
  };
  const errors: ItemSeoErrors = {};
  const title = values[ITEM_SEO_FIELDS.title];
  const description = values[ITEM_SEO_FIELDS.description];
  const image = values[ITEM_SEO_FIELDS.image];
  if (title.length > TITLE_MAX) errors.title = `Keep the meta title to ${TITLE_MAX} characters (it is ${title.length}).`;
  if (description.length > DESCRIPTION_MAX) {
    errors.description = `Keep the meta description to ${DESCRIPTION_MAX} characters (it is ${description.length}).`;
  }
  if (image !== '' && !isImageKey(image)) errors.image = 'Choose an image from your media library.';
  if (Object.keys(errors).length > 0) return { ok: false, errors, values };
  return { ok: true, value: { metaTitle: title, metaDescription: description, shareImageKey: image } };
}

// ── image warnings (never block saving) ────────────────────────────────────────────────────────────────────────

export interface Dimensions {
  width: number | null;
  height: number | null;
}

const known = (d: Dimensions | null | undefined): d is { width: number; height: number } => !!d && !!d.width && !!d.height;

/** Warnings for a share image: below the minimum social sites accept comfortably. Dimensions unknown = no warning. */
export function shareImageWarnings(d: Dimensions | null | undefined): string[] {
  if (!known(d)) return [];
  if (d.width < SHARE_IMAGE_MIN.width || d.height < SHARE_IMAGE_MIN.height) {
    return [
      `This image is ${d.width}×${d.height}, smaller than ${SHARE_IMAGE_MIN.width}×${SHARE_IMAGE_MIN.height}. Social sites may crop it or not show it. Use ${SHARE_IMAGE_RECOMMENDED.width}×${SHARE_IMAGE_RECOMMENDED.height}.`,
    ];
  }
  return [];
}

/** Warnings for a favicon: not square, or smaller than browsers draw it. Dimensions unknown = no warning. */
export function faviconWarnings(d: Dimensions | null | undefined): string[] {
  if (!known(d)) return [];
  const out: string[] = [];
  if (d.width !== d.height) out.push(`This image is ${d.width}×${d.height}, not square. Browsers will squash it.`);
  if (d.width < FAVICON_MIN.width || d.height < FAVICON_MIN.height) {
    out.push(`This image is ${d.width}×${d.height}, smaller than ${FAVICON_MIN.width}×${FAVICON_MIN.height}. It will look blurry.`);
  }
  return out;
}

/** A favicon must be a PNG or an ICO. null = acceptable. */
export function faviconTypeError(mimeType: string | null | undefined): string | null {
  return mimeType && FAVICON_MIME_TYPES.includes(mimeType.toLowerCase()) ? null : 'A favicon must be a PNG or ICO file.';
}

/** The `type` attribute for a favicon <link>, from the stored file's extension. Unknown = no attribute. */
export function iconMimeType(imageKey: string): string | null {
  const ext = imageKey.split('.').pop()?.toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'ico') return 'image/x-icon';
  return null;
}

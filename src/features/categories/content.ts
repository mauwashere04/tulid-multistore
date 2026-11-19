import { hrefError } from '../announcement/announcement';
import { clampText, DESCRIPTION_MAX, isImageKey } from '../seo/seo';

/**
 * A category's image and description (Admin -> a category; migration 0007). Pure: no database, no runtime bindings
 * (AGENTS invariant 8), and no DOM, so one set of rules runs on the server, in the admin editor's script and in tests.
 *
 * The description is HTML, but never HTML the owner (or anything else) wrote: `sanitizeDescription` reads its input as
 * tokens and REBUILDS the markup from a short whitelist, so nothing is passed through. Only these come out:
 * paragraphs, line breaks, bold, italic, links and bullet lists. Everything else is dropped, and the dangerous elements
 * (script, style, iframe, object, embed, svg, ...) are dropped WITH their content. A link survives only with an http(s)
 * or same-site "/path" address, the same rule the announcement bar uses (`hrefError`). It runs when the description is
 * saved and again when it is shown, so a row written by some other route is still safe to render.
 */

/** Stored (cleaned) description, in characters of HTML. The counter in the editor shows the same number. */
export const DESCRIPTION_LIMIT = 2000;
/** What the cleaner will read at all. A bound on work, not a limit the owner is told about. */
export const DESCRIPTION_INPUT_LIMIT = 10000;
export const IMAGE_ALT_MAX = 125;

/** Sizes the editor recommends, and the width under which it warns. */
export const BANNER_RECOMMENDED = { width: 1600, height: 600 } as const;
export const TILE_RECOMMENDED = { width: 800, height: 800 } as const;
export const IMAGE_MIN_WIDTH = 600;

/** The look of a description's markup, shared by the storefront and the admin preview so they cannot drift. */
export const DESCRIPTION_CLASS = 'space-y-3 text-sm leading-relaxed [&_a]:underline [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-5';

/** Where a banner is drawn when the media row has no dimensions (rows from before migration 0029). */
export const BANNER_FALLBACK_SIZE = BANNER_RECOMMENDED;

/** The names the category form posts. Prefixed so they can never collide with the host form's own fields. */
export const CONTENT_FIELDS = {
  image: 'cat_image',
  alt: 'cat_image_alt',
  description: 'cat_description',
  banner: 'cat_show_banner',
} as const;

const NOT_IN_LIBRARY = 'That image is not in your media library. Choose one from it.';

// ── the cleaner ────────────────────────────────────────────────────────────────────────────────────────────────

interface Run {
  text: string;
  bold: boolean;
  italic: boolean;
  href: string | null;
  br?: boolean;
}

type Block = { kind: 'p'; runs: Run[] } | { kind: 'ul'; items: Run[][] };

export interface SanitizedDescription {
  /** The cleaned markup: only p, br, strong, em, a (href, rel, target) and ul/li. '' when nothing is left. */
  html: string;
  /** The same content as one line of plain text. */
  text: string;
  /** Paragraphs plus list items. */
  blocks: number;
}

/** Elements removed together with everything inside them. */
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'applet', 'svg', 'math', 'template', 'noscript', 'head', 'title',
  'textarea', 'select', 'option', 'frame', 'frameset', 'noembed', 'noframes', 'xmp', 'plaintext', 'audio', 'video',
  'canvas',
]);

/** Of those, the ones that never have content or a closing tag: only the tag itself is dropped, not what follows. */
const VOID_DROPPED = new Set(['embed', 'frame']);

/** Elements that end a paragraph. Their own tags are dropped; their text stays. */
const BLOCK_TAGS =
  /^(?:p|div|section|article|header|footer|main|aside|nav|h[1-6]|blockquote|pre|hr|table|thead|tbody|tfoot|tr|td|th|caption|dl|dt|dd|figure|figcaption|address|fieldset|details|summary|center)$/;

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});?/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
      return valid ? String.fromCodePoint(code) : '';
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const isLetter = (code: number): boolean => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const isNameChar = (code: number): boolean => isLetter(code) || (code >= 48 && code <= 57) || code === 58 || code === 45;

interface Tag {
  end: number;
  closing: boolean;
  name: string;
  attrs: string;
}

/** The tag that starts at `start` (a "<"), or null when it is not one (a stray "<" is just text). Linear in its length. */
function readTag(source: string, start: number): Tag | null {
  let i = start + 1;
  const closing = source[i] === '/';
  if (closing) i += 1;
  const nameStart = i;
  if (!isLetter(source.charCodeAt(i))) return null;
  while (i < source.length && isNameChar(source.charCodeAt(i))) i += 1;
  const name = source.slice(nameStart, i).toLowerCase();
  const attrStart = i;
  let quote = '';
  for (; i < source.length; i += 1) {
    const c = source[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      return { end: i + 1, closing, name, attrs: source.slice(attrStart, i) };
    }
  }
  return null;
}

const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** The first href of a tag, entities decoded (so "&#106;avascript:" is seen as what a browser would see). */
function hrefOf(attrs: string): string | null {
  for (const match of attrs.matchAll(ATTRIBUTE)) {
    if (match[1].toLowerCase() === 'href') return decodeEntities(match[2] ?? match[3] ?? match[4] ?? '').replace(CONTROL_CHARS, '').trim();
  }
  return null;
}

/** A link target that may be rendered: a "/path" on this site or an http(s) URL. Nothing else ever becomes an href. */
export function safeLinkHref(href: string): string | null {
  const value = href.trim();
  return value !== '' && hrefError(value) === null ? value : null;
}

const hasText = (runs: Run[]): boolean => runs.some((run) => !run.br && run.text.trim() !== '');

/** Trim a paragraph or item: no leading/trailing space or line breaks, no doubled spaces across runs. [] when empty. */
function tidy(runs: Run[]): Run[] {
  if (!hasText(runs)) return [];
  const out: Run[] = [];
  let atStart = true;
  let lastWasSpace = false;
  for (const run of runs) {
    if (run.br) {
      if (!atStart && out[out.length - 1]?.br !== true) out.push(run);
      lastWasSpace = true;
      continue;
    }
    let text = run.text;
    if (atStart || lastWasSpace) text = text.replace(/^ +/, '');
    if (text === '') continue;
    atStart = false;
    lastWasSpace = text.endsWith(' ');
    const previous = out[out.length - 1];
    if (previous && !previous.br && previous.bold === run.bold && previous.italic === run.italic && previous.href === run.href) {
      previous.text += text;
    } else {
      out.push({ ...run, text });
    }
  }
  while (out.length > 0 && (out[out.length - 1].br || out[out.length - 1].text.trim() === '')) out.pop();
  if (out.length > 0 && !out[out.length - 1].br) out[out.length - 1].text = out[out.length - 1].text.replace(/ +$/, '');
  return out;
}

function renderRuns(runs: Run[]): string {
  let html = '';
  let i = 0;
  while (i < runs.length) {
    if (runs[i].br) {
      html += '<br>';
      i += 1;
      continue;
    }
    const href = runs[i].href;
    let inner = '';
    let j = i;
    while (j < runs.length && !runs[j].br && runs[j].href === href) {
      let piece = escapeText(runs[j].text);
      if (runs[j].italic) piece = `<em>${piece}</em>`;
      if (runs[j].bold) piece = `<strong>${piece}</strong>`;
      inner += piece;
      j += 1;
    }
    html += href
      ? `<a href="${escapeAttr(href)}" rel="noopener noreferrer"${/^https?:/i.test(href) ? ' target="_blank"' : ''}>${inner}</a>`
      : inner;
    i = j;
  }
  return html;
}

const runsText = (runs: Run[]): string => runs.map((run) => (run.br ? ' ' : run.text)).join('');

/**
 * Clean a description. Safe for any input: it never throws, never returns anything outside the whitelist, and reads at
 * most DESCRIPTION_INPUT_LIMIT characters.
 */
export function sanitizeDescription(input: string): SanitizedDescription {
  const source = String(input ?? '').slice(0, DESCRIPTION_INPUT_LIMIT);

  const blocks: Block[] = [];
  let current: Run[] = [];
  let items: Run[][] = [];
  let listDepth = 0;
  let bold = 0;
  let italic = 0;
  let link: string | null = null;
  let skip: { name: string; depth: number } | null = null;

  const endParagraph = () => {
    const runs = tidy(current);
    current = [];
    if (runs.length > 0) blocks.push({ kind: 'p', runs });
  };
  const endItem = () => {
    const runs = tidy(current);
    current = [];
    if (runs.length > 0) items.push(runs);
  };
  const endList = () => {
    endItem();
    if (items.length > 0) blocks.push({ kind: 'ul', items });
    items = [];
    listDepth = 0;
  };
  const addText = (text: string) => {
    if (text !== '') current.push({ text, bold: bold > 0, italic: italic > 0, href: link });
  };
  const onText = (raw: string) => {
    const text = decodeEntities(raw).replace(CONTROL_CHARS, '').replace(/\r\n?/g, '\n');
    // A blank line is a paragraph break; a single newline is a space (as in HTML).
    const pieces = text.split(/\n\s*\n/);
    pieces.forEach((piece, index) => {
      if (index > 0) {
        if (listDepth === 0) endParagraph();
        else addText(' ');
      }
      addText(piece.replace(/\s+/g, ' '));
    });
  };

  const onTag = (tag: Tag) => {
    const { name, closing } = tag;
    if (skip) {
      if (name === skip.name) skip.depth += closing ? -1 : 1;
      if (skip.depth <= 0) skip = null;
      return;
    }
    if (DROP_WITH_CONTENT.has(name)) {
      if (!closing && !VOID_DROPPED.has(name)) skip = { name, depth: 1 };
      return;
    }
    switch (name) {
      case 'br': {
        const last = current[current.length - 1];
        if (!hasText(current)) break;
        if (last?.br) {
          if (listDepth === 0) {
            current.pop();
            endParagraph();
          }
        } else {
          current.push({ text: '', bold: false, italic: false, href: null, br: true });
        }
        break;
      }
      case 'strong':
      case 'b':
        bold = closing ? Math.max(0, bold - 1) : bold + 1;
        break;
      case 'em':
      case 'i':
        italic = closing ? Math.max(0, italic - 1) : italic + 1;
        break;
      case 'a':
        link = closing ? null : safeLinkHref(hrefOf(tag.attrs) ?? '');
        break;
      case 'ul':
      case 'ol':
        if (!closing) {
          if (listDepth === 0) endParagraph();
          else endItem();
          listDepth += 1;
        } else if (listDepth > 0) {
          if (listDepth === 1) endList();
          else {
            endItem();
            listDepth -= 1;
          }
        }
        break;
      case 'li':
        if (listDepth > 0) endItem();
        else endParagraph();
        break;
      default:
        if (BLOCK_TAGS.test(name)) {
          if (listDepth > 0) addText(' ');
          else endParagraph();
        }
    }
  };

  let i = 0;
  while (i < source.length) {
    const lt = source.indexOf('<', i);
    if (lt === -1) {
      if (!skip) onText(source.slice(i));
      break;
    }
    if (lt > i && !skip) onText(source.slice(i, lt));
    if (source.startsWith('<!--', lt)) {
      const close = source.indexOf('-->', lt + 4);
      i = close === -1 ? source.length : close + 3;
      continue;
    }
    if (source[lt + 1] === '!' || source[lt + 1] === '?') {
      // A doctype, a processing instruction or "<![CDATA[": markup that is never content.
      const close = source.indexOf('>', lt + 2);
      i = close === -1 ? source.length : close + 1;
      continue;
    }
    const tag = readTag(source, lt);
    if (!tag) {
      // Not a tag ("a < b", or a tag that never ends): the "<" is plain text, shown as typed.
      if (!skip) addText('<');
      i = lt + 1;
      continue;
    }
    onTag(tag);
    i = tag.end;
  }
  if (listDepth > 0) endList();
  else endParagraph();

  const html = blocks
    .map((block) =>
      block.kind === 'p'
        ? `<p>${renderRuns(block.runs)}</p>`
        : `<ul>${block.items.map((item) => `<li>${renderRuns(item)}</li>`).join('')}</ul>`,
    )
    .join('');
  const text = blocks
    .flatMap((block) => (block.kind === 'p' ? [runsText(block.runs)] : block.items.map(runsText)))
    .join(' ');
  const count = blocks.reduce((sum, block) => sum + (block.kind === 'p' ? 1 : block.items.length), 0);
  return { html, text, blocks: count };
}

/** A description as one line of plain text, for the meta description and the admin preview. */
export function descriptionPlainText(html: string): string {
  return sanitizeDescription(html).text;
}

/** The meta description a category's description gives: plain text, at most 160 characters. '' when there is none. */
export function descriptionMetaText(html: string): string {
  return clampText(descriptionPlainText(html), DESCRIPTION_MAX);
}

/** The alt text to show: what the owner wrote, else the category's name. */
export function effectiveAlt(alt: string | null | undefined, name: string): string {
  const own = (alt ?? '').replace(/\s+/g, ' ').trim();
  return own === '' ? name : own;
}

/** A category tile's picture: the category's own image when set, else the first product's (today's behaviour). */
export function categoryTileImageKey(
  category: { image_key?: string | null },
  firstProductImageKey: string | null | undefined,
): string | null {
  return category.image_key || firstProductImageKey || null;
}

/** Warnings (never errors) for the chosen image: the owner may know better. */
export function categoryImageWarnings(size: { width: number | null; height: number | null } | null): string[] {
  if (!size?.width) return [];
  return size.width < IMAGE_MIN_WIDTH
    ? [`This image is ${size.width} pixels wide, narrower than ${IMAGE_MIN_WIDTH}. It may look blurry on the category page.`]
    : [];
}

// ── validation ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A category's content as stored. */
export interface CategoryContent {
  /** A media library key, '' = no image. */
  imageKey: string;
  /** '' = use the category's name. */
  imageAlt: string;
  /** Cleaned HTML (see sanitizeDescription), '' = none. */
  description: string;
  showBanner: boolean;
}

export type CategoryContentField = 'image' | 'imageAlt' | 'description';
export type CategoryContentErrors = Partial<Record<CategoryContentField, string>>;

export interface CategoryContentInput {
  image?: string | null;
  alt?: string | null;
  description?: string | null;
  /** A checkbox: present ("on") means yes. */
  showBanner?: string | boolean | null;
}

/** What the form shows again after a refused save. */
export interface CategoryContentValues {
  image: string;
  alt: string;
  description: string;
  banner: boolean;
}

export type CategoryContentResult =
  | { ok: true; value: CategoryContent; values: CategoryContentValues }
  | { ok: false; errors: CategoryContentErrors; values: CategoryContentValues };

export const EMPTY_CATEGORY_CONTENT: CategoryContent = { imageKey: '', imageAlt: '', description: '', showBanner: true };

const isOn = (value: string | boolean | null | undefined): boolean =>
  value === true || (typeof value === 'string' && ['on', '1', 'true', 'yes'].includes(value.toLowerCase()));

/**
 * Raw form fields -> a value to store, or every problem at once. Whether the image is really in THIS store's library is
 * a database question and is answered by store.ts; here the key must only be shaped like a media key.
 */
export function parseCategoryContent(input: CategoryContentInput): CategoryContentResult {
  const image = (input.image ?? '').trim();
  const alt = (input.alt ?? '').replace(/\s+/g, ' ').trim();
  const rawDescription = input.description ?? '';
  const banner = isOn(input.showBanner);
  const errors: CategoryContentErrors = {};

  if (image !== '' && !isImageKey(image)) errors.image = NOT_IN_LIBRARY;
  if (alt.length > IMAGE_ALT_MAX) errors.imageAlt = `Alt text can be up to ${IMAGE_ALT_MAX} characters. This is ${alt.length}.`;

  const cleaned = sanitizeDescription(rawDescription);
  if (rawDescription.length > DESCRIPTION_INPUT_LIMIT) {
    errors.description = `That is too long to read. Keep the description to ${DESCRIPTION_LIMIT} characters.`;
  } else if (cleaned.html.length > DESCRIPTION_LIMIT) {
    errors.description = `The description can be up to ${DESCRIPTION_LIMIT} characters, counting formatting. This is ${cleaned.html.length}.`;
  }

  const values: CategoryContentValues = { image, alt, description: cleaned.html, banner };
  if (Object.keys(errors).length > 0) return { ok: false, errors, values };
  return { ok: true, value: { imageKey: image, imageAlt: alt, description: cleaned.html, showBanner: banner }, values };
}

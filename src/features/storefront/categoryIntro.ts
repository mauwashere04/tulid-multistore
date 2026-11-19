import { BANNER_FALLBACK_SIZE, descriptionMetaText, effectiveAlt, sanitizeDescription } from '../categories/content';
import { mediaUrl } from '../media/url';
import { buildStorefrontImage, type StorefrontImageOptions } from './productCard';
import type { StorefrontCategoryIntro } from './models';

/**
 * Builds the model of a category's banner and description (controls/CategoryIntro.astro). Pure: no D1, no R2, no request
 * context. Every decision a template must not make is made here: whether the banner shows at all, the alt text, the image
 * URLs and sizes, the cleaning of the description and whether it is long enough to collapse.
 */

/** A description of more characters than this, or of this many paragraphs and list items, may need the collapse. */
export const COLLAPSE_MIN_CHARS = 140;
export const COLLAPSE_MIN_BLOCKS = 3;

/** The banner spans the page, up to the content width. */
const BANNER_SIZES = '(min-width: 1024px) 1024px, 100vw';

export interface CategoryIntroInput {
  name: string;
  /** The media key, or null for none. Pass null when the file is no longer in the library. */
  imageKey: string | null | undefined;
  imageAlt: string | null | undefined;
  /** The stored description (cleaned again here, so a row written another way is still safe). */
  description: string | null | undefined;
  /** The banner switch. Off keeps the image for tiles and sharing only. */
  showBanner: boolean;
  /** The media row's pixel size; null for rows from before migration 0029. */
  width: number | null | undefined;
  height: number | null | undefined;
}

export interface CategoryIntroOptions extends Pick<StorefrontImageOptions, 'baseUrl' | 'delivery'> {
  /**
   * Set when the banner is not in the first screen. The banner sits right under the title, so it normally is, and it is
   * then fetched first (it is the page's likely largest image). Only a banner below the fold is lazy.
   */
  belowFold?: boolean;
}

/**
 * What a category page hands the head as its own description and image, i.e. the two fallbacks that sit right after the
 * category's own meta description and share image (features/seo/head.ts decides the whole order):
 *   description: the category's description as plain text, at most 160 characters;
 *   image: the category's image, as a root-relative or absolute URL.
 * Each is undefined when the category has none, so the head falls through to the store's.
 */
export function categorySeoFallbacks(input: {
  description: string | null | undefined;
  imageKey: string | null | undefined;
  baseUrl?: string;
}): { description: string | undefined; image: string | undefined } {
  return {
    description: descriptionMetaText(input.description ?? '') || undefined,
    image: input.imageKey ? mediaUrl(input.imageKey, input.baseUrl ?? '') : undefined,
  };
}

export function buildCategoryIntro(
  input: CategoryIntroInput,
  options: CategoryIntroOptions = {},
): StorefrontCategoryIntro | null {
  const description = sanitizeDescription(input.description ?? '');

  let banner: StorefrontCategoryIntro['banner'] = null;
  if (input.imageKey && input.showBanner) {
    const known = Boolean(input.width && input.height && input.width > 0 && input.height > 0);
    banner = {
      image: buildStorefrontImage(input.imageKey, effectiveAlt(input.imageAlt, input.name), {
        baseUrl: options.baseUrl,
        delivery: options.delivery,
        sizes: BANNER_SIZES,
        priority: !options.belowFold,
      }),
      width: known ? (input.width as number) : BANNER_FALLBACK_SIZE.width,
      height: known ? (input.height as number) : BANNER_FALLBACK_SIZE.height,
      fixedRatio: !known,
    };
  }

  if (!banner && description.html === '') return null;
  return {
    banner,
    descriptionHtml: description.html,
    collapsible:
      description.html !== '' && (description.text.length > COLLAPSE_MIN_CHARS || description.blocks >= COLLAPSE_MIN_BLOCKS),
  };
}

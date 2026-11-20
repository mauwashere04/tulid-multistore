import { descriptionPlainText, effectiveAlt } from '../categories/content';
import { buildStorefrontImage, type StorefrontImageOptions } from './productCard';
import type { StorefrontCategoryTile } from './models';

/**
 * A category tile (controls/CategoryTile.astro): the category's own image filling the tile, its name, and its description
 * as plain text clamped to two lines. Pure: no D1, no request context, so the fallbacks are unit-tested.
 *
 *   image        the category's image (Admin -> a category -> Image & description) when its file is still in the library;
 *                otherwise no image at all, and the tile is a plain bordered box with the name (no broken <img>, no
 *                placeholder picture);
 *   description  the stored HTML flattened to text (links and lists become words), or nothing: an empty description renders
 *                no paragraph, so there is no blank gap or stray punctuation.
 */

export interface CategoryTileInput {
  name: string;
  slug: string;
  /** The media key, or null for none. Pass null when the file is no longer in the library. */
  imageKey: string | null | undefined;
  imageAlt: string | null | undefined;
  description: string | null | undefined;
}

export type CategoryTileModel = StorefrontCategoryTile;

export function buildCategoryTile(
  input: CategoryTileInput,
  options: Pick<StorefrontImageOptions, 'baseUrl' | 'delivery'> & { href: string; sizes?: string },
): CategoryTileModel {
  const name = input.name.trim() || 'Category';
  return {
    href: options.href,
    name,
    image: input.imageKey
      ? buildStorefrontImage(input.imageKey, effectiveAlt(input.imageAlt, name), {
          baseUrl: options.baseUrl,
          delivery: options.delivery,
          sizes: options.sizes ?? '(min-width: 1024px) 352px, calc(50vw - 36px)',
          priority: false,
        })
      : null,
    description: descriptionPlainText(input.description ?? ''),
  };
}

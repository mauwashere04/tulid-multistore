import type { Product } from '../products/db';
import { productImageSources, type ImageDelivery } from '../products/image';
import { requirePublicId } from '../catalog/serialize';
import { stockState } from '../products/stock';
import { formatMoney } from '../../money';
import type { ProductCardModel, StorefrontImage } from './models';
import type { CardExtras } from './cardExtras';

/**
 * Builders that turn authoritative product data into the presentation models
 * store-owned templates receive. Pure: no D1, no R2, no request context. Every
 * decision a template must not make — which delivery mode, which width ladder,
 * how money reads, whether the row is purchasable — is made here.
 */

export interface StorefrontImageOptions {
  /** config.images.baseUrl. Empty string keeps original `/images/...` delivery. */
  baseUrl?: string;
  /** The store's runtime image-delivery setting, already read from settings. */
  delivery?: ImageDelivery;
  /** Browser sizing hint for the slot this image occupies. */
  sizes?: string;
  /**
   * Marks the page's likely LCP image. Upstream owns this, not the template:
   * it selects the wider fallback candidate AND the eager/high-priority
   * attributes, and those two must never disagree. Carrying it on the resolved
   * image is what makes desync impossible.
   */
  priority?: boolean;
}

/**
 * Resolve an image key into final URLs. `usage` follows `priority` exactly as
 * ProductImage did — a priority image is the large one on the page, so it takes
 * the detail-sized fallback candidate.
 */
export function buildStorefrontImage(
  imageKey: string | null,
  alt: string,
  options: StorefrontImageOptions = {},
): StorefrontImage {
  const priority = options.priority ?? false;
  const sources = productImageSources(imageKey, {
    baseUrl: options.baseUrl,
    delivery: options.delivery,
    usage: priority ? 'detail' : 'card',
    sizes: options.sizes,
  });

  return {
    src: sources.src,
    ...(sources.srcset ? { srcset: sources.srcset } : {}),
    ...(sources.sizes ? { sizes: sources.sizes } : {}),
    alt,
    priority,
  };
}

/**
 * The images a card may show, best first: the product's own image, then its gallery, each once. An empty or null key is
 * skipped, so a product whose first image is missing shows the next one instead of the placeholder.
 */
export function cardImageKeys(imageKey: string | null, galleryKeys: readonly string[] = []): string[] {
  const keys: string[] = [];
  for (const key of [imageKey, ...galleryKeys]) {
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/**
 * The price a card shows. A product whose variants cost different amounts reads "From <cheapest>"; one whose variants
 * all cost the same shows that price; a product with no variants shows its own. (The detail page already leads with
 * the cheapest variant, so the card and the page agree.)
 */
export function cardPriceLabel(
  productPriceCents: number,
  currency: string,
  priceRange?: CardExtras['priceRange'],
): string {
  if (!priceRange) return formatMoney(productPriceCents, currency);
  const label = formatMoney(priceRange.min, currency);
  return priceRange.min === priceRange.max ? label : `From ${label}`;
}

export interface ProductCardOptions extends StorefrontImageOptions {
  /**
   * Currency to format the price in. Required, not defaulted: a default would
   * either read the store config — making this builder binding-aware, which is
   * what it must not be — or silently format in the wrong currency. Loaders
   * pass the store's configured currency.
   */
  currency: string;
}

/**
 * A product row as a card. Throws on a row without a public ID, matching the
 * catalog serializers: that is a deploy-order bug, and failing loudly beats
 * rendering a numeric row ID into a public page.
 */
export function buildProductCard(
  product: Product,
  options: ProductCardOptions,
  extras?: CardExtras,
): ProductCardModel {
  const [firstKey = null, ...laterKeys] = cardImageKeys(product.image_key, extras?.galleryKeys);
  const image = buildStorefrontImage(firstKey, product.name, options);
  // Later gallery images, for the browser to try when the first one fails to load (a 404 cannot be known server-side).
  const fallbacks = laterKeys.map(
    (key) => buildStorefrontImage(key, product.name, { ...options, priority: false, delivery: undefined }).src,
  );
  return {
    id: requirePublicId(product.public_id, product.id, 'product'),
    name: product.name,
    href: `/products/${product.slug}`,
    image: fallbacks.length > 0 ? { ...image, fallbacks } : image,
    // The store's currency, not the row's: a product row can carry a legacy
    // currency, and the catalog has always displayed one consistent currency.
    formattedPrice: cardPriceLabel(product.price_cents, options.currency, extras?.priceRange),
    // Availability only — never the count. `stockState` is the authoritative
    // classification; re-deriving `stock > 0` here would fork that rule.
    inStock: stockState(product.stock) !== 'out',
  };
}

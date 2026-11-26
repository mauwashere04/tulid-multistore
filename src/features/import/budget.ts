/**
 * Per-request budget for the chunked Shopify imports.
 * Workers Free allows 50 D1 queries and 50 external subrequests per request; 10 of each are left for the /op page's own
 * session and store lookups.
 */
export const REQUEST_BUDGET = { queries: 40, fetches: 40 } as const;

export interface Cost {
  queries: number;
  fetches: number;
}

/** What one request covered, in cursor units; `to` is exclusive. */
export interface ImportRange {
  from: number;
  to: number;
  total: number;
}

// Every statement inside a db.batch counts as one query. Counts follow the normal path (no public-id collision retry).

/** Blog, fixed per request: the feed fetch. */
export const BLOG_FEED_FETCHES = 1;
/** Blog, per entry: getPostBySlug + createDraftPost + getPostBySlug + savePost (findMediaByKeys + batch[DELETE post_media, INSERT post_media, UPDATE posts] + SELECT status). */
export const BLOG_POST_QUERIES = 8;
/** Blog, per allowed image: getMediaByKey + createMediaRecord (the download is one fetch). */
export const BLOG_IMAGE_QUERIES = 2;

/** Products phase, fixed per request: importedImageKeys + existing variant counts + applyShopifyImport's product and variant reads + productIdsBySlug. */
export const PRODUCT_PHASE_QUERIES = 5;
/** Products phase, per product: applyShopifyImport's PRODUCT_UPSERT (its variant statements are counted per variant). */
export const PRODUCT_UPSERT_QUERIES = 1;
/** Products phase, per variant in the CSV or already stored: VARIANT_INSERT / VARIANT_UPDATE / VARIANT_DEACTIVATE. */
export const PRODUCT_VARIANT_QUERIES = 1;
/** Products phase, per image still to copy: insertGalleryImage (the download is one fetch). */
export const PRODUCT_IMAGE_QUERIES = 1;

/** Links phase, fixed per request: collections.json (one fetch per collection's products.json is added on top). */
export const COLLECTIONS_INDEX_FETCHES = 1;
/** Links phase, fixed per request: productIdsBySlug + listCategories. */
export const LINK_PHASE_QUERIES = 2;
/** Links phase, per missing category: createCategory. */
export const CATEGORY_CREATE_QUERIES = 1;
/** Links phase, per product: categoriesForProduct + setProductCategories' DELETE (one INSERT per merged category on top). */
export const PRODUCT_LINK_QUERIES = 2;

/** Blog: the most allowed images one post can have and still fit a request on its own. */
export const BLOG_MAX_IMAGES_PER_POST = Math.min(
  Math.floor((REQUEST_BUDGET.queries - BLOG_POST_QUERIES) / BLOG_IMAGE_QUERIES),
  REQUEST_BUDGET.fetches - BLOG_FEED_FETCHES,
);
/** Links phase: the most collections one request can read (collections.json plus one products.json each). */
export const MAX_COLLECTIONS = REQUEST_BUDGET.fetches - COLLECTIONS_INDEX_FETCHES;

/** Tracks one request's spend. The first unit of a chunk is always taken, so every request makes progress. */
export class RequestBudget {
  private queries: number;
  private fetches: number;
  private units = 0;

  constructor(fixed: Cost) {
    this.queries = fixed.queries;
    this.fetches = fixed.fetches;
  }

  /** True when a unit of this cost still fits (always true for the chunk's first unit). */
  fits(cost: Cost): boolean {
    if (this.units === 0) return true;
    return this.queries + cost.queries <= REQUEST_BUDGET.queries && this.fetches + cost.fetches <= REQUEST_BUDGET.fetches;
  }

  /** Record a unit that was taken. */
  take(cost: Cost): void {
    this.spend(cost);
    this.units += 1;
  }

  /** Record spend that is not a unit (a fixed cost learned mid-request, or a read made before a unit was declined). */
  spend(cost: Cost): void {
    this.queries += cost.queries;
    this.fetches += cost.fetches;
  }
}

/** A start cursor from a form or option: an integer in [0, total], anything else is 0. */
export function startCursor(start: number | undefined, total: number): number {
  return start !== undefined && Number.isInteger(start) && start >= 0 && start <= total ? start : 0;
}

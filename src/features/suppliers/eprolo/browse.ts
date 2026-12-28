import type { EproloClient, EproloProduct } from './client';
import { decodeEntities } from './importer';

/**
 * Browsing and searching EPROLO from /app/products/eprolo. Pure apart from the client, which is a parameter.
 *
 * EPROLO's Open API has no keyword parameter. product_list.html (this account) filters by top-level category
 * (`wareTypeId`) itself; eprolo_product_list.html (the catalogue) takes only `page`. So a keyword, or a category on the
 * catalogue, is matched here against a window of SEARCH_WINDOW EPROLO pages, and "next page" moves to the next window.
 */
export type EproloSource = 'mine' | 'all';

/** product_list.html page size when just browsing. */
export const BROWSE_PAGE_SIZE = 20;
/** product_list.html page size when searching (EPROLO's maximum). */
export const SEARCH_PAGE_SIZE = 200;
/** EPROLO pages read per page of search results. */
export const SEARCH_WINDOW = 5;
export const MAX_PAGE = 500;
export const MAX_KEYWORD = 100;

export interface BrowseQuery {
  source: EproloSource;
  /** One-based page of results (a window of EPROLO pages when searching). */
  page: number;
  keyword: string;
  /** A top-level category id from product_type.html, or ''. */
  categoryId: string;
}

export interface BrowseResult {
  products: EproloProduct[];
  /** The next page of results, or null at the end. */
  nextPage: number | null;
  /** The EPROLO pages read, in EPROLO's own numbering (zero-based for 'mine', one-based for 'all'). */
  scanned: { from: number; to: number } | null;
  /** True when the results were filtered here rather than by EPROLO. */
  searched: boolean;
}

type Lister = Pick<EproloClient, 'searchProducts' | 'getAllProducts'>;

/** What EPROLO's "-1: No data" means for a product lookup, in the merchant's terms. */
export function notInAccountMessage(id: string): string {
  return (
    `EPROLO product ${id} is not in your EPROLO account. EPROLO only returns details for products in your account, ` +
    'so catalogue products have to be added to it first.'
  );
}

/** Reads ?source, ?page, ?q and ?category. Null when no source is chosen (nothing to browse). */
export function parseBrowseQuery(params: URLSearchParams): BrowseQuery | null {
  const raw = params.get('source');
  const source: EproloSource | null = raw === 'all' ? 'all' : raw === 'mine' ? 'mine' : null;
  if (!source) return null;
  const page = Math.max(1, Math.min(MAX_PAGE, Number.parseInt(params.get('page') ?? '1', 10) || 1));
  const keyword = (params.get('q') ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_KEYWORD);
  const category = (params.get('category') ?? '').trim();
  return { source, page, keyword, categoryId: /^\d{1,10}$/.test(category) ? category : '' };
}

/** The query string for one page of results, keeping the search. */
export function browseParams(q: BrowseQuery, page: number): URLSearchParams {
  const out = new URLSearchParams({ source: q.source });
  if (q.keyword) out.set('q', q.keyword);
  if (q.categoryId) out.set('category', q.categoryId);
  if (page > 1) out.set('page', String(page));
  return out;
}

function tokens(keyword: string): string[] {
  return decodeEntities(keyword).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
}

/** Every keyword word appears in the title, handle, product id or a variant SKU (case-insensitive). */
export function matchesKeyword(product: EproloProduct, keyword: string): boolean {
  const words = tokens(keyword);
  if (words.length === 0) return true;
  const haystack = [
    decodeEntities(product.title ?? ''),
    decodeEntities(product.handle ?? ''),
    product.id,
    ...product.variantlist.map((v) => v.sku ?? ''),
  ]
    .join(' ')
    .toLowerCase();
  return words.every((w) => haystack.includes(w));
}

/** EPROLO lists a product's top-level categories as ",24,19,". */
export function inCategory(product: EproloProduct, categoryId: string): boolean {
  if (!categoryId) return true;
  return `,${product.wareTypeId ?? ''},`.includes(`,${categoryId},`);
}

export async function browseEprolo(client: Lister, q: BrowseQuery): Promise<BrowseResult> {
  const wareTypeId = q.categoryId || undefined;

  if (q.source === 'mine' && !q.keyword) {
    const products = await client.searchProducts({ page_index: q.page - 1, page_size: BROWSE_PAGE_SIZE, wareTypeId });
    return {
      products,
      nextPage: products.length >= BROWSE_PAGE_SIZE && q.page < MAX_PAGE ? q.page + 1 : null,
      scanned: null,
      searched: false,
    };
  }
  if (q.source === 'all' && !q.keyword && !q.categoryId) {
    const products = await client.getAllProducts(q.page);
    return { products, nextPage: products.length > 0 && q.page < MAX_PAGE ? q.page + 1 : null, scanned: null, searched: false };
  }

  // Search: read one window of EPROLO pages in parallel, then filter.
  const first = q.source === 'mine' ? (q.page - 1) * SEARCH_WINDOW : (q.page - 1) * SEARCH_WINDOW + 1;
  const numbers = Array.from({ length: SEARCH_WINDOW }, (_, i) => first + i);
  const pages = await Promise.all(
    numbers.map((n) =>
      q.source === 'mine'
        ? client.searchProducts({ page_index: n, page_size: SEARCH_PAGE_SIZE, wareTypeId })
        : client.getAllProducts(n),
    ),
  );
  const found: EproloProduct[] = [];
  const seen = new Set<string>();
  let last = first - 1;
  let ended = false;
  for (const [i, list] of pages.entries()) {
    last = numbers[i]!;
    for (const p of list) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      // 'mine' was already filtered by category on EPROLO's side.
      if ((q.source === 'mine' || inCategory(p, q.categoryId)) && matchesKeyword(p, q.keyword)) found.push(p);
    }
    const short = q.source === 'mine' ? list.length < SEARCH_PAGE_SIZE : list.length === 0;
    if (short) {
      ended = true;
      break;
    }
  }
  return {
    products: found,
    nextPage: ended || q.page >= MAX_PAGE ? null : q.page + 1,
    scanned: { from: first, to: last },
    searched: true,
  };
}

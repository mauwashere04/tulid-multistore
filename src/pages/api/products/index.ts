import { tenantDb, currentTenant } from '../../../features/tenant/context';
import type { APIRoute } from 'astro';
import { listProducts, countProducts } from '../../../features/products/db';
import { categoriesForProducts } from '../../../features/categories/db';
import { getSearchProvider } from '../../../features/search';
import { toCatalogProduct } from '../../../features/catalog/serialize';
import { catalogJson, catalogPreflight } from '../../../features/catalog/http';
import { parseCatalogListQuery } from '../../../features/catalog/query';
import { getConfig } from '../../../config';
import { storeBasePath, storeOrigin } from '../../../features/tenant/storeUrl';
import { addCacheTags, productCacheTags } from '../../../features/cache/tags';

export const prerender = false;

export const OPTIONS: APIRoute = () => catalogPreflight();

/**
 * GET /api/products — machine-readable catalog for agents/tools.
 *   ?q=<query>      semantic/keyword search (uses the active search backend)
 *   ?limit=<1-100>  page size (default 24)
 *   ?offset=<n>     pagination offset
 * Returns active products only. Absolute image + product urls.
 */
export const GET: APIRoute = async ({ url }) => {
  const { query: q, limit, offset } = parseCatalogListQuery(url.searchParams);
  const origin = storeOrigin(currentTenant());
  const basePath = storeBasePath(currentTenant());

  let page;
  let total;
  if (q) {
    const result = await (await getSearchProvider()).search(q, { limit, offset });
    total = result.total;
    page = result.products;
  } else {
    page = await listProducts(tenantDb(), limit, offset);
    total = await countProducts(tenantDb());
  }

  const imageBaseUrl = getConfig().images.baseUrl;
  const categories = await categoriesForProducts(
    tenantDb(),
    page.map((p) => p.id),
  );
  const products = page.map((p) =>
    toCatalogProduct(
      p,
      (categories.get(p.id) ?? []).map((c) => c.name),
      origin,
      { imageBaseUrl, basePath },
    ),
  );

  const response = catalogJson({ products, total, limit, offset, query: q || null });
  addCacheTags(response.headers, productCacheTags(page.map((product) => product.public_id)));
  return response;
};

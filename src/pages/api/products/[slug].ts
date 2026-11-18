import { tenantDb, currentTenant } from '../../../features/tenant/context';
import type { APIRoute } from 'astro';
import { getProductBySlug } from '../../../features/products/db';
import { listVariants, listExtras } from '../../../features/products/variants';
import { categoriesForProduct } from '../../../features/categories/db';
import { toCatalogProduct } from '../../../features/catalog/serialize';
import { catalogJson, catalogPreflight } from '../../../features/catalog/http';
import { getConfig } from '../../../config';
import { storeBasePath, storeOrigin } from '../../../features/tenant/storeUrl';
import { addCacheTags, productCacheTags } from '../../../features/cache/tags';

export const prerender = false;

export const OPTIONS: APIRoute = () => catalogPreflight();

/** GET /api/products/:slug — one product as catalog JSON (with variants + extras).
    404 if missing/inactive. */
export const GET: APIRoute = async ({ params }) => {
  const product = params.slug ? await getProductBySlug(tenantDb(), params.slug) : null;
  if (!product || product.active !== 1) {
    return catalogJson({ error: 'Product not found' }, 404);
  }
  const [cats, variants, extras] = await Promise.all([
    categoriesForProduct(tenantDb(), product.id),
    listVariants(tenantDb(), product.id),
    listExtras(tenantDb(), product.id),
  ]);
  const response = catalogJson(
    toCatalogProduct(
      product,
      cats.map((c) => c.name),
      storeOrigin(currentTenant()),
      {
        variants,
        extras,
        imageBaseUrl: getConfig().images.baseUrl,
        basePath: storeBasePath(currentTenant()),
      },
    ),
  );
  addCacheTags(response.headers, productCacheTags([product.public_id]));
  return response;
};

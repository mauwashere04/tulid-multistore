import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { parsePublicId } from '../../../features/ids/publicId';
import { getProductByPublicId } from '../../../features/products/db';
import { purgeProductCache } from '../../../features/cache/purge';
import { audit } from '../../../features/auth/audit';
import { adminPath } from '../../../config/addressing';

export const prerender = false;

// POST /app/api/stock: set the units on hand for one product. The only product write a staff user may make;
// the gate (src/middleware.ts, capability 'stock') admits staff, owner and platform. Audited with before/after.
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const form = await request.formData();
  const fail = (msg: string) => redirect(adminPath(`/stock?error=${encodeURIComponent(msg)}`), 303);

  const publicId = parsePublicId(form.get('product_id'), 'product');
  const raw = String(form.get('stock') ?? '').trim();
  const stock = Number(raw);
  if (!publicId) return fail('Unknown product.');
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(stock) || stock > 1_000_000) {
    return fail('Stock must be a whole number from 0 to 1,000,000.');
  }

  const product = await getProductByPublicId(tenantDb(), publicId);
  if (!product) return fail('Unknown product.');
  if (product.stock !== stock) {
    await tenantDb()
      .prepare('UPDATE products SET stock = ?1 WHERE tenant_id = :tenant AND id = ?2')
      .bind(stock, product.id)
      .run();
    await audit(locals.admin, 'stock_changed', publicId, { from: product.stock, to: stock }, request);
    try {
      await purgeProductCache([publicId]);
    } catch (err) {
      console.error('Stock cache purge failed:', err instanceof Error ? err.message : err);
    }
  }
  return redirect(adminPath('/stock?saved=1'), 303);
};

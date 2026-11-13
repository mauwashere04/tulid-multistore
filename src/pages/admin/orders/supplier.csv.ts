import type { APIRoute } from 'astro';
import { toMajorUnits, currencyDecimals } from '../../../config';
import { tenantDb } from '../../../features/tenant/context';
import { getSetting } from '../../../features/settings/db';
import { parseSupplierColumns, supplierTable, tableToCsv, type SupplierLine } from '../../../features/orders/supplierExport';

export const prerender = false;

/** GET /admin/orders/supplier.csv — paid order lines, columns from this store's supplier_columns setting. */
export const GET: APIRoute = async () => {
  const lines = await loadSupplierLines();
  const columns = parseSupplierColumns(await getSetting(tenantDb(), 'supplier_columns'));
  const csv = tableToCsv(supplierTable(lines, columns));
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="supplier.csv"',
    },
  });
};

export async function loadSupplierLines(): Promise<SupplierLine[]> {
  const { results } = await tenantDb()
    .prepare(
      `SELECT o.public_id, o.id, o.email, o.status, o.currency, o.created_at,
              i.name, i.quantity, i.price_cents, p.slug AS sku, COALESCE(p.supplier, '') AS supplier
       FROM orders o
       JOIN order_items i ON i.order_id = o.id
       LEFT JOIN products p ON p.id = i.product_id
       WHERE o.status = 'paid'
       ORDER BY o.id, i.id`,
    )
    .all<{
      public_id: string | null;
      id: number;
      email: string | null;
      status: string;
      currency: string;
      created_at: string;
      name: string;
      quantity: number;
      price_cents: number;
      sku: string | null;
      supplier: string;
    }>();
  return (results ?? []).map((row) => ({
    orderRef: row.public_id ?? String(row.id),
    email: row.email ?? '',
    sku: row.sku ?? '',
    name: row.name,
    quantity: row.quantity,
    lineTotal: toMajorUnits(row.price_cents * row.quantity, row.currency).toFixed(currencyDecimals(row.currency)),
    status: row.status,
    supplier: row.supplier?.trim() || 'Unassigned',
    created: row.created_at,
  }));
}

import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { getSetting } from '../../../features/settings/db';
import { parseSupplierColumns, supplierTable, tableToXlsx } from '../../../features/orders/supplierExport';
import { loadSupplierLines } from './supplier.csv';

export const prerender = false;

/** GET /admin/orders/supplier.xlsx — same rows as the CSV, one worksheet. */
export const GET: APIRoute = async () => {
  const columns = parseSupplierColumns(await getSetting(tenantDb(), 'supplier_columns'));
  const bytes = tableToXlsx(supplierTable(await loadSupplierLines(), columns));
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new Response(body, {
    headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': 'attachment; filename="supplier.xlsx"',
    },
  });
};

import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { setSetting } from '../../../features/settings/db';
import { SUPPLIER_FIELDS, parseSupplierColumns, type SupplierField } from '../../../features/orders/supplierExport';

export const prerender = false;

const FIELDS = new Set<string>(SUPPLIER_FIELDS);

/** POST /api/admin/supplier-columns — save or reset the supplier file column map. */
export const POST: APIRoute = async ({ request, redirect }) => {
  const form = await request.formData();
  const back = redirect('/admin/orders/supplier', 303);
  if (String(form.get('_action')) === 'reset') {
    await setSetting(tenantDb(), 'supplier_columns', '');
    return back;
  }
  const headers = form.getAll('header').map((value) => String(value));
  const fields = form.getAll('field').map((value) => String(value));
  const rows = headers.map((header, index) => ({
    header: header.slice(0, 40),
    field: FIELDS.has(fields[index] ?? '') ? (fields[index] as SupplierField) : '',
  }));
  const columns = parseSupplierColumns(JSON.stringify(rows));
  await setSetting(tenantDb(), 'supplier_columns', JSON.stringify(columns));
  return back;
};

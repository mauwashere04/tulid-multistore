import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { listOrders, type Order } from '../../../features/orders/db';
import { parseOrderFilters, orderFilterClause } from '../../../features/orders/filter';
import { getConfig, toMajorUnits, currencyDecimals } from '../../../config';
import { orderReference } from '../../../features/orders/number';
import { getSetting } from '../../../features/settings/db';
import {
  parseSupplierColumns,
  supplierTable,
  tableToCsv,
  tableToXlsx,
  tablesToXlsx,
  zipTextFiles,
  zipBinaryFiles,
  splitBySupplier,
} from '../../../features/orders/supplierExport';
import { loadSupplierLines } from './supplier.csv';

export const prerender = false;

const money = (cents: number, currency: string): string =>
  toMajorUnits(cents, currency).toFixed(currencyDecimals(currency));

function download(body: string | Uint8Array, filename: string, type: string): Response {
  const payload = typeof body === 'string' ? body : new Blob([Uint8Array.from(body)]);
  return new Response(payload, {
    headers: {
      'content-type': type,
      'content-disposition': `attachment; filename="${filename}"`,
    },
  });
}

function safeName(name: string): string {
  return name.replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'supplier';
}

/** GET /admin/orders/export-file — which orders, which format, and an optional per-supplier split. */
export const GET: APIRoute = async ({ url }) => {
  const scope = url.searchParams.get('scope') || 'page';
  const format = url.searchParams.get('format') === 'xlsx' ? 'xlsx' : 'csv';
  const split = url.searchParams.get('split');
  const filters = parseOrderFilters(url.searchParams);
  const pageIds = new Set((url.searchParams.get('page_ids') ?? '').split(',').filter(Boolean));
  const selected = new Set((url.searchParams.get('ids') ?? '').split(',').filter(Boolean));
  const filtered = scope === 'filtered';
  let orders = await listOrders(
    tenantDb(),
    100_000,
    'created_at DESC',
    0,
    orderFilterClause(filtered ? filters : parseOrderFilters(new URLSearchParams())),
  );
  if (scope === 'page') orders = orders.filter((order) => order.public_id != null && pageIds.has(order.public_id));
  if (scope === 'selected') orders = orders.filter((order) => order.public_id != null && selected.has(order.public_id));
  const refs = new Set(orders.map((order) => order.public_id).filter((id): id is string => !!id));

  if (split === 'zip' || split === 'sheets') {
    const columns = parseSupplierColumns(await getSetting(tenantDb(), 'supplier_columns'));
    const lines = (await loadSupplierLines()).filter((line) => scope === 'all' || refs.has(line.orderRef));
    const groups = splitBySupplier(lines);
    if (split === 'sheets') {
      const sheets = [...groups.entries()].map(([name, group]) => ({ name, table: supplierTable(group, columns) }));
      return download(tablesToXlsx(sheets), 'orders-by-supplier.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    }
    if (format === 'xlsx') {
      const files = [...groups.entries()].map(([name, group]) => [
        `${safeName(name)}.xlsx`,
        tablesToXlsx([{ name, table: supplierTable(group, columns) }]),
      ] as [string, Uint8Array]);
      return download(zipBinaryFiles(files), 'orders-by-supplier.zip', 'application/zip');
    }
    const files = [...groups.entries()].map(([name, group]) => [
      `${safeName(name)}.csv`,
      tableToCsv(supplierTable(group, columns)),
    ] as [string, string]);
    return download(zipTextFiles(files), 'orders-by-supplier.zip', 'application/zip');
  }

  return download(orderFile(orders, format), format === 'xlsx' ? 'orders.xlsx' : 'orders.csv', format === 'xlsx'
    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    : 'text/csv; charset=utf-8');
};

function orderFile(orders: Order[], format: 'csv' | 'xlsx'): string | Uint8Array {
  const onCfg = getConfig().orderNumber;
  const table = {
    headers: ['Order', 'Date', 'Email', 'Status', 'Fulfilment', 'Total', 'Currency', 'Method'],
    rows: orders.map((order) => [
      orderReference(order.public_id, order.id, onCfg),
      order.created_at,
      order.email ?? '',
      order.status,
      order.fulfillment_status,
      money(order.amount_total_cents, order.currency),
      order.currency.toUpperCase(),
      order.payment_method ?? '',
    ]),
  };
  return format === 'xlsx' ? tableToXlsx(table) : tableToCsv(table);
}

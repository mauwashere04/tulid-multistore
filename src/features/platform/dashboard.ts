/**
 * Figures for the operator stores page. Counts and sums come from the caller.
 * Mixed currencies are not added together.
 */
import { tenantDb } from '../tenant/context';
import { DEFAULT_SHARD } from '../tenant/registry';

export interface StoreWindow {
  owner: string;
  orders: number;
  salesCents: number;
}

export interface StoreFact {
  status: string;
  currency: string;
  orders: number;
  salesCents: number;
  name: string;
}

export interface KpiFact {
  label: string;
  value: string;
  delta: string;
  flat?: boolean;
  down?: boolean;
}

/** Owner and paid orders from the last 30 days, for one store in the pool. */
export async function storeWindow(slug: string): Promise<StoreWindow> {
  const db = tenantDb({ id: slug, shard: DEFAULT_SHARD });
  const owner = await db
    .prepare(
      `SELECT email FROM admin_users WHERE tenant_id = :tenant AND role = 'owner' AND status = 'active' ORDER BY created_at, id LIMIT 1`,
    )
    .first<{ email: string }>();
  const stats = await db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(amount_total_cents), 0) AS cents
       FROM orders
       WHERE tenant_id = :tenant AND status = 'paid' AND created_at >= datetime('now', '-30 days')`,
    )
    .first<{ n: number; cents: number }>();
  return {
    owner: owner?.email ?? '',
    orders: Number(stats?.n ?? 0),
    salesCents: Number(stats?.cents ?? 0),
  };
}

/**
 * Four KPI cards. Sales are summed only when every store uses the same currency.
 * An empty list is zeros, not a sample currency.
 */
export function summarizeStores(rows: readonly StoreFact[], money: (cents: number, currency: string) => string): KpiFact[] {
  const live = rows.filter((row) => row.status === 'active').length;
  const setup = rows.filter((row) => row.status === 'provisioning');
  const suspended = rows.filter((row) => row.status === 'suspended').length;
  const orders = rows.reduce((sum, row) => sum + row.orders, 0);
  const currencies = new Set(rows.map((row) => row.currency.toLowerCase()).filter(Boolean));
  const sales = rows.reduce((sum, row) => sum + row.salesCents, 0);
  const salesCard: KpiFact =
    rows.length === 0
      ? { label: 'Store sales, 30 days', value: '0', delta: 'No paid orders', flat: true }
      : currencies.size === 1
        ? {
            label: 'Store sales, 30 days',
            value: money(sales, [...currencies][0]!),
            delta: orders === 0 ? 'No paid orders' : `${orders} paid orders`,
            flat: true,
          }
        : { label: 'Paid orders, 30 days', value: String(orders), delta: 'More than one currency', flat: true };
  return [
    {
      label: 'Live sites',
      value: String(live),
      delta: rows.length === 0 ? 'No sites yet' : `${rows.length} on the platform`,
      flat: true,
    },
    {
      label: 'In setup',
      value: String(setup.length),
      delta: setup.length === 1 ? setup[0]!.name : setup.length === 0 ? 'None waiting' : `${setup.length} stores`,
      flat: true,
    },
    {
      label: 'Suspended',
      value: String(suspended),
      delta: suspended === 0 ? 'None suspended' : `${suspended} suspended`,
      flat: suspended === 0,
      down: suspended > 0,
    },
    salesCard,
  ];
}

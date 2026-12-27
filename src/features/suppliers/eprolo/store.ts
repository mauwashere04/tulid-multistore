import type { TenantDb } from '../../tenant/tenantDb';

/**
 * EPROLO rows in supplier_product_links and supplier_orders (migration 0018). Pure data access: `db` is a parameter,
 * so the pooled-D1 tests drive it directly.
 */
export const SUPPLIER = 'eprolo';

/** A pending claim older than this is treated as abandoned (the Worker died mid-push) and may be claimed again. */
const STALE_PENDING = '-15 minutes';

export interface SupplierLink {
  id: number;
  product_id: number;
  /** 0 = the product itself (no variants). */
  variant_id: number;
  external_product_id: string;
  external_variant_id: string | null;
  external_sku: string | null;
  cost_cents: number | null;
  updated_at: string;
}

export interface SupplierLinkInput {
  productId: number;
  variantId: number;
  externalProductId: string;
  externalVariantId: string | null;
  externalSku: string | null;
  costCents: number | null;
}

export type SupplierOrderStatus = 'pending' | 'pushed' | 'failed' | 'shipped';

export interface SupplierOrder {
  order_id: number;
  supplier: string;
  status: SupplierOrderStatus;
  external_order_id: string | null;
  last_error: string | null;
  attempts: number;
  tracking_number: string | null;
  tracking_company: string | null;
  tracking_url: string | null;
  pushed_at: string | null;
  shipped_at: string | null;
  created_at: string;
  updated_at: string;
}

// ── links ────────────────────────────────────────────────────────────────────────────────────────────────────

export async function listLinksForProduct(db: TenantDb, productId: number): Promise<SupplierLink[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM supplier_product_links
        WHERE tenant_id = :tenant AND supplier = ?1 AND product_id = ?2 ORDER BY variant_id`,
    )
    .bind(SUPPLIER, productId)
    .all<SupplierLink>();
  return results ?? [];
}

export async function listLinksForProducts(db: TenantDb, productIds: number[]): Promise<SupplierLink[]> {
  const unique = [...new Set(productIds)].slice(0, 100);
  if (unique.length === 0) return [];
  const ph = unique.map(() => '?').join(',');
  const { results } = await db
    .prepare(
      `SELECT * FROM supplier_product_links
        WHERE tenant_id = :tenant AND supplier = ? AND product_id IN (${ph})`,
    )
    .bind(SUPPLIER, ...unique)
    .all<SupplierLink>();
  return results ?? [];
}

/** The store product already linked to an EPROLO product, if any (so an import is not repeated). */
export async function findProductByExternalId(db: TenantDb, externalProductId: string): Promise<number | null> {
  const row = await db
    .prepare(
      `SELECT product_id FROM supplier_product_links
        WHERE tenant_id = :tenant AND supplier = ?1 AND external_product_id = ?2 LIMIT 1`,
    )
    .bind(SUPPLIER, externalProductId)
    .first<{ product_id: number }>();
  return row?.product_id ?? null;
}

/** Replace every link of one product in one batch: what the admin saves is exactly what is stored. */
export async function replaceProductLinks(db: TenantDb, productId: number, links: SupplierLinkInput[]): Promise<void> {
  await db.batch([
    db
      .prepare('DELETE FROM supplier_product_links WHERE tenant_id = :tenant AND supplier = ?1 AND product_id = ?2')
      .bind(SUPPLIER, productId),
    ...links.map((l) =>
      db
        .prepare(
          `INSERT INTO supplier_product_links
             (tenant_id, supplier, product_id, variant_id, external_product_id, external_variant_id, external_sku, cost_cents)
           VALUES (:tenant, ?1, ?2, ?3, ?4, ?5, ?6, ?7)
           ON CONFLICT(tenant_id, supplier, product_id, variant_id) DO UPDATE SET
             external_product_id = excluded.external_product_id,
             external_variant_id = excluded.external_variant_id,
             external_sku = excluded.external_sku,
             cost_cents = excluded.cost_cents,
             updated_at = datetime('now')`,
        )
        .bind(SUPPLIER, productId, l.variantId, l.externalProductId, l.externalVariantId, l.externalSku, l.costCents),
    ),
  ]);
}

/** Product ids that have at least one EPROLO link, with the EPROLO product id they point at. */
export async function linkedProductIds(db: TenantDb): Promise<Map<number, string>> {
  const { results } = await db
    .prepare(
      `SELECT product_id, MIN(external_product_id) AS external_product_id FROM supplier_product_links
        WHERE tenant_id = :tenant AND supplier = ?1 GROUP BY product_id`,
    )
    .bind(SUPPLIER)
    .all<{ product_id: number; external_product_id: string }>();
  return new Map((results ?? []).map((r) => [r.product_id, r.external_product_id]));
}

// ── supplier orders ──────────────────────────────────────────────────────────────────────────────────────────

export async function getSupplierOrder(db: TenantDb, orderId: number): Promise<SupplierOrder | null> {
  return db
    .prepare('SELECT * FROM supplier_orders WHERE tenant_id = :tenant AND order_id = ?1 AND supplier = ?2')
    .bind(orderId, SUPPLIER)
    .first<SupplierOrder>();
}

/**
 * Claim the right to push one order, atomically. True exactly once per push: the first claim inserts the row, a later
 * one succeeds only when the previous attempt failed (or its pending claim was abandoned). Pushed and shipped orders
 * can never be claimed again, so an order is never sent twice — even by concurrent webhook deliveries or double clicks.
 * EPROLO also treats order_id as unique, which backs up the abandoned-claim case.
 */
export async function claimSupplierOrder(db: TenantDb, orderId: number): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO supplier_orders (tenant_id, order_id, supplier, status, attempts)
       VALUES (:tenant, ?1, ?2, 'pending', 1)
       ON CONFLICT(tenant_id, order_id, supplier) DO UPDATE SET
         status = 'pending', attempts = supplier_orders.attempts + 1, last_error = NULL, updated_at = datetime('now')
       WHERE supplier_orders.status = 'failed'
          OR (supplier_orders.status = 'pending' AND supplier_orders.updated_at < datetime('now', ?3))`,
    )
    .bind(orderId, SUPPLIER, STALE_PENDING)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function markSupplierOrderPushed(db: TenantDb, orderId: number, externalOrderId: string | null): Promise<void> {
  await db
    .prepare(
      `UPDATE supplier_orders
          SET status = 'pushed', external_order_id = ?3, last_error = NULL,
              pushed_at = datetime('now'), updated_at = datetime('now')
        WHERE tenant_id = :tenant AND order_id = ?1 AND supplier = ?2 AND status = 'pending'`,
    )
    .bind(orderId, SUPPLIER, externalOrderId)
    .run();
}

export async function markSupplierOrderFailed(db: TenantDb, orderId: number, error: string): Promise<void> {
  await db
    .prepare(
      `UPDATE supplier_orders
          SET status = 'failed', last_error = ?3, updated_at = datetime('now')
        WHERE tenant_id = :tenant AND order_id = ?1 AND supplier = ?2 AND status = 'pending'`,
    )
    .bind(orderId, SUPPLIER, error.slice(0, 500))
    .run();
}

export interface TrackingUpdate {
  trackingNumber: string;
  trackingCompany: string | null;
  trackingUrl: string | null;
}

/**
 * Record tracking EPROLO sent for an order this store pushed. True only when something changed: a re-delivered
 * webhook with the same tracking number is a no-op, which is what keeps the shipped email from going out twice.
 * An order with no supplier_orders row was never pushed from here and is left alone.
 */
export async function recordSupplierTracking(db: TenantDb, orderId: number, t: TrackingUpdate): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE supplier_orders
          SET status = 'shipped', tracking_number = ?3, tracking_company = ?4, tracking_url = ?5,
              last_error = NULL, shipped_at = COALESCE(shipped_at, datetime('now')), updated_at = datetime('now')
        WHERE tenant_id = :tenant AND order_id = ?1 AND supplier = ?2
          AND (status <> 'shipped' OR tracking_number IS NOT ?3)`,
    )
    .bind(orderId, SUPPLIER, t.trackingNumber, t.trackingCompany, t.trackingUrl)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

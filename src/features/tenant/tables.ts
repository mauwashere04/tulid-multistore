/**
 * Which tables are which in the pooled database (migrations-pool/).
 *
 * TENANT tables carry `tenant_id` and are reachable only through tenantDb(). PLATFORM tables are the tenant
 * registry and are reachable only through platformDb(). Both lists are checked against the migrations by
 * src/features/tenant/isolation.test.ts, so a new table that is in neither list cannot be queried at all.
 */
export const TENANT_TABLES: ReadonlySet<string> = new Set([
  'products',
  'categories',
  'product_categories',
  'product_images',
  'product_variants',
  'product_extras',
  'orders',
  'order_items',
  'order_item_ids',
  'order_guest_access',
  'order_reference_aliases',
  'order_notifications',
  'order_inventory_exceptions',
  'pending_payments',
  'checkout_reservations',
  'refunds',
  'refund_sync_events',
  'shipping_labels',
  'shipping_label_attempts',
  'media',
  'pages',
  'page_media',
  'menu_items',
  'settings',
  'admin_users',
  'auth_tokens',
  'admin_audit',
  'theme_installs',
  'outbox',
  'secrets',
  // Popup builder (migration 0005). popups before popup_signups: reset.sh deletes in reverse creation order.
  'popups',
  'popup_signups',
  'popup_signup_limits',
  // Editable customer-email wording (migration 0008).
  'email_wording',
  // Per-store blog (migration 0010). posts before post_media: reset.sh deletes in reverse creation order.
  'posts',
  'post_media',
  // Per-store old-address redirects (migration 0015).
  'redirects',
  // Dropshipping suppliers (migration 0018).
  'supplier_product_links',
  'supplier_orders',
]);

/**
 * The tenant registry (tenants, their hostnames and retired slugs) and the platform-wide email send counter.
 * No tenant_id: these rows are the tenants themselves, or belong to the platform's own shared email account.
 */
export const PLATFORM_TABLES: ReadonlySet<string> = new Set([
  'tenants',
  'tenant_hostnames',
  'tenant_slug_history',
  'email_daily_sends',
  // One account per email, its sessions, and its sign-in codes. No tenant_id: a person can own many stores.
  'auth_accounts',
  'auth_sessions',
  'auth_codes',
  // Sign-in throttles (migration 0012).
  'auth_throttle',
  // Usage rollup (migration 0013).
  'usage_daily',
  'usage_routes_daily',
  'usage_snapshot',
  // Plans and platform audit (migration 0014).
  'tenant_plans',
  'plan_changes',
  'invoices',
  'platform_audit',
  // Custom domains (migration 0016). Request routing still reads only tenant_hostnames.
  'tenant_domains',
  'tenant_domain_policy',
  // Import jobs (migration 0017). Store-scoped rows, read across stores by the operator page and the watchdog,
  // so they use platformDb() the same way tenant_domains does.
  'import_jobs',
]);

/**
 * Virtual tables that hold other tenants' text in one shared index. A statement may read one only together with the
 * tenant table it mirrors, so the tenant predicate on that table filters the hits.
 */
export const FTS_TABLES: ReadonlyMap<string, string> = new Map([['products_fts', 'products']]);

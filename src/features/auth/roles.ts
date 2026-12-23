/**
 * Admin roles and what each may do. Enforced server-side in src/middleware.ts for EVERY /app and /app/api
 * request (capabilityFor), and again inside routes that mix privileges (refunds inside the order API).
 * Pure: no runtime imports, so it is unit-testable.
 *
 *   platform  everything (the platform operator, reaching a store through a jump token)
 *   owner     catalog, orders, refunds, settings and payment/supplier keys, users, setup
 *   staff     orders (view, fulfil, ship) and stock; no money movement, no catalog, no settings
 */
export type Role = 'platform' | 'owner' | 'staff';
export const ROLES: readonly Role[] = ['platform', 'owner', 'staff'];

export type Capability =
  | 'dashboard'
  | 'orders'
  | 'refunds'
  | 'stock'
  | 'verify'
  | 'catalog'
  | 'settings'
  | 'users'
  | 'setup'
  | 'theme'
  | 'owner-admin';

const ALL: readonly Role[] = ['platform', 'owner', 'staff'];
const OWNER_UP: readonly Role[] = ['platform', 'owner'];

const GRANTS: Record<Capability, readonly Role[]> = {
  dashboard: ALL,
  orders: ALL,
  // Money leaves the store: owner and platform only. (Decision recorded in M1-RESULTS.md.)
  refunds: OWNER_UP,
  stock: ALL,
  // The payment-verification queue lands with the PayPal flow (not in minshop); staff will work it.
  verify: ALL,
  catalog: OWNER_UP,
  settings: OWNER_UP,
  users: OWNER_UP,
  setup: OWNER_UP,
  // Editing the storefront's look and publishing it (Admin → Theme) and previewing an unpublished draft.
  theme: OWNER_UP,
  // Anything not listed above defaults here, so a new admin route is never open to staff by accident.
  'owner-admin': OWNER_UP,
};

export function can(role: Role | null | undefined, capability: Capability): boolean {
  return !!role && GRANTS[capability].includes(role);
}

export function isRole(value: unknown): value is Role {
  return value === 'platform' || value === 'owner' || value === 'staff';
}

const under = (path: string, prefix: string) => path === prefix || path.startsWith(prefix + '/');

/** The capability a request needs. Unlisted admin paths need 'owner-admin'. */
export function capabilityFor(pathname: string): Capability {
  const p = pathname.replace(/\/+$/, '') || '/';
  if (p === '/app') return 'dashboard';
  if (under(p, '/app/orders') || under(p, '/app/api/orders') || under(p, '/app/customers')) return 'orders';
  if (under(p, '/app/api/refunds')) return 'refunds';
  if (under(p, '/app/stock') || under(p, '/app/api/stock')) return 'stock';
  if (
    under(p, '/app/products') || under(p, '/app/api/products') ||
    under(p, '/app/categories') || under(p, '/app/api/categories') ||
    under(p, '/app/media') || under(p, '/app/api/media') ||
    under(p, '/app/pages') || under(p, '/app/api/pages') ||
    under(p, '/app/blog') || under(p, '/app/api/blog') ||
    /^\/app\/preview\/(?:page|post)\//.test(p) ||
    under(p, '/app/navigation') || under(p, '/app/api/navigation') ||
    under(p, '/app/api/search')
  ) {
    return 'catalog';
  }
  if (
    under(p, '/app/settings') || under(p, '/app/shipping') || under(p, '/app/announcement') ||
    under(p, '/app/popups') || under(p, '/app/api/popups') || under(p, '/app/seo') || under(p, '/app/footer') ||
    under(p, '/app/api/email') || under(p, '/app/emails') || under(p, '/app/api/emails') ||
    under(p, '/app/api/site-type')
  ) {
    return 'settings';
  }
  if (under(p, '/app/setup')) return 'setup';
  if (under(p, '/app/theme') || under(p, '/app/api/theme') || under(p, '/app/api/editor')) return 'theme';
  if (under(p, '/app/users') || under(p, '/app/api/users')) return 'users';
  return 'owner-admin';
}

/** Paths reachable without a session (they establish one). */
export function isPublicAdminPath(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, '') || '/';
  return (
    p === '/app/login' ||
    p === '/app/code' ||
    p === '/app/forgot' ||
    p === '/app/reset' ||
    p === '/app/verify' ||
    p === '/app/jump'
  );
}

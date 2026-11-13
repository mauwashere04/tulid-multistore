/**
 * Admin roles and what each may do. Enforced server-side in src/middleware.ts for EVERY /admin and /api/admin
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
  if (p === '/admin') return 'dashboard';
  if (under(p, '/admin/orders') || under(p, '/api/admin/orders') || under(p, '/admin/customers') || under(p, '/api/admin/supplier-columns')) return 'orders';
  if (under(p, '/api/admin/refunds')) return 'refunds';
  if (under(p, '/admin/stock') || under(p, '/api/admin/stock')) return 'stock';
  if (
    under(p, '/admin/products') || under(p, '/api/admin/products') ||
    under(p, '/admin/categories') || under(p, '/api/admin/categories') ||
    under(p, '/admin/media') || under(p, '/api/admin/media') ||
    under(p, '/admin/pages') || under(p, '/api/admin/pages') ||
    under(p, '/admin/navigation') || under(p, '/api/admin/navigation') ||
    under(p, '/api/admin/search')
  ) {
    return 'catalog';
  }
  if (under(p, '/admin/settings') || under(p, '/admin/shipping') || under(p, '/admin/policies') || under(p, '/api/admin/policies') || under(p, '/api/admin/email')) return 'settings';
  if (under(p, '/admin/payment-rails') || under(p, '/api/admin/payment-rails')) return 'settings';
  if (under(p, '/admin/payments') || under(p, '/api/admin/payments')) return 'verify';
  if (under(p, '/admin/setup')) return 'setup';
  if (under(p, '/admin/theme') || under(p, '/api/admin/theme')) return 'theme';
  if (under(p, '/admin/users') || under(p, '/api/admin/users')) return 'users';
  return 'owner-admin';
}

/** Paths reachable without a session (they establish one). */
export function isPublicAdminPath(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, '') || '/';
  return p === '/admin/login' || p === '/admin/verify' || p === '/admin/jump';
}

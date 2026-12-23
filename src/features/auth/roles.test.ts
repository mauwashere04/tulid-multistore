import { describe, expect, it } from 'vitest';
import { can, capabilityFor, isPublicAdminPath } from './roles';

// capabilityFor decides which role may open which admin path. It runs on the page-tree path, which for the admin is
// the public path (/app/... and /app/api/...). A path it does not know falls back to 'owner-admin', so a new route is
// never open to staff by accident. These tests protect both halves: known paths keep their capability after the move
// from /admin to /app, and the retired prefixes get no special treatment.

describe('capabilityFor', () => {
  it.each([
    ['/app', 'dashboard'],
    ['/app/', 'dashboard'],
    ['/app/orders', 'orders'],
    ['/app/orders/ord_123', 'orders'],
    ['/app/orders/export.csv', 'orders'],
    ['/app/customers', 'orders'],
    ['/app/api/orders/ord_123', 'orders'],
    ['/app/api/refunds', 'refunds'],
    ['/app/stock', 'stock'],
    ['/app/api/stock', 'stock'],
    ['/app/products/new', 'catalog'],
    ['/app/api/products/prod_1/images', 'catalog'],
    ['/app/categories', 'catalog'],
    ['/app/media', 'catalog'],
    ['/app/api/media/med_1', 'catalog'],
    ['/app/pages/page_1/edit', 'catalog'],
    ['/app/preview/page/page_abcdefghjk', 'catalog'],
    ['/app/preview/post/post_abcdefghjk', 'catalog'],
    ['/app/api/pages/page_1', 'catalog'],
    ['/app/navigation', 'catalog'],
    ['/app/api/search/reindex', 'catalog'],
    ['/app/settings', 'settings'],
    ['/app/shipping', 'settings'],
    ['/app/announcement', 'settings'],
    ['/app/popups', 'settings'],
    ['/app/seo', 'settings'],
    ['/app/footer', 'settings'],
    ['/app/popups/new', 'settings'],
    ['/app/popups/pop_k7m2qx8vn6', 'settings'],
    ['/app/popups/pop_k7m2qx8vn6/signups.csv', 'settings'],
    ['/app/api/popups', 'settings'],
    ['/app/api/popups/pop_k7m2qx8vn6', 'settings'],
    ['/app/api/email/test', 'settings'],
    ['/app/api/site-type', 'settings'],
    ['/app/setup', 'setup'],
    ['/app/theme', 'theme'],
    ['/app/api/theme', 'theme'],
    ['/app/api/editor/preview', 'theme'],
    ['/app/users', 'users'],
    ['/app/api/users', 'users'],
  ])('%s needs %s', (path, capability) => {
    expect(capabilityFor(path)).toBe(capability);
  });

  it('keeps staff out of the owner-only areas', () => {
    for (const path of ['/app/settings', '/app/announcement', '/app/seo', '/app/footer', '/app/popups', '/app/popups/pop_k7m2qx8vn6/signups.csv', '/app/api/popups', '/app/theme', '/app/users', '/app/api/users', '/app/api/theme', '/app/setup']) {
      expect(can('staff', capabilityFor(path)), path).toBe(false);
    }
    // ...and lets them into the day-to-day ones.
    for (const path of ['/app/orders', '/app/stock', '/app/api/stock']) {
      expect(can('staff', capabilityFor(path)), path).toBe(true);
    }
  });

  it('defaults an unlisted /app path to owner-only', () => {
    expect(capabilityFor('/app/some-new-page')).toBe('owner-admin');
    expect(capabilityFor('/app/api/domains')).toBe('owner-admin');
    expect(can('staff', capabilityFor('/app/some-new-page'))).toBe(false);
  });

  it('does not recognise the retired prefixes (they are redirects and never reach a handler)', () => {
    // Were one ever to reach the gate, it must fall to the strictest default, not borrow a looser capability.
    for (const path of ['/admin/orders', '/api/admin/stock', '/platform']) {
      expect(capabilityFor(path), path).toBe('owner-admin');
    }
  });
});

describe('isPublicAdminPath', () => {
  it.each(['/app/login', '/app/code', '/app/forgot', '/app/reset', '/app/verify', '/app/jump', '/app/login/'])('%s is reachable without a session', (path) => {
    expect(isPublicAdminPath(path)).toBe(true);
  });

  it.each(['/app', '/app/logout', '/app/orders', '/app/api/users', '/admin/login', '/op/login', '/op/tools/import-status', '/app/login/extra'])(
    '%s is not',
    (path) => {
      expect(isPublicAdminPath(path)).toBe(false);
    },
  );
});

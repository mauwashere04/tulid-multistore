import { ADDRESSING, classify, type LinkContext } from '../../config/addressing';
import { b64urlDecode } from '../auth/hmac';
import { activeTenantById, normalizeHost, resolveHost, resolveSlug, type TenantEntry } from './registry';
import { storeBasePath, storeOrigin } from './storeUrl';
import type { PlatformDb } from './tenantDb';

/**
 * Which tenant (if any) a request is for, and which page-tree path serves it. Host first, then path:
 *
 *   1. The Host header is a store's own hostname (tenant_hostnames)  -> that store, HOST mode. The path cannot
 *      choose another store: /s/<other>/... on a store's hostname is a 404, never the other store.
 *   2. Otherwise the host is the platform host, and the path decides -> /s/<slug>/... is that store in PATH mode;
 *      /app is the store named by the admin session; /op is the operator console; /hooks and /api/v1 name their store.
 *   3. Anything else is a 404.
 *
 * It only reads the registry (through the per-isolate caches in registry.ts) and returns a decision; src/middleware.ts
 * acts on it. No tenant data is touched here.
 */
export type Area = 'store' | 'admin' | 'api' | 'hook';

export interface TenantAddress {
  kind: 'tenant';
  tenant: TenantEntry;
  /** How the request named its store. */
  mode: 'host' | 'path';
  area: Area;
  /** The path in the page tree (src/pages) that serves this request. */
  inner: string;
  /** A storefront page rendered inside the admin for a draft theme preview. */
  preview: boolean;
  /** How links in the response are written back to public paths. */
  links: LinkContext;
}

export type Address =
  | TenantAddress
  | { kind: 'operator'; inner: string; links: LinkContext }
  /** Served as it is, with no tenant: static files and the platform host's dev-only routes. */
  | { kind: 'passthrough' }
  /** `/` on the platform host. */
  | { kind: 'landing' }
  /** `/robots.txt` on the platform host. */
  | { kind: 'platform-robots' }
  /** /app on the platform host with nothing to say which store: ask. */
  | { kind: 'choose-store' }
  /**
   * A redirect to a public path on this host, or to an absolute URL. The caller appends the query string.
   * Permanent (301, or 308 for a request with a body) unless `temporary`.
   */
  | { kind: 'redirect'; to: string; temporary?: boolean }
  | { kind: 'notfound' };

export interface AddressInput {
  host: string | null | undefined;
  pathname: string;
  searchParams: URLSearchParams;
  /** The admin session cookie's raw value, if the browser sent one. */
  adminCookie?: string | null;
  /** STOREPIER_BASE_ORIGIN, '' when unset. */
  baseOrigin: string;
}

const NOT_FOUND: Address = { kind: 'notfound' };

/** Admin pages that create a session, so they are reachable (and must find their store) without one. */
const ADMIN_ENTRY = new Set(['/app/login', '/app/verify', '/app/jump']);

/**
 * The tenant id inside a signed value (`base64url(JSON { s: <tenant id>, ... }) "." signature`): the admin session
 * cookie and the sign-in, invite and jump tokens all have this shape. NOT verified here and not trusted: it only
 * says which store's key to verify the value with, which the admin pages then do inside that store's scope.
 */
export function tenantIdHint(value: string | null | undefined): string | null {
  if (!value || value.length > 2048) return null;
  const json = b64urlDecode(value.split('.')[0] ?? '');
  if (!json) return null;
  try {
    const s = (JSON.parse(json) as { s?: unknown }).s;
    return typeof s === 'string' && /^[a-z0-9-]{1,40}$/.test(s) ? s : null;
  } catch {
    return null;
  }
}

/** Path mode: the store an /app request is for. `fromUrl` is true when the URL (not the session) named it. */
async function adminTenant(
  input: AddressInput,
  inner: string,
  db: PlatformDb,
): Promise<{ tenant: TenantEntry; fromUrl: boolean } | null> {
  if (ADMIN_ENTRY.has(inner.replace(/\/+$/, ''))) {
    const named = await resolveSlug(input.searchParams.get('store'), db);
    if (named && 'tenant' in named) return { tenant: named.tenant, fromUrl: true };
    const fromToken = await activeTenantById(tenantIdHint(input.searchParams.get('token')), db);
    if (fromToken) return { tenant: fromToken, fromUrl: true };
  }
  const fromSession = await activeTenantById(tenantIdHint(input.adminCookie), db);
  return fromSession ? { tenant: fromSession, fromUrl: false } : null;
}

function tenantAddress(
  tenant: TenantEntry,
  mode: 'host' | 'path',
  area: Area,
  inner: string,
  extra: { preview?: boolean; adminQuery?: string } = {},
): TenantAddress {
  return {
    kind: 'tenant',
    tenant,
    mode,
    area,
    inner,
    preview: !!extra.preview,
    links: {
      storeBase: mode === 'host' ? '' : storeBasePath(tenant),
      preview: !!extra.preview,
      // A path-mode storefront's links into the admin say which store they came from; /app is shared by all of them.
      adminQuery: extra.adminQuery ?? (mode === 'path' && area === 'store' ? `store=${encodeURIComponent(tenant.urlSlug)}` : undefined),
    },
  };
}

export async function resolveAddress(input: AddressInput, db: PlatformDb): Promise<Address> {
  const host = normalizeHost(input.host);
  if (!host) return NOT_FOUND;
  const byHost = await resolveHost(host, db);

  // ── 1. a store's own hostname: the host is the tenant, whatever the path says ───────────────────────────────
  if (byHost?.kind === 'store') {
    const tenant = byHost.tenant;
    const route = classify(input.pathname, 'store');
    switch (route.kind) {
      case 'redirect':
        return route;
      case 'passthrough':
        // Static and framework paths keep the host's tenant scope, as they always had.
        return tenantAddress(tenant, 'host', 'store', input.pathname);
      case 'store':
        if (route.slug === null) return tenantAddress(tenant, 'host', 'store', route.inner);
        // Its own path-mode URL on its own hostname: send it to the short form. Any other slug is not served here.
        return route.slug === tenant.urlSlug ? { kind: 'redirect', to: route.inner } : NOT_FOUND;
      case 'admin':
        return tenantAddress(tenant, 'host', route.preview ? 'store' : 'admin', route.inner, { preview: route.preview });
      case 'api':
      case 'hook':
        return route.slug === null ? tenantAddress(tenant, 'host', route.kind, route.inner) : NOT_FOUND;
      default:
        return NOT_FOUND;
    }
  }

  // ── 2. the platform host ────────────────────────────────────────────────────────────────────────────────────
  // With STOREPIER_BASE_ORIGIN set, only that host (and the bundled platform hostnames) is the platform host. Unset,
  // any host that is not a store's own hostname is: a workers.dev deployment works with no configuration at all.
  if (byHost?.kind !== 'platform' && input.baseOrigin && new URL(input.baseOrigin).hostname !== host) return NOT_FOUND;

  const route = classify(input.pathname, 'platform');
  switch (route.kind) {
    case 'redirect':
    case 'landing':
    case 'platform-robots':
    case 'passthrough':
    case 'notfound':
      return route;
    case 'operator':
      return { kind: 'operator', inner: route.inner, links: { storeBase: null } };
    case 'admin': {
      const found = await adminTenant(input, route.preview ? '' : route.inner, db);
      if (!found) {
        if (route.preview) return NOT_FOUND;
        // No session, but the link says which store: sign in there. Otherwise ask.
        const named = await resolveSlug(input.searchParams.get('store'), db);
        return named && 'tenant' in named ? { kind: 'redirect', to: `${ADDRESSING.adminPrefix}/login`, temporary: true } : { kind: 'choose-store' };
      }
      const { tenant, fromUrl } = found;
      // The admin of a store with its own hostname lives on that hostname.
      if (tenant.hostnames.length > 0 && ADDRESSING.redirectToPrimary) {
        return { kind: 'redirect', to: storeOrigin(tenant) + input.pathname };
      }
      return tenantAddress(tenant, 'path', route.preview ? 'store' : 'admin', route.inner, {
        preview: route.preview,
        adminQuery: fromUrl ? `store=${encodeURIComponent(tenant.urlSlug)}` : undefined,
      });
    }
    case 'store':
    case 'api':
    case 'hook': {
      const found = await resolveSlug(route.slug, db);
      if (!found) return NOT_FOUND;
      if ('movedTo' in found) {
        // A renamed store: the same public path under its current slug.
        const prefix =
          route.kind === 'store' ? ADDRESSING.storePrefix : route.kind === 'hook' ? ADDRESSING.hooksPrefix : `${ADDRESSING.apiPrefix}/stores`;
        const after = input.pathname.slice(prefix.length + 1 + (route.slug?.length ?? 0));
        return { kind: 'redirect', to: `${prefix}/${found.movedTo}${after}` };
      }
      const tenant = found.tenant;
      // A store with its own hostname is canonical there; its path URLs move permanently. Webhooks and API calls
      // are served in place (a provider will not follow a redirect).
      if (route.kind === 'store' && tenant.hostnames.length > 0 && ADDRESSING.redirectToPrimary) {
        return { kind: 'redirect', to: storeOrigin(tenant) + route.inner };
      }
      return tenantAddress(tenant, 'path', route.kind, route.inner);
    }
  }
}

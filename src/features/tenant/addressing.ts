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
  /**
   * /app/login on the platform host with no session: the generic, email-only sign-in. It never names a store and never
   * asks for one. `invalidLink` is a /app/verify or /app/jump request whose token names no store this host can find:
   * answered with the same "invalid link" page a real store gives for a bad link.
   */
  | { kind: 'platform-signin'; invalidLink?: boolean }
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
  /**
   * The `token` field of a POST body to /app/verify or /app/jump, when the form sent one.
   * Null when the request is not that POST. The URL query is still read; the body is the fallback
   * the confirm form actually submits (the token is not repeated in the form action).
   */
  bodyToken?: string | null;
  /** The admin session cookie's raw value, if the browser sent one. */
  adminCookie?: string | null;
  /** STOREPIER_BASE_ORIGIN, '' when unset. */
  baseOrigin: string;
}

const NOT_FOUND: Address = { kind: 'notfound' };

/** Admin pages whose signed token (query or, for verify, the POST body) names the store. */
const TOKEN_ENTRY = new Set(['/app/verify', '/app/jump']);
/** Sign-in pages. A cookie must not pick a store here: the page is the same for every visitor. */
const PUBLIC_AUTH = new Set(['/app/login', '/app/code', '/app/forgot', '/app/reset']);
/** Pages that spend a token from the POST body. /app/jump has no POST handler, so a posted token there is ignored. */
const POSTED_TOKEN = new Set(['/app/verify']);

/**
 * The token a confirm form posted, if this request is a POST to a page that spends one.
 * The signature is not checked here (same as a token in the query): it only names which store's key will check it.
 * Returns null when there is no posted token. An empty string means the field was present but blank.
 */
export async function postedToken(request: Request, pathname: string): Promise<string | null> {
  if (request.method !== 'POST') return null;
  const path = pathname.replace(/\/+$/, '') || '/';
  if (!POSTED_TOKEN.has(path)) return null;
  const type = request.headers.get('content-type') ?? '';
  if (!type.includes('application/x-www-form-urlencoded') && !type.includes('multipart/form-data')) return null;
  try {
    const form = await request.clone().formData();
    const value = form.get('token');
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/** The token a sign-in or jump request offered: the query string, or the POST body when the query has none. */
function submittedToken(input: AddressInput): string | null {
  if (input.searchParams.has('token')) return input.searchParams.get('token') ?? '';
  if (input.bodyToken != null) return input.bodyToken;
  return null;
}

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

/**
 * Path mode: the store an /app request is for. A signed token or a session names it. The URL never does.
 *
 * Only a signed token or a session can name the store. A `?store=<slug>` is NOT read: it used to pick the store (and, for
 * a slug that did not exist, ask "which store?"), which told anyone which slugs exist. Sign-in on the platform host is
 * the generic email-only page instead (see resolveAddress).
 */
interface AdminSessionHint {
  purpose: string;
  active_tenant_id: string | null;
}

/** The admin session row, if this cookie is an opaque id we issued. HMAC-shaped cookies are not sessions. */
async function adminSessionHint(cookie: string | null | undefined, db: PlatformDb): Promise<AdminSessionHint | null> {
  if (!cookie || cookie.length > 128 || cookie.includes('.')) return null;
  try {
    const row = await db
      .prepare(`SELECT purpose, active_tenant_id FROM auth_sessions WHERE id = ?1 AND kind = 'admin'`)
      .bind(cookie)
      .first<AdminSessionHint>();
    return row ?? null;
  } catch {
    return null;
  }
}

async function adminTenant(
  input: AddressInput,
  inner: string,
  db: PlatformDb,
): Promise<TenantEntry | null> {
  const path = inner.replace(/\/+$/, '') || '/';
  // Only the two pages that SPEND a token read its store hint. /app/login takes none: a forged hint there would otherwise
  // show a real store's sign-in page and nothing for a store that does not exist.
  if (TOKEN_ENTRY.has(path)) {
    const fromToken = await activeTenantById(tenantIdHint(submittedToken(input)), db);
    if (fromToken) return fromToken;
  }
  if (PUBLIC_AUTH.has(path)) return null;
  const session = await adminSessionHint(input.adminCookie, db);
  if (!session || session.purpose !== 'session' || !session.active_tenant_id) return null;
  return activeTenantById(session.active_tenant_id, db);
}

/** A draft page or post preview. No session here is a 404, not a redirect to sign-in (that would reveal the draft). */
function isDraftPreview(pathname: string): boolean {
  return /^\/app\/preview\/(?:page|post)\/[^/]+$/.test(pathname.replace(/\/+$/, '') || '/');
}

function tenantAddress(
  tenant: TenantEntry,
  mode: 'host' | 'path',
  area: Area,
  inner: string,
  extra: { preview?: boolean } = {},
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
    // One canonical hostname per store: an extra hostname 301s to the primary. API and webhook calls are served in
    // place, because providers do not follow redirects. (The middleware appends the query string.)
    if (host !== tenant.hostnames[0] && ADDRESSING.redirectToPrimary && route.kind !== 'api' && route.kind !== 'hook') {
      return { kind: 'redirect', to: storeOrigin(tenant) + input.pathname };
    }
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
        // Same rule as the platform host: a draft preview with no session cookie is a 404. The store's own hostname
        // otherwise always has a tenant, and rendering the draft here would show it to anyone who can guess the id.
        if (!route.preview && !input.adminCookie && isDraftPreview(route.inner)) return NOT_FOUND;
        return tenantAddress(tenant, 'host', route.preview ? 'store' : 'admin', route.inner, { preview: route.preview });
      case 'api':
      case 'hook':
        return route.slug === null ? tenantAddress(tenant, 'host', route.kind, route.inner) : NOT_FOUND;
      default:
        return NOT_FOUND;
    }
  }

  // ── 1b. www.<store hostname> with no row of its own: 301 to the store, every path ─────────────────────────────
  if (byHost === null && host.startsWith('www.')) {
    const bare = await resolveHost(host.slice(4), db);
    if (bare?.kind === 'store') return { kind: 'redirect', to: storeOrigin(bare.tenant) + input.pathname };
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
        // No session and no signed link that names a store. There is no store picker: every such visitor gets the same
        // answer whatever they typed, so nothing here depends on which stores exist.
        const entry = route.inner.replace(/\/+$/, '');
        // Draft preview without a session names no store and must not redirect to the sign-in page (that would
        // tell the two apart). The route itself 404s a signed-in admin of the wrong store.
        if (isDraftPreview(entry)) return NOT_FOUND;
        if (PUBLIC_AUTH.has(entry)) return { kind: 'platform-signin' };
        // A token that names no store — in the query or the POST body — gets the same neutral page as a bad link.
        // A verify POST with no token at all still falls through to the sign-in redirect below.
        if ((entry === `${ADDRESSING.adminPrefix}/verify` || entry === `${ADDRESSING.adminPrefix}/jump`) && submittedToken(input) != null) {
          return { kind: 'platform-signin', invalidLink: true };
        }
        const session = await adminSessionHint(input.adminCookie, db);
        if (session && session.purpose !== 'session') {
          if (entry === `${ADDRESSING.adminPrefix}/logout`) return { kind: 'platform-signin' };
          return { kind: 'redirect', to: `${ADDRESSING.adminPrefix}/reset`, temporary: true };
        }
        if (session && !session.active_tenant_id) {
          if (
            entry === `${ADDRESSING.adminPrefix}/stores` ||
            entry === `${ADDRESSING.adminPrefix}/logout` ||
            entry === `${ADDRESSING.adminPrefix}/security`
          ) {
            return { kind: 'platform-signin' };
          }
          return { kind: 'redirect', to: `${ADDRESSING.adminPrefix}/stores`, temporary: true };
        }
        return { kind: 'redirect', to: `${ADDRESSING.adminPrefix}/login`, temporary: true };
      }
      const tenant = found;
      // The admin of a store with its own hostname lives on that hostname.
      if (tenant.hostnames.length > 0 && ADDRESSING.redirectToPrimary) {
        return { kind: 'redirect', to: storeOrigin(tenant) + input.pathname };
      }
      return tenantAddress(tenant, 'path', route.preview ? 'store' : 'admin', route.inner, {
        preview: route.preview,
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

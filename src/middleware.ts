import { defineMiddleware } from 'astro:middleware';
import type { APIContext, MiddlewareNext } from 'astro';
import { env } from 'cloudflare:workers';
import { resolveAdmin, SESSION_COOKIE } from './features/auth/adminSession';
import { can, capabilityFor, isPublicAdminPath } from './features/auth/roles';
import {
  getStoreSettings,
  parseStoreSettings,
  STORE_SETTINGS_SQL,
} from './features/settings/db';
import {
  MENU_ITEMS_SQL,
  EMPTY_MENUS,
  groupMenus,
  type MenuItemRow,
} from './features/navigation/db';
import {
  checkRateLimit,
  rateLimitBucket,
  rateLimitedResponse,
} from './features/auth/rateLimit';
import {
  responseCacheControl,
} from './features/cache/public';
import { addCacheTags, responseCacheTags } from './features/cache/tags';
import { normalizeSearchQuery } from './features/search/query';
import { isForbiddenFormOrigin } from './features/auth/formOrigin';
import { ensureDevInstrumentation, resolveHost } from './features/tenant/registry';
import { runWithTenant, tenantDb } from './features/tenant/context';
import { PLATFORM_COOKIE, resolveOperator } from './features/platform/platformAuth';
import { PLATFORM_HOST_DEV_PATHS } from './dev-routes/paths';
import { THEME_LIVE_SQL, toThemeInstall, type ThemeInstallRow } from './features/theme/installs';
import { getInstall } from './features/theme/db';
import { safeRedirectTarget } from './features/import/shopify';
import { setLocalMailCapture } from './features/email/localMail';

/**
 * Admin auth gate. Protects BOTH the admin UI (`/admin/*`) and the admin API
 * (`/api/admin/*`) — the API is a separate path, so gating only `/admin` would
 * leave the mutation endpoints open.
 *
 * Multi-tenant build (M1): the single shared password, the "localhost dev is open" shortcut, the open bootstrap
 * wizard and the Cloudflare Access branch are gone. A request needs a host-only session cookie that this store
 * issued (features/auth/adminSession.ts), and the user's role must allow the path (features/auth/roles.ts).
 * Sessions are established by emailed single-use links (/admin/login -> /admin/verify) or, for the platform
 * operator, by a jump token (/admin/jump). No password is ever verified on a request.
 * (features/auth/access.ts stays in the tree but is no longer wired in: its CF_ACCESS_* vars are global to the
 * Worker and cannot express one Access app per store.)
 */
function isProtected(pathname: string): boolean {
  return (
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    pathname === '/api/admin' ||
    pathname.startsWith('/api/admin/')
  );
}

async function gate(context: APIContext, next: MiddlewareNext): Promise<Response> {
  // Runtime settings overlay (store name etc.) — only for HTML page requests, so
  // the storefront/admin can reflect wizard-set values without a redeploy. APIs and
  // static assets skip it (one indexed D1 read per page, not per asset/API call).
  const path = context.url.pathname;
  const isDocument =
    !path.startsWith('/api/') &&
    !path.startsWith('/_') &&
    !path.startsWith('/partials/');
  if (isDocument) {
    // Storefront documents also need the header/footer menus and (tulid M2) the store's live theme install. All
    // three reads go in ONE batch so /cart, /checkout, /account, /order, and /pay — which are never
    // edge-cached — don't pay a second D1 round trip. The theme install adds a statement to the batch, not a trip.
    const wantsMenus = !path.startsWith('/admin');
    // Settings and menus come from the request's tenant database (picked by Host in onRequest below).
    const settingsDb = tenantDb();
    const tenantSlug = context.locals.tenant?.slug ?? '';
    const applySettingsAndMenus = (
      settings: { results?: unknown[] },
      menus: { results?: unknown[] },
    ) => {
      context.locals.settings = parseStoreSettings(
        (settings.results ?? []) as Array<{ key: string; value: string }>,
      );
      context.locals.menus = groupMenus(
        (menus.results ?? []) as unknown as MenuItemRow[],
        context.locals.settings.homePage,
      );
    };
    try {
      if (wantsMenus) {
        const [settings, menus, themeLive] = await settingsDb.batch<Record<string, string>>([
          settingsDb.prepare(STORE_SETTINGS_SQL),
          settingsDb.prepare(MENU_ITEMS_SQL),
          settingsDb.prepare(THEME_LIVE_SQL),
        ]);
        applySettingsAndMenus(settings, menus);
        // Parsed once per change and kept per isolate, keyed by tenant + install id + updated_at.
        context.locals.theme =
          toThemeInstall(themeLive.results?.[0] as unknown as ThemeInstallRow | undefined, tenantSlug) ?? undefined;
      } else {
        context.locals.settings = await getStoreSettings(settingsDb);
      }
    } catch {
      // A batch is all-or-nothing, so a missing table (a tenant database that has not run the newest migration)
      // would take settings down with it — and losing settings silently disables the first-run setup funnel
      // below. First retry settings + menus WITHOUT the theme read, so a store that has not been migrated to
      // theme_installs yet keeps its menus (it simply renders its default theme). Then settings alone.
      // Empty menus render a bare header and a copyright-only footer: degraded
      // but navigable. Losing settings is not.
      try {
        if (!wantsMenus) throw new Error('no menus wanted');
        const [settings, menus] = await settingsDb.batch<Record<string, string>>([
          settingsDb.prepare(STORE_SETTINGS_SQL),
          settingsDb.prepare(MENU_ITEMS_SQL),
        ]);
        applySettingsAndMenus(settings, menus);
        context.locals.theme = undefined;
      } catch {
        try {
          context.locals.settings = await getStoreSettings(settingsDb);
          context.locals.menus = EMPTY_MENUS;
        } catch {
          // Settings table missing too → fall back to build-time defaults.
        }
      }
    }
  }

  // tulid M2: draft preview. ?preview_install=<id> renders that install instead of the live one, but ONLY for a
  // signed-in admin whose role may edit themes (the same signed, host-only session cookie as the rest of the admin).
  // For everyone else (customers, staff, an expired session) the parameter is ignored, not rejected, so they get the
  // live install and the response gives nothing away. A preview response is private and uncacheable (see route()).
  if (isDocument && !path.startsWith('/admin')) {
    const previewId = context.url.searchParams.get('preview_install');
    if (previewId && /^[A-Za-z0-9_-]{1,40}$/.test(previewId)) {
      const previewer = await resolveAdmin(context.cookies.get(SESSION_COOKIE)?.value);
      if (previewer && can(previewer.role, 'theme')) {
        const draft = await getInstall(tenantDb(), previewId).catch(() => null);
        if (draft) {
          context.locals.theme = draft;
          context.locals.themePreview = true;
        }
      }
    }
  }

  // First-run funnel: until the setup wizard is finished, send the STOREFRONT to it
  // too — the admin already redirects /admin → /admin/setup the same way. Skips
  // /admin (its own gate), /api, and assets to avoid loops; only fires once settings
  // loaded and setup_complete isn't set.
  if (
    isDocument &&
    !path.startsWith('/admin') &&
    context.locals.settings &&
    !context.locals.settings.setupComplete
  ) {
    return context.redirect('/admin/setup', 302);
  }

  // Throttle anonymous, resource-spending mutations and cache-missing searches.
  // Webhooks are excluded: providers retry them and signatures are verified.
  const bucket = rateLimitBucket(
    context.request.method,
    path,
    normalizeSearchQuery(context.url.searchParams.get('q') ?? '') !== '',
  );
  if (bucket) {
    const limiter =
      bucket === 'auth'
        ? env.AUTH_RATE_LIMITER
        : bucket === 'checkout'
          ? env.CHECKOUT_RATE_LIMITER
          : env.SEARCH_RATE_LIMITER;
    try {
      if (!(await checkRateLimit(limiter, context.request, path))) {
        console.warn(JSON.stringify({ event: 'rate_limited', bucket, path }));
        return rateLimitedResponse(path);
      }
    } catch (error) {
      // A limiter outage must not make checkout or login unavailable. Binding
      // failures remain visible in Workers Logs for operational follow-up.
      console.error(
        JSON.stringify({
          event: 'rate_limit_error',
          bucket,
          path,
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  if (!isProtected(context.url.pathname)) return next();

  // The pages that establish a session are reachable without one.
  if (isPublicAdminPath(path)) return next();

  // Everything else under /admin and /api/admin needs a valid session for THIS host, and a role that may do it.
  const admin = await resolveAdmin(context.cookies.get(SESSION_COOKIE)?.value);
  if (!admin) {
    // Humans go to the sign-in form, API callers get 401.
    if (path.startsWith('/api/')) return new Response('Authentication required.', { status: 401 });
    return context.redirect('/admin/login', 303);
  }
  const needed = capabilityFor(path);
  if (!can(admin.role, needed)) {
    if (path.startsWith('/api/')) return new Response('Forbidden.', { status: 403 });
    return new Response(`Your role (${admin.role}) can't open this page.`, {
      status: 403,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  context.locals.admin = admin;
  return next();
}

async function importedRedirect(path: string): Promise<string | null> {
  if (path.startsWith('/api') || path.startsWith('/admin') || path.startsWith('/_') || path.startsWith('/images')) return null;
  try {
    const row = await tenantDb()
      .prepare('SELECT to_path FROM redirects WHERE from_path = ?1')
      .bind(path)
      .first<{ to_path: string }>();
    return row ? safeRedirectTarget(path, row.to_path) : null;
  } catch {
    // The table is added in migration 0042. A store that has not migrated yet keeps working.
    return null;
  }
}

async function route(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const path = context.url.pathname;
  if (context.request.method === 'GET' || context.request.method === 'HEAD') {
    const target = await importedRedirect(path);
    if (target) return context.redirect(target, 301);
  }
  const productError = path.startsWith('/products/') && context.url.searchParams.has('error');

  let response = isForbiddenFormOrigin(context.request, context.url)
    ? new Response(`Cross-site ${context.request.method} form submissions are forbidden`, {
        status: 403,
      })
    : await gate(context, next);

  // A draft preview is for one signed-in admin: never shared-cacheable, never tagged for purge, never indexed.
  if (context.locals.themePreview) return withPreviewHeaders(response, context.url.origin);

  // Workers Caching heuristically stores headerless responses, so make every
  // response explicit: only allowlisted public successes/301s are shared.
  const cacheControl = responseCacheControl(
    path,
    response.status,
    response.headers.get('cache-control'),
    productError,
  );
  if (response.headers.get('cache-control') !== cacheControl) {
    try {
      response.headers.set('cache-control', cacheControl);
    } catch {
      // Redirect responses can have immutable headers.
      response = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: new Headers(response.headers),
      });
      response.headers.set('cache-control', cacheControl);
    }
  }

  const cacheTags = responseCacheTags(path, response.status);
  if (cacheTags.length > 0) {
    try {
      addCacheTags(response.headers, cacheTags);
    } catch {
      // A route-specific response can have immutable headers even when its
      // Cache-Control already matched. Rebuild before adding purge metadata.
      response = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: new Headers(response.headers),
      });
      addCacheTags(response.headers, cacheTags);
    }
  }

  return response;
}

/** Make a draft-preview response private. Rebuilt rather than mutated, since a response's headers can be immutable. */
function withPreviewHeaders(res: Response, origin: string): Response {
  const headers = new Headers(res.headers);
  headers.set('cache-control', 'private, no-store');
  headers.set('x-robots-tag', 'noindex, nofollow');
  headers.delete('cache-tag');
  // The theme editor iframes this response. DENY would blank the frame.
  // frame-ancestors allows this store's own admin and nothing else.
  headers.set('content-security-policy', `frame-ancestors 'self' ${origin}`);
  headers.delete('x-frame-options');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

// Response hardening for a store on a real domain. Applied to EVERY response.
const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff', // don't MIME-sniff responses
  'x-frame-options': 'DENY', // block framing (clickjacking) — nothing here is meant to be embedded
  'strict-transport-security': 'max-age=31536000; includeSubDomains', // force HTTPS for a year
};

/** Add the security headers, rebuilding when the response's headers are immutable
 *  (e.g. a Response.redirect to a payment provider, or a Cache API hit). */
function withSecurityHeaders(res: Response): Response {
  const framed = (res.headers.get('content-security-policy') ?? '').includes('frame-ancestors');
  const apply = (headers: Headers) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      if (framed && k === 'x-frame-options') continue;
      headers.set(k, v);
    }
  };
  try {
    apply(res.headers);
    return res;
  } catch {
    const rebuilt = new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: new Headers(res.headers),
    });
    apply(rebuilt.headers);
    return rebuilt;
  }
}

const notFound = () =>
  new Response('Not found', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });

const PLATFORM_PUBLIC = new Set(['/platform/login', '/platform/verify']);

/**
 * The platform dashboard's hostname (a non-store registry entry). No tenant scope, no store database, no storefront
 * code: only /platform pages, the operator sign-in, and the dev-only link viewer. Everything needs an operator
 * session (features/platform/platformAuth.ts) except the two pages that create one.
 */
async function platformRoute(context: APIContext, next: MiddlewareNext): Promise<Response> {
  context.locals.platform = true;
  const path = context.url.pathname.replace(/\/+$/, '') || '/';

  if (path === '/') return context.redirect('/platform', 303);
  // The dev-only routes (registered only by `astro dev`) carry their own BENCH_ENABLED + loopback guard, and the
  // import.meta.env.DEV test makes this branch disappear from production builds; _astro serves built assets.
  if ((import.meta.env.DEV && PLATFORM_HOST_DEV_PATHS.includes(path)) || path.startsWith('/_astro/')) return next();
  if (path !== '/platform' && !path.startsWith('/platform/')) return notFound();

  if (isForbiddenFormOrigin(context.request, context.url)) {
    return new Response(`Cross-site ${context.request.method} form submissions are forbidden`, { status: 403 });
  }

  const bucket = rateLimitBucket(context.request.method, path);
  if (bucket === 'auth') {
    try {
      if (!(await checkRateLimit(env.AUTH_RATE_LIMITER, context.request, path))) return rateLimitedResponse(path);
    } catch (error) {
      console.error(JSON.stringify({ event: 'rate_limit_error', bucket, path, message: error instanceof Error ? error.message : String(error) }));
    }
  }

  if (PLATFORM_PUBLIC.has(path)) return next();

  const operator = await resolveOperator(context.cookies.get(PLATFORM_COOKIE)?.value);
  if (operator.status === 'forbidden') {
    // A correctly signed session that does not carry the platform role (an owner or staff identity) is never served.
    return new Response(`Your role (${operator.role}) can't open the platform dashboard.`, {
      status: 403,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  if (operator.status === 'none') return context.redirect('/platform/login', 303);
  context.locals.platformAdmin = operator.email;
  context.locals.platformRole = operator.role;
  return next();
}

/** Everything on the platform host is private: never cached, never shared. */
function noStore(res: Response): Response {
  try {
    res.headers.set('cache-control', 'no-store');
    return res;
  } catch {
    const rebuilt = new Response(res.body, { status: res.status, statusText: res.statusText, headers: new Headers(res.headers) });
    rebuilt.headers.set('cache-control', 'no-store');
    return rebuilt;
  }
}

export const onRequest = defineMiddleware(async (context, next) => {
  ensureDevInstrumentation(env as unknown as { BENCH_ENABLED?: string });
  setLocalMailCapture((env as unknown as { BENCH_ENABLED?: string }).BENCH_ENABLED === '1');

  // ACME challenges, security.txt and the like are not store pages. They carry no tenant and no database access.
  if (context.url.pathname.startsWith('/.well-known/')) return next();

  // Pick the store by Host (case and port ignored). An unknown host is answered here, before the origin check,
  // settings, rate limiter, cache logic or any handler runs, so it makes no database call at all.
  const resolved = resolveHost(context.request.headers.get('host') ?? context.url.host);
  if (!resolved) return withSecurityHeaders(notFound());

  if (resolved.kind === 'platform') {
    const response = withSecurityHeaders(noStore(await platformRoute(context, next)));
    await drainUnreadBody(context.request);
    return response;
  }

  // Store hosts never serve the platform dashboard, whatever the registry says.
  const p = context.url.pathname;
  if (p === '/platform' || p.startsWith('/platform/') || p === '/api/platform' || p.startsWith('/api/platform/')) {
    return withSecurityHeaders(notFound());
  }
  const tenant = resolved.tenant;
  context.locals.tenant = tenant;
  // Everything below, including page rendering and waitUntil work, reads its database through tenantDb().
  return runWithTenant(tenant, async () => {
    const response = withSecurityHeaders(await route(context, next));
    await drainUnreadBody(context.request);
    return response;
  });
});

/**
 * Local development only (BENCH_ENABLED=1). Under `wrangler dev`, answering a POST without reading its body (a
 * redirect to sign-in, a 401/403/429) leaves the proxy's connection to workerd in a bad state and the NEXT request
 * fails with "Network connection lost". Reading the body first avoids it. Deployed Workers are not affected, so
 * nothing changes there.
 */
async function drainUnreadBody(request: Request): Promise<void> {
  if ((env as unknown as { BENCH_ENABLED?: string }).BENCH_ENABLED !== '1') return;
  if (request.method === 'GET' || request.method === 'HEAD' || request.bodyUsed || !request.body) return;
  try {
    await request.arrayBuffer();
  } catch {
    // The client went away; nothing to drain.
  }
}

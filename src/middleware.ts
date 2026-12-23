import { defineMiddleware, sequence } from 'astro:middleware';
import type { APIContext, MiddlewareNext } from 'astro';
import { env } from 'cloudflare:workers';
import { resolveAdmin } from './features/auth/adminSession';
import { sessionCookieName } from './features/auth/cookies';
import { type AuthScreen } from './features/auth/flow';
import { can, capabilityFor, isPublicAdminPath } from './features/auth/roles';
import { HAS_PUBLIC_POST_SQL } from './features/blog/db';
import { toDbTime } from './features/blog/validation';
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
import { ensureDevInstrumentation, getPlatformEntry } from './features/tenant/registry';
import { platformRobotsTxt } from './features/tenant/storeUrl';
import { draftPreviewAccess, draftPreviewRoute } from './features/storefront/draftPreview';
import { STYLEGUIDE_PATH, styleguideStatus } from './features/design/styleguide';
import { devPlatformAlias, devRootRedirect, platformNotFoundHtml } from './features/http/devEntry';
import { hstsHeader } from './features/http/hsts';
import { postedToken, resolveAddress, type Address } from './features/tenant/addressing';
import { ADDRESSING, getBaseOrigin, previewCarry, toPublicPath, toPublicSrcset, type LinkContext } from './config/addressing';
import { platformDb, runWithTenant, tenantDb } from './features/tenant/context';
import { resolveOperator } from './features/platform/platformAuth';
import { readSession } from './features/auth/store';
import { PLATFORM_HOST_DEV_PATHS } from './dev-routes/paths';
import { THEME_LIVE_SQL, toThemeInstall, type ThemeInstallRow } from './features/theme/installs';
import { getInstall } from './features/theme/db';
import { defaultSectionsFor, defaultsFor } from './features/theme/editor';
import { THEMES } from './themes/registry';
import { getFlags } from './config/flags';
import { redirectFor } from './features/redirects/redirects';
import { meterRequest } from './features/usage/meter';

/**
 * Admin auth gate. Protects the whole of /app: the admin UI (`/app/*`) and its API (`/app/api/*`).
 *
 * Multi-tenant build (M1): the single shared password, the "localhost dev is open" shortcut, the open bootstrap
 * wizard and the Cloudflare Access branch are gone. A request needs a host-only session cookie that this store
 * issued (features/auth/adminSession.ts), and the user's role must allow the path (features/auth/roles.ts).
 * Sessions are established by emailed single-use links (/app/login -> /app/verify) or, for the platform
 * operator, by a jump token (/app/jump). No password is ever verified on a request.
 */
function isAdminPath(pathname: string): boolean {
  return pathname === ADDRESSING.adminPrefix || pathname.startsWith(ADDRESSING.adminPrefix + '/');
}

function isProtected(pathname: string): boolean {
  return isAdminPath(pathname);
}

async function gate(context: APIContext, next: MiddlewareNext): Promise<Response> {
  // Runtime settings overlay (store name etc.) — only for HTML page requests, so
  // the storefront/admin can reflect wizard-set values without a redeploy. APIs and
  // static assets skip it (one indexed D1 read per page, not per asset/API call).
  const path = context.url.pathname;
  const inAdmin = isAdminPath(path);
  const draftRoute = draftPreviewRoute(path);
  const isDocument =
    !path.startsWith('/api/') &&
    !path.startsWith(`${ADDRESSING.adminPrefix}/api/`) &&
    !path.startsWith('/_') &&
    !path.startsWith('/partials/');
  if (isDocument) {
    // Storefront documents also need the header/footer menus and (tulid M2) the store's live theme install. All
    // three reads go in ONE batch so /cart, /checkout, /account, /order, and /pay — which are never
    // edge-cached — don't pay a second D1 round trip. The theme install adds a statement to the batch, not a trip.
    // Draft page/post preview is under /app (so the session cookie is sent) but it renders the storefront, which needs
    // the same menus, settings and live theme as a public page.
    const wantsMenus = !inAdmin || draftRoute !== null;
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
        const [settings, menus, themeLive, blog] = await settingsDb.batch<Record<string, string>>([
          settingsDb.prepare(STORE_SETTINGS_SQL),
          settingsDb.prepare(MENU_ITEMS_SQL),
          settingsDb.prepare(THEME_LIVE_SQL),
          // The header shows the Blog link only while the store has a public post (Customization 8): one index probe.
          settingsDb.prepare(HAS_PUBLIC_POST_SQL).bind(toDbTime(new Date())),
        ]);
        applySettingsAndMenus(settings, menus);
        context.locals.hasPublicPosts = (blog.results?.[0] as { has_posts?: number } | undefined)?.has_posts === 1;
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
  if (isDocument && !inAdmin) {
    const previewId = context.url.searchParams.get('preview_install');
    if (previewId && /^[A-Za-z0-9_-]{1,40}$/.test(previewId)) {
      const previewer = await resolveAdmin(adminSessionCookie(context));
      if (previewer && can(previewer.role, 'theme')) {
        const draft = await getInstall(tenantDb(), previewId).catch(() => null);
        if (draft) {
          context.locals.theme = draft;
          context.locals.themePreview = true;
        }
      }
    }
    // Template preview. ?preview_theme=<id> renders that bundled theme's defaults. Same gate as preview_install:
    // a signed-in admin who may edit themes. Unknown ids are ignored. Nothing is written to the database.
    const previewTheme = context.url.searchParams.get('preview_theme');
    if (
      !context.locals.themePreview &&
      previewTheme &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(previewTheme) &&
      Object.hasOwn(THEMES, previewTheme)
    ) {
      const previewer = await resolveAdmin(adminSessionCookie(context));
      if (previewer && can(previewer.role, 'theme')) {
        const entry = THEMES[previewTheme];
        context.locals.theme = {
          id: `pv_${entry.id}`,
          themeId: entry.id,
          themeVersion: entry.manifest.version,
          name: entry.manifest.name,
          role: 'live',
          settings: defaultsFor(entry.manifest.settings_schema),
          sections: defaultSectionsFor(entry.manifest),
          updatedAt: '1970-01-01T00:00:00.000Z',
        };
        context.locals.themePreview = true;
      }
    }
  }

  // First-run funnel: until the setup wizard is finished, send the STOREFRONT to it
  // too — the admin already redirects /app → /app/setup the same way. Skips
  // /app (its own gate), /api, and assets to avoid loops; only fires once settings
  // loaded and setup_complete isn't set.
  if (
    isDocument &&
    !inAdmin &&
    context.locals.settings &&
    !context.locals.settings.setupComplete
  ) {
    return context.redirect(`${ADDRESSING.adminPrefix}/setup`, 302);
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
      if (!(await checkRateLimit(limiter, context.request, path, context.locals.tenant?.id))) {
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

  if ((path.replace(/\/+$/, '') || '/') === STYLEGUIDE_PATH) {
    if (styleguideStatus(import.meta.env.DEV) === 404) return notFound();
    return next();
  }

  // Draft preview is inside /app so the cookie is sent, but a stranger is a 404, not a redirect to the sign-in page.
  // The row itself is loaded by the route from this store's database, so another store's admin finds nothing.
  if (draftRoute) {
    const previewer = await resolveAdmin(adminSessionCookie(context));
    const id = draftPreviewAccess(
      context.request.headers.get('cookie'),
      draftRoute.id,
      draftRoute.kind,
      previewer,
    );
    if (!id || !previewer) return notFound();
    context.locals.admin = previewer;
    context.locals.themePreview = true;
    if (draftRoute.kind === 'page') context.locals.pagePreview = id;
    else context.locals.postPreview = id;
    return next();
  }

  // The pages that establish a session are reachable without one.
  if (isPublicAdminPath(path)) return next();

  // Everything else under /app (pages and /app/api) needs a valid session for THIS host, and a role that may do it.
  const admin = await resolveAdmin(adminSessionCookie(context));
  if (!admin) {
    // Humans go to the sign-in form, API callers get 401.
    if (path.startsWith('/api/')) return new Response('Authentication required.', { status: 401 });
    return context.redirect(`${ADDRESSING.adminPrefix}/login`, 303);
  }
  if (admin.limited) {
    if (path === '/app/reset' || path === '/app/logout') {
      context.locals.admin = admin;
      return next();
    }
    return context.redirect(`${ADDRESSING.adminPrefix}/reset`, 303);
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

async function route(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const rewritten = context.url.pathname;
  // Cache policy uses the URL the visitor requested. A theme preview is rewritten onto a storefront path, and
  // that inner path must not be stored as a public page.
  const original = context.locals.requestPath ?? rewritten;
  const productError = rewritten.startsWith('/products/') && context.url.searchParams.has('error');

  let response = isForbiddenFormOrigin(context.request, context.url)
    ? new Response(`Cross-site ${context.request.method} form submissions are forbidden`, {
        status: 403,
      })
    : await gate(context, next);

  // A draft preview is for one signed-in admin: never shared-cacheable, never tagged for purge, never indexed.
  if (context.locals.themePreview) return withPreviewHeaders(response);

  // Workers Caching heuristically stores headerless responses, so make every
  // response explicit: only allowlisted public successes/301s are shared.
  const cacheControl = responseCacheControl(
    original,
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

  const tenantId = context.locals.tenant?.id;
  const cacheTags = tenantId ? responseCacheTags(original, response.status, tenantId) : [];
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
function withPreviewHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set('cache-control', 'private, no-store');
  headers.set('x-robots-tag', 'noindex, nofollow');
  headers.delete('cache-tag');
  headers.set('x-frame-options', 'SAMEORIGIN');
  headers.set('content-security-policy', frameAncestorsSelf(headers.get('content-security-policy')));
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/** Keep an existing CSP and force frame-ancestors 'self' so an admin preview can be iframed by this origin only. */
function frameAncestorsSelf(csp: string | null): string {
  const rest = (csp ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part !== '' && !/^frame-ancestors\b/i.test(part));
  return [...rest, "frame-ancestors 'self'"].join('; ');
}

// Response hardening. HSTS is separate: only the platform host and a verified custom domain, and only over HTTPS.
const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff', // don't MIME-sniff responses
  'x-frame-options': 'DENY', // block framing (clickjacking) — nothing here is meant to be embedded
};

function hstsFor(request: Request, address: Address): string | null {
  const url = new URL(request.url);
  const base = getBaseOrigin();
  return hstsHeader({
    protocol: url.protocol,
    hostname: url.hostname,
    platformHostname: base ? new URL(base).hostname : null,
    verifiedCustomDomain: address.kind === 'tenant' && address.mode === 'host',
  });
}

/** Add the security headers, rebuilding when the response's headers are immutable
 *  (e.g. a Response.redirect to a payment provider, or a Cache API hit). */
function withSecurityHeaders(res: Response, request: Request, address: Address): Response {
  const headers: Record<string, string> = { ...SECURITY_HEADERS };
  const previewFrame = address.kind === 'tenant' && address.preview;
  if (previewFrame || res.headers.get('x-frame-options') === 'SAMEORIGIN') {
    headers['x-frame-options'] = 'SAMEORIGIN';
    headers['content-security-policy'] = frameAncestorsSelf(res.headers.get('content-security-policy'));
  }
  const hsts = hstsFor(request, address);
  if (hsts) headers['strict-transport-security'] = hsts;
  try {
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    return res;
  } catch {
    const rebuilt = new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: new Headers(res.headers),
    });
    for (const [k, v] of Object.entries(headers)) rebuilt.headers.set(k, v);
    return rebuilt;
  }
}

const notFound = () =>
  new Response(platformNotFoundHtml(import.meta.env.DEV), {
    status: 404,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
  });

const PLATFORM_PUBLIC = new Set([
  `${ADDRESSING.operatorPrefix}/login`,
  `${ADDRESSING.operatorPrefix}/code`,
  `${ADDRESSING.operatorPrefix}/forgot`,
  `${ADDRESSING.operatorPrefix}/reset`,
  `${ADDRESSING.operatorPrefix}/verify`,
]);

/**
 * The platform dashboard's hostname (a non-store registry entry). No tenant scope, no store database, no storefront
 * code: only /op pages, the operator sign-in, and the dev-only link viewer. Everything needs an operator
 * session (features/platform/platformAuth.ts) except the two pages that create one.
 */
async function platformRoute(context: APIContext, next: MiddlewareNext): Promise<Response> {
  context.locals.platform = true;
  const path = context.url.pathname.replace(/\/+$/, '') || '/';

  // The dev-only routes (registered only by `astro dev`) carry their own BENCH_ENABLED + loopback guard, and the
  // import.meta.env.DEV test makes this branch disappear from production builds; _astro serves built assets.
  if ((import.meta.env.DEV && PLATFORM_HOST_DEV_PATHS.includes(path)) || path.startsWith('/_astro/')) return next();
  if (path !== ADDRESSING.operatorPrefix && !path.startsWith(ADDRESSING.operatorPrefix + '/')) return notFound();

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

  const operatorCookie = context.cookies.get(sessionCookieName('operator', context.url.protocol === 'https:'))?.value;
  const operatorRow = await readSession(operatorCookie, 'operator');
  if (operatorRow && operatorRow.purpose !== 'session') {
    if (path === `${ADDRESSING.operatorPrefix}/logout`) return next();
    return context.redirect(`${ADDRESSING.operatorPrefix}/reset`, 303);
  }
  const operator = await resolveOperator(operatorCookie);
  if (operator.status === 'forbidden') {
    // A correctly signed session that does not carry the platform role (an owner or staff identity) is never served.
    return new Response(`Your role (${operator.role}) can't open the platform dashboard.`, {
      status: 403,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  if (operator.status === 'none') return context.redirect(`${ADDRESSING.operatorPrefix}/login`, 303);
  context.locals.platformAdmin = operator.email;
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

// ── addressing ────────────────────────────────────────────────────────────────────────────────────────────────

/** 301 for a GET or HEAD; 308 for anything with a body, so a POST to a retired path is replayed, not turned into a GET. */
function redirectTo(context: APIContext, to: string, temporary = false): Response {
  const bodyless = context.request.method === 'GET' || context.request.method === 'HEAD';
  const status = temporary ? (bodyless ? 302 : 307) : bodyless ? 301 : 308;
  const search = context.url.search;
  const location = to.includes('?') && search ? `${to}&${search.slice(1)}` : to + search;
  return new Response(null, { status, headers: { location, 'cache-control': 'no-store' } });
}

function adminSessionCookie(context: APIContext): string | undefined {
  return context.cookies.get(sessionCookieName('admin', context.url.protocol === 'https:'))?.value;
}

function platformAuthScreen(pathname: string): AuthScreen | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/app/login') return 'login';
  if (path === '/app/code') return 'code';
  if (path === '/app/forgot') return 'forgot';
  if (path === '/app/reset') return 'reset';
  if (path === '/app/logout') return 'logout';
  if (path === '/app/security') return 'security';
  if (path === '/app/stores') return 'stores';
  return null;
}

/**
 * Rate limit and origin check for /app sign-in on the platform host, before the page renders.
 * The page itself draws the screen. A path that is not a sign-in page still goes to login.
 */
async function platformSignInGate(context: APIContext): Promise<Response | null> {
  const path = context.url.pathname.replace(/\/+$/, '') || '/';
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
  return null;
}

interface RewriterElement {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}
interface Rewriter {
  on(selector: string, handlers: { element(el: RewriterElement): void }): Rewriter;
  transform(response: Response): Response;
}

const LINK_ATTRIBUTES = ['href', 'action', 'src', 'formaction', 'poster', 'data-href'];

/**
 * Write a response's STOREFRONT links back as public paths. Storefront pages are written against the page tree
 * (`/products/x`, `/cart`); a path-mode visitor must see `/s/<slug>/products/x`, and a draft preview keeps its links
 * under `/app/preview`. /app, /app/api and /op links are written as public paths already (adminPath, adminApiPath,
 * operatorPath in config/addressing.ts) and are not rewritten.
 *
 * What this still does, and why:
 *   - the Location header of every redirect is mapped (same rules as below);
 *   - HTML goes through HTMLRewriter only when a mapping can change something: path mode (storeBase is '/s/<slug>')
 *     or a draft preview. A store on its own hostname and the operator console are never rewritten.
 * Storefront markup that predates storeUrl() (features/tenant/storeUrl.ts) is the reason this is not gone. JSON
 * bodies, emails and client-side script are NOT rewritten; they must use the helpers.
 */
function withPublicLinks(response: Response, links: LinkContext, requestOrigin: string, rewriteHtml: boolean): Response {
  let out = response;
  const location = out.headers.get('location');
  if (location) {
    let mapped = location;
    if (location.startsWith('/')) mapped = toPublicPath(location, links);
    else if (location.startsWith(requestOrigin + '/')) mapped = requestOrigin + toPublicPath(location.slice(requestOrigin.length), links);
    if (mapped !== location) {
      const headers = new Headers(out.headers);
      headers.set('location', mapped);
      out = new Response(out.body, { status: out.status, statusText: out.statusText, headers });
    }
  }
  const HtmlRewriter = (globalThis as unknown as { HTMLRewriter?: new () => Rewriter }).HTMLRewriter;
  if (!rewriteHtml || !HtmlRewriter || !out.body || !(out.headers.get('content-type') ?? '').includes('text/html')) return out;
  let rewriter = new HtmlRewriter();
  for (const attribute of LINK_ATTRIBUTES) {
    rewriter = rewriter.on(`[${attribute}]`, {
      element(el) {
        const value = el.getAttribute(attribute);
        if (!value) return;
        const mapped = toPublicPath(value, links);
        if (mapped !== value) el.setAttribute(attribute, mapped);
      },
    });
  }
  rewriter = rewriter.on('[srcset]', {
    element(el) {
      const value = el.getAttribute('srcset');
      if (!value) return;
      const mapped = toPublicSrcset(value, links);
      if (mapped !== value) el.setAttribute('srcset', mapped);
    },
  });
  return rewriter.transform(out);
}

/**
 * First middleware: one usage point per request when the flag is on. Off does no work.
 * It runs before addressing so an early answer (unknown host, redirect) is counted too.
 */
const usage = defineMiddleware((context, next) => meterRequest({ enabled: () => getFlags().usageMetering, dataset: () => env.USAGE, now: () => Date.now() }, context, () => next()));

/**
 * Second middleware: decide what the request is for (features/tenant/addressing.ts) and hand the page tree its own
 * path. Host first, then path. An unknown host or path is answered here, before the origin check, settings, rate
 * limiter, cache logic or any handler runs, and makes no store-data call. Lookups are cached per isolate for 60 s.
 */
const addressing = defineMiddleware(async (context, next) => {
  ensureDevInstrumentation(env as unknown as { BENCH_ENABLED?: string });

  // ACME challenges, security.txt and the like are not store pages. They carry no tenant and no database access.
  if (context.url.pathname.startsWith('/.well-known/')) return next();

  if ((context.url.pathname.replace(/\/+$/, '') || '/') === STYLEGUIDE_PATH && styleguideStatus(import.meta.env.DEV) === 404) {
    return withSecurityHeaders(notFound(), context.request, { kind: 'notfound' });
  }

  // Dev only: http://localhost:8787/ is the front door. Production has no such redirect.
  if (import.meta.env.DEV) {
    const entry = devRootRedirect({
      dev: true,
      hostname: context.url.hostname,
      port: context.url.port,
      pathname: context.url.pathname,
    });
    if (entry) {
      return withSecurityHeaders(
        new Response(null, {
          status: 302,
          headers: { location: entry, 'cache-control': 'private, no-store' },
        }),
        context.request,
        { kind: 'notfound' },
      );
    }
  }

  // The URL the visitor used. route() sees the rewritten page-tree path, and cache policy must not.
  context.locals.requestPath = context.url.pathname;

  // Dev only: localhost is the same platform host as platform.localhost, so /op and /app work on the entry URL.
  let host = context.request.headers.get('host') ?? context.url.host;
  if (import.meta.env.DEV) {
    const alias = devPlatformAlias({
      dev: true,
      hostname: context.url.hostname,
      platformHost: getPlatformEntry()?.hostnames[0] ?? null,
    });
    if (alias) host = alias;
  }

  const address = await resolveAddress(
    {
      host,
      pathname: context.url.pathname,
      searchParams: context.url.searchParams,
      bodyToken: await postedToken(context.request, context.url.pathname),
      adminCookie: adminSessionCookie(context),
      baseOrigin: getBaseOrigin(),
    },
    platformDb(),
  );

  switch (address.kind) {
    case 'notfound': {
      const missing = notFound();
      if (draftPreviewRoute(context.url.pathname)) {
        missing.headers.set('cache-control', 'private, no-store');
        missing.headers.set('x-robots-tag', 'noindex, nofollow');
      }
      return withSecurityHeaders(missing, context.request, address);
    }
    case 'redirect':
      return withSecurityHeaders(redirectTo(context, address.to, address.temporary), context.request, address);
    case 'landing':
      // There is no public landing page yet: the platform host's front door is the operator console.
      return withSecurityHeaders(redirectTo(context, ADDRESSING.operatorPrefix, true), context.request, address);
    case 'platform-signin': {
      const gated = await platformSignInGate(context);
      if (gated) return withSecurityHeaders(gated, context.request, address);
      const path = context.url.pathname.replace(/\/+$/, '') || '/';
      if (!address.invalidLink && !platformAuthScreen(path)) {
        return withSecurityHeaders(context.redirect(`${ADDRESSING.adminPrefix}/login`, 303), context.request, address);
      }
      return withSecurityHeaders(await next(), context.request, address);
    }
    case 'platform-robots': {
      // Lists no store: the platform host does not tell an anonymous visitor which stores it serves.
      const body = platformRobotsTxt(getBaseOrigin() || context.url.origin);
      return withSecurityHeaders(
        new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' } }),
        context.request,
        address,
      );
    }
    case 'passthrough':
      context.locals.address = address;
      return next();
  }

  context.locals.address = address;
  const origin = context.url.origin;
  const inner = address.inner;
  // The page tree is routed by its own paths. next(Request) re-routes without running this middleware again.
  const response =
    inner === context.url.pathname
      ? await next()
      : await next(new Request(new URL(inner + context.url.search, context.url), context.request));
  // Inside a theme preview every storefront link keeps the previewed theme (see LinkContext.carry).
  const links =
    address.kind === 'tenant' && address.preview ? { ...address.links, carry: previewCarry(context.url.searchParams) } : address.links;
  const rewriteHtml =
    (address.kind === 'tenant' && address.preview) || (links.storeBase !== null && links.storeBase !== '');
  return withPublicLinks(response, links, origin, rewriteHtml);
});

/** Third middleware: serve the request the first one resolved. `context.url` is now the page-tree path. */
const serve = defineMiddleware(async (context, next) => {
  const address = context.locals.address;
  // Only /.well-known reaches here unresolved.
  if (!address) return next();

  if (address.kind !== 'tenant') {
    const response = withSecurityHeaders(noStore(await platformRoute(context, next)), context.request, address);
    await drainUnreadBody(context.request);
    return response;
  }

  const tenant = address.tenant;
  context.locals.tenant = tenant;
  // Everything below, including page rendering and waitUntil work, reads its database through tenantDb().
  return runWithTenant(tenant, async () => {
    const response = withSecurityHeaders(await oldAddressRedirect(context, await route(context, next)), context.request, address);
    await drainUnreadBody(context.request);
    return response;
  });
});

const underPrefix = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/**
 * A storefront 404 for a GET or HEAD that an old address explains (the store's redirects table, then the Shopify path
 * rules) becomes a 301 with the query kept. One query, and only on a 404; any error keeps the 404. The Location is
 * root-relative, and withPublicLinks maps it for path mode like every other redirect.
 */
async function oldAddressRedirect(context: APIContext, response: Response): Promise<Response> {
  if (response.status !== 404) return response;
  const method = context.request.method;
  if (method !== 'GET' && method !== 'HEAD') return response;
  const path = context.url.pathname;
  if (underPrefix(path, ADDRESSING.adminPrefix) || underPrefix(path, '/api') || underPrefix(path, '/hooks')) return response;
  try {
    const target = await redirectFor(tenantDb(), path);
    return target ? redirectTo(context, target) : response;
  } catch (error) {
    console.error(JSON.stringify({ event: 'redirect_lookup_error', path, message: error instanceof Error ? error.message : String(error) }));
    return response;
  }
}

export const onRequest = sequence(usage, addressing, serve);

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

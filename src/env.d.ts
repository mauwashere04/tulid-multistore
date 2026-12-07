/// <reference types="astro/client" />

// Raw .sql imports (Vite `?raw`) — used to run seed files at runtime (see
// src/features/seed/demo.ts). `types` in tsconfig.json overrides the default
// lib set, so declare it explicitly rather than relying on vite/client.
declare module '*.sql?raw' {
  const content: string;
  export default content;
}

// AsyncLocalStorage from the Workers Node.js compatibility layer (nodejs_compat is on in wrangler.jsonc). Declared
// here, narrowly, rather than adding @types/node: src/features/tenant/context.ts is the only user.
declare module 'node:async_hooks' {
  export class AsyncLocalStorage<T> {
    run<R>(store: T, callback: () => R): R;
    getStore(): T | undefined;
  }
}

// Two fs functions, declared narrowly for the tenant isolation test, which reads migrations-pool/*.sql from disk.
declare module 'node:fs' {
  export function readdirSync(path: string | URL): string[];
  export function readFileSync(path: string | URL, encoding: 'utf8'): string;
}

// Cloudflare extends the browser CacheStorage surface with the colo-local
// default cache. The DOM lib does not declare it, so merge only that property.
interface CacheStorage {
  readonly default: Cache;
}

// Astro 7 + @astrojs/cloudflare v14: bindings are accessed via
//   import { env } from 'cloudflare:workers'
// and `env` is typed as Cloudflare.Env. Declare the shape here.
// Minimal shape of the Cloudflare Images binding — just what optimizeUpload uses.
interface ImagesBindingMin {
  input(stream: ReadableStream): {
    transform(opts: { width?: number; height?: number }): {
      output(opts: { format: string; quality?: number }): Promise<{ response(): Response }>;
    };
  };
}

// Set by src/middleware.ts after verifying a Cloudflare Access JWT (Layer 2).
// Extends the adapter Runtime so `locals.cfContext` (the ExecutionContext) is
// typed — used for ctx.waitUntil edge-caching in src/pages/images/[...key].ts.
type CloudflareRuntime = import('@astrojs/cloudflare').Runtime;
declare namespace App {
  interface Locals extends CloudflareRuntime {
    /** The signed-in admin, set by the middleware for every /app and /app/api request that passed the gate. */
    admin?: import('./features/auth/adminSession').AdminIdentity;
    /** Runtime settings overlay (store name etc.), loaded once per request. */
    settings?: import('./features/settings/db').StoreSettings;
    /** Resolved header/footer navigation, batched with settings so uncached
     *  routes (/cart, /checkout, /account) pay no extra round trip. */
    menus?: import('./features/navigation/db').Menus;
    /** True when the store has at least one public blog post (published, date passed): the header shows the Blog link.
     *  Read in the same batch as settings and menus. Storefront documents only; absent = no link. */
    hasPublicPosts?: boolean;
    /** The store's live theme install (theme_installs, role 'live'), read in the same batch as settings and menus.
     *  Undefined when the store has no install row or the table is not migrated yet. Storefront documents only. */
    theme?: import('./features/theme/installs').ThemeInstall;
    /** True when `theme` is a DRAFT shown through ?preview_install=<id> to a signed-in admin who may edit themes,
     *  or when a draft page/post is open at /app/preview/page|post/<id>. The response is then private and
     *  uncacheable. Never set for customers. */
    themePreview?: boolean;
    /** The page_ public id an admin is previewing at /app/preview/page/<id>, unpublished or not.
     *  Also sets themePreview, so the response is private and uncacheable. Never set for customers. */
    pagePreview?: string;
    /** The post_ public id an admin is previewing at /app/preview/post/<id>, draft or scheduled.
     *  Also sets themePreview, so the response is private and uncacheable. Never set for customers. */
    postPreview?: string;
    /** The pathname the visitor requested, before the page-tree rewrite. Cache policy uses this, not the inner path. */
    requestPath?: string;
    /** The tenant resolved from the Host header (src/features/tenant/registry.ts). Set for every request that
     *  reaches a page; unknown hosts are answered 404 before any handler runs. Read the tenant's database with
     *  tenantDb() from src/features/tenant/context.ts. */
    tenant?: import('./features/tenant/registry').TenantEntry;
    /** What the request is for and how its links are written back (src/features/tenant/addressing.ts). Set by the
     *  first middleware for every request except /.well-known; pages normally need only `tenant`. */
    address?: Exclude<
      import('./features/tenant/addressing').Address,
      { kind: 'notfound' | 'redirect' | 'landing' | 'platform-robots' | 'platform-signin' }
    >;
    /** True on the platform dashboard's hostname (a non-store registry entry). There is no tenant and no tenant
     *  database in that scope; store hosts never set it. */
    platform?: boolean;
    /** The signed-in platform operator's email, set by the middleware on platform pages that passed the gate. */
    platformAdmin?: string;
  }
}

declare namespace Cloudflare {
  interface Env {
    // The pooled database: every store's rows (tenant_id on each) plus the tenant registry. There is no per-store
    // binding and no shared `DB` binding; application code reaches it only through tenantDb() / platformDb()
    // (src/features/tenant/context.ts). tenants.shard names the binding that holds a store, DB_POOL for all today.
    DB_POOL: import('@cloudflare/workers-types').D1Database;
    // Platform dashboard (src/features/platform). PLATFORM_KV holds jobs, sign-in nonces and mock-provisioner state.
    PLATFORM_KV: import('@cloudflare/workers-types').KVNamespace;
    // Comma separated operator emails allowed to sign in on the platform host.
    PLATFORM_ADMINS?: string;
    // The platform host's origin, e.g. https://storepier.<account>.workers.dev (src/config/addressing.ts). Path-mode
    // stores live under it at /s/<slug>. Unset = any host that is not a store's own hostname is the platform host.
    STOREPIER_BASE_ORIGIN?: string;
    // Worker SECRET: the platform's Brevo API key (src/features/email/brevo.ts). Set with
    // `wrangler secret put BREVO_API_KEY`; never in wrangler.jsonc. Unset = the Brevo adapter is off.
    BREVO_API_KEY?: string;
    // The verified sender address on the platform's Brevo account. Not a secret.
    BREVO_SENDER_EMAIL?: string;
    // 'hosted' or 'selfhost' (the default). src/config/edition.ts. Not a secret: set it in wrangler.jsonc `vars`.
    STOREPIER_EDITION?: string;
    // Worker SECRET: the master key that wraps every store's data key (src/features/secrets/envelope.ts). Base64 of
    // 32 random bytes. Set with `wrangler secret put STOREPIER_MASTER_KEY`, and in .dev.vars locally; NEVER in
    // wrangler.jsonc or any committed file, and never in D1.
    STOREPIER_MASTER_KEY?: string;
    // Dev-only: set to '1' in .dev.vars to enable /api/dev-bench and /api/dev-tenants on loopback hosts.
    BENCH_ENABLED?: string;
    // Dev-only: set to '1' in .dev.vars to turn the demo payment rail on. Off (absent) in any deployed Worker.
    ENABLE_DEMO_RAIL?: string;
    BUCKET: import('@cloudflare/workers-types').R2Bucket;
    // Optional product/blog import queue (wrangler.template.jsonc). Absent in local dev and e2e:
    // the import page then finishes the import in the browser instead of the queue.
    IMPORT_QUEUE?: import('@cloudflare/workers-types').Queue<{ jobId: string }>;
    FILES: import('@cloudflare/workers-types').R2Bucket;
    // Native edge counters for anonymous credential and paid-provider abuse.
    // Optional in the type so an older custom config fails open during upgrade;
    // the provisioning template and active project config declare them.
    AUTH_RATE_LIMITER?: import('@cloudflare/workers-types').RateLimit;
    CHECKOUT_RATE_LIMITER?: import('@cloudflare/workers-types').RateLimit;
    SEARCH_RATE_LIMITER?: import('@cloudflare/workers-types').RateLimit;
    // Per-store request counts (src/features/usage/meter.ts). Optional like the rate
    // limiters: a config without the binding leaves the meter idle. Local dev discards writes.
    USAGE?: import('@cloudflare/workers-types').AnalyticsEngineDataset;
    // Worker SECRET for the usage rollup (features/usage/rollup.ts): the account id.
    // Set with `wrangler secret put CF_ACCOUNT_ID`; never in wrangler.jsonc. Unset = the rollup skips.
    CF_ACCOUNT_ID?: string;
    // Worker SECRET for the usage rollup (features/usage/rollup.ts): an API token with Account
    // Analytics: Read. Set with `wrangler secret put CF_ANALYTICS_TOKEN`; never in wrangler.jsonc.
    // Unset = the rollup skips.
    CF_ANALYTICS_TOKEN?: string;
    // Worker SECRETS for owner self-serve domains (src/features/domains/saas.ts). Set with
    // `wrangler secret put SAAS_ZONE_ID`, `wrangler secret put SAAS_CNAME_TARGET` and
    // `wrangler secret put CF_SAAS_API_TOKEN`. Never in wrangler.jsonc and never in D1.
    // Unset = owner self-serve stays unavailable. Developer-connected domains do not read these.
    SAAS_ZONE_ID?: string;
    SAAS_CNAME_TARGET?: string;
    CF_SAAS_API_TOKEN?: string;
    // Optional: Cloudflare Images binding for upload optimization (needs
    // Transformations enabled). Absent = uploads stored as-is (imageOptimize.ts
    // guards + falls back), so the free-plan default config omits it.
    IMAGES?: ImagesBindingMin;
    // Semantic search (config.search.provider='vector'). Present only when bound:
    // AI = Workers AI (embeddings); VECTORIZE = the Vectorize index. Both optional
    // so the default FTS path needs neither.
    AI?: import('@cloudflare/workers-types').Ai;
    VECTORIZE?: import('@cloudflare/workers-types').VectorizeIndex;
    // Search backend selector (overrides config.search.provider): 'fts' | 'vector'.
    SEARCH_PROVIDER?: string;
    STORE_NAME: string;
    // Fallback IANA time zone; setup/admin settings store the runtime override.
    TIME_ZONE?: string;
    // Absolute base URL for product images (e.g. an R2 custom domain) so they
    // bypass the Worker's /images route. Absent = serve via /images.
    IMAGE_BASE_URL?: string;
    /** This store's MCP endpoint, advertised in llms.txt. Unset = not advertised. */
    MCP_URL?: string;
    // (CANONICAL_ORIGIN is gone: each store's public origin is tenants.canonical_origin in the registry, read with
    // canonicalOrigin() from tenant/context.)
    // Admin auth (src/middleware.ts): there is no admin password and no ADMIN_PASSWORD env var. Admins sign in
    // with an emailed single-use link and hold an HMAC-signed session cookie; the first owner of a store is
    // created by an invitation (src/features/auth).
    CF_ACCESS_TEAM_DOMAIN?: string; // unused; Cloudflare Access is not wired in
    CF_ACCESS_AUD?: string;
    // Cloudflare Turnstile (bot protection on admin login + customer sign-in) is configured
    // in Admin → Settings → Bot protection: enabled + sitekey are D1 settings, the
    // secret is in the encrypted vault. No env vars.
    //
    // ALL provider keys (Stripe, OpenNode, Lightning, Resend, Turnstile) and their
    // config (default rail, Lightning backend + node URLs) are set in the admin
    // dashboard now — keys in the encrypted D1 vault, config in D1 settings.
    // There are NO provider env vars; two Worker secrets are required below and
    // the cache-purge secret between them is optional.
    //
    // Customer accounts and the remaining signed tokens (invites, jumps). Set via
    // wrangler secret; never commit the value.
    AUTH_SECRET?: string;
    // Pepper mixed into password hashes (PBKDF2). A Worker secret. Never log it,
    // never commit it, never put it in D1. `wrangler secret put AUTH_PASSWORD_PEPPER`.
    AUTH_PASSWORD_PEPPER?: string;
    // Optional dedicated secret for the signed post-deploy cache purge. Prefer
    // this on long-lived instances so deploy access never requires distributing
    // or rotating AUTH_SECRET. The deploy command accepts AUTH_SECRET as a
    // compatibility fallback.
    CACHE_PURGE_SECRET?: string;
    // Key-encryption key (KEK) for the at-rest payment-key vault in D1
    // (src/features/secrets). REQUIRED to store/use any provider key — without it
    // the vault is dormant and the store runs demo-only. The KEK itself NEVER goes
    // in D1 — set it with `wrangler secret put SECRETS_KEK` (e.g.
    // `openssl rand -base64 32`); provision-cf/-local set it automatically.
    SECRETS_KEK?: string;
    // Cloudflare Email Sending binding — present only when a sender domain is
    // onboarded (Workers paid plan). Optional so getEmailProvider() can no-op.
    // (The Resend API key is NOT an env var — it's set in the admin dashboard and
    // stored in the encrypted D1 vault. See features/secrets/store.ts.)
    EMAIL?: import('./features/email/cloudflare').EmailBinding;
  }
}

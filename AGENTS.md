# AGENTS.md — working on minshop

A guide for contributors and automated tooling making changes to minshop: a
small, full-Cloudflare ecommerce store (Astro 7 SSR on Workers + D1 + R2 +
Stripe / Lightning). Read this before editing. It's the map, the rules, the
recipes, and the traps.

## The loop (Storepier)

## Command rules (no other commands)
Allowed, no args, PowerShell: npm run round:start | npm run e2e:fast | npm run milestone | npm run build | npm run test:changed | npm run e2e:setup.
Only when the prompt says so: npm test | npm run check | npm run e2e:smoke | npm run e2e | npm run e2e:p1 | npm run e2e:p2 | npm run e2e:p3 | npm run e2e:p4 | npm run milestone:full.
No pipes, no npx, no extra args, no git commands (commits only through npm run milestone). Never push. Never use --remote or touch remote D1. Never run npm run verify or deploy.
GFG launch (2026-12-05): milestone prompts live in C:\dev\grok-bot-assets\tulid\storepier\gfg-launch\ (source of truth; start at 00-START-HERE.md). Provision and deploy stay Mau's Git Bash steps; agents never run them.
Use built-in file tools to read/search/edit, not shell commands.

## Test plan (every build session)
0. FIRST action of the session, before reading anything: run `npm run round:start` (starts the timing log).
1. Make ALL edits for every screen in the prompt first. Between screens run nothing; run `npm run build` only if you changed a shared component or layout.
2. Tag the round's spec test(s) `@round` (remove @round from older specs). Sign-in stays covered by `@signin`.
3. Stop any npm run dev you started. Run `npm run e2e:fast` once.
4. Write .milestone-msg, run `npm run milestone` once (it runs test:changed, check, build, then commits as mauwashere04 <mauricealforque@gmail.com> and prints the timing table). Do not run those steps separately first.
5. If a command fails: fix the cause (the class, not the instance), re-run only that command. Never re-run a passing command. Never raise timeouts.
6. If e2e:fast fails on leftover data (duplicate names, missing seed rows), run `npm run e2e:smoke` once (it resets the DB).
7. The final report always ends with the timing table exactly as milestone printed it (with its Total row).

npm run verify, npm run e2e and npm run milestone:full run only before a push, never during a build session.

Other commands: `npm run dev` (astro dev), `npm run preview` (wrangler dev =
production mode), `npm run db:migrate` / `npm run db:seed` (the local pooled D1 and
the sample stores), `npm run add-store` (a new local store), `npm test`. The README
has a "Scripts" section listing every script.

### Inspecting local data: use Local Explorer, not the CLI

Any local dev server (`npm run dev`, `npm run preview`) serves Cloudflare's
Local Explorer — a UI at `/cdn-cgi/explorer` and a self-describing REST API at
`/cdn-cgi/explorer/api` covering D1, KV, R2, Durable Objects and Workflows.
It reads the same local state the app does, with no setup.

Prefer it over `npx wrangler d1 execute --local` for reads and fixture setup:
that spawns a process each time (~1.2s) where this is an HTTP call (~0.02s) —
roughly 70x, which is the difference between checking state freely and avoiding
it. `GET /cdn-cgi/explorer/api` returns the OpenAPI spec, so the endpoints are
discoverable rather than memorized. The D1 database id is the binding name, and every
store lives in the one pooled database (`DB_POOL`), so scope reads by `tenant_id`:

```sh
curl -s localhost:4321/cdn-cgi/explorer/api/d1/database/DB_POOL/raw \
  -H 'content-type: application/json' \
  -d '{"sql":"SELECT tenant_id, status, COUNT(*) FROM orders GROUP BY tenant_id, status"}'
```

Local only, and unauthenticated on the dev origin — it is never exposed on a
deployed Worker, but do not bind a dev server to a public interface. Anything
touching `--remote` still goes through wrangler. The API reports itself as
version `0.0.1`, so use it for working loops, not as the basis of a test gate.

## Customizing a cloned shop

Use the narrowest customization surface that fits the change:

1. **Admin → Settings** for runtime settings: store identity, time zone,
   storefront toggles, payment rails, email, bot protection, and search. These
   values live in D1 and apply without a deploy.
2. **`src/store.config.ts`** for versioned, build-time settings: currency,
   shipping zones and rates, image dimensions, order numbering, and
   template-only features. Override only changed keys; never customize
   `src/config.ts` defaults directly.
3. **`src/themes/<theme>/tokens.css`** for brand colors, fonts, surfaces, and
   corner radii — each theme owns its `@theme` block. `src/styles/overrides.css` is a
   normally-empty override layer applied after the theme's tokens. Keep
   structural styles in `src/styles/base.css` and avoid restyling individual
   components when a shared token will do.
4. **`public/favicon.svg`** for the browser icon. Products, categories, images,
   and other catalog content belong in the admin, not source files.
5. **`wrangler.jsonc`** for optional infrastructure bindings such as image
   optimization, semantic search, and email delivery. Keep optional bindings
   disabled unless the corresponding feature is configured.

Provider credentials belong in Admin → Settings, where the secret vault stores
them encrypted. Deployment-only secrets belong in the platform secret store.
Never put real credentials, customer data, payment data, personal paths, or
local environment files in the repository.

Before handing off a customized shop, run `npm run verify` and review
`git diff --check` plus `git status --short`. Add a new numbered migration for
schema changes; never rewrite a migration that may already have run.

## Architecture in one screen

**Feature folders (vertical slices).** Each owns its data access, types, and
components. Deleting a folder still builds.

```
src/
  config.ts              SCHEMA + DEFAULTS (upstream-owned). getConfig() = source of truth.
  store.config.ts        build-time shop overrides, deep-merged on top
  styles/overrides.css   post-theme override layer (normally empty; theme tokens live in themes/<theme>/tokens.css)
  middleware.ts          addressing (host → store, /s/<slug>), the admin gate (fail-closed), rate limits, generic platform sign-in
  config/addressing.ts   the ONE definition of the public layout (/s, /app, /op, /api/v1, /hooks) and the retired-path redirects
  env.d.ts               Cloudflare.Env binding/secret types
  layouts/               Layout.astro (storefront), AdminLayout.astro
  features/
    products/  db · form · image · ProductForm.astro · sort · search · stock · slug
    orders/    db · number · reservations (atomic checkout stock holds)
    payments/  provider (port) · stripe · opennode · lightning-provider · index (factory)
               lightning/  backend (port) · phoenixd · lnbits · index · rate · pending
    shipping/  calculator (zones + ShippingCalculator port)
    storage/   provider (port) · r2 · index (factory)
    email/     provider (port) · resend · cloudflare · index (factory) · orderConfirmation
    auth/      links (signed single-use sign-in/invite links) · signin (the generic request flow) · signinPages (neutral
               pages + the one sign-in wording) · adminSession · rateLimit · turnstile · Turnstile.astro · access (CF Access JWT)
    tenant/    context (tenantDb/platformDb) · addressing (host/path → Address) · storeUrl · adminDirectory (email → own stores)
    blog/ theme/ seo/ navigation/ popups/ settings/ secrets/ platform/
    catalog/   serialize · http  (public API shapes for /api/products)
    cart/ categories/ customers/ media/ pages/
  pages/
    index, products/[slug], categories/[slug], pages/[slug], blog/ + blog/[slug], search, cart, checkout
    product/[slug], category/[slug] — 301s to the plural URLs; keep indefinitely
    pay/[publicId] (Lightning invoice page), order/[token] (confirmation), account/ (customer magic-link sign-in)
    app/ (the store admin, served at /app: CRUD UI, login, verify, logout; app/api/* is its API at /app/api/*)
    op/ (the operator console, served at /op), s/[store]/[...path] (path-mode entry), hooks/, api/v1/
    api/ (cart, webhook, checkout — form OR JSON {items} → checkout_url;
          products, products/[slug] — public machine-readable catalog)
    images/[...key] (serves R2), sitemap.xml, robots.txt
    (no pages/admin, pages/platform or pages/api/admin: /admin, /api/admin and /platform only redirect, see config/addressing.ts)
```

**Ports & adapters (the seams).** Routes depend on interfaces, never on a vendor.
To swap/add a provider, write one adapter file + wire the factory:

| Port | Where | Factory | Adapters |
|---|---|---|---|
| `PaymentProvider` | `payments/provider.ts` | `payments/index.ts` | stripe, opennode, lightning |
| `LightningBackend` | `payments/lightning/backend.ts` | `payments/lightning/index.ts` | phoenixd, lnbits |
| `ShippingCalculator` | `shipping/calculator.ts` | (config-rates) | carrier rates (future) |
| `StorageProvider` | `storage/provider.ts` | `storage/index.ts` | r2 |
| `EmailProvider` | `email/provider.ts` | `email/index.ts` | resend, cloudflare |
| `SearchProvider` | `search/provider.ts` | `search/index.ts` | fts, vector (Workers AI + Vectorize) |

**Bindings.** Access Cloudflare bindings via `import { env } from 'cloudflare:workers'`
(typed by `Cloudflare.Env` in `env.d.ts`). Never `Astro.locals.runtime.env`
(removed in Astro v6). D1 is never read from `env` in application code: use `tenantDb()` (one
store's rows) or `platformDb()` (the registry), from `features/tenant/context.ts`
(`tools/check-no-legacy-db.mjs` bans `env.DB` and `env.DB_POOL` in `src/`). R2 = `env.BUCKET`,
reached through `getStorage()`, which prefixes every key with the store (`t/<slug>/`).

## Invariants — do not break these

1. **Storefront is near-zero client JS.** Server-render everything; progressive
   enhancement only. A little JS is allowed where it earns it (cart drawer,
   /pay polling, Turnstile) — never required for the page to work.
2. **Orders are paid-only.** The `orders` table holds settled orders. In-flight
   Lightning invoices live in `pending_payments` until settled — never write an
   unpaid order.
3. **Config has two layers.** Operational settings live in the D1 settings table
   and are managed through the admin. Data-coupled defaults live in `config.ts`
   and are overridden by clones in `store.config.ts`. Read effective values
   through the existing settings/config helpers. Currency remains build-time
   and store-wide.
4. **Provider-agnostic core.** `checkout.ts` / `webhook.ts` / shipping never
   import a vendor SDK directly — only the ports. Vendor code stays in adapters.
5. **Admin is fail-closed.** In production, if nothing is configured the admin is
   blocked. Don't add an open admin path. Don't make `/app` (the store admin) a "secret" path
   (security-through-obscurity) — the auth gate is the protection.
6. **Migrations are additive.** Numbered files in `migrations-pool/` (the pooled database; the old
   `migrations/` folder is the retired per-store set, read only by `scripts/migrate-to-pool.mjs`), `CREATE TABLE IF
   NOT EXISTS` / `ALTER TABLE ADD COLUMN`. Never edit an applied migration; never
   `DROP` destructively.
7. **Money is integer minor units** (cents) end to end; format only at the edge
   via `formatPrice()`. Use `toMajorUnits()` / `minorUnitsPerMajor()` for
   currency math (handles JPY/BHD, not just 2-decimal).
8. **Tests stay pure.** A `*.test.ts` must NOT import `cloudflare:workers` (vitest
   can't load it). Keep DB/env logic out of unit-tested modules — pass `db` and
   secrets as params (see `lightning/rate.ts`, `auth/session.ts`).
9. **Public routes are plural for browsable collections** — `/products/<slug>`,
   `/categories/<slug>` — matching the admin (`/app/products`), the JSON API
   (`/api/products/<slug>`), and the feature directories. Token-addressed single
   resources stay singular: `/order/<token>`, `/pay/<publicId>`. Retiring a
   public URL means leaving a 301 stub behind permanently; these paths appear in
   sitemaps, `llms.txt`, and search indexes on stores you don't control.

10. **Media is the only owner of stored files.** Products, pages, and the logo
    record USAGE by `image_key`; removing an image from any of them deletes the
    association only. Only `/app/api/media/:id` deletes an R2 object, and it
    refuses while anything still references the row. Deletion and every
    association write are guarded in a single SQL statement so the two cannot
    race; never re-introduce a check-then-write.
11. **Page bodies are Markdown with `html: false`.** Raw HTML is escaped, not
    parsed, so a page body can never inject script — including from a
    compromised admin session. The storefront and the admin preview call the
    SAME server-side `renderMarkdown()`; do not add a client-side parser.

12. **Store links go through `storeUrl()`.** A store is reached at its own hostname or at `/s/<slug>` on the shared
    platform host, so a hand-written `/products/x` or `${request.origin}/order/..` is wrong in path mode. Build links
    with `storeUrl()` / `adminUrl()` / `hooksUrl()` (`src/features/tenant/storeUrl.ts`); the public layout (`/s`,
    `/app`, `/op`, `/api/v1`, `/hooks`) is defined only in `src/config/addressing.ts`. The page tree under `src/pages`
    is the public tree (`src/pages/app`, `src/pages/op`); `/s/<slug>/...` and a store's own hostname are mapped onto it
    by the first middleware. The old `/admin`, `/api/admin` and `/platform` prefixes only redirect (301, or 308 for a
    request with a body) to `/app`, `/app/api` and `/op`; never add a page under them. HTML `href`/`action`/`src` are
    rewritten as a safety net, but JSON, emails and inline script are not. Cookies are path-scoped the same way.

13. **Sign-in never discloses.** Nothing before sign-in names a store, a hostname, a slug or an account, and there is no
    store picker or `?store=` lookup (the platform `/app/login` is one email-only page; the platform `robots.txt` lists
    no store). Every sign-in request answers the same sentence ("If that account exists, we sent a link.") with the same
    status whether or not the address or store exists; every failed link shows one neutral page; the 429 from
    `rateLimitedResponse` is generic. All the wording is `SIGNIN_COPY` in `features/auth/signinPages.ts`: reuse it, do not
    write new messages. Unknown addresses run `pad()` instead of issuing a link, and email delivery runs after the response
    (`waitUntil`), so timing does not tell a real account apart. The one cross-store read is `storesForAdminEmail`
    (`features/tenant/adminDirectory.ts`); it returns ids only.

## Recipes — how to add X

- **A product field:** new migration (`ALTER TABLE products ADD COLUMN …`) →
  update `Product`/`AdminProduct` + queries in `features/products/db.ts` → add to
  `ProductForm.astro` + `parseProductForm` in `features/products/form.ts`.
- **A content page:** nothing to add — merchants create them at `/app/pages`.
  Published pages appear at `/pages/<slug>`, in the footer, sitemap, and
  `llms.txt` automatically.
- **A page layout preset:** add ONE entry to `PAGE_LAYOUTS` in
  `features/pages/layouts.ts`. The editor dropdown, validation, the storefront,
  and the admin preview all derive from it, and `measure`/`titleAlign` are
  emitted as CSS custom properties, so no stylesheet edit is needed. A preset
  that needs more than those two axes can also target
  `[data-page-layout="<key>"]` in `global.css`. Unknown/removed presets fall
  back to `standard` at render time, so old rows never break.
- **A config setting:** build-time → add to the `SiteConfig` interface AND
  `defaultConfig()` in `config.ts`; read via `getConfig()`; document the override
  in `store.config.example.ts` (per-env overrides can read an env var, see
  `TIME_ZONE`). Runtime (dashboard) → add a `SettingKey` + `StoreSettings` field in
  `features/settings/db.ts` and a form in `/app/settings`.
- **A payment provider:** implement `PaymentProvider` in a new
  `features/payments/<name>.ts`; add a case to `getPaymentProvider()` in
  `payments/index.ts`; add its key as a `SecretName` in `features/secrets/store.ts`
  (stored encrypted in D1 via the admin vault — provider keys are NOT env vars) and
  a `SecretField` in the settings Payments card.
- **A Lightning backend:** implement `LightningBackend` in
  `features/payments/lightning/<name>.ts`; add a case to `getLightningBackend()`.
- **A shipping zone/rate:** edit `shipping.zones` in `config.ts` default (or
  `store.config.ts`). Pure logic lives in `shipping/calculator.ts` — unit-test it.
- **A migration:** add the next numbered file in `migrations-pool/` (the pooled database, binding
  `DB_POOL`). A tenant table needs `tenant_id` first in its keys and an entry in
  `features/tenant/tables.ts`; the isolation test fails otherwise. Then `npm run db:migrate`
  (local) → `npm run db:migrate:remote` (prod, before deploy).
- **An admin page:** `src/pages/app/<x>.astro` using `AdminLayout` (add a nav
  entry there); it is served at `/app/<x>`. Mutations go through `src/pages/app/api/*`
  (served at `/app/api/*`, covered by the auth gate).
- **A storefront feature behind a flag:** `config.features.<x>` toggle; gate the
  nav link in `Layout.astro` and the route.
- **Customer auth:** `features/auth/customer.ts` is the magic-link adapter (no
  passwords) — reuses `token.ts` (signed HMAC) + the `EmailProvider`. Pages live
  under `pages/account/`. Swap to OAuth by replacing that module. Orders are keyed
  by email, so "my orders" = `listOrdersByEmail` (no per-user join needed).
- **A search backend:** implement `SearchProvider` in `features/search/<name>.ts`;
  add a branch to `getSearchProvider()`. Semantic (`vector`) keeps the index in
  sync via `indexProduct`/`unindexProduct` called from the admin product routes.

## Gotchas — preflight checklist

These cost afternoons. Most are in the README "Gotchas" section too.

- **Node ≥ 22.12** (`nvm use 22`). Use Node 22 (the tested/supported release line).
- **Run `npm test` / `npm run verify` from PowerShell or cmd.exe, not Git Bash** (Windows). Git Bash lowercases
  the drive letter (`c:/...`) and Vitest loads a second runner, so every file fails at its first `describe()` with
  `Cannot read properties of undefined (reading 'config')` and zero tests run. It looks like a broken install or a
  version mismatch; it is neither.
- **Bare `<` / `<=` in an Astro `{expression}`** parses as a tag open → a
  misleading "Unable to assign attributes when using <> Fragment shorthand"
  error. Fix: flip operands (`0 >= x`), use `!==`, or compute the boolean in
  frontmatter. (`>` is fine; only `<` bites.)
- **No `main`/`assets` in `wrangler.jsonc`** — the adapter supplies the worker
  entry; setting `main` breaks a clean build.
- **CSRF on POST:** Astro rejects cross-origin form POSTs (403). Browsers send
  `Origin` automatically; `curl` needs `-H "Origin: http://localhost:4321"` +
  `-H "Content-Type: application/x-www-form-urlencoded"`.
- **The admin gate is always on.** There is no admin password and no dev bypass: admins
  sign in with an emailed single-use link (`/app/login`; spending it is `POST /app/verify`, rate-limited with the sign-in
  routes) and a store's first owner is created by an invitation. Locally (`BENCH_ENABLED=1` in `.dev.vars`) links are
  captured instead of emailed: `node tools/issue-invite.mjs --slug alpha --email you@example.com`
  (or `scripts/admin-reset.sh`) prints one.
- **Test commands.** `npm test` (Vitest, unit + pooled-D1 tests), `npm run check` (theme sync, legacy-DB ban, `astro check`),
  `npm run build`, and `npm run milestone` (all three, then a local commit from `.milestone-msg`; it never pushes).
  `npm run verify` adds the bash integration scripts (`test/integration/d1-integration.sh`) and the MCP and scaffold checks.
  The `tools/*-check.mjs` scripts (`platform-check`, `auth-check`, `isolation-check`) need a running dev server and are not part of any gate.
- **Lightning settlement = re-poll the node.** The webhook is an untrusted nudge;
  authority is `backend.getIncoming()`. Don't trust a webhook to mark paid.
- **Webhooks need `constructEventAsync`** (Stripe) — the sync verifier uses Node
  crypto, absent on Workers. Web Crypto everywhere (see `auth/access.ts`).
- **FTS5 `MATCH` throws on raw input** — sanitize to alphanumeric prefix tokens
  (`features/products/search.ts`).
- **`wrangler d1 export` fails with FTS5 virtual tables** — drop `products_fts`,
  export, recreate (re-run migration `0003`).
- **The `mcp/` Worker has its OWN `package.json` + `node_modules`.** Never add
  `agents` / `@modelcontextprotocol/sdk` to the ROOT package.json — the Agents SDK
  pulls in workerd/miniflare deps that silently break the storefront's Astro build
  ("require_dist is not a function" in the CF Vite plugin). Install MCP deps in
  `mcp/` only. Build it independently with `npm run mcp:check` (`npm run verify`
  also includes it).

## Conventions

- Comments explain *why*, match surrounding density. No attribution in commits.
- Colocate tests: `foo.ts` + `foo.test.ts`. Test pure logic; integration (D1/R2)
  is verified against `wrangler dev`.
- Don't install npm packages without asking. Don't run deploy/publish commands
  unless explicitly told.
- After non-trivial UI changes, screenshot to verify (see README → Frontend
  Testing). Screenshots to `/tmp`, deleted after.

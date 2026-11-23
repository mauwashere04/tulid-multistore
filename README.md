# Storepier

Storepier runs many small online stores from one Cloudflare Worker. Every store's data lives in one pooled D1 database, separated by a `tenant_id` on every row, and a store is created by inserting rows rather than by deploying anything. On the free `workers.dev` address each store lives at `/s/<store>`; a store can also be given its own hostname.

It is a multi-tenant fork of [minshop](https://github.com/ddyy/minshop), a single-store Astro + Cloudflare Workers shop by Daniel Yang (MIT). The storefront, admin, payments and theming come from minshop; Storepier adds the tenancy, addressing, platform console and shared email on top.

> **Status: early development, not deployed.** Nothing has been provisioned on Cloudflare yet, the database id in `wrangler.jsonc` is a local placeholder, and the code has only been run locally. Treat it as a working prototype, not a service you can sign up for.

## Built and Roadmap

**Built** (runs locally; covered by the test suite unless marked otherwise)

- **Pooled multi-tenant D1.** One database, `tenant_id` on every row. Application code reaches it only through `tenantDb()` (scoped to one store) or `platformDb()` (the registry). A statement that is not scoped to a tenant is refused, and a test proves store A cannot read or change store B's rows.
- **Store registry and provisioning.** Stores, hostnames, plans and a per-store `slug` live in the registry; creating a store writes rows in one batch. Renaming a slug keeps the old one as a 301 for 90 days.
- **Addressing.** Path mode (`/s/<store>`) and host mode (a store's own hostname), resolved host first, then path. See [Addressing](#addressing).
- **Store admin** at `/app` with emailed single-use sign-in links and owner/staff roles, and an **operator console** at `/op` for the platform.
- **Per-store secrets**, envelope-encrypted under a master key that is a Worker secret, never stored in D1.
- **One cron trigger** (every 2 minutes) feeding a small job dispatcher. Jobs today: stale-order-email retries and inventory-hold release (per store), queued-email sending, and a heartbeat.
- **Shared email.** A Brevo adapter on the platform's own account (free tier, no domain needed), capped at 250 sends a day. Mail over the cap waits in the store's outbox and goes out when there is room. A per-store Resend or Cloudflare provider still takes priority when a store sets one up.
- **Inherited from minshop, running per store:** server-rendered storefront and cart, search, categories, Markdown pages, media library, shipping rules, order email, Stripe / Lightning / OpenNode payments, themes, and the agent JSON API and MCP server. These predate the multi-tenant work and are exercised through the same store scoping, but they have not all been re-verified end to end under path mode.

**Roadmap** (not built; named here so nobody assumes it exists)

- Per-store request budgets and fair-share limits, usage metering, and plan limits. The plan catalogue and a flag exist; nothing enforces them yet.
- The public API beyond read-only `GET /api/v1/products`: API keys, writes, pagination and idempotency, and an OpenAPI document.
- Webhook delivery to merchants. The event outbox table exists and nothing reads it for webhooks yet.
- A real SMTP adapter (the current one is a stub that fails loudly), and per-store Brevo or Gmail credentials.
- Attaching custom domains (the resolver already honours hostnames; there is no add-a-domain flow or Cloudflare for SaaS integration).
- Bookings and business sites, a platform landing page, store review/approval before publishing, and a one-click suspend.
- In-Worker abuse limits for the shared request pool, and a Turnstile interstitial.
- Packaging for self-hosting, docs, and a finished licence.

Known unverified items are tracked in [M1-RESULTS.md](M1-RESULTS.md) and [M2-RESULTS.md](M2-RESULTS.md) (for example, the theme editor and draft preview were written but not run end to end).

## Addressing

One Worker serves everything. [`src/config/addressing.ts`](src/config/addressing.ts) is the single place that defines the public layout; the middleware maps these paths onto the page tree under `src/pages`.

| Public path | What it is | Notes |
|---|---|---|
| `/s/<store>/…` | A store's pages | Path mode, on the shared platform host |
| `/…` | A store's pages | Host mode, on the store's own hostname |
| `/app/…` | Store admin | `/app/api/…` is its API. On a store's hostname the store is the host. On the platform host it comes from the admin session cookie; `?store=` is not read, and there is no store picker (see [Sign-in](#sign-in)) |
| `/op/…` | Operator console | Platform host only |
| `/blog`, `/blog/<slug>` | A store's blog | Per store, like the rest of its pages; the admin side is `/app/blog` |
| `/api/v1/…` | Public API | Host mode: `/api/v1/products`. Path mode: `/api/v1/stores/<store>/products` |
| `/hooks/…` | Payment webhooks | Host mode: `/hooks/<provider>`. Path mode: `/hooks/<store>/<provider>` |
| `/admin/…`, `/platform/…` | Retired | 301 to `/app/…` and `/op/…`, keeping subpath and query (308 for requests with a body) |

Rules worth knowing:

- **Host wins.** A request on a store's own hostname is always that store; `/s/<other>` there is a 404.
- **Build links with `storeUrl()`** ([`src/features/tenant/storeUrl.ts`](src/features/tenant/storeUrl.ts)), or `adminUrl()` / `hooksUrl()`, never by hand. The middleware also rewrites `href`, `action` and `src` in HTML responses as a safety net; JSON, emails and client-side script get no such net.
- **Cookies are scoped by path** so stores sharing one origin cannot see each other's: the cart and customer session use `/s/<store>` (or `/` on a custom hostname), the admin session `/app`, the operator session `/op`. None sets a `Domain`.
- **Slugs** are 3–40 characters of `a-z`, `0-9` and `-` (no leading or trailing dash), unique across stores (including renamed stores' old addresses while they still redirect), and cannot be `app`, `op`, `api`, `hooks`, `s`, `admin`, `platform`, `www`, `stores`, `products`… (the full list is `RESERVED_SLUGS` in [`src/config/slugs.ts`](src/config/slugs.ts); a test fails if a new top-level page is not on it).
- **A domain is optional.** `/op/stores/new` needs only a slug; the store is then served at `/s/<slug>`, and its owner signs in at the platform host's `/app/login` with their email. Its page in `/op` (`/op/stores/<slug>`) adds, changes or clears the domain later. Once a store has a domain, its `/s/<slug>` pages and its admin redirect there (301); the public API and webhooks keep answering at their `/s/` paths.
- **robots.txt and sitemaps.** The platform host's `/robots.txt` lists no store (no slug, no hostname, no sitemap) and only keeps crawlers out of `/app`, `/op`, `/api/` and `/hooks/`. A store on its own hostname serves its own root `/robots.txt` with `Sitemap: https://<its domain>/sitemap.xml` and nothing about any other store. A slug-only store keeps `/s/<slug>/sitemap.xml` working and links it from every storefront page's `<head>` (`<link rel="sitemap" type="application/xml" href="/s/<slug>/sitemap.xml">`); crawlers only read a host's root `robots.txt`, so there is no per-slug one.

## Sign-in

There are no passwords. Admins and operators sign in with an emailed, single-use, HMAC-signed link, and the answer never depends on whether the address or the store exists.

- **Store admin (`/app/login`).** On a store's own hostname the page belongs to that store (with Turnstile when it is configured). On the platform host it is one email-only page for every path-mode store: it asks for an email, looks up which stores that address administers, and emails one link per own store through that store's mail provider. The visitor only ever sees "If that account exists, we sent a link." Nothing before sign-in lists stores, and `?store=` is ignored.
- **Spending a link (`/app/verify`).** A GET shows a confirm button only (mail scanners fetch GETs). The POST spends the link and starts a host-only session cookie at `Path=/app`. Every failure (forged, expired, used, wrong store, disabled account) shows the same neutral "invalid, expired, or already used" page, with no store name.
- **Operator (`/op/login`).** Same wording and padding, against `PLATFORM_ADMINS`; the session cookie is at `Path=/op`.
- **Rate limit.** `POST /app/login`, `/app/verify`, `/account/login`, `/op/login` and `/op/verify` share the `auth` limiter (`AUTH_RATE_LIMITER`); a refusal is the same plain 429, "Too many requests. Try again shortly.", whatever was asked.
- **Timing.** Unknown addresses (and ones inside the one-a-minute cooldown) run `pad()` in place of issuing a link: the same kinds of work (an HMAC, a read, a write), and delivery of real links runs after the response (`waitUntil`).

## Local setup

Requires **Node 22** (`nvm use 22` or `fnm use 22`).

> **Windows: run `npm test` and `npm run verify` from PowerShell or cmd.exe, not Git Bash.** Git Bash lowercases the drive letter and Vitest loads a second runner, so every test file fails at its first `describe()` with `Cannot read properties of undefined (reading 'config')`. It looks like a broken install; it is not.

```sh
npm install
cp .dev.vars.example .dev.vars   # then fill in AUTH_SECRET, SECRETS_KEK, STOREPIER_MASTER_KEY (see the file)
npm run db:migrate               # creates the local pooled DB and applies migrations-pool/
npm run db:seed                  # three sample stores: alpha, beta, gamma
npm run dev
```

The sample stores answer on `alpha.localhost`, `beta.localhost` and `gamma.localhost` (host mode), and the operator console on `platform.localhost`, all on port 8787. A store with no hostname row is reached at `/s/<store>` on the platform host. See [Local development](#local-development).

```sh
npm test            # unit + pooled-D1 tests (about 2,000; run from PowerShell or cmd.exe)
npm run check       # theme sync, legacy-DB ban, and astro check (types)
npm run build       # production build into dist/
npm run milestone   # test + check + build, then commit with the message in .milestone-msg (local only, never pushes)
npm run verify      # the full gate, including the integration scripts (needs bash)
```

`AGENTS.md` has the architecture, invariants and recipes for working in the code.

## Local development

`npm run dev` starts the same Cloudflare workerd runtime the end-to-end suite uses (`astro dev` through `@cloudflare/vite-plugin`), on port **8787**. It does not start a separate server on port 4321.

Open **http://localhost:8787/**. In development that address answers **302** to `/op` (the operator sign-in). Production does not redirect `localhost`.

When the server is listening it prints a banner with the local URLs:

| What | URL |
|---|---|
| Operator console | http://localhost:8787/op and http://platform.localhost:8787/op |
| Store admin on the platform host | http://localhost:8787/app and http://platform.localhost:8787/app |
| A store on its own hostname | `http://<store>.localhost:8787/` (storefront) and `http://<store>.localhost:8787/app` (admin) |
| The same store in path mode | `http://platform.localhost:8787/s/<slug>` |
| Sign-in codes (dev) | http://localhost:8787/api/dev-links |

`*.localhost` resolves to this machine. The sample stores from `npm run db:seed` are `alpha`, `beta` and `gamma`.

An unknown path is a styled 404. It names no store. In development that page also links to `/op` and the sign-in link viewer.

### Reset and seed

```sh
npm run db:migrate    # create the local pooled database and apply migrations-pool/
npm run db:seed       # alpha, beta, gamma
```

`node tools/reset-local-db.mjs` wipes local D1 and R2, then migrates and seeds. Stop the dev server first: it has the database file open. If the banner says the database has no stores, run the migrate and seed commands, or that reset script. `npm run e2e:setup` is the one-time Playwright install; `npm run e2e` then resets and seeds its own stores.

### Signing in

| Who | URL | How |
|---|---|---|
| Operator | http://localhost:8787/op/login | One email field and a password. "Email me a code" uses that same email. |
| Store admin | http://localhost:8787/app/login or `http://<store>.localhost:8787/app/login` | Email and password, or "Email me a code". One sign-in covers every store that email owns; the next page is the store switcher. |
| Customer | `http://<store>.localhost:8787/account/login` | 6-digit code only. No password. |

On the operator sign-in page in local development, a note under the form reads `operator@tulid.test / local-dev-password-1` and **Fill in** writes both fields. That note is not rendered in production. The same password is the e2e seed for `operator@tulid.test` and the seeded store owners. Sample stores from `npm run db:seed` have no owner until you create one at `/op/stores/new`. Invitations, provisioning jobs, the D1 counter and recent activity are on `/op/tools`.

Store admin (`/app/login`) uses the same form. In local development the note reads `owner@<slug>.test / local-dev-password-1` and **Fill in** writes both fields. That note is not rendered in production. A seeded e2e owner is the address in the e2e fixtures (for example `owner-a@e2e.test`), with the same password.

Ask for a code and the next screen is the code form. In local development the 6-digit code is on that screen with **Fill in code**, on `/op` and on `/app`. Neither the note nor **Fill in code** is rendered in production. Codes last 10 minutes. You do not need http://localhost:8787/api/dev-links or `BENCH_ENABLED` to sign in locally. The link viewer still lists the newest codes when `BENCH_ENABLED=1` (JSON is at `?format=json`). Customer pages (`/account`) still show **Sign in now** on the code screen in development.

Forgot password emails a code, then the set-password screen asks for 15 characters. Five wrong passwords start a 15-minute cooldown. A code that is wrong, expired, or already used stays on the code screen with that error. Sign out on `/op` is in the account menu and asks you to confirm. Sign out on `/app` is in the top-bar account menu: Sign out and Sign out of all sessions both post and return to the sign-in page. Opening `/app/logout` directly still shows the confirm page.

To sign in as yourself, add your email to `PLATFORM_ADMINS` in `.dev.vars` (comma separated) and restart. The first time, use "Email me a code", then set a password.

Password hashes use `AUTH_PASSWORD_PEPPER`. Put a long random value in `.dev.vars` (see `.dev.vars.example`). In production set it with `wrangler secret put AUTH_PASSWORD_PEPPER`. It is never written to the database and never logged. On http (local dev and the e2e suite) the session cookies are `sp-op`, `sp-app` and `sp-acct`. On https they are `__Host-sp-op`, `__Host-sp-app` and `__Host-sp-acct` (Secure, HttpOnly, SameSite=Lax, Path=/, no Domain).

## E2E tests

A Playwright suite (`e2e/`) drives the real app in a browser: sign-in by password and by on-page code, the operator console, and every storefront customisation (announcement bar, popups, SEO, footer, categories, emails, content pages, blog) plus browsing, cart, robots/sitemaps, store isolation and an accessibility smoke test. It runs at a desktop size (1440x900) and a phone size (390x844), in Chromium only.

```sh
npm run e2e:setup   # once: installs the Playwright package and its Chromium
npm run e2e         # runs the whole suite (both sizes)
npm run e2e:smoke   # desktop only, the @smoke tests (one key path per area)
```

- **It resets your LOCAL database.** `npm run e2e` starts its own `astro dev` on port 8787 (stop any dev server first) after wiping `.wrangler/state` D1 and R2 and re-seeding (`tools/reset-local-db.mjs`), then adds two test stores: `e2e-a` on `e2e-a.localhost` and a slug-only `e2e-b` at `/s/e2e-b`. Nothing here can touch a remote database. The first start is slow on Windows (a fresh migration run).
- **Needs** `.dev.vars` with `BENCH_ENABLED=1`, `AUTH_PASSWORD_PEPPER`, `PLATFORM_ADMINS=operator@tulid.test,operator-desktop@tulid.test,operator-mobile@tulid.test` and `STOREPIER_BASE_ORIGIN=http://platform.localhost:8787` (see `.dev.vars.example`). The seeded password is `local-dev-password-1`. In development the sign-in code is shown on the page. No auth is bypassed.
- **Watch it live (headed):** `npm run e2e -- --headed` (add `--project=desktop` to run one size, or a file name such as `e2e/c8-blog.spec.ts` for one area).
- **Report:** `e2e-report/index.html` (it opens by itself after a failing run in a terminal; open it later with `npx playwright show-report e2e-report`). Every test has screenshots; failures also keep a video and a trace under `e2e-results/`. Both folders are git-ignored.
- A test marked `test.fail()` with a `BUG:` comment documents a real app bug: the suite stays green, and the test starts failing the day the bug is fixed (remove the marker then).

## Scripts

Everything below runs from the repo root. The shell scripts (`*.sh`) need bash; run `npm test` and `npm run verify` from PowerShell or cmd.exe. Local scripts only touch `.wrangler/state`; the `-cf` and `deploy` scripts talk to Cloudflare and are not run by any test.

> **Windows shells.** The `.sh` scripts (and `npm run verify`'s integration step) need Git for Windows' `bash`, not the WSL stub PowerShell may find first; if `npm run verify` cannot find a working `bash`, put `C:\Program Files\Git\bin` ahead of WSL on `PATH`. Vitest needs the opposite: `npm test` from PowerShell or cmd.exe.

**Day to day** (`package.json`)

| Command | What it does |
|---|---|
| `npm run dev` | Cloudflare workerd via `astro dev` on port 8787 (not 4321). Prints the local URL banner. Dev-only routes (`/api/dev-links`, `/api/dev-platform`) exist only here |
| `npm run build` / `npm run preview` | Production build into `dist/`, then run it under local workerd. The `postbuild` step copies `.dev.vars` into `dist/server/` and runs the Worker bundle-size guard |
| `npm test` | Theme sync, then Vitest (unit and pooled-D1 tests, including the isolation suite) |
| `npm run check` | Theme sync, the legacy-DB ban (`tools/check-no-legacy-db.mjs`), and `astro check` |
| `npm run milestone` | `scripts/milestone.mjs`: runs `npm test`, `npm run check` and `npm run build`, and only if all pass commits with the message in `.milestone-msg`. Local commit only; it never pushes |
| `npm run verify` | The full gate: tests, types, theme boundary, build, built-CSS check, integration scripts, Stripe country check, MCP check, scaffold check |
| `npm run test:integration` | The `test/integration/*.mjs` checks plus `d1-integration.sh`, which runs a built Worker over `DB_POOL` and asserts `/s/<slug>`, `/app` (generic sign-in, no store picker), `/op`, `/api/v1`, `/hooks`, the robots.txt and sitemap-link rules, and the `/admin`, `/platform` redirects |
| `npm run test:d1` | `astro build`, then `test:integration` |
| `npm run test:storefront-equivalence` / `test:storefront-contract` | Storefront markup baselines (`test/baselines/storefront`) and the storefront contract tests |

**Database and stores** (all local; the pooled database is `DB_POOL`, every row carries `tenant_id`)

| Command | What it does |
|---|---|
| `npm run db:migrate` | Create the local pooled DB and apply `migrations-pool/` |
| `npm run db:seed` | Seed the sample stores in `tools/sample-tenants.json` (alpha, beta, gamma). Safe to re-run |
| `npm run db:seed:storefront-states` | Seed one browsable store with every storefront state |
| `npm run add-store -- --slug acme --name "Acme Mugs"` | Add a store. `--hostname` is optional; without it the store is slug-only, at `/s/<slug>`. Also `--owner`, `--currency`, `--theme`, `--seed`, `--force` |
| `npm run admin:reset -- <store> <email> [owner\|staff]` | Print a fresh owner or staff invitation. They sign in with a code, then set a password |
| `npm run reset:store -- <store>` | Delete one store's data and keep its registry rows, so the others are untouched |
| `npm run provision:local` / `destroy:local` | Build, migrate and seed a local platform / wipe all local D1 and R2 state |
| `node tools/reset-local-db.mjs` | Wipe local state, then migrate and re-seed every sample store (stop `wrangler dev` first) |
| `node tools/issue-invite.mjs --slug alpha --email owner@alpha.test` | Print an admin invitation link without an email provider |
| `node tools/tenant-sql.mjs <store> --file f.sql \| --command "..."` | Run SQL for one store: swaps the `:tenant` token (the one `tenantDb()` uses) for the store id and runs it with `d1 execute --file`. How the fixtures and integration scripts write store rows |

**Cloudflare** (not exercised by tests)

| Command | What it does |
|---|---|
| `npm run provision:cf -- <name> [--base-origin URL] [--operator email] [--brevo-sender email] [--render-only]` / `destroy:cf -- <name>` | Create or tear down a platform: one Worker, one pooled D1 (`<name>-pool`), the operator KV namespace, two R2 buckets and the secrets. `--render-only` prints the config it would deploy and creates nothing. `destroy:cf` deletes **every store's data** (they share the pool) after you type the name |
| `npm run db:migrate:remote` | `wrangler d1 migrations apply DB_POOL --remote` |
| `npm run deploy` / `deploy:ci` | Validate the build, then deploy (`deploy:ci` skips the build). The ordering lives in `scripts/deploy-plan.mjs` and is unit-tested |
| `npm run mcp:dev` / `mcp:deploy` / `mcp:check` | The MCP server Worker (`mcp/`): run locally, deploy, or dry-run its config |

**Themes**

| Command | What it does |
|---|---|
| `npm run theme:sync` | Regenerate the files that must agree with `src/themes/` (registry, tsconfigs, CSS). `test` and `check` run it first |
| `npm run theme:check` | The storefront boundary check |
| `npm run theme:fork -- <from> <to>` | Copy a theme package to a new id |
| `npm run verify:theme` | Per-theme gate: sync, contract suite, type check, build (`THEME=<id>`) |

**Checks that need a running server** (`tools/`): each runs against `npm run dev -- --port 8787` (the dev-only routes exist only under `astro dev`) with `BENCH_ENABLED=1`, `PLATFORM_ADMINS=operator@tulid.test` and `STOREPIER_BASE_ORIGIN=http://platform.localhost:8787` in `.dev.vars` (see `.dev.vars.example`) and the sample stores seeded. They assert `/app`, `/op`, `/s/<slug>` and `/hooks`, and use `/admin` and `/platform` only as redirect checks. `platform-check.mjs` takes about a minute and removes the stores it creates. `isolation-check.mjs` (store A cannot see store B), `platform-check.mjs` (operator console), `auth-check.mjs` (sign-in, invites, roles), `checkout-check.mjs`, `smoke.mjs` (load each page once), `cpu-bench.mjs` (a local screen only, not Cloudflare CPU time). `tools/setup-store.mjs` signs in to a local store's admin and saves the cookie for `smoke.mjs`.

**One-offs:** `scripts/migrate-to-pool.mjs` (copy the old per-store sample databases into `DB_POOL`, local only), `scripts/agent-demo.mjs` (an agent shopping the public catalog API), `tools/bundle-size.mjs` and `tools/audit-table.mjs` (size and `npm audit` screens), `tools/swap-stripe.mjs` and `tools/swap-themes.mjs` (scratch switches for the bundle-size measurements).

## Deploy on workers.dev

This describes the intended launch mode. **It has not been run**, so expect to fix things.

1. Create the resources and put their ids in `wrangler.jsonc`: the D1 database (`wrangler d1 create storepier-pool`, replacing the placeholder `database_id`), the `PLATFORM_KV` namespace, and the R2 buckets.
2. Choose the Worker name once (`storepier` in `wrangler.jsonc`); it becomes the hostname `storepier.<account>.workers.dev`. `workers_dev` is set explicitly and there are no `routes` (adding routes would switch workers.dev off on the next deploy).
3. Set the secrets with `wrangler secret put`: `AUTH_SECRET`, `AUTH_PASSWORD_PEPPER`, `SECRETS_KEK`, `STOREPIER_MASTER_KEY`, `BREVO_API_KEY`. `AUTH_PASSWORD_PEPPER` is the password pepper. Never log it.
4. Set the variables (`vars` in `wrangler.jsonc`): `STOREPIER_BASE_ORIGIN` (the workers.dev origin), `BREVO_SENDER_EMAIL` (an address verified in Brevo), `PLATFORM_ADMINS` (operator emails), and optionally `STOREPIER_EDITION=hosted`.
5. `npm run db:migrate:remote`, then `npm run deploy`.

Limits to expect: the free plan allows 100,000 Worker requests a day for the whole account and every store shares that pool, so this suits a closed beta. Edge HTML caching is off. Brevo's free tier sends 300 emails a day across all stores (Storepier stops at 250), and the sender address is Brevo's, with each store's address as Reply-To.

## License

**To be finalized.** Storepier's own licence has not been decided. The code inherited from minshop is MIT, Copyright (c) 2026 Daniel Yang; that notice and the [LICENSE](LICENSE) file are kept unchanged and must stay with any copy of this code.

## More

- [docs/minshop-readme.md](docs/minshop-readme.md): the original minshop README (payments, caching, search, MCP, agent API, admin settings). Read it for the store features, bearing in mind that its `/admin` paths are now `/app`, its admin password is gone (see [Sign-in](#sign-in)), and it assumes one database per store. It is kept as written and is not updated.
- [AGENTS.md](AGENTS.md), [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CUSTOMIZING.md](CUSTOMIZING.md).

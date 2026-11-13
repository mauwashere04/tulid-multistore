# tulid-multistore M0 spike results

Date: 2026-11-12. Local only: no deploy, no Cloudflare login, no commits. Plan reference: `v1-plan-r2.md` section 10.1.

**Verdict for M1: GO, provided PBKDF2 login is replaced (190 to 590 ms locally against a 10 ms limit) and real CPU is read from a throwaway deploy before any cutover, since local wall time cannot settle the SSR question.**

## 1. Upstream

- Repo: https://github.com/ddyy/minshop
- SHA: `c964bf746926ae039a97d69720eee26fb97ba06f`
- Copied (not forked) on 2026-11-12. `LICENSE` (MIT, Copyright (c) 2026 Daniel Yang) is untouched. See `UPSTREAM.md`.
- Git: fresh `git init`, remote `origin` = `https://github.com/mauwashere04/tulid-multistore.git`, no commit made.

## 2. Setup problems and fixes

| # | Problem | Fix |
|---|---|---|
| 1 | Node here is v24.14.1; `.nvmrc` says 22. | Ignored. Everything ran on 24. |
| 2 | `npm ci` took about 6 minutes and reports 17 audit findings (2 moderate, 14 high, 1 critical). | Not touched. Needs a look in M1. |
| 3 | `npm run build` failed on Windows: the `minshop:theme-stamp` hook in `astro.config.mjs` used `new URL(...).pathname`, which yields `/C:/dev/...` and became `C:\C:\dev\...` (ENOENT). | Switched to `fileURLToPath` in `astro.config.mjs` (3 lines). Build then passed. |
| 4 | `npm run db:migrate` waits forever on a "continue? Y/n" prompt when there is no TTY. | `tools/wr.mjs` runs the repo's wrangler with `CI=1`. Same migrations, same `db:seed` file. |
| 5 | `wrangler dev -c dist/server/wrangler.json` looks for `.dev.vars` in `dist/server/`, not the repo root, and `dist/` is wiped on every build. | Keep the dev values in root `.dev.vars` (gitignored) and recreate `dist/server/.dev.vars` after each build. |
| 6 | Every storefront page 302s to `/admin/setup` until the wizard has run. | `tools/setup-store.mjs` posts the wizard form (needs an `Origin` header), then logs in and saves the cookie. |
| 7 | The setup wizard returns 500 locally: `purgeCacheTags` calls `cache.purge`, which does not exist in local workerd ("purger.purge is not a function"). The data is saved first, so setup still completes. | Not fixed (upstream code). The script logs in afterwards. Any admin save that purges the cache will 500 locally the same way. |
| 8 | `wrangler dev` died once on the first admin login POST (empty `[ERROR]`) while `.dev.vars` was missing from `dist/server/`. | Did not reproduce after restart. Cause not isolated. |
| 9 | `npx wrangler deploy --dry-run` finishes, then stops at an interactive "install Cloudflare skills for detected AI agents?" prompt. | I did not answer it. `tools/bundle-size.mjs` runs the dry run with `CI=1`. |
| 10 | `wrangler d1 execute --command UPDATE` hung once when spawned from `tools/reset-local-db.mjs`; it ran fine directly. | Added a 120 s timeout to the script's steps. Cause not isolated. |

Seed data: repo `seed.sql` (2 products). Storefront (`/`, `/products`, product page, `/cart`) and admin (`/admin`, `/admin/orders`) all load on `wrangler dev`. The console showed no errors during page loads (only the cache-purge error from item 7).

## 3. Bundle size (dry run only, `wrangler deploy --dry-run`)

| Build | wrangler "Total Upload" | wrangler gzip | Sum of files, raw | Sum of files, gzip -9 | Limits (64 MiB raw, 3 MiB gzip) |
|---|---|---|---|---|---|
| With stripe | 2875.26 KiB | 661.40 KiB | 2.808 MiB | 0.721 MiB | PASS |
| Without stripe | 2362.98 KiB | 588.14 KiB | 2.308 MiB | 0.651 MiB | PASS |
| Final M0 build (with stripe, bench route, tenant code) | 2885.24 KiB | 663.83 KiB | 2.818 MiB | 0.725 MiB | PASS |

- Stripe costs about 512 KiB raw and 73 KiB gzip (`chunks/payments_*.mjs`, 553 KB raw).
- "Without stripe" was done by swapping `src/features/payments/stripe.ts` for a stub (`tools/swap-stripe.mjs`), building, measuring, and restoring (sha256 verified). `package.json` was not changed.
- Per-file gzip sums run higher than wrangler's single-bundle gzip; both are under the limit by a wide margin.
- The 12 static asset files in `dist/client` are not part of the Worker upload number.
- Not done (not on the task list): the plan's "2 themes compiled in" re-measure and `wrangler check startup`.

## 4. CPU screen (local, NOT Cloudflare CPU)

Local numbers are a screen only. They were taken on the single-database build, before the tenant middleware was added. These are wall times on a Windows dev machine through `wrangler dev` (workerd behind a local proxy), 200 requests per row after 10 warm-up, over loopback. They include network, D1-over-IPC and proxy time, so they cannot be compared directly with the 10 ms CPU limit. The noop API row is the floor for one trivial request.

| Page | Path | p50 ms | p95 ms |
|---|---|---|---|
| Home | `/` | 129.5 | 219.7 |
| Catalog | `/products` | 105.0 | 149.5 |
| Product page | `/products/sample-tee` | 208.5 | 308.7 |
| Cart (1 item) | `/cart` | 69.7 | 104.7 |
| Checkout (demo rail, 1 item) | `/checkout?method=demo` | 393.2 | 550.6 |
| Admin login | `/admin/login` | 95.3 | 146.3 |
| Admin orders | `/admin/orders` | 301.5 | 399.0 |
| Noop API (floor) | `/api/dev-bench?op=noop` | 26.1 | 34.0 |

- Checkout: the demo rail submits itself on GET. Each request quotes shipping, reserves one unit of stock, writes a pending order and answers 303 to `/pay`. It is a write path, not a page render. A bare `/checkout` redirects to `/cart` unless a real payment rail is configured, and `POST /checkout` is rate limited to 20 per minute, so 200 form renders were not possible.
- Run-to-run spread is large on this machine. The noop floor measured 16.6, 36.0 and 26.1 ms p50 in three runs. Treat differences under about 2x as noise.

Crypto inside workerd, via the dev-only `/api/dev-bench` route (timer resolution is 1 ms):

| Operation | In-worker p50 | In-worker p95 | Against 10 ms |
|---|---|---|---|
| `hashPassword` (PBKDF2-SHA256, 100k) | 487 ms | 911 ms | OVER |
| `verifyPassword` (PBKDF2-SHA256, 100k) | 592 ms | 932 ms | OVER |
| Magic-link HMAC-SHA256 (import key + 2 signs) | 0 ms | 1 ms (per call, batches of 200: 0.10 ms) | under |
| `signSession` (2 HMACs, existing session code) | 0 ms | 1 ms (per call, batches of 200: 0.18 / 0.26 ms) | under |

- Earlier runs of the same test gave hash p50 236 and 297 ms and verify p50 186 and 423 ms. Even the best case is about 19x over 10 ms.
- minshop has no magic-link feature. The HMAC rows use its session signing code and a magic-link style token as a proxy.
- The dev route answers only when `BENCH_ENABLED=1` is set (gitignored `.dev.vars`, never uploaded) and the Host is loopback or `*.localhost`. Verified: a non-loopback Host gets 404.

## 5. Hostname to D1 isolation

Setup: bindings `DB_ALPHA` and `DB_BETA` (local placeholders in `wrangler.jsonc`), registry in `src/features/tenant/registry.ts` mapping `alpha.localhost` and `beta.localhost`. Alpha has 2 products and the name "Alpha Store"; beta has 3 products and "Beta Store". `src/middleware.ts` picks the DB by Host. Unknown hosts get 404 before any other code runs. Only the home and catalog read path (plus the settings and menus read for storefront pages) uses the tenant DB. The cron handler loops over both tenants.

`node tools/isolation-check.mjs` result: **PASS** on all checks.

- `alpha.localhost` and `beta.localhost`, on `/` and `/products`: 200, all of their own products, none of the other tenant's products, none of the legacy `Sample Tee` / `Sample Mug`, own store name only.
- Host match ignores case and port (`ALPHA.LOCALHOST:8787` resolves to alpha).
- Unknown hosts (`unknown.localhost`, `alpha.localhost.evil.com`, `xalpha.localhost`, `example.com`, `127.0.0.1:8787`) on `/` and `/products`: 404, no product data, and the alpha and beta DB call counters did not move (+0 and +0).
- Cron (triggered through wrangler's scheduled endpoint): run counters +1 for alpha and +1 for beta, each tenant DB was called, and each tenant's own `settings` table holds a fresh `cron_last_run` marker. Read back with `wrangler d1 execute` against each local DB.

Limits of this result:

- The "no DB call" proof for unknown hosts rests on the counters for the two tenant bindings plus the code path (the 404 returns first in `onRequest`). The legacy `env.DB` is not instrumented.
- Everything not converted still reads the legacy `DB`. Observed: on `alpha.localhost`, `/products/sample-tee` returns the legacy product and `/products/alpha-anvil` returns 404. This is expected for M0 and is the main M1 job.
- Counters and the `/api/dev-tenants` route are dev-only and exist only with `BENCH_ENABLED=1`.

## 6. Risks found

1. **PBKDF2 login does not fit the free plan.** 190 to 590 ms locally against 10 ms. minshop uses it for the admin password (setup wizard and `/admin/login`), so M1 must replace it (magic link / HMAC session, or Cloudflare Access).
2. **SSR CPU is unknown.** Local wall times of 70 to 400 ms say nothing precise about CPU, but the heaviest pages (product page, admin orders, checkout) are the ones to watch. The only reliable number comes from a deployed Worker.
3. **A missed `env.DB` silently reads the wrong database.** There are more than 100 `env.DB` uses in `src/` (search output was capped at 100, so the exact count is higher). M1 should drop the legacy `DB` binding so misses fail loudly, and add a lint rule, as the plan says.
4. **10 D1 databases per account caps the platform at roughly 10 stores**, fewer if any database is shared (control, backups, registry). The plan's tenant-per-D1 design hits this hard limit before any traffic limit.
5. **Tenant registry is code plus static bindings.** Adding a store means a `wrangler.jsonc` binding and a redeploy. The Workers limit on bindings per Worker was not checked here.
6. **Cache and purge are not tenant-aware.** `purgeCacheTags` purges by tag with no tenant in the tag, and catalog responses carry shared cache tags. Keep Workers caching off until tags are tenant-scoped (the config has it off).
7. **`GET /checkout?method=demo` writes.** It reserves stock and creates a pending order on a GET. 200 requests sold out the seeded product. On a public store this can drain stock and burn the 100k D1 writes per day. Disable the demo rail in production or make it POST-only.
8. **Local dev gaps from upstream:** cache purge throws in local workerd (setup item 7), and the Windows build bug (item 3). Both were hit within the first hour.
9. **Unpatched dependencies:** 17 npm audit findings, including 1 critical.
10. **Observability sampling:** `head_sampling_rate: 1` in `wrangler.jsonc` (plan risk 10) is unchanged.
11. **Single upstream maintainer.** Pinned in `UPSTREAM.md`.

## 7. What changed versus upstream

Edited: `astro.config.mjs` (Windows path fix), `wrangler.jsonc` (2 local D1 bindings), `src/middleware.ts` (tenant pick, 404, settings and menus from tenant DB), `src/worker.ts` (cron loops over tenants), `src/pages/index.astro` and `src/features/products/ProductList.astro` (read through tenant DB), `src/env.d.ts`, `.gitignore` (`.spike/`).
Added: `src/features/tenant/registry.ts`, `src/pages/api/dev-bench.ts`, `src/pages/api/dev-tenants.ts`, `seed-alpha.sql`, `seed-beta.sql`, `UPSTREAM.md`, `SPIKE-RESULTS.md`, and under `tools/`: `reset-git.mjs`, `wr.mjs`, `smoke.mjs`, `setup-store.mjs`, `reset-local-db.mjs`, `bundle-size.mjs`, `swap-stripe.mjs`, `cpu-bench.mjs`, `seed-tenants.mjs`, `isolation-check.mjs`, `lib/req.mjs`.
`npm run check` (astro check) reports 0 errors after these changes.

## 8. How to rerun

1. `npm ci`, then `npm run build`, then copy the three dev values into `dist/server/.dev.vars` (`SECRETS_KEK`, `AUTH_SECRET`, `BENCH_ENABLED=1`).
2. `node tools/seed-tenants.mjs`, then `npx wrangler dev -c dist/server/wrangler.json --persist-to .wrangler/state`.
3. `node tools/isolation-check.mjs`
4. Bundle: `node tools/bundle-size.mjs --run --label x`.
5. CPU screen: the numbers in section 4 were taken on the build before the tenant middleware, with `node tools/cpu-bench.mjs --n 200`. On the final build the plain `127.0.0.1` host returns 404, so the script needs `--host alpha.localhost`; that mode was not run, and pages not yet converted would read the legacy DB.

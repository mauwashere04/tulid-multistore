# tulid-multistore M1 results

Date: 2026-11-12. Branch `m1`, local only: no deploy, no push, no Cloudflare login, no real Cloudflare API call, no email sent. `SPIKE-RESULTS.md` (M0) is unchanged.

**Status: every M1 phase that has a commit is done and checked locally (phase 1 has no commit, see section 1). Two things are not proven and block any cutover: real Cloudflare CPU time per request, and the real provisioning path (`RealCloudflareProvisioner` has never run).** Local wall times and a local startup profile cannot settle either. Read a throwaway deploy before any store goes live.

## 0. What was run now, and what is reused

Run in this phase (phase 6), on the `m1` build:

- Boundary test file and `npm run check` (Part A).
- Two builds, two `wrangler deploy --dry-run --outdir` bundle measurements (through `tools/bundle-size.mjs`), `wrangler check startup`, `tools/cpu-bench.mjs`.
- Read-only: `git grep` on `main`, `npm ls`, reading the `.spike/*.json` files.

Reused, not rerun (the phase 6 prompt said not to): isolation check, platform check, auth check, checkout check, `npm audit`. Their results below come from the recorded runs in `.spike/*.json` and the phase commit messages. Those files are gitignored, so they exist only on this PC. The recorded runs finished between 04:26 and 05:53 (+08:00); the last M1 code commit (`bee7226`) is 05:53:55. Since then only `scripts/check-themes.mjs` changed (`ed38905`), and I did not verify that the working tree during those runs was byte-identical to the commit.

I also ran the full unit suite once after the boundary fix, before the prompt was revised to drop it. It passed. No counts are cited here.

## 1. What was done per phase

| Phase | Commit | Time (+08:00) | What |
|---|---|---|---|
| M0 spike | `5f240cd` | 02:30 | Copy of minshop `c964bf7`, two-tenant isolation spike. See `SPIKE-RESULTS.md`. |
| 1 | none | | No commit for phase 1 exists on `m1`; the first M1 commit is phase 2. I cannot say from the repo what phase 1 covered. |
| 2 | `00a15c0` | 02:54 | Tenant database everywhere: `tenantDb()` through `AsyncLocalStorage`, R2 key prefix per store, per-store origin and currency, ban check for the legacy `env.DB`. |
| 3 | `370c258` | 03:55 | Magic-link admin sign-in with no PBKDF2 on requests, roles, `admin_users` / `auth_tokens` / `admin_audit` tables, invite-gated setup. |
| 4 | `03ffab2` | 04:26 | `GET /checkout` is render-only (POST reserves), demo rail off by default, legacy-DB trap with a negative control, cross-host isolation checks. |
| 5A | `e930a94` | 05:01 | `npm audit` 17 to 6 findings: astro 7.4.11, `@astrojs/cloudflare` 14.4.7, markdown-it 15.0.3, via `npm update` (no `--force`). Audit table tool. |
| 5B | `bee7226` | 05:53 | Platform dashboard on `platform.localhost`, `Provisioner` interface with `MockProvisioner`, `RealCloudflareProvisioner` (constructor throws, endpoint shapes UNVERIFIED), recorded and resumable create-store job, D1 cap handling at 7/8/9/10, owner invite send/resend/revoke, signed 60 s single-use jump into a store, `scripts/add-store.mjs` local mode (gamma). |
| Boundary fix | `ed38905` | 06:22 | `scripts/check-themes.mjs` path separators on Windows. See section 10. |
| 6 | this commit | | Re-measure, `tools/swap-themes.mjs`, this file. Find the sha with `git log -1 --format=%h -- M1-RESULTS.md`. |

The commit messages for phases 2 to 4 are one line each. Their details in sections 2 to 6 come from the code and the recorded check output, not from the messages.

## 2. Legacy `env.DB`

| | Count | Method |
|---|---|---|
| Before (`main`, `986a5df`) | 389 lines in 72 files under `src/` | `git grep -E 'env[[:space:]]*\??\.[[:space:]]*DB'`. Comment lines are included, and `env['DB']` / `{ DB } = env` forms are not matched. M0 could only say "more than 100" because its search was capped. |
| After (`m1`) | 0 outside `src/features/tenant/` | `tools/check-no-legacy-db.mjs` (run by `npm run check`, passed in this phase). It matches `env.DB`, `env?.DB`, `env['DB']`, `{ DB } = env` and `locals.runtime.env.DB`, with comments stripped. |

- **Allowlist:** none. `tools/legacy-db-allowlist.json` does not exist, so no file is exempt. The one exemption is the directory `src/features/tenant/` (the registry and the trap live there).
- **No shared binding:** `wrangler.jsonc` has no `DB` binding. It has `DB_ALPHA`, `DB_BETA`, `DB_GAMMA`, `PLATFORM_KV` (no id), and the R2 buckets `BUCKET` and `FILES`. A missed conversion now fails loudly instead of reading another store.
- **Runtime trap:** recorded in the isolation run (section 5): trap installed, 0 legacy reads over the whole run, a deliberate read throws and is counted, so a "0 reads" result would fail if the trap were broken. This closes the M0 limit that the legacy `DB` was not instrumented.

## 3. Login choice and measurements

**Choice:** emailed single-use sign-in link, then an HMAC-signed session cookie. No password exists or is checked. M0 named two options (magic link / HMAC session, or Cloudflare Access); phase 3 took the first. Access was not used.

Why: PBKDF2-SHA256 at 100k iterations cannot fit a 10 ms CPU limit. In-worker timings, local, 200 samples each, 1 ms timer:

| Operation | M0 p50 / p95 ms | This run p50 / p95 ms | Per-call average in batches of 200, p50 / p95 ms |
|---|---|---|---|
| `hashPassword` (PBKDF2, retired) | 487 / 911 | 156 / 416 | n/a |
| `verifyPassword` (PBKDF2, retired) | 592 / 932 | 159 / 1011 | n/a |
| M1 sign-in link: issue | n/a | 0 / 1 | 0.11 / 0.13 |
| M1 sign-in link: verify | n/a | 0 / 1 | 0.17 / 0.23 |
| M1 admin session cookie: issue | n/a | 0 / 1 | 0.12 / 0.14 |
| M1 admin session cookie: verify | n/a | 0 / 1 | 0.16 / 0.19 |

- The PBKDF2 rows are still far over 10 ms, on every run. That is why it was dropped.
- The 0 ms in-worker readings are the timer floor. The batch averages are the usable numbers: about 0.1 to 0.2 ms per operation.
- PBKDF2 code still exists in `src/features/auth/password.ts`. A search of `src/` shows it is called only from the dev bench route. A stale comment in `src/env.d.ts` still describes the old password flow.

Behavior, from the recorded auth check (all passed, 05:52):

- `/admin` without a session redirects to `/admin/login`. `/admin/setup` is refused without an invitation. Admin APIs answer 401.
- A link opens a confirm page; GET does not spend it; POST spends it once. A second use fails.
- The sign-in form answers the same for an unknown address, and a second request inside a minute issues no second link.
- Links point at the store's own origin. A link signed for one store is rejected by another. A session cookie from one store does not work on another (checked alpha to beta and back).
- Cookie: `admin_session`, host-only, HttpOnly, SameSite=Lax, 7 days.
- Roles: owner and staff. Staff can open `/admin`, orders and stock, and can set stock. Staff get 403 on products, settings, shipping, users, setup, categories, media, pages, navigation, refunds and product creation. An owner can invite staff but not another owner (platform only).
- Signing a staff member out everywhere kills their cookie at once, and re-inviting an owner kills that owner's earlier session. An owner can disable staff and cannot disable themselves.
- Audit trail events seen: `invite_accepted`, `login`, `logout`, `invite_issued`, `stock_changed`, `sessions_revoked`, `user_disabled`.
- The first owner to sign in removes the retired password hash and the reset flag.

## 4. Checkout proof

Recorded runs of `tools/checkout-check.mjs` on the alpha store:

**Demo rail on** (`ENABLE_DEMO_RAIL=1`), run 05:53:

| Check | Result |
|---|---|
| 200 GETs of `/checkout?method=demo` | all 200, none redirected to `/pay` |
| stock | 33 to 33 |
| `checkout_reservations` | 3 to 3 |
| `pending_payments` | 3 to 3 |
| `orders` | 0 to 0 |
| GET page | a pre-filled form that POSTs to `/checkout`; nothing is submitted for the shopper |
| one POST `/checkout` | 303 to `/pay/otk_...`; stock 33 to 32; reservations 3 to 4 |

**Demo rail off** (the production default), run 04:26 (phase 4; not rerun after phase 5B):

| Check | Result |
|---|---|
| `/api/checkout` lists `demo` | no |
| GET `/checkout?method=demo` | 303 to `/cart` |
| POST `/checkout` with demo | refused, 303 to `/cart` |
| anything reserved or created | no (counts unchanged) |
| cart page | no demo button |

The flag is read in `src/features/payments/index.ts` (`demoRailEnabled()`); it is on only when `ENABLE_DEMO_RAIL` is `1`, which is set in the gitignored `.dev.vars`. This closes M0 risk 7 (a GET that wrote). In this phase the CPU screen requested the demo URL 200 times and got 200 each time, but I took no database counts in that run, so the side-effect proof is the recorded run above.

## 5. Isolation check (alpha, beta, gamma)

Recorded run, 05:50, all checks passed (108, matching the `bee7226` commit message). Stores: alpha (2 products, "Alpha Store"), beta (3 products, "Beta Store"), gamma (2 products, "Gamma Store").

| Group | Result |
|---|---|
| Home and catalog on each store: 200, only its own products, only its own store name | PASS |
| Host match ignores case and port (`ALPHA.LOCALHOST:8787` is alpha) | PASS |
| Unknown hosts `unknown.localhost`, `alpha.localhost.evil.com`, `xalpha.localhost`, `example.com`, `127.0.0.1:8787`: 404 with no product data, on `/` and `/products` | PASS |
| Unknown hosts made no tenant DB call (alpha, beta, gamma counters +0) | PASS |
| Cron: each tenant swept once (run counter +1, DB calls +5), each DB holds a fresh `cron_last_run` marker | PASS |
| Product pages and product API per store: own product 200; other stores' products and the old `sample-tee` 404 | PASS |
| Owners signed in on all three stores | PASS |
| Admin cookie of store A on store B: redirected to sign-in, admin API 401, for all six ordered pairs | PASS |
| Owner of A editing B's or C's product id through the admin API: 404; the other store's product unchanged | PASS |
| Adding another store's product id to the cart sets no cart | PASS |
| Images: own upload served; other stores' image key, a `..` climb out of the prefix, and a raw prefixed key all 404 | PASS |
| Orders: an alpha demo order reaches `/pay`; beta and gamma get 404 on alpha's `/pay`, status URL, and no order data on `/order` | PASS |
| Legacy `env.DB` trap installed, 0 reads in the run; negative control: a deliberate read throws and is counted | PASS |

## 6. Platform dashboard and D1 cap

Recorded platform check, 05:46, all passed (141, matching the `bee7226` message). All of it ran against the **mock** provisioner and local files.

- **Access:** `platform.localhost` is a registry entry that is not a store. It serves no storefront, no store admin and no dev routes. Store hosts and lookalike hosts get 404 on `/platform`. Cross-site POST is 403. Responses are `no-store`.
- **Operator sign-in:** emailed link, same neutral answer for non-operators, one link per cooldown, tampered or other-store links rejected, single use, cookie host-only and HttpOnly. Owner and staff sessions get 403 on the dashboard.
- **Dashboard:** lists slug, hostnames, status, currency, theme, D1 binding and created date for alpha, beta and gamma, and shows the counter "D1 used: 3/10".
- **Create store (mock):** six recorded steps (`cap_check`, `create_d1`, `migrate`, `register`, `redeploy`, `invite`), database named `tulid-<slug>`, binding `DB_<SLUG>`, location hint `apac`, 41 migrations applied, owner invite link returned once and not stored. The mock store is listed but not served (404). Duplicate slug, duplicate hostname, the platform hostname, a reserved slug, a bad slug and a bad email are all refused with no store and no job created.

Cap tests (the new store's position, with the mock database count as seeded by the test):

| Existing databases | Behavior | Result |
|---|---|---|
| 7 | Store created, no warning | PASS |
| 8 | Stops at `cap_check`: "database 9 of 10", 1 slot left after it; nothing created while waiting; the dashboard offers the decision; Resume without acknowledging stays blocked; after acknowledging, created as #9 | PASS |
| 9 | Stops at `cap_check`: "database 10 of 10 (the last free slot)"; same blocking; after acknowledging, created as #10 | PASS |
| 10 | **Refused** at `cap_check`: "already has 10 of 10 D1 databases. Nothing was created."; acknowledging does not override; no database, store or later step runs; the failed step and reason are shown | PASS |

The warning text says past 10 you must choose Workers Paid ($5/mo) or the shared-database refactor, and that nothing upgrades automatically.

- **Invites:** send, resend (only the newest stays valid), revoke (a revoked link cannot be accepted, a second revoke says it is gone). An invite made by the CLI for gamma is accepted by the Worker.
- **Jump into a store:** signed token, 60 s, single use, bound to one store (a token for alpha is rejected by beta without being spent). It is not an invite link. It gives role `platform` with that store's own host-only cookie. Every jump is in the store's `admin_audit` and in the platform activity list. An expired token was rejected 62 s after issue. No token is stored in dashboard data.

## 7. npm audit: 17 to 6

Before (phase 5A start): 17 findings (1 critical, 14 high, 2 moderate). After (recorded in phase 5A, 05:01; **not rerun in phase 6**, so new advisories may have appeared since): 6 findings (4 high, 2 moderate, 0 critical). The one critical finding was `astro`. Commit `e930a94` bumped `astro`, `@astrojs/cloudflare` and `markdown-it` with `npm update` (no `--force`).

I checked the installed versions in `node_modules` and `npm ls` today. They match the vulnerable ranges in the recorded audit.

"In Worker bundle" below is the audit tool's marker-string search of `dist/server`. It is a heuristic, not proof.

| Package | Severity | Installed | Path | Runtime or dev/build-only | Action, or why it does not apply |
|---|---|---|---|---|---|
| `fast-uri` | high | 3.1.5 (fixed in 3.1.9) | `@astrojs/check` > `@astrojs/language-server` > `volar-service-yaml` > `yaml-language-server` > `ajv` > `fast-uri` | Dev only: editor and type-check tooling (`astro check`). No marker in the bundle. | `npm audit fix` is non-breaking per npm. Not applied in M1 (the 5A commit records no reason). Not reachable from the Worker. |
| `miniflare` | high | 4.20260730.0 (root devDependency) | Root devDependency; also pulled as a 5.x beta by `@astrojs/cloudflare` > `@cloudflare/vite-plugin` and by `wrangler` | Dev/build-only: the local simulator. No marker in the bundle. | Its finding is inherited from `sharp` and `undici`. The fix npm offers is `miniflare@4.20250508.2`, an older version, so it is not usable. Clears when the `sharp` and `undici` copies under it are patched. |
| `sharp` | high | 0.35.2 (affected below 0.35.5) | Root `miniflare` 4.20260730.0 > `sharp`. The copies under `astro`, the adapter's `miniflare` and `wrangler` are 0.35.5 and not flagged. | Dev/build-only. The Worker runs `imageService: 'passthrough'` and has no `IMAGES` binding, so it does no `sharp` work. | Not determined. The fix npm offers is an older root `miniflare`, which is not usable. Whether `npm update sharp` can reach 0.35.5 under root `miniflare`'s range was not tried (phase 6 changes no dependencies). |
| `undici` | high | 7.29.0 (18 advisories; fixed in 7.29.1 and 7.30.1) | Root `miniflare` > `undici`, held at `^7.29.0` by the `overrides` entry in `package.json`; deduped under the adapter's and wrangler's `miniflare` 5.x beta | Dev/build-only. The Worker uses Cloudflare's own `fetch`. No marker in the bundle. | Raising the override floor to `^7.30.1` would likely clear it. One line in `package.json`; not tried. The `undici` 8.12.4 under `astro` > `unifont` is a different major and not flagged. |
| `@vitest/mocker` | moderate | 4.1.10 (affected up to 4.1.11) | `vitest` > `@vitest/mocker` | Dev only: test runner. | `npm audit fix` is non-breaking per npm. Not applied. The advisories concern vitest's mocking features; I did not assess exposure beyond "test runner only". |
| `vitest` | moderate | 4.1.10 | Root devDependency | Dev only. | Same fix as `@vitest/mocker`. |

The tool marks `miniflare`, `sharp` and `undici` as "in the production tree" because it matches by package name and the Cloudflare adapter (a `dependency`) pulls `miniflare` 5.x. That adapter is build and dev tooling; it does not put these packages in the Worker.

## 8. Bundle and startup

Worker upload from `wrangler deploy --dry-run --outdir` (uploads nothing), through `tools/bundle-size.mjs`. Limits as encoded in that tool: 64 MiB raw, 3 MiB gzip (3072 KiB). I did not recheck those limits against current Cloudflare documentation.

| Build | wrangler Total Upload | wrangler gzip | Files | Sum raw | Sum gzip -9 | Limits |
|---|---|---|---|---|---|---|
| M0 final (from `SPIKE-RESULTS.md`) | 2885.24 KiB | 663.83 KiB | n/a | 2.818 MiB | 0.725 MiB | PASS |
| **M1** | **2980.54 KiB** | **698.01 KiB** | 184 | 3,052,186 B (2.911 MiB) | 806,469 B (0.769 MiB) | PASS |
| **Two themes** | **2998.56 KiB** | **702.11 KiB** | 190 | 3,070,630 B (2.928 MiB) | 813,236 B (0.776 MiB) | PASS |

- M1 against M0: +95.30 KiB upload (+3.3%), +34.18 KiB gzip (+5.1%).
- Two themes against M1: +18.02 KiB upload, +4.10 KiB gzip, +6 files. M1 uses about 22.7% of the gzip limit; two themes about 22.9%.
- The M1 figures are identical to the numbers recorded in an earlier phase, so the build is reproducible.
- Largest M1 files (raw): `chunks/payments_*.mjs` 549,582 B, `chunks/sitemap.xml_*.mjs` 534,138 B, `entry.mjs` 381,244 B, `chunks/token_*.mjs` 272,819 B, `chunks/markdown_*.mjs` 207,348 B.

**How "two themes" was built.** minshop selects its theme at build time (the `#theme` alias, `theme.config.json`, `scripts/themes.mjs`). `tools/swap-themes.mjs add` writes one temporary route, `src/pages/zz-two-themes-probe.astro`. It imports the six `market` templates by relative path and renders them behind a condition that is never true, so the bundler cannot drop them. No existing file is edited. I then built, measured, and ran `restore`, which deletes the route and checks that `git status --porcelain` equals the pre-swap snapshot and that `git diff HEAD` is empty.

- **Positive control:** a market-only string was found in `chunks/zz-two-themes-probe_*.mjs` of the two-themes build.
- **Negative control:** the same string is absent from the normal M1 build.
- **Not covered:** the extra Tailwind CSS for `market` (a client asset, not part of the Worker upload). Runtime theme selection (the `v1-plan-r2` registry) is not built. A third theme, `studio`, exists on disk and was not measured. Roughly 18 KiB upload and 4 KiB gzip per extra theme of this size is an extrapolation, not a measurement.

**Startup.** `node tools/wr.mjs check startup -c dist/server/wrangler.json --outfile .spike/worker-startup.cpuprofile` (wrangler 4.160.1; flags read from `--help` first). It built and profiled locally. It asked for no login and its output shows no upload step. I found no stored wrangler login file on this machine (I did not inspect environment variables), and `tools/wr.mjs` sets `CI=1`. One run:

| Measure | Value |
|---|---|
| Profile window | **623.5 ms** |
| Active | 288.1 ms (0.0 ms garbage collection) |
| Idle | 334.8 ms |
| Samples | 129 |
| Bundle reported by the command | 2980.54 KiB, gzip 697.65 KiB |
| Limit | 1 s |

Headline: 623.5 ms of the 1 s limit, which leaves about 376 ms. I chose the window rather than the 288.1 ms active time because it is the more cautious reading. Wrangler itself warns that this profile ran on this machine's CPU and will not match Cloudflare's number. It is one sample with no spread.

## 9. CPU screen (local wall time, NOT Cloudflare CPU)

`node tools/cpu-bench.mjs --as alpha.localhost --n 200` against `wrangler dev` of the M1 build (all bindings local), 200 requests per row after 10 warm-up, over loopback. Every row answered 200 on all 200 requests. The script's flag is `--as`; the `--host` in the prompt is not a flag it reads, and `alpha.localhost` is its default, so the run measured the intended host.

| Page | Path | M1 p50 ms | M1 p95 ms | M0 p50 ms | M0 p95 ms |
|---|---|---|---|---|---|
| Home | `/` | 34.0 | 41.2 | 129.5 | 219.7 |
| Catalog | `/products` | 36.6 | 50.1 | 105.0 | 149.5 |
| Product page | `/products/alpha-lantern` | 47.6 | 64.8 | 208.5 | 308.7 |
| Cart (1 item) | `/cart` | 26.3 | 31.7 | 69.7 | 104.7 |
| Checkout, GET, demo rail on | `/checkout?method=demo` | 24.8 | 29.9 | 393.2 | 550.6 |
| Admin login | `/admin/login` | 24.2 | 33.8 | 95.3 | 146.3 |
| Admin orders (owner session) | `/admin/orders` | 37.6 | 57.2 | 301.5 | 399.0 |
| Noop API (floor) | `/api/dev-bench?op=noop` | 15.2 | 21.7 | 26.1 | 34.0 |

Read these with care:

- **M0 and M1 are not comparable.** M0 ran on a single-database build before the tenant middleware, on host `127.0.0.1`, with a different product page (`sample-tee`). The noop floor itself differed (26.1 ms in M0 against 15.2 ms now, and M0's own floor varied between 16.6 and 36.0 ms across three runs). The machine looks quieter this time. Do not read the drop as a speedup.
- **Checkout is a different operation.** In M0 the GET wrote (reserve stock, create an order, answer 303). Now it renders a form. The row measures the new behavior with the demo rail on locally; with the rail off in production the GET redirects to `/cart`, which I did not time.
- **Against the 10 ms limit:** every page is above the noop floor by 9.0 ms (admin login) to 32.4 ms (product page) at p50. That is wall time, and it includes D1 over IPC and the local proxy. It says nothing precise about CPU, so this screen cannot pass or fail the 10 ms limit.
- Crypto timings are in section 3.

## 10. Boundary fix (upstream bug)

- **Symptom:** on this PC the storefront boundary tests failed (5 of the 12 in `test/storefront/boundary.test.mjs`), and `node scripts/check-themes.mjs` reported every allowed import as forbidden.
- **Cause:** in `scripts/check-themes.mjs`, `resolveLocal()` and `walk()` build paths with `node:path` `join` and `normalize`, which use backslashes on Windows (`src\features\storefront\models.ts`). Every rule compares against forward-slash constants (`MODELS_MODULE`, `` `${CONTROLS_DIR}/` ``, and the `DENIED_PATHS` prefixes). On Windows nothing matched. The allowlist rejected every legal import, and the denylist matches (D1 query modules, refund code, binding-aware config) never fired, so violation fixtures that should be flagged for those reasons were not.
- **Fix** (`ed38905`, 12 insertions and 3 deletions, that one file): a `toPosix = (path) => path.split(sep).join('/')` helper using `sep` from `node:path`, applied to the value `resolveLocal()` returns and to the paths `walk()` yields. No rule was loosened, no message wording changed, the test file was not touched. On Linux and macOS `sep` is `/`, so it changes nothing there.
- **Result:** the boundary test file passes. `node scripts/check-themes.mjs` prints `storefront boundary: ok`. Run directly on `test/storefront/violations/controls` and `.../template`, the checker still exits 1 with the expected messages (`cloudflare:workers`, `a D1 query module`, `refund code`, `Astro.locals`, `import type`, the `→` chain, `node:fs/promises`). `npm run check` reports 0 errors.
- **Upstream:** the file comes from minshop (`ddyy/minshop` at `c964bf7`), so this is an upstream bug that would hit any Windows contributor. Worth offering back later. Nothing was opened upstream.

## 11. Status of the M0 risks

| M0 risk | After M1 |
|---|---|
| 1. PBKDF2 login does not fit | Replaced by magic links; PBKDF2 no longer on a request path. Real CPU of the new path unverified. |
| 2. SSR CPU unknown | **Still unknown.** |
| 3. A missed `env.DB` reads the wrong database | Closed locally: binding removed, ban check, runtime trap with a negative control. |
| 4. 10 D1 databases per account | **Still true.** The dashboard now warns and waits for acknowledgement at 8 and 9, and refuses at 10; it does not remove the cap. |
| 5. Registry is code plus static bindings | **Still true** (`tenants.json` plus `wrangler.jsonc`). The create-store `register` and `redeploy` steps are mocked. The per-Worker binding limit was never checked. |
| 6. Cache and purge not tenant-aware | **Not shown to be fixed** by any M1 commit message. The Workers cache stays off (`"cache": { "enabled": false }`). |
| 7. `GET /checkout?method=demo` writes | Closed (section 4). |
| 8. Local dev gaps (cache purge throws, Windows build) | Unchanged. Admin saves that purge the cache still return 500 locally. |
| 9. Unpatched dependencies | 17 to 6, all dev or build side by the audit tool's marker search (section 7). |
| 10. Observability sampling | `head_sampling_rate: 1` unchanged. |
| 11. Single upstream maintainer | Unchanged. Pinned in `UPSTREAM.md`. |

## 12. Open risks

1. **Real CPU per request is unknown.** All CPU evidence is local wall time. The 10 ms free-plan limit can only be read from a deployed Worker. Product page, admin orders and checkout are the pages to watch.
2. **Provisioning against real Cloudflare does not exist yet, and the account caps at 10 D1 databases.** `RealCloudflareProvisioner` throws on construction and its endpoint shapes are guesses. Every store also needs a `wrangler.jsonc` binding and a redeploy. The first store past 10 forces a $5/mo plan or a data-model refactor.
3. **Six dev-only routes ship inside the production Worker.** `/api/dev-bench`, `/api/dev-auth`, `/api/dev-links`, `/api/dev-tenants`, `/api/dev-platform` and `/api/dev-legacy-probe` each return 404 unless `BENCH_ENABLED` is `1` and the request hostname is `localhost`, `127.0.0.1` or `*.localhost`. I read all six and they share that guard. `BENCH_ENABLED` lives in the gitignored `.dev.vars`, which is never uploaded. The hostname condition should not be satisfiable from outside on Cloudflare, since the URL hostname is the routed one, but I did not test that on a deployed Worker. The cost is dead code and extra attack surface that depends on two conditions staying true; `/api/dev-auth` can issue owner invites.
4. **Sign-in link delivery was never exercised with a real provider.** Every link in the checks was captured by the dev capture; no email provider was called. If delivery fails, no admin can sign in.
5. **The remaining 6 audit findings are dev or build side, but the "not in the bundle" claim is a string search.** Two are fixable with the non-breaking `npm audit fix`, and one is fixable with a one-line override change. None of that is done.
6. **Evidence lives only on this PC.** `.spike/` is gitignored. The check scripts are in git; their output files are not. Re-running needs the local state under `.wrangler/state`.
7. **Cache purge is still not shown to be tenant-aware** (section 11). Keep the Workers cache off until it is.
8. **Not run:** `npm run verify` (upstream's full gate, which includes bash-based D1 integration scripts) in this phase.

## 13. UNVERIFIED

- **Cloudflare API endpoint shapes, request and response bodies, and error cases in `RealCloudflareProvisioner`** (create D1 database, location hints, run migrations, bind and redeploy). Never called. The `apac` location hint and the 41-migration run were recorded against the mock only.
- **Real CPU time per request** and the real startup time on Cloudflare. The local profile (623.5 ms window, 288.1 ms active) is from this machine.
- **The bundle size limits** (64 MiB raw, 3 MiB gzip) as encoded in `tools/bundle-size.mjs`; not rechecked against current Cloudflare documentation.
- **Anything mocked:** the platform dashboard's create-store job (database creation, registration, redeploy), D1 counts for the 7/8/9/10 tests, sign-in and invite email delivery, and the invite and sign-in link capture.
- **Payments:** no real Stripe, PayPal, OpenNode or Lightning flow was run. The demo rail was the only rail exercised.
- **Per-Worker binding limit** for many `DB_*` bindings (M0 risk 5).
- **Demo-rail-off behavior on the final code:** recorded at phase 4, not rerun after 5B.
- **That the recorded checks ran on exactly the committed code** (section 0).
- **Two themes at runtime:** only the extra Worker JavaScript was measured, not rendering or CSS.
- **Behavior on Node 22** (`.nvmrc`). Everything ran on Node 24.

## 14. Decisions for Mau

Safe local defaults I used where a decision was needed:

1. **Startup headline:** the 623.5 ms profile window, not the 288.1 ms active time.
2. **CPU bench flag:** used `--as alpha.localhost`, because the script has no `--host`.
3. **Checkout row:** measured with the demo rail on locally (production default is off).
4. **`tools/swap-themes.mjs`:** committed with this phase. It is a scratch tool that writes one temporary route and removes it, and it refuses to start if any tracked file is modified. Delete it if you do not want it kept.
5. **Dependencies:** none changed in phase 6.

Decisions that are yours:

- **D1 cap (money):** at store 11, Workers Paid ($5/mo) or the shared-database refactor. Nothing upgrades automatically.
- **Throwaway deploy for real CPU:** needs a Cloudflare login and account, so it was not done. When and on which account?
- **Dev-only routes:** keep them guarded in the production bundle (current), or strip them from production builds. Stripping removes risk 3.
- **Demo rail:** keep the flag (current, off by default), or remove the rail from the multi-tenant build.
- **Audit:** apply `npm audit fix` (clears `fast-uri`, `vitest`, `@vitest/mocker`) and raise the `undici` override floor to `^7.30.1`? Both were left alone.
- **Production sign-in delivery:** which email provider (Resend or Cloudflare Email) sends admin sign-in and invite links, and who owns its setup.
- **Themes:** whether M2 builds runtime theme selection (the registry design in `v1-plan-r2`). Measured cost is about 18 KiB upload per extra theme of this size.
- **Upstream:** whether to offer the `check-themes.mjs` fix back to minshop later.

## 15. How to rerun

1. `npm run build` (recreates `dist/server/.dev.vars` from the root `.dev.vars` through the `postbuild` hook).
2. Bundle: `node tools/bundle-size.mjs --run --label m1`.
3. Two themes: `node tools/swap-themes.mjs add`, `npm run build`, `node tools/swap-themes.mjs verify`, `node tools/bundle-size.mjs --run --label two-themes`, `node tools/swap-themes.mjs restore`, then `npm run build` again for the normal build.
4. Startup: `node tools/wr.mjs check startup -c dist/server/wrangler.json --outfile .spike/worker-startup.cpuprofile`.
5. CPU: `node tools/wr.mjs dev -c dist/server/wrangler.json --persist-to .wrangler/state`, then `node tools/cpu-bench.mjs --as alpha.localhost --n 200`.
6. Checks: `node tools/isolation-check.mjs`, `platform-check.mjs`, `auth-check.mjs`, `checkout-check.mjs [--expect-demo-off]`, `npm run check:tenant-db`.

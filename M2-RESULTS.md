# tulid-multistore M2 results: theme system

Date: 2026-11-12. Branch `m2` (from `m1` at `ffd9df4`). Local only: no deploy, no push, no Cloudflare login or API call, no email. Design source: `v1-plan-r2.md` section 2 and the M2 row of the milestones table.

**Status: all four phases are built and committed. A finish pass on this branch ran the admin editor, draft preview and publish on alpha and beta (local `astro dev` only). Shop links now go to `/products`. `@tailwindcss/node` and `@tailwindcss/oxide` are declared. The bundle numbers in section 4 are from a rebuild after phases 3 and 4.** Nothing here has seen real Cloudflare CPU, a deployed Worker or load.

## 1. What was done per phase

| Phase | Commit | What |
|---|---|---|
| 1. M1 carryovers | `d533b42` | The six `dev-*` routes moved to `src/dev-routes/` and registered only by `astro dev` (`injectRoute` when `command === 'dev'`). They keep their `BENCH_ENABLED` and loopback guard. Demo rail untouched. `undici` override raised to `^7.30.1` (lockfile 7.30.2), `fast-uri` updated to 3.1.9, stale password comment in `env.d.ts` fixed. |
| 2. Packages and registry | `aa1b191` | Theme package format, `essentials` (from `default`) and `essentials-fork`, a generated `src/themes/registry.ts` that replaces the `#theme` alias, per-theme static CSS at `/_themes/<id>/<version>/theme.css`, `npm run theme:fork`, and a bundle guard in `postbuild`. |
| 3. Per-store installs | `c7106b0` | Migration `0041_theme_installs`, seeds, the live install read in the middleware's existing D1 batch with a per-isolate cache, inline CSS variables, theme sections on the home page. |
| 4. Editor, preview, publish | this commit | Admin → Theme, owner and platform roles, audit events, draft preview, single-UPDATE publish, this file. |

Files changed, by phase:

- **Phase 1:** `astro.config.mjs`, `package.json`, `package-lock.json`, `src/env.d.ts`, `src/middleware.ts`, `src/features/tenant/registry.ts` (comment), `src/features/auth/delivery.ts` (comment); moved `src/pages/api/dev-*.ts` to `src/dev-routes/`; new `src/dev-routes/paths.ts`.
- **Phase 2:** new `src/themes/{types.ts,resolve.ts}`, `src/themes/essentials/`, `src/themes/essentials-fork/`, `scripts/{theme-registry,theme-assets,theme-fork,bundle-guard}.mjs`, `tools/lib/bundle.mjs`, `public/_headers`; edited `astro.config.mjs`, `scripts/theme-css.mjs`, `tools/bundle-size.mjs`, `package.json`, `.gitignore`, `theme.config.json`, `src/features/tenant/{tenants.json,registry.ts}`, `src/features/storefront/models.ts`, `src/layouts/Layout.astro`, and the five pages that imported `#theme` (`ProductList`, `products/[slug]`, `pages/[slug]`, `categories/[slug]`, `search`).
- **Phase 3:** new `migrations/0041_theme_installs.sql`, `src/features/theme/{installs,vars,sections}.ts`; edited `seed-{alpha,beta,gamma}.sql`, `src/middleware.ts`, `src/env.d.ts`, `src/layouts/Layout.astro`, `src/pages/index.astro`, `src/themes/resolve.ts`.
- **Phase 4:** new `src/features/theme/{db,editor}.ts`, `src/pages/admin/theme.astro`, `src/pages/api/admin/theme.ts`, `src/components/ThemeField.astro`, this file; edited `src/features/auth/{roles,audit}.ts`, `src/features/media/upload.ts` (key prefix argument), `src/layouts/{AdminLayout,Layout}.astro`, `src/middleware.ts`, `src/env.d.ts`.

## 2. M2 acceptance items

| # | Plan item | Status | Evidence and limits |
|---|---|---|---|
| 1 | Two stores on the same Worker show **different themes** (Essentials vs a fork), chosen by hostname | **Met locally** | One `astro dev` run, each home page opened once. `alpha.localhost`: stylesheet `/_themes/essentials/1.0.0/theme.css`, sections hero and product-grid, brand `#111827`, page `#faf8f4`. `beta.localhost`: `/_themes/essentials-fork/1.0.0/theme.css`, hero, product-grid and rich-text, brand `#14532d`, page `#f3f7f1`. Each store picks its theme from its own database. Local dev server only, not a production build and not a deploy. |
| 2 | Admin edits to **colours, fonts, logo, section order and menus** apply **without a deploy** | **Met locally** | `astro dev` on port 4321. Owner session via the dev invite route, then create draft, save brand and page colours plus a hero heading, move a section (Up/Down POST), upload a 1×1 PNG logo. Alpha brand `#aa1133` and heading "Alpha draft heading" rendered on the live home after publish, with no rebuild. Beta the same with `#1d4ed8` / "Beta draft heading". Staff on both stores: `/admin/theme` and `POST /api/admin/theme` are 403. Fonts stay the theme's system stacks (the font list). Menus stay in Admin → Navigation and are not draft-scoped. Drag-and-drop in a browser was not clicked; the same order fields are what the buttons post. |
| 3 | **Draft preview** on the live host is **invisible to customers** | **Met locally** | Signed-in owner `GET /?preview_install=<draft>` on alpha and beta: 200, amber "Draft preview" banner, the draft colour and heading, `cache-control: private, no-store`, `x-robots-tag: noindex, nofollow`. The same URL with no cookie did not show the banner, the draft colour, or the draft heading. |
| 4 | **Publish** flip with **no errors under load** | **Met locally, no load** | Publish returned 303 "Published. Customers see the new theme now." on both stores. The following anonymous home request showed the new colour and heading and no preview banner. No concurrent load was applied. |
| 5 | Theme-settings read adds **at most 1 batched D1 query** and **under 1 ms CPU p95** | **Query count met by construction; CPU UNVERIFIED** | The live install is a third statement in the batch that already read settings and menus: no extra round trip. The JSON columns are parsed once per change and cached per isolate. The preview path adds further reads (the admin session check and the draft row), but only when the parameter is present. CPU was not measured (local wall time cannot answer it). |
| 6 | **CI bundle guard** in place | **Met** | `postbuild` runs `scripts/bundle-guard.mjs`. Re-run on this finish pass, after phases 3 and 4 and the shop-link change. See section 4. |
| 7 | **Theme contract tests pass for every theme** | **Partly met** | The storefront boundary check and the token, prose and container contract tests iterate every discovered theme, including both new packages, and pass. The six component contract tests render the configured theme only (`essentials`, set in `theme.config.json`); `essentials-fork` and the three legacy themes were not rendered by them. |

## 3. How it works

### 3.1 Package format

A theme is a directory under `src/themes/<id>/` with a `theme.json` (id, name, version, extends, contract, settings_schema, sections, templates, fonts). The plan wrote `themes/<id>/`; I kept the existing `src/themes/` so discovery, the boundary checker and the token contract tests cover the new themes with no test changes. The six contract components (`Header`, `Footer`, `Catalog`, `ProductCard`, `ProductDetail`, `ContentPage`) stay flat at the package root for the same reason. New directories: `layouts/Base.astro` (a `<head>` partial), `sections/`, `snippets/`, `templates/index.astro`, `assets/theme.css`. `scripts/theme-registry.mjs` validates every manifest against the files on disk and writes the registry, so a bad package fails `theme:sync`, `check` and `build`.

### 3.2 Runtime selection

All package themes are compiled into the one Worker. The middleware reads the live `theme_installs` row in its existing batch; `themeFor()` picks the registry entry (live install, else the tenant's default id in `tenants.json`, else `essentials`). The theme's stylesheet is a static, immutable asset; the store's colour, font and radius choices are layered on as an inline `:root{...}` block. Values that reach that block are validated: colours must be `#rrggbb`, fonts resolve to a stack declared by the theme's own manifest, numbers are clamped. There is no template interpreter: sections render only through the registry's compiled components.

### 3.3 Publish

```sql
UPDATE theme_installs
SET role = CASE WHEN id = ?1 THEN 'live' ELSE 'draft' END, updated_at = ?2
WHERE (id = ?1 OR role = 'live')
  AND EXISTS (SELECT 1 FROM theme_installs WHERE id = ?1 AND role = 'draft')
```

One statement: the draft becomes live and the old live install becomes a draft (republishing it is the rollback), so the store always has exactly one live row. `updated_at` is the cache key. The guard makes it a no-op if the id is no longer a draft. There is deliberately no unique index on `role`, because a swap in one statement would trip it.

### 3.4 Roles and audit

A new `theme` capability: owner and platform. Staff get 403 from the gate. The API route re-checks it. Audit rows (`admin_audit`): `theme_draft_created`, `theme_draft_saved`, `theme_draft_deleted`, `theme_published` (target is the install id; the publish detail names the theme, version and previous live install).

## 4. Bundle size with both themes

From the bundle guard on the finish-pass build (`npm run build`, `essentials@1.0.0` and `essentials-fork@1.0.0` compiled in). This replaces the Phase 2 numbers, which did not include phases 3 and 4. The guard measures a `wrangler deploy --dry-run --outdir` bundle; nothing is uploaded.

| Measure | Phase 2 (stale) | This build | Budget |
|---|---|---|---|
| wrangler Total Upload | 2985.4 KiB | 3033.56 KiB | n/a |
| wrangler gzip | 696.48 KiB | 709.46 KiB | 3 MiB |
| Files | 178 | 185 | n/a |
| Uncompressed (sum of files) | 2.916 MiB | 2.963 MiB | 10 MiB |
| Gzip (per-file sum) | 0.764 MiB | 0.781 MiB | 3 MiB |
| Guard result | PASS | PASS | |

- Against the stale Phase 2 measurement the upload grew by about 48 KiB and the wrangler gzip figure by about 13 KiB. That span is phases 3 and 4, the shop-link change, and declaring the Tailwind packages (those packages are build tools, not Worker code). I did not measure each change separately.
- The two stylesheets are static assets and outside these figures. This build logged 48.8 KiB each (essentials and essentials-fork), minified by Tailwind's optimizer.

## 5. Gaps found

- **The editor was run** on alpha and beta (see acceptance items 2–4). Still not clicked in a browser: drag-and-drop (Up/Down posts the same `order` fields and returned 303). Add and remove of a section were not posted in this pass.
- **`npm run check` failed once in Phase 1 and once in Phase 4** before passing, both on mistakes of mine (broken import lines after a file move; a type mismatch and a loosely typed redirect helper). Both were fixed and re-run.
- **Home page and catalog links.** `catalogPath()` now always returns `/products`. Checked on alpha `/products/alpha-anvil` and beta `/products/beta-bell`: the "Back to shop" href is `/products`. `/` stays the storefront home (sections, or the catalog when a store has no sections).
- **Fonts.** The plan calls for self-hosted woff2 with licence files. None are bundled (no network use and no font licences chosen), so the "font list limited to bundled fonts" is a list of system font stacks.
- **Section types.** Three exist (hero, product-grid, rich-text). The plan also names collection-list, benefits, newsletter and faq. A new section type needs a model builder in `src/features/theme/sections.ts`; a theme cannot add one by itself.
- **Images.** Old theme images are not deleted when replaced or removed, because a draft copied from the live install shares its keys. Uploads are checked by declared type and size only (the same as the media library), with no optimisation. The favicon is not editable.
- **Tailwind packages.** `@tailwindcss/node` and `@tailwindcss/oxide` are devDependencies at `^4.3.3` (lockfile 4.3.3), the same versions `scripts/theme-assets.mjs` imports. `npm install` on npm 10.9.9 succeeded.
- **npm.** `npm audit fix` and `npm update vitest` crash inside npm 11.1.0 (`Cannot read properties of null (reading 'edgesOut')` in `#loadPeerSet`). Remaining findings: `sharp` and `miniflare` (need `--force`, a downgrade), `vitest` and `@vitest/mocker` (moderate, blocked by the npm bug).
- **Old tooling not adapted.** `scripts/check-built-css.mjs`, the deploy scripts and `tools/swap-themes.mjs` assume the old single-theme CSS pipeline. The M1 check tools that call the dev routes (isolation, auth, platform, cpu-bench) can no longer run against a production build; they need `astro dev`. None of these were run.
- **Leftovers kept on purpose.** `src/styles/global.css` is no longer imported by the app; it is the template each theme's stylesheet is built from, and tests read it. The vitest `#theme` alias stays and now points at `essentials`. `default`, `market` and `studio` remain on disk, unused by the app.
- **CSS in dev.** The theme stylesheets are built once when `astro dev` starts, so a newly used Tailwind class needs a restart. `cssHref` is immutable by design: changing a theme's CSS without bumping its `version` in `theme.json` serves stale CSS.
- **Concurrency.** Two admins saving the same draft: last write wins. A store keeps at most 5 drafts.

## 6. UNVERIFIED

- Real CPU per request, including the theme read and the preview path. No measurement was taken in M2.
- Publish under load, and SQLite's evaluation order for the guarded `UPDATE` on D1. One publish per store succeeded; no concurrent writers.
- Behaviour on a deployed Worker: the static assets under `/_themes/` served by the asset layer, and `_headers` merging (checked in the build output only). The bundle size after phases 3 and 4 is in section 4.
- Drag-and-drop in a browser, and the add/remove section buttons. Up/Down was posted and saved.
- Cache behaviour: Workers caching is off in this build, so the purge on publish and the "preview is never cached" guarantee were reasoned about, not observed.
- Any theme other than `essentials` under the component contract tests.

## 7. Decisions for Mau

Each item stays at the behaviour that is in the tree. None of these was expanded in the finish pass. The shop-link change and the Tailwind declarations were required by that pass; the questions under them are otherwise unchanged.

1. **Fonts.** System stacks only. default kept, awaiting Mau.
2. **Section library.** hero, product-grid, rich-text only. default kept, awaiting Mau.
3. **`/` and shop links.** Shop / catalog / "back to shop" links go to `/products` (`catalogPath`). `/` is still the home. Further questions (sitemap duplicates when `/` is also the catalog, menu versioning) were not taken further. default kept, awaiting Mau.
4. **Menus and drafts.** Menus stay outside draft and publish. default kept, awaiting Mau.
5. **Who may preview.** Owner and platform only. Staff get 403 (checked). default kept, awaiting Mau.
6. **Tailwind packages.** `@tailwindcss/node` and `@tailwindcss/oxide` are declared devDependencies. No other Tailwind change. default kept, awaiting Mau.
7. **Legacy themes.** `default`, `market` and `studio` stay on disk. default kept, awaiting Mau.
8. **Verification with real traffic.** No deploy, no Cloudflare login. default kept, awaiting Mau.
9. **Draft policy.** Cap of 5 drafts, and the previous live install becomes a draft (rollback). default kept, awaiting Mau.

## 8. Process notes

- `git` was used for the branch and commits, although the prompt listed only node, npm and npx.
- Small one-off helpers (dist scan, copy, string check, open-home) live in `%LOCALAPPDATA%\Temp\m2-helpers`, outside the repo. No QA harness was added to the repo, and none of `tools/*-check.mjs`, `cpu-bench`, `swap-themes` or `.spike` was run.
- `tools/bundle-size.mjs` was refactored to share its measuring code with the guard (`tools/lib/bundle.mjs`), as asked; its output is unchanged.

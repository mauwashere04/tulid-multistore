# Storepier: free storefront theme templates (audit + launch set + rounds)

Reviewed 25 Nov 2026 (Asia/Manila, UTC+8), read-only, box copy `/workspace/tulid/sp-r0/repo13` (branch m2, commit 1c14d12). No edits to the repo or to Mau's PC.

Coverage matrix: [Storepier free themes audit — 2026-11-25](https://docs.google.com/spreadsheets/d/1EGIi35vV92z_2XyXIIGcuVGMf8DfkXF0lJN0l6CIeZs/edit) (tabs: Coverage, Rounds, Readiness).

## 1. What exists

There are **two theme systems** on disk, and only one is live in the hosted app.

### 1.1 Package themes (live, Admin → Theme)

A package is a directory under `src/themes/<id>/` with a `theme.json`. `scripts/theme-registry.mjs` compiles every package into the one Worker. A store picks one at request time from its `theme_installs` row (migration `0041` / pool `0002`), else `tenants.theme_id`, else `essentials`.

| Id | Name | Role today | Visual identity |
| --- | --- | --- | --- |
| `essentials` | Essentials | Default. `theme.config.json` points here. New stores get `tenants.theme_id = 'essentials'`. Alpha and gamma seeds are on it. | Editorial shop: warm paper `#faf8f4`, near-black brand `#111827`, blue links `#2563eb`, system sans + Hoefler/Georgia serif, 6px radius, 72rem column. Byte-identical contract components and tokens to legacy `default`. |
| `essentials-fork` | Essentials Fork | Demo fork only (beta seed). Same Astro files as Essentials. | Recolor: green brand `#14532d`, teal accent `#0f766e`, paper `#f3f7f1`, Trebuchet/Gill sans + Rockwell slab, 12px radius, 68rem column. Not a different layout. |

**Contract components** (every package must ship these at the package root): `Header`, `Footer`, `Catalog`, `ProductCard`, `ProductDetail`, `ContentPage`, plus `tokens.css`, `layouts/Base.astro`, `assets/theme.css`.

**Sections in both packages (3):** `hero` (heading, subheading, background image, button), `product-grid` (eyebrow, heading, collection, limit 2–12), `rich-text` (heading, Markdown body).

**Templates in both packages:** only `index` (home). Default index sections are `hero` + `product-grid`. Empty `sections_json` falls back to the catalog home page (gamma seed exercises this). Content pages can also use the same section list (`migrations-pool/0009_page_sections.sql`).

**Tokens an owner can set in Admin → Theme settings** (and that the planned `emailTheme.ts` will read): `color_brand`, `color_brand_hover`, `color_accent`, `color_ink`, `color_paper`, `color_surface`, `font_body`, `font_heading`, `radius`, `logo`. Fonts are system stacks only (nothing bundled). Tokens not in the schema but present in CSS: `--color-line`, `--color-muted`, `--color-faint`, `--color-on-brand`, prose and page-container scales.

### 1.2 Legacy build-time themes (on disk, unused by the app)

`default`, `studio`, and `market` have **no** `theme.json`, so they are not registered, not in the Admin picker, and cannot be selected at runtime. `CUSTOMIZING.md` still describes the old self-host model (`theme.config.json` + rebuild). `M2-RESULTS.md` says they were "kept on purpose" as leftovers / contract-test subjects, and asked whether to delete them or keep them. They have not been deleted.

| Id | Look | Components | Packaged? |
| --- | --- | --- | --- |
| `default` | Same as Essentials (components + `tokens.css` are identical). | The six contract files + tokens only. No sections/templates. | No |
| `studio` | Image-led dark gallery. Bone ink `#efe9dd` on warm near-black paper `#0d0c0b`, vermilion `#ff4a1c`, Didot/Bodoni, square corners, 96rem stage, grain + wash on `body`. Catalog is a hung wall (asymmetric 5/7 columns, staggered offsets). Product page is 7+4 with a large display name. | Distinct Header/Footer/Catalog/ProductCard/ProductDetail/ContentPage + tokens. No sections/templates. | No |
| `market` | Dense utilitarian catalog. Action blue `#0b47c7`, white paper, cool grey surface, monospace prices (the "serif" token is mono), 2px radius, 90rem / tight padding. Sticky compact header with search always visible. Catalog is a 2/3/5-across hairline table with in-stock on every card. Product page is three columns with a sticky purchase column. | Distinct six + tokens. No sections/templates. M2 deferred packaging this as "Bold". | No |

There is **no business / service-site theme**. `tenants.site_type` already allows `'store' | 'business'`, but Settings → Change site type is refused with HTTP 501: "Switching unlocks once Business themes and Leads, Bookings, Services, and Forms are live." (`features/settings/siteType.ts`). `getFlags().bookings` is false.

### 1.3 How a store owner picks or switches a theme

1. Admin → Theme lists every **package** (`Object.values(THEMES)`) with a "Use as draft" button, plus Customize / Preview draft / Versions.
2. The editor (once a draft exists) has a **Theme** `<select name="theme_id">`. Saving the draft can change the package; Publish swaps live/draft in one UPDATE.
3. Colors, fonts, logo, radius, and home section order/content are data (`theme_installs.settings_json` / `sections_json`) and apply without a deploy. Theme *code* is compiled in.

**Bug:** the "Use as draft" form on each template card (and the empty-editor button) posts only `_action=create_draft`. `pages/app/api/theme.ts` ignores which card was clicked and always copies the **live** install, or the current tenant default. An owner who clicks "Use as draft" on Essentials Fork while live on Essentials still gets an Essentials draft. Switching only works by creating a draft of the current theme, then changing the Theme dropdown, then saving and publishing. M2 also recorded the editor / draft preview / publish path as **written but never run end to end** (acceptance items unverified).

New stores: `provision.ts` writes `tenants.theme_id` (default `essentials`) but **does not insert a `theme_installs` row**. The theme page then says "This store has no live theme yet." Seeds for alpha/beta/gamma do insert a live install; `seed.sql` / `seed-demo.sql` do not.

### 1.4 Demo / placeholder content

- Section schema defaults: "Welcome", "Shop now" → `/products`, "Featured products", "About us" / "Tell your story here."
- Alpha seed: hero "Alpha Store" + product grid. Beta: hero, grid, and a rich-text "About Beta". Gamma: empty sections (catalog home).
- `seed-demo.sql`: 30 products in 6 categories, **no images** ("they show the placeholder"). No About, Contact, Privacy, Terms, or Shipping pages. No `theme_installs` row.

### 1.5 Email theming

No store theme reaches any email today. `email/layout.ts` uses a hardcoded `PALETTE` that happens to match Essentials (brand `#111827`, paper `#faf8f4`). Planned `emailTheme.ts` (round E1 in `email-theming-plan.md`) will call `resolveEmailTheme(manifest, liveSettings, storeSettings, imageBase)` and map the same token ids. Once E1 lands, **any packaged theme** a store publishes will automatically style mail (dark Studio surfaces are forced to white in that plan, which is correct). Legacy themes cannot feed email until they are packaged. There is no `emailTheme.ts` in this commit.

## 2. Page coverage (all themes)

Header and Footer from the active package render on every storefront document that uses `layouts/Layout.astro` (home, catalog, product, category, search, blog, pages, cart, checkout, pay, 404, signed-in account, order status). Tokens (`bg-brand`, `font-serif`, `text-muted`, radius) therefore reach those pages even when the body is a shared template.

| Page | How it is themed today |
| --- | --- |
| Home | Theme `templates.index` + section components when the live install has sections; otherwise theme `Catalog`. |
| Catalog `/products` | Theme `Catalog`. |
| Product | Theme `ProductDetail`. |
| Category | Theme `ProductCard` only. Heading, filters, and grid live in `pages/categories/[slug].astro` (Essentials-like 2/3 grid). Studio's wall and Market's 5-across **do not apply**. |
| Search | Same: themed `ProductCard`, hardcoded Essentials-like chrome in `pages/search.astro`. |
| Blog index + article | Theme `ContentPage` frames the title; `BlogList` and post body chrome are shared. |
| About / Contact / policy | Theme `ContentPage` (and optional page sections) **if** the owner creates the pages. No starter templates or seed pages ship. |
| Cart, checkout, pay, 404, order status, account orders | Shared page bodies. Token utilities, plus some **hardcoded** light-theme amber/grey (e.g. `bg-amber-50`, `border-amber-200`) that will clash on Studio's dark page. |
| Customer sign-in / code | **Not themed.** `auth/signinPages.ts` `neutralDocument()` is a Storepier-branded page (`/auth.css`, Figtree, kicker "Storepier", "A page never names a store."). Header comments that claim the theme header renders on login are stale. |

M2 named four more section types that were **not built**: `collection-list`, `benefits`, `newsletter`, `faq`. A theme cannot add a new type by itself; it needs a model builder in `features/theme/sections.ts`.

Responsive hints exist (`sm`/`md`/`lg`/`xl`, Studio wall rhythm at 768, Market 2/3/5 grid, Essentials search hidden below `sm`) but there is no render QA at 1440 / 1024 / 768 / 390. The theme editor preview toggles only Desktop and 390. Studio header/footer use fixed `px-12` with no small-viewport reduction (`--page-pad-x: 3rem`), which is tight at 390.

## 3. Recommended launch set

Established practice: Shopify ships a large free-theme catalog with Dawn as the base. A new platform should launch **3–4 well-built free themes**, not 12, covering the main store shapes.

**Launch with four free themes:**

| Theme | Use | Start from | Why |
| --- | --- | --- | --- |
| **Essentials** | General retail / editorial shop (the Dawn equivalent). Default for new stores. | Already the live package (from `default`). | Finish it; do not invent a fifth general theme. |
| **Studio** | Fashion, photography, single-product / DTC, image-led. | Legacy components already on disk, unused. | The only genuinely different light-vs-dark design in the repo. Package it. |
| **Market** | Large catalog, parts, wholesale-style density, fitness gear catalogs. | Legacy components already on disk (M2's deferred "Bold"). | The only density-first design. Package it. Good fit for a store like Go Fitness Gear if they have a wide catalog. |
| **Practice** | Business / service site (non-ecommerce): studios, salons, coaches, clinics. Hero, services, about, contact / booking CTA. No catalog-first home. | **Does not exist.** | Required to honour `site_type = business` and Mau's "business and ecommerce sites" brief. Naming: "Practice" (a professional service, not a shop). |

**Do not ship Essentials Fork as a free theme.** It is a palette proof with identical templates. Keep it as a test/fixture (or later, a preset palette of Essentials). Hide it from the public Templates picker.

**Do not delete `default` until Essentials is the documented source of truth**; it is currently a duplicate. After Essentials is finished, `default` can go (or stay as a contract fixture).

## 4. What's missing per launch theme

**Essentials (closest to done, not launch-finished)**
- Only 3 of 7 planned section types; default home is hero + product grid only.
- No theme templates except `index`. Search and category ignore `Catalog`.
- Cart, checkout, 404, order, account orders are shared bodies (token-styled, some hardcoded amber).
- Customer login is Storepier-neutral, not store-branded.
- No starter About / Contact / Privacy / Terms pages.
- Demo catalog has no images.
- "Use as draft" does not select this theme from the card.
- New stores get no live install row, so Customize starts from a prompt instead of a ready theme.
- Editor / preview / publish never verified end to end in M2.

**Studio**
- Not a package: no `theme.json`, layouts, assets, sections, or registry entry. Cannot be picked in Admin.
- No sectioned home (full-bleed hero, featured product, lookbook).
- Search/category would keep the light 2/3 grid and break the wall language once packaged, unless those pages start using the theme catalog/collection template.
- Shared cart/checkout/404 alerts (`bg-amber-50` etc.) will look wrong on a dark page.
- `--page-pad-x: 3rem` / `px-12` needs a 390/768 pass.
- Dark paper must stay forced-light in emails (already in the E1 plan).

**Market**
- Same packaging gap as Studio.
- Same search/category gap (the 5-across table would only appear on `/products`).
- Needs collection-list and a tighter home (toolbar + featured collections), not only a copied Essentials hero.

**Practice**
- Missing entirely: package, tokens, components, sections (`services`, `contact` / form, testimonials, CTA), templates, starter pages.
- Cannot unlock business mode alone: Leads, Bookings, Services, and Forms are also required (`siteType.ts`, `flags.bookings = false`).

## 5. Rounds

Designer mockups first for any new visual (approved handoff at `C:\dev\grok-bot-assets\tulid\storepier\design\handoff`, B Counter + C Ledger density). HTML/CSS/JS rounds start with `npx modern-web-guidance@latest install`. Render check at 1440 / 1024 / 768 / 390. Claude Code prompts stay one fenced block, PowerShell only, `npm run round:start` / `e2e:fast` / `milestone`, no push, no deploy, no remote D1.

| Round | Job | Est. (min, active) | Placement |
| --- | --- | ---: | --- |
| D-T | Designer mockups: Essentials polish (new sections, 404), Studio and Market as packaged storefronts, Practice (business) key pages; all four widths | Designer (not a CC round) | Start now, parallel with E1–E3 (same pattern as D-E) |
| T1 | Fix "Use as draft" so the card posts `theme_id`; hide Essentials Fork from the public picker; provision a live `theme_installs` row with the theme's default sections. Tests for the picker action and provision. | 20 | After E3 (can slip in after R5c if E-rounds slip). Does not wait on D-T. |
| T2 | Section library in `features/theme/sections.ts` plus Essentials implementations: `collection-list`, `benefits`, `newsletter`, `faq`. Unit tests for builders and rejected values. | 25 | After D-T approval of section looks, after T1 |
| T3 | Essentials completeness: starter About / Contact / Privacy / Terms in the demo seed; search and category use the theme catalog/collection template; theme-level 404 component. | 25 | After T2 |
| T4 | Package Studio: `theme.json`, Base layout, assets, restyled sections, register it. Contract tests must render this package, not only Essentials. | 25 | After D-T + T2 |
| T5 | Package Market, same bar as T4. | 25 | After T4 |
| T6 | Practice business theme (package + services / contact / CTA sections) to the approved mockups. Does **not** flip `site_type` until Leads / Bookings / Forms exist. | 25 | After D-T; after T5 (or after T2 if we want it sooner). Not a GFG gate |
| T7 | Shared cart / checkout / order / account visual pass so Studio dark and Market density do not clash with hardcoded amber/grey utilities; e2e + render check at 1440 / 1024 / 768 / 390 for all launch themes. Customer login stays store-neutral unless Mau later asks to brand it. | 25 | After T4–T5 (and T6 if Practice is in the same train) |
| **Total** | **T1–T7 active coding** | **170** | D-T is extra, Designer-owned |

### Where this sits relative to R5a → E1 → R5b → R5c → E2 → E3 → R6–R11

Keep the email track as planned: **R5a → E1 → R5b → R5c → E2 → E3**. Then **T1–T5 and T7 before a public "free themes included" launch**. R6–R11 are operator-console work (store detail, health, billing, alert digest, agency, PayMongo) and share almost no files with storefront themes; they can run **in parallel** with T rounds after R5c/E3. D-T can start immediately, in parallel with E1.

E1 does not depend on T rounds. Once E1 exists, packaging Studio/Market automatically feeds themed mail for any store that publishes those themes.

### Does this block GFG?

**Essentials as it stands is enough for an ecommerce migration** of Go Fitness Gear (a retail catalog can go live on the default package). The GFG **email** gate remains E1 (and E2/E3 if the owner should edit mail themselves), not these theme rounds.

What *should* land before GFG moves, because Mau asked that the free templates that ship with the app already be built:

- T1 (picker actually switches themes; a new or migrated store has a live install).
- T3's starter pages are nice for GFG (policies) but can be created by hand if needed.
- T5 (Market) is the better catalog look for a fitness-gear shop, but is not required if GFG is happy on Essentials.
- T6 (Practice) does **not** block GFG.
- Shipping "three unfinished folders plus a recolor" as the free theme set would fail Mau's request; Studio and Market need T4/T5 before we call the free set built.

## 6. Readiness

**Themes readiness: 38%.**

Computed on the recommended launch set, 4 themes × 8 equally weighted capabilities (32 points):

| Capability | Essentials | Studio | Market | Practice |
| --- | ---: | ---: | ---: | ---: |
| Packaged and honestly pickable in Admin | 0.75 | 0 | 0 | 0 |
| Distinct storefront components | 1.0 | 1.0 | 1.0 | 0 |
| Sectioned home with a real section library | 0.60 | 0 | 0 | 0 |
| Catalog + product pages themed | 1.0 | 1.0 | 1.0 | 0 |
| Cart / checkout / 404 / order / account | 0.50 | 0.25 | 0.25 | 0 |
| Search + category use the theme's catalog treatment | 0.40 | 0 | 0 | 0 |
| Content pages + starter demo content | 0.50 | 0.50 | 0.50 | 0 |
| Responsive QA at 1440 / 1024 / 768 / 390 | 0.70 | 0.60 | 0.70 | 0 |
| Subtotal / 8 | 5.45 | 3.35 | 3.45 | 0 |

Total 12.25 / 32 = **38%**. Essentials Fork is excluded (not a launch theme). The 0.75 on Essentials "pickable" is the working editor dropdown minus the broken card button. Component scores for Studio/Market credit the unused code already on disk.

A looser reading ("can GFG sell on Essentials today?") would look closer to 70% for that one theme; the 38% is for the promised free-template set, not for a single default shop.

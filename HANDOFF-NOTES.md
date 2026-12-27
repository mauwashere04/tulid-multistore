# Handoff notes (newest first, keep 3, max 60 lines)

## 2026-12-27 — GFG 1.0.7 approved redesign + clear checkout address errors (committed 6c6abca, not deployed)
- gfg 1.0.7: header round cart pill badge (own cart link, keeps `data-cart-open`/`data-cart-count-label`), 360/390px header fit, 4-column footer, PDP sticky buy card + square gallery + Description/Specs/Mini FAQ cards, gfg-only checkout and express redesign, About v2, Contact v3, policy pages v2.
- Checkout: unsupported country shows "We can't ship there yet" with the country name; PayPal address/country rejections (SHIPPING_ADDRESS_INVALID etc.) show "Check your shipping address" instead of "temporarily unavailable". Logged as `paypal_order_create_failed` with status/issues/fields.
- Shared changes: `ContentPageModel.slug` and `RichTextSectionModel.pageSlug` (optional, set in `PageDocument.astro`) so gfg picks About/Contact/policy layouts without reading `Astro.url` (boundary check). `/themes/` added to `STATIC_PREFIXES`.
- Gates: check 0 errors, test 2748/2748 (second run, first failed the boundary check), build PASS gfg@1.0.7; milestone passed. Nothing seen in a browser.
- Next: Mau deploys with both `--custom-domain` flags, then checks desktop and phone.

## 2026-12-25 — GFG 1.0.4 deployed; Strength Training tile uses gallery photo
- Mau said put GFG live on its domain. Staging Worker `402c949f-466f-480c-8b18-df041baa51a4`. Theme 1.0.4.
- Category tiles fall back to a product gallery photo when `products.image_key` is empty. All 5 homepage tiles show photos.
- test:changed 492/492. Not committed. Git HEAD still b416316. wrangler.jsonc placeholder restored.
- Guides still empty. FAQ not in footer. `/op` login expired. M4 and M6 not started.
- Next: Mau signs in at `/op`, then JSON-import Guides and add FAQ to the footer menu.

## 2026-12-25 — GFG storefront batch: tiles, category pages, menu, footer, blog JSON import (not deployed)
- Homepage category tiles now fall back to the first product photo when the category has no image. Tile order matches the header menu.
- Category pages now use the theme Catalog layout (sidebar, sort, product cards) instead of the unthemed grid.
- Header adds Contact. Blog link label is Guides once posts exist.
- Footer moves Contact/FAQ out of Policies into Support.
- /op tools has Blog import from JSON for the closed Shopify Atom feed. Backups: `C:\dev\grok-bot-assets\tulid\storepier\gfg-launch\M7-blog-restore-after-launch\assets\`.
- Theme 1.0.4. test:changed 492/492. check 0 errors / 0 warnings / 24 hints. build PASS, gfg@1.0.4.

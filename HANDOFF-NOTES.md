# Handoff notes (newest first, keep 3, max 60 lines)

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

## 2026-12-25 — GFG hero overlay off, solid homepage header (deployed, not committed)
- Theme 1.0.3 deployed 08:47 PHT. Worker da252599-1e5e-4ee7-ac60-5f43cdfda1fd. Overlay off, homepage header solid.
- Not committed. Git HEAD still b416316.

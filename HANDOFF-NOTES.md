# Handoff notes (newest first, keep 3, max 60 lines)

## 2026-12-27 — GFG 1.0.8 live-QA visual fixes (committed 03a2015, not deployed)
- Footer column 1 stacks (flex column, 10px gap). Sticky top 126px on `.gfg-filters`, `.policy-toc`, `.gfg-buybox` (static on mobile; `.co-summary` still 24px).
- About story / policy sheet fill their grid tracks (`margin-inline: 0; width: 100%; max-width: none`). Contact: reply pill and its CSS removed; a lone "usually reply within 1 business day" paragraph is dropped from the card (`contactExtraHtml`); 20px button-to-checklist gap.
- PDP: `<h2>`-`<h4>` and bold-only `<p><strong>` headings split the description into Description / What's in the box & Specs / Mini FAQ cards (curly apostrophes folded for matching); FAQ items are `<details name="pdp-faq">`.
- Blog: gfg ContentPage gives the blog index (title "Blog", no slug, no body) a `cta-band.jpg` hero and drops the plain H1; list is 3/2/1 columns at >960/<=960/<=640px, 16:10 covers.
- Gates: check 0 errors, test 2748/2748, build PASS gfg@1.0.8, milestone passed. Nothing seen in a browser.
- Next: Mau deploys, then checks footer, PDP cards on real descriptions, policy TOC gap, and /blog on desktop and phone.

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

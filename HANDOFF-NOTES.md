# Handoff notes (newest first, keep 3, max 60 lines)

## 2026-11-24 — Round 5b
- Screens: 5a fixes on 09–14, Theme 15–19.
- Files: src/styles/sp.css, src/pages/app/orders/index.astro, src/pages/app/orders/[id].astro, src/pages/app/customers/index.astro, src/pages/app/customers/[email].astro, src/pages/app/theme.astro, src/pages/app/theme/editor.astro, src/pages/app/theme/preview.astro, src/pages/app/theme/versions.astro, src/pages/app/api/theme.ts, e2e/design-round5a.spec.ts, e2e/design-round5b.spec.ts, HANDOFF-NOTES.md.
- Classes: .sp-kv, .sp-sample, .sp-segmented, .sp-swatch, .sp-themes, .sp-shell, .sp-editor-bar, .sp-preview-bar, .sp-editor-body, .sp-editor-side, .sp-editor-tabs, .sp-editor-pane, .sp-section, .sp-editor-canvas, .sp-preview-stage, .sp-preview-frame. List cells: .sub, .desk.
- Gaps omitted: 15 version numbers, unpublished-change count, preview images and descriptions (registry/manifest have none). Use as draft copies the live install. 16 section icons. 17 sample-products caption. 18 contrast ratios and the per-change list. 19 version numbers, 90-day note, author, change text, restore-as-draft. Customers have no separate name, so the mobile muted line is the last-order date. Products have no SKU cell.
- Next step: Round 5c: Settings 20-23.

## 2026-11-24 — Round 5a
- Screens: Orders 09–11, Customers 12–14.
- Files: src/pages/app/orders/index.astro, src/pages/app/orders/[id].astro, src/pages/app/customers/index.astro, src/pages/app/customers/[email].astro, src/features/customers/db.ts, src/styles/sp.css, scripts/round-timing.mjs, e2e/design-round5a.spec.ts, e2e/design-round4.spec.ts, HANDOFF-NOTES.md.
- Classes: .sp-tabs (same rules as .tabs), .sp-timeline.
- Gaps omitted: 09 create order, awaiting-payment/COD/returns tabs, COD and bank-transfer badges, date-range and payment dropdowns. 10 place a test order. 11 SKU, notes, packing slip, edit ship-to, mark collected, cancel order. 12 names, city, email-subscribers tab. 13 customer accounts. 14 edit contact, email updates, notes.
- Next step: Round 5b: Theme 15-19 + Settings 20-23.

## 2026-11-24
- What changed: fast build loop (e2e:fast reuses a seeded local DB; milestone defaults to test:changed) and a round timing log.
- Files: CLAUDE.md, HANDOFF-NOTES.md, .claude/settings.json, .gitignore, AGENTS.md, package.json, scripts/milestone.mjs, scripts/e2e-fast.mjs, scripts/round-timing.mjs, playwright.config.ts, e2e/support/start-server.mjs, vitest.config.ts, e2e/dev-fill-signin.spec.ts, e2e/design-round4.spec.ts
- Next step: Batch build Orders, Customers, Theme, Settings

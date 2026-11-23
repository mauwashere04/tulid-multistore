# Handoff notes (newest first, keep 3, max 60 lines)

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

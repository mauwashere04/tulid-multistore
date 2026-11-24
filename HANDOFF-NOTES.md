# Handoff notes (newest first, keep 3, max 60 lines)

## 2026-11-24 — Round 5d
- Screens polished: 11 order detail, 12–13 customers, 15–19 theme, 20–23 settings.
- Commit: see git log
- Files: scripts/milestone.mjs, src/middleware.ts, src/styles/sp.css, src/pages/app/orders/[id].astro, src/features/refunds/RefundPanel.astro, src/pages/app/customers/index.astro, src/pages/app/customers/[email].astro, src/components/sp/EmptyState.astro, src/pages/app/theme.astro, src/pages/app/theme/editor.astro, src/components/ThemeField.astro, src/pages/app/theme/preview.astro, src/pages/app/theme/versions.astro, src/components/sp/SettingsShell.astro, src/pages/app/settings.astro, src/pages/app/settings/payments.astro, src/components/SecretField.astro, src/pages/app/settings/currency.astro, src/pages/app/settings/domain.astro, e2e/design-round5b.spec.ts, e2e/design-round5c.spec.ts, e2e/design-round5d.spec.ts, HANDOFF-NOTES.md.
- Milestone fast-path: test:changed inspects git and skips Vitest when changed src code has no matching *.test.ts. This round changes src/middleware.ts and skips.
- Next step: Screen 24: site-type switch.

## 2026-11-24 — Round 5c
- Screens: Settings 20–23 (general, payments, currency, domain).
- Commit: 93a9f8519f746bcb9952ed85c8f279d2d442f12e
- Files: src/features/settings/post.ts, src/components/sp/SettingsShell.astro, src/styles/sp.css, src/pages/app/settings.astro, src/pages/app/settings/payments.astro, src/pages/app/settings/currency.astro, src/pages/app/settings/domain.astro, e2e/design-round5a.spec.ts, e2e/design-round5b.spec.ts, e2e/design-round5c.spec.ts, HANDOFF-NOTES.md.
- Classes: .sp-subnav, .sp-method. Reused Card, Badge, Button, TextInput, Select, Checkbox, Alert, FormErrors, .sp-kv.
- Gaps omitted: 20 store email, mobile, business address, change site type, store status and password page. 21 PayMongo, cash on delivery, bank transfer. 22 currency switcher, decimals, separators, hide .00, USD preview. 23 add domain, DNS records, check again, remove. No single header Save (each form keeps its own).
- Next step: Round 5d: 5a/5b polish fixes.

## 2026-11-24 — Round 5b
- Screens: 5a fixes on 09–14, Theme 15–19.
- Files: src/styles/sp.css, src/pages/app/orders/index.astro, src/pages/app/orders/[id].astro, src/pages/app/customers/index.astro, src/pages/app/customers/[email].astro, src/pages/app/theme.astro, src/pages/app/theme/editor.astro, src/pages/app/theme/preview.astro, src/pages/app/theme/versions.astro, src/pages/app/api/theme.ts, e2e/design-round5a.spec.ts, e2e/design-round5b.spec.ts, HANDOFF-NOTES.md.
- Classes: .sp-kv, .sp-sample, .sp-segmented, .sp-swatch, .sp-themes, .sp-shell, .sp-editor-bar, .sp-preview-bar, .sp-editor-body, .sp-editor-side, .sp-editor-tabs, .sp-editor-pane, .sp-section, .sp-editor-canvas, .sp-preview-stage, .sp-preview-frame. List cells: .sub, .desk.
- Gaps omitted: 15 version numbers, unpublished-change count, preview images and descriptions (registry/manifest have none). Use as draft copies the live install. 16 section icons. 17 sample-products caption. 18 contrast ratios and the per-change list. 19 version numbers, 90-day note, author, change text, restore-as-draft. Customers have no separate name, so the mobile muted line is the last-order date. Products have no SKU cell.
- Next step: Round 5c: Settings 20-23.

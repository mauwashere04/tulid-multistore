# Handoff notes (newest first, keep 3, max 60 lines)

## 2026-12-06 — M2 Part A preflight
- PREFLIGHT.md is in the M2 launch folder. No product code edited. No commit.
- /op on a fresh deploy needs AUTH_PASSWORD_PEPPER (provision-cf.sh does not set it) and Brevo (API key plus verified sender). Production does not show the sign-in code.
- M2 Part A done, waiting for Mau to provision.

## 2026-12-06 — F3c e2e design gate
- e2e:p4: 99 passed, 12 skipped, 0 failed, 7.3m. No failures, so no fixes.
- Commit: 4e949b3ac5440ed7a0344eb46c1b6e331677d325
- Files: package.json, e2e/design-round4.spec.ts, e2e/design-round5d.spec.ts, CLAUDE.md, AGENTS.md, .claude/settings.json.
- still not deployed; Mau does Cloudflare login, provision, DNS, import by hand.

## 2026-11-24 — Round 5d
- Screens polished: 11 order detail, 12–13 customers, 15–19 theme, 20–23 settings.
- Commit: see git log
- Files: scripts/milestone.mjs, src/middleware.ts, src/styles/sp.css, src/pages/app/orders/[id].astro, src/features/refunds/RefundPanel.astro, src/pages/app/customers/index.astro, src/pages/app/customers/[email].astro, src/components/sp/EmptyState.astro, src/pages/app/theme.astro, src/pages/app/theme/editor.astro, src/components/ThemeField.astro, src/pages/app/theme/preview.astro, src/pages/app/theme/versions.astro, src/components/sp/SettingsShell.astro, src/pages/app/settings.astro, src/pages/app/settings/payments.astro, src/components/SecretField.astro, src/pages/app/settings/currency.astro, src/pages/app/settings/domain.astro, e2e/design-round5b.spec.ts, e2e/design-round5c.spec.ts, e2e/design-round5d.spec.ts, HANDOFF-NOTES.md.
- Milestone fast-path: test:changed inspects git and skips Vitest when changed src code has no matching *.test.ts. This round changes src/middleware.ts and skips.
- Next step: Screen 24: site-type switch.

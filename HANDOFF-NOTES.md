# Handoff notes (newest first, keep 3, max 60 lines)

## 2026-12-06 — M2C operator UI fixes
- Commit 1ff7d2721bc06dfbc1b37ff7a53b1a261cf480ce. Create-a-site currency is a searchable ISO 4217 select. Owner invites are emailed when the platform email provider is configured. The one-time link stays copyable, and New link on Tools, Invitations reissues it.
- /op/tools is an overview plus Import, Redirects, Invitations, and Activity. /auth.css is served as a static file and the auth screens use Figtree. How-to lines are "Go to" plus the sidebar name.
- e2e:p4 did not start: global setup got EAI_AGAIN for e2e-a.localhost. Unit tests, check, and build passed. Not deployed. Mau redeploys.

## 2026-12-06 — M2B owner setup guide
- Commit 3dfc064262e0f8e90b3149fbde0997b47e569075. Home shows Set up your store: 11 steps, progress bar, how-tos, hide and restore. /op empty state has three operator steps. The first 10 store rows show Owner guide percent.
- Phase 0A: deploy.mjs spawns npx with a Windows shell so Node 24 does not throw EINVAL on npx.cmd.
- e2e:p4: 100 passed, 13 skipped, 0 failed, 10.1m. Not deployed. Mau redeploys.

## 2026-12-06 — M3 Part A import plan
- IMPORT-PLAN.md is in the M3 launch folder. No product code edited. No commit.
- CSV: 12 products, 40 variants, 107 Image Src URLs on cdn.shopify.com. shopifyCsv.ts rejects none. One image failed a load check on 2026-12-06; the file does not say which.
- Five categories from the Type column, Mau to confirm. Pages written. about-us, privacy-policy, and data-sharing-opt-out are placeholders. Tax unknown.
- M3 Part A done, waiting for Mau's import.

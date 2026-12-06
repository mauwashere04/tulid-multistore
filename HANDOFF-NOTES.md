# Handoff notes (newest first, keep 3, max 60 lines)

## 2026-12-06 — M2B owner setup guide
- Commit 3dfc064262e0f8e90b3149fbde0997b47e569075. Home shows Set up your store: 11 steps, progress bar, how-tos, hide and restore. /op empty state has three operator steps. The first 10 store rows show Owner guide percent.
- Phase 0A: deploy.mjs spawns npx with a Windows shell so Node 24 does not throw EINVAL on npx.cmd.
- e2e:p4: 100 passed, 13 skipped, 0 failed, 10.1m. Not deployed. Mau redeploys.

## 2026-12-06 — M3 Part A import plan
- IMPORT-PLAN.md is in the M3 launch folder. No product code edited. No commit.
- CSV: 12 products, 40 variants, 107 Image Src URLs on cdn.shopify.com. shopifyCsv.ts rejects none. One image failed a load check on 2026-12-06; the file does not say which.
- Five categories from the Type column, Mau to confirm. Pages written. about-us, privacy-policy, and data-sharing-opt-out are placeholders. Tax unknown.
- M3 Part A done, waiting for Mau's import.

## 2026-12-06 — M2 Part B deploy fixes
- Commit 0a93aea40908162d2bab795edcb28902d7485e11. Windows `npm run deploy` calls npx.cmd so spawnSync does not throw ENOENT. provision-cf.sh creates the sessions KV and the template binds SESSION to that id, so the next deploy does not hit code 10014.
- Existing storepier: the sessions id is already in .instances/storepier.env. Redeploy with render-only, not a second full provision.
- workers.dev origin: https://storepier.tuliddigitalstudio.workers.dev. The provision log itself never printed a successful deploy. M2 stays open until Mau confirms /op sign-in.

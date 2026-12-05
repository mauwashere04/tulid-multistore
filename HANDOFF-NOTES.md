# Handoff notes (newest first, keep 3, max 60 lines)

## 2026-12-06 — M3 Part A import plan
- IMPORT-PLAN.md is in the M3 launch folder. No product code edited. No commit.
- CSV: 12 products, 40 variants, 107 Image Src URLs on cdn.shopify.com. shopifyCsv.ts rejects none. One image failed a load check on 2026-12-06; the file does not say which.
- Five categories from the Type column, Mau to confirm. Pages written. about-us, privacy-policy, and data-sharing-opt-out are placeholders. Tax unknown.
- M3 Part A done, waiting for Mau's import.

## 2026-12-06 — M2 Part B deploy fixes
- Commit 0a93aea40908162d2bab795edcb28902d7485e11. Windows `npm run deploy` calls npx.cmd so spawnSync does not throw ENOENT. provision-cf.sh creates the sessions KV and the template binds SESSION to that id, so the next deploy does not hit code 10014.
- Existing storepier: the sessions id is already in .instances/storepier.env. Redeploy with render-only, not a second full provision.
- workers.dev origin: https://storepier.tuliddigitalstudio.workers.dev. The provision log itself never printed a successful deploy. M2 stays open until Mau confirms /op sign-in.

## 2026-12-06 — Worker 1101
- scheduled() in src/worker.ts returned undefined. workerd wants a Promise, so every request died with Error 1101 before the page ran.
- Commit: 94502912e903d54cbf0a1f0dd748aa7cea6501c3. scheduled is now async. fetch was already the async Astro handle.
- Mau redeploys. Not live until that deploy.

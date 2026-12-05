# Handoff notes (newest first, keep 3, max 60 lines)

## 2026-12-06 — Worker 1101
- scheduled() in src/worker.ts returned undefined. workerd wants a Promise, so every request died with Error 1101 before the page ran.
- Commit: 94502912e903d54cbf0a1f0dd748aa7cea6501c3. scheduled is now async. fetch was already the async Astro handle.
- Mau redeploys. Not live until that deploy.

## 2026-12-06 — M2 Part A preflight
- PREFLIGHT.md is in the M2 launch folder. No product code edited. No commit.
- /op on a fresh deploy needs AUTH_PASSWORD_PEPPER (provision-cf.sh does not set it) and Brevo (API key plus verified sender). Production does not show the sign-in code.
- M2 Part A done, waiting for Mau to provision.

## 2026-12-06 — F3c e2e design gate
- e2e:p4: 99 passed, 12 skipped, 0 failed, 7.3m. No failures, so no fixes.
- Commit: 4e949b3ac5440ed7a0344eb46c1b6e331677d325
- Files: package.json, e2e/design-round4.spec.ts, e2e/design-round5d.spec.ts, CLAUDE.md, AGENTS.md, .claude/settings.json.
- still not deployed; Mau does Cloudflare login, provision, DNS, import by hand.

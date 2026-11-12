# storepier platform results

Local only. No deploy, no Cloudflare / Shopify / PayPal / PayMongo / Xendit account or network API. Branches: `m2` then `platform` (from `m2`).

## Phase 1 — finish M2

**Built.** Shop links from `catalogPath()` go to `/products`. `@tailwindcss/node` and `@tailwindcss/oxide` are devDependencies (`^4.3.3`). The nine open M2 decisions stay at their current behaviour and are marked in `M2-RESULTS.md`.

**Ran.**

- `npm install` (npm 10.9.9, Node 22.23.4).
- `node tools/seed-tenants.mjs` (alpha, beta, gamma).
- `astro dev` on `127.0.0.1:4321` (`.dev.vars`: `BENCH_ENABLED=1`, a local `AUTH_SECRET`).
- Admin theme editor, draft preview and publish on `alpha.localhost` and `beta.localhost`: create draft, save colours and a hero heading, move a section, upload a PNG logo (alpha), preview visible only with an owner cookie (`private, no-store`, `noindex`), publish 303, anonymous home shows the new colour and heading. Staff 403 on the page and the POST. "Back to shop" href is `/products` on one product page per store.
- `npm run check` (0 errors). `npx vitest run` on `home.test.ts`, `navigation/db.test.ts`, `sitemap.xml.test.ts` (passed).
- `npm run build` then the bundle guard: wrangler Total Upload 3033.56 KiB, gzip 709.46 KiB, 185 files, uncompressed 2.963 MiB, gzip per-file sum 0.781 MiB, PASS. Those numbers replace the stale Phase 2 figures in `M2-RESULTS.md`.

**Unverified.**

- Drag-and-drop in a browser (Up/Down was posted). Add and remove section buttons were not posted.
- Publish under concurrent load.
- A deployed Worker, real CPU, and asset-layer caching of `/_themes/`.

**Assumptions.**

- The two local test stores are alpha and beta.
- Exercising the forms over HTTP on `*.localhost` is the end-to-end run. No browser click-through.
- `astro dev` on port 4321 is enough. Canonical origins in `tenants.json` still say port 8787 (the wrangler dev port). Invite links from `tools/issue-invite.mjs` use 8787; the dev invite route uses the request origin, which is what this pass used.
- Declaring the Tailwind packages does not change the Worker bundle by itself. The size delta versus the stale Phase 2 numbers includes phases 3 and 4.

**Decisions for Mau.** The nine M2 decisions: default kept, awaiting Mau. Listed in `M2-RESULTS.md` section 7. Shop links and the Tailwind declarations were applied because this phase required them; the rest of each question was not expanded.

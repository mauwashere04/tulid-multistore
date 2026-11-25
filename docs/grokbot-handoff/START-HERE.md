# Storepier: handoff for Cursor (from Grok Bot, 25 Nov 2026)

Grok Bot is no longer managing this project. Everything you need is in this folder plus CLAUDE.md and HANDOFF-NOTES.md at the repo root. Read this file first, then gfg-migration-plan.md.

## Goal
Move Go Fitness Gear (gofitnessgear.com) from Shopify to Storepier by **Fri 5 Dec 2026** (hard deadline; Shopify billing is cancelled). GFG has no orders and no customers, so there is no order/customer import. Build only what the move needs; everything else waits until after the move.

## Where things stand (branch m2)
| Round | Status | Commit |
|---|---|---|
| E1 themed emails (emailTheme engine, codeMail.ts, magic-link code removed) | Done, 447 tests, e2e 19/19 | b877fb9 |
| G1 Shopify CSV parser (`src/features/import/shopifyCsv.ts` + test: 12 products, 40 variants, 2 untracked/continue, 14 images; re-import idempotent) | Done | 85f5fc6 |
| **P1 PayPal Orders v2 checkout** | **NEXT, not started.** Full spec in `P1-prompt.txt` | — |
| P2 PayPal webhooks (verify on raw body via verify-webhook-signature), refunds, Payments settings card | To do | — |
| P3 discount codes (WELCOME10) | To do, exact values in plan section 4 | — |
| G2 import runner + images to R2 + collections | To do | — |
| G3 blog import from Atom (21 Guides posts) | To do | — |
| G4 redirects (migration 0015) | To do | — |
| G5 head code + purchase event (pixels) | To do | — |
| T1 theme picker; GFG uses the **Essentials** theme | To do, see free-themes-audit.md | — |
| G6 custom domain config + docs/launch-checklist.md | To do | — |
| F1-F3 fix rounds, only if needed | — | — |

Order: P1 → P2 → P3 → G2 → G3 → G4 → G5 → T1 → G6 → F1-F3. Each round's files and exact expected test values are in gfg-migration-plan.md section 4. E1-prompt.txt and G1-prompt.txt are examples of finished round prompts; copy their shape.

## Decisions already made (do not reopen)
- Payments: **PayPal only** (GFG has no Stripe). Server-side Orders v2 with redirect approval, not JS SDK buttons. Secrets `paypal_client_id`, `paypal_client_secret`, `paypal_webhook_id` live in the encrypted D1 vault; setting `paypal_env` = sandbox | live.
- **No sales tax collection at launch.** Free shipping over $75.
- WELCOME10 is rebuilt as a Storepier discount code (first orders only).
- No Google Shopping or Meta catalog feeds.
- Stay on Cloudflare **Workers Free** for now (CPU check in plan section 6).
- "Powered by Storepier" shows on Free, hidden on Starter and Growth.
- Free theme templates get fully built **after** the move.
- Every screen matches the approved design system, handoff at `C:\dev\grok-bot-assets\tulid\storepier\design\handoff` (screens with no mockup use the same tokens and components). Sign-in and core flows must work with no help.

## Hard limits (Mau's standing rules)
- Never deploy, never touch remote D1, wrangler secrets or any Cloudflare resource. Mau sets secrets and does DNS himself.
- Do not edit HANDOFF-NOTES.md.
- Pushing to GitHub is allowed. Never publish, send emails to real people, or spend money without Mau's yes.

## How to run each round
- PowerShell only. Commands: `npm run round:start` first; after all edits `npm run e2e:fast` once, then `npm run milestone` once (rerun only to fix what failed). Full `npm run e2e`, `milestone:full` or `verify` only right before a push.
- No `as unknown as` or `as any`. No `node:*` imports in tests.
- Vitest 4: timeout is the second argument, `it(name, { timeout: 120_000 }, fn)`.
- Before changing a function's arity, grep the tests that assert on it.
- Write exact expected values for every test before coding; if one fails, say whether the test or the code was wrong.
- Fix a whole class of problem at once (audit for the same pattern), not just the failing line.
- Commit after each round with a "Round XX: ..." message. End with a short report: files changed, tests, timing table with a Total row.
- Keep the PC plugged in with sleep set to Never; astro dev start is slow under load (G1: 120 s).

## Mau's answers (25 Nov 2026)
1. GFG's PayPal is **not** a Business account yet. Build and test everything in PayPal **sandbox**. Before go-live Mau must upgrade it to Business (free) to get live REST API credentials; add this to the launch checklist.
2. **No** Shopify tax state is set to Collecting, so launching with no tax collection is confirmed.
Mau's cutover steps (DNS, Resend domain, pixel tags, policy pages, first deploy) are in gfg-migration-plan.md section 8.

## Reference
- Gap audit sheet: https://docs.google.com/spreadsheets/d/1BNMsqXg8nIBf6jEwYkkRudDAYlVO3dEl3gjj1qwdfJ4/edit
- Themes sheet: https://docs.google.com/spreadsheets/d/1EGIi35vV92z_2XyXIIGcuVGMf8DfkXF0lJN0l6CIeZs/edit

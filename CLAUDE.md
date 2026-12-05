# Storepier (tulid-multistore) — read this, then start editing
KB: skip. Everything you need is in this file and HANDOFF-NOTES.md. Do not read C:\dev\knowledge-base, do not explore the
repo, do not open AGENTS.md whole (open only the section a task names). Read only the files the prompt names.

## Stack
Astro 7 SSR on Cloudflare Workers, D1 (one pooled DB `DB_POOL`), R2, KV. Vitest 4 unit tests, Playwright e2e. Windows, PowerShell, Node 22.

## Map
- src/pages/app/ = store admin (/app): products/, categories/, orders/, customers/, blog/, pages/, media/, popups/, theme.astro, settings.astro, login.astro, code.astro …
- src/pages/op/ = platform operator console (/op): stores/, login.astro, code.astro, tools.astro
- src/features/<area>/ = logic + admin forms per area (products, categories, orders, customers, theme, settings, auth, seo, …); tests colocated foo.test.ts
- src/components/sp/ = admin design system: Alert, Badge, Button, Card, Checkbox, DataTable, Dialog, EmptyState, FormErrors, KpiCard, NavItem, PasswordInput, RevenueBars, Select, StoreSwitcher, TextInput. Reuse these; don't make new ones unless the prompt says so.
- src/components/op/ = operator components. src/layouts/ = AdminLayout, PlatformLayout, Layout.
- src/styles/sp.css = admin tokens + component CSS. Storefront themes in src/themes/ (don't touch in admin rounds).
- e2e/ = Playwright specs; e2e/support/ (fixtures, helpers, start-server.mjs). Screenshots go to e2e-results/design-match/<round>/.
- DB access only via tenantDb()/platformDb() (src/features/tenant/context.ts). Never env.DB / env.DB_POOL in src/.
- Dev sign-in accounts live in tools/lib/dev-accounts.mjs (shared by seed and Fill in).

## Approved design (source of truth)
C:\dev\grok-bot-assets\tulid\storepier\design\handoff
- html\admin\NN-*.html = screen mockups (01 sign-in … 09-11 orders, 12-14 customers, 15-19 theme, 20-24 settings)
- COMPONENTS.md (components), tokens.css / tokens.json (tokens), PAGES.md (page list). Open only the mockup(s) for this round.

## Command rules (no other commands)
Allowed, no args, PowerShell: npm run round:start | npm run e2e:fast | npm run milestone | npm run build | npm run test:changed | npm run e2e:setup.
Only when the prompt says so: npm test | npm run check | npm run e2e:smoke | npm run e2e | npm run e2e:p1 | npm run e2e:p2 | npm run e2e:p3 | npm run e2e:p4 | npm run milestone:full.
No pipes, no npx, no extra args, no git commands (commits only through npm run milestone). Never push. Never use --remote or touch remote D1. Never run npm run verify or deploy.
GFG launch (2026-12-05): milestone prompts live in C:\dev\grok-bot-assets\tulid\storepier\gfg-launch\ (source of truth; start at 00-START-HERE.md). Provision and deploy stay Mau's Git Bash steps; agents never run them.
Use built-in file tools to read/search/edit, not shell commands.

## Test plan (every build session)
0. FIRST action of the session, before reading anything: run `npm run round:start` (starts the timing log).
1. Make ALL edits for every screen in the prompt first. Between screens run nothing; run `npm run build` only if you changed a shared component or layout.
2. Tag the round's spec test(s) `@round` (remove @round from older specs). Sign-in stays covered by `@signin`.
3. Stop any npm run dev you started. Run `npm run e2e:fast` once.
4. Write .milestone-msg, run `npm run milestone` once (it runs test:changed, check, build, then commits as mauwashere04 <mauricealforque@gmail.com> and prints the timing table). Do not run those steps separately first.
5. If a command fails: fix the cause (the class, not the instance), re-run only that command. Never re-run a passing command. Never raise timeouts.
6. If e2e:fast fails on leftover data (duplicate names, missing seed rows), run `npm run e2e:smoke` once (it resets the DB).
7. The final report always ends with the timing table exactly as milestone printed it (with its Total row).

## Commit rules
.milestone-msg = one line, no co-author, no AI/tool names. Author mauwashere04 <mauricealforque@gmail.com>. Never push.

## Rules for the code
- Admin pages follow the handoff mockup; storefront stays near-zero client JS.
- Every e2e wait: waitForLoadState('load') + expect on a visible heading/button. Never 'networkidle'.
- Dev-only helpers (Fill in, hints) never render in production.

## End of session (required, 2 min max)
Update HANDOFF-NOTES.md (keep last 3 entries, max 60 lines): date, commit hash, screens done, files touched, components used, known gaps, next step.

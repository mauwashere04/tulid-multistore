# Handoff notes (newest first, keep 3, max 60 lines)

## 2026-12-24 — Audit fix pass 1: P1 High + shared CSS root causes (not committed)
- The audit report file (storepier-qa-ui-audit-report.md) was not on disk. Work follows the pasted P1 list plus the design rules in storepier-full-qa-and-ui-audit-spec.md. G2-G5 are not mapped to report IDs.
- G1 one textarea rule at the end of sp.css. PR1 .tbl-wrap scrolls (tabindex, role=region, aria-label) and td.k shrinks. T1 src/features/theme/links.ts, rejected on save (422 with fields), editor marks aria-invalid and shows Not saved, Publish gated. FT1 .ft-social rows. SF4 gfg grid areas, other themes put the description under the form. SF5 Add to cart is solid brand.
- Native confirm() gone: src/features/ui/confirmDialog.ts, installed by AdminLayout, forms use data-confirm. Neutral canvas/sunken tokens. Emails: tags in form column, sticky preview, Reset hidden until dirty. footer.test and category-intro.test list nine themes.
- test:changed 412 passed, check 0 errors, build passed. e2e not run. Not visually checked at 1440 or 390. Check first: /app/products at 1024-1136, /app/footer at 390, /app/emails, a confirm on Pages delete, gfg product page at 390.

## 2026-12-24 — M8C part C pages and blog on the visual editor, one form system (not committed)
- /app/pages/<id>/edit and /app/blog/<id>/edit use the shared editor; Title, Slug, Layout, Excerpt, Cover, Publish date and Search & sharing are cards behind a "Page settings" / "Post settings" row. Save posts the form with X-Requested-With: ve-fetch and gets JSON back; `_op` values and validators are unchanged. Owner-admin forms use FormCard, FieldGrid, ActionBar and the `af-` block at the end of sp.css.
- test:changed 191 passed, check 0 errors, build passed. e2e not run. Not visually checked. Check first after deploy: the pages and posts live preview in the Worker, and e2e c7-pages / c8-blog (old DOM selectors). Mau commits and deploys.

## 2026-12-23 — M8C part B visual editor (not committed)
- Theme Customize uses a shared visual editor: section list, per-section settings, add-section picker, live preview without a frame reload (POST /app/api/editor/preview), undo and redo, autosave. JSON save mode on api/theme. Library images are saved as `media/` keys. Storefront output for shoppers is unchanged; wrappers and the bridge script appear only in admin preview.
- test:changed 375 passed, check 0 errors, build passed. e2e:p4 not run. Not visually checked. First thing to check after deploy: the live preview in the Worker (if the render endpoint answers an error the editor falls back to save plus frame reload). Mau commits and deploys.

## 2026-12-09 — M8C part A theme page
- Commit 2ddc2e403b8b7df2cb0c41ee9163e714b2373244. Customize creates one draft from the live theme when none exists, then opens the editor. Templates shows Sari, Court, and Bloom. A theme-data zip or json uploads as a draft. Theme settings links to the editor settings tab. Preview with no draft shows the live storefront.
- test:changed passed. check 0 errors, 0 warnings, 24 hints. build passed. e2e:p4 did not start (EAI_AGAIN for e2e-a.localhost, twice). Not deployed. Studio Manager redeploys and runs M8C DONE-CHECK Part A.

## 2026-12-08 — M8B part D scrollbars and file drop
- Commit 4b3e3b99939782a72acd26d0158b97fd988c7e50. Admin and operator scrollbars are thin. The dark sidebar thumb is translucent white, the track is transparent, and there are no arrow buttons.
- A deflate zip is read by starting the stream read before the write. A zip that takes longer than 15 seconds shows an error and leaves the prompt up. The chosen-file line starts with the file name. The redirects drop zone is one row, 88px on desktop.
- test:changed 47 passed. check 0 errors. build passed. Not deployed. Queue name storepier-import, binding IMPORT_QUEUE. Studio Manager must run wrangler queues create storepier-import (from C:\dev), then deploy.

## 2026-12-08 — M8B domain screens and one-click import
- Commits ba94327105b04b439f7cd469b6fefe2d7b9f9590 and 36817f117c0485a7766574dc21cc8e5f941add7d. Domain screens use the shared layout. Import and redirects take a dropped file. One Import click finishes the job.
- Queue name storepier-import, binding IMPORT_QUEUE. Migration 0017 adds import_jobs. If IMPORT_QUEUE is missing, the page keeps posting batches while the tab is open. Dev and e2e use that fallback.
- Studio Manager must run wrangler queues create storepier-import (from C:\dev), then deploy. Not deployed.

## 2026-12-08 — M8 custom domains
- Commit e7e9cbea511bb0b6c3ff43d3ec974f9fb863c189. Developer domains are added in /op and go live only after Check or Skip check. Owner self-serve is built and stays off until a platform domain is configured.
- Pending names do not resolve. A non-primary host 301s to the primary. The token and zone id are not written to files, logs, or error text.
- test:changed, check, and build passed. e2e:p4 103 passed. Not deployed. Mau redeploys.

## 2026-12-06 — M2D /op spacing and icons
- Commit 7c7589eceb7b612099540b103fdc14708ce21b30. Store rows use three equal small buttons: Admin, Import, Redirects. Cells are 14px 16px. Tool cards use line icons instead of a letter. The D1 stat has 16px above and 24px below.
- The store badge shows the logo for the first 10 stores when settings already include one. The initial is the fallback. Path-mode logos use /s/<slug>/images/. No CSP change.
- e2e:p4 skipped by instruction (known EAI_AGAIN on e2e-a.localhost). check and build passed. Not deployed. Mau redeploys.

## 2026-12-06 — M2C operator UI fixes
- Commit 1ff7d2721bc06dfbc1b37ff7a53b1a261cf480ce. Create-a-site currency is a searchable ISO 4217 select. Owner invites are emailed when the platform email provider is configured. The one-time link stays copyable, and New link on Tools, Invitations reissues it.
- /op/tools is an overview plus Import, Redirects, Invitations, and Activity. /auth.css is served as a static file and the auth screens use Figtree. How-to lines are "Go to" plus the sidebar name.
- e2e:p4 did not start: global setup got EAI_AGAIN for e2e-a.localhost. Unit tests, check, and build passed. Not deployed. Mau redeploys.

## 2026-12-06 — M2B owner setup guide
- Commit 3dfc064262e0f8e90b3149fbde0997b47e569075. Home shows Set up your store: 11 steps, progress bar, how-tos, hide and restore. /op empty state has three operator steps. The first 10 store rows show Owner guide percent.
- Phase 0A: deploy.mjs spawns npx with a Windows shell so Node 24 does not throw EINVAL on npx.cmd.
- e2e:p4: 100 passed, 13 skipped, 0 failed, 10.1m. Not deployed. Mau redeploys.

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

## Phase 2 — store onboarding

**Built.** Creating a store registers theme `essentials` unless the operator passes another theme id (`--theme` on the CLI, "Default theme" on the platform form). The CLI installs a live `theme_installs` row after the six recorded steps. `--seed` writes a fake catalog (four products, one category, one page, setup skipped, owner notify address) and loads it. The platform dashboard still uses the mock provisioner: it records the job and the owner invite, and does not create a database the Worker can serve. Serving a new host is `scripts/add-store.mjs`.

**Ran.**

- `npx vitest run src/features/platform/provision.test.ts` (passed).
- `node --experimental-strip-types scripts/add-store.mjs --slug delta --name "Delta Store" --owner owner@delta.test --currency usd --hostname delta.localhost --theme essentials --seed`. All six steps ok. Theme installed. Seed loaded. Owner invite accepted on `http://delta.localhost:4321/admin/verify` (303, `admin_session` for delta).
- Restarted `astro dev` on port 4321. `delta.localhost` home shows "Delta Store" and `delta-canvas-tote`, and not Alpha Anvil, Beta Bell, or Gamma Gizmo. `alpha.localhost` does not show the delta tote. `/products/delta-canvas-tote` is 200 on delta and 404 on alpha. `/products/alpha-anvil` is 404 on delta. `/categories/delta-goods` and `/pages/about` are 200 on delta.
- An invite issued for alpha, posted to delta, did not start a session (the page answered 200 with the invalid-link form, not 303).
- `npm run check` (0 errors).

**Unverified.**

- The platform form was not submitted in a browser. The same `createStore` path is what the form posts; locally it still uses the mock provisioner, so a store created there is listed and not served.
- `RealCloudflareProvisioner` was not constructed.
- Gamma was not re-checked in this pass (it already existed). Isolation was alpha against delta.

**Assumptions.**

- Alpha, beta and gamma stay the earlier stores. Delta is the seeded demo store this phase added (a fourth host, the one created by the onboarding CLI). "A third store can be created" is met by delta being created and served on its own hostname.
- Default theme is the package `essentials`, not the legacy `default` directory.
- Canonical origins stay on port 8787. This pass browsed on `astro dev` port 4321. The invite link printed by the CLI uses 8787; the token itself is not bound to the port, and it was accepted on 4321.
- Fake catalog copy is generic (tote, mug, notebook, keyring). No real store.

**Decisions for Mau.**

- Dashboard create stays on the mock provisioner. A store that should answer HTTP is created with `scripts/add-store.mjs`, then the dev server is restarted. default kept, awaiting Mau.
- New stores get `essentials` and a hero plus a product grid. default kept, awaiting Mau.

## Phase 3 — Shopify importer

**Built.** `scripts/import-shopify.mjs` reads `test/fixtures/FAKE-*` (products, pages, articles, redirects, reviews CSV, a 1×1 PNG). `src/features/import/shopify.ts` normalizes them: prices in cents, HTML stripped, remote image URLs counted and dropped, `fixture:` images kept, blog articles become pages, redirect targets must stay on-site. `adminRequestPlan` builds an Admin REST URL only when `SHOPIFY_ADMIN_TOKEN` is set and always returns `called: false`. Commit writes products, pages, redirects (migration `0042_import_redirects_reviews.sql`), and reviews into that store's local D1, and puts the fixture image in local R2. A GET to a stored `from_path` answers 301.

**Ran.**

- `npx vitest run src/features/import/shopify.test.ts` (passed). Dry-run report: products 2, active 1, images copied 1, remote images skipped 1, pages 1, articles 1, redirects 2, review rows 3, imported 2, skipped 1, `adminCalled` false.
- With `SHOPIFY_ADMIN_TOKEN=not-a-real-token`, dry-run printed the Admin URL and `adminCalled` false. No fetch.
- `--commit --store delta` after `0042` was applied locally. Rows: `fake-canvas-tote` 2400 cents, stock 12, image `import/FAKE-swatch.png`; `fake-mug` inactive, 1250 cents, stock 4. Two reviews. Image GET 200 on delta. `GET /products/old-tote` on delta is 301 to `/products/fake-canvas-tote`. `GET /collections/old` lands on `/categories/delta-goods`. Pages `fake-about` and `news-fake-note` are 200. The same product on alpha is 404.
- `npm run check` (0 errors).

**Unverified.**

- A second commit was not re-checked for idempotency in the browser. The SQL uses `WHERE NOT EXISTS` plus `UPDATE` for products and pages, and `ON CONFLICT` for redirects.
- Inactive products still have a public URL. The product route does not hide `active = 0`. That was already the case; the import sets the flag.
- Reviews are stored and not rendered on the product page.
- No real Shopify shop, token, or CDN fetch.

**Assumptions.**

- "Generic Shopify import" means a recorded Admin REST-shaped JSON subset plus a reviews CSV, not a live OAuth app.
- One product row per Shopify product. The first variant's price is the price. Stock is the sum of variant inventory.
- Blog articles become pages whose slug is `<blog_handle>-<handle>`.
- Images that are not `fixture:<filename>` are skipped. Nothing is downloaded.
- The importer commits into an existing local store (`--store delta` in this run). It does not create the store.

**Decisions for Mau.**

- Admin API stays unwired. A token only prints the URL. default kept, awaiting Mau.
- Reviews live in `product_reviews` and are not shown on the storefront yet. default kept, awaiting Mau.

## Phase 4 — payments, test mode

Two implementations landed on this branch (a parallel commit, then this one rebased on top). Both are test mode and neither calls a provider.

### 4a. `payment_events` (commit on the remote before this rebase)

**Built.** Five rails, off until a store turns them on (`payment_rails` in that store's settings, Admin → Payments): PayPal Orders-style sandbox redirect, PayMongo and Xendit test checkout URLs, manual GCash and bank transfer with a receipt image and an approve step. Webhooks are HMAC of the raw body (`paypal-transmission-sig`, `paymongo-signature`, `x-callback-token`) with `rail_webhook_secret`. `POST /api/webhook/rail` and `POST /api/admin/payments/receipt`. Migration `0043_payment_events` makes `(rail, event_id)` the primary key. No provider SDK and no outbound payment call.

**Ran.**

- `npx vitest run src/features/payments/rails.test.ts`. Each hosted rail: bad signature rejected, first claim `paid`, replay `duplicate`. GCash and bank: first approve pays, second is duplicate.
- Local delta, rails enabled, secret `test-mode-secret`. PayPal, PayMongo and Xendit each posted twice: first `{"paid":true}`, second `{"paid":false,"duplicate":true}`. A forged PayPal signature was 401. The same PayPal webhook on alpha (rails off) was 404. One row each in `payment_events`.
- Owner session on delta. GCash and bank: PNG receipt submit `pending`, approve `paid`, second approve `duplicate`. Rows `receipts/rcpt_gcash.png` and `receipts/rcpt_bank.png`, status paid.
- `npm run check`: 0 errors.

**Unverified.**

- PayPal's real certificate verification, PayMongo's live signature, and Xendit's live callback token. The HMAC is the test-mode stand-in.
- These rails are not buttons on the checkout page. A paid `payment_events` row is not also an `orders` row.
- No sandbox HTTP call was made. The PayPal URL is only built as a string.

**Assumptions.**

- Test mode means local HMAC plus sandbox/test host strings. Secrets stay in the store's settings table.
- A store with an empty `payment_rails` value has none of these five rails.
- Receipt review uses the existing `verify` capability (owner, platform, and staff).

**Decisions for Mau.** default kept, awaiting Mau.

- Test-mode signatures are HMAC, not the providers' production schemes.
- A paid rail event is a `payment_events` row and not an `orders` row until that is chosen.
- The five rails are separate from the existing checkout method list.

### 4b. Checkout orders (this rebase)

**Built.** Each store turns on PayPal, GCash, bank transfer, PayMongo, and Xendit in Admin → Payment rails, and must also turn on test mode and set a test webhook secret. No provider is called. PayPal, PayMongo, and Xendit create a pending checkout and a page at `/pay/sandbox/<rail>/<id>` whose button posts a signed webhook to the existing settlement path. GCash and bank show fake payment instructions, take a receipt image, and wait for Admin → Payments to approve. A second webhook or a second approval does not create a second order. Alpha does not offer PayPal until that store enables it. This path writes a real `orders` row, which phase 5 exports.

**Ran.**

- `npx vitest run src/features/payments/testRails.test.ts` (passed). Bad HMAC rejected. Each webhook rail and each manual rail records one settlement key.
- Local D1 on delta, test mode on, secret `delta-test-secret` (a fixture, not a provider credential). Posted a signed COMPLETED webhook twice for PayPal, PayMongo, and Xendit. Each left one `paid` order. A bad signature returned 400.
- Inserted GCash and bank rows with a receipt key. Approve returned 303 to the order list. The second approve returned "already". One order each.
- Shopper path: `POST /checkout` for PayPal on `prod_29d59968e1` redirected to `/pay/sandbox/paypal/otk_…`. Completing it redirected to `/order/otk_…` (200). A second completion left the order count at 1. The same checkout URL on alpha (PayPal not enabled) redirected to `/cart`.
- `npm run check` (0 errors) before the rebase. Re-checked after the rebase in the next commit if the merge needed it.

**Unverified.**

- The payment-rails form was not clicked in a browser. The settings were written with SQL, then the admin page rendered the boxes checked.
- Receipt upload through the manual page was not posted. Approval used a row whose receipt key was already set.
- Real PayPal, GCash, bank, PayMongo, and Xendit APIs were not called.

**Assumptions.**

- Test mode is a store setting (`payment_test_mode` plus `enabled_payment_rails`), separate from `payment_rails` used by 4a.
- One HMAC secret per store (`test_payment_secret`) signs every test webhook for 4b.
- Manual instructions use obvious fake numbers (wallet `0900 000 0000`, `FAKE BANK` account `0000000000`).

**Decisions for Mau.**

- These five rails stay in test mode. There is no live API client. default kept, awaiting Mau.
- GCash and bank are reviewed by anyone with the existing `verify` capability. Enabling the checkout rails is an owner setting. default kept, awaiting Mau.
- Two test-mode implementations are on the branch. The morning click-through uses 4b (checkout → order). 4a remains for the `payment_events` webhook. default kept, awaiting Mau.

## Phase 5 — orders, owner email, supplier export

### 5a. Pending to paid, supplier file, local email stub

**Built.** `POST /api/admin/orders/status` with `_action=pay` moves a pending order to paid once and sends the owner notice through the local email stub when `BENCH_ENABLED=1` (`src/features/email/localStub.ts`, wired in `getEmailProvider`). No Resend or Cloudflare send. `GET /admin/orders/supplier.csv` and `supplier.xlsx` export paid lines. Column headers and fields come from the store setting `supplier_columns` (JSON). Unknown fields are dropped. A missing or broken map uses Order, Email, SKU, Name, Qty, Line total, Status.

**Ran.**

- `npx vitest run src/features/orders/supplierExport.test.ts src/features/email/localStub.test.ts`. A custom map keeps SKU and quantity and drops an unknown field. CSV and xlsx contain the sku. `nextOrderStatus('pending','pay')` is paid and a second pay is null. The stub stores the message.
- On delta: inserted a pending order for fake-mug, quantity 2, with `supplier_columns` set to Code, Count, State. Supplier CSV before pay was only the header. Pay returned `{"status":"paid","duplicate":false,"emailed":true}`. Second pay returned `duplicate: true`. CSV after pay: `fake-mug,2,paid`. XLSX was 200, spreadsheet content type, and started with PK. Admin list included the order. Detail ` /admin/orders/ord_phase5pay1` was 200 and showed the buyer address. Alpha's supplier CSV used the default headers and did not contain fake-mug.
- `npm run check`: 0 errors.

**Unverified.**

- The captured owner message lives in the Worker isolate. The HTTP response said `emailed: true`. The message text was not read back from the isolate.
- Existing fulfillment, shipping labels, and refunds were not exercised.
- The xlsx was not opened in a spreadsheet application. The unit test checks that the zip contains the cell text.

**Assumptions.**

- "Created" is `orders.status = pending`. "Paid" is `status = paid`.
- The owner address is the existing `email_notify_to` setting. Delta's seed already has `owner@delta.test`.
- Supplier export includes paid orders only, one row per line item. SKU is the product slug.
- The local stub replaces the real provider whenever `BENCH_ENABLED=1`, so a dev server does not call Resend.

**Decisions for Mau.** default kept, awaiting Mau.

- Owner mail in local dev is captured, not delivered.
- Supplier columns are a JSON setting, not a code change per store.
- Paying an order here does not also write a `payment_events` row. The two paths stay separate.

### 5b. Fulfillment and a readable mail list

**Built.** Admin → Orders already listed and opened an order. A "Mark fulfilled" form on the order (carrier and tracking optional) and the existing "Mark unfulfilled" change `fulfillment_status`. `GET /api/dev-mail` lists messages the local stub captured (and any owner notice captured when no provider exists). Nothing is sent.

**Ran.**

- `npx vitest run src/features/email/outbox.test.ts` (passed) before this rebase.
- `POST /api/admin/orders/ord_7ny2k38mcs` `_action=fulfill` returned 303 `notice=fulfilled`. Unfulfill then fulfill again left that PayPal checkout order fulfilled with tracking `TRACK1`.
- After a dev-server restart, a signed PayPal test webhook for `tok_mail_once` created one paid order and `GET /api/dev-mail` returned one message to `owner@delta.test`, subject `New Delta Store order #7 - tok_mail_once`. No email provider was called.

**Unverified.**

- The orders pages were not clicked in a browser. The same forms were posted over HTTP.
- XLSX was not opened in Excel. The file is a small uncompressed workbook and the SKU string is inside it (unit test).
- A second machine was not used. Windows name resolution for `*.localhost` is assumed to work on current Windows.

**Assumptions.**

- "Created → paid → exported" is a pending checkout, then a test webhook or sandbox button, then the supplier file. Orders are still inserted only when paid.
- Fulfillment is the status an owner changes. Payment status stays `paid` unless a refund path (already in the app) changes it.
- The owner email stub is on only while `BENCH_ENABLED=1`. It lives in the worker process and is empty after a restart.
- Column fields for 5a are the ones in `supplier_columns`. 5b does not add a second map.

**Decisions for Mau.**

- No real email send in local dev. default kept, awaiting Mau.
- Supplier files are one row per paid order line. default kept, awaiting Mau.
- Fulfillment (shipped / not shipped) is separate from payment status. default kept, awaiting Mau.

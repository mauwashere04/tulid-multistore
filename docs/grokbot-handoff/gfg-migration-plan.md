# Go Fitness Gear: move from Shopify to Storepier by Fri 5 Dec 2026

- **Written:** 25 Nov 2026, 03:00 (Asia/Manila). Read-only on the repo (box copy repo13 = `1c14d12`).
- **Deadline:** the Shopify billing cycle ends **5 Dec 2026**. Cutover is on **Thu 3 Dec**; **Fri 4 Dec** is the buffer, and Shopify stays available as a DNS rollback until 5 Dec.
- **Sheet:** [GFG move by Dec 5 tab](https://docs.google.com/spreadsheets/d/1BNMsqXg8nIBf6jEwYkkRudDAYlVO3dEl3gjj1qwdfJ4/edit#gid=1867970618) (in the gap-audit sheet).
- **Revised 03:10 (Asia/Manila):** Mau's answers: Workers Free with a measured CPU threshold; **no Stripe account, PayPal only**; no Shopping or catalog ads. Read from repo14 (`e95015f`, after R5a).
- **Scope rule (Mau, 25 Nov):** GFG has no orders and no customers. Ship only what it takes to move the store and keep it selling; everything else waits until after the move.

## 0. Facts checked today
| Fact | Source |
|---|---|
| 12 products, 40 variants, 109 images. Option names include color, Color, Specification, Type, Set; 1 product has 2 options (Color + Specification). 0 compare-at prices. | gofitnessgear.com/products.json |
| 5 collections; 7 pages (contact, shipping-policy, refunds-returns, privacy-policy, about-us, faq, data-sharing-opt-out) plus Shopify policies; 3 blogs (news, workouts, guides) with **21 Guides articles** (one published 23 Nov). | Shopify sitemaps, guides.atom |
| Registrar is **Spaceship**, not Namecheap. NS are launch1/2.spaceship.net, **DNSSEC is on** (DS record). A 23.227.38.65 (Shopify), www CNAME shops.myshopify.com, MX mx1/mx2.spacemail.com, SPF spacemail, plus a google-site-verification TXT. | RDAP, DNS over HTTPS |
| Storepier has **never been deployed** to a real Worker. M1-RESULTS says real CPU per request and the real provisioning path are unproven and "block any cutover". | M1-RESULTS.md:5, M2-RESULTS.md:5 |
| A store can already send through **Resend** with its own API key and From address (settings UI exists), which bypasses the shared Brevo cap. | src/features/email/index.ts:67-84, src/pages/app/settings.astro |
| Payments use a provider port (`createCheckout` returns a URL; `verifyWebhook`; optional `refund(providerSessionId)`). OpenNode/Lightning collect address + shipping in-app (`selectedShipping`) and keep the cart in `pending_payments`. Orders are idempotent on `provider_session_id` (`ON CONFLICT DO NOTHING`). `recordPaidWebhookOrder` sends the customer receipt + owner notice exactly once. The admin full refund calls `provider.refund()` generically. Per-store provider keys live in the encrypted D1 vault (SecretField under `SECRETS_KEK`), not in wrangler secrets. | payments/provider.ts, opennode.ts, lightning/pending.ts, orders/db.ts:549-563, orders/recordWebhook.ts, pages/app/api/orders/[id].ts:183-188, secrets/store.ts:9 |
| Discounts and tax exist only through Stripe (promotion codes, Stripe Tax). With PayPal there is no discount entry and no tax. | api/checkout.ts:400-401, 910-911 |
| Public webhook path is `/hooks/<provider>` (host mode) or `/hooks/<slug>/<provider>` (path mode), mapped to `/api/webhook/<provider>`. | config/addressing.ts:29-40, tenant/storeUrl.ts:57-62 |
| The owner "new order" email already includes the ship-to address and goes to `email_notify_to`. | email/orderConfirmation.ts:144-200, settings/db.ts:73 |
| Wrangler replaces dashboard-added custom domains on every deploy, so the domains must live in the config. | developers.cloudflare.com/workers/wrangler/configuration/ |

## 1. P0 re-cut: must ship before 5 Dec vs after the move
| Item | Decision | How |
|---|---|---|
| Product CSV import (12 products / 40 variants, real options) | **Build** G1 + G2 | Shopify CSV → products/variants, options flattened into one label ("Black / 105cm"), SEO fields and status kept, stock 999 when untracked (dropship), images copied to R2, collections from the live store's JSON. Runs on /op tools: dry run, then apply. |
| **PayPal checkout (replaces Stripe)** | **Build** P1 + P2 | See section 2. |
| **WELCOME10** | **Build** P3 | Storepier-side discount codes (no migration), because PayPal Orders has no promo-code engine. |
| **Sales tax** | **No tax collection at launch** | See section 2.4. |
| Blog content (21 Guides articles) | **Build** G3 | From the public `.atom` feeds. |
| 301 redirect map | **Build** G4 | Migration 0015, Shopify path rules, CSV upload. |
| Tracking pixels | **Build** G5 + **Mau** pastes tags | Head-code field + purchase event. |
| Theme | **Build** T1, GFG on **Essentials** | Section 5. |
| Custom domain + SSL | **Mau** (DNS) + **Build** G6 | Workers Custom Domains in config; Cloudflare for SaaS deferred. |
| Own-domain sending | **Mau** (Resend) | Bypasses the shared 250/day Brevo cap. |
| Don't-track-stock | inside G1 (stock 999) | Real flag deferred. |
| Policy/content pages | **Mau** | Pasted into the existing Pages admin; `/policies/*` redirected by G4. |
| Themed emails | **Build** E1 | E2/E3 deferred. |
| Supplier order forwarding | **Mau (manual)** | Owner email carries the ship-to address. |
| First production deploy + CPU check | **Mau** + buffer rounds F1-F3 | Section 6. |
| Reviews (Judge.me) | **Defer** | Export the CSV now. |
| Customer/order import | **Out of scope** | GFG has none. |

**Deferred until after 5 Dec:**
- **Payments:** Stripe (if ever available), PayPal Smart Buttons / Advanced card fields / Pay Later / Venmo, PayPal tracking upload (Add Tracking API).
- **Tax:** a per-state rate setting.
- **Catalog:** review import, a real untracked-inventory flag, compare-at prices, tags/vendor/type, faceted filters, product CSV export, a customers table.
- **Email and marketing:** E2/E3, Klaviyo, abandoned cart, product feeds (Mau confirmed no Shopping or catalog ads), cookie consent.
- **Domains:** Cloudflare for SaaS, per-store Brevo domains.
- **Themes:** T2-T7, D-T.
- **Business:** all business-site features.
- **Rate-limit track:** R5b, R5c, R6-R11.

## 2. PayPal design (decided)
Sources:
- [Orders v2 full example](https://developer.paypal.com/checkout/put-it-all-together)
- [paypal_wallet experience_context](https://developer.paypal.com/api/orders/v2/definitions/paypal_wallet_experience_context)
- [Pay Now](https://developer.paypal.com/platforms/checkout/standard/customize/pay-now)
- [Webhooks](https://developer.paypal.com/api/rest/webhooks/rest)
- [verify-webhook-signature](https://developer.paypal.com/api/webhooks/v1/verify-webhook-signature-post)
- [PayPal best practices: webhooks](https://github.com/paypal/ai-toolkit/blob/main/skills/paypal-best-practices/references/webhooks.md)

### 2.1 Flow: server-side Orders v2 with redirect approval (not JS SDK buttons, for now)
**Why the redirect flow:**
- It fits Storepier's `PaymentProvider` port as-is: `createCheckout` returns the approval URL, exactly like OpenNode.
- It needs no client JS, no CSP change and no new screen.
- It is plain `fetch`, which suits Workers.
- PayPal's hosted page still lets buyers without a PayPal account pay by card, where PayPal offers guest checkout in the merchant's country (to be confirmed in sandbox).

Smart Buttons / card fields are a later UX upgrade.

**The checkout sequence:**
1. **Checkout:** PayPal joins the in-app address + shipping rails (`IN_APP_SHIPPING_RAILS`, `IN_APP_JSON_RAILS` in `api/checkout.ts`), so Storepier collects the address, prices shipping, applies the discount and stores the cart snapshot in `pending_payments` (backend `'paypal'`, `payment_hash` = PayPal order id), like OpenNode.
2. **Create:** `POST {base}/v2/checkout/orders` with:
   - `intent: CAPTURE`
   - one purchase unit: `reference_id` = `custom_id` = Storepier public id
   - `amount` in USD with a **breakdown** (`item_total`, `shipping`, `discount`, `tax_total` "0.00") that sums exactly
   - `items[]` (name ≤ 127 chars, `unit_amount`, `quantity`, `sku`)
   - `shipping` name + address
   - `payment_source.paypal.experience_context`: `{ brand_name: store name, shipping_preference: SET_PROVIDED_ADDRESS (NO_SHIPPING for digital/pickup), user_action: PAY_NOW, landing_page: NO_PREFERENCE, return_url: hooksUrl(tenant,'paypal') + '/return', cancel_url: store /checkout?cancelled=1 }`
   - header `PayPal-Request-Id: create-<publicId>`

   Redirect to the `payer-action` link.
3. **Return:** `GET /hooks/[slug/]paypal/return?token=<orderId>`, served by the new route `src/pages/api/webhook/paypal/return.ts`. It runs `POST /v2/checkout/orders/{id}/capture` with `PayPal-Request-Id: capture-<orderId>`.
   - If the status is COMPLETED and the captured amount + currency equal the pending row, it builds a `PaidOrderInput` (`pendingToPaidOrder` + `providerPaymentId` = capture id), calls `recordPaidWebhookOrder(…, 'paypal')` and redirects to the guest order page.
   - ORDER_ALREADY_CAPTURED is treated as success via GET order.
   - A mismatch records nothing and shows a "contact us" page with the reference.
4. **Webhooks (backup + refunds):** `POST /hooks/paypal` handles these events:
   - `CHECKOUT.ORDER.APPROVED` → capture (the buyer closed the tab before the return)
   - `PAYMENT.CAPTURE.COMPLETED` → record the order (idempotent on the order id)
   - `PAYMENT.CAPTURE.DENIED` → release the reservation
   - `PAYMENT.CAPTURE.REFUNDED` / `REVERSED` → `refundSync` with the **cumulative** refunded amount, read via `GET /v2/checkout/orders/{id}` (sum of COMPLETED refunds), so duplicate or out-of-order events are no-ops.

   **Verification** is the postback `POST /v1/notifications/verify-webhook-signature`:
   - It takes the 5 `paypal-*` headers + the stored `webhook_id`.
   - The **raw body is spliced verbatim** into `webhook_event`, never re-serialized.
   - Anything but `SUCCESS` → 400. Self-verification (CRC32 + cert) is deferred.
5. **Refunds:**
   - The admin full refund calls `refund(orderId)`: GET the order → capture id → `POST /v2/payments/captures/{id}/refund` with `PayPal-Request-Id: refund-<orderId>`.
   - Partial refunds are done in the PayPal dashboard and sync back through the webhook.
6. **Auth:** `POST /v1/oauth2/token` (client_credentials, Basic auth), cached per isolate until 60 s before `expires_in`.
   - **Hosts:** `api-m.sandbox.paypal.com` / `api-m.paypal.com` by store setting `paypal_env` (`sandbox` default).
   - **Credentials:** per-store vault secrets `paypal_client_id`, `paypal_client_secret`, `paypal_webhook_id`, entered in Settings → Payments. Only the platform's `SECRETS_KEK` is a wrangler secret, which is the repo's existing design and allows key rotation without a redeploy.

### 2.2 WELCOME10 → Storepier discount codes (P3)
- **Storage:** settings key `discount_codes`, a JSON array, max 20: `{ code: A-Z0-9 3-20, kind: 'percent'|'fixed', value, firstOrderOnly, active }`. No migration.
- **Owner UI:** an owner card in Settings, built from existing components.
- **Checkout:** a "Discount code" field on the in-app checkout address step.
- **Applied on:** the in-app rails (paypal, lightning, opennode, demo). The amount goes into `discount_cents` (the column already exists) and the PayPal breakdown `discount`.
- **First order only:** the code is refused if that email has any paid order.
- **Rounding:** percent rounds half up on cents.
- **Free shipping over $75 uses the subtotal after the discount, before tax**, which is how Shopify does it ([Shopify: price-based rates use the discounted cart](https://help.shopify.com/en/manual/fulfillment/setup/shipping-rates/troubleshooting)).

### 2.3 Free shipping over $75
It already exists (`shipping/calculator.ts` `freeOverCents`); P3 only feeds it the discounted subtotal.

### 2.4 Tax: no collection at launch
- **Why none:** Stripe Tax is gone with Stripe. GFG has $0 in sales, so it is under every state's economic-nexus threshold, which leaves only physical-presence states.
- **If Shopify was collecting:** Mau's day-1 export step includes checking Shopify Settings → Taxes and duties. If any state shows "Collecting" (e.g. Florida for the Miami address), GFG has a registration, and we add a small per-state fixed-rate setting before cutover. It fits in an F buffer slot (about 20 min).
- **Otherwise:** `tax_cents` = 0 and checkout shows no tax line.

## 3. Rate-limit track
- **R5a:** done (`e95015f`).
- **R5b, R5c, R6-R11:** after 5 Dec. With one live store there are no noisy neighbours to throttle, and the auth, checkout and search limits are already live. R5b's create limits would only constrain GFG's own import, so set GFG to Growth via `setPlan`. R6-R11 are operator screens.
- **After the move:** R5b → R5c → E2 → E3 → T2…

## 4. Rounds (about 20-25 min active + about 15 min milestone; migration rounds +5)
| Round | Job and files | Acceptance (exact values) |
|---|---|---|
| E1 | As in email-theming-plan.md | As written there |
| G1 | `features/import/shopifyCsv.ts` (+test): RFC-4180 parser, group by Handle, Option1-3 → "V1 / V2", price → cents, grams, SKU, images, SEO, status, untracked/continue → stock 999; dry-run report; one batch per product | GFG-shaped fixture: 12 handles → 12 products, 40 variants, 1 two-option label; re-import updates (0 new rows); a bad price row is rejected with its row number |
| P1 | New `features/payments/paypal.ts` (`createPayPalProvider(db, {clientId, secret, env})`: token cache, createCheckout, capture helper) + `paypal.test.ts`. `features/payments/index.ts` (`PaymentMethod` + 'paypal', `ALL_METHODS`, `OFFERED`, `isMethodAvailable` = `paypal_client_id` && `paypal_client_secret`, `getPaymentProvider` case). `features/payments/provider.ts` (`PAYPAL_CHECKOUT_TTL_SECONDS = 30*60`). `pages/api/checkout.ts` (add 'paypal' to both in-app rail lists + TTL). New `pages/api/webhook/paypal/return.ts`. Tests use `vi.fn<typeof fetch>()` and real `Response`s. | Cart 2 × 4346 + 1 × 2578, US address, free shipping → request `amount.value` "112.70", breakdown `item_total` "112.70", `shipping` "0.00", `discount` "0.00", `tax_total` "0.00", 2 items, `currency_code` "USD", `user_action` "PAY_NOW", `shipping_preference` "SET_PROVIDED_ADDRESS"; redirect = the `payer-action` href; `PayPal-Request-Id` "create-<publicId>". Return with capture COMPLETED "112.70" USD → 1 order, `payment_method` 'paypal', `provider_session_id` = order id, `provider_payment_id` = capture id, `amount_total_cents` 11270. The same return again → still 1 order. Capture "112.69" → 0 orders, 409. Two createCheckout calls → 1 oauth fetch. Sandbox base vs live base selected by `paypal_env`. |
| P2 | `paypal.ts` `verifyWebhook` + `refund`; `pages/api/webhook/[provider].ts` (`METHODS` + 'paypal'); `pages/app/settings/payments.astro` (PayPal card: 3 `SecretField`s + Sandbox/Live select); `features/settings/db.ts` + `post.ts` (`paypal_env`, allow-list) | Verify body contains the raw payload byte-for-byte (fixture with irregular whitespace) and `webhook_id`; FAILURE → 400, 0 rows; APPROVED → 1 capture call; CAPTURE.COMPLETED twice → 1 order and 1 receipt + 1 owner email; REFUNDED with order refunds 5000 + 6270 COMPLETED → `cumulativeRefundedCents` 11270; DENIED → reservation released; admin refund → `POST /v2/payments/captures/CAP1/refund` with `PayPal-Request-Id` "refund-<orderId>"; a staff user can't save PayPal keys |
| P3 | New `features/discounts/codes.ts` (+test); `pages/api/checkout.ts` (apply on in-app rails, into `discount_cents` + PayPal breakdown); `pages/checkout.astro` (code field on the address step); `pages/app/settings.astro` (owner card) | WELCOME10 10% on 11270 → discount 1127, total 10143, shipping 0 (10143 ≥ 7500). On 8000 → discount 800, subtotal 7200 < 7500 → the US standard rate applies. Second paid order by the same email → refused "This code is for first orders only". Lower-case "welcome10" accepted. Inactive code refused. Breakdown sums to `amount.value` in every case. |
| G2 | Import runner on /op tools (dry run → apply), image copy allow-listed to `cdn.shopify.com` ≤ 5 MB, collections from `/collections.json` + `/collections/<h>/products.json` | A non-Shopify host is refused; re-apply is idempotent; 5 collections linked from mocked JSON |
| G3 | Blog import from Atom (title, slug, date, excerpt, body → rich-text section, cover image) | 21 entries → 21 posts; idempotent; `<script>` stripped |
| G4 | Migration 0015 `redirects` + Shopify rules + CSV upload, applied only when the route would 404 | Each rule exact; an explicit row beats a rule; a live route is never redirected; a→a rejected; `?variant=` kept |
| G5 | Owner-only `head_code` (≤ 20 KB, storefront only) + a `purchase` event once per order | Exact payload; staff refused; not on /app; no double fire |
| T1 | Theme picker posts `theme_id`; hide the Fork; provisioning writes a live install | As in free-themes-audit.md |
| G6 | Custom-domain routes in the rendered config (`workers_dev` kept), www → apex 301, rollup skips without CF analytics secrets, `docs/launch-checklist.md` | Config snapshot; 301 keeps path + query; rollup with no secrets → 'skipped', 0 fetches |
| F1-F3 | Fix rounds (only if needed) | — |

## 5. Theme decision: Essentials (not Market)
- **The current site isn't a dense catalog.** GFG's Shopify home is lifestyle-led: hero, category tiles, two rows of 4, a benefits row and a newsletter block, with only 12 products. Market is a dense 5-across table look for large catalogs.
- **Market wouldn't show on most pages.** Per the audit, category and search pages wouldn't use Market's grid, and Market needs T4/T7 first.
- **Essentials is the only packaged theme.** It's the one with sections and the email mapping.
- **At launch:** Essentials recoloured, with hero + Best Sellers + New Arrivals grids + rich-text benefits.
- **Until T2:** no category-tile or newsletter section (the popup covers signups).

## 6. CPU check on Workers Free (28 Nov, repeated 3 Dec)
**Method:**
- After the staging deploy and the real import, send **50 requests each** to home, a category, a product, `/cart`, the checkout address + shipping steps (POST), the PayPal create (sandbox), an order page and `/sitemap.xml`.
- Let the cron run for 1 h.
- In Workers → Observability (enabled in `wrangler.jsonc`), query CPU time **p50 / p99 per path**, plus the count of `exceededCpu` outcomes and error **1102**.

**Go Paid ($5/mo) if any of these is true:**
- any `exceededCpu` / 1102 on any request or cron run
- **p99 > 8 ms** on any path (80% of the 10 ms Free limit)
- **p50 > 5 ms** on product, cart or checkout

**Otherwise** stay on Free and re-check on 3 Dec under real traffic. A near miss (p99 6-8 ms) gets an F-round to trim the hot path first.

## 7. Day-by-day (minutes; details in the sheet tab)
| Day | Date | Claude rounds | Mau manual | Minutes |
|---|---|---|---|---|
| 1 | Wed 25 Nov | R5a (done), E1, G1, P1 | Shopify + Judge.me exports, tax-settings check | 201 |
| 2 | Thu 26 Nov | P2, P3 | PayPal REST apps (sandbox + live), DNS to Cloudflare | 150 |
| 3 | Fri 27 Nov | G2, G3, G4 | — | 130 |
| 4 | Sat 28 Nov | G5, T1, G6 | Staging deploy + wrangler secrets, CPU measurement | 235 |
| 5 | Sun 29 Nov | F1 | Import + store setup (WELCOME10 in Settings) | 190 |
| 6 | Mon 30 Nov | F2 | PayPal sandbox tests + sandbox webhook, Resend | 125 |
| 7 | Tue 1 Dec | — | PayPal live keys + small live order/refund, head code, QA | 140 |
| 8 | Wed 2 Dec | F3 | Go/no-go | 55 |
| 9 | Thu 3 Dec | — | Cutover, live PayPal webhook, smoke test, Search Console | 130 |
| 10 | Fri 4 Dec | Fix if needed | Monitor, cancel apps | 60 |
| 11 | Sat 5 Dec | — | Shopify ends | 10 |
| **Total** | | **626 min of rounds** (R5a done + 11 build + 4 buffer slots) | **800 min manual** | **1,426** |

At most 3 new rounds a day (day 1's R5a is already done).

## 8. Cutover checklist (Mau's manual steps)
**Now (25 Nov):**
1. Shopify → export all products as CSV.
2. Copy the 7 pages + 4 policies; take screenshots.
3. Note the WELCOME10 rules, shipping rules and the supplier app.
4. **Settings → Taxes and duties: is any state "Collecting"?**
5. Judge.me → export the reviews CSV.

**PayPal (26 Nov):**
6. developer.paypal.com → log in with GFG's PayPal **Business** account. If it's Personal, upgrade it to Business first (free).
7. Apps & Credentials → **Sandbox**: create REST app "Storepier GFG" → client ID + secret; note the sandbox buyer test account.
8. **Live**: create the same app → client ID + secret.
9. Don't create webhooks yet; they need the Storepier URLs.

**DNS (26 Nov):**
10. Spaceship → DNSSEC off.
11. Cloudflare → add gofitnessgear.com (Free), check the records (A + www DNS only, MX, SPF, Google TXT).
12. Switch the nameservers.

**Staging (28 Nov):**
13. `provision-cf.sh`. **Wrangler secrets (platform only):** `SECRETS_KEK`, `AUTH_SECRET`, `BREVO_API_KEY` (+ sender), `CACHE_PURGE_SECRET`, `PLATFORM_ADMINS`. PayPal keys are NOT wrangler secrets; they go in the store's Settings → Payments, encrypted under `SECRETS_KEK`.
14. /op → create `gofitnessgear` (Growth). Test sign-ins.
15. Run the CPU measurement (section 6).

**Setup (29-30 Nov):**
16. Import products + blog; set the theme, menus, footer, 8 pages, US shipping free over $75.
17. Settings → Discount codes → WELCOME10, 10%, first order only. Popup shows WELCOME10.
18. Settings → Payments → PayPal: sandbox client ID + secret, mode **Sandbox**.
19. PayPal sandbox app → Add webhook `https://<worker>.workers.dev/hooks/gofitnessgear/paypal` with events CHECKOUT.ORDER.APPROVED, PAYMENT.CAPTURE.COMPLETED, PAYMENT.CAPTURE.DENIED, PAYMENT.CAPTURE.REFUNDED, PAYMENT.CAPTURE.REVERSED → paste its **Webhook ID** into Settings.
20. Sandbox tests:
    - order with WELCOME10 paid by the sandbox PayPal buyer
    - order paid by guest card
    - cancel on PayPal → back to checkout
    - admin full refund
    - partial refund in the sandbox dashboard → order shows it
21. Resend domain + provider + from support@ + notify-to Mau.

**Live keys and QA (1 Dec):**
22. Settings → PayPal **live** client ID + secret, mode **Live**.
23. Make a $1-2 live order on workers.dev and refund it from admin. The capture on return records it, so no webhook is needed yet.
24. Paste the head code (Google tag, Pinterest).
25. Freeze content and pause the blog routine on Shopify.
26. Full QA.

**Cutover (Thu 3 Dec):**
27. Deploy with the custom domains; /op hostname = gofitnessgear.com; SSL OK.
28. PayPal **live** app → Add webhook `https://gofitnessgear.com/hooks/paypal` (5 events) → paste its Webhook ID.
29. Smoke test:
    - live PayPal order + refund
    - themed emails from support@
    - 20 redirects
    - sitemap
    - pixels
    - re-read CPU p99
30. Search Console → sitemap.

**After (4-5 Dec):**
31. Monitor.
32. Cancel Shopify apps; keep the PayPal account (the same account now serves Storepier).
33. For PayPal Seller Protection, add each order's tracking number in PayPal (Activity → Add tracking) until the tracking-sync round exists.
34. Let the Shopify plan lapse.

**Rollback until 5 Dec:** remove the Worker custom domains and restore A @ 23.227.38.65 and CNAME www shops.myshopify.com (DNS only).

## 9. Decisions and checks only Mau can do
1. **Tax:** only a fact check, not a design choice. If Shopify shows any state as "Collecting", tell me the state and rate; otherwise launch with no tax.
2. **PayPal account type and country:** it must be a Business account. Check in sandbox/live whether guest card payments appear on the PayPal page. If they don't, card-only buyers can't pay until Advanced card fields (post-move).

Decided by Mau (25 Nov):
- Workers Free, with the threshold above.
- PayPal as the only GFG rail.
- No product feeds.

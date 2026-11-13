# Morning test (Windows, PowerShell)

Local only. Do not deploy. Do not point this at a real Cloudflare, Shopify, PayPal, PayMongo, or Xendit account.

Each block is one command. Run them from the repo folder. `*.localhost` names resolve to this PC on current Windows.

## 1. Get the branch

```powershell
cd C:\path\to\tulid-multistore
```

```powershell
git --no-pager status
```

```powershell
git --no-pager checkout platform
```

```powershell
git --no-pager pull origin platform
```

```powershell
git --no-pager log -8 --oneline
```

## 2. Install and seed

Node 22 is required (see `.nvmrc`).

```powershell
node -v
```

```powershell
npm install
```

Create `.dev.vars` in the repo root if it is not there. These values are local fixtures, not production secrets.

```powershell
@'
BENCH_ENABLED=1
AUTH_SECRET=local-dev-auth-secret-not-a-real-credential-32b
SECRETS_KEK=local-dev-kek-not-a-real-credential-32bytes
ENABLE_DEMO_RAIL=1
'@ | Set-Content -Encoding utf8 .dev.vars
```

```powershell
node tools/seed-tenants.mjs
```

## 3. Run the dev server

Leave this window open.

```powershell
npm run dev -- --host 127.0.0.1 --port 8787
```

Stores (open in a browser):

- Alpha (Essentials): http://alpha.localhost:8787/
- Beta (Essentials fork): http://beta.localhost:8787/
- Gamma: http://gamma.localhost:8787/
- Delta (seeded demo catalog, test payments on): http://delta.localhost:8787/
- Platform dashboard (mock provisioner, not a shop): http://platform.localhost:8787/platform

Alpha and beta should show different home sections and colours. Delta should show Delta Canvas Tote and must not show Alpha Anvil. Alpha must not show the delta tote.

## 4. Admin sign-in (magic link, no email)

In a second PowerShell window:

```powershell
cd C:\path\to\tulid-multistore
```

```powershell
$r = Invoke-RestMethod -Method Post -Uri http://delta.localhost:8787/api/dev-auth -ContentType 'application/x-www-form-urlencoded' -Body 'action=invite&email=owner@delta.test&role=owner'
```

```powershell
Start-Process $r.url
```

On the page, click Accept invitation. You land in the delta admin. Repeat with `alpha.localhost` and `owner@alpha.test` when you want the alpha admin. A link for one host does not sign you in on another.

Captured owner-order mail (nothing is sent):

```powershell
Invoke-RestMethod http://delta.localhost:8787/api/dev-mail
```

## 5. Click-through

1. Theme (alpha and beta, as owner). Admin → Theme. New draft from live theme. Change a colour and a hero heading. Save draft. Preview opens the store with an amber "Draft preview" banner. Open the same preview URL in a private window: no banner, live theme only. Save and publish. The store home shows the new colour without a restart.
2. Shop links. On a product page, Back to shop goes to `/products`, not `/`.
3. Create a store. Stop the dev server first (it locks the local databases), then:

```powershell
node --experimental-strip-types scripts/add-store.mjs --slug north --name "North Store" --owner owner@north.test --hostname north.localhost --theme essentials --seed
```

Start the dev server again. http://north.localhost:8787/ should show North Store goods and not Delta's or Alpha's. The printed invite is the owner link (port 8787). The platform form at http://platform.localhost:8787/platform records a mock job and does not serve a new host by itself.

4. Importer dry-run (no network):

```powershell
node --experimental-strip-types scripts/import-shopify.mjs --store delta --dir test/fixtures --dry-run
```

Expect products 2, active 1, images copied 1, remote images skipped 1, pages 1, articles 1, redirects 2, review rows 3, imported 2, skipped 1, `adminCalled` false. Optional commit (writes into delta):

```powershell
node --experimental-strip-types scripts/import-shopify.mjs --store delta --dir test/fixtures --commit
```

Then http://delta.localhost:8787/products/old-tote should redirect to the fake tote.

5. Pay a mocked order on delta (test mode is already on there). Add Delta Canvas Tote to the cart, choose PayPal (test), fill the address (or use the prefilled one), place the order, and on the sandbox page click Complete test payment. You should land on one order. Clicking the button again must not create a second order. Repeat with PayMongo (test) and Xendit (test). For GCash and bank, place the order, upload a PNG receipt, then in Admin → Payments click Approve once. A second approve says it was already paid. Alpha's cart should not offer these five rails until you enable them under Admin → Payment rails.
6. Orders. Admin → Orders lists the paid orders. Open one. Mark fulfilled (carrier and tracking can be blank). Mark unfulfilled puts it back. Export CSV and Export XLSX download a supplier file of paid lines (`/admin/orders/supplier.csv` and `supplier.xlsx`). The column map is the store setting `supplier_columns` (JSON). With no map the headers are Order, Email, SKU, Name, Qty, Line total, Status.

7. Owner mail. After a new paid order on delta, this should list a message to `owner@delta.test` and must not send mail:

```powershell
Invoke-RestMethod http://delta.localhost:8787/api/dev-mail
```

## 6. UI click-through (storepier)

Do this after section 5, on the same dev server. The admin wordmark is storepier. PayMongo stays in test mode. Do not set live keys.

```powershell
cd C:\path\to\tulid-multistore
```

```powershell
git --no-pager log -5 --oneline
```

Sign in as each store owner. One command per store, then open the printed URL and click Accept invitation.

```powershell
$r = Invoke-RestMethod -Method Post -Uri http://alpha.localhost:8787/api/dev-auth -ContentType 'application/x-www-form-urlencoded' -Body 'action=invite&email=owner@alpha.test&role=owner'
```

```powershell
Start-Process $r.url
```

```powershell
$r = Invoke-RestMethod -Method Post -Uri http://beta.localhost:8787/api/dev-auth -ContentType 'application/x-www-form-urlencoded' -Body 'action=invite&email=owner@beta.test&role=owner'
```

```powershell
Start-Process $r.url
```

```powershell
$r = Invoke-RestMethod -Method Post -Uri http://delta.localhost:8787/api/dev-auth -ContentType 'application/x-www-form-urlencoded' -Body 'action=invite&email=owner@delta.test&role=owner'
```

```powershell
Start-Process $r.url
```

Alpha (http://alpha.localhost:8787):

1. Open `/`. Check the home hero, header, and footer.
2. Open a product, then the cart.
3. Admin → Home (`/admin`). Read Needs attention and the setup card.
4. Admin → Orders. Open one order if the list has one.
5. Admin → Products. Open Edit on one product.
6. Admin → Theme. Open a draft with Customize if a draft exists.
7. Admin → Payments. Stay on Payment methods. Alpha should not offer PayPal, GCash, bank, PayMongo, or Xendit until those switches are on.

Beta (http://beta.localhost:8787):

1. Open `/` and confirm the home is not a copy of alpha.
2. Repeat Admin → Home, Orders, Products, Theme, and Payments. The sidebar brand is storepier on this host too.

Delta (http://delta.localhost:8787):

1. Open `/` and confirm you see Delta Canvas Tote and not Alpha Anvil.
2. Open the tote, add it to the cart, and open `/cart`.
3. On the cart, the payment list is grouped (e-wallets, card, other online payments, transfer, crypto, development). A line at the top says test mode.
4. Choose PayPal and place the order. On the sandbox page click Complete test payment once. A second click must not create a second order.
5. Choose GCash transfer, place the order, and on the transfer page upload a small PNG. Then Admin → Payments → Transfers to review → Approve and create order. Approve the same transfer again and read "That transfer was already paid."
6. Admin → Orders. Open the paid order. Mark as fulfilled, then mark it unfulfilled.
7. Admin → Orders → Export → Supplier file (CSV). Then open Admin → Supplier export, save a 3-column map, download CSV, and confirm the header row matches. Reset to default.
8. Admin → Home. The recent orders table should include the order you just paid.

Platform (http://platform.localhost:8787/platform):

1. Sign in with an email that is not in PLATFORM_ADMINS. You get a member session.
2. The page title is Your stores. You do not see the D1 counter or another store's row.
3. Create a store. The owner email is your own. The hostname is the slug plus `.storepier.app`. The form does not ask a member for hostname, owner email, or a D1 count. After it saves, the store appears under Your stores.

## 7. QA fix click-through

Same server as section 6. Widths to check: 390, 768, 1024, and 1440.

```powershell
cd C:\path\to\tulid-multistore
```

```powershell
git --no-pager log -8 --oneline
```

1. Alpha home (`http://alpha.localhost:8787/`). You should see an announcement bar, a Shop all or merchant menu, a promise strip, a collections row, an about band, and footer columns. The heading font is Fraunces (self-hosted, not a Google CSS link).
2. Admin → Theme on alpha. Open Customize on a draft. The editor has Brand, Home page, and Theme. The preview frame should load the store, not "refused to connect".
3. Admin → Payments on delta. Payment methods is grouped (test payments, PayMongo, PayPal, Xendit, transfers). Transfers to review opens `?tab=review` and shows the receipt beside the list when one exists.
4. On delta Admin → Payments, put `sk_live_abcdef123456` in the test webhook secret and save. The page must reject it and the secret must stay the old value. Repeat from Admin → Settings on a secret field.
5. Delta Admin → Home should not say that only Demo can take orders while PayPal or PayMongo is on.
6. Admin → Orders and Admin → Products at 768 and 1024 should not scroll sideways. The list is cards up to 1024.
7. The Payments, Orders, and Products section links use the current page, not a selected tab on a link.
8. At 390, header and admin controls are at least 44px. Admin → Supplier export: Show preview becomes Hide preview and the table appears. A second click hides it again.
9. With cash on delivery off, a crafted cart post of `method=cod` must come back to the cart with an error. It must not continue as PayPal.
10. At 390, `/admin/orders` does not scroll sideways. Each payment filter is on its own row. `/admin/orders/supplier` column header inputs are full width and at least 44px. Order checkboxes, payment switches, the webhook secret, CSV/XLSX, and View store / Delete are at least 44px. Dashboard View all is at least 44px. The same 44px target applies on every admin screen, including shipping, stock, customers, pages, navigation, media, users, new product and order detail. From 1024 through 1440, including 1100 and 1101, Home, Orders, Products and Settings do not scroll sideways. On Home, Recent orders stays visible below 1024. A narrow card hides Fulfilment so Order, Customer, Payment and Total stay inside the card. The sign-in email field and the verify page's Back to sign in link are at least 44px tall.
11. Theme → Brand: the announcement and each promise have a show toggle, the text, and an optional link. Defaults: announcement "Free shipping on larger orders"; promises "30-day / returns on unused items", "2–4 days / delivery within the country", "Secure / card checkout". Turning a toggle off hides that piece on the storefront. A link, when filled in, makes that piece clickable.
12. Theme → Brand shows a contrast line under brand, link, and text colours, four font-pair cards, and Sharp / Soft / Round. Changing a colour updates the line before you save. Choosing Round sets the preview corner radius before you save. Choosing Manrope sets the preview heading and body to Manrope before you save.
13. Orders: Today, Last 7 days, Last 30 days and a From/To range stay in the URL and combine with the payment filters. Open an order at 1440: items, fulfilment, payment and the timeline are on the left; customer, address, notes and tags are on the right. Below 1024 they stack, timeline still under the items. Export opens a dialog: current page, all, selected or filtered; CSV or Excel; one file, a zip per supplier, or one sheet per supplier. A product with no supplier lands in Unassigned.
14. Payments: turn on Cash on delivery and set a PHP delivery fee. Checkout shows "Cash on delivery: pay the rider in cash" and the fee. Placing the order creates a pending order and emails the order number, the total including the fee, and pay-on-delivery. The order page has Mark as paid. With cash on delivery off, a crafted `method=cod` still returns to the cart and does not become PayPal.
15. Settings → Policies (also in the footer nav as Policies). Privacy, terms, refund and shipping start from a template that names the store and the contact email. Save publishes one. The storefront footer links only the policies that have text and are published.

## Bank transfer: remaining

What landed in bbc8ac2: Admin → Payments has Bank transfer / e-wallet, four account rows (bank or wallet name, account name, number, optional QR file), and instructions. The method id is `transfer`, separate from the old test-mode `bank` rail. Checkout shows the accounts, a copy-number button, the QR, and an optional reference, then creates a pending order and emails the customer the accounts and the order link. Sending a reference or a proof file (JPEG, PNG, WebP, PDF, 5 MB) sets `transfer_review` to `awaiting` and the page says Awaiting payment verification. The store email goes to emailNotifyTo or emailFrom, and the local stub logs it. Proof is stored under `transfer-proof/` and opened only from the admin order page. Mark as paid and Reject proof are on that page. Reject clears the file and the customer page says to upload again.

Before trying it, run `npm run db:migrate` so `0047_bank_transfer.sql` adds `transfer_reference`, `transfer_proof_key`, and `transfer_review`. That migration was not applied in the session that added it.

Still to do:
- Reject proof does not email the customer. They only see the request when they open the order link.
- A second store email can go out if the reference is sent at checkout and the proof is uploaded later. The idempotency key changes with the reference and the proof URL.
- Accounts are four fixed rows, not an add-or-remove list.
- The customer email prints the QR as a storage key or URL. The pages show the image. Embed the QR in the email.
- `/pay/transfer-qr?n=` serves a saved QR to anyone who knows the account number. Proof files are admin-only. Decide whether the QR route should be tighter.
- Copy number has no fallback when the clipboard is blocked.
- The database status stays `pending`. The awaiting and rejected words are display-only. Confirm that is what the orders list should show.
- No browser pass yet: turn the method on, place the order, copy a number, upload a PDF and an oversize file, mark paid, and reject proof.

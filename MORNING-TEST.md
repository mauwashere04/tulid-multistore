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

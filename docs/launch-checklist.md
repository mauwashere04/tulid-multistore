# Go Fitness Gear launch checklist

Cutover is **Thu 3 Dec**. After it, gofitnessgear.com (no www) is the store's address, and www.gofitnessgear.com
redirects to it. Work through the steps in order. Each code block names the shell to run it in.

Never paste secrets, ids or client emails into this file. The `<angle brackets>` are placeholders.

## Before (now to 26 Nov)

1. Shopify: export all products as CSV.
2. Copy the 7 pages and 4 policies, and take screenshots.
3. Write down the WELCOME10 rules, the shipping rules and the supplier app.
4. Shopify → Settings → Taxes and duties: check whether any state says "Collecting". If one does, note the state and rate.
5. Judge.me: export the reviews CSV.

## PayPal (26 Nov)

6. GFG's PayPal account must be a **Business** account before you can use live credentials. If it is Personal,
   upgrade it to Business first. The upgrade is free.
7. developer.paypal.com → log in with that Business account.
8. Apps & Credentials → **Sandbox**: create a REST app called "Storepier GFG". Note the client ID, the secret and
   the sandbox buyer test account.
9. **Live**: create the same app and note its client ID and secret.
10. Don't create webhooks yet. They need the Storepier URLs.

## DNS (26 Nov)

11. Spaceship → turn DNSSEC off.
12. Cloudflare → add gofitnessgear.com on the Free plan. Check that the records came across: A and www (DNS only),
    MX, SPF and the Google TXT.
13. Switch the nameservers at Spaceship to Cloudflare's.

## Staging (28 Nov)

14. Create the platform. Git Bash:

    ```bash
    bash scripts/provision-cf.sh <worker-name> --operator <emails>
    ```

    The platform's Wrangler secrets are `SECRETS_KEK`, `AUTH_SECRET`, `BREVO_API_KEY` (plus the sender) and
    `CACHE_PURGE_SECRET`. PayPal keys are **not** Wrangler secrets. They go in the store's Settings → Payments.

15. Optional: usage analytics. Add these two secrets only if you want the daily usage rollup. Create a Cloudflare
    API token with **Account Analytics: Read** first. If you leave them unset, the rollup logs
    `usage_rollup_skipped` once and skips. Nothing else breaks. PowerShell:

    ```powershell
    npx wrangler secret put CF_ACCOUNT_ID
    ```

    ```powershell
    npx wrangler secret put CF_ANALYTICS_TOKEN
    ```

16. /op → create the store `gofitnessgear` (Growth) with the hostname **gofitnessgear.com** only. Don't add www.
    It needs no row, because it redirects to the apex by itself. Test the sign-ins.
17. Run the CPU measurement (section 6 of the migration plan).

## Setup (29-30 Nov)

18. Import the products and the blog. Set the theme, menus, footer and the 8 pages, plus free US shipping over $75.
19. Settings → Discount codes: WELCOME10, 10%, first order only. The popup shows WELCOME10.
20. Settings → Payments → PayPal: paste the sandbox client ID and secret, and set mode to **Sandbox**.
21. PayPal sandbox app → add a webhook to `https://<worker>.workers.dev/hooks/gofitnessgear/paypal` with the events
    CHECKOUT.ORDER.APPROVED, PAYMENT.CAPTURE.COMPLETED, PAYMENT.CAPTURE.DENIED, PAYMENT.CAPTURE.REFUNDED and
    PAYMENT.CAPTURE.REVERSED. Paste its **Webhook ID** into Settings.
22. Sandbox tests:
    - an order with WELCOME10, paid by the sandbox PayPal buyer
    - an order paid by guest card
    - cancel on PayPal, which should go back to checkout
    - a full refund from the admin
    - a partial refund in the sandbox dashboard, which the order should show
23. Set up Resend: the domain, the provider, the from address support@, and notify-to Mau.

## Live keys and QA (1 Dec)

24. Settings → PayPal: paste the **live** client ID and secret, and set mode to **Live**.
25. Make a $1-2 live order on workers.dev and refund it from the admin. The capture on return records it, so no
    webhook is needed yet.
26. Paste the head code (Google tag, Pinterest).
27. Freeze content and pause the blog routine on Shopify.
28. Do a full QA pass.

## Cutover (Thu 3 Dec)

Do steps 29-33 in this order.

29. Cloudflare DNS for gofitnessgear.com: **delete** `A @ 23.227.38.65` and `CNAME www shops.myshopify.com`.
    Cloudflare won't attach a Worker custom domain to a hostname that already has a record.
30. Render the config with both custom domains. Use Git Bash, because PowerShell 5.1's `>` writes a different file
    encoding:

    ```bash
    bash scripts/provision-cf.sh <worker-name> --render-only --base-origin <workers.dev origin> --operator <emails> --custom-domain gofitnessgear.com --custom-domain www.gofitnessgear.com > wrangler.jsonc
    ```

    The output is the normal config plus a `"routes"` block for the two hostnames. workers.dev stays on. If you
    have run the script for this Worker before, the real database and KV ids are read from
    `.instances/<worker-name>.env`.

31. Deploy. PowerShell:

    ```powershell
    npm run deploy
    ```

32. Put the committed placeholder config back. Git Bash:

    ```bash
    git checkout wrangler.jsonc
    ```

33. Check that https://gofitnessgear.com loads with a valid certificate. Then check the www redirect. Git Bash:

    ```bash
    curl -sI "https://www.gofitnessgear.com/products?x=1"
    ```

    You should see `301` and `location: https://gofitnessgear.com/products?x=1`.

34. PayPal **live** app → add a webhook to `https://gofitnessgear.com/hooks/paypal` with the same 5 events. Paste its
    Webhook ID into Settings.
35. Smoke test:
    - a live PayPal order and refund
    - themed emails from support@
    - the 20 redirects
    - the sitemap
    - the pixels
    - re-read the CPU p99
36. Search Console: submit the sitemap.

## After (4-5 Dec)

37. Monitor.
38. Cancel the Shopify apps. Keep the PayPal account, because the same account now serves Storepier.
39. For PayPal Seller Protection, add each order's tracking number in PayPal (Activity → Add tracking) until the
    tracking-sync round exists.
40. Let the Shopify plan lapse.

## Rollback (until 5 Dec)

1. Cloudflare → Workers → the Worker → Domains: remove the custom domains gofitnessgear.com and
   www.gofitnessgear.com.
2. Cloudflare DNS: add back `A @ 23.227.38.65` and `CNAME www shops.myshopify.com`, both **DNS only** (grey cloud).

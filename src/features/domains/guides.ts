/** Same sentences as docs/custom-domains.md, which holds them without markers. Strings may carry `code` and **bold** markers. Rendered on /op/tools/domains. */

export const DEVELOPER_CUSTOM_DOMAIN = [
  'Open the **Cloudflare dashboard**.',
  'Go to **Workers & Pages**, then the `storepier` Worker.',
  'Open **Settings**, then **Domains & Routes**.',
  'Choose **Add**, then **Custom domain**.',
  'Type the hostname. It must be in a zone on the same Cloudflare account.',
  'Choose **Add domain**.',
  'In `/op`, open the store, then **Domains**. Choose **Add domain**, then **Check**.',
];

export const DEVELOPER_ROUTE = [
  'Open the **Cloudflare dashboard**, then the domain.',
  'Open **Workers Routes**, then **Add route**.',
  'Set **Route** to the hostname plus `/*` (for example `shop.example.com/*`).',
  'Set **Worker** to `storepier`, then **Save**.',
  'Keep a proxied DNS record for the hostname. An originless AAAA record with content `100::` works.',
];

export const DEPLOY_NOTE =
  'Deploys render `wrangler.jsonc` from the template, which drops dashboard-added custom domains. A developer who deploys with the template must re-add the domain, or put it in the config with `scripts/provision-cf.sh --custom-domain`. Verify that a dashboard route or custom domain is still there after your first deploy.';

export const HOW_TO_ENABLE = [
  'Put a domain on Cloudflare (Free plan).',
  'Open **SSL/TLS**, then **Custom Hostnames**, and enable **Cloudflare for SaaS**.',
  'Open **DNS** and add an `AAAA` record: name `fallback`, content `100::`, **Proxied**.',
  'Open **DNS** and add a `CNAME` record: name `stores`, target `fallback.<domain>`, **Proxied**.',
  'Open **SSL/TLS**, then **Custom Hostnames**, then **Fallback Origin**. Set `fallback.<domain>`, choose **Add Fallback Origin**, and wait for **Active**.',
  'Open **Workers Routes** and add a route: Route `*/*`, Worker `storepier`.',
  'Open **My Profile**, then **API Tokens**, then **Create Token**, then **Custom token**. Permission: **Zone**, **SSL and Certificates**, **Edit**. Zone resources: **Include**, **Specific zone**, your domain.',
  'Open **Overview**, then **API**, and copy the **Zone ID**.',
  'Set the three Worker secrets with `wrangler secret put <NAME> --name storepier`: `SAAS_ZONE_ID` (the Zone ID), `SAAS_CNAME_TARGET` (`stores.<domain>`), `CF_SAAS_API_TOKEN` (the token). Names only; do not put the values in a file.',
  'Open `/op`, then **Tools**, then **Domains**, and switch on **Owner self-serve domains**.',
];

export const PRICING_AS_OF =
  'As of 2026-12-06, Cloudflare for SaaS is available on the Free plan: **100 custom hostnames** included, then **$0.10** per extra hostname per month, max 50,000. Apex proxying and BYOIP are an **Enterprise add-on**, so a bare domain such as `shop.com` cannot be pointed with a CNAME. Owners use `www` or another subdomain, and set a redirect from the bare domain at their registrar. A hostname is ready only when status is `active` and ssl status is `active`. Never create a custom hostname equal to the zone name.';

export const PLAN_URL = 'https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/';
export const SETUP_URL = 'https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/getting-started/';

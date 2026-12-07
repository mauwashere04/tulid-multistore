# Custom domains

A store can be reached on a hostname the developer attaches in their own Cloudflare account, or on a hostname the owner connects from the store admin. Developer mode works with no platform domain. Owner self-serve stays unavailable until the platform domain settings below are set and the operator turns it on.

## Developer mode: Workers Custom Domain

1. Open the Cloudflare dashboard.
2. Go to Workers & Pages, then the storepier Worker.
3. Open Settings, then Domains & Routes.
4. Choose Add, then Custom domain.
5. Type the hostname. It must be in a zone on the same Cloudflare account.
6. Choose Add domain.
7. In /op, open the store, then Domains. Choose Add domain, then Check.

## Developer mode: Worker route

1. Open the Cloudflare dashboard, then the domain.
2. Open Workers Routes, then Add route.
3. Set Route to the hostname plus /* (for example shop.example.com/*).
4. Set Worker to storepier, then Save.
5. Keep a proxied DNS record for the hostname. An originless AAAA record with content 100:: works.

Deploys render wrangler.jsonc from the template, which drops dashboard-added custom domains. A developer who deploys with the template must re-add the domain, or put it in the config with scripts/provision-cf.sh --custom-domain. Verify that a dashboard route or custom domain is still there after your first deploy.

## How to turn on owner self-serve

1. Put a domain on Cloudflare (Free plan).
2. Open SSL/TLS, then Custom Hostnames, and enable Cloudflare for SaaS.
3. Open DNS and add an AAAA record: name fallback, content 100::, Proxied.
4. Open DNS and add a CNAME record: name stores, target fallback.<domain>, Proxied.
5. Open SSL/TLS, then Custom Hostnames, then Fallback Origin. Set fallback.<domain>, choose Add Fallback Origin, and wait for Active.
6. Open Workers Routes and add a route: Route */*, Worker storepier.
7. Open My Profile, then API Tokens, then Create Token, then Custom token. Permission: Zone, SSL and Certificates, Edit. Zone resources: Include, Specific zone, your domain.
8. Open Overview, then API, and copy the Zone ID.
9. Set the three Worker secrets with wrangler secret put <NAME> --name storepier: SAAS_ZONE_ID (the Zone ID), SAAS_CNAME_TARGET (stores.<domain>), CF_SAAS_API_TOKEN (the token). Names only; do not put the values in a file.
10. Open /op, then Tools, then Domains, and switch on Owner self-serve domains.

As of 2026-12-06, Cloudflare for SaaS is available on the Free plan: 100 custom hostnames included, then $0.10 per extra hostname per month, max 50,000. Apex proxying and BYOIP are an Enterprise add-on, so a bare domain such as shop.com cannot be pointed with a CNAME. Owners use www or another subdomain, and set a redirect from the bare domain at their registrar. A hostname is ready only when status is active and ssl status is active. Never create a custom hostname equal to the zone name.

- Plans: https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/
- Setup: https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/getting-started/

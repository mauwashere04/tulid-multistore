// Sign in to a LOCAL store's admin and save the session cookie to .spike/admin-cookie.txt, for tools/smoke.mjs.
//
// Admins have no password: they sign in with a single-use link. This issues an owner invitation for the store (the same
// Node signer scripts/add-store.mjs uses, row written into the local pooled database), accepts it at /app/verify, and
// keeps the admin_session cookie. The seeded stores already have the first-run wizard done (setup_complete), so there is
// nothing else to set up.
//
// Usage: node tools/setup-store.mjs [baseUrl] [host] [slug]
//   baseUrl  where the dev server listens (default http://127.0.0.1:8787)
//   host     the Host header (default alpha.localhost); a store with no hostname uses the platform host, platform.localhost
//   slug     the store's id (default: the first label of the host, which fits alpha.localhost, beta.localhost, ...)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FORM_HEADERS, form, noKeepAlive, req } from './lib/req.mjs';
import { issueInvite } from './lib/links.mjs';

noKeepAlive();
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const host = process.argv[3] ?? 'alpha.localhost';
const slug = process.argv[4] ?? host.split('.')[0];
const hostHeader = host.includes(':') ? host : `${host}:${new URL(base).port || 8787}`;

const email = `owner@${slug}.test`;
const invite = issueInvite({ slug, email, role: 'owner' });
const token = new URL(invite.url).searchParams.get('token');

const res = await req(base, '/app/verify', {
  method: 'POST',
  host: hostHeader,
  headers: FORM_HEADERS(`http://${hostHeader}`),
  body: form({ token }),
});
console.log(`POST /app/verify -> ${res.status} ${res.headers.location ?? ''}`);

const setCookie = res.setCookie.find((c) => c.startsWith('admin_session='));
if (!setCookie) {
  console.error('No admin_session cookie came back. Is the dev server running with this store seeded (node tools/seed-tenants.mjs)?');
  process.exit(1);
}
mkdirSync(join(root, '.spike'), { recursive: true });
writeFileSync(join(root, '.spike', 'admin-cookie.txt'), setCookie.split(';')[0] + '\n');
console.log(`Saved the ${slug} admin session cookie to .spike/admin-cookie.txt (sign-in as ${email}).`);

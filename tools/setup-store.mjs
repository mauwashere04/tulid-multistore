// One-off: finish the first-run setup wizard (POST /admin/setup), then log in (POST /admin/login) and save the
// admin session cookie to .spike/admin-cookie.txt. Without this every storefront page redirects to /admin/setup.
//
// Local-dev quirk: the wizard saves everything, then calls the Workers cache purge API, which does not exist in
// local workerd ("purger.purge is not a function"), so it answers 500 and sets no cookie. The data IS saved, so the
// script logs in afterwards instead of relying on the wizard's auto-login.
//
// Usage: node tools/setup-store.mjs [baseUrl] [host]
//   host   optional Host header (tenant hostname, e.g. alpha.localhost) for the multi-tenant spike.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ADMIN_PASSWORD = 'spike-admin-pass-1'; // local spike only
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = process.argv[2] ?? 'http://localhost:8787';
const host = process.argv[3];

const headers = { 'content-type': 'application/x-www-form-urlencoded', origin: base };
if (host) headers.host = host;

async function post(path, fields) {
  return fetch(base + path, { method: 'POST', headers, redirect: 'manual', body: new URLSearchParams(fields) });
}

const setup = await post('/admin/setup', {
  store_name: 'Spike Shop',
  time_zone: 'UTC',
  admin_password: ADMIN_PASSWORD,
});
console.log(`POST /admin/setup -> ${setup.status} ${setup.headers.get('location') ?? ''}`);

const login = await post('/admin/login', { password: ADMIN_PASSWORD });
console.log(`POST /admin/login -> ${login.status} ${login.headers.get('location') ?? ''}`);

const setCookie = login.headers.getSetCookie().find((c) => c.startsWith('admin_session='));
if (!setCookie) {
  console.error('No admin_session cookie returned from login.');
  process.exit(1);
}
mkdirSync(join(root, '.spike'), { recursive: true });
writeFileSync(join(root, '.spike', 'admin-cookie.txt'), setCookie.split(';')[0] + '\n');
console.log('Saved admin session cookie to .spike/admin-cookie.txt');

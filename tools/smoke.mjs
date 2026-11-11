// Wait for wrangler dev, then load each path once and print status, size and <title>.
// Usage: node tools/smoke.mjs [baseUrl] [--as tenant.localhost] [path ...]
//   default base http://127.0.0.1:8787, default paths  /  /products  /admin
//   --as sets the Host header (tenant hostname) while still connecting to baseUrl.
import { existsSync, readFileSync } from 'node:fs';
import { req, waitForServer } from './lib/req.mjs';

const argv = process.argv.slice(2);
let base = 'http://127.0.0.1:8787';
let host;
const grep = []; // --grep <text>: also report whether each page body contains the text
const paths = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--as') host = argv[++i];
  else if (argv[i] === '--grep') grep.push(argv[++i]);
  else if (argv[i].startsWith('http')) base = argv[i];
  else paths.push(argv[i]);
}
if (paths.length === 0) paths.push('/', '/products', '/admin');

await waitForServer(base);

// Send the saved admin cookie (from tools/setup-store.mjs) when present, so /admin paths can load.
const cookieFile = new URL('../.spike/admin-cookie.txt', import.meta.url);
const cookie = existsSync(cookieFile) ? readFileSync(cookieFile, 'utf8').trim() : '';

for (const p of paths) {
  const r = await req(base, p, { host, headers: cookie ? { cookie } : {} });
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(r.body)?.[1] ?? '(no title)';
  const loc = r.headers.location;
  const found = grep.map((g) => `${JSON.stringify(g)}:${r.body.includes(g) ? 'yes' : 'no'}`).join(' ');
  console.log(`${r.status} ${p}  ${r.ms.toFixed(0)} ms  ${r.body.length} bytes  title="${title}"${loc ? `  -> ${loc}` : ''}${found ? `  ${found}` : ''}`);
}

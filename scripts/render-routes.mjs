// Adds Worker custom-domain routes to a rendered wrangler config, right after `"workers_dev": true,` so workers.dev
// stays on. Used by scripts/provision-cf.sh --custom-domain; no dependencies.
//
//   node scripts/render-routes.mjs <file> <host> [<host>...]   rewrites <file> in place.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const ANCHOR = '  "workers_dev": true,';

/** The config text with a `routes` block of custom domains inserted after the workers_dev line. */
export function withCustomDomains(text, hosts) {
  if (hosts.length === 0) return text;
  for (const host of hosts) {
    if (typeof host !== 'string' || !HOST.test(host)) {
      throw new Error(`Custom domain "${host}": lowercase hostname only, like shop.example.com`);
    }
  }
  const unique = [...new Set(hosts)];

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(eol);
  const at = lines.indexOf(ANCHOR);
  if (at === -1) throw new Error(`No line exactly '${ANCHOR}' in the config: cannot place the routes.`);
  if (text.includes('"routes"')) throw new Error('The config already has "routes": not adding custom domains twice.');

  const block = [
    '  "routes": [',
    ...unique.map((host, i) => `    { "pattern": "${host}", "custom_domain": true }${i < unique.length - 1 ? ',' : ''}`),
    '  ],',
  ];
  lines.splice(at + 1, 0, ...block);
  return lines.join(eol);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [file, ...hosts] = process.argv.slice(2);
    if (!file) throw new Error('usage: node scripts/render-routes.mjs <file> <host> [<host>...]');
    writeFileSync(file, withCustomDomains(readFileSync(file, 'utf8'), hosts));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

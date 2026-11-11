// npm audit -> a compact table (package, severity, how it is pulled in, runtime vs dev/build-only, fix).
//   node tools/audit-table.mjs [--json-out .spike/audit.json]
// Runs `npm audit --json` and `npm ls --omit=dev --all --json` (read-only; npm talks to the npm registry only).
// "production tree" = reachable from "dependencies" in package.json. That is a ceiling for what can reach the
// Worker bundle: wrangler, miniflare, vitest, typescript, tailwind, @astrojs/check are devDependencies and never ship.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (args) => spawnSync(npm, args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, shell: process.platform === 'win32' });

const audit = JSON.parse(run(['audit', '--json']).stdout || '{}');
const tree = JSON.parse(run(['ls', '--omit=dev', '--all', '--json']).stdout || '{}');

const prod = new Set();
(function walk(deps) {
  for (const [name, d] of Object.entries(deps ?? {})) {
    prod.add(name);
    walk(d.dependencies);
  }
})(tree.dependencies);

const rows = Object.values(audit.vulnerabilities ?? {}).map((v) => ({
  name: v.name,
  severity: v.severity,
  direct: v.isDirect,
  inProdTree: prod.has(v.name),
  via: (v.via ?? []).map((x) => (typeof x === 'string' ? x : `${x.source ?? ''}:${x.title ?? ''}`)).slice(0, 3),
  advisories: (v.via ?? []).filter((x) => typeof x !== 'string').map((x) => ({ title: x.title, url: x.url, range: x.range })),
  effects: v.effects ?? [],
  fix: v.fixAvailable === true ? 'npm audit fix' : v.fixAvailable ? `${v.fixAvailable.name}@${v.fixAvailable.version}${v.fixAvailable.isSemVerMajor ? ' (breaking)' : ''}` : 'none',
  range: v.range,
  nodes: v.nodes ?? [],
}));

// Does the package's code end up in the built Worker (dist/server)? A package is "in the bundle" when a marker string
// that only its source contains is found there. Markers are deliberately specific; "no marker known" is reported as
// such rather than guessed. Run after `npm run build`.
const MARKERS = {
  astro: ['AstroError', 'astro:build'],
  'markdown-it': ['smartquotes', 'text_join'],
  devalue: ['DevalueError', 'uneval'],
  zod: ['ZodError', 'ZodType'],
  'js-yaml': ['YAMLException'],
  'smol-toml': ['TomlError'],
  svgo: ['removeScripts'],
  'source-map-js': ['SourceMapGenerator'],
  vite: ['vite/modulepreload-polyfill', '__vite_ssr_import__'],
  'fast-uri': ['fast-uri', 'fastUri'],
  sharp: ['sharp.node', 'require("sharp")', "from 'sharp'", 'from "sharp"'],
  undici: ['UndiciError', 'undici'],
  miniflare: ['MiniflareCoreError', 'Miniflare.dispose'],
  wrangler: ['wrangler.toml', 'workers-sdk'],
  '@cloudflare/vite-plugin': ['cloudflare/vite-plugin'],
  vitest: [],
  '@vitest/mocker': [],
};
const devDeps = Object.keys(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).devDependencies ?? {});
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
const bundleText = [];
const distServer = join(root, 'dist', 'server');
(function read(dir) {
  if (!existsSync(dir)) return;
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) read(p);
    else if (/\.(mjs|js|json)$/.test(n)) bundleText.push(readFileSync(p, 'utf8'));
  }
})(distServer);
const bundle = bundleText.join('\n');
const inBundle = (name) => {
  if (bundleText.length === 0) return 'no build';
  if (devDeps.includes(name) && !prod.has(name)) return 'no (devDependency)';
  const m = MARKERS[name];
  if (!m) return 'unknown';
  return m.some((s) => bundle.includes(s)) ? 'YES' : 'no';
};
for (const r of rows) r.inWorkerBundle = inBundle(r.name);

const order = { critical: 0, high: 1, moderate: 2, low: 3, info: 4 };
rows.sort((a, b) => order[a.severity] - order[b.severity] || a.name.localeCompare(b.name));

console.log(`audit total: ${JSON.stringify(audit.metadata?.vulnerabilities ?? {})}`);
console.log('package | severity | direct | prod tree | in Worker bundle | fix | advisory');
for (const r of rows) {
  console.log(`${r.name} | ${r.severity} | ${r.direct ? 'yes' : 'no'} | ${r.inProdTree ? 'yes' : 'no'} | ${r.inWorkerBundle} | ${r.fix} | ${r.advisories.map((a) => a.title).filter(Boolean).slice(0, 1).join('; ') || r.via.join(', ')}`);
}

const out = process.argv.includes('--json-out') ? process.argv[process.argv.indexOf('--json-out') + 1] : null;
if (out) {
  mkdirSync(join(root, '.spike'), { recursive: true });
  writeFileSync(resolve(root, out), JSON.stringify({ metadata: audit.metadata, rows }, null, 2) + '\n');
}

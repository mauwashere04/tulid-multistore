// Ban check: the legacy single-store D1 binding (`env.DB`) and the pooled binding itself (`env.DB_POOL`) must not be
// used anywhere in src/ outside src/features/tenant/. Every request reads its store's data through tenantDb() (and the
// registry through platformDb()) instead, so a missed conversion cannot silently read the wrong store.
//
//   node tools/check-no-legacy-db.mjs            ban check (exit 1 on any violation not in the allowlist)
//   node tools/check-no-legacy-db.mjs --count    print the legacy-use count per file, tests counted separately
//
// Allowlist: tools/legacy-db-allowlist.json, [{ "file": "src/...", "reason": "one line" }]. Each entry exempts one file.
// Wired into `npm run check` (package.json).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = join(root, 'src');
const EXEMPT_DIR = 'src/features/tenant/';
const EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.astro']);

// Any access path to the legacy binding: env.DB, env?.DB, env['DB'], runtime.env.DB, and destructuring `{ DB } = env`.
const PATTERNS = [
  /\benv\s*\??\.\s*DB\b/g,
  /\benv\s*\[\s*['"]DB['"]\s*\]/g,
  /\{[^{}]*\bDB\b(?!_)[^{}]*\}\s*=\s*[\w.$?]*\benv\b/g,
  /\blocals\.runtime\.env\.DB\b/g,
  // The pooled database. Application code reaches it through tenantDb() / platformDb(), never the binding itself.
  /\benv\s*\??\.\s*DB_POOL\b/g,
  /\benv\s*\[\s*['"]DB_POOL['"]\s*\]/g,
  /\{[^{}]*\bDB_POOL\b[^{}]*\}\s*=\s*[\w.$?]*\benv\b/g,
  /\blocals\.runtime\.env\.DB_POOL\b/g,
];

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (EXTENSIONS.has(p.slice(p.lastIndexOf('.')))) out.push(p);
  }
  return out;
}

/** Drop whole-line and trailing comments so prose that mentions env.DB is not counted. */
function code(line) {
  const t = line.trim();
  if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('<!--') || t.startsWith('{/*')) return '';
  return line.replace(/\s\/\/.*$/, '');
}

function scan(file) {
  const hits = [];
  readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .forEach((line, i) => {
      const c = code(line);
      if (!c) return;
      for (const re of PATTERNS) {
        re.lastIndex = 0;
        if (re.test(c)) {
          hits.push({ line: i + 1, text: line.trim().slice(0, 140) });
          break;
        }
      }
    });
  return hits;
}

const allowPath = join(root, 'tools', 'legacy-db-allowlist.json');
const allow = existsSync(allowPath) ? JSON.parse(readFileSync(allowPath, 'utf8')) : [];
const allowed = new Map(allow.map((a) => [a.file, a.reason]));

const rows = [];
for (const f of walk(srcDir)) {
  const rel = relative(root, f).replaceAll('\\', '/');
  if (rel.startsWith(EXEMPT_DIR)) continue;
  const hits = scan(f);
  if (hits.length) rows.push({ file: rel, test: /\.test\.[a-z]+$/.test(rel), hits });
}

if (process.argv.includes('--count')) {
  const nonTest = rows.filter((r) => !r.test);
  const tests = rows.filter((r) => r.test);
  const n = (rs) => rs.reduce((a, r) => a + r.hits.length, 0);
  for (const r of [...nonTest, ...tests].sort((a, b) => b.hits.length - a.hits.length)) {
    console.log(`${String(r.hits.length).padStart(4)}  ${r.test ? '[test] ' : ''}${r.file}`);
  }
  console.log(`\nnon-test: ${n(nonTest)} line(s) in ${nonTest.length} file(s)`);
  console.log(`test:     ${n(tests)} line(s) in ${tests.length} file(s)`);
  process.exit(0);
}

const violations = rows.filter((r) => !allowed.has(r.file));
const used = rows.filter((r) => allowed.has(r.file));
for (const r of used) console.log(`allowed  ${r.file}  (${allowed.get(r.file)})`);
for (const [file] of allowed) {
  if (!rows.some((r) => r.file === file)) console.log(`note: allowlist entry ${file} no longer needs an exemption; remove it`);
}
if (violations.length === 0) {
  console.log(`check-no-legacy-db: OK (0 legacy env.DB uses outside ${EXEMPT_DIR}${used.length ? `, ${used.length} allowlisted file(s)` : ''})`);
  process.exit(0);
}
console.error('check-no-legacy-db: FAIL. env.DB and env.DB_POOL are banned in src/. Use tenantDb() / platformDb() from src/features/tenant/context.ts.');
for (const v of violations) for (const h of v.hits) console.error(`  ${v.file}:${h.line}  ${h.text}`);
process.exit(1);

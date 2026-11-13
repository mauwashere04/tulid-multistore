// Scratch switch for the "two themes compiled into one Worker" bundle measurement (M1 phase 6).
//   node tools/swap-themes.mjs add       write ONE temporary route that imports the `market` theme's six components by
//                                         relative path (the `default` theme is already in via the #theme alias), so a build
//                                         carries both. Refuses if any tracked file is modified.
//   node tools/swap-themes.mjs verify    search dist/server for a market-only string and report found / not found
//                                         (positive control on the two-themes build, negative control on the normal build)
//   node tools/swap-themes.mjs restore   delete the temporary route and prove the tree is back to the clean snapshot
// No existing file is edited: astro.config.mjs, theme.config.json, scripts/themes.mjs and package.json are untouched.
// The components are rendered behind a runtime condition that is never true, so the bundler cannot drop them.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const probe = join(root, 'src', 'pages', 'zz-two-themes-probe.astro');
const snapshot = join(root, '.spike', 'swap-themes.status');
// Market-only: the class list of the market header's store name (src/themes/market/Header.astro).
const MARKER = 'text-[17px] font-extrabold uppercase tracking-tight';

const PAGE = `---
// SCRATCH ROUTE written by tools/swap-themes.mjs (bundle-size measurement only). Never commit.
// Restore with: node tools/swap-themes.mjs restore
import MarketCatalog from '../themes/market/Catalog.astro';
import MarketContentPage from '../themes/market/ContentPage.astro';
import MarketFooter from '../themes/market/Footer.astro';
import MarketHeader from '../themes/market/Header.astro';
import MarketProductCard from '../themes/market/ProductCard.astro';
import MarketProductDetail from '../themes/market/ProductDetail.astro';

export const prerender = false;
const on = Astro.url.searchParams.has('two_themes_probe_never_true');
const model: any = {};
---

{on && <MarketHeader model={model} />}
{on && <MarketFooter model={model} />}
{on && <MarketCatalog model={model} />}
{on && <MarketProductCard model={model} />}
{on && <MarketProductDetail model={model} />}
{on && <MarketContentPage model={model} />}
`;

const git = (...a) => {
  const r = spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(`git ${a.join(' ')} failed (exit ${r.status}): ${r.stderr}`);
    process.exit(1);
  }
  return r.stdout;
};

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const cmd = process.argv[2];
if (cmd === 'add') {
  if (existsSync(probe) || existsSync(snapshot)) {
    console.error('A probe or snapshot already exists. Run "restore" first.');
    process.exit(1);
  }
  // Tracked files must be unmodified so "restore" can prove nothing changed. Untracked files (this script itself, before
  // it is committed) are allowed; the full status is snapshotted and compared as-is.
  const tracked = spawnSync('git', ['diff', '--quiet', 'HEAD'], { cwd: root });
  if (tracked.status !== 0) {
    console.error(`Tracked files have changes; refusing so restore can be proven:\n${git('status', '--porcelain')}`);
    process.exit(1);
  }
  const status = git('status', '--porcelain');
  mkdirSync(dirname(snapshot), { recursive: true });
  writeFileSync(snapshot, status);
  writeFileSync(probe, PAGE);
  console.log('Wrote src/pages/zz-two-themes-probe.astro (imports the six market components). Tracked files were unmodified.');
} else if (cmd === 'verify') {
  const dir = join(root, 'dist', 'server');
  if (!existsSync(dir)) {
    console.error('dist/server not found; build first.');
    process.exit(1);
  }
  let hits = 0;
  const where = [];
  for (const p of walk(dir)) {
    if (!p.endsWith('.mjs') && !p.endsWith('.js')) continue;
    if (readFileSync(p, 'utf8').includes(MARKER)) {
      hits++;
      where.push(p.slice(dir.length + 1).replaceAll('\\', '/'));
    }
  }
  console.log(`market-only marker in dist/server: ${hits > 0 ? 'FOUND' : 'NOT FOUND'} (${hits} file${hits === 1 ? '' : 's'})`);
  for (const w of where) console.log(`  ${w}`);
} else if (cmd === 'restore') {
  rmSync(probe, { force: true });
  if (!existsSync(snapshot)) {
    console.error('No snapshot found; probe removed (if it existed) but the tree cannot be compared.');
    process.exit(1);
  }
  const before = readFileSync(snapshot, 'utf8');
  const after = git('status', '--porcelain');
  git('diff', '--quiet', 'HEAD'); // exits 1 (reported above) if any tracked file differs
  if (before !== after) {
    console.error(`Tree differs from the snapshot.\nbefore:\n${before}\nafter:\n${after}`);
    process.exit(1);
  }
  rmSync(snapshot, { force: true });
  console.log('Probe route removed. git status --porcelain matches the pre-swap snapshot and git diff HEAD is empty.');
} else {
  console.error('Usage: node tools/swap-themes.mjs add|verify|restore');
  process.exit(1);
}

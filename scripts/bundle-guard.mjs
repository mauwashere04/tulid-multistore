#!/usr/bin/env node
/**
 * Worker bundle guard (tulid M2). Runs as the `postbuild` step of `npm run build`.
 *
 * Every theme is compiled into the one Worker, so the bundle grows with the number of themes. This fails the build
 * when the Worker passes a self-imposed budget, so the theme count cannot bloat it silently:
 *
 *   - 10 MiB uncompressed (sum of every file a deploy would upload), and
 *   - 3 MiB gzip (the sum of gzip -9 per file, and wrangler's own single-bundle gzip figure).
 *
 * It reuses the measuring code from tools/bundle-size.mjs (tools/lib/bundle.mjs): a dry-run bundle with
 * `wrangler deploy --dry-run --outdir`, which uploads nothing and needs no login. Numbers go to the console and to
 * dist/bundle-guard.json. The extra seconds are the dry run.
 *
 *   node scripts/bundle-guard.mjs            measure and enforce
 *   BUNDLE_GUARD=off                          skip (for a build where only the output is wanted)
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIB, dryRunBundle, measureDir } from '../tools/lib/bundle.mjs';
import { packageThemes } from './theme-registry.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIMIT_RAW = 10 * MIB;
const LIMIT_GZIP = 3 * MIB;

if (process.env.BUNDLE_GUARD === 'off') {
  console.log('bundle guard: skipped (BUNDLE_GUARD=off)');
  process.exit(0);
}

const outdir = join(root, 'dist', '.bundle-guard');
let wrangler;
try {
  wrangler = dryRunBundle(root, outdir);
} catch (error) {
  console.error(`bundle guard: could not measure the Worker.\n${error.message}`);
  process.exit(1);
}
const { files, sumRaw, sumGzip } = measureDir(outdir);
rmSync(outdir, { recursive: true, force: true });

const mib = (n) => (n / MIB).toFixed(3);
const wranglerGzipBytes = wrangler.gzipKiB * 1024;
const failures = [];
if (sumRaw >= LIMIT_RAW) failures.push(`uncompressed ${mib(sumRaw)} MiB is over the 10 MiB budget`);
if (sumGzip >= LIMIT_GZIP) failures.push(`gzip (per-file sum) ${mib(sumGzip)} MiB is over the 3 MiB budget`);
if (wranglerGzipBytes >= LIMIT_GZIP) failures.push(`gzip (wrangler) ${mib(wranglerGzipBytes)} MiB is over the 3 MiB budget`);

const themes = packageThemes(root).map((t) => `${t.id}@${t.manifest.version}`);
const result = {
  themes,
  files: files.length,
  wrangler,
  uncompressedBytes: sumRaw,
  uncompressedMiB: Number(mib(sumRaw)),
  gzipPerFileSumBytes: sumGzip,
  gzipPerFileSumMiB: Number(mib(sumGzip)),
  limits: { uncompressedMiB: LIMIT_RAW / MIB, gzipMiB: LIMIT_GZIP / MIB },
  pass: failures.length === 0,
  largest: [...files].sort((a, b) => b.raw - a.raw).slice(0, 5),
};
mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'bundle-guard.json'), `${JSON.stringify(result, null, 2)}\n`);

console.log(`bundle guard: themes compiled in: ${themes.join(', ') || '(none)'}`);
console.log(`bundle guard: wrangler Total Upload ${wrangler.totalUploadKiB} KiB / gzip ${wrangler.gzipKiB} KiB`);
console.log(`bundle guard: ${files.length} files, uncompressed ${mib(sumRaw)} MiB (limit 10), gzip ${mib(sumGzip)} MiB per-file sum (limit 3)`);
if (failures.length > 0) {
  console.error(`bundle guard: FAIL\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log('bundle guard: PASS');

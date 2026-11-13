// Bundle-size screen for the Cloudflare free plan (limits: < 64 MiB raw, < 3 MiB gzip).
//
//   node tools/bundle-size.mjs --run --label with-stripe      dry-run deploy, then measure
//   node tools/bundle-size.mjs --label with-stripe            only measure what is already in the outdir
//
// --run executes `wrangler deploy -c dist/server/wrangler.json --dry-run --outdir .spike/dryrun` with the repo's
// wrangler (CI=1 so it does not stop at interactive prompts). A dry run never uploads or logs in.
// It reads wrangler's own "Total Upload: X KiB / gzip: Y KiB" line, then sums raw and gzip -9 bytes of every
// file in the outdir. Results are also written to .spike/bundle-<label>.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dryRunBundle, measureDir } from './lib/bundle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);

const label = opt('--label', 'run');
const outdir = resolve(root, opt('--out', '.spike/dryrun'));
const LIMIT_RAW = 64 * 1024 * 1024;
const LIMIT_GZIP = 3 * 1024 * 1024;

let wrangler = null;
if (flag('--run')) {
  try {
    wrangler = dryRunBundle(root, outdir);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

const { files, sumRaw, sumGzip } = measureDir(outdir);
const mib = (n) => (n / 1024 / 1024).toFixed(3);

const result = {
  label,
  files: files.length,
  wrangler,
  sumRawBytes: sumRaw,
  sumGzip9Bytes: sumGzip,
  rawMiB: Number(mib(sumRaw)),
  gzipMiB: Number(mib(sumGzip)),
  passRaw: sumRaw < LIMIT_RAW,
  passGzip: sumGzip < LIMIT_GZIP && (wrangler ? wrangler.gzipKiB * 1024 < LIMIT_GZIP : true),
  largest: [...files].sort((a, b) => b.raw - a.raw).slice(0, 5),
};

mkdirSync(join(root, '.spike'), { recursive: true });
writeFileSync(join(root, '.spike', `bundle-${label}.json`), JSON.stringify(result, null, 2) + '\n');

console.log(`label:            ${label}`);
if (wrangler) console.log(`wrangler:         Total Upload ${wrangler.totalUploadKiB} KiB / gzip ${wrangler.gzipKiB} KiB`);
console.log(`files in outdir:  ${files.length}`);
console.log(`sum raw:          ${sumRaw} bytes (${mib(sumRaw)} MiB)   limit 64 MiB   ${result.passRaw ? 'PASS' : 'FAIL'}`);
console.log(`sum gzip -9:      ${sumGzip} bytes (${mib(sumGzip)} MiB)   limit 3 MiB    ${result.passGzip ? 'PASS' : 'FAIL'}`);
console.log('largest files:');
for (const f of result.largest) console.log(`  ${f.file}  raw ${f.raw}  gzip ${f.gzip9}`);

// Bundle-size screen for the Cloudflare free plan (limits: < 64 MiB raw, < 3 MiB gzip).
//
//   node tools/bundle-size.mjs --run --label with-stripe      dry-run deploy, then measure
//   node tools/bundle-size.mjs --label with-stripe            only measure what is already in the outdir
//
// --run executes `wrangler deploy -c dist/server/wrangler.json --dry-run --outdir .spike/dryrun` with the repo's
// wrangler (CI=1 so it does not stop at interactive prompts). A dry run never uploads or logs in.
// It reads wrangler's own "Total Upload: X KiB / gzip: Y KiB" line, then sums raw and gzip -9 bytes of every
// file in the outdir. Results are also written to .spike/bundle-<label>.json.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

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
  rmSync(outdir, { recursive: true, force: true });
  const bin = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const res = spawnSync(
    process.execPath,
    [bin, 'deploy', '-c', 'dist/server/wrangler.json', '--dry-run', '--outdir', outdir],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
    },
  );
  const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const m = /Total Upload:\s*([\d.]+)\s*KiB\s*\/\s*gzip:\s*([\d.]+)\s*KiB/.exec(text);
  if (res.status !== 0 || !m) {
    console.error(`wrangler dry run failed (exit ${res.status}). Last output:\n${text.slice(-1500)}`);
    process.exit(1);
  }
  wrangler = { totalUploadKiB: Number(m[1]), gzipKiB: Number(m[2]) };
}

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files.push(...walk(p));
    else files.push(p);
  }
  return files;
}

const files = walk(outdir).map((p) => {
  const buf = readFileSync(p);
  return { file: relative(outdir, p).replaceAll('\\', '/'), raw: buf.length, gzip9: gzipSync(buf, { level: 9 }).length };
});
const sumRaw = files.reduce((n, f) => n + f.raw, 0);
const sumGzip = files.reduce((n, f) => n + f.gzip9, 0);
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

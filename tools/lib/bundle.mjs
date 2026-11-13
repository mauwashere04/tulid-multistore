// Shared Worker-bundle measuring: used by tools/bundle-size.mjs (reporting) and scripts/bundle-guard.mjs (the build
// guard). Moved out of bundle-size.mjs unchanged so the two can never measure differently.
//
// A dry run (`wrangler deploy --dry-run --outdir`) bundles exactly what a deploy would upload and uploads nothing;
// CI=1 keeps wrangler from stopping at interactive prompts.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';

export const MIB = 1024 * 1024;

/**
 * Bundle the built Worker (dist/server/wrangler.json) into `outdir` and read wrangler's own size line.
 * @returns {{ totalUploadKiB: number, gzipKiB: number }}
 * @throws {Error} with the tail of wrangler's output when the dry run fails.
 */
export function dryRunBundle(root, outdir) {
  rmSync(outdir, { recursive: true, force: true });
  const bin = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const res = spawnSync(process.execPath, [bin, 'deploy', '-c', 'dist/server/wrangler.json', '--dry-run', '--outdir', outdir], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
  });
  const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const m = /Total Upload:\s*([\d.]+)\s*KiB\s*\/\s*gzip:\s*([\d.]+)\s*KiB/.exec(text);
  if (res.status !== 0 || !m) {
    throw new Error(`wrangler dry run failed (exit ${res.status}). Last output:\n${text.slice(-1500)}`);
  }
  return { totalUploadKiB: Number(m[1]), gzipKiB: Number(m[2]) };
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

/** Raw bytes and gzip -9 bytes of every file under `outdir`. */
export function measureDir(outdir) {
  const files = walk(outdir).map((p) => {
    const buf = readFileSync(p);
    return { file: relative(outdir, p).replaceAll('\\', '/'), raw: buf.length, gzip9: gzipSync(buf, { level: 9 }).length };
  });
  return {
    files,
    sumRaw: files.reduce((n, f) => n + f.raw, 0),
    sumGzip: files.reduce((n, f) => n + f.gzip9, 0),
  };
}

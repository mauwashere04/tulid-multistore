// Run the repo's local wrangler non-interactively (CI=1 skips the "continue? Y/n" prompts that hang a
// non-TTY shell). Same binary as `npx wrangler`; no shell, so arguments are passed through untouched.
// Usage: node tools/wr.mjs d1 migrations apply DB_POOL --local
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bin = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const res = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], {
  cwd: root,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
});
process.exit(res.status ?? 1);

// Local development only. `wrangler dev -c dist/server/wrangler.json` reads .dev.vars from dist/server/, and a
// build wipes dist/, so copy the repo-root .dev.vars (gitignored) there after every build. Runs as the npm
// `postbuild` hook. A no-op when the root file does not exist (CI, production builds).
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const from = join(root, '.dev.vars');
const to = join(root, 'dist', 'server', '.dev.vars');
if (existsSync(from) && existsSync(join(root, 'dist', 'server'))) {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  console.log('copied .dev.vars -> dist/server/.dev.vars');
}

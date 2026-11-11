// One-file helper: delete the cloned upstream .git folder so the copy starts with no history.
// Usage: node tools/reset-git.mjs
// Safety: only removes <repo-root>/.git, and only when it is a directory whose origin is the minshop upstream.
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const gitDir = join(root, '.git');

if (!existsSync(gitDir)) {
  console.log('No .git folder found, nothing to delete.');
  process.exit(0);
}
if (!statSync(gitDir).isDirectory()) {
  console.error('.git is not a directory, refusing to delete.');
  process.exit(1);
}

const origin = execFileSync('git', ['config', '--get', 'remote.origin.url'], { cwd: root, encoding: 'utf8' }).trim();
if (!/ddyy\/minshop(\.git)?$/.test(origin)) {
  console.error(`Origin is "${origin}", not the minshop upstream. Refusing to delete .git.`);
  process.exit(1);
}

rmSync(gitDir, { recursive: true, force: true, maxRetries: 3 });
console.log(`Deleted ${gitDir} (was cloned from ${origin}).`);

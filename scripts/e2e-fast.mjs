import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mark } from './round-timing.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'node_modules', '@playwright', 'test', 'cli.js');
const started = Date.now();

const child = spawn(process.execPath, [cli, 'test', '--project=desktop', 'e2e/auth.spec.ts', 'e2e/c2-popups.spec.ts'], {
  cwd: root,
  stdio: 'inherit',
  shell: false,
  env: { ...process.env, E2E_SMOKE: '1', E2E_FAST: '1' },
});

let finished = false;
function finish(code) {
  if (finished) return;
  finished = true;
  const seconds = (Date.now() - started) / 1000;
  const exitCode = code ?? 1;
  mark('e2e:fast total', seconds, { exitCode });
  console.log(`e2e:fast total ${seconds.toFixed(1)}s`);
  process.exit(exitCode);
}

child.on('error', (error) => {
  console.error(error);
  finish(1);
});
child.on('exit', (code) => finish(code));

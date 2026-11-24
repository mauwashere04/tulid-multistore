#!/usr/bin/env node
/**
 * `npm run milestone`: the one way a finished task gets committed.
 *
 *   1. By default: npm run test:changed, npm run check, npm run build. With --full: npm test, npm run check,
 *      npm run build. The first failure stops everything: nothing is staged and nothing is committed.
 *   2. Only if all three pass: git add -A, then one commit whose message is the contents of .milestone-msg, authored
 *      (and committed) as mauwashere04. It never pushes, never touches git config, and refuses a message that carries
 *      an AI/tool co-author or attribution line.
 *   3. Prints the commit hash and its author.
 *
 * Each step's full output goes to .milestone.log (ignored by git: *.log) so a long build cannot scroll the result away;
 * the console gets a short summary of each step, and the tail of the log for a step that failed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseNamesZ, parseStatusZ, selectTests } from './changed-paths.mjs';
import { mark, printTable } from './round-timing.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOG = join(root, '.milestone.log');
const MESSAGE_FILE = join(root, '.milestone-msg');
const AUTHOR = { name: 'mauwashere04', email: 'mauricealforque@gmail.com' };

// eslint-disable-next-line no-control-regex
const plain = (text) => text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

function fail(message) {
  console.error(`\nmilestone: ${message}`);
  printTable();
  process.exit(1);
}

// The message first, so a missing or unacceptable one costs seconds, not a ten-minute build.
if (!existsSync(MESSAGE_FILE)) fail('.milestone-msg does not exist. Write the commit message there first.');
const message = readFileSync(MESSAGE_FILE, 'utf8').trim();
if (message === '') fail('.milestone-msg is empty.');
if (/co-authored-by|generated (with|by)|\b(claude|cursor|copilot|anthropic|openai|chatgpt)\b/i.test(message)) {
  fail('.milestone-msg names a co-author or an AI tool. Commit messages here carry no attribution lines.');
}

writeFileSync(LOG, `milestone run ${new Date().toISOString()}\n`);
const log = (text) => writeFileSync(LOG, text, { flag: 'a' });

/** Run one command with output captured. `npm` is a .cmd shim on Windows, so it goes through the shell. */
function run(command, args, { shell = false, env = process.env } = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', shell, env, maxBuffer: 256 * 1024 * 1024 });
  const stdout = result.stdout ?? '';
  const output = plain(`${stdout}${result.stderr ?? ''}`);
  return { ok: result.status === 0, status: result.status, output, stdout, error: result.error };
}

const testSummary = (out) => [out.match(/^\s*Test Files\s.*$/m)?.[0], out.match(/^\s*Tests\s.*$/m)?.[0]];
const summaries = {
  'npm test': testSummary,
  'npm run test:changed': (out) => (/No test files found/i.test(out) ? ['No test files found'] : testSummary(out)),
  'npm run check': (out) => out.match(/^- \d+ (?:errors?|warnings?|hints?)\s*$/gm) ?? [],
  'npm run build': (out) => [/\bComplete!/.test(out) ? 'build complete' : 'build finished'],
};

function repoPaths() {
  const status = run('git', ['status', '--porcelain=v1', '-z', '-uall']);
  const diff = run('git', ['diff', '--name-only', '-z', 'HEAD']);
  return [...new Set([...parseStatusZ(status.stdout), ...parseNamesZ(diff.stdout)])];
}

function testsIn(rel) {
  const abs = join(root, rel);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return [];
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.test.ts') || name.endsWith('.test.mjs')) out.push(p.slice(root.length + 1).replace(/\\/g, '/'));
    }
  };
  walk(abs);
  return out;
}

function runTestChanged() {
  console.log('\n== npm run test:changed');
  const paths = repoPaths();
  const { explicit, related } = selectTests(paths, {
    exists: (file) => existsSync(join(root, file)),
    testsUnder: (dir) => testsIn(dir),
  });
  console.log(`test:changed: ${explicit.length} explicit, ${related.length} related`);
  if (explicit.length > 0) console.log(`   explicit: ${explicit.join(', ')}`);
  if (related.length > 0) console.log(`   related: ${related.join(', ')}`);
  if (explicit.length === 0 && related.length === 0) {
    console.log(`milestone: test:changed (skipped — no matching tests for ${paths.join(', ')})`);
    mark('milestone: npm run test:changed', 0);
    console.log('   npm run test:changed: passed in 0s');
    return;
  }
  const runs = [];
  if (explicit.length > 0) runs.push(['run', '--passWithNoTests', ...explicit]);
  if (related.length > 0) runs.push(['related', '--run', '--passWithNoTests', ...related]);
  let seconds = 0;
  for (const args of runs) {
    const started = Date.now();
    const result = run('npx', ['vitest', ...args], { shell: true });
    seconds += (Date.now() - started) / 1000;
    log(`\n\n===== npx vitest ${args[0]} (exit ${result.status}, ${Math.round(seconds)}s) =====\n${result.output}`);
    const noTests = /No test files found/i.test(result.output);
    if (!result.ok && !noTests) {
      mark('milestone: npm run test:changed', seconds);
      const tail = result.output.trimEnd().split(/\r?\n/).slice(-60).join('\n');
      console.error(`${tail}\n`);
      fail(`npm run test:changed failed (exit ${result.status}). Nothing was committed. Full output: .milestone.log`);
    }
    for (const line of testSummary(result.output)) if (line) console.log(`   ${line.trim()}`);
  }
  mark('milestone: npm run test:changed', seconds);
  console.log(`   npm run test:changed: passed in ${Math.round(seconds)}s`);
}

const full = process.argv.includes('--full');
const steps = full ? ['npm test', 'npm run check', 'npm run build'] : ['npm run check', 'npm run build'];
console.log(`\nmilestone: ${full ? 'full' : 'test:changed'}`);
if (!full) runTestChanged();

for (const step of steps) {
  console.log(`\n== ${step}`);
  const started = Date.now();
  const result = run(step.split(' ')[0], step.split(' ').slice(1), { shell: true });
  const seconds = (Date.now() - started) / 1000;
  log(`\n\n===== ${step} (exit ${result.status}, ${Math.round(seconds)}s) =====\n${result.output}`);
  mark(`milestone: ${step}`, seconds);
  const noTests = step === 'npm run test:changed' && /No test files found/i.test(result.output);
  if (!result.ok && !noTests) {
    const tail = result.output.trimEnd().split(/\r?\n/).slice(-60).join('\n');
    console.error(`${tail}\n`);
    fail(`${step} failed (exit ${result.status}). Nothing was committed. Full output: .milestone.log`);
  }
  for (const line of summaries[step](result.output)) if (line) console.log(`   ${line.trim()}`);
  console.log(`   ${step}: passed in ${Math.round(seconds)}s`);
}

const identity = {
  ...process.env,
  GIT_AUTHOR_NAME: AUTHOR.name,
  GIT_AUTHOR_EMAIL: AUTHOR.email,
  GIT_COMMITTER_NAME: AUTHOR.name,
  GIT_COMMITTER_EMAIL: AUTHOR.email,
};

console.log('\n== commit');
const commitStarted = Date.now();
const added = run('git', ['add', '-A']);
if (!added.ok) {
  mark('milestone: commit', (Date.now() - commitStarted) / 1000);
  fail(`git add failed:\n${added.output}`);
}
const staged = run('git', ['diff', '--cached', '--stat']);
console.log(staged.output.trimEnd().split(/\r?\n/).slice(-40).join('\n'));

const committed = run('git', ['commit', '-F', MESSAGE_FILE, '--author', `${AUTHOR.name} <${AUTHOR.email}>`], { env: identity });
log(`\n\n===== git commit (exit ${committed.status}) =====\n${committed.output}`);
if (!committed.ok) {
  mark('milestone: commit', (Date.now() - commitStarted) / 1000);
  fail(`git commit failed:\n${committed.output}`);
}

const shown = run('git', ['log', '-1', '--format=%H%n%an <%ae>%n%s']);
const [hash, author, subject] = shown.output.trim().split(/\r?\n/);
console.log(`\ncommit  ${hash}\nauthor  ${author}\nsubject ${subject}`);
mark('milestone: commit', (Date.now() - commitStarted) / 1000);
printTable();

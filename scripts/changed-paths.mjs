/**
 * Decide which tests a milestone should run from `git status --porcelain=v1 -z -uall`
 * and `git diff --name-only -z`. Pure: no processes and no filesystem.
 */

/** `git status --porcelain=v1 -z` records. A rename or copy is two paths. */
export function parseStatusZ(stdout) {
  const parts = String(stdout).split('\0');
  const paths = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const path = entry.slice(3).replaceAll('\\', '/');
    if (path) paths.push(path);
    if (x === 'R' || y === 'R' || x === 'C' || y === 'C') {
      const original = parts[i + 1];
      if (original) paths.push(original.replaceAll('\\', '/'));
      i += 1;
    }
  }
  return paths;
}

/** `git diff --name-only -z` records. */
export function parseNamesZ(stdout) {
  return String(stdout)
    .split('\0')
    .filter((path) => path !== '')
    .map((path) => path.replaceAll('\\', '/'));
}

const TEST_FILE = /^(?:src\/.*\.test\.ts|test\/storefront\/.*\.test\.(?:ts|mjs)|test\/scripts\/.*\.test\.mjs)$/;
const SRC_CODE = /^src\/.+\.(?:ts|tsx|js|mjs|astro)$/;

/**
 * Split changed paths into tests to run directly and source files for `vitest related`.
 * `explicit` and `related` are sorted and contain each path once.
 */
export function selectTests(paths, deps) {
  const explicit = new Set();
  const related = new Set();
  for (const raw of paths) {
    const path = String(raw).replaceAll('\\', '/');
    if (!path) continue;
    if (path.endsWith('/')) {
      for (const test of deps.testsUnder(path.slice(0, -1))) explicit.add(test);
      continue;
    }
    if (TEST_FILE.test(path) && deps.exists(path)) explicit.add(path);
    const feature = path.match(/^src\/features\/([^/]+)\//);
    if (feature) {
      for (const test of deps.testsUnder(`src/features/${feature[1]}`)) explicit.add(test);
      continue;
    }
    if (TEST_FILE.test(path)) continue;
    const tool = path.match(/^(?:scripts|tools)\/([^/]+)\.mjs$/);
    if (tool) {
      const test = `test/scripts/${tool[1]}.test.mjs`;
      if (deps.exists(test)) explicit.add(test);
      else if (deps.exists(path)) related.add(path);
      continue;
    }
    if (path.endsWith('.d.ts')) continue;
    if (SRC_CODE.test(path) && deps.exists(path)) related.add(path);
  }
  return { explicit: [...explicit].sort(), related: [...related].sort() };
}

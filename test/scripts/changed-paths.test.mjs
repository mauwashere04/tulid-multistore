import { describe, expect, it } from 'vitest';
import { parseNamesZ, parseStatusZ, selectTests } from '../../scripts/changed-paths.mjs';

const nul = '\0';

describe('parseStatusZ', () => {
  it('reads modified, added, untracked, and deleted files', () => {
    const stdout = [` M src/middleware.ts`, `A  src/features/usage/meter.ts`, `?? src/features/usage/meter.test.ts`, ` D src/old.ts`].join(nul) + nul;
    expect(parseStatusZ(stdout)).toEqual([
      'src/middleware.ts',
      'src/features/usage/meter.ts',
      'src/features/usage/meter.test.ts',
      'src/old.ts',
    ]);
  });

  it('keeps both paths of a rename', () => {
    expect(parseStatusZ(`R  src/features/b/x.ts${nul}src/features/a/x.ts${nul}`)).toEqual([
      'src/features/b/x.ts',
      'src/features/a/x.ts',
    ]);
  });

  it('keeps spaces and non-ASCII, and turns backslashes into slashes', () => {
    expect(parseStatusZ(`?? src/my file.ts${nul}`)).toEqual(['src/my file.ts']);
    expect(parseStatusZ(`?? src/caf\u00e9.ts${nul}`)).toEqual(['src/caf\u00e9.ts']);
    expect(parseStatusZ(`?? src\\features\\usage\\meter.ts${nul}`)).toEqual(['src/features/usage/meter.ts']);
  });
});

describe('parseNamesZ', () => {
  it('splits NUL-separated names and drops the trailing empty record', () => {
    expect(parseNamesZ(`src/a.ts${nul}src/b.ts${nul}`)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(parseNamesZ('')).toEqual([]);
  });
});

describe('selectTests', () => {
  const usage = ['src/features/usage/budget.test.ts', 'src/features/usage/meter.test.ts'];
  const deps = {
    exists(path) {
      if (path.includes('gone.test.ts')) return false;
      if (path === 'test/scripts/e2e-fast.test.mjs') return false;
      return true;
    },
    testsUnder(dir) {
      if (dir === 'src/features/usage') return usage;
      if (dir === 'src/features/a') return ['src/features/a/a.test.ts'];
      if (dir === 'src/features/b') return ['src/features/b/b.test.ts'];
      return [];
    },
  };

  it('selects a new feature folder and leaves declaration files out', () => {
    const selected = selectTests(
      ['src/features/usage/meter.ts', 'src/features/usage/meter.test.ts', 'src/middleware.ts', 'src/config/flags.ts', 'src/env.d.ts'],
      deps,
    );
    expect(selected.explicit).toEqual(usage);
    expect(selected.related).toEqual(['src/config/flags.ts', 'src/middleware.ts']);
  });

  it('selects the feature folder for an astro file and does not also send the file to related', () => {
    expect(selectTests(['src/features/usage/Widget.astro'], deps)).toEqual({ explicit: usage, related: [] });
  });

  it('selects both folders of a rename', () => {
    expect(selectTests(['src/features/b/x.ts', 'src/features/a/x.ts'], deps).explicit).toEqual([
      'src/features/a/a.test.ts',
      'src/features/b/b.test.ts',
    ]);
  });

  it('drops a deleted test file', () => {
    expect(selectTests(['src/features/usage/gone.test.ts'], { exists: () => false, testsUnder: () => [] }).explicit).toEqual([]);
  });

  it('sends a script with no test to related, and a tool with a test to explicit', () => {
    const selected = selectTests(['scripts/e2e-fast.mjs', 'tools/dev-banner.mjs'], deps);
    expect(selected.explicit).toEqual(['test/scripts/dev-banner.test.mjs']);
    expect(selected.related).toEqual(['scripts/e2e-fast.mjs']);
  });

  it('expands a trailing-slash directory', () => {
    expect(selectTests(['src/features/usage/'], deps).explicit).toEqual(usage);
  });

  it('ignores e2e specs and markdown', () => {
    expect(selectTests(['e2e/auth.spec.ts', 'README.md'], deps)).toEqual({ explicit: [], related: [] });
  });
});

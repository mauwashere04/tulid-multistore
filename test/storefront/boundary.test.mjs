import { describe, expect, it } from 'vitest';

// Deliberately .mjs, not .ts: this is the one storefront test that spawns a
// process, and `tsconfig.compilerOptions.types` is pinned to the Cloudflare
// types so node builtins have no declarations. A .mjs test keeps the check
// without adding @types/node purely to describe `execFile`.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Every test below spawns scripts/check-themes.mjs, which walks the whole theme tree. Under a loaded test run that
// takes well over the global 30s, so these tests carry their own limit rather than the suite's.
const SPAWN = { timeout: 120_000 };

async function check(...paths) {
  try {
    const { stdout } = await run('node', ['scripts/check-themes.mjs', ...paths]);
    return { ok: true, output: stdout };
  } catch (error) {
    const failure = error;
    return { ok: false, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}` };
  }
}

// A guardrail nobody has seen fail is indistinguishable from one that does
// nothing. These fixtures exist only to make it fail on purpose.
describe('storefront boundary check', () => {
  it('passes the real storefront, controls, and fixtures', SPAWN, async () => {
    const result = await check();
    expect(result.output).toContain('storefront boundary: ok');
    expect(result.ok).toBe(true);
  });

  it('rejects a template that imports outside the allowlist', SPAWN, async () => {
    const result = await check('test/storefront/violations/template');

    expect(result.ok).toBe(false);
    expect(result.output).toContain('BadImport.astro');
    expect(result.output).toContain('src/config');
  });

  it('rejects a template that reads request context', SPAWN, async () => {
    const result = await check('test/storefront/violations/template');

    expect(result.ok).toBe(false);
    expect(result.output).toContain('BadContext.astro');
    expect(result.output).toContain('Astro.locals');
  });

  it('rejects a control that reaches bindings or D1', SPAWN, async () => {
    const result = await check('test/storefront/violations/controls');

    expect(result.ok).toBe(false);
    expect(result.output).toContain('cloudflare:workers');
    expect(result.output).toContain('a D1 query module');
  });

  it('follows a control through a local helper to a binding', SPAWN, async () => {
    // The control's own import list is clean. Checking only the first hop would
    // pass it, which is the whole reason the walk is transitive.
    const result = await check('test/storefront/violations/controls');

    expect(result.ok).toBe(false);
    expect(result.output).toContain('IndirectControl.astro');
    expect(result.output).toContain('bindingAware.ts');
    expect(result.output).toContain('cloudflare:workers');
  });

  it('sees dependencies introduced by a re-export', SPAWN, async () => {
    const result = await check('test/storefront/violations/controls');

    expect(result.ok).toBe(false);
    expect(result.output).toContain('ReexportControl.astro');
    expect(result.output).toContain('refund code');
  });

  it('sees a dependency deferred to a dynamic import', SPAWN, async () => {
    const result = await check('test/storefront/violations/template');

    expect(result.ok).toBe(false);
    expect(result.output).toContain('DynamicImport.astro');
  });

  it('requires storefront models to be imported as types', SPAWN, async () => {
    // A value import of a shape puts runtime code in a presentation file.
    const result = await check('test/storefront/violations/template');

    expect(result.ok).toBe(false);
    expect(result.output).toContain('ValueModelImport.astro');
    expect(result.output).toContain('import type');
  });

  it('names the chain, not just the offending file', SPAWN, async () => {
    // "This control is binding-aware" is not actionable without knowing which
    // hop introduced it.
    const result = await check('test/storefront/violations/controls');

    expect(result.output).toContain('→');
  });

  it('rejects a subpath of a denied module', SPAWN, async () => {
    // Exact-name matching banned `node:fs` while waving `node:fs/promises`
    // through. Asserted on its own file and specifier: the other fixtures in
    // this directory fail for unrelated reasons, so a shared "this directory
    // fails" assertion would stay green if subpath matching regressed.
    const result = await check('test/storefront/violations/controls');

    expect(result.ok).toBe(false);
    expect(result.output).toContain('subpathHelper.mjs');
    expect(result.output).toContain('node:fs/promises');
    expect(result.output).toContain('filesystem access');
  });

  it('scans every set, not only the selected one', SPAWN, async () => {
    // If the checker followed the active selection, an invalid set could sit in
    // the tree unexamined until some later run happened to select it.
    const withDefault = await check();
    process.env.THEME = 'default';
    const withExplicit = await check();
    delete process.env.THEME;

    expect(withDefault.output).toBe(withExplicit.output);
    expect(withDefault.ok).toBe(true);
  });

  it('allows a control to use a pure helper', SPAWN, async () => {
    // The whole point of the second policy: controls encapsulate core behavior,
    // so queryHref is fine where a binding is not. If this ever starts failing,
    // the two policies have been collapsed into one.
    const result = await check('test/storefront/violations/controls');

    expect(result.output).not.toContain('OkControl.astro');
  });
});

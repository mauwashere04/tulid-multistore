/**
 * Builds each package theme's stylesheet as an immutable STATIC ASSET: /_themes/<id>/<version>/theme.css
 * (tulid M2). Static assets are served by the platform's asset layer, so the CSS is not in the Worker bundle and
 * costs no Worker invocation.
 *
 * The compile mirrors what @tailwindcss/vite does in a build (compile -> scan -> build -> optimize), driven
 * directly so one process can emit one file per theme. Each theme's entry is src/styles/global.css with its
 * `@import "#theme-css"` line replaced by:
 *   - `@source not` for every OTHER theme directory (their utilities are dead weight here), and
 *   - an import of this theme's own assets/theme.css (which pulls in tokens.css).
 * global.css stays the single source of truth for the structural layers (base.css, overrides.css).
 *
 * Output goes to public/_themes/ (generated, not committed); Astro copies public/ into the client build.
 * `@tailwindcss/node` and `@tailwindcss/oxide` are the packages @tailwindcss/vite already depends on (same 4.3.x).
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { compile, optimize } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { discoverThemeIds } from './themes.mjs';
import { packageThemes, themeCssHref } from './theme-registry.mjs';

export const ASSETS_DIR = 'public/_themes';
const HOOK = '@import "#theme-css";';

/** The Tailwind entry for one theme, as CSS text whose relative paths resolve from src/styles/. */
export function themeEntryCss(id, root = process.cwd()) {
  const global = readFileSync(resolve(root, 'src/styles/global.css'), 'utf8');
  if (!global.includes(HOOK)) {
    throw new Error(`src/styles/global.css no longer contains ${HOOK}; scripts/theme-assets.mjs builds each theme from it.`);
  }
  const others = discoverThemeIds(root).filter((other) => other !== id);
  const exclusions = others.map((other) => `@source not "../themes/${other}";`).join('\n');
  return global.replace(HOOK, `${exclusions}\n@import "../themes/${id}/assets/theme.css";`);
}

async function buildOne(id, root) {
  const base = resolve(root, 'src/styles');
  const compiler = await compile(themeEntryCss(id, root), {
    base,
    shouldRewriteUrls: true,
    onDependency: () => {},
  });
  const roots =
    compiler.root === 'none' ? [] : compiler.root === null ? [{ base: root, pattern: '**/*', negated: false }] : [{ ...compiler.root, negated: false }];
  const scanner = new Scanner({ sources: roots.concat(compiler.sources) });
  const css = compiler.build(scanner.scan());
  return optimize(css, { minify: true }).code;
}

/**
 * Compile every package theme and write public/_themes/<id>/<version>/theme.css. The directory is rebuilt from
 * scratch so a removed theme or an old version never lingers in a deploy.
 * @returns {Promise<{id: string, href: string, bytes: number}[]>}
 */
export async function buildThemeAssets(root = process.cwd()) {
  const themes = packageThemes(root);
  rmSync(resolve(root, ASSETS_DIR), { recursive: true, force: true });
  const built = [];
  for (const { id, manifest } of themes) {
    const code = await buildOne(id, root);
    const href = themeCssHref(manifest);
    const file = resolve(root, 'public', href.replace(/^\//, ''));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, code);
    built.push({ id, href, bytes: Buffer.byteLength(code) });
  }
  return built;
}

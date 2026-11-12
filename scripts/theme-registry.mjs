/**
 * Theme packages and the generated registry (tulid M2).
 *
 * A PACKAGE theme is a directory under src/themes/ that has a theme.json. (The three upstream themes, `default`,
 * `market` and `studio`, have none: they are legacy build-time themes and are not registered.) This module:
 *
 *   - reads and validates every package against the files on disk, so a bad manifest fails the build instead of
 *     failing a request;
 *   - writes src/themes/registry.ts, which imports every package's compiled components into the one Worker.
 *
 * Like the other generated theme artifacts the output is deterministic and only rewritten when it changes
 * (see the design rule in theme-css.mjs). It is not committed.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { THEMES_DIR, discoverThemeIds } from './themes.mjs';

export const REGISTRY_FILE = `${THEMES_DIR}/registry.ts`;
export const CONTRACT = 'storefront-1';
/** The six components every package provides at its root. Same names the upstream theme contract tests render. */
export const CONTRACT_FILES = ['Header', 'Footer', 'Catalog', 'ProductCard', 'ProductDetail', 'ContentPage'];
export const SETTING_TYPES = ['color', 'font', 'image', 'text', 'richtext', 'range', 'select', 'menu', 'toggle'];

const SEMVER = /^\d+\.\d+\.\d+$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const SECTION_TYPE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const SETTING_ID = /^[a-z][a-z0-9_]*$/;
const CSS_VAR = /^--[a-z][a-z0-9-]*$/;

/** `essentials-fork` -> `EssentialsFork`, for generated import names. */
export const pascal = (id) =>
  id
    .split(/[^a-z0-9]+/i)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('');

export function isPackageTheme(id, root = process.cwd()) {
  return existsSync(resolve(root, THEMES_DIR, id, 'theme.json'));
}

export function readManifest(id, root = process.cwd()) {
  const file = resolve(root, THEMES_DIR, id, 'theme.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${THEMES_DIR}/${id}/theme.json is not valid JSON: ${error.message}`);
  }
}

function checkField(where, field, fontIds, errors) {
  const at = `${where} "${field?.id}"`;
  if (!field || typeof field !== 'object') return errors.push(`${where}: a setting is not an object`);
  if (typeof field.id !== 'string' || !SETTING_ID.test(field.id)) errors.push(`${at}: id must be lowercase letters, digits and underscores`);
  if (!SETTING_TYPES.includes(field.type)) errors.push(`${at}: unknown type "${field.type}"`);
  if (typeof field.label !== 'string' || !field.label) errors.push(`${at}: needs a label`);
  if (!('default' in field)) errors.push(`${at}: needs a default (use null for none)`);
  if (field.cssVar !== undefined && !CSS_VAR.test(field.cssVar)) errors.push(`${at}: bad cssVar "${field.cssVar}"`);

  switch (field.type) {
    case 'color':
      if (!HEX.test(String(field.default))) errors.push(`${at}: default must be a #rrggbb colour`);
      break;
    case 'font':
      if (!fontIds.has(field.default)) errors.push(`${at}: default "${field.default}" is not one of the theme's fonts`);
      break;
    case 'range':
      if (![field.min, field.max, field.default].every((n) => typeof n === 'number')) errors.push(`${at}: range needs numeric min, max and default`);
      else if (field.default < field.min || field.default > field.max) errors.push(`${at}: default is outside min..max`);
      break;
    case 'select':
      if (field.source === undefined && (!Array.isArray(field.options) || field.options.length === 0)) errors.push(`${at}: select needs options or a source`);
      if (field.source !== undefined && field.source !== 'collections') errors.push(`${at}: unknown source "${field.source}"`);
      break;
    case 'toggle':
      if (typeof field.default !== 'boolean') errors.push(`${at}: toggle default must be true or false`);
      break;
    default:
  }
}

/** Throws one Error listing every problem with the package, or returns the manifest. */
export function validatePackage(id, root = process.cwd()) {
  const dir = resolve(root, THEMES_DIR, id);
  const manifest = readManifest(id, root);
  const errors = [];
  const need = (rel) => {
    if (!existsSync(resolve(dir, rel))) errors.push(`missing ${THEMES_DIR}/${id}/${rel}`);
  };

  if (manifest.id !== id) errors.push(`theme.json id "${manifest.id}" must equal the directory name "${id}"`);
  if (typeof manifest.name !== 'string' || !manifest.name) errors.push('theme.json needs a name');
  if (!SEMVER.test(String(manifest.version))) errors.push(`version "${manifest.version}" must look like 1.0.0`);
  if (manifest.contract !== CONTRACT) errors.push(`contract "${manifest.contract}" is not supported (expected "${CONTRACT}")`);
  if (manifest.extends !== undefined && !isPackageTheme(String(manifest.extends), root)) errors.push(`extends "${manifest.extends}" is not a package theme`);

  for (const name of CONTRACT_FILES) need(`${name}.astro`);
  need('tokens.css');
  need('layouts/Base.astro');
  need('assets/theme.css');

  const fonts = Array.isArray(manifest.fonts) ? manifest.fonts : [];
  const fontIds = new Set();
  for (const font of fonts) {
    if (typeof font?.id !== 'string' || !font.id) errors.push('a font has no id');
    else if (fontIds.has(font.id)) errors.push(`duplicate font id "${font.id}"`);
    else fontIds.add(font.id);
    if (typeof font?.stack !== 'string' || !font.stack) errors.push(`font "${font?.id}" needs a CSS stack`);
    if (!Array.isArray(font?.files)) errors.push(`font "${font?.id}" needs a files array (may be empty)`);
    else for (const file of font.files) need(`fonts/${file}`);
    if (typeof font?.license !== 'string' || !font.license) errors.push(`font "${font?.id}" needs a license note`);
  }
  if (fonts.length === 0) errors.push('declare at least one font');

  const settings = Array.isArray(manifest.settings_schema) ? manifest.settings_schema : [];
  const seen = new Set();
  for (const field of settings) {
    checkField('settings_schema', field, fontIds, errors);
    if (seen.has(field?.id)) errors.push(`settings_schema: duplicate id "${field.id}"`);
    seen.add(field?.id);
  }

  const sections = manifest.sections && typeof manifest.sections === 'object' ? manifest.sections : {};
  for (const [type, def] of Object.entries(sections)) {
    if (!SECTION_TYPE.test(type)) errors.push(`section type "${type}" must be lowercase words joined by hyphens`);
    need(`sections/${type}.astro`);
    const fieldIds = new Set();
    for (const field of Array.isArray(def?.schema) ? def.schema : []) {
      checkField(`section "${type}"`, field, fontIds, errors);
      if (fieldIds.has(field?.id)) errors.push(`section "${type}": duplicate id "${field.id}"`);
      fieldIds.add(field?.id);
    }
  }
  const sectionDir = resolve(dir, 'sections');
  if (existsSync(sectionDir)) {
    for (const file of readdirSync(sectionDir)) {
      if (file.endsWith('.astro') && !(file.slice(0, -'.astro'.length) in sections)) {
        errors.push(`sections/${file} is not declared in theme.json "sections"`);
      }
    }
  }

  const templates = manifest.templates && typeof manifest.templates === 'object' ? manifest.templates : {};
  for (const [page, list] of Object.entries(templates)) {
    if (!Array.isArray(list)) errors.push(`templates.${page} must be a list`);
    else for (const entry of list) if (!(String(entry).split(':')[0] in sections)) errors.push(`templates.${page}: "${entry}" is not a declared section`);
  }

  if (errors.length > 0) {
    throw new Error(`Theme package "${id}" is invalid:\n  - ${errors.join('\n  - ')}`);
  }
  return manifest;
}

/** Every package theme, validated, sorted by id. */
export function packageThemes(root = process.cwd()) {
  return discoverThemeIds(root)
    .filter((id) => isPackageTheme(id, root))
    .map((id) => ({ id, manifest: validatePackage(id, root) }));
}

export function themeCssHref(manifest) {
  return `/_themes/${manifest.id}/${manifest.version}/theme.css`;
}

function listAstro(dir) {
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.astro')).sort() : [];
}

export function registrySource(root = process.cwd()) {
  const themes = packageThemes(root);
  const imports = [];
  const entries = [];

  for (const { id, manifest } of themes) {
    const P = pascal(id);
    const rel = `./${id}`;
    imports.push(`import ${P}Manifest from '${rel}/theme.json';`);
    imports.push(`import ${P}Layout from '${rel}/layouts/Base.astro';`);
    for (const name of CONTRACT_FILES) imports.push(`import ${P}${name} from '${rel}/${name}.astro';`);

    const sectionLines = Object.keys(manifest.sections)
      .sort()
      .map((type) => {
        const name = `${P}Section${pascal(type)}`;
        imports.push(`import ${name} from '${rel}/sections/${type}.astro';`);
        return `      '${type}': ${name},`;
      });
    const templateLines = listAstro(resolve(root, THEMES_DIR, id, 'templates')).map((file) => {
      const key = file.slice(0, -'.astro'.length);
      const name = `${P}Template${pascal(key)}`;
      imports.push(`import ${name} from '${rel}/templates/${file}';`);
      return `      '${key}': ${name},`;
    });

    entries.push(
      [
        `  '${id}': {`,
        `    id: '${id}',`,
        `    manifest: ${P}Manifest as unknown as ThemeManifest,`,
        `    Layout: ${P}Layout,`,
        `    sections: {`,
        ...sectionLines,
        `    },`,
        `    templates: {`,
        ...templateLines,
        `    },`,
        `    components: {`,
        ...CONTRACT_FILES.map((name) => `      ${name}: ${P}${name},`),
        `    },`,
        `    cssHref: '${themeCssHref(manifest)}',`,
        `  },`,
      ].join('\n'),
    );
  }

  return `/*
 * GENERATED by scripts/theme-registry.mjs — do not edit, and do not commit.
 * One entry per package theme under src/themes/ (those with a theme.json). Every theme is compiled into the one
 * Worker; a store picks an entry by id at request time.
 */
import type { ThemeEntry, ThemeManifest } from './types';
${imports.join('\n')}

export const THEMES: Record<string, ThemeEntry> = {
${entries.join('\n')}
};

export const THEME_IDS: string[] = Object.keys(THEMES);
`;
}

/** Idempotent: rewrites only when the content changes, so a watching dev server sees no event for identical bytes. */
export function writeThemeRegistry(root = process.cwd()) {
  const file = resolve(root, REGISTRY_FILE);
  const next = registrySource(root);
  try {
    if (readFileSync(file, 'utf8') === next) return file;
  } catch {
    // Not written yet.
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, next);
  return file;
}

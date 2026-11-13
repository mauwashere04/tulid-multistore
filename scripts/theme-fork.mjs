#!/usr/bin/env node
/**
 * Fork a theme package (tulid M2):  npm run theme:fork -- <from> <to>
 *
 * Copies src/themes/<from>/ to src/themes/<to>/ and sets the new identity in theme.json: id, a display name,
 * version 1.0.0 and `extends` (the parent). Everything else is a plain copy, ready to be restyled: edit tokens.css
 * and the defaults in theme.json, then run `npm run theme:sync` to validate it and add it to the registry.
 *
 * A fork is CODE: it ships through a pull request and a deploy. Which installed theme a store uses, and that
 * theme's settings, stay runtime data in the store's database.
 */
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RESERVED_THEME_IDS, THEMES_DIR, isValidThemeId, themePath } from './themes.mjs';
import { isPackageTheme, validatePackage } from './theme-registry.mjs';

const [from, to] = process.argv.slice(2);
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

if (!from || !to) fail('Usage: npm run theme:fork -- <from> <to>   e.g. npm run theme:fork -- essentials acme');
if (!isValidThemeId(to)) fail(`"${to}" is not a valid theme id (lowercase letters, digits, single hyphens, at most 40 characters).`);
if (RESERVED_THEME_IDS.includes(to)) fail(`"${to}" is reserved for upstream themes.`);
if (!isValidThemeId(from) || !isPackageTheme(from)) fail(`"${from}" is not a package theme (no ${THEMES_DIR}/${from}/theme.json).`);
const target = themePath(to);
if (existsSync(target)) fail(`${THEMES_DIR}/${to} already exists.`);

cpSync(themePath(from), target, { recursive: true });

const manifestPath = resolve(target, 'theme.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
manifest.id = to;
manifest.name = to
  .split('-')
  .map((word) => word[0].toUpperCase() + word.slice(1))
  .join(' ');
manifest.version = '1.0.0';
manifest.extends = from;
// Keep the key order stable: identity first, then the rest as copied.
const { id, name, version, extends: parent, ...rest } = manifest;
writeFileSync(manifestPath, `${JSON.stringify({ id, name, version, extends: parent, ...rest }, null, 2)}\n`);

validatePackage(to);
console.log(`Forked ${from} -> ${THEMES_DIR}/${to}/ (extends ${from}, version 1.0.0).`);
console.log('Next: edit tokens.css and the defaults in theme.json, then run `npm run theme:sync`.');

import { coerceField, defaultsFor } from './editor';
import { MAX_SECTIONS, cleanSections, type SectionInstance, type ThemeSettings } from './installs';
import { readZipEntry, THEME_ZIP_LIMITS } from './zipEntry';
import type { ThemeManifest } from '../../themes/types';

export { THEME_ZIP_LIMITS };

export const THEME_PACKAGE_MESSAGES = {
  code: 'This zip contains theme code. Upload a StorePier theme-data file; theme code is installed by a deploy.',
  tooBig: 'That file is too large. The limit is 2 MB for a file and 200 KB for the theme data.',
  encrypted: 'That zip uses encryption or an unsupported format. Export a plain theme-data zip.',
  missing: 'That zip needs a storepier-theme.json file at its root, or in one top-level folder.',
  notZip: 'That file could not be read as a zip.',
  empty: 'That file is empty.',
  notJson: 'That file is not valid JSON.',
  format: 'This file is not a StorePier theme-data package.',
  version: 'This theme-data file uses a format this store cannot read.',
  name: 'This theme-data file needs a name.',
  base: 'That base theme is not available for this store.',
  settings: 'Theme settings must be an object.',
  sections: 'Sections must be a list.',
  section: 'A section in this file is not valid.',
  tooMany: `A theme can have at most ${MAX_SECTIONS} sections.`,
} as const;

export interface ThemePackageData {
  name: string;
  base: string;
  settings: ThemeSettings;
  sections: SectionInstance[];
}

export type ThemePackageResult = { ok: true; data: ThemePackageData } | { ok: false; error: string };

export interface ThemePackageContext {
  bases: ReadonlyMap<string, ThemeManifest>;
  mediaKeys: ReadonlySet<string>;
  collections?: ReadonlySet<string>;
}

const WANTED_JSON = 'storepier-theme.json';

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Strings stored on settings, so the route can look them up in this store's media. */
export function themePackageImageKeys(input: unknown): string[] {
  if (!isRecord(input)) return [];
  const keys: string[] = [];
  const take = (settings: unknown) => {
    if (!isRecord(settings)) return;
    for (const value of Object.values(settings)) {
      if (typeof value === 'string' && value.length > 0) keys.push(value);
    }
  };
  take(input.settings);
  if (Array.isArray(input.sections)) {
    for (const section of input.sections) {
      if (isRecord(section)) take(section.settings);
    }
  }
  return keys;
}

function readSettings(
  raw: unknown,
  manifest: ThemeManifest,
  schema: ThemeManifest['settings_schema'],
  mediaKeys: ReadonlySet<string>,
  collections: ReadonlySet<string>,
  where: string,
): { ok: true; settings: ThemeSettings } | { ok: false; error: string } {
  if (!isRecord(raw) && raw !== undefined) return { ok: false, error: `${where} must be an object.` };
  const input = isRecord(raw) ? raw : {};
  const fields = new Map(schema.map((field) => [field.id, field]));
  for (const key of Object.keys(input)) {
    if (!fields.has(key)) return { ok: false, error: `Unknown setting "${key}".` };
  }
  const settings = defaultsFor(schema);
  for (const field of schema) {
    if (!Object.hasOwn(input, field.id)) continue;
    const value = input[field.id];
    if (field.type === 'image') {
      if (value === null || value === '') {
        settings[field.id] = null;
        continue;
      }
      if (typeof value !== 'string' || !mediaKeys.has(value)) {
        return { ok: false, error: `Image "${String(value)}" is not in this store's media.` };
      }
      settings[field.id] = value;
      continue;
    }
    if (field.type === 'toggle') {
      if (typeof value !== 'boolean') return { ok: false, error: `Setting ${field.id} must be true or false.` };
      settings[field.id] = value;
      continue;
    }
    if (typeof value !== 'string' && typeof value !== 'number') {
      return { ok: false, error: `Setting ${field.id} is not valid.` };
    }
    const coerced = coerceField(field, String(value), manifest, collections);
    if (coerced === undefined) {
      if (field.type === 'color') return { ok: false, error: `Setting ${field.id} must be a #rrggbb colour.` };
      return { ok: false, error: `Setting ${field.id} is not valid.` };
    }
    settings[field.id] = coerced;
  }
  return { ok: true, settings };
}

export function validateThemeDocument(input: unknown, ctx: ThemePackageContext): ThemePackageResult {
  let value = input;
  if (typeof input === 'string') {
    if (input.length === 0) return { ok: false, error: THEME_PACKAGE_MESSAGES.empty };
    if (input.length > THEME_ZIP_LIMITS.json) return { ok: false, error: THEME_PACKAGE_MESSAGES.tooBig };
    try {
      value = JSON.parse(input);
    } catch {
      return { ok: false, error: THEME_PACKAGE_MESSAGES.notJson };
    }
  }
  if (!isRecord(value)) return { ok: false, error: THEME_PACKAGE_MESSAGES.format };
  if (value.format !== 'storepier-theme-data') return { ok: false, error: THEME_PACKAGE_MESSAGES.format };
  if (value.formatVersion !== 1) return { ok: false, error: THEME_PACKAGE_MESSAGES.version };
  if (typeof value.name !== 'string' || value.name.trim() === '') return { ok: false, error: THEME_PACKAGE_MESSAGES.name };
  if (typeof value.base !== 'string') return { ok: false, error: THEME_PACKAGE_MESSAGES.base };
  const manifest = ctx.bases.get(value.base);
  if (!manifest) return { ok: false, error: THEME_PACKAGE_MESSAGES.base };
  const collections = ctx.collections ?? new Set<string>();
  const themeSettings = readSettings(value.settings, manifest, manifest.settings_schema, ctx.mediaKeys, collections, 'Theme settings');
  if (!themeSettings.ok) return themeSettings;
  if (!Array.isArray(value.sections)) return { ok: false, error: THEME_PACKAGE_MESSAGES.sections };
  if (value.sections.length > MAX_SECTIONS) return { ok: false, error: THEME_PACKAGE_MESSAGES.tooMany };
  const cleaned = cleanSections(value.sections);
  if (cleaned.length !== value.sections.length) return { ok: false, error: THEME_PACKAGE_MESSAGES.section };
  const sections: SectionInstance[] = [];
  for (const section of cleaned) {
    const def = manifest.sections[section.type];
    if (!def) return { ok: false, error: `Section type "${section.type}" is not part of the ${manifest.name} theme.` };
    const raw = value.sections.find((entry) => isRecord(entry) && entry.id === section.id);
    const settings = readSettings(
      isRecord(raw) ? raw.settings : section.settings,
      manifest,
      def.schema,
      ctx.mediaKeys,
      collections,
      `Section ${section.id}`,
    );
    if (!settings.ok) return settings;
    sections.push({ id: section.id, type: section.type, settings: settings.settings });
  }
  return {
    ok: true,
    data: {
      name: value.name.trim(),
      base: manifest.id,
      settings: themeSettings.settings,
      sections,
    },
  };
}

export async function validateThemeZip(
  bytes: Uint8Array,
  inflate: (data: Uint8Array) => Promise<Uint8Array>,
  ctx: ThemePackageContext,
): Promise<ThemePackageResult> {
  const read = await readZipEntry(bytes, WANTED_JSON, inflate);
  if (!read.ok) {
    if (read.code === 'code') return { ok: false, error: THEME_PACKAGE_MESSAGES.code };
    if (read.code === 'too_big') return { ok: false, error: THEME_PACKAGE_MESSAGES.tooBig };
    if (read.code === 'unsupported') return { ok: false, error: THEME_PACKAGE_MESSAGES.encrypted };
    if (read.code === 'missing') return { ok: false, error: THEME_PACKAGE_MESSAGES.missing };
    if (read.code === 'empty') return { ok: false, error: THEME_PACKAGE_MESSAGES.empty };
    return { ok: false, error: THEME_PACKAGE_MESSAGES.notZip };
  }
  return validateThemeDocument(read.text, ctx);
}

/**
 * Per-store theme installs (tulid M2).
 *
 * A store's live theme is one row in its own database (`theme_installs`, migration 0041). The middleware reads that
 * row in the SAME D1 batch as the settings and menus read, so a page costs no extra round trip, then calls
 * toThemeInstall() to turn the row into a typed install. The JSON columns are parsed at most once per change: the
 * parsed install is kept in a per-isolate map keyed by tenant, and reused while the row's id and `updated_at` are
 * unchanged. Publishing bumps `updated_at`, so every isolate picks the change up on its next request.
 *
 * Everything here is pure (no D1, no request context) so it can be unit-tested and so the storefront models built
 * from it stay props-only. Values from the database are treated as untrusted: nothing is trusted until it has passed
 * through the validators below or vars.ts.
 */

/** The live install, if any. Selected in the middleware's batch. */
export const THEME_LIVE_SQL = `
SELECT id, theme_id, theme_version, name, role, settings_json, sections_json, updated_at
FROM theme_installs
WHERE tenant_id = :tenant AND role = 'live'
ORDER BY updated_at DESC
LIMIT 1`;

/** Store-relative R2 key prefix for theme images. The storage layer adds `t/<slug>/` in front (see storage/index.ts),
 *  so the object lives at t/<slug>/theme/<file> and one store can never name another store's file. */
export const THEME_IMAGE_PREFIX = 'theme/';

export const MAX_SECTIONS = 30;
const MAX_TEXT = 5000;

export type ThemeSettingValue = string | number | boolean | null;
export type ThemeSettings = Record<string, ThemeSettingValue>;

export interface SectionInstance {
  /** Stable id within the install, used by the editor. */
  id: string;
  /** A section type declared by the theme's manifest. Unknown types are skipped at render time. */
  type: string;
  settings: ThemeSettings;
}

export interface ThemeInstall {
  id: string;
  themeId: string;
  themeVersion: string;
  name: string;
  role: 'live' | 'draft';
  settings: ThemeSettings;
  sections: SectionInstance[];
  /** ISO timestamp; the cache key. */
  updatedAt: string;
}

/** The columns THEME_LIVE_SQL selects. All TEXT. */
export interface ThemeInstallRow {
  id: string;
  theme_id: string;
  theme_version: string;
  name: string;
  role: string;
  settings_json: string;
  sections_json: string;
  updated_at: string;
}

const SETTING_ID = /^[a-z][a-z0-9_]*$/;
const SECTION_ID = /^[A-Za-z0-9_-]{1,40}$/;
const SECTION_TYPE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Keep only well-formed keys and primitive values. Anything else is dropped, never repaired. */
export function cleanSettings(raw: unknown, maxText: number = MAX_TEXT): ThemeSettings {
  const out: ThemeSettings = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!SETTING_ID.test(key)) continue;
    if (value === null || typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'string' && value.length <= maxText) out[key] = value;
  }
  return out;
}

/**
 * A well-formed section list, in order. Malformed entries and duplicate ids are dropped; the list is capped.
 * `maxText` is the longest string a setting may hold: the home page keeps the default, a content page passes its own
 * larger bound (a page body can be up to 100,000 characters).
 */
export function cleanSections(raw: unknown, maxText: number = MAX_TEXT): SectionInstance[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SectionInstance[] = [];
  for (const entry of raw) {
    if (out.length >= MAX_SECTIONS) break;
    if (!entry || typeof entry !== 'object') continue;
    const { id, type, settings } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || !SECTION_ID.test(id) || seen.has(id)) continue;
    if (typeof type !== 'string' || !SECTION_TYPE.test(type)) continue;
    seen.add(id);
    out.push({ id, type, settings: cleanSettings(settings, maxText) });
  }
  return out;
}

/** Pure row -> install conversion (no cache). */
export function parseThemeInstall(row: ThemeInstallRow): ThemeInstall | null {
  if (row.role !== 'live' && row.role !== 'draft') return null;
  return {
    id: row.id,
    themeId: row.theme_id,
    themeVersion: row.theme_version,
    name: row.name,
    role: row.role,
    settings: cleanSettings(parseJson(row.settings_json)),
    sections: cleanSections(parseJson(row.sections_json)),
    updatedAt: row.updated_at,
  };
}

/** One entry per tenant in this isolate: the last install seen and the key it was parsed under. */
const parsed = new Map<string, { key: string; install: ThemeInstall | null }>();

/**
 * The tenant's install for this request, parsing the JSON columns only when the row changed.
 * Keyed by tenant + install id + updated_at (+ the theme it names), so a publish, an edit or a different live
 * install all miss the cache and everything else hits it.
 */
export function toThemeInstall(row: ThemeInstallRow | null | undefined, tenantSlug: string): ThemeInstall | null {
  if (!row) {
    parsed.delete(tenantSlug);
    return null;
  }
  const key = `${row.id}|${row.updated_at}|${row.theme_id}|${row.theme_version}`;
  const hit = parsed.get(tenantSlug);
  if (hit && hit.key === key) return hit.install;
  const install = parseThemeInstall(row);
  parsed.set(tenantSlug, { key, install });
  return install;
}

/** The media library's key prefix (features/media/upload.ts `mediaKeyFor`). The editor's image picker stores these. */
export const MEDIA_IMAGE_PREFIX = 'media/';

/**
 * A theme image key from a setting: must be under this store's `theme/` prefix (an upload from the editor) or its
 * `media/` prefix (a pick from the media library) and free of path tricks.
 */
export function themeImageKey(value: ThemeSettingValue | undefined): string | null {
  if (typeof value !== 'string' || !(value.startsWith(THEME_IMAGE_PREFIX) || value.startsWith(MEDIA_IMAGE_PREFIX))) return null;
  if (value.length > 200 || value.includes('\\') || value.includes('\0')) return null;
  if (value.split('/').some((part) => part === '' || part === '.' || part === '..')) return null;
  return value;
}

import type { SettingField, ThemeEntry, ThemeManifest } from '../../themes/types';
import {
  MAX_SECTIONS,
  themeImageKey,
  type SectionInstance,
  type ThemeInstall,
  type ThemeSettingValue,
  type ThemeSettings,
} from './installs';
import { LINK_ERROR, isAllowedLink, isLinkFieldId } from './links';

/**
 * Admin → Theme: turning a posted form into a validated install (tulid M2).
 *
 * The form is GENERATED from the theme's manifest (settings_schema and each section's schema), and this module is its
 * inverse: it walks the same schema and accepts only what the schema allows. Nothing the browser sends is stored
 * unchecked, and the browser cannot add a field the schema does not declare. A value that fails validation keeps the
 * previous value and is reported, rather than being repaired or stored.
 *
 * Pure apart from reading the FormData it is given. File uploads are handled by the route; their resulting storage
 * keys arrive here as `uploads`.
 *
 * Form field names:
 *   name, theme_id                    the install's display name and the theme it uses
 *   s_<setting id>                    a theme-wide setting          (image: a file input; s_<id>__remove removes it)
 *   order                             one per section, in display order (a section's id)
 *   type_<section id>                 the section's type
 *   sec_<section id>_<field id>       one field of one section      (image: a file input, sec_..__remove removes it)
 *   _op                               save | publish | add | remove:<id> | up:<id> | down:<id>;  add_type for `add`
 */

const HEX = /^#[0-9a-fA-F]{6}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SECTION_ID = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_TEXT = 200;
const MAX_RICHTEXT = 5000;

export const settingName = (fieldId: string) => `s_${fieldId}`;
export const sectionFieldName = (sectionId: string, fieldId: string) => `sec_${sectionId}_${fieldId}`;
export const removeName = (name: string) => `${name}__remove`;
/** The hidden input that carries an image chosen from the media library (the editor's "Choose from Media"). */
export const pickedName = (name: string) => `${name}__key`;

/** Every media-library key a posted form proposes for an image field, so the route can check them against the library. */
export function pickedKeys(form: FormData): string[] {
  const out = new Set<string>();
  for (const [name, value] of form.entries()) {
    if (name.endsWith('__key') && typeof value === 'string' && value !== '') out.add(value);
  }
  return [...out].slice(0, 200);
}

export function newSectionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  return `s_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** A schema field's default values, keyed by field id. */
export function defaultsFor(schema: SettingField[]): ThemeSettings {
  const out: ThemeSettings = {};
  for (const field of schema) out[field.id] = field.default;
  return out;
}

/** The section list a theme starts with: its `templates.index` default. */
export function defaultSectionsFor(manifest: ThemeManifest): SectionInstance[] {
  const out: SectionInstance[] = [];
  for (const entry of manifest.templates.index ?? []) {
    const type = entry.split(':')[0];
    const def = manifest.sections[type];
    if (def && out.length < MAX_SECTIONS) out.push({ id: newSectionId(), type, settings: defaultsFor(def.schema) });
  }
  return out;
}

/**
 * A value for a text-like field from a posted string, or undefined when it is not valid for the field.
 * `collections` is the set of the store's category slugs (for `select` fields with source "collections").
 */
export function coerceField(
  field: SettingField,
  raw: string,
  manifest: ThemeManifest,
  collections: ReadonlySet<string>,
  maxRichText: number = MAX_RICHTEXT,
): ThemeSettingValue | undefined {
  switch (field.type) {
    case 'color':
      return HEX.test(raw) ? raw.toLowerCase() : undefined;
    case 'font':
      return manifest.fonts.some((font) => font.id === raw) ? raw : undefined;
    case 'range': {
      const n = Number(raw);
      if (raw.trim() === '' || !Number.isFinite(n)) return undefined;
      return Math.min(field.max ?? n, Math.max(field.min ?? n, Math.round(n)));
    }
    case 'text': {
      // A link field (button link, sign-up address) takes only a path, an anchor, https:, mailto: or tel:. A script link
      // is refused here, so it is never stored and the editor can say which field is wrong.
      if (isLinkFieldId(field.id)) return isAllowedLink(raw) ? raw.trim().slice(0, MAX_TEXT) : undefined;
      return raw.slice(0, MAX_TEXT);
    }
    case 'richtext':
      return raw.slice(0, maxRichText);
    case 'select': {
      if (field.source === 'collections') return raw === '' || (SLUG.test(raw) && collections.has(raw)) ? raw : undefined;
      return field.options?.some((option) => option.value === raw) ? raw : undefined;
    }
    default:
      return undefined;
  }
}

/** What the form should show for a field: the stored value when valid, else the schema default. */
export function displayValue(
  field: SettingField,
  stored: ThemeSettingValue | undefined,
  manifest: ThemeManifest,
  maxRichText: number = MAX_RICHTEXT,
): ThemeSettingValue {
  if (field.type === 'image') return themeImageKey(stored) ?? null;
  if (field.type === 'toggle') return typeof stored === 'boolean' ? stored : field.default;
  if (typeof stored === 'number') {
    const v = coerceField(field, String(stored), manifest, new Set(), maxRichText);
    return v === undefined ? field.default : v;
  }
  if (typeof stored === 'string') {
    // `select` over collections: any slug shape is displayable; existence is checked on save and at render.
    if (field.type === 'select' && field.source === 'collections') return stored === '' || SLUG.test(stored) ? stored : field.default;
    const v = coerceField(field, stored, manifest, new Set(), maxRichText);
    return v === undefined ? field.default : v;
  }
  return field.default;
}

interface ReadContext {
  form: FormData;
  manifest: ThemeManifest;
  collections: ReadonlySet<string>;
  /** Storage keys for files uploaded in this request, by form field name. null = removed. */
  uploads: ReadonlyMap<string, string | null>;
  rejected: string[];
  /** Form field name -> message, for a value the owner must fix (a bad link). These block the save. */
  fieldErrors: Record<string, string>;
  /** Longest value of a `richtext` field. The home page keeps the default; a content page allows a whole page body. */
  maxRichText: number;
  /** Media-library keys that exist in this store, for image fields set by `<field>__key`. */
  mediaKeys: ReadonlySet<string>;
}

function readFields(
  ctx: ReadContext,
  schema: SettingField[],
  previous: ThemeSettings,
  nameOf: (fieldId: string) => string,
  labelPrefix: string,
): ThemeSettings {
  const out: ThemeSettings = {};
  for (const field of schema) {
    const name = nameOf(field.id);
    const before = Object.hasOwn(previous, field.id) ? previous[field.id] : undefined;
    const keep = displayValue(field, before, ctx.manifest, ctx.maxRichText);

    if (field.type === 'image') {
      const picked = ctx.form.get(pickedName(name));
      if (ctx.uploads.has(name)) out[field.id] = ctx.uploads.get(name) ?? null;
      else if (ctx.form.has(removeName(name))) out[field.id] = null;
      else if (typeof picked === 'string' && picked !== '' && picked !== keep) {
        // A library pick: only a key that is in this store's media (or the one already stored) is accepted.
        const key = themeImageKey(picked);
        if (key && ctx.mediaKeys.has(key)) out[field.id] = key;
        else {
          ctx.rejected.push(`${labelPrefix}${field.label}`);
          out[field.id] = keep;
        }
      } else out[field.id] = keep;
      continue;
    }
    if (field.type === 'toggle') {
      out[field.id] = ctx.form.has(name);
      continue;
    }
    if (field.type === 'menu') {
      out[field.id] = keep; // menus are managed in Admin → Navigation, not here
      continue;
    }
    const raw = ctx.form.get(name);
    if (typeof raw !== 'string') {
      out[field.id] = keep;
      continue;
    }
    const value = coerceField(field, raw, ctx.manifest, ctx.collections, ctx.maxRichText);
    if (value === undefined) {
      ctx.rejected.push(`${labelPrefix}${field.label}`);
      if (field.type === 'text' && isLinkFieldId(field.id)) ctx.fieldErrors[name] = LINK_ERROR;
      out[field.id] = keep;
    } else {
      out[field.id] = value;
    }
  }
  return out;
}

export type EditorOp =
  | { kind: 'save' }
  | { kind: 'publish' }
  | { kind: 'add'; type: string }
  | { kind: 'remove'; id: string }
  | { kind: 'move'; id: string; dir: 'up' | 'down' };

export function parseOp(form: FormData): EditorOp {
  const raw = String(form.get('_op') ?? 'save');
  if (raw === 'publish') return { kind: 'publish' };
  if (raw === 'add') return { kind: 'add', type: String(form.get('add_type') ?? '') };
  const [verb, id] = raw.split(':', 2);
  if (verb === 'remove' && id) return { kind: 'remove', id };
  if ((verb === 'up' || verb === 'down') && id) return { kind: 'move', id, dir: verb };
  return { kind: 'save' };
}

export interface EditorResult {
  name: string;
  themeId: string;
  settings: ThemeSettings;
  sections: SectionInstance[];
  /** Labels of fields whose submitted value was invalid and was ignored. */
  rejected: string[];
  /** Form field name -> message for each field the owner has to fix before anything is saved or published. */
  fieldErrors: Record<string, string>;
}

/**
 * The install the form describes. `themes` is the registry (the theme the form selects must be in it).
 * `existing` supplies previous values for anything the form did not send or sent invalidly.
 */
export function readEditorForm(
  form: FormData,
  existing: ThemeInstall,
  themes: Record<string, ThemeEntry>,
  collections: ReadonlySet<string>,
  uploads: ReadonlyMap<string, string | null>,
  op: EditorOp,
  mediaKeys: ReadonlySet<string> = new Set(),
): EditorResult {
  const rejected: string[] = [];
  const fieldErrors: Record<string, string> = {};
  const asked = String(form.get('theme_id') ?? '');
  const themeId = Object.hasOwn(themes, asked) ? asked : existing.themeId;
  const manifest = (Object.hasOwn(themes, themeId) ? themes[themeId] : Object.values(themes)[0]).manifest;
  const ctx: ReadContext = { form, manifest, collections, uploads, rejected, fieldErrors, maxRichText: MAX_RICHTEXT, mediaKeys };

  const rawName = String(form.get('name') ?? '').trim().slice(0, 60);
  const name = rawName || existing.name;

  const settings = readFields(ctx, manifest.settings_schema, existing.settings, settingName, '');
  const sections = readSectionList(ctx, existing.sections, op);

  return { name, themeId, settings, sections, rejected, fieldErrors };
}

/**
 * The section list a posted form describes, with the op (add, remove, move) applied. In the posted order, only types
 * the theme declares, ids unique and well-formed. Shared by the home page editor and the content page editor, so both
 * accept exactly the same fields and apply exactly the same checks.
 */
function readSectionList(ctx: ReadContext, previous: SectionInstance[], op: EditorOp): SectionInstance[] {
  const { form, manifest } = ctx;
  const previousById = new Map(previous.map((section) => [section.id, section]));
  const seen = new Set<string>();
  let sections: SectionInstance[] = [];
  for (const raw of form.getAll('order')) {
    if (sections.length >= MAX_SECTIONS) break;
    const id = String(raw);
    if (!SECTION_ID.test(id) || seen.has(id)) continue;
    const type = String(form.get(`type_${id}`) ?? '');
    const def = Object.hasOwn(manifest.sections, type) ? manifest.sections[type] : undefined;
    if (!def) continue;
    seen.add(id);
    const before = previousById.get(id)?.settings ?? {};
    const values = readFields(ctx, def.schema, before, (fieldId) => sectionFieldName(id, fieldId), `${def.label}: `);
    sections.push({ id, type, settings: values });
  }

  if (op.kind === 'add') {
    const def = Object.hasOwn(manifest.sections, op.type) ? manifest.sections[op.type] : undefined;
    if (def && sections.length < MAX_SECTIONS) {
      sections.push({ id: newSectionId(), type: op.type, settings: defaultsFor(def.schema) });
    }
  } else if (op.kind === 'remove') {
    sections = sections.filter((section) => section.id !== op.id);
  } else if (op.kind === 'move') {
    const i = sections.findIndex((section) => section.id === op.id);
    const j = op.dir === 'up' ? i - 1 : i + 1;
    if (i >= 0 && j >= 0 && j < sections.length) [sections[i], sections[j]] = [sections[j], sections[i]];
  }
  return sections;
}

/**
 * A content page's section list from its edit form (Customization 7). Same fields, same validation and same ops as the
 * home page editor; the differences are that there are no theme-wide settings (a page only has sections) and that a
 * text block may hold a whole page body (`maxRichText`) rather than 5,000 characters.
 */
export function readPageSectionsForm(
  form: FormData,
  previous: SectionInstance[],
  manifest: ThemeManifest,
  collections: ReadonlySet<string>,
  uploads: ReadonlyMap<string, string | null>,
  op: EditorOp,
  maxRichText: number,
  mediaKeys: ReadonlySet<string> = new Set(),
): { sections: SectionInstance[]; rejected: string[] } {
  const rejected: string[] = [];
  const ctx: ReadContext = { form, manifest, collections, uploads, rejected, fieldErrors: {}, maxRichText, mediaKeys };
  return { sections: readSectionList(ctx, previous, op), rejected };
}

import type { SettingField, ThemeManifest } from '../../themes/types';
import { MAX_SECTIONS } from '../theme/installs';
import { displayValue, pickedName, removeName, sectionFieldName, settingName } from '../theme/editor';

/**
 * The visual editor's document model, undo history and adapter contract (M8C part B).
 *
 * Pure, with no DOM and no server imports, so the browser (the editor script) and the server (the JSON save and the
 * live-preview endpoint) read the same document the same way. The editor works on an `EditorDoc`; the server turns it
 * back into the form fields the existing save path already validates (`docToFormEntries`), so a JSON save and a form
 * save are checked by exactly the same code.
 */

export type EditorValue = string | number | boolean | null;
export type EditorSettings = Record<string, EditorValue>;

export interface EditorSection {
  id: string;
  type: string;
  settings: EditorSettings;
}

/** The home-page document: the theme draft. */
export interface EditorDoc {
  name: string;
  themeId: string;
  settings: EditorSettings;
  sections: EditorSection[];
}

export interface EditorSectionType {
  type: string;
  label: string;
  /** The schema defaults a new section starts with. */
  defaults: EditorSettings;
}

/**
 * What a kind of document (the theme draft today; pages and blog posts in Part C) tells the shared editor shell.
 * The shell reads everything document-specific from here, so a new document kind is a new adapter, not new editor code.
 */
export interface EditorAdapter {
  kind: 'theme' | 'page' | 'post';
  /** The admin page that loads this document (used to come back to it after publishing). */
  loadUrl: string;
  /** POST target for a JSON save. */
  saveUrl: string;
  /** The storefront URL the preview iframe loads first. */
  previewUrl: string;
  /** POST target for a live preview render. */
  renderUrl: string;
  /** Section types the document's theme declares, in manifest order. */
  sectionTypes: EditorSectionType[];
  /** Document-wide settings (the theme's settings_schema; empty for a page). */
  settingsSchema: SettingField[];
  publishMode: 'theme-publish' | 'page-published-switch';
  labels: { settingsTab: string; sectionsTab: string; publish: string };
  /**
   * Whether the editor saves by itself 1500 ms after a change. The theme draft does (a draft is never live). A page or
   * post is saved on the live row, so it saves only on Save, Ctrl+S and Save and publish.
   */
  autosave: boolean;
}

/** True when the adapter's document is saved by posting the editor's own form (a page or a post), not as JSON. */
export const savesAsForm = (adapter: Pick<EditorAdapter, 'kind'>): boolean => adapter.kind !== 'theme';

/** A deep copy, so a snapshot in the undo history is never changed by a later edit. */
export function cloneDoc(doc: EditorDoc): EditorDoc {
  return JSON.parse(JSON.stringify(doc)) as EditorDoc;
}

/**
 * The editor document for a stored draft: every value passes through the same display check as the form.
 * `maxRichText` is the longest text block value: omit it for the home page, pass the page or post limit for a content
 * page, so a long text block is not cut short here.
 */
export function buildDoc(
  install: { name: string; themeId: string; settings: EditorSettings; sections: EditorSection[] },
  manifest: ThemeManifest,
  maxRichText?: number,
): EditorDoc {
  return {
    name: install.name,
    themeId: install.themeId,
    settings: Object.fromEntries(
      manifest.settings_schema.map((field) => [field.id, displayValue(field, install.settings[field.id], manifest, maxRichText)]),
    ),
    sections: install.sections.flatMap((section) => {
      const def = Object.hasOwn(manifest.sections, section.type) ? manifest.sections[section.type] : undefined;
      if (!def) return [];
      return [
        {
          id: section.id,
          type: section.type,
          settings: Object.fromEntries(
            def.schema.map((field) => [field.id, displayValue(field, section.settings[field.id], manifest, maxRichText)]),
          ),
        },
      ];
    }),
  };
}

export function isDirty(saved: EditorDoc, current: EditorDoc): boolean {
  return JSON.stringify(saved) !== JSON.stringify(current);
}

export function newSectionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  return `s_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

// ---- document edits (all return a new document; the input is never changed) ----

export function setSetting(doc: EditorDoc, fieldId: string, value: EditorValue): EditorDoc {
  return { ...doc, settings: { ...doc.settings, [fieldId]: value } };
}

export function setSectionField(doc: EditorDoc, sectionId: string, fieldId: string, value: EditorValue): EditorDoc {
  return {
    ...doc,
    sections: doc.sections.map((section) =>
      section.id === sectionId ? { ...section, settings: { ...section.settings, [fieldId]: value } } : section,
    ),
  };
}

export function setName(doc: EditorDoc, name: string): EditorDoc {
  return { ...doc, name };
}

/** Move a section to `toIndex` (clamped). */
export function moveSection(doc: EditorDoc, id: string, toIndex: number): EditorDoc {
  const from = doc.sections.findIndex((section) => section.id === id);
  if (from < 0) return doc;
  const to = Math.min(doc.sections.length - 1, Math.max(0, toIndex));
  if (to === from) return doc;
  const sections = [...doc.sections];
  const [item] = sections.splice(from, 1);
  sections.splice(to, 0, item);
  return { ...doc, sections };
}

export function shiftSection(doc: EditorDoc, id: string, dir: 'up' | 'down'): EditorDoc {
  const from = doc.sections.findIndex((section) => section.id === id);
  return moveSection(doc, id, dir === 'up' ? from - 1 : from + 1);
}

export function removeSection(doc: EditorDoc, id: string): EditorDoc {
  return { ...doc, sections: doc.sections.filter((section) => section.id !== id) };
}

/** A copy of a section directly after it, with a new id. Unchanged when the document is full. */
export function duplicateSection(doc: EditorDoc, id: string, newId: string): EditorDoc {
  const from = doc.sections.findIndex((section) => section.id === id);
  if (from < 0 || doc.sections.length >= MAX_SECTIONS) return doc;
  const sections = [...doc.sections];
  sections.splice(from + 1, 0, { id: newId, type: sections[from].type, settings: { ...sections[from].settings } });
  return { ...doc, sections };
}

/** A new section with the schema defaults, after `afterId` or at the end. Unchanged when the document is full. */
export function addSection(
  doc: EditorDoc,
  type: EditorSectionType,
  newId: string,
  afterId?: string | null,
): EditorDoc {
  if (doc.sections.length >= MAX_SECTIONS) return doc;
  const sections = [...doc.sections];
  const at = afterId ? sections.findIndex((section) => section.id === afterId) : -1;
  const created: EditorSection = { id: newId, type: type.type, settings: { ...type.defaults } };
  sections.splice(at >= 0 ? at + 1 : sections.length, 0, created);
  return { ...doc, sections };
}

// ---- undo and redo ----

export const HISTORY_LIMIT = 50;
/** Edits to the same field closer together than this are one undo step. */
export const COALESCE_MS = 800;

export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  /** The field the last step edited, for coalescing. */
  key: string | null;
  at: number;
}

export function createHistory<T>(initial: T): History<T> {
  return { past: [], present: initial, future: [], key: null, at: 0 };
}

/**
 * Record a new document. A change identical to the present one is ignored. With a `key` (the field being typed in),
 * an edit within COALESCE_MS of the previous edit to the same key replaces it instead of adding a step.
 */
export function record<T>(h: History<T>, next: T, opts: { key?: string; now?: number } = {}): History<T> {
  if (JSON.stringify(next) === JSON.stringify(h.present)) return h;
  const now = opts.now ?? Date.now();
  const key = opts.key ?? null;
  if (key !== null && h.key === key && now - h.at < COALESCE_MS && h.past.length > 0) {
    return { ...h, present: next, future: [], at: now };
  }
  const past = [...h.past, h.present].slice(-HISTORY_LIMIT);
  return { past, present: next, future: [], key, at: now };
}

export const canUndo = (h: History<unknown>) => h.past.length > 0;
export const canRedo = (h: History<unknown>) => h.future.length > 0;

export function undo<T>(h: History<T>): History<T> {
  if (h.past.length === 0) return h;
  const present = h.past[h.past.length - 1];
  return { past: h.past.slice(0, -1), present, future: [h.present, ...h.future], key: null, at: 0 };
}

export function redo<T>(h: History<T>): History<T> {
  if (h.future.length === 0) return h;
  const [present, ...future] = h.future;
  return { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present, future, key: null, at: 0 };
}

// ---- the document as the form the save route already reads ----

function fieldEntries(
  schema: SettingField[],
  values: EditorSettings,
  nameOf: (fieldId: string) => string,
  out: [string, string][],
): void {
  for (const field of schema) {
    const name = nameOf(field.id);
    const value = Object.hasOwn(values, field.id) ? values[field.id] : undefined;
    if (field.type === 'menu') continue;
    if (field.type === 'toggle') {
      if (value === true) out.push([name, 'on']);
    } else if (field.type === 'image') {
      if (typeof value === 'string' && value !== '') out.push([pickedName(name), value]);
      else out.push([removeName(name), 'on']);
    } else if (value !== undefined && value !== null) {
      out.push([name, String(value)]);
    }
  }
}

/**
 * The form fields (see features/theme/editor.ts) that describe `doc`, in the order the form would send them. The
 * server builds a FormData from these and runs `readEditorForm`, so a JSON save and a form save are validated alike.
 */
export function docToFormEntries(doc: EditorDoc, manifest: ThemeManifest): [string, string][] {
  const out: [string, string][] = [
    ['name', doc.name],
    ['theme_id', doc.themeId],
  ];
  fieldEntries(manifest.settings_schema, doc.settings, settingName, out);
  for (const section of doc.sections) {
    const def = Object.hasOwn(manifest.sections, section.type) ? manifest.sections[section.type] : undefined;
    if (!def) continue;
    out.push(['order', section.id], [`type_${section.id}`, section.type]);
    fieldEntries(def.schema, section.settings, (fieldId) => sectionFieldName(section.id, fieldId), out);
  }
  return out;
}

/** The same fields as a FormData, ready for `readEditorForm`. */
export function docToFormData(doc: EditorDoc, manifest: ThemeManifest): FormData {
  const form = new FormData();
  for (const [name, value] of docToFormEntries(doc, manifest)) form.append(name, value);
  return form;
}

/** True when `value` is a plain JSON document shape the server is willing to read (not yet validated field by field). */
export function isEditorDoc(value: unknown): value is EditorDoc {
  if (typeof value !== 'object' || value === null) return false;
  const doc = value as Record<string, unknown>;
  if (typeof doc.name !== 'string' || typeof doc.themeId !== 'string') return false;
  if (typeof doc.settings !== 'object' || doc.settings === null || Array.isArray(doc.settings)) return false;
  if (!Array.isArray(doc.sections) || doc.sections.length > MAX_SECTIONS) return false;
  return doc.sections.every((section) => {
    if (typeof section !== 'object' || section === null) return false;
    const s = section as Record<string, unknown>;
    return (
      typeof s.id === 'string' &&
      typeof s.type === 'string' &&
      typeof s.settings === 'object' &&
      s.settings !== null &&
      !Array.isArray(s.settings)
    );
  });
}

import { describe, expect, it } from 'vitest';
import { THEMES } from '../../themes/registry';
import { defaultsFor, readEditorForm } from '../theme/editor';
import { themeImageKey, type ThemeInstall } from '../theme/installs';
import {
  addSection,
  buildDoc,
  canRedo,
  canUndo,
  cloneDoc,
  createHistory,
  docToFormData,
  docToFormEntries,
  duplicateSection,
  HISTORY_LIMIT,
  isDirty,
  isEditorDoc,
  moveSection,
  record,
  redo,
  removeSection,
  setSectionField,
  setSetting,
  shiftSection,
  undo,
  type EditorDoc,
} from './state';

const manifest = THEMES.gfg.manifest;
const hero = manifest.sections.hero;
const richText = manifest.sections['rich-text'];

const existing: ThemeInstall = {
  id: 'drf_1',
  themeId: 'gfg',
  themeVersion: manifest.version,
  name: 'Old name',
  role: 'draft',
  settings: {},
  sections: [],
  updatedAt: '2026-12-23T00:00:00.000Z',
};

const base = (): EditorDoc => ({
  name: 'My draft',
  themeId: 'gfg',
  settings: { ...defaultsFor(manifest.settings_schema), color_brand: '#112233' },
  sections: [
    { id: 's_aaaaaa', type: 'hero', settings: { ...defaultsFor(hero.schema), heading: 'Hello', image: 'media/abc.png' } },
    { id: 's_bbbbbb', type: 'rich-text', settings: defaultsFor(richText.schema) },
  ],
});

const heroType = { type: 'hero', label: hero.label, defaults: defaultsFor(hero.schema) };

describe('document edits', () => {
  it('never changes the document it was given', () => {
    const doc = base();
    const frozen = JSON.stringify(doc);
    setSetting(doc, 'color_brand', '#000000');
    setSectionField(doc, 's_aaaaaa', 'heading', 'Changed');
    moveSection(doc, 's_aaaaaa', 1);
    removeSection(doc, 's_aaaaaa');
    duplicateSection(doc, 's_aaaaaa', 's_cccccc');
    addSection(doc, heroType, 's_dddddd');
    expect(JSON.stringify(doc)).toBe(frozen);
  });

  it('sets a theme setting and a section field', () => {
    const doc = setSectionField(setSetting(base(), 'color_brand', '#abcdef'), 's_aaaaaa', 'heading', 'New');
    expect(doc.settings.color_brand).toBe('#abcdef');
    expect(doc.sections[0].settings.heading).toBe('New');
    expect(doc.sections[1].settings).toEqual(base().sections[1].settings);
  });

  it('moves, shifts, duplicates, removes and adds sections', () => {
    const moved = moveSection(base(), 's_aaaaaa', 1);
    expect(moved.sections.map((s) => s.id)).toEqual(['s_bbbbbb', 's_aaaaaa']);
    expect(shiftSection(base(), 's_bbbbbb', 'up').sections.map((s) => s.id)).toEqual(['s_bbbbbb', 's_aaaaaa']);
    expect(shiftSection(base(), 's_aaaaaa', 'up').sections.map((s) => s.id)).toEqual(['s_aaaaaa', 's_bbbbbb']);
    const copy = duplicateSection(base(), 's_aaaaaa', 's_cccccc');
    expect(copy.sections.map((s) => s.id)).toEqual(['s_aaaaaa', 's_cccccc', 's_bbbbbb']);
    expect(copy.sections[1].settings.heading).toBe('Hello');
    expect(removeSection(base(), 's_aaaaaa').sections.map((s) => s.id)).toEqual(['s_bbbbbb']);
    const added = addSection(base(), heroType, 's_dddddd', 's_aaaaaa');
    expect(added.sections.map((s) => s.id)).toEqual(['s_aaaaaa', 's_dddddd', 's_bbbbbb']);
    expect(addSection(base(), heroType, 's_eeeeee').sections.at(-1)?.id).toBe('s_eeeeee');
  });

  it('stops adding at the 30 section limit', () => {
    let doc = base();
    for (let i = 0; i < 40; i++) doc = addSection(doc, heroType, `s_x${i}`);
    expect(doc.sections).toHaveLength(30);
    expect(duplicateSection(doc, 's_aaaaaa', 's_over')).toBe(doc);
  });

  it('knows when a document differs from the saved one', () => {
    expect(isDirty(base(), base())).toBe(false);
    expect(isDirty(base(), setSetting(base(), 'color_brand', '#000000'))).toBe(true);
    const copy = cloneDoc(base());
    copy.sections[0].settings.heading = 'x';
    expect(base().sections[0].settings.heading).toBe('Hello');
  });
});

describe('undo history', () => {
  it('records steps, undoes and redoes them', () => {
    let h = createHistory(1);
    h = record(h, 2, { now: 0 });
    h = record(h, 3, { now: 10_000 });
    expect(h.present).toBe(3);
    expect(canUndo(h)).toBe(true);
    expect(canRedo(h)).toBe(false);
    h = undo(h);
    expect(h.present).toBe(2);
    expect(canRedo(h)).toBe(true);
    h = undo(h);
    expect(h.present).toBe(1);
    expect(undo(h)).toBe(h);
    h = redo(redo(h));
    expect(h.present).toBe(3);
    expect(redo(h)).toBe(h);
  });

  it('ignores a change that equals the present document', () => {
    const h = createHistory({ a: 1 });
    expect(record(h, { a: 1 })).toBe(h);
  });

  it('a new edit after an undo drops the redo steps', () => {
    let h = record(record(createHistory(1), 2, { now: 0 }), 3, { now: 5_000 });
    h = undo(h);
    h = record(h, 9, { now: 9_000 });
    expect(canRedo(h)).toBe(false);
    expect(undo(h).present).toBe(2);
  });

  it('coalesces typing in one field within 800 ms into one step', () => {
    let h = createHistory('');
    h = record(h, 'a', { key: 'title', now: 1_000 });
    h = record(h, 'ab', { key: 'title', now: 1_300 });
    h = record(h, 'abc', { key: 'title', now: 1_700 });
    expect(h.past).toEqual(['']);
    expect(undo(h).present).toBe('');
  });

  it('starts a new step after a pause, for another field, or for a structural change', () => {
    let h = createHistory('');
    h = record(h, 'a', { key: 'title', now: 1_000 });
    h = record(h, 'ab', { key: 'title', now: 2_000 });
    expect(h.past).toEqual(['', 'a']);
    h = record(h, 'abc', { key: 'other', now: 2_100 });
    expect(h.past).toEqual(['', 'a', 'ab']);
    h = record(h, 'abcd', { now: 2_200 });
    expect(h.past).toHaveLength(4);
  });

  it('keeps at most 50 steps', () => {
    let h = createHistory(0);
    for (let i = 1; i <= 80; i++) h = record(h, i, { now: i * 10_000 });
    expect(HISTORY_LIMIT).toBe(50);
    expect(h.past).toHaveLength(50);
    expect(h.past[0]).toBe(30);
  });
});

describe('the document as the form the save route reads', () => {
  it('builds a document from a stored draft through the display check', () => {
    const doc = buildDoc(
      {
        name: 'Draft',
        themeId: 'gfg',
        settings: { color_brand: 'not a colour', radius: 999 },
        sections: [{ id: 's_aaaaaa', type: 'nope', settings: {} }, { id: 's_bbbbbb', type: 'hero', settings: { heading: 'Hi' } }],
      },
      manifest,
    );
    expect(doc.sections.map((s) => s.id)).toEqual(['s_bbbbbb']);
    expect(doc.sections[0].settings.heading).toBe('Hi');
    expect(doc.settings.color_brand).toBe(manifest.settings_schema.find((f) => f.id === 'color_brand')?.default);
  });

  it('round-trips through readEditorForm: values, order and a picked library image', () => {
    const result = readEditorForm(docToFormData(base(), manifest), existing, THEMES, new Set(), new Map(), { kind: 'save' }, new Set(['media/abc.png']));
    expect(result.name).toBe('My draft');
    expect(result.themeId).toBe('gfg');
    expect(result.rejected).toEqual([]);
    expect(result.settings.color_brand).toBe('#112233');
    expect(result.sections.map((s) => [s.id, s.type])).toEqual([
      ['s_aaaaaa', 'hero'],
      ['s_bbbbbb', 'rich-text'],
    ]);
    expect(result.sections[0].settings.heading).toBe('Hello');
    expect(result.sections[0].settings.image).toBe('media/abc.png');
  });

  it('rejects a picked image that is not in this store\'s library', () => {
    const result = readEditorForm(docToFormData(base(), manifest), existing, THEMES, new Set(), new Map(), { kind: 'save' }, new Set());
    expect(result.sections[0].settings.image).toBeNull();
    expect(result.rejected.length).toBeGreaterThan(0);
  });

  it('removes an image when the document value is null', () => {
    const doc = base();
    doc.sections[0].settings.image = null;
    const prior: ThemeInstall = { ...existing, sections: [{ id: 's_aaaaaa', type: 'hero', settings: { image: 'media/abc.png' } }] };
    const result = readEditorForm(docToFormData(doc, manifest), prior, THEMES, new Set(), new Map(), { kind: 'save' }, new Set());
    expect(result.sections[0].settings.image).toBeNull();
  });

  it('keeps the stored image when the document still has it', () => {
    const prior: ThemeInstall = { ...existing, sections: [{ id: 's_aaaaaa', type: 'hero', settings: { image: 'media/abc.png' } }] };
    const result = readEditorForm(docToFormData(base(), manifest), prior, THEMES, new Set(), new Map(), { kind: 'save' }, new Set());
    expect(result.sections[0].settings.image).toBe('media/abc.png');
    expect(result.rejected).toEqual([]);
  });

  it('drops sections whose type the theme does not declare, and clamps numbers', () => {
    const doc = base();
    doc.sections.push({ id: 's_cccccc', type: 'not-a-section', settings: {} });
    doc.settings.radius = 9999;
    const entries = docToFormEntries(doc, manifest);
    expect(entries.some(([name]) => name === 'type_s_cccccc')).toBe(false);
    const result = readEditorForm(docToFormData(doc, manifest), existing, THEMES, new Set(), new Map(), { kind: 'save' }, new Set());
    expect(result.sections).toHaveLength(2);
    const radius = manifest.settings_schema.find((f) => f.id === 'radius');
    expect(result.settings.radius).toBe(radius?.max);
  });

  it('accepts library keys as theme images and still refuses path tricks', () => {
    expect(themeImageKey('media/abc.png')).toBe('media/abc.png');
    expect(themeImageKey('theme/abc.png')).toBe('theme/abc.png');
    expect(themeImageKey('media/../secret.png')).toBeNull();
    expect(themeImageKey('products/abc.png')).toBeNull();
    expect(themeImageKey('media\\abc.png')).toBeNull();
  });
});

describe('isEditorDoc', () => {
  it('accepts a document and refuses other shapes', () => {
    expect(isEditorDoc(base())).toBe(true);
    expect(isEditorDoc(null)).toBe(false);
    expect(isEditorDoc({ ...base(), sections: 'x' })).toBe(false);
    expect(isEditorDoc({ ...base(), settings: [] })).toBe(false);
    expect(isEditorDoc({ ...base(), sections: [{ id: 1, type: 'hero', settings: {} }] })).toBe(false);
    expect(isEditorDoc({ ...base(), sections: Array.from({ length: 31 }, (_, i) => ({ id: `s_${i}`, type: 'hero', settings: {} })) })).toBe(false);
  });
});

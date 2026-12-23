import { describe, expect, it } from 'vitest';
import { THEMES } from '../../themes/registry';
import { readPageSectionsForm } from '../theme/editor';
import { PAGE_MAX_TEXT } from '../pages/sections';
import { contentAdapter, contentDoc } from './pageAdapter';
import { isContentReply, replyFromQuery, wantsJson } from './contentReply';
import { docToFormData, savesAsForm } from './state';

const manifest = THEMES.gfg.manifest;
const richField = manifest.sections['rich-text'].schema.find((field) => field.type === 'richtext');
const heroImage = manifest.sections.hero.schema.find((field) => field.type === 'image');

const adapter = contentAdapter({
  kind: 'page',
  manifest,
  loadUrl: '/app/pages/page_abc/edit',
  saveUrl: '/app/api/pages/page_abc',
  previewUrl: '/app/preview/page/page_abc',
  renderUrl: '/app/api/editor/preview',
});

describe('the page and post adapter', () => {
  it('has no theme settings, is not autosaved and saves as a form', () => {
    expect(adapter.kind).toBe('page');
    expect(adapter.settingsSchema).toEqual([]);
    expect(adapter.autosave).toBe(false);
    expect(adapter.publishMode).toBe('page-published-switch');
    expect(savesAsForm(adapter)).toBe(true);
    expect(savesAsForm({ kind: 'theme' })).toBe(false);
  });

  it('offers the live theme\'s section types with their defaults', () => {
    expect(adapter.sectionTypes.map((t) => t.type)).toEqual(Object.keys(manifest.sections));
    expect(adapter.sectionTypes.find((t) => t.type === 'hero')?.defaults).toBeTruthy();
  });

  it('keeps a long text block whole in the document (the home page limit would cut it)', () => {
    expect(richField).toBeTruthy();
    const long = 'a'.repeat(20_000);
    const sections = [{ id: 's_aaaaaa', type: 'rich-text', settings: { [richField!.id]: long } }];
    const doc = contentDoc({ title: 'About', sections }, 'gfg', manifest, PAGE_MAX_TEXT);
    expect(doc.name).toBe('About');
    expect(String(doc.sections[0].settings[richField!.id])).toHaveLength(20_000);
  });
});

describe('the JSON save reply', () => {
  it('maps the redirect query of the routes to ok, errors and warnings', () => {
    expect(replyFromQuery('?saved=1', '/x?saved=1', { published: true, slug: 'about' })).toEqual({
      ok: true, errors: [], warnings: [], published: true, slug: 'about', redirect: '/x?saved=1',
    });
    expect(replyFromQuery('?error=Nothing%20was%20saved.', '/x').ok).toBe(false);
    expect(replyFromQuery('?error=Nothing%20was%20saved.', '/x').errors).toEqual(['Nothing was saved.']);
    const warned = replyFromQuery('?warning=Hero%3A%20Image%20was%20not%20valid.', '/x');
    expect(warned.ok).toBe(true);
    expect(warned.warnings).toEqual(['Hero: Image was not valid.']);
  });

  it('is recognised only in its own shape', () => {
    expect(isContentReply(replyFromQuery('?saved=1', '/x'))).toBe(true);
    expect(isContentReply({ ok: true })).toBe(false);
    expect(isContentReply(null)).toBe(false);
    expect(isContentReply({ ...replyFromQuery('?saved=1', '/x'), errors: [1] })).toBe(false);
  });

  it('asks for JSON only with the editor\'s own header', () => {
    expect(wantsJson(new Request('https://x.test/a', { headers: { 'X-Requested-With': 've-fetch' } }))).toBe(true);
    expect(wantsJson(new Request('https://x.test/a'))).toBe(false);
    expect(wantsJson(new Request('https://x.test/a', { headers: { 'X-Requested-With': 'XMLHttpRequest' } }))).toBe(false);
  });
});

describe('sections of a page through the shared reader', () => {
  const hero = (key: string) => {
    const doc = contentDoc(
      { title: 'T', sections: [{ id: 's_aaaaaa', type: 'hero', settings: { [heroImage!.id]: key } }] },
      'gfg',
      manifest,
      PAGE_MAX_TEXT,
    );
    return docToFormData(doc, manifest);
  };

  it('accepts an image picked from the media library only when the key is in the store\'s library', () => {
    expect(heroImage).toBeTruthy();
    const accepted = readPageSectionsForm(hero('media/abc.png'), [], manifest, new Set(), new Map(), { kind: 'save' }, PAGE_MAX_TEXT, new Set(['media/abc.png']));
    expect(accepted.rejected).toEqual([]);
    expect(accepted.sections[0].settings[heroImage!.id]).toBe('media/abc.png');

    const refused = readPageSectionsForm(hero('media/other.png'), [], manifest, new Set(), new Map(), { kind: 'save' }, PAGE_MAX_TEXT, new Set(['media/abc.png']));
    expect(refused.rejected.length).toBe(1);
    expect(refused.sections[0].settings[heroImage!.id]).not.toBe('media/other.png');
  });

  it('refuses every library pick when no library keys are given (the old behaviour)', () => {
    const result = readPageSectionsForm(hero('media/abc.png'), [], manifest, new Set(), new Map(), { kind: 'save' }, PAGE_MAX_TEXT);
    expect(result.rejected.length).toBe(1);
  });
});

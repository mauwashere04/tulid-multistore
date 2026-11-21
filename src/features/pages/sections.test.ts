import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import type { ThemeComponent, ThemeEntry, ThemeManifest } from '../../themes/types';
import { loadSections, type SectionContext } from '../theme/sections';
import { MAX_SECTIONS, type SectionInstance } from '../theme/installs';
import { coerceField, parseOp, readPageSectionsForm } from '../theme/editor';
import { getPageByPublicId, getPublishedPageBySlug, type Page } from './db';
import { draftPreviewId } from '../storefront/draftPreview';
import { renderMarkdown } from './markdown';
import { savePageBody } from './save';
import {
  LEGACY_SECTION_ID,
  PAGE_MAX_TEXT,
  pageSections,
  sectionsMarkdown,
  serializeSections,
  wrapMarkdown,
} from './sections';

/**
 * Customization 7: content pages are built from the same sections as the home page.
 * A real local D1 with the real pooled migrations, the real section loader and the real form reader. Only the theme is a
 * stand-in (a manifest with the same three section types and a component per type), because rendering needs no Astro here.
 */

let pool: Awaited<ReturnType<typeof openPoolDb>>;
let alpha: TenantDb;
let beta: TenantDb;

beforeAll(async () => {
  pool = await openPoolDb();
  alpha = new TenantDb(pool.d1, 'alpha');
  beta = new TenantDb(pool.d1, 'beta');
});
afterAll(async () => {
  await pool?.dispose();
});

const manifest = {
  id: 'test',
  name: 'Test',
  version: '1.0.0',
  contract: '1',
  settings_schema: [],
  templates: {},
  fonts: [],
  sections: {
    hero: {
      label: 'Hero banner',
      schema: [
        { id: 'heading', type: 'text', label: 'Heading', default: 'Welcome' },
        { id: 'image', type: 'image', label: 'Background image', default: null },
      ],
    },
    'product-grid': {
      label: 'Product grid',
      schema: [{ id: 'heading', type: 'text', label: 'Heading', default: 'Featured' }],
    },
    'rich-text': {
      label: 'Text block',
      schema: [
        { id: 'heading', type: 'text', label: 'Heading', default: 'About us' },
        { id: 'body', type: 'richtext', label: 'Text (Markdown)', default: 'Tell your story here.' },
      ],
    },
  },
} as unknown as ThemeManifest;

const Stub = (() => null) as unknown as ThemeComponent;
const theme = { id: 'test', manifest, sections: { hero: Stub, 'product-grid': Stub, 'rich-text': Stub } } as unknown as ThemeEntry;

const ctx = (): SectionContext => ({
  db: alpha,
  imageBaseUrl: '',
  currency: 'USD',
  responseHeaders: new Headers(),
  delivery: undefined,
});

const htmlOf = async (sections: SectionInstance[]): Promise<string[]> =>
  (await loadSections(theme, sections, ctx())).map((s) => (s.model as { html: string }).html);

let counter = 0;
async function insertLegacyPage(db: TenantDb, tenant: string, body: string): Promise<Page> {
  counter += 1;
  const slug = `page-${counter}`;
  const publicId = `page_t${tenant}${counter}`.toLowerCase().padEnd(24, 'x');
  // Raw handle: this is a row as it was before migration 0009 (sections_json left at its '' default).
  await pool.d1
    .prepare('INSERT INTO pages (tenant_id, title, slug, body_markdown, published, public_id) VALUES (?, ?, ?, ?, 1, ?)')
    .bind(tenant, `Page ${counter}`, slug, body, publicId)
    .run();
  const row = await db
    .prepare('SELECT * FROM pages WHERE tenant_id = :tenant AND slug = ?')
    .bind(slug)
    .first<Page>();
  if (!row) throw new Error('fixture page missing');
  return row;
}

const reread = (db: TenantDb, id: number) =>
  db.prepare('SELECT * FROM pages WHERE tenant_id = :tenant AND id = ?').bind(id).first<Page>();

const migrationSql = readFileSync(new URL('../../../migrations-pool/0009_page_sections.sql', import.meta.url), 'utf8');
/** The backfill statement alone, as the migration runner would execute it. */
const backfill = migrationSql.slice(migrationSql.indexOf('UPDATE pages'));
const runBackfill = () => pool.d1.prepare(backfill).run();

describe('migration 0009: existing Markdown pages become one text section', () => {
  it('adds sections_json to the pages table and no new table', () => {
    expect(migrationSql).toMatch(/ALTER TABLE pages ADD COLUMN sections_json TEXT NOT NULL DEFAULT ''/);
    expect(migrationSql).not.toMatch(/CREATE TABLE/i);
  });

  it('wraps each body in a single text section, keeping every character', async () => {
    const tricky = 'Line "quoted" back\\slash\n\n## Héading ☃ 日本\n\n- item\n\n<script>alert(1)</script>';
    const long = `${'Paragraph of policy text. '.repeat(3000)}END`; // ~78,000 characters, far past the home page's 5,000
    const bodies = [tricky, long, 'Short.'];
    const pages: Page[] = [];
    for (const body of bodies) pages.push(await insertLegacyPage(alpha, 'alpha', body));
    const empty = await insertLegacyPage(alpha, 'alpha', '');

    await runBackfill();

    for (const [i, body] of bodies.entries()) {
      const row = (await reread(alpha, pages[i].id))!;
      expect(row.sections_json).not.toBe('');
      const sections = pageSections(row);
      expect(sections).toEqual([
        { id: LEGACY_SECTION_ID, type: 'rich-text', settings: { heading: '', body } },
      ]);
      // The old body is still there too, so nothing downstream lost its text.
      expect(row.body_markdown).toBe(body);
      // And a live page renders the same HTML as before the migration.
      expect(await htmlOf(sections)).toEqual([renderMarkdown(body, { baseUrl: '' })]);
    }
    expect(long.length).toBeGreaterThan(5000);

    const emptied = (await reread(alpha, empty.id))!;
    expect(emptied.sections_json).toBe('[]');
    expect(pageSections(emptied)).toEqual([]);
  });

  it('leaves a page that already has sections alone, so running it again changes nothing', async () => {
    const page = await insertLegacyPage(alpha, 'alpha', 'Old text');
    const edited = [{ id: 's_aaaaaa', type: 'rich-text', settings: { heading: 'New', body: 'New text' } }];
    await pool.d1
      .prepare("UPDATE pages SET sections_json = ? WHERE tenant_id = 'alpha' AND id = ?")
      .bind(JSON.stringify(edited), page.id)
      .run();
    await runBackfill();
    expect(pageSections((await reread(alpha, page.id))!)).toEqual(edited);
  });

  it('a page the migration never saw (sections_json still empty) is read as its Markdown, not as an empty page', async () => {
    const page = await insertLegacyPage(alpha, 'alpha', 'Created after the migration');
    expect(page.sections_json).toBe('');
    expect(pageSections(page)).toEqual([wrapMarkdown('Created after the migration')]);
    expect(pageSections({ sections_json: '', body_markdown: '  \n' })).toEqual([]);
  });

  it('ignores a stored value that is not a section list', () => {
    expect(pageSections({ sections_json: 'not json', body_markdown: 'x' })).toEqual([]);
    expect(pageSections({ sections_json: '{"a":1}', body_markdown: 'x' })).toEqual([]);
    expect(pageSections({ sections_json: '[{"id":"../x","type":"rich-text","settings":{}}]', body_markdown: 'x' })).toEqual([]);
  });
});

describe('a page saved with sections', () => {
  const sections: SectionInstance[] = [
    { id: 's_one111', type: 'rich-text', settings: { heading: 'Returns', body: 'You have **30 days**.' } },
    { id: 's_two222', type: 'product-grid', settings: { heading: 'Shop' } },
    { id: 's_thr333', type: 'rich-text', settings: { heading: '', body: 'Contact us anytime.' } },
  ];

  it('stores the sections, mirrors their text, and renders them in order', async () => {
    const page = await insertLegacyPage(alpha, 'alpha', 'Before');
    const body_markdown = sectionsMarkdown(sections);
    const result = await savePageBody(alpha, page, {
      title: 'Returns',
      slug: page.slug,
      body_markdown,
      sections_json: serializeSections(sections),
      published: 1,
      layout: 'standard',
    });
    expect(result.published).toBe(1);

    const row = (await reread(alpha, page.id))!;
    expect(pageSections(row)).toEqual(sections);
    expect(row.body_markdown).toBe('## Returns\n\nYou have **30 days**.\n\nContact us anytime.');

    const rendered = await loadSections(theme, pageSections(row), ctx());
    expect(rendered.map((s) => s.type)).toEqual(['rich-text', 'product-grid', 'rich-text']);
    const [first, second] = rendered
      .filter((s) => s.type === 'rich-text')
      .map((s) => s.model as { heading: string; html: string });
    expect(first.heading).toBe('Returns');
    expect(first.html).toContain('<strong>30 days</strong>');
    expect(second.html).toContain('Contact us anytime.');
  });

  it('reads a published page back by slug, sections and all', async () => {
    const page = await insertLegacyPage(alpha, 'alpha', 'x');
    await savePageBody(alpha, page, {
      title: 'About',
      slug: 'about-us-7',
      body_markdown: 'We make mugs.',
      sections_json: serializeSections([
        { id: 's_abt111', type: 'rich-text', settings: { heading: 'Who we are', body: 'We make mugs.' } },
      ]),
      published: 1,
      layout: 'standard',
    });
    const found = await getPublishedPageBySlug(alpha, 'about-us-7');
    expect(pageSections(found!)[0].settings.heading).toBe('Who we are');
  });

  it('keeps raw HTML in a text block inert: script and onerror are escaped, never parsed', async () => {
    const hostile: SectionInstance[] = [
      {
        id: 's_bad111',
        type: 'rich-text',
        settings: {
          heading: '<script>alert(0)</script>',
          body: 'Hi <script>alert(1)</script>\n\n<img src=x onerror=alert(2)>\n\n[click](javascript:alert(3))\n\n<a href="x" onclick="alert(4)">a</a>',
        },
      },
    ];
    const [html] = await htmlOf(hostile);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<a href="x"');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;');
  });
});

describe('tenants cannot reach each other\'s page sections', () => {
  it('beta cannot read alpha\'s page, by public id or by slug', async () => {
    const page = await insertLegacyPage(alpha, 'alpha', 'Alpha only');
    expect(await getPageByPublicId(alpha, page.public_id!)).not.toBeNull();
    expect(await getPageByPublicId(beta, page.public_id!)).toBeNull();
    expect(await getPublishedPageBySlug(beta, page.slug)).toBeNull();
  });

  it('store B\'s admin cannot preview store A\'s draft: the id is only looked up in the signed-in store', async () => {
    const publicId = 'page_abcdefghjk';
    await pool.d1
      .prepare('INSERT INTO pages (tenant_id, title, slug, body_markdown, published, public_id) VALUES (?, ?, ?, ?, 0, ?)')
      .bind('alpha', 'Hidden draft', 'hidden-draft-preview', 'Secret draft body', publicId)
      .run();
    // An owner is allowed to ask. The row exists only in alpha, so beta's preview route 404s.
    expect(draftPreviewId(publicId, 'page', { role: 'owner' })).toBe(publicId);
    expect(await getPageByPublicId(alpha, publicId)).not.toBeNull();
    expect((await getPageByPublicId(alpha, publicId))!.published).toBe(0);
    expect(await getPageByPublicId(beta, publicId)).toBeNull();
    // No session, and a role that cannot edit the catalog, are refused before any lookup.
    expect(draftPreviewId(publicId, 'page', null)).toBeNull();
    expect(draftPreviewId(publicId, 'page', { role: 'staff' })).toBeNull();
  });

  it('beta cannot write alpha\'s page: a save through beta changes nothing of alpha\'s', async () => {
    const page = await insertLegacyPage(alpha, 'alpha', 'Alpha original');
    await runBackfill();
    const before = (await reread(alpha, page.id))!;

    await savePageBody(beta, before, {
      title: 'Hijacked',
      slug: 'hijacked',
      body_markdown: 'Beta wrote this',
      sections_json: serializeSections([wrapMarkdown('Beta wrote this')]),
      published: 1,
      layout: 'standard',
    });

    const after = (await reread(alpha, page.id))!;
    expect(after.title).toBe(before.title);
    expect(after.sections_json).toBe(before.sections_json);
    expect(after.body_markdown).toBe('Alpha original');
    expect(await getPublishedPageBySlug(beta, 'hijacked')).toBeNull();
  });

  it('the same slug in two stores keeps two separate section lists', async () => {
    for (const [db, tenant, text] of [[alpha, 'alpha', 'Alpha FAQ'], [beta, 'beta', 'Beta FAQ']] as const) {
      await pool.d1
        .prepare('INSERT INTO pages (tenant_id, title, slug, body_markdown, published, sections_json, public_id) VALUES (?, ?, ?, ?, 1, ?, ?)')
        .bind(tenant, 'FAQ', 'faq', text, serializeSections([wrapMarkdown(text)]), `page_faq${tenant}`.padEnd(24, 'x'))
        .run();
      const found = await getPublishedPageBySlug(db, 'faq');
      expect(pageSections(found!)[0].settings.body).toBe(text);
    }
  });
});

describe('the page section form (same reader as the home page editor)', () => {
  const read = (fields: Record<string, string | string[]>, previous: SectionInstance[], opRaw = 'save') => {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) for (const v of [value].flat()) form.append(name, v);
    form.set('_op', opRaw);
    return readPageSectionsForm(form, previous, manifest, new Set(), new Map(), parseOp(form), PAGE_MAX_TEXT);
  };

  it('reads sections in the posted order and drops types the theme does not have', () => {
    const { sections } = read(
      {
        order: ['s_a', 's_b', 's_c'],
        type_s_a: 'rich-text',
        type_s_b: 'carousel',
        type_s_c: 'hero',
        sec_s_a_heading: 'Hello',
        sec_s_a_body: 'World',
        sec_s_c_heading: 'Banner',
      },
      [],
    );
    expect(sections.map((s) => [s.id, s.type])).toEqual([['s_a', 'rich-text'], ['s_c', 'hero']]);
    expect(sections[0].settings).toEqual({ heading: 'Hello', body: 'World' });
  });

  it('keeps a text block as long as a whole page body, where the home page stops at 5,000', () => {
    const field = manifest.sections['rich-text'].schema[1];
    const body = 'x'.repeat(20_000);
    expect(coerceField(field, body, manifest, new Set())).toHaveLength(5000); // home page default
    const { sections } = read({ order: 's_a', type_s_a: 'rich-text', sec_s_a_heading: 'T', sec_s_a_body: body }, []);
    expect(sections[0].settings.body).toBe(body);
    const tooLong = read({ order: 's_a', type_s_a: 'rich-text', sec_s_a_heading: 'T', sec_s_a_body: 'y'.repeat(PAGE_MAX_TEXT + 50) }, []);
    expect((tooLong.sections[0].settings.body as string).length).toBe(PAGE_MAX_TEXT);
  });

  it('adds, moves and removes sections', () => {
    const start: SectionInstance[] = [
      { id: 's_a', type: 'rich-text', settings: { heading: 'A', body: 'a' } },
      { id: 's_b', type: 'rich-text', settings: { heading: 'B', body: 'b' } },
    ];
    const posted = { order: ['s_a', 's_b'], type_s_a: 'rich-text', type_s_b: 'rich-text', sec_s_a_heading: 'A', sec_s_a_body: 'a', sec_s_b_heading: 'B', sec_s_b_body: 'b' };

    const added = read({ ...posted, add_type: 'hero' }, start, 'add').sections;
    expect(added.map((s) => s.type)).toEqual(['rich-text', 'rich-text', 'hero']);
    expect(read({ ...posted, add_type: 'nope' }, start, 'add').sections).toHaveLength(2);

    expect(read(posted, start, 'down:s_a').sections.map((s) => s.id)).toEqual(['s_b', 's_a']);
    expect(read(posted, start, 'up:s_a').sections.map((s) => s.id)).toEqual(['s_a', 's_b']); // already first
    expect(read(posted, start, 'remove:s_a').sections.map((s) => s.id)).toEqual(['s_b']);
  });

  it('caps the number of sections', () => {
    const ids = Array.from({ length: MAX_SECTIONS + 5 }, (_, i) => `s_${i}`);
    const fields: Record<string, string | string[]> = { order: ids };
    for (const id of ids) fields[`type_${id}`] = 'rich-text';
    expect(read(fields, []).sections).toHaveLength(MAX_SECTIONS);
  });

  it('limits a short text field to 200 characters, and ignores a field the section does not declare', () => {
    const { sections } = read(
      { order: 's_h', type_s_h: 'hero', sec_s_h_heading: 'h'.repeat(300), sec_s_h_onclick: 'alert(1)' },
      [],
    );
    expect(sections[0].settings.heading).toHaveLength(200);
    expect(Object.keys(sections[0].settings).sort()).toEqual(['heading', 'image']);
  });
});

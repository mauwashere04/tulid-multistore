import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../../pages/app/api/editor/preview';

/**
 * POST /app/api/editor/preview, the visual editor's live preview (M8C parts B and C). The route is called directly with a
 * fake request and fake `locals`. The database modules are replaced by stubs, so nothing here needs a Worker, and the
 * theme, the section reader (`readPageSectionsForm`) and the fragment wrapper (`previewRender`) are the real ones.
 *
 * `astro/container` is replaced by a stand-in that a test can switch off. That is how the 501 path is reached: when the
 * container cannot be created, the route answers 501 with a no-store message, and the editor script (editor.client.ts)
 * reads that as "save the draft and reload only the preview frame".
 */

const PAGE_ID = 'page_abcdefghjk';
const POST_ID = 'post_abcdefghjk';

const state = vi.hoisted(() => ({ containerUp: true, pages: new Set<string>(), posts: new Set<string>() }));

vi.mock('astro/container', () => ({
  experimental_AstroContainer: {
    create: async () => {
      if (!state.containerUp) throw new Error('astro/container is not available in this runtime');
      return {
        // A section whose id is IMAGE_SECTION_ID renders storefront-style markup, written against the page tree the
        // way a theme's product card writes it. Every other section is a plain paragraph.
        renderToString: async (_component: unknown, options: { props: { model: { id: string } } }) =>
          options.props.model.id === 's_a1b2c4'
            ? '<a href="/products/mug"><img src="/images/products/import/mug.jpg" srcset="/images/products/import/mug.jpg 1x, /images/products/import/mug-2x.jpg 2x" alt=""></a><link href="/_themes/gfg/1.0.0/theme.css"><img src="https://cdn.example.com/x.jpg">'
            : `<p>${options.props.model.id}</p>`,
      };
    },
  },
}));

vi.mock('../tenant/context', async (original) => ({ ...(await original<typeof import('../tenant/context')>()), tenantDb: () => ({}) }));
vi.mock('../categories/db', async (original) => ({ ...(await original<typeof import('../categories/db')>()), listCategories: async () => [] }));
vi.mock('../media/db', async (original) => ({
  ...(await original<typeof import('../media/db')>()),
  findMediaByKeys: async () => [],
  pageImageDimensions: async () => new Map(),
  postImageDimensions: async () => new Map(),
}));
vi.mock('../theme/db', async (original) => ({
  ...(await original<typeof import('../theme/db')>()),
  getInstall: async () => null,
  liveThemeId: async () => 'gfg',
}));
vi.mock('../pages/db', async (original) => ({
  ...(await original<typeof import('../pages/db')>()),
  getPageByPublicId: async (_db: unknown, id: string) => (state.pages.has(id) ? { id: 1, public_id: id, sections_json: '', body_markdown: '' } : null),
}));
vi.mock('../blog/db', async (original) => ({
  ...(await original<typeof import('../blog/db')>()),
  getPostByPublicId: async (_db: unknown, id: string) => (state.posts.has(id) ? { id: 2, public_id: id, sections_json: '' } : null),
}));
// The storefront section loader reads the catalog. Here each section is "loaded" as itself, with its id as the model.
vi.mock('../theme/sections', async (original) => ({
  ...(await original<typeof import('../theme/sections')>()),
  loadSections: async (_theme: unknown, sections: { id: string; type: string }[]) =>
    sections.map((section) => ({ id: section.id, type: section.type, Component: null, model: { id: section.id } })),
}));
vi.mock('../../config', async (original) => ({
  ...(await original<typeof import('../../config')>()),
  getConfig: () => ({ images: { baseUrl: '' }, currency: 'USD' }),
}));

const section = { id: 's_a1b2c3', type: 'rich-text', settings: { heading: 'About', body: 'Hello' } };
const doc = (kind: 'page' | 'post', id: string, overrides: Record<string, unknown> = {}) => ({
  kind,
  id,
  name: 'About',
  themeId: 'gfg',
  settings: {},
  sections: [section],
  ...overrides,
});

async function call(
  body: unknown,
  options: { admin?: { role: string } | null; contentType?: string; raw?: string } = {},
): Promise<Response> {
  const request = new Request('https://shop.test/app/api/editor/preview', {
    method: 'POST',
    headers: { 'content-type': options.contentType ?? 'application/json' },
    body: options.raw ?? JSON.stringify(body),
  });
  const admin = options.admin === undefined ? { role: 'owner' } : options.admin;
  return await POST({ request, locals: { admin, tenant: { themeId: 'gfg' }, settings: undefined } } as never);
}

/** What the route wrote with console.error (the route logs one JSON line when it cannot render). */
let logged: unknown[][] = [];

beforeEach(() => {
  state.containerUp = true;
  state.pages = new Set([PAGE_ID]);
  state.posts = new Set([POST_ID]);
  logged = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    logged.push(args);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('who and what the preview endpoint accepts', () => {
  it('refuses a request with no signed-in admin', async () => {
    const res = await call(doc('page', PAGE_ID), { admin: null });
    expect(res.status).toBe(403);
  });

  it('wants JSON, valid JSON, and a known kind', async () => {
    expect((await call(null, { contentType: 'text/plain', raw: 'x' })).status).toBe(415);
    expect((await call(null, { raw: '{not json' })).status).toBe(400);
    expect((await call(null, { raw: '[]' })).status).toBe(400);
    expect((await call({ kind: 'widget', id: 'x' })).status).toBe(400);
  });

  it('refuses an id that is not a page or post id, and a document that is not the editor\'s shape', async () => {
    expect((await call(doc('page', 'not-an-id'))).status).toBe(400);
    expect((await call(doc('page', POST_ID))).status).toBe(400);
    expect((await call(doc('page', PAGE_ID, { sections: 'nope' }))).status).toBe(400);
    expect((await call(doc('post', POST_ID, { name: 7 }))).status).toBe(400);
  });

  it('answers 404 for a page or post of this store that does not exist', async () => {
    state.pages.clear();
    state.posts.clear();
    expect((await call(doc('page', PAGE_ID))).status).toBe(404);
    expect((await call(doc('post', POST_ID))).status).toBe(404);
  });
});

describe('a page or post preview', () => {
  it('returns each section wrapped with its id and type, and no theme variables, never cached', async () => {
    for (const [kind, id] of [['page', PAGE_ID], ['post', POST_ID]] as const) {
      const res = await call(doc(kind, id));
      expect(res.status, kind).toBe(200);
      expect(res.headers.get('cache-control'), kind).toBe('private, no-store');
      expect(await res.json(), kind).toEqual({
        html: '<div data-ve-section="s_a1b2c3" data-ve-type="rich-text"><p>s_a1b2c3</p></div>',
        varsCss: '',
      });
    }
  });

  it('keeps product images and links inside /app/preview, so a re-render after an edit does not 404', async () => {
    // Protects the editor: the preview page is rewritten by the middleware, but this route answers JSON, which is not.
    // Without the prefix the swapped-in <img> asks for /images/products/... (404) instead of /app/preview/images/... (200).
    const res = await call(doc('page', PAGE_ID, { sections: [{ ...section, id: 's_a1b2c4' }] }));
    expect(res.status).toBe(200);
    const { html } = (await res.json()) as { html: string };
    expect(html).toContain('src="/app/preview/images/products/import/mug.jpg"');
    expect(html).toContain('srcset="/app/preview/images/products/import/mug.jpg 1x, /app/preview/images/products/import/mug-2x.jpg 2x"');
    expect(html).toContain('href="/app/preview/products/mug"');
    // Static assets and other hosts are left alone, and nothing is left unprefixed.
    expect(html).toContain('href="/_themes/gfg/1.0.0/theme.css"');
    expect(html).toContain('src="https://cdn.example.com/x.jpg"');
    expect(html).not.toMatch(/(?:src|href)="\/(?:images|products)\//);
  });

  it('renders no sections as an empty fragment', async () => {
    const res = await call(doc('page', PAGE_ID, { sections: [] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ html: '', varsCss: '' });
  });
});

describe('the 501 fallback when the container is unavailable', () => {
  it('answers 501 with a plain message and no-store, so the editor saves and reloads the frame instead', async () => {
    state.containerUp = false;
    for (const [kind, id] of [['page', PAGE_ID], ['post', POST_ID]] as const) {
      const res = await call(doc(kind, id));
      expect(res.status, kind).toBe(501);
      expect(res.headers.get('cache-control'), kind).toBe('private, no-store');
      expect(await res.json(), kind).toEqual({ error: 'The live preview could not render. Saving and reloading instead.' });
    }
  });

  it('logs one structured event per failure, without the document', async () => {
    state.containerUp = false;
    await call(doc('page', PAGE_ID));
    expect(logged).toHaveLength(1);
    const line = JSON.parse(String(logged[0][0])) as Record<string, unknown>;
    expect(line).toEqual({ event: 'editor_preview_render_failed', kind: 'page', message: 'astro/container is not available in this runtime' });
  });

  it('recovers on the next request once the container is back', async () => {
    state.containerUp = false;
    expect((await call(doc('page', PAGE_ID))).status).toBe(501);
    state.containerUp = true;
    expect((await call(doc('page', PAGE_ID))).status).toBe(200);
  });
});

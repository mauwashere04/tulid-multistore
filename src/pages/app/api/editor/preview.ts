import type { APIRoute } from 'astro';
import { getConfig } from '../../../../config';
import { tenantDb } from '../../../../features/tenant/context';
import { can } from '../../../../features/auth/roles';
import { listCategories } from '../../../../features/categories/db';
import { findMediaByKeys, pageImageDimensions, postImageDimensions } from '../../../../features/media/db';
import { getInstall, liveThemeId } from '../../../../features/theme/db';
import { parseOp, pickedKeys, readEditorForm, readPageSectionsForm } from '../../../../features/theme/editor';
import { getPageByPublicId } from '../../../../features/pages/db';
import { PAGE_MAX_TEXT, pageSections } from '../../../../features/pages/sections';
import { getPostByPublicId } from '../../../../features/blog/db';
import { POST_MAX_TEXT, postSections } from '../../../../features/blog/sections';
import { parsePublicId } from '../../../../features/ids/publicId';
import { loadSections } from '../../../../features/theme/sections';
import { docToFormData, isEditorDoc } from '../../../../features/editor/state';
import { previewThemeVars, renderSectionsWithContainer } from '../../../../features/editor/previewRender';
import { THEMES } from '../../../../themes/registry';
import { getTheme } from '../../../../themes/resolve';

export const prerender = false;

/**
 * POST /app/api/editor/preview: the visual editor's live preview (M8C part B).
 *
 * Body JSON: { kind: 'theme', id: <draft install id>, name, themeId, settings, sections }. The document is read through
 * the same cleaners as a save (`readEditorForm`), the sections are loaded exactly as the storefront loads them
 * (`loadSections`) and rendered by the theme's own components. Returns { html, varsCss }. Nothing is written.
 *
 * D1 reads: the draft (1), the store's categories (1), media-library keys (1, only when an image was picked), then the
 * sections' own queries, the same ones the home page makes. Pages and blog posts render the same way (kind "page" or "post").
 */

const INSTALL_ID = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_BODY = 400_000;
const NO_STORE = { 'Cache-Control': 'private, no-store' };

const fail = (status: number, message: string) =>
  Response.json({ error: message }, { status, headers: NO_STORE });

/**
 * Kind 'page' or 'post' (M8C part C): the same render for a content page or a blog post. The body carries the document's
 * sections as the editor holds them; nothing is read from the form's other fields, because only sections draw in the
 * preview frame. The sections are cleaned by `readPageSectionsForm`, the same function the page and blog routes save with.
 */
async function previewContent(kind: 'page' | 'post', body: Record<string, unknown>, locals: App.Locals): Promise<Response> {
  const publicId = parsePublicId(String(body.id ?? ''), kind);
  if (!publicId) return fail(400, 'Unknown document.');
  const doc = { name: body.name, themeId: body.themeId, settings: body.settings, sections: body.sections };
  if (!isEditorDoc(doc)) return fail(400, 'That document is not valid.');

  const db = tenantDb();
  const page = kind === 'page' ? await getPageByPublicId(db, publicId) : null;
  const post = kind === 'post' ? await getPostByPublicId(db, publicId) : null;
  const target = page ?? post;
  if (!target) return fail(404, 'That document no longer exists.');

  const entry = getTheme((await liveThemeId(db)) ?? locals.tenant?.themeId);
  const form = docToFormData({ ...doc, themeId: entry.id, settings: {} }, entry.manifest);
  const collections = new Set((await listCategories(db)).map((category) => category.slug));
  const picked = pickedKeys(form);
  const mediaKeys = new Set((picked.length ? await findMediaByKeys(db, picked) : []).map((item) => item.image_key));
  const { sections } = readPageSectionsForm(
    form,
    page ? pageSections(page) : postSections(post as NonNullable<typeof post>),
    entry.manifest,
    collections,
    new Map(),
    { kind: 'save' },
    page ? PAGE_MAX_TEXT : POST_MAX_TEXT,
    mediaKeys,
  );

  const rendered = await loadSections(entry, sections, {
    db,
    imageBaseUrl: getConfig().images.baseUrl,
    currency: getConfig().currency,
    responseHeaders: new Headers(),
    delivery: locals.settings?.imageDelivery,
    imageDimensions: page ? await pageImageDimensions(db, page.id) : await postImageDimensions(db, (post as NonNullable<typeof post>).id),
  });
  try {
    const html = await renderSectionsWithContainer(rendered, locals);
    return Response.json({ html, varsCss: '' }, { headers: NO_STORE });
  } catch (error) {
    console.error(JSON.stringify({ event: 'editor_preview_render_failed', kind, message: error instanceof Error ? error.message : String(error) }));
    return fail(501, 'The live preview could not render. Saving and reloading instead.');
  }
}

export const POST: APIRoute = async ({ request, locals }) => {
  const admin = locals.admin;
  if (!admin || !can(admin.role, 'theme')) return fail(403, 'Forbidden.');
  if (!(request.headers.get('content-type') ?? '').includes('application/json')) return fail(415, 'Send JSON.');

  const text = await request.text();
  if (text.length > MAX_BODY) return fail(413, 'That page is too large to preview.');
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('shape');
    body = parsed as Record<string, unknown>;
  } catch {
    return fail(400, 'That was not valid JSON.');
  }
  if (body.kind === 'page' || body.kind === 'post') {
    if (!can(admin.role, 'catalog')) return fail(403, 'Forbidden.');
    return previewContent(body.kind, body, locals);
  }
  if (body.kind !== 'theme') return fail(400, 'Only a theme draft, a page or a post can be previewed here.');
  const id = String(body.id ?? '');
  if (!INSTALL_ID.test(id)) return fail(400, 'Unknown draft.');
  const doc = { name: body.name, themeId: body.themeId, settings: body.settings, sections: body.sections };
  if (!isEditorDoc(doc)) return fail(400, 'That document is not valid.');

  const db = tenantDb();
  const existing = await getInstall(db, id);
  if (!existing || existing.role !== 'draft') return fail(404, 'That draft no longer exists.');

  const themeId = Object.hasOwn(THEMES, doc.themeId) ? doc.themeId : existing.themeId;
  const manifest = getTheme(themeId).manifest;
  const form = docToFormData({ ...doc, themeId }, manifest);
  const collections = new Set((await listCategories(db)).map((category) => category.slug));
  const picked = pickedKeys(form);
  const mediaKeys = new Set((await findMediaByKeys(db, picked)).map((item) => item.image_key));
  const result = readEditorForm(form, existing, THEMES, collections, new Map(), parseOp(form), mediaKeys);
  const entry = getTheme(result.themeId);

  const sections = await loadSections(entry, result.sections, {
    db,
    imageBaseUrl: getConfig().images.baseUrl,
    currency: getConfig().currency,
    responseHeaders: new Headers(),
    delivery: locals.settings?.imageDelivery,
  });

  try {
    const html = await renderSectionsWithContainer(sections, locals);
    return Response.json({ html, varsCss: previewThemeVars(entry.manifest, result.settings) }, { headers: NO_STORE });
  } catch (error) {
    console.error(JSON.stringify({ event: 'editor_preview_render_failed', message: error instanceof Error ? error.message : String(error) }));
    // The editor falls back to saving the draft and reloading the preview frame.
    return fail(501, 'The live preview could not render. Saving and reloading instead.');
  }
};

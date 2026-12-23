import type { APIRoute } from 'astro';
import { getConfig } from '../../../../config';
import { tenantDb } from '../../../../features/tenant/context';
import { can } from '../../../../features/auth/roles';
import { listCategories } from '../../../../features/categories/db';
import { findMediaByKeys } from '../../../../features/media/db';
import { getInstall } from '../../../../features/theme/db';
import { parseOp, pickedKeys, readEditorForm } from '../../../../features/theme/editor';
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
 * sections' own queries, the same ones the home page makes. Pages and blog posts join in Part C.
 */

const INSTALL_ID = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_BODY = 400_000;
const NO_STORE = { 'Cache-Control': 'private, no-store' };

const fail = (status: number, message: string) =>
  Response.json({ error: message }, { status, headers: NO_STORE });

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
  if (body.kind !== 'theme') return fail(400, 'Only the theme draft can be previewed here.');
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

import type { APIContext, APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { getStorage } from '../../../features/storage';
import { audit, type Actor } from '../../../features/auth/audit';
import { can } from '../../../features/auth/roles';
import { listCategories } from '../../../features/categories/db';
import { mediaKeyFor, validateUpload } from '../../../features/media/upload';
import { CACHE_TAG } from '../../../features/cache/tags';
import { purgeCacheTags } from '../../../features/cache/purge';
import {
  createDraft,
  deleteDraft,
  getInstall,
  liveInstallId,
  listInstalls,
  newInstallId,
  publishDraft,
  saveDraft,
} from '../../../features/theme/db';
import { draftContent } from '../../../features/theme/draft';
import { THEME_PACKAGE_MESSAGES, THEME_ZIP_LIMITS, themePackageImageKeys, validateThemeDocument } from '../../../features/theme/package';
import { findMediaByKeys } from '../../../features/media/db';
import { pickerThemes } from '../../../themes/picker';
import { parseOp, pickedKeys, readEditorForm } from '../../../features/theme/editor';
import { LINK_ERROR } from '../../../features/theme/links';
import { THEME_IMAGE_PREFIX } from '../../../features/theme/installs';
import { docToFormData, isEditorDoc } from '../../../features/editor/state';
import type { TenantDb } from '../../../features/tenant/tenantDb';
import { THEMES } from '../../../themes/registry';
import { getTheme } from '../../../themes/resolve';
import { adminPath } from '../../../config/addressing';

export const prerender = false;

/**
 * POST /app/api/theme: Admin → Theme (tulid M2). Owner and platform roles only (the middleware gate enforces the
 * `theme` capability; it is re-checked here). Only DRAFTS are edited; going live is the publish step.
 *
 *   _action=create_draft   copy the live install (or the theme's defaults) into a new draft
 *   _action=upload_theme   validate a StorePier theme-data file and open it as a draft
 *   _action=save           save the editor form to a draft. `_op` adds, removes or moves a section, or publishes.
 *   _action=delete_draft   delete a draft
 *
 * Every publish and every draft change writes an admin_audit row. Publishing is ONE UPDATE (features/theme/db.ts)
 * that bumps updated_at, which is what makes every isolate re-read the install on its next request.
 */

// Form field names that can carry an image: s_<setting> and sec_<section>_<field>.
const IMAGE_FIELD = /^(s_[a-z][a-z0-9_]*|sec_[A-Za-z0-9_-]{1,40}_[a-z][a-z0-9_]*)$/;
const MAX_UPLOADS = 10;

const THEME_RETURNS = new Set(['/theme', '/theme/editor', '/theme/versions']);

const backPath = (id: string | null, params: Record<string, string>, formData: FormData) => {
  const requested = String(formData.get('return_to') ?? '');
  const path = THEME_RETURNS.has(requested) ? requested : '/theme';
  const query = new URLSearchParams(params);
  if (id) query.set('install', id);
  const qs = query.toString();
  return adminPath(qs ? `${path}?${qs}` : path);
};

const back = (
  redirect: APIContext['redirect'],
  id: string | null,
  params: Record<string, string>,
  formData: FormData,
) => redirect(backPath(id, params, formData), 303);

const NO_STORE = { 'Cache-Control': 'private, no-store' };

const jsonFail = (status: number, errors: string[]) =>
  Response.json({ ok: false, published: false, savedAt: null, errors }, { status, headers: NO_STORE });

/**
 * The JSON form of a save (the visual editor): { install, op: 'save' | 'publish', doc }. The document becomes the same
 * form fields the editor form posts, so everything after this point (validation, audit, publish) is shared code.
 */
async function formFromJson(request: Request, db: TenantDb): Promise<FormData | Response> {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return new Response('Forbidden.', { status: 403 });
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== 'object' || body === null) return jsonFail(400, ['That was not valid JSON.']);
  const input = body as Record<string, unknown>;
  const installId = String(input.install ?? '');
  const existing = installId ? await getInstall(db, installId) : null;
  if (!existing || existing.role !== 'draft') {
    return jsonFail(404, ['Only a draft can be edited. Create a draft from the live theme first.']);
  }
  if (!isEditorDoc(input.doc)) return jsonFail(400, ['That document is not valid.']);
  const themeId = Object.hasOwn(THEMES, input.doc.themeId) ? input.doc.themeId : existing.themeId;
  const form = docToFormData({ ...input.doc, themeId }, THEMES[themeId].manifest);
  form.set('_action', 'save');
  form.set('install', installId);
  form.set('_op', input.op === 'publish' ? 'publish' : 'save');
  form.set('return_to', '/theme/editor');
  return form;
}

export const POST: APIRoute = async ({ request, redirect, locals }) => {
  const admin = locals.admin;
  if (!admin || !can(admin.role, 'theme')) return new Response('Forbidden.', { status: 403 });
  const actor: Actor = { id: admin.id, email: admin.email, role: admin.role };
  const db = tenantDb();

  const asJson = (request.headers.get('content-type') ?? '').includes('application/json');
  let form: FormData;
  if (asJson) {
    const made = await formFromJson(request, db);
    if (made instanceof Response) return made;
    form = made;
  } else {
    form = await request.formData();
  }
  const action = String(form.get('_action') ?? '');
  const installId = String(form.get('install') ?? '');

  // A form save redirects back to the editor; a JSON save answers { ok, published, savedAt, errors, redirect }.
  const finish = (id: string | null, params: Record<string, string>) => {
    if (!asJson) return back(redirect, id, params, form);
    const ok = 'saved' in params || 'notice' in params;
    const published = ok && form.get('_op') === 'publish';
    return Response.json(
      {
        ok,
        published,
        savedAt: new Date().toISOString(),
        errors: params.error ? [params.error] : [],
        redirect: published ? backPath(id, params, form) : null,
      },
      { status: ok ? 200 : 409, headers: NO_STORE },
    );
  };

  if (action === 'create_draft') {
    const live = (await listInstalls(db)).find((install) => install.role === 'live');
    const picked = String(form.get('theme_id') ?? '');
    const content = draftContent(live ?? null, picked, locals.tenant?.themeId);
    if (!content) return back(redirect, live?.id ?? null, { error: 'That theme is not available.' }, form);
    const id = newInstallId();
    const created = await createDraft(db, id, content);
    if (!created) return back(redirect, live?.id ?? null, { error: 'Delete a draft first: a store keeps at most 5.' }, form);
    await audit(actor, 'theme_draft_created', id, { from: live?.id ?? null, themeId: content.themeId }, request);
    return back(redirect, id, { notice: 'Draft created. Edit it, preview it, then publish.' }, form);
  }

  if (action === 'upload_theme') {
    const text = String(form.get('theme_package') ?? '').replace(/^\uFEFF/, '');
    if (text.length === 0) return back(redirect, null, { error: 'Choose a theme-data file first.' }, form);
    if (text.length > THEME_ZIP_LIMITS.json) return back(redirect, null, { error: THEME_PACKAGE_MESSAGES.tooBig }, form);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return back(redirect, null, { error: THEME_PACKAGE_MESSAGES.notJson }, form);
    }
    const live = (await listInstalls(db)).find((install) => install.role === 'live') ?? null;
    const bases = new Map(pickerThemes(live?.themeId).map((theme) => [theme.id, theme.manifest]));
    const media = await findMediaByKeys(db, themePackageImageKeys(parsed));
    const collections = new Set((await listCategories(db)).map((category) => category.slug));
    const result = validateThemeDocument(parsed, {
      bases,
      mediaKeys: new Set(media.map((item) => item.image_key)),
      collections,
    });
    if (!result.ok) return back(redirect, null, { error: result.error }, form);
    const entry = bases.get(result.data.base);
    if (!entry) return back(redirect, null, { error: THEME_PACKAGE_MESSAGES.base }, form);
    const id = newInstallId();
    const created = await createDraft(db, id, {
      themeId: entry.id,
      themeVersion: entry.version,
      name: `${result.data.name} (draft)`.slice(0, 60),
      settings: result.data.settings,
      sections: result.data.sections,
    });
    if (!created) return back(redirect, null, { error: 'Delete a draft first: a store keeps at most 5.' }, form);
    await audit(actor, 'theme_draft_created', id, { upload: true, base: result.data.base }, request);
    const query = new URLSearchParams({
      install: id,
      notice: 'Theme uploaded as a draft. Preview it, then publish.',
    });
    return redirect(adminPath(`/theme/editor?${query}`), 303);
  }

  if (action === 'delete_draft') {
    const removed = await deleteDraft(db, installId);
    if (removed) await audit(actor, 'theme_draft_deleted', installId, undefined, request);
    return back(redirect, null, removed ? { notice: 'Draft deleted.' } : { error: 'That draft no longer exists.' }, form);
  }

  if (action !== 'save') return new Response('Unknown action', { status: 400 });

  const existing = await getInstall(db, installId);
  if (!existing || existing.role !== 'draft') {
    return finish(null, { error: 'Only a draft can be edited. Create a draft from the live theme first.' });
  }

  // Uploads first: each valid image is stored under this store's theme/ prefix (the storage layer adds t/<slug>/).
  const uploads = new Map<string, string | null>();
  let uploadError: string | null = null;
  for (const [name, value] of form.entries()) {
    if (!(value instanceof File) || value.size === 0 || !IMAGE_FIELD.test(name)) continue;
    if (uploads.size >= MAX_UPLOADS) break;
    const problem = validateUpload(value);
    if (problem) {
      uploadError = problem;
      continue;
    }
    const key = mediaKeyFor(value, THEME_IMAGE_PREFIX.replace(/\/$/, ''));
    await getStorage().put(key, await value.arrayBuffer(), value.type);
    uploads.set(name, key);
  }

  const op = parseOp(form);
  const collections = new Set((await listCategories(db)).map((category) => category.slug));
  const picked = pickedKeys(form);
  const mediaKeys = new Set((await findMediaByKeys(db, picked)).map((item) => item.image_key));
  const result = readEditorForm(form, existing, THEMES, collections, uploads, op, mediaKeys);
  const entry = getTheme(result.themeId);

  // A value the owner must fix (a bad link) blocks the whole save, autosave and publish included: nothing is written, and
  // the answer names the fields so the editor can mark them. The previous good value stays in the draft.
  const badFields = Object.keys(result.fieldErrors);
  if (badFields.length > 0) {
    for (const key of uploads.values()) if (key) await getStorage().delete(key).catch(() => {});
    const message = `Not saved. Fix the highlighted link${badFields.length === 1 ? '' : 's'}: ${LINK_ERROR}.`;
    if (!asJson) return back(redirect, installId, { error: message }, form);
    return Response.json(
      { ok: false, published: false, savedAt: null, errors: [message], fields: result.fieldErrors, redirect: null },
      { status: 422, headers: NO_STORE },
    );
  }

  // An uploaded file that did not end up in the saved install (a field the schema does not have) is deleted again.
  const serialized = JSON.stringify([result.settings, result.sections]);
  for (const key of uploads.values()) {
    if (key && !serialized.includes(key)) await getStorage().delete(key).catch(() => {});
  }

  const content = {
    themeId: entry.id,
    themeVersion: entry.manifest.version,
    name: result.name,
    settings: result.settings,
    sections: result.sections,
  };
  if (!(await saveDraft(db, installId, content))) {
    return finish(null, { error: 'That draft no longer exists.' });
  }
  await audit(
    actor,
    'theme_draft_saved',
    installId,
    { themeId: entry.id, op: op.kind, sections: result.sections.length },
    request,
  );

  const warnings = [...result.rejected.map((label) => `${label} was not valid and was left unchanged.`), uploadError]
    .filter((message): message is string => !!message)
    .join(' ');

  if (op.kind !== 'publish') {
    return finish(installId, warnings ? { saved: '1', error: warnings } : { saved: '1' });
  }

  const previousLive = await liveInstallId(db);
  if (!(await publishDraft(db, installId))) {
    return finish(null, { error: 'That draft is no longer available to publish.' });
  }
  await audit(
    actor,
    'theme_published',
    installId,
    { themeId: entry.id, version: entry.manifest.version, previousLive },
    request,
  );
  // The data is already live; a purge failure must not turn a successful publish into an error page.
  let notice = 'Published. Customers see the new theme now.';
  try {
    await purgeCacheTags([CACHE_TAG.shell, CACHE_TAG.catalog]);
  } catch {
    notice = 'Published, but the page cache could not be cleared; it will refresh on its own shortly.';
  }
  return finish(installId, warnings ? { notice, error: warnings } : { notice });
};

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
import { defaultSectionsFor, defaultsFor, parseOp, readEditorForm } from '../../../features/theme/editor';
import { THEME_IMAGE_PREFIX } from '../../../features/theme/installs';
import { THEMES } from '../../../themes/registry';
import { getTheme } from '../../../themes/resolve';
import { adminPath } from '../../../config/addressing';

export const prerender = false;

/**
 * POST /app/api/theme: Admin → Theme (tulid M2). Owner and platform roles only (the middleware gate enforces the
 * `theme` capability; it is re-checked here). Only DRAFTS are edited; going live is the publish step.
 *
 *   _action=create_draft   copy the live install (or the theme's defaults) into a new draft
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

const back = (
  redirect: APIContext['redirect'],
  id: string | null,
  params: Record<string, string>,
  formData: FormData,
) => {
  const requested = String(formData.get('return_to') ?? '');
  const path = THEME_RETURNS.has(requested) ? requested : '/theme';
  const query = new URLSearchParams(params);
  if (id) query.set('install', id);
  const qs = query.toString();
  return redirect(adminPath(qs ? `${path}?${qs}` : path), 303);
};

export const POST: APIRoute = async ({ request, redirect, locals }) => {
  const admin = locals.admin;
  if (!admin || !can(admin.role, 'theme')) return new Response('Forbidden.', { status: 403 });
  const actor: Actor = { id: admin.id, email: admin.email, role: admin.role };
  const db = tenantDb();

  const form = await request.formData();
  const action = String(form.get('_action') ?? '');
  const installId = String(form.get('install') ?? '');

  if (action === 'create_draft') {
    const live = (await listInstalls(db)).find((install) => install.role === 'live');
    const entry = getTheme(live?.themeId ?? locals.tenant?.themeId);
    const id = newInstallId();
    const created = await createDraft(
      db,
      id,
      live
        ? {
            themeId: entry.id,
            themeVersion: entry.manifest.version,
            name: `${live.name} (draft)`.slice(0, 60),
            settings: { ...live.settings },
            sections: live.sections.map((section) => ({ ...section, settings: { ...section.settings } })),
          }
        : {
            themeId: entry.id,
            themeVersion: entry.manifest.version,
            name: `${entry.manifest.name} (draft)`.slice(0, 60),
            settings: defaultsFor(entry.manifest.settings_schema),
            sections: defaultSectionsFor(entry.manifest),
          },
    );
    if (!created) return back(redirect, live?.id ?? null, { error: 'Delete a draft first: a store keeps at most 5.' }, form);
    await audit(actor, 'theme_draft_created', id, { from: live?.id ?? null, themeId: entry.id }, request);
    return back(redirect, id, { notice: 'Draft created. Edit it, preview it, then publish.' }, form);
  }

  if (action === 'delete_draft') {
    const removed = await deleteDraft(db, installId);
    if (removed) await audit(actor, 'theme_draft_deleted', installId, undefined, request);
    return back(redirect, null, removed ? { notice: 'Draft deleted.' } : { error: 'That draft no longer exists.' }, form);
  }

  if (action !== 'save') return new Response('Unknown action', { status: 400 });

  const existing = await getInstall(db, installId);
  if (!existing || existing.role !== 'draft') {
    return back(redirect, null, { error: 'Only a draft can be edited. Create a draft from the live theme first.' }, form);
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
  const result = readEditorForm(form, existing, THEMES, collections, uploads, op);
  const entry = getTheme(result.themeId);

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
    return back(redirect, null, { error: 'That draft no longer exists.' }, form);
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
    return back(redirect, installId, warnings ? { saved: '1', error: warnings } : { saved: '1' }, form);
  }

  const previousLive = await liveInstallId(db);
  if (!(await publishDraft(db, installId))) {
    return back(redirect, null, { error: 'That draft is no longer available to publish.' }, form);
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
  return back(redirect, installId, warnings ? { notice, error: warnings } : { notice }, form);
};
